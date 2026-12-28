export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
  const rounded = Math.round(seconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const remaining = rounded % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${String(remaining).padStart(2, "0")}`;
  return `${minutes}:${String(remaining).padStart(2, "0")}`;
}

export function updateQueueETA(previous, runtime, jobs, now) {
  if (!runtime?.running) return null;

  const key = JSON.stringify([
    runtime.current?.job_id,
    runtime.current?.stage,
    runtime.current?.encoding_paused,
    jobs.map(job => job.id),
  ]);
  return updateETA(previous, runtime.queue_eta_seconds, key, now);
}

export function updateCurrentETA(previous, runtime, now) {
  if (!runtime?.running || !runtime.current?.job_id) return null;
  const current = runtime.current;
  const key = JSON.stringify([current.job_id, current.stage, current.encoding_paused]);
  return updateETA(previous, current.eta_seconds, key, now);
}

function updateETA(previous, seconds, key, now) {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  if (previous?.key === key && now - previous.updatedAt < 30_000) return previous;

  const minutes = Math.ceil(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const text = hours > 0 ? `${hours}時間${minutes % 60}分` : `${minutes}分`;
  return { key, updatedAt: now, text };
}

export function fileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = bytes / 1024;
  let unit = units[0];
  for (let index = 1; index < units.length && value >= 1024; index += 1) {
    value /= 1024;
    unit = units[index];
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${unit}`;
}

export function progressPercent(value) {
  return Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 100);
}

// エンコード後のタイトル設定・検証中も、エンコード済みの進捗を維持する。
const encodedStages = new Set([
  "ffprobe-before", "derive-title", "mkvpropedit", "ffmpeg-metadata", "title",
  "ffprobe-after", "verify", "remove-encode-temp", "publish", "sync-output-directory", "close-log",
]);

export function queueProgress(queue, runtime) {
  const pending = normalizeArray(queue?.jobs);
  const completed = normalizeArray(queue?.completed);
  const currentJob = runtime?.running && pending.find(job => job.id === runtime.current?.job_id);
  const current = currentJob
    ? (encodedStages.has(runtime.current.stage) ? 1 : Math.max(0, Math.min(1, Number(runtime.current.progress) || 0)))
    : null;

  const jobs = [...completed, ...pending];
  if (jobs.length === 0) return { current, total: null };
  if (pending.length === 0) return { current, total: 1 };

  // 旧ジョブの参考時間が不明な場合は全件を同じ重みで計算する。
  const knownDurations = jobs.every(job => Number.isFinite(job.duration_seconds) && job.duration_seconds > 0);
  const weight = job => knownDurations ? job.duration_seconds : 1;
  const totalWeight = jobs.reduce((sum, job) => sum + weight(job), 0);
  const completedWeight = completed.reduce((sum, job) => sum + weight(job), 0);
  const currentWeight = currentJob ? weight(currentJob) * current : 0;
  const total = (completedWeight + currentWeight) / totalWeight;
  return { current, total: Math.min(total, 0.999) };
}

export function formatProgress(fraction) {
  if (fraction == null) return "—";
  const percent = Math.round(fraction * 1000) / 10;
  return `${Math.min(percent, fraction < 1 ? 99.9 : 100).toFixed(1)}%`;
}

export function encodingSpeedView(runtime, now, connected) {
  const current = runtime?.running ? runtime.current : null;
  const speed = current?.encoding_speed;
  const history = normalizeArray(speed?.history).filter(point =>
    Number.isFinite(point.timestamp_ms) && point.timestamp_ms >= now - 300_000 && point.timestamp_ms <= now &&
    Number.isFinite(point.fps) && point.fps >= 0,
  );
  const age = Number.isFinite(speed?.last_progress_at_ms)
    ? Math.max(0, Math.floor((now - speed.last_progress_at_ms) / 1000))
    : null;
  const encoding = current?.stage === "handbrake";
  const paused = Boolean(current?.encoding_paused);
  const recent = history.at(-1);
  const average = encoding && !paused && connected && recent && now - recent.timestamp_ms <= 30_000
    && Number.isFinite(speed.average_fps_30s) && speed.average_fps_30s >= 0 ? speed.average_fps_30s : null;
  const jobAverage = Number.isFinite(speed?.job_average_fps) && speed.job_average_fps >= 0 ? speed.job_average_fps : null;
  let status = "計測中";
  let statusStyle = "idle";
  if (!connected) status = "再接続中";
  else if (!encoding) status = "エンコード準備・後処理中";
  else if (paused) status = "一時停止中";
  else if (age != null && (history.length > 0 || age >= 30)) {
    const elapsed = age < 60 ? `${age}秒` : `${Math.floor(age / 60)}分${age % 60}秒`;
    status = `進捗更新 ${elapsed}前`;
    statusStyle = age >= 30 ? "stale" : "active";
  }
  return { average, jobAverage, history, status, statusStyle };
}

export function createAnalysisID(cryptoSource = globalThis.crypto) {
  if (!cryptoSource?.getRandomValues) {
    throw new Error("このブラウザでは解析IDを生成できません");
  }
  const bytes = new Uint8Array(16);
  cryptoSource.getRandomValues(bytes);
  return [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
}

export function audioSummary(job) {
  const selections = normalizeArray(job?.audio_selections);
  if (selections.length === 0) return "なし";
  return selections.map(selection =>
    `Track ${selection.track}: ${selection.quality === "high" ? "高音質" : "低音質"}`,
  ).join(", ");
}

export function chapterOutputRanges(chapterCount, selectedChapters, excludeFinal, excludedChapters = []) {
  const finalChapter = chapterCount - (excludeFinal ? 1 : 0);
  const starts = [...new Set(normalizeArray(selectedChapters))]
    .filter(number => Number.isInteger(number) && number >= 1 && number <= finalChapter)
    .sort((left, right) => left - right);
  const excluded = new Set(normalizeArray(excludedChapters));
  const ranges = [];
  starts.forEach((number, index) => {
    const end = (starts[index + 1] ?? finalChapter + 1) - 1;
    let start = number;
    for (let chapter = number; chapter <= end; chapter++) {
      if (!excluded.has(chapter)) continue;
      if (start < chapter) ranges.push({ start, end: chapter - 1 });
      start = chapter + 1;
    }
    if (start <= end) ranges.push({ start, end });
  });
  return ranges;
}

export function chapterOutputDurations(chapters, totalSeconds, selectedChapters, excludeFinal, excludedChapters = []) {
  const items = normalizeArray(chapters);
  const ranges = chapterOutputRanges(items.length, selectedChapters, excludeFinal, excludedChapters);
  return new Map(ranges.map(range => {
    const start = items[range.start - 1].start_seconds;
    const end = items[range.end]?.start_seconds ?? totalSeconds;
    return [range.start, Math.max(0, end - start)];
  }));
}

export function runtimeLabel(runtime) {
  if (runtime?.failure) return "異常停止";
  if (runtime?.running && runtime.current?.encoding_paused) return "エンコード一時停止";
  if (runtime?.running) return "エンコード実行中";
  if (runtime?.queue_paused) return "キュー一時停止";
  return "待機中";
}

export function queueJobState(job, runtime) {
  if (runtime?.failure && runtime?.persistent_state?.job_id === job.id) {
    return "異常停止";
  }
  if (runtime?.running && runtime.current?.job_id === job.id) {
    return runtime.current.encoding_paused ? "一時停止" : "実行中";
  }
  return "待機";
}

export function outputName(path) {
  if (!path) return "";
  return path.split("/").filter(Boolean).at(-1) ?? path;
}

export function outputStem(path) {
  const name = outputName(path);
  const extension = name.lastIndexOf(".");
  return extension < 0 ? name : name.slice(0, extension);
}

export function invalidOutputNameIndices(names) {
  const invalid = new Set();
  const seen = new Map();
  names.forEach((name, index) => {
    if (!name.trim() || name === "." || name === ".." || name.includes("/") || name.includes("\0")) invalid.add(index);
    const key = name.normalize("NFC").toLowerCase();
    if (seen.has(key)) {
      invalid.add(seen.get(key));
      invalid.add(index);
    } else {
      seen.set(key, index);
    }
  });
  return invalid;
}

export function moveFileInOrder(files, from, to) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= files.length || to < 0 || to >= files.length || from === to) return files;
  const reordered = [...files];
  const [file] = reordered.splice(from, 1);
  reordered.splice(to, 0, file);
  return reordered;
}

export function selectedGroupFiles(folders, selectedPaths, previousOrder = []) {
  const remaining = new Map();
  for (const folder of folders) {
    for (const file of folder.files) {
      if (selectedPaths.has(file.Path)) remaining.set(file.Path, { ...file, FolderName: folder.Name });
    }
  }
  const ordered = [];
  for (const file of previousOrder) {
    if (!remaining.has(file.Path)) continue;
    ordered.push(remaining.get(file.Path));
    remaining.delete(file.Path);
  }
  return [...ordered, ...remaining.values()];
}

export function defaultGroupBase(folders) {
  const firstName = (folders[0]?.Name ?? "").replace(/\/$/, "");
  if (folders.length < 2) return firstName;
  // 選択順の最初の2件だけから、最長の連続した共通文字列を探す。
  const first = Array.from(firstName.normalize("NFC"));
  const second = Array.from((folders[1]?.Name ?? "").replace(/\/$/, "").normalize("NFC"));
  const matches = new Array(second.length + 1).fill(0);
  let longest = 0;
  let end = 0;
  for (let i = 1; i <= first.length; i++) {
    for (let j = second.length; j > 0; j--) {
      matches[j] = first[i - 1] === second[j - 1] ? matches[j - 1] + 1 : 0;
      if (matches[j] > longest) {
        longest = matches[j];
        end = i;
      }
    }
  }
  const title = first.slice(end - longest, end).join("").replace(/^[\s_-]+|[\s_-]+$/g, "");
  return !title || title === "." || title === ".." ? firstName : title;
}

export function advanceFileGroup(group, draft, result) {
  const index = group.index + 1;
  if (index >= group.files.length) return null;
  return { ...group, index, base: draft.base, nextIndex: result.next_index ?? draft.start_index + result.added, chapterInterval: draft.chapter_interval };
}

export function registeredInputDirectories(queue) {
  const directories = new Set();
  for (const job of [...normalizeArray(queue?.jobs), ...normalizeArray(queue?.completed)]) {
    if (typeof job.input !== "string" || !job.input.startsWith("/")) continue;
    const separator = job.input.lastIndexOf("/");
    directories.add(job.input.slice(0, separator) || "/");
  }
  return directories;
}

export function normalizeArray(value) {
  return Array.isArray(value) ? value : [];
}

export function apiErrorMessage(error) {
  if (error?.payload?.error?.message) return error.payload.error.message;
  return error?.message || "処理に失敗しました";
}

export function canDeleteJob(job, runtime) {
  return !(runtime?.running && runtime.current?.job_id === job.id);
}

export function deletableQueueJobIDs(jobs, runtime) {
  return normalizeArray(jobs).filter(job => canDeleteJob(job, runtime)).map(job => job.id);
}

export function queuePosition(jobIDs, id) {
  return normalizeArray(jobIDs).indexOf(id);
}

export function queueBulkMoveRequest(jobIDs, draggedID, selectedIDs) {
  const selected = new Set(selectedIDs);
  const position = queuePosition(jobIDs, draggedID);
  if (position < 0 || !selected.has(draggedID) || selected.size < 2) return null;
  const beforeID = jobIDs.slice(position + 1).find(id => !selected.has(id));
  return { ids: [...selected], before_id: beforeID ?? "" };
}

export function settingsPayload(values) {
  return {
    input_directory: String(values.input_directory ?? ""),
    output_directory: String(values.output_directory ?? ""),
    chapter_interval: String(values.chapter_interval ?? ""),
  };
}
