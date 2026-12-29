import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const appSource = await readFile(new URL("./app.js", import.meta.url), "utf8");
const indexSource = await readFile(new URL("./index.html", import.meta.url), "utf8");
const styleSource = await readFile(new URL("./styles.css", import.meta.url), "utf8");

test("rendered markup does not use CSP-blocked inline styles", () => {
  assert.doesNotMatch(appSource, /\sstyle\s*=/i);
});

test("updated static assets use the same cache version", () => {
  const version = indexSource.match(/src="\.\/app\.js\?v=([a-z0-9]+)"/)?.[1];
  assert.ok(version);
  assert.ok(indexSource.includes(`href="./styles.css?v=${version}"`));
  assert.ok(appSource.includes(`from "./model.mjs?v=${version}"`));
});

test("queue counts and selection controls share a toolbar in the fixed progress header", () => {
  assert.match(indexSource, /class="rail-header"[\s\S]*?id="queue-controls"[\s\S]*?class="rail-meters"/);
  assert.match(indexSource, /class="rail-control-row"[\s\S]*?id="queue-count"[\s\S]*?id="completed-count"[\s\S]*?id="queue-selected-count"[\s\S]*?id="queue-select-all"[\s\S]*?id="queue-clear-selection"[\s\S]*?class="queue-clear-actions"[\s\S]*?id="delete-selected-jobs"[\s\S]*?id="clear-completed"/);
  assert.match(appSource, /const queueControl = runtime\?\.running \? currentControls\(runtime, true\)/);
  assert.match(appSource, /queueControls\.innerHTML = status \+ queueControl/);
  assert.match(indexSource, /<section class="rail-meter" aria-label="単体">[\s\S]*?id="current-progress"[\s\S]*?id="current-progress-bar"[\s\S]*?id="current-eta"/);
  assert.match(indexSource, /<section class="rail-meter" aria-label="全体"[\s\S]*?id="queue-progress"[\s\S]*?id="queue-progress-bar"[\s\S]*?id="queue-eta"/);
  assert.match(styleSource, /\.rail-meters\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(appSource, /displayedCurrentETA = updateCurrentETA\(/);
  assert.match(appSource, /currentETA\.textContent = currentText/);
  assert.match(appSource, /queueETA\.textContent = queueText/);
});

test("the queue overview stays visible when the queue rail scrolls", () => {
  assert.match(indexSource, /<aside class="queue-rail"[^>]*>\s*<div class="rail-overview">\s*<div class="rail-header">[\s\S]*?class="rail-meters"[\s\S]*?id="encoding-speed-monitor"[\s\S]*?<\/section>\s*<div class="rail-control-row"[^>]*>[\s\S]*?<\/div>\s*<\/div>\s*<\/div>\s*<div id="queue-completed"/);
  assert.match(styleSource, /\.queue-rail\s*\{[^}]*overflow:\s*auto/);
  assert.match(styleSource, /\.rail-overview\s*\{[^}]*position:\s*sticky;[^}]*top:\s*0;[^}]*background:\s*var\(--panel\)/);
});

test("scrolling at the queue rail boundary does not scroll the folder pane", () => {
  assert.match(styleSource, /\.queue-rail\s*\{[^}]*overflow:\s*auto;[^}]*overscroll-behavior-y:\s*contain/);
});

test("the FPS history chart is in the fixed queue overview and updates without snapshots", () => {
  assert.match(indexSource, /class="rail-overview"[\s\S]*?id="encoding-speed-monitor"[\s\S]*?id="speed-average"[\s\S]*?id="speed-job-average"[\s\S]*?id="speed-status"[\s\S]*?<canvas id="speed-history"[\s\S]*?class="rail-control-row"/);
  assert.match(appSource, /function renderHeader\(\)[\s\S]*?renderEncodingSpeed\(\)/);
  assert.match(appSource, /speed.captured_at_ms \+ clock - speedReceivedAt/);
  assert.match(appSource, /setInterval\(renderEncodingSpeed, 1000\)/);
  assert.match(appSource, /point.segment !== previous.segment/);
  assert.match(appSource, /point.timestamp_ms - previous.timestamp_ms > 20_000/);
  assert.match(appSource, /context.setLineDash\(\[4, 4\]\)/);
});

test("the two progress bars and percentages update with the queue header", () => {
  assert.match(appSource, /const progress = queueProgress\(state.queue, state.runtime\)/);
  assert.match(appSource, /updateRailProgress\(currentProgress, currentProgressBar, progress.current\)/);
  assert.match(appSource, /updateRailProgress\(totalProgress, totalProgressBar, progress.total\)/);
  assert.match(appSource, /const value = \(fraction \?\? 0\) \* 100/);
  assert.match(appSource, /bar.value = value/);
  assert.match(appSource, /unit.hidden = fraction == null/);
  assert.match(appSource, /bar.setAttribute\("aria-valuetext", text\)/);
  assert.match(appSource, /function renderQueueState\(\) \{\s*renderHeader\(\)/);
  const rowSource = appSource.slice(appSource.indexOf("function renderQueueRow"), appSource.indexOf("function updateQueueSelection"));
  assert.doesNotMatch(rowSource, /<progress/);
});

test("analysis busy state reports determinate progress", () => {
  assert.match(appSource, /<progress class="busy-progress"[^>]*max="100" value="0">0%<\/progress>/);
  assert.match(appSource, /"入力を解析中…", true/);
  assert.match(appSource, /analysis-progress\/\$\{encodeURIComponent\(id\)\}/);
  assert.match(appSource, /updateBusyProgress\(payload\.progress\)/);
  assert.match(appSource, /const draftRequest = api\("\/drafts"[\s\S]*?monitorAnalysisProgress/);
  assert.match(appSource, /requestController\?\.abort\(\)/);
  assert.match(appSource, /const analysisID = createAnalysisID\(\)/);
  assert.doesNotMatch(appSource, /randomUUID/);
});

test("completed workflow steps are direct back-navigation controls", () => {
  assert.match(appSource, /data-action="go-workflow-step" data-step="\$\{index\}"/);
  assert.match(appSource, /const enabled = index <= current && !skipped/);
  assert.match(appSource, /case "go-workflow-step": await goToWorkflowStep/);
  assert.match(appSource, /if \(index === 0\) \{\s*await returnToInput\(\)/);
});

test("file navigation remembers a directory's selected path and scroll position", () => {
  assert.match(appSource, /fileScrollPositions: new Map\(\)/);
  assert.match(appSource, /function rememberFileScroll\(anchorPath\)[\s\S]*?state\.fileScrollPositions\.set\(state\.files\.directory/);
  assert.match(appSource, /anchorOffset: anchor\?\.getBoundingClientRect\(\)\.top/);
  assert.match(appSource, /function restoreFileScroll\(\)[\s\S]*?saved\.anchorOffset[\s\S]*?window\.scrollTo/);
  assert.match(appSource, /async function openFiles\(directory\) \{\s*rememberFileScroll\(directory\)/);
  assert.match(appSource, /async function analyzeFile\(path\) \{[\s\S]*?rememberFileScroll\(path\)/);
  assert.match(appSource, /"キューへ追加中…"\);[\s\S]*?render\(\);\s*restoreFileScroll\(\)/);
});

test("checking even one folder opens grouped file selection before order and title setup", () => {
  assert.match(appSource, /async function openSelectedFolders\(\)[\s\S]*?if \(state\.busy \|\| folders\.length === 0\) return/);
  assert.match(appSource, /await Promise\.all\(folders\.map[\s\S]*?api\(`\/files\?directory=\$\{encodeURIComponent\(folder\.Path\)\}`\)[\s\S]*?filter\(entry => !entry\.IsDir\)/);
  assert.match(appSource, /state\.view = "group-files"/);
  assert.match(appSource, /function renderGroupFileSelection\(\)[\s\S]*?setup\.folders\.map[\s\S]*?folder\.Name[\s\S]*?folder\.files\.map[\s\S]*?name="group-file"/);
  assert.match(appSource, /selectedGroupFiles\(setup\.folders, setup\.selectedFilePaths, setup\.files\)/);
  assert.match(appSource, /next\.disabled = count === 0/);
  assert.match(appSource, /state\.view = "group-order"/);
  assert.match(appSource, /id="group-order-form"[\s\S]*?id="group-base"[\s\S]*?id="group-file-order-list"/);
  assert.match(appSource, /setup\.files\.map\(\(file, index\)[\s\S]*?file\.Name[\s\S]*?file\.FolderName/);
  assert.match(appSource, /state\.groupSetup\.files = moveFileInOrder\(/);
  assert.match(appSource, /state\.group = \{ parentDirectory, files, base, index: 0, nextIndex: null, chapterInterval: null \}/);
  assert.match(appSource, /state\.view = "group-input";\s*await analyzeFile\(files\[0\]\.Path\)/);
});

test("file order uses the existing drag handle and SortableJS", () => {
  assert.match(appSource, /groupSortable = new window.Sortable\(main.querySelector\("#group-file-order-list"\),[\s\S]*?handle: ".drag-handle"[\s\S]*?queueMicrotask\(\(\) => reorderGroupFiles\(oldIndex, newIndex\)\)/);
  assert.doesNotMatch(appSource, /data-action="group-move"/);
});

test("group naming is initialized before preset calculation and advances after successful queue addition", () => {
  const choosePreset = appSource.slice(appSource.indexOf("async function choosePreset"), appSource.indexOf("function renderNaming"));
  assert.match(choosePreset, /if \(state\.group && !state\.draft\.preset\) \{[\s\S]*?\/naming`[\s\S]*?base: state\.group\.base[\s\S]*?\/preset`/);
  assert.match(choosePreset, /confirmedNaming = state\.group && state\.groupNamingConfirmed[\s\S]*?start_index: state\.draft\.start_index/);
  assert.match(choosePreset, /if \(confirmedNaming\) \{[\s\S]*?body: confirmedNaming[\s\S]*?else if \(state\.group\?\.nextIndex > state\.draft\.start_index\)/);
  assert.match(appSource, /state\.draft = draft;\s*state\.groupNamingConfirmed = false/);
  assert.match(appSource, /async function submitNaming\(form\)[\s\S]*?if \(state\.group\) state\.groupNamingConfirmed = true/);
  assert.match(choosePreset, /state\.group\?\.nextIndex > state\.draft\.start_index/);
  assert.match(choosePreset, /base: state\.draft\.base, start_index: state\.group\.nextIndex/);
  const naming = appSource.slice(appSource.indexOf("function renderNaming"), appSource.indexOf("async function submitNaming"));
  assert.match(naming, /<input id="base-name"[^>]*>/);
  assert.match(naming, /<input id="start-index"[^>]*>/);
  assert.doesNotMatch(naming, /readonly|disabled/);
  assert.match(appSource, /const result = await api\(`\/drafts\/\$\{draft\.id\}\/queue`[\s\S]*?state\.group = advanceFileGroup\(activeGroup, draft, result\)/);
  assert.match(appSource, /state\.view = "group-input";[\s\S]*?const directory = activeGroup\?\.parentDirectory \?\? state\.lastInputDirectory/);
  assert.match(appSource, /"キューへ追加中…"\);[\s\S]*?await analyzeFile\(state\.group\.files\[state\.group\.index\]\.Path\)/);
});

test("preview filenames are independently editable and changed collisions require confirmation", () => {
  assert.match(appSource, /<input type="text" name="output-stem" data-output-index="\$\{index\}"[^>]*><span>\.\$\{escapeHTML\(state\.draft\.preset\.container\)\}<\/span>/);
  assert.match(appSource, /state\.previewOutputNames\[Number\(event\.target\.dataset\.outputIndex\)\] = event\.target\.value/);
  assert.match(appSource, /\/preview\/names`, \{ method: "PUT", body: \{ names \} \}/);
  assert.match(appSource, /state\.draft\.preview\.collisions\.some\(path => !approvedCollisions\.has\(path\)\)[\s\S]*?render\(\);\s*return;/);
});
test("registered folder badges follow queue updates without replacing the file list", () => {
  assert.match(appSource, /const isFolder = entry\.IsDir && entry\.Name !== "\.\.\/"/);
  assert.match(appSource, /const registered = isFolder && registeredDirectories\.has\(entry\.Path\)/);
  assert.match(appSource, /folder-registered-badge[\s\S]*?登録済み/);
  assert.match(appSource, /function updateRegisteredFolderMarkers\(\)[\s\S]*?registeredInputDirectories\(state\.queue\)[\s\S]*?folder\.classList\.toggle/);
  assert.match(appSource, /function renderQueueState\(\)[\s\S]*?updateRegisteredFolderMarkers\(\)/);
  assert.match(appSource, /source\.addEventListener\("snapshot",[\s\S]*?renderQueueState\(\)/);
});

test("chapter checkbox changes refresh output totals immediately", () => {
  assert.match(appSource, /function refreshChapterOutputDurations\(form\)/);
  assert.match(appSource, /chapterOutputDurations\(/);
  assert.match(appSource, /output\.textContent = durations\.has/);
  assert.match(appSource, /input\[name="exclude_final"\][\s\S]*?refreshChapterOutputDurations/);
});

test("chapter row clicks toggle the start selection while exclusion requires its own checkbox", () => {
  const rowClick = appSource.slice(appSource.indexOf("const chapterRow ="), appSource.indexOf('const target = event.target.closest("[data-action]")'));
  assert.match(rowClick, /chapterRow && !event\.target\.closest\("input, label, button, a, select, textarea"\)/);
  assert.match(rowClick, /chapterRow\.querySelector\('input\[name="chapter"\]'\)\.click\(\)/);
  assert.doesNotMatch(rowClick, /exclude_chapter|changeChapterExclusion/);
  assert.match(appSource, /if \(event\.target\.matches\('#chapters-form input\[name="exclude_chapter"\]'\)\) \{\s*changeChapterExclusion\(event\.target\)/);
  assert.match(appSource, /excluded_chapters: selectedChapterExclusions\(form\)/);
  assert.match(appSource, /classList.toggle\("excluded-chapter"/);
});

test("chapter interval presets reselect starts and successful groups inherit the chosen interval", () => {
  assert.match(appSource, /\["23:40", "22:50"\]/);
  assert.match(appSource, /case "chapter-interval-preset":[\s\S]*?form.elements.interval.value = value;[\s\S]*?updateChapters\(form, true\)/);
  const analyze = appSource.slice(appSource.indexOf("async function analyzeFile"), appSource.indexOf("function renderPresets"));
  assert.match(analyze, /state.group\?\.chapterInterval[\s\S]*?\/chapters`[\s\S]*?approximate: true/);
  assert.match(appSource, /changedInterval = event.target.elements.interval.value !== state.draft.chapter_interval/);
});

test("every audio track offers high, standard, and unselected states", () => {
  assert.match(appSource, /select name="track" data-track="\$\{track\.number\}"/);
  assert.match(appSource, />高音質<\/option>/);
  assert.match(appSource, />低音質<\/option>/);
  assert.match(appSource, />未選択<\/option>/);
  assert.match(appSource, /body: \{ selections \}/);
});

test("continuous queue and log updates preserve interactive dialog nodes", () => {
  assert.match(appSource, /renderKey === queueRenderKey/);
  assert.match(appSource, /renderKey === jobDialogRenderKey/);
  assert.match(appSource, /logView\.textContent = logText/);
});

test("queue rows use a large selection target and separate compact detail and drag controls", () => {
  assert.match(appSource, /class="queue-mini-status"[\s\S]*?class="queue-mini-duration"[\s\S]*?class="queue-mini-main queue-mini-select"[\s\S]*?class="queue-mini-actions"[\s\S]*?class="drag-handle"[\s\S]*?class="queue-mini-detail"/);
  assert.match(appSource, /class="queue-mini-detail"[^>]*data-action="show-job"[^>]*>ⓘ/);
  assert.match(styleSource, /\.workspace\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) clamp\(/);
  assert.match(styleSource, /\.queue-mini\s*\{[^}]*display:\s*flex;[^}]*min-height:\s*33px/);
  assert.match(styleSource, /\.queue-mini-main\s*\{[^}]*display:\s*grid;[^}]*flex:\s*1/);
  assert.match(styleSource, /\.queue-mini\[data-selected="true"\]\s*\{[^}]*background:/);
});

test("completed jobs are shown separately from the sortable queue and cleared in bulk", () => {
  assert.match(indexSource, /id="clear-completed"[^>]*data-action="clear-completed"[^>]*disabled/);
  assert.match(indexSource, /id="queue-completed"[\s\S]*?id="queue-summary"/);
  assert.match(appSource, /completedSummary\.innerHTML = completed\.map\(\(job, index\) => renderQueueRow\(job, index, runtime, true\)\)/);
  assert.match(appSource, /new window\.Sortable\(queueSummary,/);
  assert.match(appSource, /clearCompleted\.disabled = completed\.length === 0/);
  assert.match(appSource, /completed \? "完了" : queueJobState/);
  assert.match(appSource, /const selectable = !completed && !current/);
  assert.match(appSource, /case "clear-completed": await queueAction\("\/queue\/completed\/all", \{ method: "DELETE" \}\)/);
  assert.match(appSource, /const completedJob = normalizeArray\(state\.queue\.completed\)\.find/);
});

test("waiting jobs can be selected by their rows, cleared, and deleted in one confirmed bulk API request", () => {
  assert.match(indexSource, /id="queue-select-all"[^>]*type="button"[^>]*data-action="select-all-queue"/);
  assert.match(indexSource, /id="queue-clear-selection"[^>]*type="button"[^>]*data-action="clear-queue-selection"/);
  assert.match(indexSource, /id="delete-selected-jobs"[^>]*data-action="delete-selected-jobs"[^>]*disabled/);
  assert.match(appSource, /selectedQueueJobIDs: new Set\(\)/);
  assert.match(appSource, /selectable \? `<button[^>]*data-action="toggle-queue-selection"[^>]*aria-pressed="\$\{selected\}"/);
  assert.match(appSource, /case "toggle-queue-selection":[\s\S]*?state\.selectedQueueJobIDs\.delete\(id\)[\s\S]*?state\.selectedQueueJobIDs\.add\(id\)/);
  assert.match(appSource, /case "clear-queue-selection":\s*state\.selectedQueueJobIDs\.clear\(\)/);
  assert.match(appSource, /queueSelectedCount\.textContent = String\(count\)/);
  assert.match(appSource, /deletableQueueJobIDs\(state\.queue\?\.jobs, state\.runtime\)/);
  assert.match(appSource, /queueSelectAll\.disabled = eligible\.length === 0 \|\| count === eligible\.length/);
  assert.match(appSource, /button\.setAttribute\("aria-pressed", String\(selected\)\)/);
  assert.match(appSource, /async function deleteSelectedJobs\(\)[\s\S]*?askConfirmation\([\s\S]*?queueAction\("\/queue\/jobs\/bulk", \{ method: "DELETE", body: \{ ids \} \}\)/);
});

test("dragging a selected job moves the selected jobs with a single request", () => {
  assert.match(appSource, /onStart: event => \{[\s\S]*?state\.selectedQueueJobIDs\.has\(id\)[\s\S]*?job\.id/);
  assert.match(appSource, /queueBulkMoveRequest\(jobIDs, id, draggedIDs\)/);
  assert.match(appSource, /queueAction\("\/queue\/jobs\/bulk\/move", \{ method: "POST", body: bulk \}\)/);
  assert.match(appSource, /else \{\s*await queueAction\(`\/queue\/\$\{encodeURIComponent\(id\)\}\/move`/);
});

test("job detail uses native dialog form close behavior", () => {
  assert.match(indexSource, /<dialog id="job-dialog"[\s\S]*?<form method="dialog">/);
  assert.match(indexSource, /type="submit" value="close" aria-label="詳細を閉じる"/);
  assert.doesNotMatch(appSource, /aria-label="詳細を閉じる"/);
  assert.match(appSource, /if \(!\["naming-form"[\s\S]*?\.includes\(event\.target\.id\)\) return;\n  event\.preventDefault\(\);/);
});
