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

  // Findings on files the graph never walked (dependency findings on
  // package.json): give them a file node so the tree places every
  // finding and the root totals match the summary. Without this the
  // tree silently dropped them (umami: the root showed 72 REVIEW
  // against the true 74).
  for (const [file, list] of findingsByFile) {
    if (fileNodeByRel.has(file)) continue;
    const safeCount = list.filter((f) => f.grade === 'SAFE').length;
    const reviewCount = list.filter((f) => f.grade === 'REVIEW').length;
    const node = {
      id: id++,
      kind: 'file',
      label: file,
      file,
      language: file.endsWith('.json') ? 'json' : '',
      grade: safeCount > 0 ? 'SAFE' : reviewCount > 0 ? 'REVIEW' : 'LIVE',
      size: 0,
      safeCount,
      reviewCount,
      findings: list,
    };
    fileIndex.set(file, node.id);
    fileNodeByRel.set(file, node);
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
      findingId: f.id || null,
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
    tree: buildTree(nodes.filter((n) => n.kind === 'file')),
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
    tree: buildTree(keptNodes.filter((n) => n.kind === 'file')),
  };
}

/**
 * Build the folder tree for the mind-map view (batch 51) from the file
 * nodes of buildMapData. Root -> folders -> files, left to right.
 * Every folder aggregates its subtree: file count, SAFE / REVIEW counts,
 * and the worst grade (SAFE if any descendant is SAFE, else REVIEW if
 * any is REVIEW, else LIVE for clean). Children sort folders first,
 * then files, alphabetical inside each group. Pure data: grades and
 * reasons are untouched, so scan output stays byte-identical.
 */
function buildTree(fileNodes) {
  const root = {
    kind: 'root', name: '', path: '', children: [],
    files: 0, safe: 0, review: 0, grade: 'LIVE',
  };
  const folderByPath = new Map([['', root]]);
  const sorted = [...fileNodes].sort((a, b) => a.file.localeCompare(b.file));
  for (const fn of sorted) {
    const parts = fn.file.split('/');
    let parent = root;
    let cur = '';
    for (let i = 0; i < parts.length - 1; i++) {
      cur = cur ? `${cur}/${parts[i]}` : parts[i];
      let folder = folderByPath.get(cur);
      if (!folder) {
        folder = {
          kind: 'folder', name: parts[i], path: cur, children: [],
          files: 0, safe: 0, review: 0, grade: 'LIVE',
        };
        folderByPath.set(cur, folder);
        parent.children.push(folder);
      }
      parent = folder;
    }
    parent.children.push({
      kind: 'file',
      name: parts[parts.length - 1],
      path: fn.file,
      file: fn.file,
      safe: fn.safeCount,
      review: fn.reviewCount,
      grade: fn.grade,
      language: fn.language,
      size: fn.size,
      children: [],
    });
  }
  function aggregate(n) {
    for (const c of n.children) aggregate(c);
    if (n.kind !== 'file') {
      n.files = n.children.reduce((s, c) => s + (c.kind === 'file' ? 1 : c.files), 0);
      n.safe = n.children.reduce((s, c) => s + c.safe, 0);
      n.review = n.children.reduce((s, c) => s + c.review, 0);
      n.grade = n.safe > 0 ? 'SAFE' : n.review > 0 ? 'REVIEW' : 'LIVE';
    }
    n.children.sort((a, b) => {
      const ka = a.kind === 'file' ? 1 : 0;
      const kb = b.kind === 'file' ? 1 : 0;
      return ka - kb || a.name.localeCompare(b.name);
    });
  }
  aggregate(root);
  return root;
}

/**
 * Terminal command that deletes the SAFE findings in one file.
 * Quoted when the path contains spaces or quotes, so the copied
 * command always pastes as one argument.
 */
function fixCommandForFile(fileRel) {
  const needsQuotes = /[\s'"]/.test(fileRel);
  const arg = needsQuotes ? `"${fileRel.replace(/"/g, '\\"')}"` : fileRel;
  return `deadcode-map ${arg} --fix`;
}

/**
 * Pure left-to-right tidy-tree layout for the mind-map view.
 *
 * Self-contained on purpose: renderHtml embeds this function's source
 * into the map HTML, so it must not close over any module-scope value.
 * Every constant it needs is declared inside it.
 *
 * Input: the folder tree from buildTree.
 * opts: { expanded, filter, search, selectedFile }
 *   expanded    — map folder-path -> true/false; absent means the
 *                 default: a narrowed view with at most 60 visible
 *                 files auto-expands its folders so the dead files
 *                 are visible at once, while a large view expands
 *                 only folders at depth <= 1. A search expands
 *                 everything it matches.
 *   filter      — 'SAFE' | 'REVIEW' | 'all' | 'LIVE'; a file is shown
 *                 when its worst grade equals the filter (or 'all').
 *   search      — substring matched against the file path, case-insensitive.
 *   selectedFile— repo-relative path; when set, only that file and its
 *                 ancestors are shown.
 * Returns positioned visible nodes, parent->child elbow edges, and the
 * SVG size. A folder is visible when it has a visible descendant.
 * Leaf rows are assigned top to bottom; a parent sits at the midpoint
 * of its visible children.
 */
function computeTreeLayout(tree, opts) {
  const ROW_H = 32;
  const COL_W = 260;
  const NODE_W = 232;
  const NODE_H = 26;
  const PAD = 20;
  const o = opts || {};
  const filter = o.filter || 'SAFE';
  const search = (o.search || '').trim().toLowerCase();
  const selectedFile = o.selectedFile || null;
  const expanded = o.expanded || {};

  function fileMatches(n) {
    if (selectedFile && n.path !== selectedFile) return false;
    if (filter !== 'all' && n.grade !== filter) return false;
    if (search && n.path.toLowerCase().indexOf(search) === -1) return false;
    return true;
  }

  function isExpanded(n, depth) {
    if (search) return true;
    if (Object.prototype.hasOwnProperty.call(expanded, n.path)) return !!expanded[n.path];
    // Default: when the narrowed view is small (a SAFE-first view on
    // umami holds 28 files), expand the folders on the path to them so
    // the first view shows the dead files, not just closed folders.
    // When the view is large (the full tree, or all clean files),
    // expand only depth <= 1 so a 1,511-file repo still opens readable.
    if (autoExpand) return true;
    return depth <= 1;
  }

  // Prune to visible nodes first: a folder survives only when it has a
  // visible descendant, so empty folders never appear under a filter.
  function prune(n) {
    if (n.kind === 'file') return fileMatches(n) ? n : null;
    const kids = [];
    for (const c of n.children || []) {
      const p = prune(c);
      if (p) kids.push(p);
    }
    if (!kids.length) return null;
    const copy = {};
    for (const k of Object.keys(n)) copy[k] = n[k];
    copy.children = kids;
    return copy;
  }

  const visible = prune(tree);
  if (!visible) {
    return { nodes: [], edges: [], width: PAD * 2 + NODE_W, height: PAD * 2 };
  }

  // How many files the narrowed view holds: small views auto-expand
  // their folders (see isExpanded); large views stay collapsed.
  let visibleFiles = 0;
  (function countFiles(n) {
    if (n.kind === 'file') { visibleFiles += 1; return; }
    for (const c of n.children || []) countFiles(c);
  })(visible);
  const autoExpand = visibleFiles <= 60;

  const nodes = [];
  const edges = [];
  let nextRow = 0;
  let maxDepth = 0;

  function place(n, depth) {
    const kids = n.children || [];
    const open = n.kind !== 'folder' || isExpanded(n, depth);
    const shown = open ? kids : [];
    const placed = [];
    for (const c of shown) placed.push({ child: c, y: place(c, depth + 1) });
    let y;
    if (!placed.length) {
      y = nextRow * ROW_H + PAD + NODE_H / 2;
      nextRow += 1;
    } else {
      y = (placed[0].y + placed[placed.length - 1].y) / 2;
    }
    const x = PAD + depth * COL_W;
    if (depth > maxDepth) maxDepth = depth;
    nodes.push({
      key: n.path,
      kind: n.kind,
      name: n.name,
      depth,
      x,
      y,
      grade: n.grade,
      safe: n.safe,
      review: n.review,
      files: n.files || 0,
      collapsed: n.kind === 'folder' && kids.length > 0 && !open,
      hasChildren: kids.length > 0,
      file: n.kind === 'file' ? n.file : null,
      language: n.language || null,
      size: n.size || 0,
    });
    for (const p of placed) {
      edges.push({
        from: n.path,
        to: p.child.path,
        x1: x + NODE_W,
        y1: y,
        x2: PAD + (depth + 1) * COL_W,
        y2: p.y,
      });
    }
    return y;
  }

  place(visible, 0);
  return {
    nodes,
    edges,
    width: PAD * 2 + maxDepth * COL_W + NODE_W,
    height: nextRow * ROW_H + PAD * 2,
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

/**
 * Build the client script for the map HTML (batch 51). The client code
 * lives in src/map-client.js and is inlined here, so the --map output
 * stays a single self-contained HTML file with no external scripts.
 * Placeholders are replaced with the scan data, the serve-mode flag, and
 * the sources of the two pure functions the browser must run itself:
 * the tree layout and the fix-command builder (both are also unit-tested
 * in Node, so the browser runs exactly the tested code).
 */
const CLIENT_SCRIPT = `
(() => {
  // The client script for the map HTML. It lives in this template
  // literal (not a separate file) so the map stays a single
  // self-contained HTML file and the analyzer sees it as code.
  // It must stay free of backticks, dollar-brace sequences, and
  // backslash escapes: the template literal eats a lone backslash,
  // so a regex escape would arrive in the browser broken.
  // Placeholders are replaced by buildClientScript in src/map.js:
  // the scan data, the serve-mode flag, the deletes-enabled flag, and
  // the sources of the two pure functions the browser must run itself
  // (tree layout and fix-command builder) are injected at render time.
  // The tokens themselves appear exactly once each, on the lines below,
  // so a plain string replace reaches the code, not a comment.
  let DATA = __MAP_DATA__;
  const SERVE = __SERVE_MODE__;
  const DELETES_ENABLED = __DELETES_ENABLED__;
  const layoutTree = __LAYOUT_FN__;
  const fixCommandForFile = __FIX_CMD_FN__;

  const svg = document.getElementById('tree-svg');
  const emptyEl = document.getElementById('tree-empty');
  const panel = document.getElementById('panel');
  const searchEl = document.getElementById('search');
  const filterEl = document.getElementById('filter');
  const filesBtn = document.getElementById('files-btn');
  const pickerEl = document.getElementById('file-picker');
  const fileSearchEl = document.getElementById('file-search');
  const fileListEl = document.getElementById('file-list');
  const fileMoreBtn = document.getElementById('file-more');
  const fpCountEl = document.getElementById('fp-count');
  const fpCurrentEl = document.getElementById('fp-current');

  const FILE_PAGE = 50;
  const NODE_W = 232;
  const NODE_H = 26;

  // Inline SVG glyphs (no emoji, no external icon font).
  const FILE_GLYPH = 'M4 1.5h5.5L13 5v8.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1z M9.5 1.5V5H13';
  const FOLDER_GLYPH = 'M2 4a1 1 0 0 1 1-1h3l1.5 2H13a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4z';
  const ROOT_GLYPH = 'M8 1.5 14 5 8 8.5 2 5z M2 9.5l6 3 6-3 M2 12.5l6 3 6-3';

  let selectedFile = null; // repo-relative path from the file picker, or null
  let fileListShown = FILE_PAGE;
  let pickerFiles = (DATA.files || []).slice();
  let expanded = {}; // folder path -> true/false; absent = depth <= 1 expanded
  let selected = null; // { kind: 'file', file } — the file the panel shows

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  function rootLabel() {
    const root = DATA.root || 'project';
    const trimmed = root.endsWith('/') ? root.slice(0, -1) : root;
    const base = trimmed.split('/').pop();
    return base || root;
  }

  function fileNode(path) {
    return (DATA.nodes || []).find((n) => n.kind === 'file' && n.file === path);
  }

  function symbolNodesFor(path) {
    return (DATA.nodes || []).filter((n) => n.kind === 'symbol' && n.file === path);
  }

  // ---- tree rendering -------------------------------------------------

  function countText(n) {
    const parts = [];
    if (n.safe > 0) parts.push(n.safe + ' SAFE');
    if (n.review > 0) parts.push(n.review + ' REVIEW');
    if (!parts.length && n.files > 0) parts.push(n.files + ' files');
    return parts.join(' · ');
  }

  // Truncate a node label to the space left after its count badge,
  // measured for real: a fixed character budget overlaps the badge on
  // nodes with long counts (the root node on umami did exactly that).
  const labelMeasurer = document.createElement('canvas').getContext('2d');
  function fitLabel(label, counts) {
    labelMeasurer.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    const countW = counts ? labelMeasurer.measureText(counts).width : 0;
    labelMeasurer.font = '500 12px ui-monospace, SFMono-Regular, Menlo, monospace';
    const avail = NODE_W - 30 - countW - 16;
    if (labelMeasurer.measureText(label).width <= avail) return label;
    let t = label;
    while (t.length > 2 && labelMeasurer.measureText(t + '…').width > avail) t = t.slice(0, -1);
    return t + '…';
  }

  function nodeSvg(n) {
    const label = n.kind === 'root' ? rootLabel() : n.name;
    const counts = countText(n);
    const glyph = n.kind === 'file' ? FILE_GLYPH : n.kind === 'root' ? ROOT_GLYPH : FOLDER_GLYPH;
    const sel = selected && selected.file === n.file ? ' selected' : '';
    const cls = 't-node ' + n.grade + (n.kind === 'root' ? ' root' : '') + sel;
    const shown = fitLabel(label, counts);
    let out = '<g class="' + cls + '" data-kind="' + n.kind + '" data-path="' + esc(n.key) + '" transform="translate(' + n.x + ',' + n.y + ')">'
      + '<rect width="' + NODE_W + '" height="' + NODE_H + '" rx="6"/>'
      + '<g transform="translate(8,5)"><path class="t-glyph" d="' + glyph + '"/></g>'
      + '<text class="t-label" x="30" y="17">' + esc(shown) + '</text>';
    if (counts) {
      out += '<text class="t-count ' + n.grade + '" x="' + (NODE_W - 8) + '" y="17" text-anchor="end">' + esc(counts) + '</text>';
    }
    out += '</g>';
    if (n.hasChildren && n.kind === 'folder') {
      out += '<g class="t-toggle" data-path="' + esc(n.key) + '"><circle cx="' + (n.x - 10) + '" cy="' + (n.y + NODE_H / 2) + '" r="7"/>'
        + '<text x="' + (n.x - 10) + '" y="' + (n.y + NODE_H / 2 + 4) + '" text-anchor="middle">' + (n.collapsed ? '+' : '−') + '</text></g>';
    }
    return out;
  }

  function renderTree() {
    const layout = layoutTree(DATA.tree, {
      expanded,
      filter: filterEl.value,
      search: searchEl.value.trim(),
      selectedFile,
    });
    emptyEl.hidden = layout.nodes.length > 0;
    svg.setAttribute('width', layout.width);
    svg.setAttribute('height', layout.height);
    const parts = [];
    for (const e of layout.edges) {
      const mx = (e.x1 + e.x2) / 2;
      parts.push('<path class="t-edge" d="M ' + e.x1 + ' ' + e.y1 + ' H ' + mx + ' V ' + e.y2 + ' H ' + e.x2 + '"/>');
    }
    for (const n of layout.nodes) parts.push(nodeSvg(n));
    svg.innerHTML = parts.join('');
    svg.querySelectorAll('.t-node').forEach((g) => {
      g.addEventListener('click', () => {
        const kind = g.getAttribute('data-kind');
        const key = g.getAttribute('data-path');
        if (kind === 'file') {
          selected = { kind: 'file', file: key };
          renderTree();
          showFile(key);
        } else if (kind === 'folder') {
          expanded[key] = !expanded[key];
          renderTree();
        } else {
          showStart();
        }
      });
    });
    svg.querySelectorAll('.t-toggle').forEach((t) => {
      t.addEventListener('click', (e) => {
        e.stopPropagation();
        const key = t.getAttribute('data-path');
        expanded[key] = !expanded[key];
        renderTree();
      });
    });
  }

  function walkFolders(n, out) {
    if (n.kind === 'folder') out.push(n.path);
    for (const c of n.children || []) walkFolders(c, out);
  }

  function expandAll() {
    const paths = [];
    walkFolders(DATA.tree, paths);
    for (const p of paths) expanded[p] = true;
    renderTree();
  }

  function collapseAll() {
    const paths = [];
    walkFolders(DATA.tree, paths);
    for (const p of paths) expanded[p] = false;
    renderTree();
  }

  // ---- panel ----------------------------------------------------------

  // The guided start panel is the panel's home state. Capture it once at
  // load; Esc / deselect restores it instead of an empty prompt.
  const startHtml = panel.innerHTML;

  function wireStartRows() {
    const showAll = document.getElementById('show-all-btn');
    if (showAll) {
      showAll.addEventListener('click', () => {
        filterEl.value = 'all';
        renderTree();
      });
    }
    panel.querySelectorAll('.start-row').forEach((row) => {
      row.addEventListener('click', () => {
        const file = row.getAttribute('data-file');
        const sym = row.getAttribute('data-sym');
        const ln = Number(row.getAttribute('data-line'));
        showFile(file, { symbol: sym, line: ln });
      });
    });
  }
  wireStartRows();

  function showStart() {
    selected = null;
    panel.innerHTML = startHtml;
    wireStartRows();
    renderTree();
  }

  function copyText(text, btn, label) {
    const done = () => {
      if (!btn) return;
      btn.textContent = 'Copied';
      setTimeout(() => { btn.textContent = label; }, 1200);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
    } else {
      fallbackCopy(text, done);
    }
  }

  function fallbackCopy(text, done) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (_) { /* clipboard unavailable */ }
    document.body.removeChild(ta);
    done();
  }

  function findingCard(sym) {
    const ev = sym.evidence || {};
    const cmd = fixCommandForFile(sym.file);
    const parts = [];
    parts.push('<div class="finding-card" id="finding-' + esc(sym.label) + '-' + (sym.startLine || 1) + '">');
    parts.push('<div class="fr-head"><span class="pill ' + sym.grade + '">' + sym.grade + '</span>'
      + '<span class="fr-sym">' + esc(sym.label) + '</span>'
      + '<span style="color:var(--dim);margin-left:auto">:' + (sym.startLine || 1) + '</span></div>');
    parts.push('<div class="fr-reason">' + esc(sym.reason || '') + '</div>');
    parts.push('<div class="ev-grid">'
      + '<div class="ev-card"><div class="k">Importers</div><div class="v">' + (ev.importers ?? '—') + '</div></div>'
      + '<div class="ev-card"><div class="k">Callers</div><div class="v">' + (ev.callers ?? '—') + '</div></div>'
      + '<div class="ev-card"><div class="k">Last touched</div><div class="v">' + (ev.gitAgeDays != null ? ev.gitAgeDays + 'd ago' : 'no git') + '</div></div>'
      + '<div class="ev-card"><div class="k">Coverage</div><div class="v">' + (ev.coveragePct != null ? ev.coveragePct + '%' : 'n/a') + '</div></div>'
      + '</div>');
    if (ev.stringRefs && ev.stringRefs.length) {
      parts.push('<p class="reason">String refs: ' + esc(ev.stringRefs.join(', ')) + '</p>');
    }
    if (sym.deleteDiff) {
      parts.push('<div class="diff-wrap"><button type="button" class="copy-btn" data-copy-diff="' + esc(sym.findingId || sym.label) + '">Copy</button><pre>' + esc(sym.deleteDiff) + '</pre></div>');
    }
    parts.push('<div class="action-row">');
    parts.push('<button type="button" class="action-btn" data-copy-cmd="' + esc(cmd) + '">Copy fix command</button>');
    if (SERVE && DELETES_ENABLED && sym.grade === 'SAFE') {
      parts.push('<button type="button" class="action-btn danger" data-delete-id="' + esc(sym.findingId || '') + '" data-delete-label="' + esc(sym.label) + '">Delete this item</button>');
    }
    parts.push('</div></div>');
    return parts.join('');
  }

  function showFile(path, highlight) {
    const node = fileNode(path);
    if (!node) { showStart(); return; }
    selected = { kind: 'file', file: path };
    const syms = symbolNodesFor(path);
    const safe = syms.filter((s) => s.grade === 'SAFE');
    const review = syms.filter((s) => s.grade === 'REVIEW');
    const parts = [];
    parts.push('<h2>' + esc(path) + '</h2>');
    parts.push('<div><span class="pill ' + node.grade + '">' + node.grade + '</span></div>');
    parts.push('<div class="ev-grid">'
      + '<div class="ev-card"><div class="k">SAFE</div><div class="v">' + node.safeCount + '</div></div>'
      + '<div class="ev-card"><div class="k">REVIEW</div><div class="v">' + node.reviewCount + '</div></div>'
      + '<div class="ev-card"><div class="k">Size</div><div class="v">' + node.size + ' B</div></div>'
      + '<div class="ev-card"><div class="k">Language</div><div class="v">' + esc(node.language) + '</div></div>'
      + '</div>');
    if (safe.length) {
      parts.push('<div class="action-row">');
      parts.push('<button type="button" class="action-btn" data-copy-cmd="' + esc(fixCommandForFile(path)) + '">Copy fix command</button>');
      if (SERVE && DELETES_ENABLED) {
        parts.push('<button type="button" class="action-btn danger" data-delete-file="' + esc(path) + '">Delete all ' + safe.length + ' SAFE in this file</button>');
      }
      parts.push('</div>');
      parts.push('<h3>Removable in this file — SAFE (' + safe.length + ')</h3>');
      for (const s of safe) parts.push(findingCard(s));
    } else if (syms.length) {
      parts.push('<p class="reason">Nothing removable here — no SAFE findings in this file.</p>');
    } else {
      parts.push('<p class="reason">No dead code findings in this file.</p>');
    }
    if (SERVE && !DELETES_ENABLED && safe.length) {
      // The server refuses deletes on a non-git project (no diff to
      // review, no undo), so the UI says so up front instead of
      // letting the user confirm a delete that will only fail.
      parts.push('<p class="reason">In-UI deletion is disabled: this project is not a git repository, so deletions could not be reviewed or undone. Run <code>git init</code> in the project and restart serve, or restart serve with <code>--force</code>.</p>');
    }
    if (review.length) {
      parts.push('<details><summary>REVIEW — look, do not delete (' + review.length + ')</summary>');
      for (const s of review) parts.push(findingCard(s));
      parts.push('</details>');
    }
    if (!SERVE && safe.length) {
      parts.push('<p class="reason">This is a static map — it cannot edit files. Copy the fix command above and run it in a terminal, or start <code>deadcode-map serve</code> to delete from the UI.</p>');
    }
    panel.innerHTML = parts.join('');
    wirePanelButtons(path);
    renderTree();
    if (highlight) {
      const el = document.getElementById('finding-' + highlight.symbol + '-' + highlight.line);
      if (el) {
        el.classList.add('flash');
        el.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  function wirePanelButtons(path) {
    panel.querySelectorAll('[data-copy-cmd]').forEach((btn) => {
      btn.addEventListener('click', () => copyText(btn.getAttribute('data-copy-cmd'), btn, 'Copy fix command'));
    });
    panel.querySelectorAll('[data-copy-diff]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-copy-diff');
        const sym = symbolNodesFor(path).find((s) => (s.findingId || s.label) === key);
        if (sym && sym.deleteDiff) copyText(sym.deleteDiff, btn, 'Copy');
      });
    });
    panel.querySelectorAll('[data-delete-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-delete-id');
        const label = btn.getAttribute('data-delete-label');
        deleteOne(id, label, btn);
      });
    });
    panel.querySelectorAll('[data-delete-file]').forEach((btn) => {
      btn.addEventListener('click', () => deleteFile(path, btn));
    });
  }

  // ---- serve-mode deletion ---------------------------------------------

  async function postDelete(body) {
    const res = await fetch('/api/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res.json();
  }

  async function deleteOne(id, label, btn) {
    if (!id) { window.alert('Delete failed: this finding has no id to delete by.'); return; }
    if (!window.confirm('Delete SAFE ' + label + '? This edits the file on disk. Review the change with git diff.')) return;
    btn.disabled = true;
    btn.textContent = 'Deleting…';
    let out;
    try {
      out = await postDelete({ id });
    } catch (e) {
      window.alert('Delete failed: could not reach the server (' + e.message + ')');
      btn.disabled = false;
      btn.textContent = 'Delete this item';
      return;
    }
    if (!out || !out.ok) {
      window.alert('Delete failed: ' + (out && out.error ? out.error : 'unknown error'));
      btn.disabled = false;
      btn.textContent = 'Delete this item';
      return;
    }
    applyState(out.data);
  }

  async function deleteFile(path, btn) {
    const node = fileNode(path);
    const count = node ? node.safeCount : 0;
    if (!window.confirm('Delete ' + count + ' SAFE item(s) in ' + path + '? This edits the file on disk. Review the change with git diff.')) return;
    btn.disabled = true;
    btn.textContent = 'Deleting…';
    let out;
    try {
      out = await postDelete({ file: path });
    } catch (e) {
      window.alert('Delete failed: could not reach the server (' + e.message + ')');
      btn.disabled = false;
      btn.textContent = 'Delete all ' + count + ' SAFE in this file';
      return;
    }
    if (!out || !out.ok) {
      window.alert('Delete failed: ' + (out && out.error ? out.error : 'unknown error'));
      btn.disabled = false;
      btn.textContent = 'Delete all ' + count + ' SAFE in this file';
      return;
    }
    applyState(out.data);
  }

  function applyState(data) {
    DATA = data;
    pickerFiles = (DATA.files || []).slice();
    updateCounts();
    updateSummary();
    renderFileList();
    renderTree();
    if (selected && selected.kind === 'file') {
      if (fileNode(selected.file)) showFile(selected.file);
      else { selected = null; panel.innerHTML = startHtml; wireStartRows(); }
    }
  }

  // ---- counts, summary strip, file picker ------------------------------

  function updateCounts() {
    const s = DATA.summary || {};
    const fileCount = s.files ?? DATA.nodes.filter((n) => n.kind === 'file').length;
    const importCount = s.imports ?? DATA.edges.filter((e) => e.kind === 'import').length;
    const safeCount = s.safe ?? 0;
    const reviewCount = s.review ?? 0;
    document.getElementById('counts').textContent = fileCount + ' files · ' + importCount + ' imports · ' + safeCount + ' SAFE · ' + reviewCount + ' REVIEW';
  }

  function updateSummary() {
    const s = DATA.summary || { files: 0, imports: 0, safe: 0, review: 0, safeFiles: 0, reviewFiles: 0 };
    const strip = document.getElementById('summary-strip');
    if (strip) {
      strip.innerHTML = 'Start here: <strong>' + s.safe + ' SAFE</strong> dead items in ' + s.safeFiles
        + ' files · ' + s.review + ' REVIEW to check after · ' + s.files + ' files scanned';
    }
  }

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
    // Expand the folder chain to the file so the tree shows it.
    const parts = rel.split('/').slice(0, -1);
    let cur = '';
    for (const p of parts) {
      cur = cur ? cur + '/' + p : p;
      expanded[cur] = true;
    }
    renderFileList();
    renderTree();
    showFile(rel);
  }

  function clearFileSelection() {
    if (!selectedFile && !selected) return;
    selectedFile = null;
    selected = null;
    renderFileList();
    renderTree();
    panel.innerHTML = startHtml;
    wireStartRows();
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

  // ---- toolbar ----------------------------------------------------------

  searchEl.addEventListener('input', () => renderTree());
  filterEl.addEventListener('change', () => renderTree());
  document.getElementById('expand-all-btn').addEventListener('click', expandAll);
  document.getElementById('collapse-all-btn').addEventListener('click', collapseAll);
  const rescanBtn = document.getElementById('rescan-btn');
  if (rescanBtn) {
    rescanBtn.addEventListener('click', async () => {
      rescanBtn.disabled = true;
      rescanBtn.textContent = 'Rescanning…';
      try {
        const res = await fetch('/api/rescan', { method: 'POST' });
        const out = await res.json();
        if (out && out.ok) applyState(out.data);
        else window.alert('Rescan failed: ' + (out && out.error ? out.error : 'unknown error'));
      } catch (e) {
        window.alert('Rescan failed: could not reach the server (' + e.message + ')');
      }
      rescanBtn.disabled = false;
      rescanBtn.textContent = 'Rescan';
    });
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement !== searchEl) {
      e.preventDefault();
      searchEl.focus();
    } else if (e.key === 'Escape') {
      searchEl.blur();
      if (selectedFile || selected) clearFileSelection();
    }
  });

  updateCounts();
  renderTree();
})();
`;

function buildClientScript(data, serve, deletesEnabled) {
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/-->/g, '--\\u003e');
  let script = CLIENT_SCRIPT;
  // split/join, not String.replace: the JSON payload can contain `$`
  // sequences, which replace() would read as $-substitutions, and each
  // token must be replaced wherever it occurs.
  script = script.split('__MAP_DATA__').join(json);
  script = script.split('__SERVE_MODE__').join(serve ? 'true' : 'false');
  // Deletes default to enabled: the static map and the MCP get_map
  // callers never pass the flag, and neither shows Delete buttons
  // anyway (SERVE is false there) — only serve passes false.
  script = script.split('__DELETES_ENABLED__').join(deletesEnabled === false ? 'false' : 'true');
  script = script.split('__LAYOUT_FN__').join(computeTreeLayout.toString());
  script = script.split('__FIX_CMD_FN__').join(fixCommandForFile.toString());
  return script;
}

function renderHtml(data, opts) {
  const serve = Boolean(opts && opts.serve);
  const clientScript = buildClientScript(data, serve, opts && opts.deletesEnabled);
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
  #stage { flex: 1; position: relative; overflow: hidden; background: var(--bg); }
  #tree-scroll { position: absolute; inset: 0; overflow: auto; padding: 12px; }
  #tree-svg { display: block; }
  #tree-svg .t-edge { stroke: #3f3f46; stroke-width: 1.5; fill: none; }
  #tree-svg .t-node { cursor: pointer; }
  #tree-svg .t-node rect { stroke-width: 1; }
  #tree-svg .t-node.SAFE rect { fill: rgba(239,68,68,0.16); stroke: rgba(239,68,68,0.55); }
  #tree-svg .t-node.REVIEW rect { fill: rgba(245,158,11,0.13); stroke: rgba(245,158,11,0.5); }
  #tree-svg .t-node.LIVE rect { fill: #18181b; stroke: #3f3f46; }
  #tree-svg .t-node.root rect { fill: #111113; stroke: #52525b; }
  #tree-svg .t-node.selected rect { stroke: #fafafa; stroke-width: 2; }
  #tree-svg .t-label { fill: #fafafa; font: 500 12px ui-monospace, SFMono-Regular, Menlo, monospace; }
  #tree-svg .t-count { fill: #a1a1aa; font: 600 11px ui-monospace, SFMono-Regular, Menlo, monospace; }
  #tree-svg .t-count.SAFE { fill: #fca5a5; }
  #tree-svg .t-count.REVIEW { fill: #fcd34d; }
  #tree-svg .t-toggle circle { fill: #27272a; stroke: #71717a; }
  #tree-svg .t-toggle text { fill: #e4e4e7; font: 600 12px ui-monospace, monospace; }
  #tree-svg .t-glyph { fill: none; stroke: #a1a1aa; stroke-width: 1.3; }
  #tree-svg .t-node.SAFE .t-glyph { stroke: #fca5a5; }
  #tree-svg .t-node.REVIEW .t-glyph { stroke: #fcd34d; }
  #tree-empty { color: var(--dim); font-size: 13px; padding: 24px; }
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
  .fr-head { display: flex; align-items: center; gap: 8px; font-size: 12px; }
  .fr-sym { font-family: ui-monospace, monospace; font-weight: 600; color: var(--text); }
  .fr-reason { font-size: 12px; color: var(--muted); margin-top: 4px; }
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
  .action-row { display: flex; gap: 8px; flex-wrap: wrap; }
  .action-btn { height: 30px; background: var(--surface-2); color: var(--silver); border: 1px solid var(--border-strong); border-radius: 6px; cursor: pointer; font-size: 12px; padding: 0 12px; font-family: inherit; }
  .action-btn:hover { border-color: var(--silver); }
  .action-btn.danger { background: rgba(239,68,68,0.16); color: #fca5a5; border-color: rgba(239,68,68,0.4); }
  .action-btn.danger:hover { border-color: #fca5a5; }
  .finding-card { background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 10px; display: flex; flex-direction: column; gap: 8px; }
  .finding-card.flash { border-color: var(--silver); }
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
  <button id="expand-all-btn" type="button" title="Expand all folders">Expand all</button>
  <button id="collapse-all-btn" type="button" title="Collapse all folders">Collapse all</button>
  <button id="rescan-btn" type="button" title="Re-scan the project" ${serve ? '' : 'hidden'}>Rescan</button>
  <div class="spacer"></div>
  <span class="meta-counts" id="counts"></span>
</div>
<div id="summary-strip">${strip}</div>
<div id="workspace">
  <div id="stage">
    <div id="tree-scroll"><svg id="tree-svg" role="tree" aria-label="Dead-code mind map"></svg></div>
    <div id="tree-empty" hidden>No files match the current filter or search.</div>
    <div id="shortcuts">Click a folder to expand · Click a file to inspect · / search · Esc reset · Files button picks one file</div>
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
${clientScript}
</script>
</body>
</html>
`;
}

function writeMap(root, graph, findings, outPath, opts) {
  let data = buildMapData(root, graph, findings);
  // Single-file mode: the written map must contain only that file.
  if (opts && opts.singleFile) data = pruneMapDataToFile(data, opts.singleFile);
  const html = renderHtml(data, { serve: Boolean(opts && opts.serve) });
  fs.writeFileSync(outPath, html, 'utf8');
  return outPath;
}

module.exports = { writeMap, buildMapData, renderHtml, startPanelHtml, pruneMapDataToFile, buildTree, computeTreeLayout, fixCommandForFile };
