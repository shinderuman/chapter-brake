import {
  advanceFileGroup,
  apiErrorMessage,
  audioSummary,
  canDeleteJob,
  chapterOutputDurations,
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
} from "./model.mjs?v=queueselection1";

const main = document.querySelector("#main");
const queueSummary = document.querySelector("#queue-summary");
const completedSummary = document.querySelector("#queue-completed");
const queueControls = document.querySelector("#queue-controls");
const connectionStatus = document.querySelector("#connection-status");
const globalStatus = document.querySelector("#global-status");
const alertRegion = document.querySelector("#alert-region");
const toast = document.querySelector("#toast");
const confirmDialog = document.querySelector("#confirm-dialog");
const confirmTitle = document.querySelector("#confirm-title");
const confirmMessage = document.querySelector("#confirm-message");
const confirmButton = document.querySelector("#confirm-button");
const jobDialog = document.querySelector("#job-dialog");
const jobDialogTitle = document.querySelector("#job-dialog-title");
const jobDialogStatus = document.querySelector("#job-dialog-status");
const jobDialogContent = document.querySelector("#job-dialog-content");
const settingsDialog = document.querySelector("#settings-dialog");
const settingsForm = document.querySelector("#settings-form");
const queueCount = document.querySelector("#queue-count");
const completedCount = document.querySelector("#completed-count");
const clearCompleted = document.querySelector("#clear-completed");
const queueSelectAll = document.querySelector("#queue-select-all");
const queueClearSelection = document.querySelector("#queue-clear-selection");
const queueSelectedCount = document.querySelector("#queue-selected-count");
const deleteSelectedButton = document.querySelector("#delete-selected-jobs");
const currentProgress = document.querySelector("#current-progress");
const totalProgress = document.querySelector("#queue-progress");
const currentProgressBar = document.querySelector("#current-progress-bar");
const totalProgressBar = document.querySelector("#queue-progress-bar");
const currentETA = document.querySelector("#current-eta");
const queueETA = document.querySelector("#queue-eta");
const speedMonitor = document.querySelector("#encoding-speed-monitor");
const speedAverage = document.querySelector("#speed-average");
const speedJobAverage = document.querySelector("#speed-job-average");
const speedStatus = document.querySelector("#speed-status");
const speedHistory = document.querySelector("#speed-history");

let queueSortable = null;
let groupSortable = null;
let queueDragging = false;
let queueRenderKey = "";
let jobDialogRenderKey = "";
let displayedQueueETA = null;
let displayedCurrentETA = null;
let queueDeleteInProgress = false;
let speedSnapshot = null;
let speedReceivedAt = 0;

const state = {
  view: "files",
  status: null,
  queue: { version: 1, jobs: [] },
  runtime: null,
  files: null,
  presets: [],
  presetSource: "curated",
  draft: null,
  selectedJobID: null,
  logs: new Map(),
  busy: false,
  lastInputDirectory: null,
  fileScrollPositions: new Map(),
  selectedFolderPaths: [],
  selectedQueueJobIDs: new Set(),
  groupSetup: null,
  group: null,
  groupNamingConfirmed: false,
  previewOutputNames: [],
};

class APIError extends Error {
  constructor(message, status, payload) {
    super(message);
    this.status = status;
    this.payload = payload;
  }
}

async function api(path, options = {}) {
  const request = { ...options, headers: { Accept: "application/json", ...(options.headers || {}) } };
  if (request.body && typeof request.body !== "string") {
    request.headers["Content-Type"] = "application/json";
    request.body = JSON.stringify(request.body);
  }
  const response = await fetch(`./api${path}`, request);
  const isJSON = response.headers.get("content-type")?.includes("application/json");
  const payload = isJSON ? await response.json() : null;
  if (!response.ok) {
    throw new APIError(payload?.error?.message || `HTTP ${response.status}`, response.status, payload);
  }
  return response.status === 204 ? null : payload;
}

function escapeHTML(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function showToast(message, error = false) {
  toast.textContent = message;
  toast.classList.toggle("error", error);
  toast.classList.add("visible");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.remove("visible"), 3500);
}

function setBusy(message = "処理中…", showProgress = false) {
  state.busy = true;
  main.innerHTML = `
    <div class="loading">
      <div class="loading-content">
        <div class="spinner"></div>
        <strong>${escapeHTML(message)}</strong>
        ${showProgress ? `<div class="busy-progress-row"><progress class="busy-progress" aria-label="解析進捗 0%" max="100" value="0">0%</progress><strong class="busy-progress-value">0%</strong></div>` : ""}
      </div>
    </div>
  `;
}

function updateBusyProgress(value) {
  const progress = main.querySelector(".busy-progress");
  const label = main.querySelector(".busy-progress-value");
  if (!progress || !label) return;
  const percent = progressPercent(value);
  progress.value = percent;
  progress.textContent = `${percent}%`;
  progress.setAttribute("aria-label", `解析進捗 ${percent}%`);
  label.textContent = `${percent}%`;
}

function monitorAnalysisProgress(id) {
  let stopped = false;
  let timer;
  let requestController;
  const poll = async () => {
    if (stopped) return;
    requestController = new AbortController();
    try {
      const payload = await api(`/analysis-progress/${encodeURIComponent(id)}`, { signal: requestController.signal });
      updateBusyProgress(payload.progress);
    } catch (error) {
      if (!stopped && error.name !== "AbortError" && error.status !== 404) showToast(apiErrorMessage(error), true);
    } finally {
      requestController = null;
      if (!stopped) timer = setTimeout(poll, 200);
    }
  };
  timer = setTimeout(poll, 100);
  return () => {
    stopped = true;
    clearTimeout(timer);
    requestController?.abort();
  };
}

async function perform(action, busyMessage, showProgress = false) {
  if (state.busy) return;
  if (busyMessage) setBusy(busyMessage, showProgress);
  try {
    return await action();
  } catch (error) {
    showToast(apiErrorMessage(error), true);
    throw error;
  } finally {
    state.busy = false;
  }
}

function render() {
  groupSortable?.destroy();
  groupSortable = null;
  renderHeader();
  renderAlert();
  renderQueueSummary();
  switch (state.view) {
    case "files": renderFiles(); break;
    case "group-files": renderGroupFileSelection(); break;
    case "group-order": renderGroupOrder(); break;
    case "group-input": renderGroupInput(); break;
    case "presets": renderPresets(); break;
    case "naming": renderNaming(); break;
    case "chapters": renderChapters(); break;
    case "audio": renderAudio(); break;
    case "subtitles": renderSubtitles(); break;
    case "preview": renderPreview(); break;
    default: renderFiles();
  }
  decorateWorkflow();
}

function renderHeader() {
  const label = runtimeLabel(state.runtime);
  const now = performance.now();
  const progress = queueProgress(state.queue, state.runtime);
  updateRailProgress(currentProgress, currentProgressBar, progress.current);
  updateRailProgress(totalProgress, totalProgressBar, progress.total);
  displayedQueueETA = updateQueueETA(displayedQueueETA, state.runtime, normalizeArray(state.queue?.jobs), now);
  displayedCurrentETA = updateCurrentETA(displayedCurrentETA, state.runtime, now);
  if (globalStatus.textContent !== label) globalStatus.textContent = label;
  const queueText = displayedQueueETA ? `約${displayedQueueETA.text}` : "—";
  const currentText = displayedCurrentETA ? `約${displayedCurrentETA.text}` : "—";
  if (queueETA.textContent !== queueText) queueETA.textContent = queueText;
  if (currentETA.textContent !== currentText) currentETA.textContent = currentText;
  renderEncodingSpeed();
}

function renderEncodingSpeed() {
  speedMonitor.hidden = !state.runtime?.running;
  if (speedMonitor.hidden) return;

  const speed = state.runtime.current?.encoding_speed ?? null;
  const clock = performance.now();
  if (speed !== speedSnapshot) {
    speedSnapshot = speed;
    speedReceivedAt = clock;
  }
  // SSEが途絶えても、サーバー時刻を基準に進捗更新からの経過時間を表示する。
  const now = Number.isFinite(speed?.captured_at_ms) ? speed.captured_at_ms + clock - speedReceivedAt : Date.now();
  const view = encodingSpeedView(state.runtime, now, connectionStatus.classList.contains("online"));
  const average = view.average == null ? "—" : view.average.toFixed(1);
  const jobAverage = view.jobAverage == null ? "—" : view.jobAverage.toFixed(1);
  if (speedAverage.textContent !== average) speedAverage.textContent = average;
  if (speedJobAverage.textContent !== jobAverage) speedJobAverage.textContent = jobAverage;
  if (speedStatus.textContent !== view.status) speedStatus.textContent = view.status;
  if (speedStatus.dataset.state !== view.statusStyle) speedStatus.dataset.state = view.statusStyle;
  drawEncodingSpeedGraph(view, now);
}

function drawEncodingSpeedGraph(view, now) {
  const { width, height } = speedHistory.getBoundingClientRect();
  if (!width || !height) return;
  const dpr = window.devicePixelRatio || 1;
  const pixelWidth = Math.round(width * dpr);
  const pixelHeight = Math.round(height * dpr);
  if (speedHistory.width !== pixelWidth) speedHistory.width = pixelWidth;
  if (speedHistory.height !== pixelHeight) speedHistory.height = pixelHeight;
  const context = speedHistory.getContext("2d");
  if (!context) return;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, width, height);

  const colors = getComputedStyle(speedHistory);
  const gridColor = colors.getPropertyValue("--line").trim();
  const mutedColor = colors.getPropertyValue("--muted").trim();
  const lineColor = colors.getPropertyValue("--accent").trim();
  const maximum = Math.max(30, view.jobAverage ?? 0, ...view.history.map(point => point.fps));
  const maxFPS = Math.ceil(maximum / 10) * 10;
  const left = 28;
  const right = width - 4;
  const top = 6;
  const bottom = height - 6;
  const x = timestamp => right - (right - left) * (now - timestamp) / 300_000;
  const y = fps => bottom - (bottom - top) * fps / maxFPS;
  context.font = "10px system-ui, sans-serif";
  context.textBaseline = "middle";
  context.fillStyle = mutedColor;
  context.strokeStyle = gridColor;
  context.lineWidth = 1;
  for (const tick of [0, maxFPS / 2, maxFPS]) {
    context.fillText(String(tick), 0, y(tick));
    context.beginPath();
    context.moveTo(left, y(tick));
    context.lineTo(right, y(tick));
    context.stroke();
  }

  if (view.jobAverage != null) {
    context.strokeStyle = mutedColor;
    context.setLineDash([4, 4]);
    context.beginPath();
    context.moveTo(left, y(view.jobAverage));
    context.lineTo(right, y(view.jobAverage));
    context.stroke();
    context.setLineDash([]);
  }

  context.strokeStyle = lineColor;
  context.fillStyle = lineColor;
  context.lineWidth = 1.8;
  context.beginPath();
  let previous = null;
  for (const point of view.history) {
    if (!previous || point.segment !== previous.segment || point.timestamp_ms - previous.timestamp_ms > 20_000) {
      context.moveTo(x(point.timestamp_ms), y(point.fps));
    } else {
      context.lineTo(x(point.timestamp_ms), y(point.fps));
    }
    previous = point;
  }
  context.stroke();
  if (previous) {
    context.beginPath();
    context.arc(x(previous.timestamp_ms), y(previous.fps), 2.5, 0, Math.PI * 2);
    context.fill();
  }
}

function updateRailProgress(label, bar, fraction) {
  const text = formatProgress(fraction);
  const number = fraction == null ? text : text.slice(0, -1);
  const digits = label.querySelector("span");
  if (digits.textContent !== number) digits.textContent = number;
  const unit = label.querySelector("small");
  unit.hidden = fraction == null;
  const value = (fraction ?? 0) * 100;
  if (bar.value !== value) bar.value = value;
  if (bar.getAttribute("aria-valuetext") !== text) bar.setAttribute("aria-valuetext", text);
}

function renderAlert() {
  const failure = state.runtime?.failure;
  if (!failure) {
    alertRegion.replaceChildren();
    return;
  }
  alertRegion.innerHTML = `
    <span><strong>異常停止</strong> · ${escapeHTML(failure.stage)} · ${escapeHTML(failure.message)}</span>
    ${state.runtime?.persistent_state?.job_id ? `<button class="button small secondary" data-action="dismiss-alert" data-id="${escapeHTML(state.runtime.persistent_state.job_id)}">確認済みにする</button>` : ""}
  `;
}

function renderQueueSummary() {
  if (queueDragging) return;
  const jobs = normalizeArray(state.queue?.jobs);
  const completed = normalizeArray(state.queue?.completed);
  queueCount.textContent = String(jobs.length);
  completedCount.textContent = String(completed.length);
  clearCompleted.disabled = completed.length === 0;
  updateQueueSelection();
  const runtime = state.runtime;
  const renderKey = JSON.stringify({
    completed: completed.map(job => job.id),
    jobs: jobs.map(job => ({
      id: job.id,
      output: job.output,
      chapter_start: job.chapter_start,
      chapter_end: job.chapter_end,
      duration_seconds: job.duration_seconds,
      state: queueJobState(job, runtime),
      current: runtime?.current?.job_id === job.id,
      deletable: canDeleteJob(job, runtime),
    })),
    label: runtimeLabel(runtime),
    running: Boolean(runtime?.running),
    queue_paused: Boolean(runtime?.queue_paused),
    pause_after_current: Boolean(runtime?.pause_after_current),
    stage: runtime?.current?.stage || "",
    encoding_paused: Boolean(runtime?.current?.encoding_paused),
  });
  if (renderKey === queueRenderKey) return;
  queueRenderKey = renderKey;
  queueSortable?.destroy();
  queueSortable = null;
  completedSummary.innerHTML = completed.map((job, index) => renderQueueRow(job, index, runtime, true)).join("");
  const statusClass = runtime?.failure ? "failed" : runtime?.current?.encoding_paused || runtime?.queue_paused ? "paused" : runtime?.running ? "ready" : "waiting";
  const status = `<span class="status-chip queue-runtime-status ${statusClass}">${escapeHTML(runtimeLabel(runtime))}</span>`;
  const queueControl = runtime?.running ? currentControls(runtime, true) : jobs.length ? `<button class="button tiny" data-action="start-queue">${runtime?.queue_paused ? "キューを再開" : "キューを開始"}</button>` : "";
  queueControls.innerHTML = status + queueControl;
  if (jobs.length === 0) {
    queueSummary.innerHTML = completed.length > 0 ? "" : `<div class="queue-summary-empty">キューは空です</div>`;
    return;
  }
  queueSummary.innerHTML = jobs.map((job, index) => renderQueueRow(job, completed.length + index, runtime)).join("");
  updateQueueSelection();

  if (typeof window.Sortable !== "function") {
    showToast("キュー並び替えライブラリを読み込めません", true);
    return;
  }
  let draggedIDs = [];
  queueSortable = new window.Sortable(queueSummary, {
    handle: ".drag-handle",
    draggable: ".queue-mini:not(.not-draggable)",
    animation: 180,
    ghostClass: "queue-ghost",
    chosenClass: "queue-chosen",
    onStart: event => {
      queueDragging = true;
      const id = event.item.dataset.jobId;
      draggedIDs = state.selectedQueueJobIDs.has(id)
        ? jobs.filter(job => state.selectedQueueJobIDs.has(job.id)).map(job => job.id)
        : [id];
      if (draggedIDs.length > 1) event.item.querySelector(".queue-mini-status").textContent = `${draggedIDs.length}件移動`;
    },
    onMove: event => !event.related.classList.contains("current") || event.willInsertAfter,
    onEnd: async event => {
      const id = event.item.dataset.jobId;
      const jobIDs = [...queueSummary.querySelectorAll(".queue-mini")].map(item => item.dataset.jobId);
      const position = queuePosition(jobIDs, id);
      const previous = jobs.findIndex(job => job.id === id);
      try {
        if (previous === position) return;
        if (state.busy) {
          showToast("現在の画面処理が終わってから移動してください", true);
          return;
        }
        const bulk = queueBulkMoveRequest(jobIDs, id, draggedIDs);
        if (bulk) {
          await queueAction("/queue/jobs/bulk/move", { method: "POST", body: bulk });
        } else {
          await queueAction(`/queue/${encodeURIComponent(id)}/move`, { method: "POST", body: { position } });
        }
      } catch {
        try {
          await refreshQueue();
        } catch (error) {
          showToast(apiErrorMessage(error), true);
        }
      } finally {
        queueMicrotask(() => {
          queueDragging = false;
          queueRenderKey = "";
          renderQueueSummary();
        });
      }
    },
  });
}

function renderQueueRow(job, index, runtime, completed = false) {
  const status = completed ? "完了" : queueJobState(job, runtime);
  const current = !completed && !canDeleteJob(job, runtime);
  const selectable = !completed && !current;
  const selected = selectable && state.selectedQueueJobIDs.has(job.id);
  const rowClass = completed ? "completed not-draggable" : current ? "current not-draggable" : "";
  const name = escapeHTML(outputName(job.output));
  const id = escapeHTML(job.id);
  const rowContent = `
    <span class="queue-selection-mark" aria-hidden="true">${selectable ? selected ? "✓" : "·" : ""}</span>
    <span class="queue-mini-status">${String(index + 1).padStart(2, "0")} · ${escapeHTML(status)}</span>
    <strong title="${name}">${name}</strong>
    <small class="queue-mini-chapter">Ch. ${job.chapter_start}–${job.chapter_end}</small>
    <span class="queue-mini-duration" title="参考動画時間">約${formatDuration(job.duration_seconds)}</span>`;
  return `
    <article class="queue-mini ${rowClass}" data-job-id="${id}" data-selected="${selected}">
      ${selectable ? `<button class="queue-mini-main queue-mini-select" type="button" data-action="toggle-queue-selection" data-id="${id}" aria-label="${name}を一括操作対象に選択" aria-pressed="${selected}">${rowContent}</button>` : `<div class="queue-mini-main">${rowContent}</div>`}
      <div class="queue-mini-actions">
        ${selectable ? `<button class="drag-handle" type="button" aria-label="ドラッグして並び替え">↕</button>` : ""}
        <button class="queue-mini-detail" type="button" data-action="show-job" data-id="${id}" aria-label="${name}の詳細" title="詳細を表示">ⓘ</button>
      </div>
    </article>
  `;
}

function updateQueueSelection() {
  const eligible = deletableQueueJobIDs(state.queue?.jobs, state.runtime);
  state.selectedQueueJobIDs = new Set(eligible.filter(id => state.selectedQueueJobIDs.has(id)));
  const count = state.selectedQueueJobIDs.size;
  if (queueSelectedCount.textContent !== String(count)) queueSelectedCount.textContent = String(count);
  queueSelectAll.disabled = eligible.length === 0 || count === eligible.length;
  queueClearSelection.disabled = count === 0;
  deleteSelectedButton.disabled = count === 0 || queueDeleteInProgress;
  for (const button of queueSummary.querySelectorAll(".queue-mini-select")) {
    const selected = state.selectedQueueJobIDs.has(button.dataset.id);
    const row = button.closest(".queue-mini");
    row.dataset.selected = String(selected);
    button.setAttribute("aria-pressed", String(selected));
    button.querySelector(".queue-selection-mark").textContent = selected ? "✓" : "·";
    const handle = row.querySelector(".drag-handle");
    const label = selected && count > 1 ? `選択した${count}件をまとめて移動` : "ドラッグして並び替え";
    handle.setAttribute("aria-label", label);
    handle.title = label;
  }
}

function pageHeader(step, title, copy = "", actions = "") {
  return `
    <header class="page-header">
      <div>
        <p class="eyebrow">${escapeHTML(step)}</p>
        <h1>${escapeHTML(title)}</h1>
        ${copy ? `<p>${escapeHTML(copy)}</p>` : ""}
      </div>
      ${actions}
    </header>
  `;
}

const workflowSteps = ["入力", "プリセット", "出力名", "チャプター", "音声", "字幕", "確認"];
const workflowViews = ["files", "presets", "naming", "chapters", "audio", "subtitles", "preview"];

function decorateWorkflow() {
  if (!main.firstElementChild || main.firstElementChild.classList.contains("flow-layout")) return;
  const current = state.view.startsWith("group-") ? 0 : workflowViews.indexOf(state.view);
  const content = document.createElement("div");
  content.className = "flow-content";
  while (main.firstChild) content.append(main.firstChild);
  if (state.group) {
    const group = state.group;
    const file = group.files[group.index];
    const base = state.draft?.preset ? state.draft.base : group.base;
    const startIndex = state.draft?.preset ? state.draft.start_index : group.nextIndex;
    const banner = document.createElement("div");
    banner.className = "group-progress";
    banner.innerHTML = `<div><strong>連続登録 ${group.index + 1} / ${group.files.length}</strong><span>${escapeHTML(base)} · ${escapeHTML(file.FolderName)}${escapeHTML(file.Name)}</span>${startIndex !== null ? `<span>開始番号 ${startIndex}</span>` : ""}</div><button class="button tiny secondary" data-action="end-group">連続登録を終了</button>`;
    content.prepend(banner);
  }
  const rail = document.createElement("nav");
  rail.className = "flow-steps";
  rail.setAttribute("aria-label", "ジョブ追加手順");
  rail.innerHTML = workflowSteps.map((label, index) => {
    const skipped = index === 5 && state.draft?.preset?.container === "mp4";
    const enabled = index <= current && !skipped;
    return `<button type="button" class="${index === current ? "active" : ""} ${index < current ? "done" : ""}" data-action="go-workflow-step" data-step="${index}" ${enabled ? "" : "disabled"} ${index === current ? 'aria-current="step"' : ""}><b>${String(index + 1).padStart(2, "0")}</b>${label}</button>`;
  }).join("");
  const layout = document.createElement("div");
  layout.className = "flow-layout";
  layout.append(rail, content);
  main.append(layout);
}

async function goToWorkflowStep(index) {
  if (state.view === "group-order" && index === 0) {
    showGroupFileSelection();
    return;
  }
  if (state.view === "group-files" && index === 0) {
    showGroupFolderSelection();
    return;
  }
  const current = workflowViews.indexOf(state.view);
  if (!Number.isInteger(index) || index < 0 || index > current) return;
  if (index === 0) {
    await returnToInput();
    return;
  }
  if (!state.draft || (index === 5 && state.draft.preset?.container === "mp4")) return;
  state.view = workflowViews[index];
  if (index === 1) {
    await loadPresetSource("curated");
    return;
  }
  render();
}

async function returnToInput() {
  if (state.busy) return;
  state.draft = null;
  if (state.group) {
    state.view = "group-input";
    render();
    return;
  }
  await openFiles(state.lastInputDirectory);
}

function rememberFileScroll(anchorPath) {
  if (state.view !== "files" || !state.files?.directory) return;
  const anchor = [...main.querySelectorAll(".file-list [data-path]")].find(item => item.dataset.path === anchorPath);
  state.fileScrollPositions.set(state.files.directory, {
    top: window.scrollY,
    anchorPath: anchor?.dataset.path,
    anchorOffset: anchor?.getBoundingClientRect().top,
  });
}

function restoreFileScroll() {
  if (state.view !== "files") return;
  const saved = state.fileScrollPositions.get(state.files?.directory);
  const anchor = saved && [...main.querySelectorAll(".file-list [data-path]")].find(item => item.dataset.path === saved.anchorPath);
  const top = anchor ? window.scrollY + anchor.getBoundingClientRect().top - saved.anchorOffset : saved?.top ?? 0;
  window.scrollTo(0, Math.max(0, top));
}

async function openFiles(directory) {
  rememberFileScroll(directory);
  await perform(() => loadFiles(directory), "入力ファイルを読み込み中…");
  render();
  restoreFileScroll();
}

async function loadFiles(directory) {
  const suffix = directory ? `?directory=${encodeURIComponent(directory)}` : "";
  state.files = await api(`/files${suffix}`);
  state.lastInputDirectory = state.files.directory;
  state.selectedFolderPaths = [];
  state.groupSetup = null;
  state.view = "files";
}

function renderFiles() {
  const entries = normalizeArray(state.files?.entries);
  const canSelectFolders = !state.group && entries.some(entry => entry.IsDir && entry.Name !== "../");
  const registered = registeredInputDirectories(state.queue);
  main.innerHTML = `
    ${pageHeader("STEP 01", "入力MKVを選択", "フォルダを開き、解析するMKVファイルを選んでください。")}
    <div class="path-bar">${escapeHTML(state.files?.directory || "")}</div>
    ${canSelectFolders ? `<div class="folder-selection-bar"><span>連続登録するフォルダを選択</span><button id="folder-selection-next" class="button small secondary" data-action="selected-folders" disabled>フォルダを選択</button></div>` : ""}
    <div class="file-list">
      ${entries.map(entry => renderFileEntry(entry, canSelectFolders, registered)).join("") || (state.files?.unavailable ? `<div class="notice error">入力フォルダを読み込めませんでした。<button class="button small secondary" data-action="retry-files">再読み込み</button></div>` : `<div class="notice">このフォルダにMKVファイルはありません。</div>`)}
    </div>
  `;
  updateFolderSelectionControl();
}

function renderFileEntry(entry, canSelectFolders, registeredDirectories) {
  const isFolder = entry.IsDir && entry.Name !== "../";
  const registered = isFolder && registeredDirectories.has(entry.Path);
  const button = `<button class="list-card${registered ? " folder-registered" : ""}" data-action="${entry.IsDir ? "open-directory" : "analyze-file"}" data-path="${escapeHTML(entry.Path)}" ${isFolder ? "data-registration-folder" : ""}>
    <span class="file-entry-name"><strong>${escapeHTML(entry.Name)}</strong><small>${entry.IsDir ? "フォルダ" : "MKVファイル"}</small></span>
    <span class="file-entry-meta">${isFolder ? `<span class="folder-registered-badge" ${registered ? "" : "hidden"}>✓ 登録済み</span>` : ""}<span class="meta ${entry.IsDir ? "" : "file-size"}">${entry.IsDir ? "開く →" : fileSize(entry.Size)}</span></span>
  </button>`;
  if (!canSelectFolders || !entry.IsDir || entry.Name === "../") return button;
  return `<div class="folder-select-row"><input type="checkbox" name="group-folder" value="${escapeHTML(entry.Path)}" aria-label="${escapeHTML(entry.Name)}を連続登録に選択" ${state.selectedFolderPaths.includes(entry.Path) ? "checked" : ""}>${button}</div>`;
}

function updateRegisteredFolderMarkers() {
  if (state.view !== "files") return;
  const registered = registeredInputDirectories(state.queue);
  for (const folder of main.querySelectorAll("[data-registration-folder]")) {
    const marked = registered.has(folder.dataset.path);
    folder.classList.toggle("folder-registered", marked);
    const badge = folder.querySelector(".folder-registered-badge");
    if (badge.hidden === marked) badge.hidden = !marked;
  }
}

function updateFolderSelectionControl() {
  const button = main.querySelector("#folder-selection-next");
  if (!button) return;
  const count = state.selectedFolderPaths.length;
  button.disabled = count === 0;
  button.textContent = count === 0 ? "フォルダを選択" : `ファイルを選択（${count}フォルダ） →`;
}

async function openSelectedFolders() {
  const folders = state.selectedFolderPaths.map(path => state.files.entries.find(entry => entry.Path === path && entry.IsDir && entry.Name !== "../")).filter(Boolean);
  if (state.busy || folders.length === 0) return;
  rememberFileScroll(folders.at(-1).Path);
  const previous = state.groupSetup;
  await perform(async () => {
    const listed = await Promise.all(folders.map(async folder => {
      const payload = await api(`/files?directory=${encodeURIComponent(folder.Path)}`);
      return { ...folder, files: normalizeArray(payload.entries).filter(entry => !entry.IsDir) };
    }));
    const available = new Set(listed.flatMap(folder => folder.files.map(file => file.Path)));
    const selectedFilePaths = new Set([...(previous?.selectedFilePaths ?? [])].filter(path => available.has(path)));
    const sameFolders = previous?.folders.length === folders.length && folders.every((folder, index) => previous.folders[index].Path === folder.Path);
    state.groupSetup = {
      parentDirectory: state.files.directory,
      folders: listed,
      selectedFilePaths,
      files: selectedGroupFiles(listed, selectedFilePaths, previous?.files),
      base: sameFolders ? previous.base : defaultGroupBase(folders),
    };
    state.view = "group-files";
  }, "選択したフォルダのファイル一覧を読み込み中…");
  render();
  window.scrollTo(0, 0);
}

function groupSelectionSteps(current) {
  return `<nav class="group-selection-steps" aria-label="連続登録の手順">${["フォルダ選択", "ファイル選択", "作業順設定"].map((label, index) => `<span ${index === current ? 'aria-current="step"' : ""}>${label}</span>`).join('<span class="group-step-separator" aria-hidden="true">›</span>')}</nav>`;
}

function renderGroupFileSelection() {
  const setup = state.groupSetup;
  main.innerHTML = `
    ${groupSelectionSteps(1)}
    ${pageHeader("連続登録", "作業するファイルを選択", "各フォルダ内から処理するMKVをチェックしてください。")}
    <div class="folder-selection-bar group-file-selection-bar">
      <div class="group-selection-info"><button class="button small ghost" data-action="back-group-folders">‹ フォルダ選択</button><span>${setup.folders.length}フォルダ</span><strong id="group-file-count" aria-live="polite"></strong></div>
      <button id="group-file-selection-next" class="button small" data-action="selected-group-files" disabled>作業順を設定 →</button>
    </div>
    <div class="group-file-list">
      ${setup.folders.map((folder, index) => `
        <section class="group-file-section">
          <header><h2>${escapeHTML(folder.Name.replace(/\/$/, ""))}</h2><span class="group-folder-count" data-folder-index="${index}"></span></header>
          ${folder.files.map(file => `<label class="group-file-choice"><input type="checkbox" name="group-file" value="${escapeHTML(file.Path)}" aria-label="${escapeHTML(folder.Name)}${escapeHTML(file.Name)}を連続登録に選択" ${setup.selectedFilePaths.has(file.Path) ? "checked" : ""}><strong>${escapeHTML(file.Name)}</strong><span class="mono">${fileSize(file.Size)}</span></label>`).join("") || '<div class="group-file-empty">このフォルダにMKVファイルはありません。</div>'}
        </section>
      `).join("")}
    </div>
  `;
  updateGroupFileSelectionControl();
}

function updateGroupFileSelectionControl() {
  const setup = state.groupSetup;
  const count = setup.selectedFilePaths.size;
  main.querySelector("#group-file-count").textContent = `${count}ファイル選択`;
  const next = main.querySelector("#group-file-selection-next");
  next.disabled = count === 0;
  next.textContent = count ? `作業順を設定（${count}件） →` : "作業順を設定 →";
  for (const label of main.querySelectorAll("[data-folder-index]")) {
    const files = setup.folders[Number(label.dataset.folderIndex)].files;
    const checked = files.filter(file => setup.selectedFilePaths.has(file.Path)).length;
    label.textContent = `${checked} / ${files.length}件`;
  }
}

function openGroupOrder() {
  const setup = state.groupSetup;
  const files = selectedGroupFiles(setup.folders, setup.selectedFilePaths, setup.files);
  if (!files.length) return;
  setup.files = files;
  state.view = "group-order";
  render();
  window.scrollTo(0, 0);
}

function showGroupFileSelection() {
  state.view = "group-files";
  render();
  window.scrollTo(0, 0);
}

function showGroupFolderSelection() {
  state.view = "files";
  render();
  restoreFileScroll();
}

function renderGroupOrder() {
  const setup = state.groupSetup;
  main.innerHTML = `
    ${groupSelectionSteps(2)}
    ${pageHeader("連続登録", "作業順と共通タイトルを決める", "ファイルをドラッグして並べ、共通の出力ベース名を入力してください。")}
    <form id="group-order-form" class="panel">
      <div class="field group-base-field"><label for="group-base">共通の出力ベース名</label><input id="group-base" name="base" type="text" value="${escapeHTML(setup.base)}" required autocomplete="off"></div>
      <div class="group-selection-info group-order-count"><strong>${setup.files.length}ファイル</strong><span>ドラッグで並び替え</span></div>
      <div id="group-file-order-list" class="choice-list" aria-label="ファイルの作業順">
        ${setup.files.map((file, index) => `<div class="list-card group-file">
          <button type="button" class="drag-handle" aria-label="作業順をドラッグして変更">↕</button>
          <span class="group-file-name"><strong>${index + 1}. ${escapeHTML(file.Name)}</strong><small>${escapeHTML(file.FolderName)}</small></span>
          <span class="meta">${fileSize(file.Size)}</span>
        </div>`).join("")}
      </div>
      <div class="button-row split"><button type="button" class="button ghost" data-action="back-group-files">ファイル選択へ戻る</button><button type="submit" class="button">連続登録を開始</button></div>
    </form>
  `;
  if (typeof window.Sortable === "function") {
    groupSortable = new window.Sortable(main.querySelector("#group-file-order-list"), {
      handle: ".drag-handle",
      draggable: ".group-file",
      animation: 180,
      onEnd: event => {
        const { oldIndex, newIndex } = event;
        queueMicrotask(() => reorderGroupFiles(oldIndex, newIndex));
      },
    });
  }
}

function reorderGroupFiles(from, to) {
  state.groupSetup.files = moveFileInOrder(state.groupSetup.files, from, to);
  render();
}

function cancelGroupSetup() {
  state.groupSetup = null;
  showGroupFolderSelection();
}

async function startFileGroup(form) {
  if (state.busy || !state.groupSetup?.files.length) return;
  const base = new FormData(form).get("base");
  if (!base.trim() || base === "." || base === ".." || base.includes("/")) {
    showToast("有効な出力ベース名を入力してください", true);
    return;
  }
  const { parentDirectory, files } = state.groupSetup;
  state.group = { parentDirectory, files, base, index: 0, nextIndex: null, chapterInterval: null };
  state.groupSetup = null;
  state.draft = null;
  state.view = "group-input";
  await analyzeFile(files[0].Path);
}

function renderGroupInput() {
  const file = state.group.files[state.group.index];
  main.innerHTML = `
    ${pageHeader("STEP 01", "入力MKVを確認", "作業順で指定したファイルを解析します。")}
    <div class="path-bar">${escapeHTML(file.Path)}</div>
    <button class="list-card" data-action="analyze-file" data-path="${escapeHTML(file.Path)}"><span class="file-entry-name"><strong>${escapeHTML(file.Name)}</strong><small>${escapeHTML(file.FolderName)}</small></span><span class="meta">解析する →</span></button>
  `;
}

async function endFileGroup() {
  if (state.busy) return;
  const parentDirectory = state.group.parentDirectory;
  rememberFileScroll(parentDirectory);
  await perform(async () => {
    await loadFiles(parentDirectory);
    state.group = null;
    state.draft = null;
  }, "フォルダ選択へ戻っています…");
  render();
  restoreFileScroll();
}

async function analyzeFile(path) {
  if (state.busy) return;
  if (!state.group) state.groupSetup = null;
  rememberFileScroll(path);
  await perform(async () => {
    const analysisID = createAnalysisID();
    const draftRequest = api("/drafts", { method: "POST", body: { input: path, analysis_id: analysisID } });
    const stopProgress = monitorAnalysisProgress(analysisID);
    let draft;
    try {
      draft = await draftRequest;
      updateBusyProgress(1);
    } finally {
      stopProgress();
    }
    const interval = state.group?.chapterInterval;
    if (interval && interval !== draft.chapter_interval) {
      draft = await api(`/drafts/${draft.id}/chapters`, {
        method: "PUT",
        body: {
          interval,
          selected_chapters: draft.selected_chapters,
          excluded_chapters: draft.excluded_chapters,
          exclude_final: draft.exclude_final,
          approximate: true,
        },
      });
    }
    const payload = await api("/presets");
    state.draft = draft;
    state.groupNamingConfirmed = false;
    state.presets = normalizeArray(payload.presets);
    state.presetSource = "curated";
    state.view = "presets";
  }, "入力を解析中…", true);
  render();
  if (state.group) window.scrollTo(0, 0);
}

function renderPresets() {
  main.innerHTML = `
    ${pageHeader("STEP 02", state.presetSource === "curated" ? "My Presetsから選択" : "その他のプリセット", state.presetSource === "curated" ? "GUIエクスポート相当のプリセットを表示しています。" : "HandBrake標準プリセットから選択します。")}
    <div class="choice-list">
      ${state.presets.map(preset => `
        <button class="list-card" data-action="choose-preset" data-name="${escapeHTML(preset.name ?? preset.Name)}" data-source="${state.presetSource}">
          <span><strong>${escapeHTML(preset.name ?? preset.Name)}</strong><small>${escapeHTML(preset.summary ?? preset.Category ?? "")}</small></span>
          <span class="meta">${escapeHTML(preset.container ?? "")} →</span>
        </button>
      `).join("")}
    </div>
    <div class="button-row split">
      <button class="button ghost" data-action="back-files">入力選択へ戻る</button>
      ${state.presetSource === "curated" ? `<button class="button secondary" data-action="standard-presets">その他のプリセットから選ぶ</button>` : `<button class="button secondary" data-action="curated-presets">My Presetsへ戻る</button>`}
    </div>
  `;
}

async function loadPresetSource(source) {
  await perform(async () => {
    const payload = await api(`/presets${source === "standard" ? "?source=standard" : ""}`);
    state.presets = normalizeArray(payload.presets);
    state.presetSource = source;
  }, "プリセットを読み込み中…");
  render();
}

async function choosePreset(name, source) {
  await perform(async () => {
    const confirmedNaming = state.group && state.groupNamingConfirmed
      ? { base: state.draft.base, start_index: state.draft.start_index }
      : null;
    if (state.group && !state.draft.preset) {
      state.draft = await api(`/drafts/${state.draft.id}/naming`, {
        method: "PUT", body: { base: state.group.base, start_index: state.group.nextIndex ?? 1 },
      });
    }
    state.draft = await api(`/drafts/${state.draft.id}/preset`, {
      method: "PUT", body: { name, source },
    });
    if (confirmedNaming) {
      state.draft = await api(`/drafts/${state.draft.id}/naming`, {
        method: "PUT", body: confirmedNaming,
      });
    } else if (state.group?.nextIndex > state.draft.start_index) {
      state.draft = await api(`/drafts/${state.draft.id}/naming`, {
        method: "PUT", body: { base: state.draft.base, start_index: state.group.nextIndex },
      });
    }
    state.view = "naming";
  }, "プリセットを確認中…");
  render();
}

function renderNaming() {
  const outputRoot = state.draft?.preview?.jobs?.[0]?.output || "設定済みの出力先 / ベース名";
  main.innerHTML = `
    ${pageHeader("STEP 03", "出力名を決める", "入力したタイトルのフォルダを実行時に作成し、連番で保存します。")}
    <form id="naming-form" class="panel">
      <div class="form-grid">
        <div class="field full"><label for="base-name">出力ベース名</label><input id="base-name" name="base" type="text" value="${escapeHTML(state.draft.base)}" required autocomplete="off"></div>
        <div class="field"><label for="start-index">開始番号</label><input id="start-index" name="start_index" type="number" value="${state.draft.start_index}" min="1" required></div>
        <div class="field"><span class="field-label">形式</span><div class="status-chip ready">${escapeHTML(state.draft.preset?.container?.toUpperCase())}</div></div>
      </div>
      <div class="notice">出力例: ${escapeHTML(outputRoot)}</div>
      <div class="button-row split">
        <button class="button ghost" type="button" data-action="back-presets">プリセットへ戻る</button>
        <button class="button" type="submit">チャプター設定へ</button>
      </div>
    </form>
  `;
}

async function submitNaming(form) {
  const data = new FormData(form);
  await perform(async () => {
    state.draft = await api(`/drafts/${state.draft.id}/naming`, {
      method: "PUT",
      body: { base: data.get("base"), start_index: Number(data.get("start_index")) },
    });
    if (state.group) state.groupNamingConfirmed = true;
    state.view = "chapters";
  }, "出力名を保存中…");
  render();
}

function renderChapters() {
  const selected = new Set(normalizeArray(state.draft.selected_chapters));
  const excluded = new Set(normalizeArray(state.draft.excluded_chapters));
  if (state.draft.exclude_final) excluded.add(state.draft.chapters.at(-1)?.number);
  main.innerHTML = `
    ${pageHeader("STEP 04", "チャプター開始位置", "行のクリックで開始位置を切り替え、除外は除外チェックで指定してください。")}
    <form id="chapters-form">
      <div class="panel">
        <div class="form-grid">
          <div class="field"><label for="chapter-interval">区切り時間（分:秒）</label><input id="chapter-interval" name="interval" type="text" value="${escapeHTML(state.draft.chapter_interval)}" pattern="[0-9]+:[0-5][0-9]" required>
            <div class="chapter-interval-presets" aria-label="区切り時間のプリセット">
              ${["23:40", "22:50"].map(interval => `<button class="button tiny secondary" type="button" data-action="chapter-interval-preset" data-value="${interval}" aria-pressed="${state.draft.chapter_interval === interval}">${interval}</button>`).join("")}
            </div>
          </div>
          <div class="field"><span class="field-label">動画全体</span><div class="status-chip ready">${formatDuration(state.draft.duration_seconds)}</div></div>
        </div>
        <div class="button-row">
          <button class="button secondary" type="button" data-action="approximate-chapters">入力時間の近似値を選択</button>
          <button class="button secondary" type="button" data-action="clear-chapters">すべて外す</button>
        </div>
      </div>
      ${state.draft.tail_merged ? `<div id="tail-merged-notice" class="notice">最終チャプターは短い単体出力にせず、直前の出力へ結合されます。</div>` : ""}
      <label class="check-row">
        <input type="checkbox" name="exclude_final" ${state.draft.exclude_final ? "checked" : ""}>
        <span><strong>末尾の短いチャプターを除外</strong><small>2秒以下の場合は初期状態で有効になります。必要なチャプターなら解除できます。</small></span>
      </label>
      <div class="table-wrap">
        <table>
          <thead><tr><th>選択</th><th>除外</th><th class="mono">番号</th><th class="mono">開始</th><th class="mono">単体</th><th class="mono">出力合計</th><th>タイトル</th></tr></thead>
          <tbody>
            ${state.draft.chapters.map(chapter => `
              <tr data-chapter="${chapter.number}" class="${chapter.output_duration_seconds != null ? "selected-output" : ""} ${excluded.has(chapter.number) ? "excluded-chapter" : ""}">
                <td><input aria-label="Chapter ${chapter.number}を出力開始位置にする" type="checkbox" name="chapter" value="${chapter.number}" ${selected.has(chapter.number) ? "checked" : ""}></td>
                <td><input aria-label="Chapter ${chapter.number}を除外する" type="checkbox" name="exclude_chapter" value="${chapter.number}" ${excluded.has(chapter.number) ? "checked" : ""}></td>
                <td class="mono">${String(chapter.number).padStart(3, "0")}</td>
                <td class="mono">${formatDuration(chapter.start_seconds)}</td>
                <td class="mono">${formatDuration(chapter.duration_seconds)}</td>
                <td class="mono" data-output-duration>${chapter.output_duration_seconds == null ? "—" : formatDuration(chapter.output_duration_seconds)}</td>
                <td>${escapeHTML(chapter.title || "")}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
      <div class="button-row split">
        <button class="button ghost" type="button" data-action="back-naming">出力名へ戻る</button>
        <button class="button" type="submit">音声設定へ</button>
      </div>
    </form>
  `;
}

function chapterPayload(form, approximate = false) {
  const selected = [...form.querySelectorAll('input[name="chapter"]:checked')].map(input => Number(input.value));
  return {
    interval: form.elements.interval.value,
    selected_chapters: selected,
    excluded_chapters: selectedChapterExclusions(form),
    exclude_final: form.elements.exclude_final.checked,
    approximate,
  };
}

function selectedChapterExclusions(form) {
  const finalChapter = state.draft.chapters.at(-1)?.number;
  return [...form.querySelectorAll('input[name="exclude_chapter"]:checked')]
    .map(input => Number(input.value))
    .filter(number => !form.elements.exclude_final.checked || number !== finalChapter);
}

function refreshChapterOutputDurations(form) {
  const finalChapter = state.draft.chapters.at(-1)?.number;
  const excludeFinal = form.elements.exclude_final.checked;
  if (excludeFinal) {
    const finalInput = form.querySelector(`input[name="chapter"][value="${finalChapter}"]`);
    if (finalInput) finalInput.checked = false;
  }
  const selected = [...form.querySelectorAll('input[name="chapter"]:checked')].map(input => Number(input.value));
  const excludedChapters = selectedChapterExclusions(form);
  const excluded = new Set(excludedChapters);
  if (excludeFinal) excluded.add(finalChapter);
  const durations = chapterOutputDurations(
    state.draft.chapters,
    state.draft.duration_seconds,
    selected,
    excludeFinal,
    excludedChapters,
  );
  state.draft.selected_chapters = selected;
  state.draft.excluded_chapters = excludedChapters;
  state.draft.exclude_final = excludeFinal;
  state.draft.auto_chapters = false;
  state.draft.tail_merged = false;
  state.draft.preview = null;
  state.draft.chapters.forEach(chapter => {
    chapter.output_duration_seconds = durations.get(chapter.number) ?? null;
    const row = form.querySelector(`tr[data-chapter="${chapter.number}"]`);
    row?.classList.toggle("selected-output", durations.has(chapter.number));
    row?.classList.toggle("excluded-chapter", excluded.has(chapter.number));
    const output = row?.querySelector("[data-output-duration]");
    if (output) output.textContent = durations.has(chapter.number) ? formatDuration(durations.get(chapter.number)) : "—";
  });
  document.querySelector("#tail-merged-notice")?.remove();
}

function changeChapterExclusion(input) {
  const form = input.form;
  if (Number(input.value) === state.draft.chapters.at(-1)?.number) {
    form.elements.exclude_final.checked = input.checked;
  }
  refreshChapterOutputDurations(form);
}

async function updateChapters(form, approximate, next = false) {
  await perform(async () => {
    state.draft = await api(`/drafts/${state.draft.id}/chapters`, {
      method: "PUT", body: chapterPayload(form, approximate),
    });
    if (next) state.view = "audio";
  }, "チャプターを計算中…");
  render();
}

function renderAudio() {
  const selected = new Map(normalizeArray(state.draft.audio_selections).map(selection => [selection.track, selection.quality]));
  main.innerHTML = `
    ${pageHeader("STEP 05", "音声トラック", "各入力Trackの出力品質を選択してください。音声なしにもできます。")}
    <form id="audio-form">
      <div class="check-list">
        ${state.draft.audio_tracks.map(track => {
          const detail = escapeHTML([track.name, track.codec, track.channels ? `${track.channels}ch` : "", track.sample_rate ? `${track.sample_rate}Hz` : ""].filter(Boolean).join(" · "));
          const quality = selected.get(track.number) || "";
          return `<label class="check-row audio-quality-row"><span><strong>Track ${track.number} · ${escapeHTML(track.language || "言語不明")}</strong><small>${detail}</small></span><select name="track" data-track="${track.number}" aria-label="Track ${track.number}の音質"><option value="high" ${quality === "high" ? "selected" : ""}>高音質</option><option value="standard" ${quality === "standard" ? "selected" : ""}>低音質</option><option value="" ${quality === "" ? "selected" : ""}>未選択</option></select></label>`;
        }).join("")}
      </div>
      <div class="notice">先頭Trackは高音質、2番目以降は低音質が初期値です。すべて未選択なら音声なしで出力します。</div>
      <div class="button-row split">
        <button class="button ghost" type="button" data-action="back-chapters">チャプターへ戻る</button>
        <button class="button" type="submit">${state.draft.preset?.container === "mp4" ? "出力確認へ" : "字幕設定へ"}</button>
      </div>
    </form>
  `;
}

async function submitAudio(form) {
  const selections = [...form.querySelectorAll('select[name="track"]')]
    .filter(select => select.value !== "")
    .map(select => ({ track: Number(select.dataset.track), quality: select.value }));
  await perform(async () => {
    state.draft = await api(`/drafts/${state.draft.id}/audio`, { method: "PUT", body: { selections } });
    if (state.draft.preset?.container !== "mp4") {
      state.view = "subtitles";
      return;
    }
    await buildPreview();
  }, "音声設定を確認中…");
  render();
}

async function submitSubtitles(form) {
  const tracks = [...form.querySelectorAll('input[name="track"]:checked')].map(input => Number(input.value));
  await perform(async () => {
    state.draft = await api(`/drafts/${state.draft.id}/subtitles`, { method: "PUT", body: { tracks } });
    await buildPreview();
  }, "字幕設定を確認中…");
  render();
}

function renderSubtitles() {
  const selected = new Set(normalizeArray(state.draft.selected_subtitles));
  main.innerHTML = `
    ${pageHeader("STEP 06", "字幕トラック", "字幕は映像へ焼き付けず、MKVのソフト字幕として格納します。")}
    <form id="subtitles-form">
      <div class="check-list">
        <label class="check-row">
          <input type="checkbox" id="no-subtitles" ${selected.size === 0 ? "checked" : ""}>
          <span><strong>字幕を入れない</strong><small>字幕トラックを選択しない状態です。</small></span>
        </label>
        ${state.draft.subtitle_tracks.map(track => `
          <label class="check-row">
            <input type="checkbox" name="track" value="${track.number}" ${selected.has(track.number) ? "checked" : ""}>
            <span><strong>Track ${track.number} · ${escapeHTML(track.language || "言語不明")}</strong><small>${escapeHTML([track.name, track.format].filter(Boolean).join(" · "))}</small></span>
          </label>
        `).join("")}
      </div>
      <div class="button-row split">
        <button class="button ghost" type="button" data-action="back-audio">音声へ戻る</button>
        <button class="button" type="submit">出力確認へ</button>
      </div>
    </form>
  `;
}

async function buildPreview() {
  state.draft = await api(`/drafts/${state.draft.id}/preview`, { method: "POST" });
  state.previewOutputNames = state.draft.preview.jobs.map(job => outputStem(job.output));
  state.view = "preview";
}

function renderPreview() {
  const preview = state.draft.preview;
  main.innerHTML = `
    ${pageHeader("FINAL CHECK", "キューへ追加する内容", "出力名、チャプター範囲、音声、字幕を確認してください。")}
    <div class="metrics">
      <div class="metric"><span>出力数</span><strong>${preview.jobs.length}本</strong></div>
      <div class="metric"><span>形式</span><strong>${escapeHTML(state.draft.preset.container.toUpperCase())}</strong></div>
      <div class="metric"><span>字幕焼き付け</span><strong>なし</strong></div>
    </div>
    ${preview.excluded ? `<div class="notice warning">先頭のChapter ${preview.excluded.start}–${preview.excluded.end}は出力されません。</div>` : ""}
    ${preview.excluded_final ? `<div class="notice warning">末尾のChapter ${preview.excluded_final.start}は出力されません。</div>` : ""}
    ${preview.excluded_chapters?.length ? `<div class="notice warning">除外チャプター ${escapeHTML(preview.excluded_chapters.join(", "))}</div>` : ""}
    <div class="table-wrap">
      <table class="preview-table">
        <thead><tr><th>出力</th><th>Chapter</th><th>参考時間</th><th>入力音声</th><th>字幕</th></tr></thead>
        <tbody>${preview.jobs.map((job, index) => `
          <tr><td><div class="preview-output-name"><input type="text" name="output-stem" data-output-index="${index}" value="${escapeHTML(state.previewOutputNames[index])}" aria-label="出力ファイル${index + 1}の名前" autocomplete="off" required><span>.${escapeHTML(state.draft.preset.container)}</span></div></td><td class="mono">${job.chapter_start}–${job.chapter_end}</td><td class="mono">${formatDuration(job.duration_seconds)}</td><td>${escapeHTML(audioSummary(job))}</td><td>${job.subtitles.length ? escapeHTML(job.subtitles.join(", ")) : "なし"}</td></tr>
        `).join("")}</tbody>
      </table>
    </div>
    <div id="preview-name-error" class="notice error" role="alert" hidden>空欄、重複、または無効な出力ファイル名があります。</div>
    ${preview.collisions.length ? `
      <div class="notice error"><strong>既存出力 ${preview.collisions.length}件</strong><br>${preview.collisions.map(path => escapeHTML(path)).join("<br>")}</div>
      <label class="check-row"><input id="overwrite-approved" type="checkbox"><span><strong>既存ファイルの上書きを承認する</strong><small>ジョブ実行時に追加確認せず置き換えます。</small></span></label>
    ` : ""}
    <div class="button-row split">
      <button class="button ghost" data-action="${state.draft.preset.container === "mp4" ? "back-audio" : "back-subtitles"}">設定へ戻る</button>
      <button class="button" data-action="add-queue">${state.group ? state.group.index + 1 < state.group.files.length ? "キューへ追加して次のファイルへ" : "キューへ追加して連続登録を完了" : "キューへ追加"}</button>
    </div>
  `;
  updatePreviewNameValidation();
}

function updatePreviewNameValidation() {
  const invalid = invalidOutputNameIndices(state.previewOutputNames);
  for (const input of main.querySelectorAll('input[name="output-stem"]')) {
    input.setAttribute("aria-invalid", String(invalid.has(Number(input.dataset.outputIndex))));
  }
  main.querySelector("#preview-name-error").hidden = invalid.size === 0;
  main.querySelector('[data-action="add-queue"]').disabled = invalid.size > 0;
}

async function addToQueue() {
  if (state.busy) return;
  if (invalidOutputNameIndices(state.previewOutputNames).size > 0) return;
  let overwriteApproved = document.querySelector("#overwrite-approved")?.checked ?? false;
  const names = [...state.previewOutputNames];
  const original = state.draft.preview.jobs.map(job => outputStem(job.output));
  if (names.some((name, index) => name !== original[index])) {
    const approvedCollisions = new Set(overwriteApproved ? state.draft.preview.collisions : []);
    await perform(async () => {
      state.draft = await api(`/drafts/${state.draft.id}/preview/names`, { method: "PUT", body: { names } });
      state.previewOutputNames = state.draft.preview.jobs.map(job => outputStem(job.output));
    }, "出力ファイル名を確認中…");
    if (state.draft.preview.collisions.some(path => !approvedCollisions.has(path))) {
      render();
      return;
    }
    overwriteApproved = state.draft.preview.collisions.length > 0;
  }
  const activeGroup = state.group;
  const draft = state.draft;
  await perform(async () => {
    const result = await api(`/drafts/${draft.id}/queue`, {
      method: "POST", body: { overwrite_approved: overwriteApproved },
    });
    if (activeGroup) state.group = advanceFileGroup(activeGroup, draft, result);
    state.draft = null;
    state.queue = result.queue;
    if (state.group) {
      state.view = "group-input";
    } else {
      const directory = activeGroup?.parentDirectory ?? state.lastInputDirectory;
      state.lastInputDirectory = directory;
      state.files = { directory, entries: [], unavailable: true };
      state.view = "files";
      await loadFiles(directory);
    }
    await refreshQueue();
  }, "キューへ追加中…");
  if (state.group) {
    showToast("キューへ追加しました。次のファイルを解析します");
    await analyzeFile(state.group.files[state.group.index].Path);
    return;
  }
  render();
  restoreFileScroll();
  showToast(activeGroup && !state.group ? "連続登録が完了しました" : "キューへ追加しました。続けて登録できます");
}

function renderJobDialog() {
  const completedJob = normalizeArray(state.queue.completed).find(item => item.id === state.selectedJobID);
  const job = completedJob || normalizeArray(state.queue.jobs).find(item => item.id === state.selectedJobID);
  if (!job) {
    if (jobDialog.open) jobDialog.close();
    jobDialogRenderKey = "";
    return;
  }
  const runtime = state.runtime;
  const completed = Boolean(completedJob);
  const current = !completed && runtime?.current?.job_id === job.id;
  const failed = !completed && Boolean(runtime?.failure && runtime?.persistent_state?.job_id === job.id);
  const status = completed ? "完了" : queueJobState(job, runtime);
  const logPath = current ? runtime.current.log_path : failed ? runtime?.failure?.log_path : "";
  const logText = logPath ? state.logs.get(logPath) || "" : "";
  const renderKey = JSON.stringify({
    id: job.id,
    status,
    completed,
    current,
    failed,
    logPath,
    stage: runtime?.current?.stage || "",
    encoding_paused: Boolean(runtime?.current?.encoding_paused),
    pause_after_current: Boolean(runtime?.pause_after_current),
    deletable: canDeleteJob(job, runtime),
  });
  if (jobDialog.open && renderKey === jobDialogRenderKey) {
    jobDialogStatus.textContent = `${status} · 約${formatDuration(job.duration_seconds)}`;
    const logView = jobDialogContent.querySelector(".log-view");
    if (logView) logView.textContent = logText || "ログ更新を待っています…";
    return;
  }
  jobDialogRenderKey = renderKey;
  jobDialogTitle.textContent = outputName(job.output);
  jobDialogStatus.textContent = `${status} · 約${formatDuration(job.duration_seconds)}`;
  jobDialogContent.innerHTML = `
    <div class="modal-body">
      <div class="form-grid">
        <div class="field full"><span class="field-label">入力</span><div class="path-bar">${escapeHTML(job.input)}</div></div>
        <div class="field full"><span class="field-label">出力</span><div class="path-bar">${escapeHTML(job.output)}</div></div>
      </div>
      <div class="metrics">
        <div class="metric"><span>Chapter</span><strong>${job.chapter_start}–${job.chapter_end}</strong></div>
        <div class="metric"><span>参考動画時間</span><strong>${formatDuration(job.duration_seconds)}</strong></div>
        <div class="metric"><span>プリセット</span><strong>${escapeHTML(job.preset)}</strong></div>
      </div>
      <p>入力音声: ${escapeHTML(audioSummary(job))} ／ 字幕: ${job.subtitles.length ? escapeHTML(job.subtitles.join(", ")) : "なし"}</p>
      ${completed ? "" : current ? currentControls(runtime) : waitingControls(job, runtime)}
      ${logPath ? `<p class="field-label">ジョブログ: ${escapeHTML(logPath)}</p><pre class="log-view">${escapeHTML(logText || "ログ更新を待っています…")}</pre>` : ""}
    </div>
  `;
}

function openJobDialog(id) {
  state.selectedJobID = id;
  jobDialogRenderKey = "";
  renderJobDialog();
  if (!jobDialog.open) jobDialog.showModal();
}

function currentControls(runtime, compact = false) {
  const encoding = runtime.current?.stage === "handbrake";
  const css = compact ? "button secondary tiny" : "button secondary";
  return `
    <div class="${compact ? "compact-actions" : "button-row"}">
      ${encoding ? `<button type="button" class="${css}" data-action="${runtime.current.encoding_paused ? "resume-encoding" : "pause-encoding"}">${runtime.current.encoding_paused ? "再開" : "一時停止"}</button>` : ""}
      <button type="button" class="${css}" data-action="pause-after" data-enabled="${!runtime.pause_after_current}">${runtime.pause_after_current ? "ジョブ後停止を取消" : "ジョブ後に停止"}</button>
      <button type="button" class="button danger ${compact ? "tiny" : ""}" data-action="abort-queue">即時中断</button>
    </div>
  `;
}

function waitingControls(job, runtime) {
  if (!canDeleteJob(job, runtime)) return "";
  return `
    <div class="button-row">
      <button type="button" class="button danger small" data-action="delete-job" data-id="${escapeHTML(job.id)}">削除</button>
    </div>
  `;
}

async function refreshQueue() {
  const payload = await api("/queue");
  state.queue = payload.queue;
  state.runtime = payload.runtime;
}

async function queueAction(path, options = {}) {
  await perform(async () => {
    const runtime = await api(path, options);
    if (runtime) state.runtime = runtime;
    await refreshQueue();
  });
  renderQueueState();
}

function renderQueueState() {
  renderHeader();
  renderAlert();
  renderQueueSummary();
  updateRegisteredFolderMarkers();
  if (jobDialog.open) renderJobDialog();
}

function askConfirmation(title, message, actionLabel = "実行") {
  return new Promise(resolve => {
    confirmTitle.textContent = title;
    confirmMessage.textContent = message;
    confirmButton.textContent = actionLabel;
    confirmDialog.addEventListener("close", () => resolve(confirmDialog.returnValue === "confirm"), { once: true });
    confirmDialog.showModal();
  });
}

async function deleteJob(id) {
  if (jobDialog.open) jobDialog.close();
  if (!await askConfirmation("キューから削除", "待機中のジョブを削除します。元に戻せません。", "削除")) return;
  await queueAction(`/queue/${encodeURIComponent(id)}`, { method: "DELETE" });
}

async function deleteSelectedJobs() {
  if (queueDeleteInProgress) return;
  if (state.busy) {
    showToast("現在の画面処理が終わってから削除してください", true);
    return;
  }
  const ids = deletableQueueJobIDs(state.queue?.jobs, state.runtime).filter(id => state.selectedQueueJobIDs.has(id));
  if (ids.length === 0) return;
  if (!await askConfirmation("選択したジョブを一括削除", `待機中の${ids.length}件をキューから削除します。元に戻せません。出力ファイルは保持します。`, `${ids.length}件を削除`)) return;
  queueDeleteInProgress = true;
  updateQueueSelection();
  try {
    await queueAction("/queue/jobs/bulk", { method: "DELETE", body: { ids } });
    showToast(`${ids.length}件のジョブを削除しました`);
  } finally {
    queueDeleteInProgress = false;
    updateQueueSelection();
  }
}

async function abortQueue() {
  if (!await askConfirmation("即時中断", "現在の外部プロセスを停止し、部分出力を削除します。ジョブはキュー先頭に残ります。", "中断")) return;
  await queueAction("/queue/abort", { method: "POST" });
}

async function openSettings() {
  try {
    const settings = await api("/settings");
    settingsForm.elements.input_directory.value = settings.input_directory;
    settingsForm.elements.output_directory.value = settings.output_directory;
    settingsForm.elements.chapter_interval.value = settings.chapter_interval;
    settingsDialog.showModal();
  } catch (error) {
    showToast(apiErrorMessage(error), true);
    throw error;
  }
}

async function saveSettings(form) {
  const data = new FormData(form);
  try {
    const settings = await api("/settings", {
      method: "PUT",
      body: settingsPayload({
        input_directory: data.get("input_directory"),
        output_directory: data.get("output_directory"),
        chapter_interval: data.get("chapter_interval"),
      }),
    });
    state.lastInputDirectory = settings.input_directory;
    if (state.view === "files") await openFiles(settings.input_directory);
    settingsDialog.close();
    showToast("設定を保存しました");
  } catch (error) {
    showToast(apiErrorMessage(error), true);
    throw error;
  }
}

function connectEvents() {
  const source = new EventSource("./api/events");
  source.addEventListener("open", () => {
    displayedQueueETA = null;
    displayedCurrentETA = null;
    connectionStatus.textContent = "接続済み";
    connectionStatus.className = "connection online";
  });
  source.addEventListener("snapshot", event => {
    const payload = JSON.parse(event.data);
    if (payload.queue) state.queue = payload.queue;
    if (payload.runtime) state.runtime = payload.runtime;
    if (payload.error?.message) showToast(payload.error.message, true);
    renderQueueState();
  });
  source.addEventListener("log", event => {
    const payload = JSON.parse(event.data);
    const existing = state.logs.get(payload.path) || "";
    state.logs.set(payload.path, existing + payload.text);
    if (jobDialog.open) renderJobDialog();
  });
  source.onerror = () => {
    connectionStatus.textContent = "再接続中";
    connectionStatus.className = "connection offline";
  };
}

document.addEventListener("click", async event => {
  const chapterRow = event.target.closest("#chapters-form tr[data-chapter]");
  if (chapterRow && !event.target.closest("input, label, button, a, select, textarea")) {
    chapterRow.querySelector('input[name="chapter"]').click();
    return;
  }
  const target = event.target.closest("[data-action]");
  if (!target) return;
  const { action, path, name, source, id, direction, enabled, value } = target.dataset;
  try {
    switch (action) {
      case "reload": location.reload(); break;
      case "close-confirm": confirmDialog.close(value); break;
      case "new-job":
        if (state.busy) break;
        if (state.groupSetup) {
          cancelGroupSetup();
          break;
        }
        await returnToInput();
        break;
      case "go-workflow-step": await goToWorkflowStep(Number(target.dataset.step)); break;
      case "open-settings": await openSettings(); break;
      case "close-settings": settingsDialog.close(); break;
      case "open-directory": await openFiles(path); break;
      case "retry-files": await openFiles(state.lastInputDirectory); break;
      case "selected-folders": await openSelectedFolders(); break;
      case "selected-group-files": openGroupOrder(); break;
      case "back-group-folders": showGroupFolderSelection(); break;
      case "back-group-files": showGroupFileSelection(); break;
      case "end-group": await endFileGroup(); break;
      case "analyze-file": await analyzeFile(path); break;
      case "back-files": await returnToInput(); break;
      case "standard-presets": await loadPresetSource("standard"); break;
      case "curated-presets": await loadPresetSource("curated"); break;
      case "choose-preset": await choosePreset(name, source); break;
      case "back-presets": state.view = "presets"; render(); break;
      case "back-naming": state.view = "naming"; render(); break;
      case "back-chapters": state.view = "chapters"; render(); break;
      case "back-audio": state.view = "audio"; render(); break;
      case "back-subtitles": state.view = "subtitles"; render(); break;
      case "chapter-interval-preset": {
        const form = document.querySelector("#chapters-form");
        form.elements.interval.value = value;
        await updateChapters(form, true);
        break;
      }
      case "approximate-chapters": await updateChapters(document.querySelector("#chapters-form"), true); break;
      case "clear-chapters":
        document.querySelectorAll('input[name="chapter"]').forEach(input => { input.checked = false; });
        refreshChapterOutputDurations(document.querySelector("#chapters-form"));
        break;
      case "add-queue": await addToQueue(); break;
      case "show-job": openJobDialog(id); break;
      case "start-queue": await queueAction("/queue/start", { method: "POST" }); break;
      case "pause-encoding": await queueAction("/queue/encoding/pause", { method: "POST" }); break;
      case "resume-encoding": await queueAction("/queue/encoding/resume", { method: "POST" }); break;
      case "pause-after": await queueAction("/queue/pause-after-current", { method: "PUT", body: { enabled: enabled === "true" } }); break;
      case "abort-queue": await abortQueue(); break;
      case "move-job": await queueAction(`/queue/${encodeURIComponent(id)}/move`, { method: "POST", body: { direction } }); break;
      case "delete-job": await deleteJob(id); break;
      case "toggle-queue-selection":
        if (state.selectedQueueJobIDs.has(id)) state.selectedQueueJobIDs.delete(id);
        else state.selectedQueueJobIDs.add(id);
        updateQueueSelection();
        break;
      case "select-all-queue":
        state.selectedQueueJobIDs = new Set(deletableQueueJobIDs(state.queue?.jobs, state.runtime));
        updateQueueSelection();
        break;
      case "clear-queue-selection":
        state.selectedQueueJobIDs.clear();
        updateQueueSelection();
        break;
      case "delete-selected-jobs": await deleteSelectedJobs(); break;
      case "clear-completed": await queueAction("/queue/completed/all", { method: "DELETE" }); break;
      case "dismiss-alert": await queueAction(`/alerts/${encodeURIComponent(id)}/dismiss`, { method: "POST" }); break;
    }
  } catch {
    render();
  }
});

document.addEventListener("submit", async event => {
  if (!["naming-form", "chapters-form", "audio-form", "subtitles-form", "settings-form", "group-order-form"].includes(event.target.id)) return;
  event.preventDefault();
  try {
    if (event.target.id === "naming-form") await submitNaming(event.target);
    if (event.target.id === "chapters-form") {
      const changedInterval = event.target.elements.interval.value !== state.draft.chapter_interval;
      await updateChapters(event.target, changedInterval, true);
    }
    if (event.target.id === "audio-form") await submitAudio(event.target);
    if (event.target.id === "subtitles-form") await submitSubtitles(event.target);
    if (event.target.id === "settings-form") await saveSettings(event.target);
    if (event.target.id === "group-order-form") await startFileGroup(event.target);
  } catch {
    render();
  }
});

document.addEventListener("keydown", event => {
  if (event.key !== "Enter" || event.isComposing || event.target.tagName !== "INPUT") return;
  const form = event.target.form;
  if (!form || !["naming-form", "chapters-form"].includes(form.id)) return;
  event.preventDefault();
  form.requestSubmit();
});

document.addEventListener("change", event => {
  if (event.target.matches('input[name="group-folder"]')) {
    const path = event.target.value;
    if (event.target.checked && !state.selectedFolderPaths.includes(path)) state.selectedFolderPaths.push(path);
    if (!event.target.checked) {
      state.selectedFolderPaths = state.selectedFolderPaths.filter(item => item !== path);
      const folder = state.groupSetup?.folders.find(item => item.Path === path);
      for (const file of folder?.files ?? []) state.groupSetup.selectedFilePaths.delete(file.Path);
    }
    updateFolderSelectionControl();
  }
  if (event.target.matches('input[name="group-file"]')) {
    const paths = state.groupSetup.selectedFilePaths;
    if (event.target.checked) paths.add(event.target.value);
    else paths.delete(event.target.value);
    updateGroupFileSelectionControl();
  }
  if (event.target.id === "no-subtitles" && event.target.checked) {
    document.querySelectorAll('#subtitles-form input[name="track"]').forEach(input => { input.checked = false; });
  }
  if (event.target.matches('#subtitles-form input[name="track"]') && event.target.checked) {
    document.querySelector("#no-subtitles").checked = false;
  }
  if (event.target.matches('#chapters-form input[name="chapter"]')) {
    const last = state.draft.chapters.at(-1)?.number;
    if (Number(event.target.value) === last && event.target.checked) {
      document.querySelector('input[name="exclude_final"]').checked = false;
      const exclusion = event.target.form.querySelector(`input[name="exclude_chapter"][value="${last}"]`);
      if (exclusion) exclusion.checked = false;
    }
    refreshChapterOutputDurations(event.target.form);
  }
  if (event.target.matches('#chapters-form input[name="exclude_chapter"]')) {
    changeChapterExclusion(event.target);
  }
  if (event.target.matches('#chapters-form input[name="exclude_final"]')) {
    const last = state.draft.chapters.at(-1)?.number;
    const exclusion = event.target.form.querySelector(`input[name="exclude_chapter"][value="${last}"]`);
    if (exclusion) exclusion.checked = event.target.checked;
    refreshChapterOutputDurations(event.target.form);
  }
});

document.addEventListener("input", event => {
  if (event.target.id === "group-base" && state.groupSetup) state.groupSetup.base = event.target.value;
  if (event.target.matches('input[name="output-stem"]')) {
    state.previewOutputNames[Number(event.target.dataset.outputIndex)] = event.target.value;
    updatePreviewNameValidation();
  }
});

async function initialize() {
  setBusy("ChapterBrakeへ接続中…");
  try {
    const [status, queuePayload] = await Promise.all([api("/status"), api("/queue")]);
    state.status = status;
    state.queue = queuePayload.queue;
    state.runtime = queuePayload.runtime;
    state.lastInputDirectory = status.initial_directory;
    state.files = await api(`/files?directory=${encodeURIComponent(status.initial_directory)}`);
    state.busy = false;
    render();
    connectEvents();
  } catch (error) {
    state.busy = false;
    main.innerHTML = `
      ${pageHeader("CONNECTION ERROR", "ChapterBrakeへ接続できません", apiErrorMessage(error))}
      <button class="button" data-action="reload">再読み込み</button>
    `;
    connectionStatus.textContent = "接続失敗";
    connectionStatus.className = "connection offline";
  }
}

new ResizeObserver(renderEncodingSpeed).observe(speedHistory);
setInterval(renderEncodingSpeed, 1000);
initialize();
