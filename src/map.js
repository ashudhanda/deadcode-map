'use strict';

/**
 * Single-file offline HTML map (v2).
 * No CDN, no server, no external assets: open by double-clicking.
 *
 * Improvements over v1:
 * - O(Files + Findings) graph construction with typed edges (import + contains).
 * - Barnes-Hut quadtree O(N log N) repulsion with alpha cooling (0% idle CPU).
 * - Crisp HiDPI rendering, node dragging, zoom-to-fit, keyboard shortcuts,
 *   directional import edges, and copyable delete diffs.
 */

const fs = require('fs');

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
  }[c]));
}

function buildMapData(root, graph, findings) {
  const nodes = [];
  const edges = [];
  const fileIndex = new Map(); // abs -> node id
  const fileNodeByRel = new Map(); // rel -> file node
  const findingsByFile = new Map(); // rel -> finding[]

  for (const f of findings) {
    if (!findingsByFile.has(f.file)) findingsByFile.set(f.file, []);
    findingsByFile.get(f.file).push(f);
  }

  let id = 0;
  for (const [file, info] of graph.files) {
    const fileFindings = findingsByFile.get(info.rel) || [];
    const safeCount = fileFindings.filter((f) => f.grade === 'SAFE').length;
    const reviewCount = fileFindings.filter((f) => f.grade === 'REVIEW').length;
    const worst = safeCount > 0 ? 'SAFE' : reviewCount > 0 ? 'REVIEW' : 'LIVE';
    const node = {
      id: id++,
      kind: 'file',
      label: info.rel,
      file: info.rel,
      language: info.language,
      grade: worst,
      size: info.size,
      safeCount,
      reviewCount,
      findings: fileFindings,
    };
    fileIndex.set(file, node.id);
    fileNodeByRel.set(info.rel, node);
    nodes.push(node);
  }

  // Directed import edges between files (deduplicated).
  const seenImports = new Set();
  for (const [from, edgesList] of graph.importsByFile) {
    const fromId = fileIndex.get(from);
    if (fromId === undefined) continue;
    for (const e of edgesList) {
      const toId = fileIndex.get(e.target);
      if (toId === undefined || fromId === toId) continue;
      const key = `${fromId}->${toId}`;
      if (seenImports.has(key)) continue;
      seenImports.add(key);
      edges.push({ from: fromId, to: toId, kind: 'import', dynamic: Boolean(e.dynamic) });
    }
  }

  // Dead/review symbols as child nodes tethered to their parent file.
  for (const f of findings) {
    if (!f.symbol || f.grade === 'KEEP') continue;
    const fileNode = fileNodeByRel.get(f.file);
    if (!fileNode) continue;
    const symId = id++;
    nodes.push({
      id: symId,
      kind: 'symbol',
      label: f.symbol,
      file: f.file,
      language: fileNode.language,
      grade: f.grade,
      category: f.category,
      reason: f.reason,
      evidence: f.evidence,
      deleteDiff: f.deleteDiff || '',
      startLine: f.startLine,
      size: f.size,
      parent: fileNode.id,
    });
    edges.push({ from: fileNode.id, to: symId, kind: 'contains' });
  }

  // Summary, folder grouping, and a guided-start list (batch 49). Pure data
  // addition: grades, reasons, and finding ids are untouched, so scan output
  // must stay byte-identical. Folder is the top-level directory segment, or
  // "(root)" for files at the repo root.
  const summary = {
    files: nodes.filter((n) => n.kind === 'file').length,
    imports: edges.filter((e) => e.kind === 'import').length,
    safe: findings.filter((f) => f.grade === 'SAFE').length,
    review: findings.filter((f) => f.grade === 'REVIEW').length,
    safeFiles: nodes.filter((n) => n.kind === 'file' && n.safeCount > 0).length,
    reviewFiles: nodes.filter((n) => n.kind === 'file' && n.reviewCount > 0).length,
  };
  const folderMap = new Map();
  for (const n of nodes) {
    if (n.kind !== 'file') continue;
    const folder = n.file.includes('/') ? n.file.split('/')[0] : '(root)';
    if (!folderMap.has(folder)) folderMap.set(folder, { folder, safe: 0, review: 0, files: 0 });
    const entry = folderMap.get(folder);
    entry.files += 1;
    entry.safe += n.safeCount;
    entry.review += n.reviewCount;
  }
  const folders = [...folderMap.values()]
    .filter((f) => f.safe > 0 || f.review > 0)
    .sort((a, b) => b.safe - a.safe || b.review - a.review || a.folder.localeCompare(b.folder));
  const gradeRank = { SAFE: 0, REVIEW: 1 };
  const findingsList = findings
    .filter((f) => f.grade === 'SAFE' || f.grade === 'REVIEW')
    .map((f) => ({
      id: f.id || null,
      file: f.file,
      symbol: f.symbol || f.category,
      category: f.category,
      grade: f.grade,
      reason: f.reason || '',
      startLine: f.startLine || 1,
      folder: f.file.includes('/') ? f.file.split('/')[0] : '(root)',
    }))
    .sort((a, b) => gradeRank[a.grade] - gradeRank[b.grade]
      || a.file.localeCompare(b.file)
      || String(a.symbol).localeCompare(String(b.symbol)));

  // File picker list (batch 50): every scanned file with its SAFE /
  // REVIEW counts, worst first so the user picks the worst files first.
  // The browser renders this list in pages of 50 with search, so a
  // 1,511-file repo never renders 1,511 rows at once.
  const files = nodes
    .filter((n) => n.kind === 'file')
    .map((n) => ({ file: n.file, safe: n.safeCount, review: n.reviewCount }))
    .sort((a, b) => (b.safe - a.safe) || (b.review - a.review) || a.file.localeCompare(b.file));

  return {
    nodes,
    edges,
    root,
    generatedAt: new Date().toISOString(),
    summary,
    folders,
    findingsList,
    files,
  };
}

/**
 * Return a copy of map data showing one file only: its file node, its
 * symbol nodes, the edges between them, and its findings. Used by the
 * CLI single-file mode (--map on a file path) so the written map
 * contains only that file's dead code. Grades and reasons are untouched.
 */
function pruneMapDataToFile(data, fileRel) {
  const keptNodes = (data.nodes || []).filter((n) => n.file === fileRel);
  const keptIds = new Set(keptNodes.map((n) => n.id));
  const keptEdges = (data.edges || []).filter((e) => keptIds.has(e.from) && keptIds.has(e.to));
  const findingsList = (data.findingsList || []).filter((f) => f.file === fileRel);
  const safe = findingsList.filter((f) => f.grade === 'SAFE').length;
  const review = findingsList.filter((f) => f.grade === 'REVIEW').length;
  const folders = (data.folders || []).filter((f) => {
    const folder = fileRel.includes('/') ? fileRel.split('/')[0] : '(root)';
    return f.folder === folder;
  });
  return {
    ...data,
    nodes: keptNodes,
    edges: keptEdges,
    summary: {
      files: keptNodes.filter((n) => n.kind === 'file').length,
      imports: keptEdges.filter((e) => e.kind === 'import').length,
      safe,
      review,
      safeFiles: safe > 0 ? 1 : 0,
      reviewFiles: review > 0 ? 1 : 0,
    },
    folders,
    findingsList,
    files: [{ file: fileRel, safe, review }],
  };
}

function startPanelHtml(data) {
  const s = data.summary || { files: 0, imports: 0, safe: 0, review: 0, safeFiles: 0, reviewFiles: 0 };
  const list = data.findingsList || [];
  const safeList = list.filter((f) => f.grade === 'SAFE');
  const reviewList = list.filter((f) => f.grade === 'REVIEW');
  const folders = data.folders || [];
  const parts = [];
  parts.push('<h2>Start here: ' + s.safe + ' SAFE dead items in ' + s.safeFiles + ' files</h2>');
  parts.push('<p class="reason">Red is provably dead code (0 importers, 0 callers, 0 string refs). '
    + 'Delete SAFE first with <code>--fix</code>, then review the ' + s.review + ' REVIEW items in '
    + s.reviewFiles + ' files. ' + s.files + ' files scanned, ' + s.imports + ' imports.</p>');
  parts.push('<button type="button" class="start-btn" id="show-all-btn">Show all ' + s.files + ' files</button>');
  if (folders.length) {
    parts.push('<h3>Where the dead code is</h3>');
    for (const f of folders) {
      parts.push('<div class="folder-row"><span class="fr-sym">' + escapeHtml(f.folder) + '</span>'
        + '<span style="color:var(--dim);margin-left:auto">' + f.safe + ' SAFE · ' + f.review + ' REVIEW · ' + f.files + ' files</span></div>');
    }
  }
  const row = (f) => '<div class="finding-row start-row" data-file="' + escapeHtml(f.file)
    + '" data-sym="' + escapeHtml(f.symbol) + '" data-line="' + f.startLine + '">'
    + '<div class="fr-head"><span class="pill ' + f.grade + '">' + f.grade + '</span>'
    + '<span class="fr-sym">' + escapeHtml(f.symbol) + '</span>'
    + '<span style="color:var(--dim);margin-left:auto">' + escapeHtml(f.file) + ':' + f.startLine + '</span></div>'
    + '<div class="fr-reason">' + escapeHtml(f.reason) + '</div></div>';
  if (safeList.length) {
    parts.push('<h3>Delete first — SAFE (' + safeList.length + ')</h3>');
    let lastFolder = null;
    for (const f of safeList) {
      if (f.folder !== lastFolder) {
        parts.push('<div class="folder-head">' + escapeHtml(f.folder) + '</div>');
        lastFolder = f.folder;
      }
      parts.push(row(f));
    }
  } else {
    parts.push('<p class="reason">No SAFE dead code. Nothing to delete.</p>');
  }
  if (reviewList.length) {
    parts.push('<details><summary>Then review — REVIEW (' + reviewList.length + ')</summary>');
    for (const f of reviewList) parts.push(row(f));
    parts.push('</details>');
  }
  return parts.join('');
}

function renderHtml(data) {
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/-->/g, '--\\u003e');
  const s = data.summary || { files: 0, imports: 0, safe: 0, review: 0, safeFiles: 0, reviewFiles: 0 };
  const strip = 'Start here: <strong>' + s.safe + ' SAFE</strong> dead items in ' + s.safeFiles
    + ' files · ' + s.review + ' REVIEW to check after · ' + s.files + ' files scanned';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="generator" content="deadcode-map">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>deadcode-map — ${escapeHtml(data.root)}</title>
<style>
  :root {
    --bg: #09090b;
    --surface: #111113;
    --surface-2: #18181b;
    --border: #27272a;
    --border-strong: #3f3f46;
    --text: #fafafa;
    --muted: #a1a1aa;
    --dim: #71717a;
    --silver: #e4e4e7;
    --safe: #ef4444;
    --review: #f59e0b;
    --live: #22c55e;
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; background: var(--bg); color: var(--text); font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui, sans-serif; overflow: hidden; }
  header {
    height: 48px; padding: 0 16px; background: var(--surface); border-bottom: 1px solid var(--border);
    display: flex; align-items: center; justify-content: space-between; gap: 16px;
  }
  .brand { display: flex; align-items: center; gap: 10px; font-size: 14px; font-weight: 600; letter-spacing: -0.01em; }
  .brand .mark { width: 8px; height: 8px; border-radius: 50%; background: var(--safe); box-shadow: 0 0 0 3px rgba(239,68,68,0.18); }
  .brand .path { color: var(--dim); font-weight: 400; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; max-width: 38vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .legend { display: flex; align-items: center; gap: 14px; font-size: 12px; color: var(--muted); }
  .legend-item { display: flex; align-items: center; gap: 6px; }
  .dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
  #toolbar {
    height: 44px; padding: 0 16px; background: var(--bg); border-bottom: 1px solid var(--border);
    display: flex; align-items: center; gap: 10px;
  }
  #toolbar input, #toolbar select, #toolbar button {
    height: 28px; background: var(--surface); color: var(--text); border: 1px solid var(--border);
    border-radius: 6px; padding: 0 10px; font-size: 12px; font-family: inherit;
  }
  #toolbar input { width: 240px; }
  #toolbar input:focus, #toolbar select:focus { outline: none; border-color: var(--silver); }
  #toolbar button { cursor: pointer; color: var(--silver); transition: border-color 120ms, background 120ms; }
  #toolbar button:hover { background: var(--surface-2); border-color: var(--border-strong); }
  #toolbar button.active { background: var(--silver); color: var(--bg); border-color: var(--silver); font-weight: 600; }
  .spacer { flex: 1; }
  .meta-counts { font-size: 12px; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  #workspace { display: flex; height: calc(100vh - 92px); position: relative; }
  #stage { flex: 1; position: relative; overflow: hidden; background: radial-gradient(circle at 50% 45%, #111115 0%, #09090b 75%); }
  #canvas { width: 100%; height: 100%; display: block; cursor: grab; }
  #canvas.grabbing { cursor: grabbing; }
  #tooltip {
    position: absolute; pointer-events: none; display: none; z-index: 10;
    background: rgba(17, 17, 19, 0.96); border: 1px solid var(--border-strong); border-radius: 6px;
    padding: 6px 9px; font-size: 12px; color: var(--text); max-width: 300px;
    box-shadow: 0 8px 24px rgba(0,0,0,0.45);
  }
  #tooltip .tt-sub { color: var(--muted); font-size: 11px; margin-top: 2px; font-family: ui-monospace, monospace; }
  #shortcuts {
    position: absolute; left: 12px; bottom: 10px; font-size: 11px; color: var(--dim);
    background: rgba(9,9,11,0.75); padding: 4px 8px; border-radius: 5px; border: 1px solid var(--border);
    pointer-events: none;
  }
  #panel {
    width: 380px; background: var(--surface); border-left: 1px solid var(--border);
    padding: 18px; overflow-y: auto; display: flex; flex-direction: column; gap: 12px;
  }
  #panel h2 { font-size: 14px; margin: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: break-word; line-height: 1.4; }
  #panel h3 { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--dim); margin: 8px 0 4px; }
  .pill { display: inline-flex; align-items: center; gap: 6px; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; letter-spacing: 0.03em; }
  .pill.SAFE { background: rgba(239,68,68,0.16); color: #fca5a5; border: 1px solid rgba(239,68,68,0.35); }
  .pill.REVIEW { background: rgba(245,158,11,0.16); color: #fcd34d; border: 1px solid rgba(245,158,11,0.35); }
  .pill.LIVE { background: rgba(34,197,94,0.14); color: #86efac; border: 1px solid rgba(34,197,94,0.3); }
  .ev-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .ev-card { background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 8px 10px; }
  .ev-card .k { font-size: 10px; text-transform: uppercase; letter-spacing: 0.07em; color: var(--dim); }
  .ev-card .v { font-size: 13px; font-weight: 600; margin-top: 2px; font-family: ui-monospace, monospace; }
  .reason { font-size: 13px; color: var(--muted); line-height: 1.5; margin: 0; }
  .finding-row {
    background: var(--bg); border: 1px solid var(--border); border-radius: 6px;
    padding: 8px 10px; cursor: pointer; transition: border-color 120ms;
  }
  .finding-row:hover { border-color: var(--border-strong); }
  .finding-row .fr-head { display: flex; align-items: center; gap: 8px; font-size: 12px; }
  .finding-row .fr-sym { font-family: ui-monospace, monospace; font-weight: 600; color: var(--text); }
  .finding-row .fr-reason { font-size: 12px; color: var(--muted); margin-top: 4px; }
  #summary-strip {
    padding: 8px 16px; background: var(--surface-2); border-bottom: 1px solid var(--border);
    font-size: 13px; color: var(--muted);
  }
  #summary-strip strong { color: #fca5a5; }
  .start-btn {
    width: 100%; height: 30px; background: var(--surface-2); color: var(--silver);
    border: 1px solid var(--border-strong); border-radius: 6px; cursor: pointer; font-size: 12px;
  }
  .start-btn:hover { border-color: var(--silver); }
  .folder-row {
    display: flex; align-items: center; gap: 8px; background: var(--bg);
    border: 1px solid var(--border); border-radius: 6px; padding: 8px 10px; font-size: 12px;
  }
  .folder-row .fr-sym { font-family: ui-monospace, monospace; font-weight: 600; }
  .folder-head { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--dim); margin: 10px 0 4px; }
  #panel details { margin-top: 8px; }
  #panel summary { cursor: pointer; font-size: 12px; font-weight: 600; color: var(--muted); padding: 4px 0; }
  #panel code { font-family: ui-monospace, monospace; font-size: 12px; }
  #file-picker {
    position: absolute; left: 12px; top: 12px; width: 340px; max-height: calc(100% - 60px);
    background: var(--surface); border: 1px solid var(--border-strong); border-radius: 8px;
    display: flex; flex-direction: column; z-index: 20; box-shadow: 0 12px 32px rgba(0,0,0,0.5);
  }
  #file-picker[hidden] { display: none; }
  .fp-head { display: flex; align-items: center; gap: 8px; padding: 10px 12px 6px; font-size: 13px; }
  .fp-count { color: var(--dim); font-size: 11px; margin-left: auto; }
  #fp-close { background: none; border: none; color: var(--muted); font-size: 16px; cursor: pointer; padding: 0 4px; }
  #file-search { margin: 0 12px 8px; height: 28px; background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 0 10px; font-size: 12px; font-family: inherit; }
  #file-search:focus { outline: none; border-color: var(--silver); }
  .fp-all { margin: 0 12px 8px; height: 28px; background: var(--surface-2); color: var(--silver); border: 1px solid var(--border-strong); border-radius: 6px; cursor: pointer; font-size: 12px; }
  .fp-all:hover { border-color: var(--silver); }
  .fp-current { margin: 0 12px 8px; padding: 8px 10px; background: var(--bg); border: 1px solid var(--border-strong); border-radius: 6px; font-size: 12px; }
  .fp-current .fp-path { font-family: ui-monospace, monospace; font-weight: 600; overflow-wrap: break-word; }
  #file-list { overflow-y: auto; padding: 0 12px 8px; display: flex; flex-direction: column; gap: 4px; }
  .fp-row { display: flex; align-items: center; gap: 8px; background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 7px 10px; font-size: 12px; cursor: pointer; text-align: left; width: 100%; color: var(--text); font-family: inherit; }
  .fp-row:hover { border-color: var(--border-strong); }
  .fp-row.selected { border-color: var(--silver); }
  .fp-row .fp-path { font-family: ui-monospace, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
  .fp-badge { font-size: 11px; font-weight: 600; white-space: nowrap; }
  .fp-badge.safe { color: #fca5a5; }
  .fp-badge.review { color: #fcd34d; }
  .fp-badge.clean { color: var(--dim); font-weight: 400; }
  .fp-more { margin: 0 12px 12px; height: 28px; background: var(--surface-2); color: var(--silver); border: 1px solid var(--border); border-radius: 6px; cursor: pointer; font-size: 12px; }
  .fp-empty { color: var(--dim); font-size: 12px; padding: 8px 2px; }
  .diff-wrap { position: relative; }
  .diff-wrap pre {
    background: var(--bg); border: 1px solid var(--border); padding: 10px; border-radius: 6px;
    overflow-x: auto; font-size: 11.5px; line-height: 1.5; margin: 0; color: #fca5a5;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; word-break: break-word;
  }
  .copy-btn {
    position: absolute; top: 6px; right: 6px; font-size: 11px; padding: 3px 8px;
    background: var(--surface-2); color: var(--silver); border: 1px solid var(--border);
    border-radius: 4px; cursor: pointer;
  }
  .copy-btn:hover { border-color: var(--silver); }
  @media (max-width: 820px) {
    #workspace { flex-direction: column; }
    #panel { width: 100%; height: 42%; border-left: none; border-top: 1px solid var(--border); }
  }
</style>
</head>
<body>
<header>
  <div class="brand">
    <span class="mark"></span>
    <span>deadcode-map</span>
    <span class="path" title="${escapeHtml(data.root)}">${escapeHtml(data.root)}</span>
  </div>
  <div class="legend">
    <span class="legend-item"><span class="dot" style="background:var(--safe)"></span>SAFE</span>
    <span class="legend-item"><span class="dot" style="background:var(--review)"></span>REVIEW</span>
    <span class="legend-item"><span class="dot" style="background:var(--live)"></span>Live</span>
    <span class="legend-item"><span class="dot" style="background:#71717a"></span>Clean file</span>
  </div>
</header>
<div id="toolbar">
  <input id="search" type="text" placeholder="Search files or symbols… ( / )" autocomplete="off">
  <select id="filter">
    <option value="SAFE" selected>SAFE only — start here</option>
    <option value="REVIEW">REVIEW only</option>
    <option value="all">All grades</option>
    <option value="LIVE">Live only</option>
  </select>
  <button id="files-btn" type="button" title="Pick a file to inspect (file list with search)">Files</button>
  <button id="toggle-symbols" type="button" class="active">Symbols</button>
  <button id="fit-btn" type="button" title="Fit visible graph (F)">Fit</button>
  <button id="reheat-btn" type="button" title="Re-run layout">Relayout</button>
  <div class="spacer"></div>
  <span class="meta-counts" id="counts"></span>
</div>
<div id="summary-strip">${strip}</div>
<div id="workspace">
  <div id="stage">
    <canvas id="canvas"></canvas>
    <div id="tooltip"></div>
    <div id="shortcuts">Drag canvas to pan · Drag node to pin · Scroll to zoom · / search · F fit · Esc reset · Files button picks one file</div>
    <div id="file-picker" hidden>
      <div class="fp-head">
        <strong>Files</strong>
        <span id="fp-count" class="fp-count"></span>
        <button id="fp-close" type="button" title="Close file list">×</button>
      </div>
      <input id="file-search" type="text" placeholder="Search files…" autocomplete="off">
      <button id="all-files-btn" type="button" class="fp-all">All files — clear selection</button>
      <div id="fp-current" class="fp-current" hidden></div>
      <div id="file-list"></div>
      <button id="file-more" type="button" class="fp-more">Show more</button>
    </div>
  </div>
  <aside id="panel">
    ${startPanelHtml(data)}
  </aside>
</div>
<script>
(() => {
  const DATA = ${json};
  const canvas = document.getElementById('canvas');
  const ctx = canvas.getContext('2d');
  const panel = document.getElementById('panel');
  const tooltip = document.getElementById('tooltip');
  const searchEl = document.getElementById('search');
  const filterEl = document.getElementById('filter');
  const symBtn = document.getElementById('toggle-symbols');
  const filesBtn = document.getElementById('files-btn');
  const pickerEl = document.getElementById('file-picker');
  const fileSearchEl = document.getElementById('file-search');
  const fileListEl = document.getElementById('file-list');
  const fileMoreBtn = document.getElementById('file-more');
  const fpCountEl = document.getElementById('fp-count');
  const fpCurrentEl = document.getElementById('fp-current');

  // Batch 50: file picker state. selectedFile is a repo-relative path or
  // null for the full view. The list renders in pages of 50 so a 1,511-file
  // repo never puts 1,511 rows in the DOM at once.
  const FILE_PAGE = 50;
  let selectedFile = null;
  let fileListShown = FILE_PAGE;
  const pickerFiles = (DATA.files || []).slice();

  const COLOR = { SAFE: '#ef4444', REVIEW: '#f59e0b', LIVE: '#22c55e' };
  let W = 800, H = 600, scale = 1, ox = 0, oy = 0;
  let showSymbols = true;
  let selected = null, hovered = null;
  let draggingNode = null, panning = false, moved = false;
  let px = 0, py = 0;
  let alpha = 1.0;
  let rafId = null;

  function resize() {
    const rect = canvas.getBoundingClientRect();
    W = Math.max(1, rect.width);
    H = Math.max(1, rect.height);
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    scheduleDraw();
  }
  window.addEventListener('resize', resize);

  // Deterministic spiral seed so layout is reproducible and avoids center blow-ups.
  const nodes = DATA.nodes.map((n, i) => {
    const angle = i * 2.399963229728653;
    const radius = 28 * Math.sqrt(i + 1);
    return {
      ...n,
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
      vx: 0,
      vy: 0,
      r: n.kind === 'file' ? Math.min(18, 9 + Math.sqrt((n.findings || []).length) * 2.2) : 5.5,
      pinned: false,
    };
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));

  // Place symbol nodes right beside their parent file before simulation begins.
  for (const n of nodes) {
    if (n.kind === 'symbol' && byId.has(n.parent)) {
      const p = byId.get(n.parent);
      const a = (n.id * 1.7) % (Math.PI * 2);
      n.x = p.x + Math.cos(a) * 26;
      n.y = p.y + Math.sin(a) * 26;
    }
  }

  const edges = DATA.edges
    .map((e) => ({ a: byId.get(e.from), b: byId.get(e.to), kind: e.kind || 'import', dynamic: Boolean(e.dynamic) }))
    .filter((e) => e.a && e.b);

  const neighborIds = new Map();
  for (const e of edges) {
    if (!neighborIds.has(e.a.id)) neighborIds.set(e.a.id, new Set());
    if (!neighborIds.has(e.b.id)) neighborIds.set(e.b.id, new Set());
    neighborIds.get(e.a.id).add(e.b.id);
    neighborIds.get(e.b.id).add(e.a.id);
  }

  // Barnes-Hut quadtree for O(N log N) repulsion on large graphs.
  class Quad {
    constructor(x, y, s) { this.x = x; this.y = y; this.s = s; this.mass = 0; this.cx = 0; this.cy = 0; this.body = null; this.children = null; }
    insert(b) {
      if (this.mass === 0 && !this.children) {
        this.body = b; this.mass = 1; this.cx = b.x; this.cy = b.y; return;
      }
      if (!this.children) {
        if (this.s < 2) { this.mass += 1; return; }
        const h = this.s / 2;
        this.children = [
          new Quad(this.x, this.y, h),
          new Quad(this.x + h, this.y, h),
          new Quad(this.x, this.y + h, h),
          new Quad(this.x + h, this.y + h, h),
        ];
        if (this.body) { this._put(this.body); this.body = null; }
      }
      this._put(b);
      this.cx = (this.cx * this.mass + b.x) / (this.mass + 1);
      this.cy = (this.cy * this.mass + b.y) / (this.mass + 1);
      this.mass += 1;
    }
    _put(b) {
      const h = this.s / 2;
      const idx = (b.x >= this.x + h ? 1 : 0) + (b.y >= this.y + h ? 2 : 0);
      this.children[idx].insert(b);
    }
    applyForce(b, theta, k) {
      if (this.mass === 0 || this.body === b) return;
      const dx = this.cx - b.x;
      const dy = this.cy - b.y;
      const d2 = dx * dx + dy * dy + 25;
      const d = Math.sqrt(d2);
      if (!this.children || (this.s / d) < theta) {
        const f = (k * this.mass) / d2;
        b.vx -= (dx / d) * f;
        b.vy -= (dy / d) * f;
      } else {
        for (let i = 0; i < 4; i++) this.children[i].applyForce(b, theta, k);
      }
    }
  }

  function step() {
    if (nodes.length === 0) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of nodes) {
      if (n.x < minX) minX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.x > maxX) maxX = n.x;
      if (n.y > maxY) maxY = n.y;
    }
    const size = Math.max(maxX - minX, maxY - minY, 200) + 40;
    const qt = new Quad(minX - 20, minY - 20, size);
    for (const n of nodes) qt.insert(n);

    const repulse = 1200 * alpha;
    for (const n of nodes) {
      if (n.pinned) continue;
      qt.applyForce(n, 0.75, repulse);
      // Gentle gravity toward origin.
      n.vx += -n.x * 0.0025 * alpha;
      n.vy += -n.y * 0.0025 * alpha;
    }

    for (const e of edges) {
      const dx = e.b.x - e.a.x;
      const dy = e.b.y - e.a.y;
      const d = Math.hypot(dx, dy) || 1;
      const target = e.kind === 'contains' ? 28 : 115;
      const stiffness = e.kind === 'contains' ? 0.08 : 0.014;
      const f = (d - target) * stiffness * alpha;
      const fx = (dx / d) * f;
      const fy = (dy / d) * f;
      if (!e.a.pinned) { e.a.vx += fx; e.a.vy += fy; }
      if (!e.b.pinned) { e.b.vx -= fx; e.b.vy -= fy; }
    }

    for (const n of nodes) {
      if (n.pinned) { n.vx = 0; n.vy = 0; continue; }
      n.vx *= 0.82;
      n.vy *= 0.82;
      n.x += Math.max(-25, Math.min(25, n.vx));
      n.y += Math.max(-25, Math.min(25, n.vy));
    }

    alpha *= 0.986;
  }

  function isVisible(n) {
    if (selectedFile && n.file !== selectedFile) return false;
    if (!showSymbols && n.kind === 'symbol') return false;
    const q = searchEl.value.trim().toLowerCase();
    const f = filterEl.value;
    if (f !== 'all' && n.grade !== f) return false;
    if (q) {
      const hay = (n.label + ' ' + n.file).toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }

  function fitView() {
    const vis = nodes.filter(isVisible);
    const list = vis.length ? vis : nodes;
    if (!list.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of list) {
      minX = Math.min(minX, n.x - n.r);
      minY = Math.min(minY, n.y - n.r);
      maxX = Math.max(maxX, n.x + n.r);
      maxY = Math.max(maxY, n.y + n.r);
    }
    const gw = Math.max(100, maxX - minX + 120);
    const gh = Math.max(100, maxY - minY + 120);
    scale = Math.max(0.15, Math.min(2.2, Math.min(W / gw, H / gh)));
    ox = W / 2 - ((minX + maxX) / 2) * scale;
    oy = H / 2 - ((minY + maxY) / 2) * scale;
    scheduleDraw();
  }

  function draw() {
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(scale, scale);

    const activeSet = selected ? (neighborIds.get(selected.id) || new Set()) : null;

    for (const e of edges) {
      if (!isVisible(e.a) || !isVisible(e.b)) continue;
      const isHighlighted = selected && (e.a === selected || e.b === selected);
      ctx.beginPath();
      if (e.kind === 'contains') {
        ctx.strokeStyle = isHighlighted ? 'rgba(228,228,231,0.55)' : 'rgba(113,113,122,0.28)';
        ctx.lineWidth = isHighlighted ? 1.3 : 0.8;
        ctx.setLineDash([2, 2]);
      } else {
        ctx.strokeStyle = isHighlighted ? 'rgba(228,228,231,0.75)' : (selected ? 'rgba(63,63,70,0.22)' : 'rgba(82,82,91,0.45)');
        ctx.lineWidth = isHighlighted ? 1.5 : 1;
        ctx.setLineDash(e.dynamic ? [4, 4] : []);
      }
      ctx.moveTo(e.a.x, e.a.y);
      ctx.lineTo(e.b.x, e.b.y);
      ctx.stroke();

      // Directional arrowhead on import edges when zoomed in enough.
      if (e.kind === 'import' && scale > 0.45) {
        const angle = Math.atan2(e.b.y - e.a.y, e.b.x - e.a.x);
        const ax = e.b.x - Math.cos(angle) * (e.b.r + 4);
        const ay = e.b.y - Math.sin(angle) * (e.b.r + 4);
        const sz = 5;
        ctx.setLineDash([]);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(ax - sz * Math.cos(angle - 0.45), ay - sz * Math.sin(angle - 0.45));
        ctx.lineTo(ax - sz * Math.cos(angle + 0.45), ay - sz * Math.sin(angle + 0.45));
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.setLineDash([]);

    for (const n of nodes) {
      if (!isVisible(n)) continue;
      const dimmed = selected && n !== selected && !activeSet.has(n.id);
      ctx.globalAlpha = dimmed ? 0.22 : 1;

      const fill = n.kind === 'file'
        ? (n.grade === 'LIVE' ? '#52525b' : (COLOR[n.grade] || '#71717a'))
        : (COLOR[n.grade] || '#a1a1aa');

      ctx.beginPath();
      if (n.kind === 'symbol') {
        const s = n.r;
        ctx.rect(n.x - s, n.y - s, s * 2, s * 2);
      } else {
        ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
      }
      ctx.fillStyle = fill;
      ctx.fill();

      if (n === selected || n === hovered) {
        ctx.strokeStyle = '#fafafa';
        ctx.lineWidth = n === selected ? 2.2 : 1.4;
        ctx.stroke();
      }

      // Batch 49: in the SAFE-first default view, dead files are always labelled
      // (basename) at any zoom — the fit-to-view of a large repo never reaches
      // the scale where labels used to appear, so the first view was anonymous.
      const alwaysLabel = n.kind === 'file' && n.grade === 'SAFE' && filterEl.value === 'SAFE';
      if (alwaysLabel || (n.kind === 'file' && scale > 0.52) || (n.kind === 'symbol' && scale > 1.05) || n === selected || n === hovered) {
        ctx.fillStyle = n === selected ? '#fafafa' : '#d4d4d8';
        ctx.font = (n.kind === 'file' ? '500 11px' : '400 10px') + ' ui-monospace, SFMono-Regular, Menlo, monospace';
        const base = alwaysLabel ? n.label.split('/').pop() : n.label;
        const txt = base.length > 36 ? '…' + base.slice(-35) : base;
        ctx.fillText(txt, n.x + n.r + 5, n.y + 3.5);
      }
    }

    ctx.globalAlpha = 1;
    ctx.restore();
  }

  function tick() {
    rafId = null;
    if (alpha > 0.012) {
      step();
      draw();
      rafId = requestAnimationFrame(tick);
    } else {
      draw();
    }
  }

  function scheduleDraw() {
    if (!rafId) rafId = requestAnimationFrame(tick);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  // Batch 49: the guided start panel is the panel's home state. Capture it
  // once at load; Esc / deselect restores it instead of an empty prompt.
  const startHtml = panel.innerHTML;
  function wireStartRows() {
    const showAll = document.getElementById('show-all-btn');
    if (showAll) {
      showAll.addEventListener('click', () => {
        filterEl.value = 'all';
        scheduleDraw();
        fitView();
      });
    }
    panel.querySelectorAll('.start-row').forEach((row) => {
      row.addEventListener('click', () => {
        const file = row.getAttribute('data-file');
        const sym = row.getAttribute('data-sym');
        const ln = Number(row.getAttribute('data-line'));
        const match = nodes.find((x) => x.kind === 'symbol' && x.file === file && x.label === sym && (x.startLine || 1) === ln)
          || nodes.find((x) => x.kind === 'file' && x.file === file);
        if (match) {
          show(match);
          // Centre the chosen node so the list click also navigates the graph.
          ox = W / 2 - match.x * scale;
          oy = H / 2 - match.y * scale;
          scheduleDraw();
        }
      });
    });
  }
  wireStartRows();

  // Batch 50: file picker. Worst files first (server order: SAFE desc,
  // REVIEW desc), searchable, paged at 50 rows. Picking a file filters
  // the graph and the findings panel to that file only; All files (or
  // Esc) returns to the full view.
  function pickerMatches() {
    const q = fileSearchEl.value.trim().toLowerCase();
    if (!q) return pickerFiles;
    return pickerFiles.filter((f) => f.file.toLowerCase().includes(q));
  }
  function renderFileList() {
    const matches = pickerMatches();
    const shown = matches.slice(0, fileListShown);
    const withDead = pickerFiles.filter((f) => f.safe > 0 || f.review > 0).length;
    fpCountEl.textContent = pickerFiles.length + ' files · ' + withDead + ' with dead code'
      + (matches.length !== pickerFiles.length ? ' · ' + matches.length + ' matching' : '');
    if (selectedFile) {
      const cur = pickerFiles.find((f) => f.file === selectedFile);
      fpCurrentEl.hidden = false;
      fpCurrentEl.innerHTML = 'Showing: <span class="fp-path">' + esc(selectedFile) + '</span><br>'
        + '<span style="color:var(--muted)">' + (cur ? cur.safe : 0) + ' SAFE · ' + (cur ? cur.review : 0)
        + ' REVIEW in this file</span>';
    } else {
      fpCurrentEl.hidden = true;
      fpCurrentEl.innerHTML = '';
    }
    if (!shown.length) {
      fileListEl.innerHTML = '<div class="fp-empty">No files match that search.</div>';
    } else {
      fileListEl.innerHTML = shown.map((f) => {
        const badge = f.safe > 0 || f.review > 0
          ? '<span class="fp-badge safe">' + f.safe + ' SAFE</span> <span class="fp-badge review">' + f.review + ' REVIEW</span>'
          : '<span class="fp-badge clean">clean</span>';
        return '<button type="button" class="fp-row' + (f.file === selectedFile ? ' selected' : '')
          + '" data-file="' + esc(f.file) + '"><span class="fp-path" title="' + esc(f.file) + '">'
          + esc(f.file) + '</span>' + badge + '</button>';
      }).join('');
    }
    fileMoreBtn.style.display = matches.length > fileListShown ? '' : 'none';
    fileMoreBtn.textContent = 'Show more (' + (matches.length - fileListShown) + ' remaining)';
    fileListEl.querySelectorAll('.fp-row').forEach((row) => {
      row.addEventListener('click', () => selectFile(row.getAttribute('data-file')));
    });
  }
  function selectFile(rel) {
    selectedFile = rel;
    renderFileList();
    const node = nodes.find((x) => x.kind === 'file' && x.file === rel);
    if (node) {
      show(node);
      fitView();
    } else {
      scheduleDraw();
    }
  }
  function clearFileSelection() {
    if (!selectedFile) return;
    selectedFile = null;
    renderFileList();
    show(null);
    fitView();
  }
  filesBtn.addEventListener('click', () => {
    pickerEl.hidden = !pickerEl.hidden;
    if (!pickerEl.hidden) {
      fileListShown = FILE_PAGE;
      renderFileList();
      fileSearchEl.focus();
    }
  });
  document.getElementById('fp-close').addEventListener('click', () => { pickerEl.hidden = true; });
  document.getElementById('all-files-btn').addEventListener('click', clearFileSelection);
  fileSearchEl.addEventListener('input', () => { fileListShown = FILE_PAGE; renderFileList(); });
  fileMoreBtn.addEventListener('click', () => { fileListShown += FILE_PAGE; renderFileList(); });
  renderFileList();

  function show(n) {
    selected = n;
    scheduleDraw();
    if (!n) {
      panel.innerHTML = startHtml;
      wireStartRows();
      return;
    }
    const ev = n.evidence || {};
    const parts = [];
    if (n.kind === 'file') {
      parts.push('<h2>' + esc(n.label) + '</h2>');
      parts.push('<div><span class="pill ' + n.grade + '">' + n.grade + '</span></div>');
      parts.push('<div class="ev-grid">'
        + '<div class="ev-card"><div class="k">SAFE</div><div class="v">' + n.safeCount + '</div></div>'
        + '<div class="ev-card"><div class="k">REVIEW</div><div class="v">' + n.reviewCount + '</div></div>'
        + '<div class="ev-card"><div class="k">Size</div><div class="v">' + n.size + ' B</div></div>'
        + '<div class="ev-card"><div class="k">Language</div><div class="v">' + esc(n.language) + '</div></div>'
        + '</div>');
      if ((n.findings || []).length) {
        parts.push('<h3>Findings (' + n.findings.length + ')</h3>');
        for (const f of n.findings) {
          parts.push('<div class="finding-row" data-sym="' + esc(f.symbol || '') + '" data-line="' + (f.startLine || 1) + '">'
            + '<div class="fr-head"><span class="pill ' + f.grade + '">' + f.grade + '</span>'
            + '<span class="fr-sym">' + esc(f.symbol || f.category) + '</span>'
            + '<span style="color:var(--dim);margin-left:auto">:' + (f.startLine || 1) + '</span></div>'
            + '<div class="fr-reason">' + esc(f.reason) + '</div></div>');
        }
      } else {
        parts.push('<p class="reason">No dead code findings in this file.</p>');
      }
    } else {
      parts.push('<h2>' + esc(n.label) + '</h2>');
      parts.push('<div><span class="pill ' + n.grade + '">' + n.grade + ' · ' + esc(n.category || '') + '</span></div>');
      parts.push('<p class="reason">' + esc(n.reason || '') + '</p>');
      parts.push('<div class="ev-grid">'
        + '<div class="ev-card"><div class="k">Importers</div><div class="v">' + (ev.importers ?? '—') + '</div></div>'
        + '<div class="ev-card"><div class="k">Callers</div><div class="v">' + (ev.callers ?? '—') + '</div></div>'
        + '<div class="ev-card"><div class="k">Last touched</div><div class="v">' + (ev.gitAgeDays != null ? ev.gitAgeDays + 'd ago' : 'no git') + '</div></div>'
        + '<div class="ev-card"><div class="k">Coverage</div><div class="v">' + (ev.coveragePct != null ? ev.coveragePct + '%' : 'n/a') + '</div></div>'
        + '</div>');
      parts.push('<p class="reason" style="font-family:ui-monospace,monospace;font-size:12px">' + esc(n.file) + ':' + (n.startLine || 1) + '</p>');
      if (ev.stringRefs && ev.stringRefs.length) {
        parts.push('<p class="reason">String refs: ' + esc(ev.stringRefs.join(', ')) + '</p>');
      }
      if (n.deleteDiff) {
        parts.push('<h3>Delete diff</h3><div class="diff-wrap"><button type="button" class="copy-btn" id="copy-diff">Copy</button><pre>' + esc(n.deleteDiff) + '</pre></div>');
      }
    }
    panel.innerHTML = parts.join('');
    const copyBtn = document.getElementById('copy-diff');
    if (copyBtn && n.deleteDiff) {
      copyBtn.addEventListener('click', () => {
        if (navigator.clipboard) navigator.clipboard.writeText(n.deleteDiff).catch(() => {});
        copyBtn.textContent = 'Copied';
        setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1200);
      });
    }
    panel.querySelectorAll('.finding-row').forEach((row) => {
      row.addEventListener('click', () => {
        const sym = row.getAttribute('data-sym');
        const ln = Number(row.getAttribute('data-line'));
        const match = nodes.find((x) => x.kind === 'symbol' && x.file === n.file && x.label === sym && (x.startLine || 1) === ln);
        if (match) show(match);
      });
    });
  }

  function hitTest(clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    const mx = (clientX - r.left - ox) / scale;
    const my = (clientY - r.top - oy) / scale;
    let best = null, bd = Infinity;
    for (const n of nodes) {
      if (!isVisible(n)) continue;
      const d = Math.hypot(n.x - mx, n.y - my);
      const pad = Math.max(5, 6 / scale);
      if (d <= n.r + pad && d < bd) { bd = d; best = n; }
    }
    return best;
  }

  canvas.addEventListener('mousedown', (e) => {
    px = e.clientX; py = e.clientY; moved = false;
    const hit = hitTest(e.clientX, e.clientY);
    if (hit) {
      draggingNode = hit;
      hit.pinned = true;
    } else {
      panning = true;
    }
    canvas.classList.add('grabbing');
  });

  window.addEventListener('mouseup', () => {
    draggingNode = null;
    panning = false;
    canvas.classList.remove('grabbing');
  });

  window.addEventListener('mousemove', (e) => {
    const dx = e.clientX - px;
    const dy = e.clientY - py;
    if (draggingNode) {
      if (Math.hypot(dx, dy) > 2) moved = true;
      draggingNode.x += dx / scale;
      draggingNode.y += dy / scale;
      px = e.clientX; py = e.clientY;
      alpha = Math.max(alpha, 0.25);
      scheduleDraw();
      return;
    }
    if (panning) {
      if (Math.hypot(dx, dy) > 2) moved = true;
      ox += dx; oy += dy;
      px = e.clientX; py = e.clientY;
      scheduleDraw();
      return;
    }
    const rect = canvas.getBoundingClientRect();
    if (e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
      const hit = hitTest(e.clientX, e.clientY);
      if (hit !== hovered) {
        hovered = hit;
        scheduleDraw();
      }
      if (hit) {
        tooltip.style.display = 'block';
        tooltip.style.left = (e.clientX - rect.left + 12) + 'px';
        tooltip.style.top = (e.clientY - rect.top + 12) + 'px';
        tooltip.innerHTML = '<strong>' + esc(hit.label) + '</strong><div class="tt-sub">'
          + hit.grade + ' · ' + (hit.kind === 'file' ? ((hit.findings || []).length + ' findings') : (hit.category || 'symbol'))
          + '</div>';
      } else {
        tooltip.style.display = 'none';
      }
    }
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    const mx = e.clientX - r.left;
    const my = e.clientY - r.top;
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    const nextScale = Math.max(0.12, Math.min(4, scale * factor));
    ox = mx - ((mx - ox) / scale) * nextScale;
    oy = my - ((my - oy) / scale) * nextScale;
    scale = nextScale;
    scheduleDraw();
  }, { passive: false });

  canvas.addEventListener('click', (e) => {
    if (moved) return;
    const hit = hitTest(e.clientX, e.clientY);
    show(hit);
  });

  searchEl.addEventListener('input', () => scheduleDraw());
  filterEl.addEventListener('change', () => { scheduleDraw(); fitView(); });
  symBtn.addEventListener('click', () => {
    showSymbols = !showSymbols;
    symBtn.classList.toggle('active', showSymbols);
    scheduleDraw();
  });
  document.getElementById('fit-btn').addEventListener('click', fitView);
  document.getElementById('reheat-btn').addEventListener('click', () => {
    for (const n of nodes) n.pinned = false;
    alpha = 0.8;
    scheduleDraw();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement !== searchEl) {
      e.preventDefault();
      searchEl.focus();
    } else if (e.key === 'Escape') {
      searchEl.blur();
      if (selectedFile) clearFileSelection();
      else show(null);
    } else if ((e.key === 'f' || e.key === 'F') && document.activeElement !== searchEl) {
      fitView();
    }
  });

  // Batch 49: toolbar counts come from the same summary as the strip and the
  // start panel, so the three never disagree (the old node-based REVIEW count
  // missed file-category REVIEW findings: 71 vs the true 74 on umami).
  const s = DATA.summary || {};
  const fileCount = s.files ?? DATA.nodes.filter((n) => n.kind === 'file').length;
  const importCount = s.imports ?? DATA.edges.filter((e) => e.kind === 'import').length;
  const safeCount = s.safe ?? DATA.nodes.filter((n) => n.kind === 'symbol' && n.grade === 'SAFE').length;
  const reviewCount = s.review ?? DATA.nodes.filter((n) => n.kind === 'symbol' && n.grade === 'REVIEW').length;
  document.getElementById('counts').textContent = fileCount + ' files · ' + importCount + ' imports · ' + safeCount + ' SAFE · ' + reviewCount + ' REVIEW';

  resize();
  // Pre-warm layout synchronously for 60 ticks so initial frame opens cleanly spread out.
  for (let i = 0; i < 60; i++) step();
  fitView();
  scheduleDraw();
})();
</script>
</body>
</html>
`;
}

function writeMap(root, graph, findings, outPath, opts) {
  let data = buildMapData(root, graph, findings);
  // Single-file mode: the written map must contain only that file.
  if (opts && opts.singleFile) data = pruneMapDataToFile(data, opts.singleFile);
  const html = renderHtml(data);
  fs.writeFileSync(outPath, html, 'utf8');
  return outPath;
}

module.exports = { writeMap, buildMapData, renderHtml, startPanelHtml, pruneMapDataToFile };
