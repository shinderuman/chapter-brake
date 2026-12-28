import assert from "node:assert/strict";
import test from "node:test";

import {
  advanceFileGroup,
  apiErrorMessage,
  audioSummary,
  canDeleteJob,
  chapterOutputDurations,
  chapterOutputRanges,
  createAnalysisID,
  defaultGroupBase,
  deletableQueueJobIDs,
  encodingSpeedView,
  fileSize,
  formatDuration,
  formatProgress,
  invalidOutputNameIndices,
  moveFileInOrder,
  normalizeArray,
  outputName,
  outputStem,
  progressPercent,
  queueBulkMoveRequest,
  queueJobState,
  queuePosition,
  queueProgress,
  registeredInputDirectories,
  runtimeLabel,
  selectedGroupFiles,
  settingsPayload,
  updateCurrentETA,
  updateQueueETA,
} from "./model.mjs";

test("file groups can interleave multiple files from the same folder", () => {
  const files = [{ Path: "/input/A 下/1.mkv" }, { Path: "/input/A 下/2.mkv" }, { Path: "/input/A 上/1.mkv" }];
  const reordered = moveFileInOrder(files, 2, 1);
  assert.deepEqual(reordered.map(file => file.Path), ["/input/A 下/1.mkv", "/input/A 上/1.mkv", "/input/A 下/2.mkv"]);
  assert.equal(files[1].Path, "/input/A 下/2.mkv");
  assert.equal(moveFileInOrder(reordered, 0, -1), reordered);
  assert.equal(moveFileInOrder(reordered, 1, 1), reordered);
});

test("group file selection distinguishes identical file names and retains surviving order", () => {
  const first = { Name: "00000.mkv", Path: "/input/A/00000.mkv", Size: 1 };
  const second = { Name: "00001.mkv", Path: "/input/A/00001.mkv", Size: 2 };
  const third = { Name: "00000.mkv", Path: "/input/B/00000.mkv", Size: 3 };
  const folders = [{ Name: "A/", files: [first, second] }, { Name: "B/", files: [third] }, { Name: "空/", files: [] }];
  const chosen = new Set([first.Path, second.Path, third.Path]);
  assert.deepEqual(selectedGroupFiles(folders, chosen), [{ ...first, FolderName: "A/" }, { ...second, FolderName: "A/" }, { ...third, FolderName: "B/" }]);
  assert.deepEqual(selectedGroupFiles(folders, chosen, [third, first]), [{ ...third, FolderName: "B/" }, { ...first, FolderName: "A/" }, { ...second, FolderName: "A/" }]);
  assert.deepEqual(selectedGroupFiles(folders, new Set([first.Path, second.Path]), [third, second]), [{ ...second, FolderName: "A/" }, { ...first, FolderName: "A/" }]);
  assert.deepEqual(selectedGroupFiles(folders.slice(0, 1), chosen), [{ ...first, FolderName: "A/" }, { ...second, FolderName: "A/" }]);
});

test("group title uses the longest common text of the first two selected folders only", () => {
  assert.equal(defaultGroupBase([{Name: "A 下/"}, {Name: "A 上/"}, {Name: "別作品/"}]), "A");
  assert.equal(defaultGroupBase([{Name: "A-1/"}, {Name: "A-2/"}]), "A");
  assert.equal(defaultGroupBase([{Name: "上 作品名/"}, {Name: "下 作品名/"}]), "作品名");
  assert.equal(defaultGroupBase([{Name: "X 共通タイトル 1/"}, {Name: "Y 共通タイトル 2/"}]), "共通タイトル");
  assert.equal(defaultGroupBase([{Name: "がくえん 1/"}, {Name: "がくえん 2/"}]), "がくえん");
  assert.equal(defaultGroupBase([{Name: "ABC/"}, {Name: "XYZ/"}]), "ABC");
  assert.equal(defaultGroupBase([{Name: "A/"}, {Name: "B/"}, {Name: "A/"}]), "A");
  assert.equal(defaultGroupBase([{Name: "B/"}, {Name: "A/"}]), "B");
  assert.equal(defaultGroupBase([{Name: "A-1/"}, {Name: "B-2/"}]), "A-1");
  assert.equal(defaultGroupBase([{Name: "A.1/"}, {Name: "B.2/"}]), "A.1");
  assert.equal(defaultGroupBase([{Name: "A 下/"}]), "A 下");
});

test("file groups inherit the registered base name, output number and chapter interval", () => {
  const group = { parentDirectory: "/input", base: "A", index: 0, nextIndex: null, files: [{ Path: "/input/A 上/1.mkv" }, { Path: "/input/A 上/2.mkv" }, { Path: "/input/A 下/1.mkv" }] };
  const first = advanceFileGroup(group, { base: "B", start_index: 7, chapter_interval: "22:50" }, { added: 3, next_index: 10 });
  assert.equal(first.files[first.index].Path, "/input/A 上/2.mkv");
  assert.equal(first.nextIndex, 10);
  assert.equal(first.chapterInterval, "22:50");
  assert.equal(first.base, "B");
  assert.equal(group.base, "A");
  assert.equal(group.index, 0);
  const second = advanceFileGroup(first, { base: "C", start_index: 1, chapter_interval: "23:40" }, { added: 1, next_index: 2 });
  assert.equal(second.files[second.index].Path, "/input/A 下/1.mkv");
  assert.equal(second.base, "C");
  assert.equal(second.nextIndex, 2);
  assert.equal(second.chapterInterval, "23:40");
  assert.equal(second.parentDirectory, "/input");
  assert.equal(advanceFileGroup(second, { base: "C", start_index: 2, chapter_interval: "23:40" }, { added: 2, next_index: 4 }), null);
  assert.equal(advanceFileGroup({ ...group, files: group.files.slice(0, 1) }, { base: "A", start_index: 1, chapter_interval: "22:50" }, { added: 1 }), null);
});

test("file groups use the confirmed next number after suffix or unnumbered outputs", () => {
  const group = { index: 0, files: [{}, {}] };
  const draft = { base: "foo", start_index: 1, chapter_interval: "23:40" };
  assert.equal(advanceFileGroup(group, draft, { added: 4, next_index: 3 }).nextIndex, 3);
  assert.equal(advanceFileGroup(group, draft, { added: 1, next_index: 1 }).nextIndex, 1);
  assert.equal(advanceFileGroup(group, draft, { added: 4 }).nextIndex, 5);
});

test("output filename editing preserves arbitrary stems and rejects duplicate or invalid names", () => {
  assert.equal(outputStem("/output/番組/番組_01_特別編.A.mkv"), "番組_01_特別編.A");
  assert.equal(outputStem("/output/番組/番組.mkv"), "番組");
  assert.deepEqual([...invalidOutputNameIndices(["foo_01_A", "foo_01_B", "自由な名前", "foo"])], []);
  assert.deepEqual([...invalidOutputNameIndices(["same", "SAME", "", " ", "../x", ".", "..", "a\0b"])], [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual([...invalidOutputNameIndices(["ガ", "カ\u3099"])], [0, 1]);
});

test("registered directory markers follow pending and retained completed jobs", () => {
  const queue = {
    jobs: [{ input: "/input/A 下/source.mkv" }, { input: "/input/A 下/source.mkv" }],
    completed: [{ input: "/input/A 上/source.mkv" }, { input: "/input/A 下/source.mkv" }],
  };
  assert.deepEqual([...registeredInputDirectories(queue)], ["/input/A 下", "/input/A 上"]);
  assert.deepEqual([...registeredInputDirectories({ ...queue, completed: [] })], ["/input/A 下"]);
  assert.deepEqual([...registeredInputDirectories({ jobs: [], completed: queue.completed })], ["/input/A 上", "/input/A 下"]);
  assert.deepEqual([...registeredInputDirectories({ jobs: [] })], []);
});

test("bulk queue selection excludes the active job and uses the pending queue order", () => {
  const jobs = [{ id: "current" }, { id: "waiting-first" }, { id: "waiting-second" }];
  assert.deepEqual(deletableQueueJobIDs(jobs, { running: true, current: { job_id: "current" } }), ["waiting-first", "waiting-second"]);
  assert.deepEqual(deletableQueueJobIDs(jobs, { running: false }), ["current", "waiting-first", "waiting-second"]);
  assert.deepEqual(deletableQueueJobIDs([], { running: true, current: { job_id: "current" } }), []);
});

test("duration and file-size formatting", () => {
  assert.equal(formatDuration(0), "0:00");
  assert.equal(formatDuration(1421), "23:41");
  assert.equal(formatDuration(5690), "1:34:50");
  assert.equal(formatDuration(-1), "--:--");
  assert.equal(fileSize(1936423), "1.8 MiB");
  assert.equal(progressPercent(-1), 0);
  assert.equal(progressPercent(0.7459), 75);
  assert.equal(progressPercent(2), 100);
});

test("current and total progress include completed durations and the active fraction", () => {
  const queue = {
    completed: [{ id: "done", duration_seconds: 200 }],
    jobs: [{ id: "active", duration_seconds: 400 }, { id: "waiting", duration_seconds: 200 }],
  };
  const runtime = { running: true, current: { job_id: "active", stage: "handbrake", progress: 0.5 } };
  assert.deepEqual(queueProgress(queue, runtime), { current: 0.5, total: 0.5 });
  assert.deepEqual(queueProgress(queue, { ...runtime, current: { ...runtime.current, encoding_paused: true } }), { current: 0.5, total: 0.5 });
  assert.deepEqual(queueProgress(queue, { running: false, queue_paused: true }), { current: null, total: 0.25 });
  assert.deepEqual(queueProgress({ ...queue, completed: [] }, runtime), { current: 0.5, total: 1 / 3 });
  assert.deepEqual(queueProgress({ ...queue, jobs: [queue.jobs[0]] }, runtime), { current: 0.5, total: 2 / 3 });
  assert.deepEqual(queueProgress(queue, { ...runtime, current: { ...runtime.current, job_id: "done" } }), { current: null, total: 0.25 });
});

test("queue progress falls back to job counts for legacy durations", () => {
  const queue = { jobs: [{ id: "active", duration_seconds: 1200 }, { id: "legacy" }], completed: [{ id: "done", duration_seconds: 600 }] };
  const runtime = { running: true, current: { job_id: "active", stage: "handbrake", progress: 0.5 } };
  assert.deepEqual(queueProgress(queue, runtime), { current: 0.5, total: 0.5 });
  assert.deepEqual(queueProgress({ jobs: [] }, null), { current: null, total: null });
  assert.deepEqual(queueProgress({ jobs: queue.jobs }, null), { current: null, total: 0 });
});

test("postprocessing preserves current progress and total reaches 100 only on completion", () => {
  const job = { id: "active", duration_seconds: 100 };
  const queue = { jobs: [job] };
  const runtime = { running: true, current: { job_id: "active", stage: "ffprobe-before", progress: 0 } };
  assert.deepEqual(queueProgress(queue, runtime), { current: 1, total: 0.999 });
  assert.deepEqual(queueProgress(queue, { ...runtime, current: { ...runtime.current, stage: "verify" } }), { current: 1, total: 0.999 });
  assert.deepEqual(queueProgress({ jobs: [], completed: [job] }, runtime), { current: null, total: 1 });
  assert.deepEqual(queueProgress(queue, { ...runtime, current: { ...runtime.current, stage: "validate" } }), { current: 0, total: 0 });
  assert.equal(formatProgress(null), "—");
  assert.equal(formatProgress(0.005), "0.5%");
  assert.equal(formatProgress(0.99999), "99.9%");
  assert.equal(formatProgress(1), "100.0%");
});

test("encoding speed uses the latest server history and detects a lack of progress", () => {
  const now = 600_000;
  const current = { stage: "handbrake", encoding_speed: {
    captured_at_ms: now, last_progress_at_ms: now - 2_000,
    average_fps_30s: 17.2, job_average_fps: 26.9,
    history: [{ timestamp_ms: now - 301_000, fps: 30, segment: 0 }, { timestamp_ms: now - 10_000, fps: 20, segment: 0 }, { timestamp_ms: now - 1_000, fps: 17.2, segment: 0 }],
  } };
  const runtime = { running: true, current };
  const view = encodingSpeedView(runtime, now, true);
  assert.equal(view.average, 17.2);
  assert.equal(view.jobAverage, 26.9);
  assert.deepEqual(view.history.map(point => point.fps), [20, 17.2]);
  assert.equal(view.status, "進捗更新 2秒前");
  assert.equal(view.statusStyle, "active");
  const stalled = encodingSpeedView(runtime, now + 31_000, true);
  assert.equal(stalled.average, null);
  assert.equal(stalled.status, "進捗更新 33秒前");
  assert.equal(stalled.statusStyle, "stale");
  const paused = encodingSpeedView({ ...runtime, current: { ...current, encoding_paused: true } }, now + 60_000, true);
  assert.equal(paused.average, null);
  assert.equal(paused.status, "一時停止中");
  assert.equal(paused.statusStyle, "idle");
  assert.equal(encodingSpeedView(runtime, now, false).status, "再接続中");
  assert.equal(encodingSpeedView(runtime, now, false).average, null);
  assert.equal(encodingSpeedView({ running: true, current: { stage: "scan" } }, now, true).status, "エンコード準備・後処理中");
});

test("zero FPS remains measurable and missing FPS remains unavailable", () => {
  const current = { stage: "handbrake", encoding_speed: { last_progress_at_ms: 1000, average_fps_30s: 0, history: [{timestamp_ms: 1000, fps: 0, segment: 0}] } };
  assert.equal(encodingSpeedView({ running: true, current }, 1000, true).average, 0);
  assert.equal(encodingSpeedView({ running: true, current: {stage: "handbrake"} }, 1000, true).average, null);
});

test("queue ETA changes at most every 30 seconds during continuous progress", () => {
  const jobs = [{ id: "job-1" }, { id: "job-2" }];
  const runtime = { running: true, current: { job_id: "job-1", stage: "handbrake" }, queue_eta_seconds: 103_261 };
  const first = updateQueueETA(null, runtime, jobs, 1000);
  assert.equal(first.text, "28時間42分");

  const changed = { ...runtime, queue_eta_seconds: 103_999 };
  assert.equal(updateQueueETA(first, changed, jobs, 30_999), first);
  const next = updateQueueETA(first, changed, jobs, 31_000);
  assert.equal(next.text, "28時間54分");
  assert.equal(updateQueueETA(next, { ...runtime, queue_eta_seconds: 15 }, jobs, 61_000).text, "1分");
});

test("queue ETA immediately follows job, queue, pause and availability changes", () => {
  const jobs = [{ id: "job-1" }, { id: "job-2" }];
  const runtime = { running: true, current: { job_id: "job-1", stage: "handbrake", encoding_paused: false }, queue_eta_seconds: 3600 };
  const first = updateQueueETA(null, runtime, jobs, 0);
  const changed = { ...runtime, queue_eta_seconds: 120 };
  assert.equal(updateQueueETA(first, changed, [...jobs, { id: "job-3" }], 100).text, "2分");
  assert.equal(updateQueueETA(first, { ...changed, current: { ...runtime.current, job_id: "job-2" } }, jobs.slice(1), 100).text, "2分");
  assert.equal(updateQueueETA(first, { ...changed, current: { ...runtime.current, encoding_paused: true } }, jobs, 100).text, "2分");
  assert.equal(updateQueueETA(first, { ...changed, current: { ...runtime.current, stage: "verify" } }, jobs, 100).text, "2分");
  assert.equal(updateQueueETA(first, { ...runtime, running: false }, jobs, 100), null);
  assert.equal(updateQueueETA(first, { ...runtime, queue_eta_seconds: 0 }, jobs, 100), null);
  assert.equal(updateQueueETA(null, changed, jobs, 100).text, "2分");
});

test("current job ETA uses the current job estimate independently of the queue", () => {
  const runtime = { running: true, current: { job_id: "job-1", stage: "handbrake", eta_seconds: 391 }, queue_eta_seconds: 3600 };
  const first = updateCurrentETA(null, runtime, 1000);
  assert.equal(first.text, "7分");
  const changed = { ...runtime, current: { ...runtime.current, eta_seconds: 182 } };
  assert.equal(updateCurrentETA(first, changed, 30_999), first);
  assert.equal(updateCurrentETA(first, changed, 31_000).text, "4分");
  assert.equal(updateCurrentETA(first, { ...changed, current: { ...changed.current, job_id: "job-2" } }, 1001).text, "4分");
  assert.equal(updateCurrentETA(first, { ...changed, current: { ...changed.current, eta_seconds: 0 } }, 1001), null);
  assert.equal(updateCurrentETA(first, { ...runtime, running: false }, 1001), null);
});

test("analysis ID uses random values available on LAN HTTP origins", () => {
  const cryptoSource = {
    getRandomValues(bytes) {
      bytes.forEach((_, index) => { bytes[index] = index; });
      return bytes;
    },
  };
  assert.equal(createAnalysisID(cryptoSource), "000102030405060708090a0b0c0d0e0f");
  assert.throws(() => createAnalysisID(null), /解析IDを生成できません/);
});

test("queue position and settings request", () => {
  assert.equal(queuePosition(["job-1", "job-3", "job-2"], "job-2"), 2);
  assert.equal(queuePosition(["job-1"], "missing"), -1);
  assert.deepEqual(settingsPayload({
    input_directory: "/input",
    output_directory: "/output",
    chapter_interval: "23:40",
  }), {
    input_directory: "/input",
    output_directory: "/output",
    chapter_interval: "23:40",
  });
});

test("bulk movement uses the next unselected job as the destination", () => {
  const selected = ["b", "d"];
  assert.deepEqual(queueBulkMoveRequest(["a", "d", "b", "c", "e"], "d", selected), { ids: selected, before_id: "c" });
  assert.deepEqual(queueBulkMoveRequest(["a", "c", "d", "e", "b"], "b", selected), { ids: selected, before_id: "" });
  assert.deepEqual(queueBulkMoveRequest(["a", "b", "c", "d", "e"], "b", selected), { ids: selected, before_id: "c" });
  assert.equal(queueBulkMoveRequest(["a", "b", "d", "c"], "c", selected), null);
  assert.equal(queueBulkMoveRequest(["a", "b"], "b", ["b"]), null);
});

test("chapter output durations follow the current checkbox selection", () => {
  const chapters = [
    { number: 1, start_seconds: 0 },
    { number: 2, start_seconds: 120 },
    { number: 3, start_seconds: 300 },
    { number: 4, start_seconds: 540 },
  ];
  assert.deepEqual([...chapterOutputDurations(chapters, 600, [1, 3], false)], [[1, 300], [3, 300]]);
  assert.deepEqual([...chapterOutputDurations(chapters, 600, [1, 2, 4], true)], [[1, 120], [2, 420]]);
});

test("chapter exclusions split ranges while retaining manually selected boundaries", () => {
  assert.deepEqual(chapterOutputRanges(21, [1, 8, 15], false, [1, 8, 15]), [{start: 2, end: 7}, {start: 9, end: 14}, {start: 16, end: 21}]);
  assert.deepEqual(chapterOutputRanges(21, [1, 16], false, [4]), [{start: 1, end: 3}, {start: 5, end: 15}, {start: 16, end: 21}]);
  assert.deepEqual(chapterOutputRanges(2, [1], true, [1]), []);
  const chapters = Array.from({length: 21}, (_, i) => ({number: i + 1, start_seconds: i * 60}));
  assert.deepEqual([...chapterOutputDurations(chapters, 1260, [1, 8, 15], false, [1, 8, 15])], [[2, 360], [9, 360], [16, 360]]);
});

test("audio summary supports selected and no-audio jobs", () => {
  assert.equal(audioSummary({ audio_selections: [{ track: 1, quality: "high" }, { track: 3, quality: "standard" }] }), "Track 1: 高音質, Track 3: 低音質");
  assert.equal(audioSummary({ audio_selections: [] }), "なし");
});

test("runtime labels distinguish pause and failure", () => {
  assert.equal(runtimeLabel(null), "待機中");
  assert.equal(runtimeLabel({ queue_paused: true }), "キュー一時停止");
  assert.equal(runtimeLabel({ running: true, current: {} }), "エンコード実行中");
  assert.equal(runtimeLabel({ running: true, current: { encoding_paused: true } }), "エンコード一時停止");
  assert.equal(runtimeLabel({ failure: { message: "failed" } }), "異常停止");
});

test("queue row state and delete boundary", () => {
  const job = { id: "job-1" };
  const running = { running: true, current: { job_id: "job-1", encoding_paused: false } };
  assert.equal(queueJobState(job, running), "実行中");
  assert.equal(queueJobState(job, { ...running, current: { ...running.current, encoding_paused: true } }), "一時停止");
  assert.equal(queueJobState(job, {
    failure: { message: "failed" },
    persistent_state: { job_id: "job-1" },
  }), "異常停止");
  assert.equal(queueJobState({ id: "job-2" }, running), "待機");
  assert.equal(canDeleteJob(job, running), false);
  assert.equal(canDeleteJob({ id: "job-2" }, running), true);
});

test("path, arrays, and structured errors", () => {
  assert.equal(outputName("/Volumes/Movies/作品 #01.mkv"), "作品 #01.mkv");
  assert.deepEqual(normalizeArray(null), []);
  assert.deepEqual(normalizeArray([1, 2]), [1, 2]);
  assert.equal(apiErrorMessage({ payload: { error: { message: "構造化エラー" } } }), "構造化エラー");
});
