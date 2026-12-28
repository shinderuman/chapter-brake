package app

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"chapterbrake/internal/config"
	"chapterbrake/internal/handbrake"
	"chapterbrake/internal/media"
	"chapterbrake/internal/naming"
	"chapterbrake/internal/queue"
)

type QueueStore interface {
	Load() (queue.Queue, error)
	AppendJobs(...queue.Job) error
	DeleteJob(string) error
	DeleteJobs([]string) error
	ClearCompleted() error
	MoveJob(string, int) error
	MoveJobTo(string, int) error
	MoveJobsBefore([]string, string) error
}

type Scanner interface {
	Scan(context.Context, string, io.Writer, io.Writer) (media.Info, error)
}

type PresetCatalog interface {
	Curated() []handbrake.Preset
	ListStandard(context.Context, io.Writer, io.Writer) ([]handbrake.StandardPreset, error)
	Resolve(context.Context, string, io.Writer, io.Writer) (handbrake.Preset, error)
}

type Service struct {
	QueueStore      QueueStore
	Scanner         Scanner
	Presets         PresetCatalog
	OutputDirectory string
	ChapterInterval time.Duration
	InputDirectory  string
	SettingsStore   config.Store
	Now             func() time.Time

	settingsMu sync.RWMutex
	sequence   atomic.Uint64
}

type Draft struct {
	Input            string
	Media            media.Info
	Preset           handbrake.Preset
	Base             string
	StartIndex       int
	ChapterInterval  time.Duration
	OutputDirectory  string
	SelectedChapters []int
	ExcludedChapters []int
	AudioSelections  []queue.AudioSelection
	Subtitles        []int
	AutoChapters     bool
	TailMerged       bool
	ExcludeFinal     bool
}

type Preview struct {
	Jobs             []queue.Job
	Collisions       []string
	Excluded         *media.ChapterRange
	ExcludedFinal    *media.ChapterRange
	ExcludedChapters []int
}

func (s *Service) Analyze(ctx context.Context, input string) (Draft, error) {
	return s.AnalyzeWithProgress(ctx, input, nil)
}

func (s *Service) AnalyzeWithProgress(ctx context.Context, input string, progress func(float64)) (Draft, error) {
	if s.Scanner == nil {
		return Draft{}, fmt.Errorf("media scanner is nil")
	}
	info, err := os.Stat(input)
	if err != nil {
		return Draft{}, fmt.Errorf("stat selected input: %w", err)
	}
	if !info.Mode().IsRegular() || !filepath.IsAbs(input) {
		return Draft{}, fmt.Errorf("selected input must be an absolute regular file")
	}
	if filepath.Ext(input) == "" {
		return Draft{}, fmt.Errorf("selected input has no extension")
	}
	if !strings.EqualFold(filepath.Ext(input), ".mkv") {
		return Draft{}, fmt.Errorf("selected input must be an MKV file")
	}
	if progress != nil {
		progress(0)
	}
	var mediaInfo media.Info
	var scanErr error
	if scanner, ok := s.Scanner.(interface {
		ScanWithProgress(context.Context, string, io.Writer, io.Writer, func(float64)) (media.Info, error)
	}); ok {
		mediaInfo, scanErr = scanner.ScanWithProgress(ctx, input, io.Discard, io.Discard, progress)
	} else {
		mediaInfo, scanErr = s.Scanner.Scan(ctx, input, io.Discard, io.Discard)
	}
	if scanErr != nil {
		return Draft{}, scanErr
	}
	if progress != nil {
		progress(1)
	}
	outputDirectory, chapterInterval := s.outputSettings()
	if chapterInterval <= 0 {
		return Draft{}, fmt.Errorf("chapter interval must be positive")
	}
	approximation, err := media.ApproximateStarts(mediaInfo.Chapters, mediaInfo.Duration, chapterInterval)
	if err != nil {
		return Draft{}, err
	}
	selected := approximation.Starts
	excludeFinal, err := media.HasShortFinalChapter(mediaInfo.Chapters, mediaInfo.Duration)
	if err != nil {
		return Draft{}, err
	}
	if excludeFinal {
		selected = withoutChapter(selected, len(mediaInfo.Chapters))
	}
	base, err := naming.InputBase(input)
	if err != nil {
		return Draft{}, err
	}
	audio := make([]queue.AudioSelection, len(mediaInfo.AudioTracks))
	for index, track := range mediaInfo.AudioTracks {
		quality := queue.AudioStandard
		if index == 0 {
			quality = queue.AudioHigh
		}
		audio[index] = queue.AudioSelection{Track: track.Number, Quality: quality}
	}
	if len(audio) == 0 {
		return Draft{}, fmt.Errorf("input has no audio tracks")
	}
	return Draft{
		Input:            input,
		Media:            mediaInfo,
		Base:             base,
		ChapterInterval:  chapterInterval,
		OutputDirectory:  outputDirectory,
		SelectedChapters: selected,
		ExcludedChapters: []int{},
		AudioSelections:  audio,
		Subtitles:        []int{},
		AutoChapters:     true,
		TailMerged:       approximation.TailMerged,
		ExcludeFinal:     excludeFinal,
	}, nil
}

func (s *Service) InitializeNaming(draft *Draft) error {
	if draft == nil {
		return fmt.Errorf("draft is nil")
	}
	if err := draft.Preset.Validate(); err != nil {
		return fmt.Errorf("select a valid preset: %w", err)
	}
	if s.QueueStore == nil {
		return fmt.Errorf("queue store is nil")
	}
	q, err := s.QueueStore.Load()
	if err != nil {
		return err
	}
	if !filepath.IsAbs(draft.OutputDirectory) {
		return fmt.Errorf("draft output directory must be absolute")
	}
	outputDirectory := filepath.Join(draft.OutputDirectory, draft.Base)
	var entries []string
	directoryEntries, err := os.ReadDir(outputDirectory)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("read output directory: %w", err)
	}
	for _, entry := range directoryEntries {
		entries = append(entries, entry.Name())
	}
	queued := make([]string, len(q.Jobs))
	for i, job := range q.Jobs {
		queued[i] = job.Output
	}
	next, err := naming.NextIndex(draft.Base, draft.Preset.Container, queued, entries)
	if err != nil {
		return err
	}
	draft.StartIndex = next
	return nil
}

func (s *Service) BuildPreview(draft Draft) (Preview, error) {
	if err := draft.Preset.Validate(); err != nil {
		return Preview{}, err
	}
	ranges, err := draft.ChapterRanges()
	if err != nil {
		return Preview{}, err
	}
	if _, err := handbrake.AudioPlan(draft.AudioSelections, draft.Media.AudioTracks, draft.Preset.Container); err != nil {
		return Preview{}, err
	}
	if draft.Preset.Container == queue.ContainerMP4 && len(draft.Subtitles) != 0 {
		return Preview{}, fmt.Errorf("MP4 preview must not include subtitles")
	}
	if err := validateSubtitles(draft.Subtitles, draft.Media.SubtitleTracks); err != nil {
		return Preview{}, err
	}
	if !filepath.IsAbs(draft.OutputDirectory) {
		return Preview{}, fmt.Errorf("draft output directory must be absolute")
	}
	outputs, err := naming.OutputPaths(
		filepath.Join(draft.OutputDirectory, draft.Base),
		draft.Base,
		draft.StartIndex,
		len(ranges),
		draft.Preset.Container,
	)
	if err != nil {
		return Preview{}, err
	}

	now := s.now()
	jobs := make([]queue.Job, len(ranges))
	for i, chapterRange := range ranges {
		duration, err := chapterRange.ApproximateDuration(draft.Media.Chapters, draft.Media.Duration)
		if err != nil {
			return Preview{}, fmt.Errorf("calculate job %d duration: %w", i+1, err)
		}
		jobs[i] = queue.Job{
			ID:              s.nextID(now, i),
			CreatedAt:       now,
			Input:           draft.Input,
			Output:          outputs[i],
			Preset:          draft.Preset.DisplayName,
			PresetFile:      draft.Preset.ImportFile,
			Container:       draft.Preset.Container,
			ChapterStart:    chapterRange.Start,
			ChapterEnd:      chapterRange.End,
			DurationSeconds: int64(duration.Round(time.Second) / time.Second),
			AudioSelections: append([]queue.AudioSelection{}, draft.AudioSelections...),
			Subtitles:       append([]int{}, draft.Subtitles...),
		}
		if err := jobs[i].Validate(); err != nil {
			return Preview{}, fmt.Errorf("job %d: %w", i+1, err)
		}
	}
	collisions, err := previewCollisions(jobs)
	if err != nil {
		return Preview{}, err
	}
	preview := Preview{Jobs: jobs, Collisions: collisions, ExcludedChapters: slices.Clone(draft.ExcludedChapters)}
	slices.Sort(preview.ExcludedChapters)
	if first := slices.Min(draft.SelectedChapters); first > 1 {
		preview.Excluded = &media.ChapterRange{Start: 1, End: first - 1}
	}
	if draft.ExcludeFinal {
		preview.ExcludedFinal = &media.ChapterRange{
			Start: len(draft.Media.Chapters),
			End:   len(draft.Media.Chapters),
		}
	}
	return preview, nil
}

func (s *Service) RenamePreview(preview Preview, names []string) (Preview, error) {
	if len(names) != len(preview.Jobs) {
		return Preview{}, fmt.Errorf("one output file name is required for each preview job")
	}
	jobs := slices.Clone(preview.Jobs)
	for i, name := range names {
		output, err := naming.RenameOutput(jobs[i].Output, name)
		if err != nil {
			return Preview{}, fmt.Errorf("output %d: %w", i+1, err)
		}
		for _, previous := range jobs[:i] {
			if strings.EqualFold(previous.Output, output) {
				return Preview{}, fmt.Errorf("duplicate output file name %q", name)
			}
		}
		jobs[i].Output = output
		if err := jobs[i].Validate(); err != nil {
			return Preview{}, fmt.Errorf("output %d: %w", i+1, err)
		}
	}
	collisions, err := previewCollisions(jobs)
	if err != nil {
		return Preview{}, err
	}
	preview.Jobs = jobs
	preview.Collisions = collisions
	return preview, nil
}

func previewCollisions(jobs []queue.Job) ([]string, error) {
	var collisions []string
	for _, job := range jobs {
		info, err := os.Stat(job.Output)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("stat planned output %s: %w", job.Output, err)
		}
		if input, err := os.Stat(job.Input); err == nil && os.SameFile(input, info) {
			return nil, fmt.Errorf("output %q refers to the input file", job.Output)
		}
		collisions = append(collisions, job.Output)
	}
	return collisions, nil
}

func (preview Preview) NextIndex(draft Draft) (int, error) {
	outputs := make([]string, len(preview.Jobs))
	for i, job := range preview.Jobs {
		outputs[i] = job.Output
	}
	next, err := naming.NextIndex(draft.Base, draft.Preset.Container, outputs, nil)
	if err != nil {
		return 0, err
	}
	return max(draft.StartIndex, next), nil
}

// ChapterRanges は除外を適用した、HandBrakeCLIへ渡せる連続範囲を返す。
func (draft Draft) ChapterRanges() ([]media.ChapterRange, error) {
	finalChapter := len(draft.Media.Chapters)
	selected := draft.SelectedChapters
	excluded := slices.Clone(draft.ExcludedChapters)
	if draft.ExcludeFinal {
		if finalChapter < 2 {
			return nil, fmt.Errorf("the only chapter cannot be excluded")
		}
		selected = withoutChapter(selected, finalChapter)
		if !slices.Contains(excluded, finalChapter) {
			excluded = append(excluded, finalChapter)
		}
	}
	return media.RangesExcludingChapters(selected, finalChapter, excluded)
}

func withoutChapter(chapters []int, excluded int) []int {
	result := make([]int, 0, len(chapters))
	for _, chapter := range chapters {
		if chapter != excluded {
			result = append(result, chapter)
		}
	}
	return result
}

func (s *Service) AddPreview(preview Preview, overwriteApproved bool) error {
	if len(preview.Jobs) == 0 {
		return fmt.Errorf("preview contains no jobs")
	}
	if len(preview.Collisions) > 0 && !overwriteApproved {
		return fmt.Errorf("%d existing outputs require explicit overwrite approval", len(preview.Collisions))
	}
	return s.QueueStore.AppendJobs(preview.Jobs...)
}

func (s *Service) Queue() (queue.Queue, error) {
	if s.QueueStore == nil {
		return queue.Queue{}, fmt.Errorf("queue store is nil")
	}
	return s.QueueStore.Load()
}

func (s *Service) DeleteQueuedJob(id string) error {
	if s.QueueStore == nil {
		return fmt.Errorf("queue store is nil")
	}
	return s.QueueStore.DeleteJob(id)
}

func (s *Service) DeleteQueuedJobs(ids []string) error {
	if s.QueueStore == nil {
		return fmt.Errorf("queue store is nil")
	}
	return s.QueueStore.DeleteJobs(ids)
}

func (s *Service) ClearCompletedJobs() error {
	if s.QueueStore == nil {
		return fmt.Errorf("queue store is nil")
	}
	return s.QueueStore.ClearCompleted()
}

func (s *Service) MoveQueuedJob(id string, delta int) error {
	if s.QueueStore == nil {
		return fmt.Errorf("queue store is nil")
	}
	return s.QueueStore.MoveJob(id, delta)
}

func (s *Service) MoveQueuedJobTo(id string, destination int) error {
	if s.QueueStore == nil {
		return fmt.Errorf("queue store is nil")
	}
	return s.QueueStore.MoveJobTo(id, destination)
}

func (s *Service) MoveQueuedJobsBefore(ids []string, beforeID string) error {
	if s.QueueStore == nil {
		return fmt.Errorf("queue store is nil")
	}
	return s.QueueStore.MoveJobsBefore(ids, beforeID)
}

func (s *Service) CurrentSettings() config.Settings {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return config.Settings{
		Version:         config.Version,
		InputDirectory:  s.InputDirectory,
		OutputDirectory: s.OutputDirectory,
		ChapterInterval: media.FormatChapterInterval(s.ChapterInterval),
	}
}

func (s *Service) UpdateSettings(settings config.Settings) error {
	if err := settings.ValidateDirectories(); err != nil {
		return err
	}
	interval, err := media.ParseChapterInterval(settings.ChapterInterval)
	if err != nil {
		return err
	}
	if s.SettingsStore.Path == "" {
		return fmt.Errorf("settings store is not configured")
	}
	if err := s.SettingsStore.Save(settings); err != nil {
		return err
	}
	s.settingsMu.Lock()
	s.InputDirectory = settings.InputDirectory
	s.OutputDirectory = settings.OutputDirectory
	s.ChapterInterval = interval
	s.settingsMu.Unlock()
	return nil
}

func (s *Service) outputSettings() (string, time.Duration) {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.OutputDirectory, s.ChapterInterval
}

func validateSubtitles(selected []int, available []media.SubtitleTrack) error {
	known := make(map[int]struct{}, len(available))
	for _, track := range available {
		known[track.Number] = struct{}{}
	}
	seen := make(map[int]struct{}, len(selected))
	for _, number := range selected {
		if _, ok := known[number]; !ok {
			return fmt.Errorf("selected subtitle track %d does not exist", number)
		}
		if _, duplicate := seen[number]; duplicate {
			return fmt.Errorf("subtitle track %d is selected more than once", number)
		}
		seen[number] = struct{}{}
	}
	return nil
}

func (s *Service) nextID(now time.Time, index int) string {
	sequence := s.sequence.Add(1)
	return fmt.Sprintf("%s-%06d-%04d", now.Format("20060102T150405.000000000"), sequence, index+1)
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}
