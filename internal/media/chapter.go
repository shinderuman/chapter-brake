package media

import (
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	DefaultEpisodeInterval     = 23*time.Minute + 40*time.Second
	ShortFinalChapterThreshold = 2 * time.Second
)

type Chapter struct {
	Number int
	Start  time.Duration
	Title  string
}

type ChapterRange struct {
	Start int
	End   int
}

type Approximation struct {
	Starts     []int
	TailMerged bool
}

func FinalChapterDuration(chapters []Chapter, total time.Duration) (time.Duration, error) {
	if err := ValidateChapters(chapters); err != nil {
		return 0, err
	}
	last := chapters[len(chapters)-1]
	if total < last.Start {
		return 0, fmt.Errorf("media duration %s is before final chapter start %s", total, last.Start)
	}
	return total - last.Start, nil
}

func HasShortFinalChapter(chapters []Chapter, total time.Duration) (bool, error) {
	if len(chapters) < 2 {
		if err := ValidateChapters(chapters); err != nil {
			return false, err
		}
		return false, nil
	}
	duration, err := FinalChapterDuration(chapters, total)
	if err != nil {
		return false, err
	}
	return duration <= ShortFinalChapterThreshold, nil
}

// ParseChapterInterval parses a positive M:SS interval. Minutes may exceed 59.
func ParseChapterInterval(value string) (time.Duration, error) {
	if value == "" || value != strings.TrimSpace(value) {
		return 0, fmt.Errorf("chapter interval must use M:SS format: %q", value)
	}
	parts := strings.Split(value, ":")
	if len(parts) != 2 || parts[0] == "" || len(parts[1]) != 2 {
		return 0, fmt.Errorf("chapter interval must use M:SS format: %q", value)
	}
	minutes, err := strconv.ParseUint(parts[0], 10, 64)
	if err != nil {
		return 0, fmt.Errorf("chapter interval minutes must be a non-negative integer: %q", value)
	}
	seconds, err := strconv.ParseUint(parts[1], 10, 8)
	if err != nil || seconds > 59 {
		return 0, fmt.Errorf("chapter interval seconds must be between 00 and 59: %q", value)
	}
	secondsDuration := time.Duration(seconds) * time.Second
	maxMinutes := uint64((math.MaxInt64 - int64(secondsDuration)) / int64(time.Minute))
	if minutes > maxMinutes {
		return 0, fmt.Errorf("chapter interval is too large: %q", value)
	}
	interval := time.Duration(minutes)*time.Minute + secondsDuration
	if interval <= 0 {
		return 0, fmt.Errorf("chapter interval must be positive: %q", value)
	}
	return interval, nil
}

// FormatChapterInterval formats an interval as total minutes and two-digit seconds.
func FormatChapterInterval(interval time.Duration) string {
	if interval <= 0 || interval%time.Second != 0 {
		return ""
	}
	totalSeconds := int64(interval / time.Second)
	return fmt.Sprintf("%d:%02d", totalSeconds/60, totalSeconds%60)
}

func (r ChapterRange) ApproximateDuration(chapters []Chapter, total time.Duration) (time.Duration, error) {
	if err := ValidateChapters(chapters); err != nil {
		return 0, err
	}
	if r.Start < 1 || r.End < r.Start || r.End > len(chapters) {
		return 0, fmt.Errorf("invalid chapter range %d-%d", r.Start, r.End)
	}
	start := chapters[r.Start-1].Start
	end := total
	if r.End < len(chapters) {
		end = chapters[r.End].Start
	}
	if end < start {
		return 0, fmt.Errorf("range duration is negative")
	}
	return end - start, nil
}

func ValidateChapters(chapters []Chapter) error {
	if len(chapters) == 0 {
		return fmt.Errorf("media has no chapters")
	}
	for i, chapter := range chapters {
		wantNumber := i + 1
		if chapter.Number != wantNumber {
			return fmt.Errorf("chapter %d has number %d, want %d", i+1, chapter.Number, wantNumber)
		}
		if chapter.Start < 0 {
			return fmt.Errorf("chapter %d has negative start time", chapter.Number)
		}
		if i > 0 && chapter.Start <= chapters[i-1].Start {
			return fmt.Errorf("chapter %d start must be after chapter %d", chapter.Number, chapters[i-1].Number)
		}
	}
	return nil
}

// ApproximateStarts selects chapter starts nearest to repeated interval targets.
// Equal distances choose the earlier chapter. A final-chapter candidate is
// kept attached to the preceding output when the complete remaining tail is
// already close enough to one interval.
func ApproximateStarts(chapters []Chapter, total, interval time.Duration) (Approximation, error) {
	if err := ValidateChapters(chapters); err != nil {
		return Approximation{}, err
	}
	if total < chapters[len(chapters)-1].Start {
		return Approximation{}, fmt.Errorf("media duration %s is before final chapter start %s", total, chapters[len(chapters)-1].Start)
	}
	if interval <= 0 {
		return Approximation{}, fmt.Errorf("interval must be positive")
	}

	selected := []int{chapters[0].Number}
	currentIndex := 0
	for currentIndex < len(chapters)-1 {
		target := chapters[currentIndex].Start + interval
		if target >= total {
			return Approximation{Starts: selected, TailMerged: currentIndex < len(chapters)-1}, nil
		}
		bestIndex := currentIndex + 1
		bestDistance := durationDistance(chapters[bestIndex].Start, target)
		for i := bestIndex + 1; i < len(chapters); i++ {
			distance := durationDistance(chapters[i].Start, target)
			if distance < bestDistance {
				bestIndex = i
				bestDistance = distance
			}
		}
		if bestIndex == len(chapters)-1 &&
			total-chapters[currentIndex].Start <= interval+interval/2 {
			return Approximation{Starts: selected, TailMerged: true}, nil
		}
		selected = append(selected, chapters[bestIndex].Number)
		currentIndex = bestIndex
	}
	return Approximation{Starts: selected}, nil
}

func durationDistance(a, b time.Duration) time.Duration {
	if a >= b {
		return a - b
	}
	return b - a
}

func RangesFromStarts(selected []int, finalChapter int) ([]ChapterRange, error) {
	if finalChapter < 1 {
		return nil, fmt.Errorf("final chapter must be at least 1")
	}
	if len(selected) == 0 {
		return nil, fmt.Errorf("at least one chapter start must be selected")
	}

	starts := append([]int(nil), selected...)
	sort.Ints(starts)
	for i, start := range starts {
		if start < 1 || start > finalChapter {
			return nil, fmt.Errorf("selected chapter %d is outside 1-%d", start, finalChapter)
		}
		if i > 0 && start == starts[i-1] {
			return nil, fmt.Errorf("selected chapter %d is duplicated", start)
		}
	}

	ranges := make([]ChapterRange, len(starts))
	for i, start := range starts {
		end := finalChapter
		if i+1 < len(starts) {
			end = starts[i+1] - 1
		}
		ranges[i] = ChapterRange{Start: start, End: end}
	}
	return ranges, nil
}

// RangesExcludingChapters は開始位置で分けた範囲から除外チャプターを取り除く。
func RangesExcludingChapters(selected []int, finalChapter int, excluded []int) ([]ChapterRange, error) {
	ranges, err := RangesFromStarts(selected, finalChapter)
	if err != nil {
		return nil, err
	}
	exclusions := make(map[int]struct{}, len(excluded))
	for _, chapter := range excluded {
		if chapter < 1 || chapter > finalChapter {
			return nil, fmt.Errorf("excluded chapter %d is outside 1-%d", chapter, finalChapter)
		}
		if _, exists := exclusions[chapter]; exists {
			return nil, fmt.Errorf("excluded chapter %d is duplicated", chapter)
		}
		exclusions[chapter] = struct{}{}
	}
	result := make([]ChapterRange, 0, len(ranges))
	for _, current := range ranges {
		start := current.Start
		for chapter := current.Start; chapter <= current.End; chapter++ {
			if _, excluded := exclusions[chapter]; !excluded {
				continue
			}
			if start < chapter {
				result = append(result, ChapterRange{Start: start, End: chapter - 1})
			}
			start = chapter + 1
		}
		if start <= current.End {
			result = append(result, ChapterRange{Start: start, End: current.End})
		}
	}
	if len(result) == 0 {
		return nil, fmt.Errorf("at least one non-excluded chapter is required")
	}
	return result, nil
}

func ChapterDurations(chapters []Chapter, total time.Duration) ([]time.Duration, error) {
	if err := ValidateChapters(chapters); err != nil {
		return nil, err
	}
	if total < chapters[len(chapters)-1].Start {
		return nil, fmt.Errorf("media duration %s is before final chapter start %s", total, chapters[len(chapters)-1].Start)
	}
	durations := make([]time.Duration, len(chapters))
	for i := range chapters {
		end := total
		if i+1 < len(chapters) {
			end = chapters[i+1].Start
		}
		durations[i] = end - chapters[i].Start
	}
	return durations, nil
}

// OutputDurations returns the complete duration produced from each selected
// chapter start. Unselected chapters have no value.
func OutputDurations(chapters []Chapter, total time.Duration, selected []int, finalChapter int) ([]time.Duration, []bool, error) {
	if err := ValidateChapters(chapters); err != nil {
		return nil, nil, err
	}
	ranges, err := RangesFromStarts(selected, finalChapter)
	if err != nil {
		return nil, nil, err
	}
	return OutputDurationsForRanges(chapters, total, ranges)
}

// OutputDurationsForRanges は実際に出力する範囲の開始行へ参考時間を設定する。
func OutputDurationsForRanges(chapters []Chapter, total time.Duration, ranges []ChapterRange) ([]time.Duration, []bool, error) {
	durations := make([]time.Duration, len(chapters))
	available := make([]bool, len(chapters))
	for _, chapterRange := range ranges {
		duration, err := chapterRange.ApproximateDuration(chapters, total)
		if err != nil {
			return nil, nil, err
		}
		durations[chapterRange.Start-1] = duration
		available[chapterRange.Start-1] = true
	}
	return durations, available, nil
}

// ElapsedFromPreviousSelection returns each chapter's elapsed time from the
// nearest selected chapter at or before it. Chapters before the first selection
// have no elapsed value.
func ElapsedFromPreviousSelection(chapters []Chapter, selected []int) ([]time.Duration, []bool, error) {
	if err := ValidateChapters(chapters); err != nil {
		return nil, nil, err
	}
	if _, err := RangesFromStarts(selected, len(chapters)); err != nil {
		return nil, nil, err
	}

	startSet := make(map[int]struct{}, len(selected))
	for _, number := range selected {
		startSet[number] = struct{}{}
	}

	elapsed := make([]time.Duration, len(chapters))
	available := make([]bool, len(chapters))
	var base time.Duration
	haveBase := false
	for i, chapter := range chapters {
		if _, ok := startSet[chapter.Number]; ok {
			base = chapter.Start
			haveBase = true
		}
		if haveBase {
			elapsed[i] = chapter.Start - base
			available[i] = true
		}
	}
	return elapsed, available, nil
}
