package control

import (
	"math"
	"time"

	"chapterbrake/internal/handbrake"
)

const (
	fpsSampleInterval  = time.Second
	fpsAverageWindow   = 30 * time.Second
	fpsHistoryWindow   = 5 * time.Minute
	fpsHistoryInterval = 10 * time.Second
)

type FPSPoint struct {
	TimestampMS int64   `json:"timestamp_ms"`
	FPS         float64 `json:"fps"`
	Segment     int     `json:"segment"`
}

type EncodingSpeed struct {
	AverageFPS30s    *float64   `json:"average_fps_30s,omitempty"`
	JobAverageFPS    *float64   `json:"job_average_fps,omitempty"`
	CapturedAtMS     int64      `json:"captured_at_ms"`
	LastProgressAtMS int64      `json:"last_progress_at_ms"`
	History          []FPSPoint `json:"history"`
}

type fpsSample struct {
	at  time.Time
	fps float64
}

// Controller.mu の下で操作し、現在ジョブの直近の速度だけをメモリに保持する。
type encodingSpeedTracker struct {
	recent          []fpsSample
	history         []FPSPoint
	latest          *FPSPoint
	jobAverage      *float64
	lastProgressAt  time.Time
	highestProgress float64
	pass            int
	segment         int
}

func (tracker *encodingSpeedTracker) begin(now time.Time) {
	*tracker = encodingSpeedTracker{lastProgressAt: now}
}

// 一時停止を越えて速度の線をつながず、再開後の測定だけで30秒平均を計算する。
func (tracker *encodingSpeedTracker) resume(now time.Time) {
	if latest := tracker.latest; latest != nil &&
		(len(tracker.history) == 0 || tracker.history[len(tracker.history)-1].TimestampMS != latest.TimestampMS) {
		tracker.history = append(tracker.history, *latest)
	}
	tracker.recent = nil
	tracker.latest = nil
	tracker.lastProgressAt = now
	tracker.segment++
}

func (tracker *encodingSpeedTracker) record(now time.Time, progress handbrake.Progress) {
	if progress.State != "WORKING" {
		return
	}
	if tracker.pass != 0 && tracker.pass != progress.Pass {
		tracker.resume(now)
		tracker.highestProgress = 0
		tracker.jobAverage = nil
	}
	tracker.pass = progress.Pass
	if progress.Fraction > tracker.highestProgress {
		tracker.highestProgress = progress.Fraction
		tracker.lastProgressAt = now
	}
	if validFPS(progress.RateAvg) {
		average := *progress.RateAvg
		tracker.jobAverage = &average
	}
	if !validFPS(progress.Rate) {
		return
	}
	if count := len(tracker.recent); count > 0 && now.Sub(tracker.recent[count-1].at) < fpsSampleInterval {
		return
	}
	first := 0
	for first < len(tracker.recent) && tracker.recent[first].at.Before(now.Add(-fpsAverageWindow)) {
		first++
	}
	tracker.recent = append(tracker.recent[first:], fpsSample{at: now, fps: *progress.Rate})
	point := FPSPoint{TimestampMS: now.UnixMilli(), FPS: *tracker.average(now), Segment: tracker.segment}
	tracker.latest = &point
	cutoff := now.Add(-fpsHistoryWindow).UnixMilli()
	first = 0
	for first < len(tracker.history) && tracker.history[first].TimestampMS < cutoff {
		first++
	}
	tracker.history = tracker.history[first:]
	count := len(tracker.history)
	if count == 0 || tracker.history[count-1].Segment != point.Segment || point.TimestampMS-tracker.history[count-1].TimestampMS >= fpsHistoryInterval.Milliseconds() {
		tracker.history = append(tracker.history, point)
	}
}

func (tracker *encodingSpeedTracker) average(now time.Time) *float64 {
	var sum float64
	count := 0
	cutoff := now.Add(-fpsAverageWindow)
	for _, sample := range tracker.recent {
		if !sample.at.Before(cutoff) {
			sum += sample.fps
			count++
		}
	}
	if count == 0 {
		return nil
	}
	average := sum / float64(count)
	return &average
}

func (tracker *encodingSpeedTracker) snapshot(now time.Time, paused bool) *EncodingSpeed {
	if tracker.lastProgressAt.IsZero() {
		return nil
	}
	view := &EncodingSpeed{
		JobAverageFPS:    tracker.jobAverage,
		CapturedAtMS:     now.UnixMilli(),
		LastProgressAtMS: tracker.lastProgressAt.UnixMilli(),
		History:          []FPSPoint{},
	}
	if !paused {
		view.AverageFPS30s = tracker.average(now)
	}
	cutoff := now.Add(-fpsHistoryWindow).UnixMilli()
	for _, point := range tracker.history {
		if point.TimestampMS >= cutoff {
			view.History = append(view.History, point)
		}
	}
	if latest := tracker.latest; latest != nil && latest.TimestampMS >= cutoff &&
		(len(view.History) == 0 || view.History[len(view.History)-1].TimestampMS != latest.TimestampMS) {
		view.History = append(view.History, *latest)
	}
	return view
}

func validFPS(value *float64) bool {
	return value != nil && *value >= 0 && !math.IsNaN(*value) && !math.IsInf(*value, 0)
}
