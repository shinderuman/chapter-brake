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

test("current and total ETA are shown beside the queue count", () => {
  assert.match(indexSource, /class="rail-header"[\s\S]*?id="current-eta"[\s\S]*?id="queue-eta"[\s\S]*?id="queue-count"/);
  assert.match(appSource, /displayedCurrentETA = updateCurrentETA\(/);
  assert.match(appSource, /currentETA\.textContent = currentText/);
  assert.match(appSource, /queueETA\.textContent = queueText/);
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
  assert.match(appSource, /if \(index === 0\) \{\s*state\.draft = null;\s*await openFiles/);
});

test("file navigation remembers a directory's selected path and scroll position", () => {
  assert.match(appSource, /fileScrollPositions: new Map\(\)/);
  assert.match(appSource, /function rememberFileScroll\(anchorPath\)[\s\S]*?state\.fileScrollPositions\.set\(state\.files\.directory/);
  assert.match(appSource, /anchorOffset: anchor\?\.getBoundingClientRect\(\)\.top/);
  assert.match(appSource, /function restoreFileScroll\(\)[\s\S]*?saved\.anchorOffset[\s\S]*?window\.scrollTo/);
  assert.match(appSource, /async function openFiles\(directory\) \{\s*rememberFileScroll\(directory\)/);
  assert.match(appSource, /async function analyzeFile\(path\) \{\s*rememberFileScroll\(path\)/);
  assert.match(appSource, /"キューへ追加中…"\);\s*render\(\);\s*restoreFileScroll\(\)/);
});

test("chapter checkbox changes refresh output totals immediately", () => {
  assert.match(appSource, /function refreshChapterOutputDurations\(form\)/);
  assert.match(appSource, /chapterOutputDurations\(/);
  assert.match(appSource, /output\.textContent = durations\.has/);
  assert.match(appSource, /input\[name="exclude_final"\][\s\S]*?refreshChapterOutputDurations/);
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

test("waiting queue jobs use a single compact row with detail and direct controls", () => {
  assert.match(appSource, /class="queue-mini-status"[\s\S]*?class="queue-mini-detail"[\s\S]*?class="queue-mini-duration"[\s\S]*?class="queue-mini-actions"/);
  assert.match(styleSource, /\.workspace\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) clamp\(/);
  assert.match(styleSource, /\.queue-mini\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:/);
  assert.match(styleSource, /\.queue-mini-detail\s*\{[^}]*display:\s*flex;/);
  assert.match(styleSource, /\.queue-mini\.current \.queue-mini-actions\s*\{\s*grid-column:\s*1 \/ -1;/);
});

test("completed jobs are shown separately from the sortable queue and cleared in bulk", () => {
  assert.match(indexSource, /id="clear-completed"[^>]*data-action="clear-completed"[^>]*disabled/);
  assert.match(indexSource, /id="queue-completed"[\s\S]*?id="queue-summary"/);
  assert.match(appSource, /completedSummary\.innerHTML = completed\.map\(\(job, index\) => renderQueueRow\(job, index, runtime, true\)\)/);
  assert.match(appSource, /new window\.Sortable\(queueSummary,/);
  assert.match(appSource, /clearCompleted\.disabled = completed\.length === 0/);
  assert.match(appSource, /completed \? "完了" : queueJobState/);
  assert.match(appSource, /completed \? "" : `<div class="queue-mini-actions">/);
  assert.match(appSource, /case "clear-completed": await queueAction\("\/queue\/completed\/all", \{ method: "DELETE" \}\)/);
  assert.match(appSource, /const completedJob = normalizeArray\(state\.queue\.completed\)\.find/);
});

test("job detail uses native dialog form close behavior", () => {
  assert.match(indexSource, /<dialog id="job-dialog"[\s\S]*?<form method="dialog">/);
  assert.match(indexSource, /type="submit" value="close" aria-label="詳細を閉じる"/);
  assert.doesNotMatch(appSource, /aria-label="詳細を閉じる"/);
  assert.match(appSource, /if \(!\["naming-form"[\s\S]*?\.includes\(event\.target\.id\)\) return;\n  event\.preventDefault\(\);/);
});
