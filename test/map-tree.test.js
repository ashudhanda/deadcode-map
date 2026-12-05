'use strict';

/**
 * Mind-map tree tests (batch 51).
 *
 * The map is now a left-to-right tree (root -> folders -> files) built
 * by the pure function buildTree and laid out by the pure function
 * computeTreeLayout — the same function source the browser runs inside
 * the map HTML, so these tests cover the live view, not a copy of it.
 * The static map also gains a copyable fix command per file, and the
 * serve-mode HTML carries the delete controls (gated on the SERVE
 * flag, not on string matching — the client code mentions the delete
 * endpoint in both modes).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const {
  buildMapData,
  renderHtml,
  pruneMapDataToFile,
  buildTree,
  computeTreeLayout,
  fixCommandForFile,
} = require('../src/map');
const { scan } = require('../src/index');

function fixtureData() {
  const fixture = path.join(__dirname, '..', 'fixtures', 'js-basic');
  const { graph, findings } = scan(fixture, { includeFixtures: true });
  return { fixture, data: buildMapData(fixture, graph, findings), findings };
}

test('Batch 51: buildTree aggregates counts and worst grade up the tree', () => {
  const { data } = fixtureData();
  // Call the pure builder directly on the file nodes, so the test covers
  // buildTree itself, not only the tree buildMapData returns.
  const tree = buildTree(data.nodes.filter((n) => n.kind === 'file'));
  assert.deepEqual(tree, data.tree, 'buildTree on the file nodes must produce the same tree');
  assert.equal(tree.kind, 'root');
  assert.equal(tree.files, data.summary.files, 'root file count must match the summary');
  assert.equal(tree.safe, data.summary.safe, 'root SAFE count must match the summary');
  assert.equal(tree.review, data.summary.review, 'root REVIEW count must match the summary');
  assert.equal(tree.grade, 'SAFE', 'root grade is the worst grade in the tree');
  // Every folder's counts are the sum of its subtree, and its grade is
  // the worst grade below it.
  function check(n) {
    if (n.kind === 'file') return;
    const files = n.children.reduce((s, c) => s + (c.kind === 'file' ? 1 : c.files), 0);
    const safe = n.children.reduce((s, c) => s + c.safe, 0);
    const review = n.children.reduce((s, c) => s + c.review, 0);
    assert.equal(n.files, files, `${n.path || '(root)'} file count must sum its subtree`);
    assert.equal(n.safe, safe, `${n.path || '(root)'} SAFE count must sum its subtree`);
    assert.equal(n.review, review, `${n.path || '(root)'} REVIEW count must sum its subtree`);
    assert.equal(n.grade, safe > 0 ? 'SAFE' : review > 0 ? 'REVIEW' : 'LIVE',
      `${n.path || '(root)'} grade must be the worst grade below it`);
    for (const c of n.children) check(c);
  }
  check(tree);
  // Children sort folders first, then files, alphabetical inside each.
  function checkOrder(n) {
    const kinds = n.children.map((c) => (c.kind === 'file' ? 1 : 0));
    assert.deepEqual(kinds, [...kinds].sort(), 'folders must come before files');
    const names = n.children.map((c) => c.name);
    assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)), 'siblings must be alphabetical');
    for (const c of n.children) checkOrder(c);
  }
  checkOrder(tree);
  // A clean file keeps grade LIVE and zero counts.
  const clean = tree.children[0].children.find((c) => c.kind === 'file' && c.safe === 0 && c.review === 0);
  assert.ok(clean, 'fixture must have a clean file');
  assert.equal(clean.grade, 'LIVE');
});

test('Batch 51: computeTreeLayout is left-to-right, parents centred on children', () => {
  const { data } = fixtureData();
  const layout = computeTreeLayout(data.tree, { expanded: {}, filter: 'all', search: '', selectedFile: null });
  assert.ok(layout.nodes.length > 0, 'layout must position nodes');
  assert.ok(layout.width > 0 && layout.height > 0, 'layout must report a size');
  const byKey = new Map(layout.nodes.map((n) => [n.key, n]));
  // x grows with depth: root at the left, files at the right.
  const root = byKey.get('');
  const file = layout.nodes.find((n) => n.kind === 'file');
  assert.ok(root.x < file.x, 'root must sit left of its files');
  assert.equal(root.depth, 0);
  assert.equal(file.depth, 2, 'a file under src/ is at depth 2');
  // A parent sits at the midpoint of its visible children.
  for (const e of layout.edges) {
    const parent = byKey.get(e.from);
    const child = byKey.get(e.to);
    assert.ok(parent && child, 'every edge must join two positioned nodes');
    assert.equal(e.x1, parent.x + 232, 'edge starts at the parent right edge');
    assert.equal(e.x2, child.x, 'edge ends at the child left edge');
    assert.equal(e.y1, parent.y, 'edge starts at the parent centre');
    assert.equal(e.y2, child.y, 'edge ends at the child centre');
  }
  const src = byKey.get('src');
  const srcKids = layout.nodes.filter((n) => n.kind === 'file');
  const ys = srcKids.map((n) => n.y);
  assert.equal(src.y, (Math.min(...ys) + Math.max(...ys)) / 2, 'folder y must be the midpoint of its files');
  // Leaf rows are assigned top to bottom, one row each.
  const leafYs = srcKids.map((n) => n.y).sort((a, b) => a - b);
  for (let i = 1; i < leafYs.length; i++) {
    assert.equal(leafYs[i] - leafYs[i - 1], 32, 'leaf rows must be one row apart');
  }
});

test('Batch 51: default collapse expands small views, keeps large views readable', () => {
  // A synthetic 4-level tree: root -> a -> b -> c -> file.js.
  const oneFile = {
    kind: 'root', name: '', path: '', children: [{
      kind: 'folder', name: 'a', path: 'a', files: 1, safe: 1, review: 0, grade: 'SAFE', children: [{
        kind: 'folder', name: 'b', path: 'a/b', files: 1, safe: 1, review: 0, grade: 'SAFE', children: [{
          kind: 'folder', name: 'c', path: 'a/b/c', files: 1, safe: 1, review: 0, grade: 'SAFE', children: [{
            kind: 'file', name: 'file.js', path: 'a/b/c/file.js', file: 'a/b/c/file.js',
            safe: 1, review: 0, grade: 'SAFE', language: 'js', size: 10, children: [],
          }],
        }],
      }],
    }],
  };
  // One visible file: the small view auto-expands, so the file is
  // visible in the first view instead of hidden behind closed folders.
  const small = computeTreeLayout(oneFile, { expanded: {}, filter: 'all', search: '', selectedFile: null });
  assert.equal(small.nodes.some((n) => n.key === 'a/b/c/file.js'), true,
    'a small view must auto-expand to its files');
  // Sixty-one visible files: the large view keeps depth 1 expanded and
  // deeper folders collapsed, so a big repo still opens readable.
  const many = JSON.parse(JSON.stringify(oneFile));
  const deepFolder = many.children[0].children[0].children[0];
  for (let i = 0; i < 60; i++) {
    deepFolder.children.push({
      kind: 'file', name: `file${i}.js`, path: `a/b/c/file${i}.js`, file: `a/b/c/file${i}.js`,
      safe: 1, review: 0, grade: 'SAFE', language: 'js', size: 10, children: [],
    });
  }
  deepFolder.files = 61;
  const large = computeTreeLayout(many, { expanded: {}, filter: 'all', search: '', selectedFile: null });
  const byKey = new Map(large.nodes.map((n) => [n.key, n]));
  assert.equal(byKey.get('a').collapsed, false, 'depth-1 folder starts expanded');
  assert.equal(byKey.get('a/b').collapsed, true, 'depth-2 folder starts collapsed in a large view');
  assert.equal(byKey.has('a/b/c/file.js'), false, 'a collapsed folder hides its subtree');
  // Explicit expansion overrides the default.
  const open = computeTreeLayout(many, { expanded: { 'a/b': true, 'a/b/c': true }, filter: 'all', search: '', selectedFile: null });
  assert.equal(open.nodes.some((n) => n.key === 'a/b/c/file.js'), true, 'expanded folders show their files');
});

test('Batch 51: layout filter, search, and single-file selection prune the tree', () => {
  const { data } = fixtureData();
  const safe = computeTreeLayout(data.tree, { expanded: {}, filter: 'SAFE', search: '', selectedFile: null });
  assert.ok(safe.nodes.filter((n) => n.kind === 'file').every((n) => n.safe > 0),
    'SAFE filter must show only files with SAFE findings');
  assert.ok(safe.nodes.some((n) => n.kind === 'file'), 'SAFE filter must keep some files');
  const all = computeTreeLayout(data.tree, { expanded: {}, filter: 'all', search: '', selectedFile: null });
  assert.ok(all.nodes.length > safe.nodes.length, 'all must show more than SAFE-only');
  const clean = computeTreeLayout(data.tree, { expanded: {}, filter: 'LIVE', search: '', selectedFile: null });
  assert.ok(clean.nodes.filter((n) => n.kind === 'file').every((n) => n.grade === 'LIVE'),
    'LIVE filter must show only clean files');
  const target = data.files.find((f) => f.safe > 0).file;
  const searched = computeTreeLayout(data.tree, { expanded: {}, filter: 'all', search: target.split('/').pop(), selectedFile: null });
  assert.ok(searched.nodes.some((n) => n.kind === 'file' && n.file === target), 'search must find the file');
  assert.ok(searched.nodes.filter((n) => n.kind === 'file').every((n) => n.file === target),
    'search must hide non-matching files');
  const single = computeTreeLayout(data.tree, { expanded: {}, filter: 'all', search: '', selectedFile: target });
  assert.deepEqual(
    single.nodes.filter((n) => n.kind === 'file').map((n) => n.file),
    [target],
    'single-file selection must show only that file',
  );
  const none = computeTreeLayout(data.tree, { expanded: {}, filter: 'SAFE', search: 'zzz-no-such-file', selectedFile: null });
  assert.equal(none.nodes.length, 0, 'a search with no match lays out nothing');
});

test('Batch 51: fixCommandForFile builds a pasteable terminal command', () => {
  assert.equal(fixCommandForFile('src/utils.js'), 'deadcode-map src/utils.js --fix');
  assert.equal(fixCommandForFile('src/my utils.js'), 'deadcode-map "src/my utils.js" --fix');
});

test('Batch 51: pruneMapDataToFile prunes the tree to the target file', () => {
  const { data, findings } = fixtureData();
  const target = findings.find((f) => f.grade === 'SAFE').file;
  const pruned = pruneMapDataToFile(data, target);
  const files = [];
  (function walk(n) {
    if (n.kind === 'file') files.push(n.file);
    for (const c of n.children || []) walk(c);
  })(pruned.tree);
  assert.deepEqual(files, [target], 'pruned tree must contain only the target file');
  assert.equal(pruned.tree.safe, pruned.summary.safe);
  assert.equal(pruned.tree.review, pruned.summary.review);
});

test('Batch 51: findings on unwalked files (package.json dependencies) get a tree node', () => {
  // A minimal fake graph: one walked file, plus a dependency finding on
  // package.json, which the graph never walks. The tree must place it,
  // so the root totals match the summary instead of silently dropping it.
  const graph = {
    files: new Map([['/x/a.js', { rel: 'a.js', language: 'js', size: 10 }]]),
    importsByFile: new Map(),
  };
  const findings = [{
    file: 'package.json', symbol: 'left-pad', category: 'dependency', grade: 'REVIEW',
    reason: 'never imported', startLine: 1, evidence: {}, deleteDiff: '',
  }];
  const data = buildMapData('/x', graph, findings);
  assert.equal(data.summary.review, 1);
  assert.equal(data.tree.review, 1, 'root REVIEW must match the summary');
  assert.equal(data.tree.files, 2, 'package.json must be a file in the tree');
  const pkg = data.nodes.find((n) => n.kind === 'file' && n.file === 'package.json');
  assert.ok(pkg, 'package.json must have a file node');
  assert.equal(pkg.reviewCount, 1);
  assert.equal(data.nodes.filter((n) => n.kind === 'symbol' && n.file === 'package.json').length, 1,
    'the dependency must have a symbol node for the file panel');
});

test('Batch 51: the inlined client script parses (regression: a template-literal escape broke it)', () => {
  const { data } = fixtureData();
  const html = renderHtml(data);
  const m = html.match(/<script>([\s\S]*)<\/script>/);
  assert.ok(m, 'rendered HTML must contain exactly one script block');
  // new Function parses the script without running it: a syntax error
  // here is the bug that left the tree blank in a real browser while
  // every Node test stayed green.
  assert.doesNotThrow(() => new Function(m[1]), 'client script must parse');
  const serveHtml = renderHtml(data, { serve: true });
  const ms = serveHtml.match(/<script>([\s\S]*)<\/script>/);
  assert.doesNotThrow(() => new Function(ms[1]), 'serve-mode client script must parse');
});

test('Batch 51: rendered HTML is the tree view, still offline, still SAFE-first', () => {
  const { data } = fixtureData();
  const html = renderHtml(data);
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.equal(/<script[^>]+src=/i.test(html), false, 'map must remain 100% offline with no external scripts');
  assert.ok(html.includes('id="tree-svg"'), 'stage must contain the tree SVG');
  assert.ok(!html.includes('<canvas'), 'the force-graph canvas must be gone');
  assert.ok(!html.includes('toggle-symbols'), 'the Symbols toggle must be gone with the force graph');
  assert.ok(html.includes('<option value="SAFE" selected>'), 'filter must still default to SAFE');
  assert.ok(html.includes('Start here:'), 'guided start panel must still be the default');
  assert.ok(html.includes('Where the dead code is'), 'panel must still show folder counts');
  assert.ok(html.includes('id="summary-strip"'), 'summary strip must be present');
  // File picker (batch 50) survives the rebuild.
  assert.ok(html.includes('id="files-btn"'), 'toolbar must still have a Files button');
  assert.ok(html.includes('id="file-picker"'), 'stage must still contain the file picker drawer');
  assert.ok(html.includes('id="file-search"'), 'picker must still have a search input');
  assert.ok(html.includes('id="all-files-btn"'), 'picker must still have an All files way back');
  assert.ok(html.includes('"tree":'), 'embedded map data must include the folder tree');
  assert.ok(html.includes('Copy fix command'), 'panel must offer the copyable fix command');
  // Serve mode is gated on the SERVE flag inside the client script.
  assert.ok(html.includes('const SERVE = false'), 'static map must run with SERVE off');
  const serveHtml = renderHtml(data, { serve: true });
  assert.ok(serveHtml.includes('const SERVE = true'), 'serve map must run with SERVE on');
  assert.ok(!serveHtml.includes('id="rescan-btn" type="button" title="Re-scan the project" hidden'),
    'serve map must show the Rescan button');
});
