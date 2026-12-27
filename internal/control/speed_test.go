package control

import (
	"testing"
	"time"

	"chapterbrake/internal/handbrake"
)

func speedProgress(fraction, rate float64) handbrake.Progress {
	average := 26.9
	return handbrake.Progress{State: "WORKING", Fraction: fraction, Pass: 1, Rate: &rate, RateAvg: &average}
}

func TestEncodingSpeedAveragesAndProgressAge(t *testing.T) {
	start := time.Date(2026, 12, 28, 2, 0, 0, 0, time.UTC)
	var tracker encodingSpeedTracker
	tracker.begin(start)
	tracker.record(start, speedProgress(0.1, 30))
	tracker.record(start.Add(time.Second/2), speedProgress(0.11, 100))
	tracker.record(start.Add(10*time.Second), speedProgress(0.2, 20))
	tracker.record(start.Add(20*time.Second), speedProgress(0.2, 10))
	view := tracker.snapshot(start.Add(20*time.Second), false)
	if view.AverageFPS30s == nil || *view.AverageFPS30s != 20 || view.JobAverageFPS == nil || *view.JobAverageFPS != 26.9 {
		t.Fatalf("averages = %#v", view)
	}
	if view.LastProgressAtMS != start.Add(10*time.Second).UnixMilli() || len(view.History) != 3 || view.History[2].FPS != 20 {
		t.Fatalf("speed history = %#v", view)
	}
	view = tracker.snapshot(start.Add(35*time.Second), false)
	if view.AverageFPS30s == nil || *view.AverageFPS30s != 15 {
		t.Fatalf("30-second window = %#v", view)
	}
	view = tracker.snapshot(start.Add(51*time.Second), false)
	if view.AverageFPS30s != nil || len(view.History) != 3 {
		t.Fatalf("stale sample = %#v", view)
	}
}

func TestEncodingSpeedPauseResumeAndNewJob(t *testing.T) {
	start := time.Date(2026, 12, 28, 2, 0, 0, 0, time.UTC)
	var tracker encodingSpeedTracker
	tracker.begin(start)
	tracker.record(start, speedProgress(0.1, 30))
	tracker.record(start.Add(time.Second), speedProgress(0.2, 20))
	paused := tracker.snapshot(start.Add(2*time.Second), true)
	if paused.AverageFPS30s != nil || len(paused.History) != 2 {
		t.Fatalf("paused history = %#v", paused)
	}
	resumedAt := start.Add(6 * time.Second)
	tracker.resume(resumedAt)
	tracker.record(resumedAt.Add(time.Second), speedProgress(0.2, 0))
	resumed := tracker.snapshot(resumedAt.Add(time.Second), false)
	if resumed.AverageFPS30s == nil || *resumed.AverageFPS30s != 0 || resumed.LastProgressAtMS != resumedAt.UnixMilli() || len(resumed.History) != 3 {
		t.Fatalf("resumed = %#v", resumed)
	}
	if resumed.History[1].Segment == resumed.History[2].Segment {
		t.Fatal("pause gap must break the graph line")
	}
	tracker.begin(resumedAt.Add(time.Minute))
	next := tracker.snapshot(resumedAt.Add(time.Minute), false)
	if next.AverageFPS30s != nil || next.JobAverageFPS != nil || len(next.History) != 0 {
		t.Fatalf("new job inherited previous FPS = %#v", next)
	}
}

func TestEncodingSpeedHistoryIsBoundedAndPassesAreSeparated(t *testing.T) {
	start := time.Date(2026, 12, 28, 2, 0, 0, 0, time.UTC)
	var tracker encodingSpeedTracker
	tracker.begin(start)
	for second := 0; second <= 600; second++ {
		tracker.record(start.Add(time.Duration(second)*time.Second), speedProgress(0.3, 30))
	}
	now := start.Add(600 * time.Second)
	view := tracker.snapshot(now, false)
	if len(view.History) > 32 || len(tracker.recent) > 31 || view.History[0].TimestampMS < now.Add(-fpsHistoryWindow).UnixMilli() {
		t.Fatalf("history=%d recent=%d", len(view.History), len(tracker.recent))
	}
	secondPass := speedProgress(0.01, 12)
	secondPass.Pass = 2
	tracker.record(now.Add(time.Second), secondPass)
	view = tracker.snapshot(now.Add(time.Second), false)
	if view.AverageFPS30s == nil || *view.AverageFPS30s != 12 || view.LastProgressAtMS != now.Add(time.Second).UnixMilli() ||
		view.History[len(view.History)-2].Segment == view.History[len(view.History)-1].Segment {
		t.Fatalf("second pass = %#v", view)
	}
	tracker.record(now.Add(2*time.Second), handbrake.Progress{State: "WORKDONE"})
	if tracker.snapshot(now.Add(2*time.Second), false).LastProgressAtMS != view.LastProgressAtMS {
		t.Fatal("work-done event changed progress timestamp")
	}
}
