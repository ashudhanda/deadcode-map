'use strict';

/**
 * Map file picker tests (batch 50).
 *
 * The map UI gains a file list with search: picking a file filters the
 * map and the findings panel to that file only, with All files / Esc as
 * the way back. The filtering itself is a pure function
 * (pruneMapDataToFile) so it is tested here without a browser; the
 * rendered HTML is asserted to carry the picker, and the live behaviour
 * is screenshot-verified in headless Firefox (see batch50-work/).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const { buildMapData, renderHtml, pruneMapDataToFile } = require('../src/map');
const { scan } = require('../src/index');

function fixtureData() {
  const fixture = path.join(__dirname, '..', 'fixtures', 'js-basic');
  const { graph, findings } = scan(fixture, { includeFixtures: true });
  return { fixture, data: buildMapData(fixture, graph, findings), findings };
}

test('Batch 50: buildMapData lists every file with SAFE / REVIEW counts, worst first', () => {
  const { data, findings } = fixtureData();
  assert.ok(Array.isArray(data.files), 'map data must carry a files list');
  assert.ok(data.files.length > 0, 'files list must not be empty');
  const fileFindings = new Map();
  for (const f of findings) {
    if (!fileFindings.has(f.file)) fileFindings.set(f.file, { safe: 0, review: 0 });
    if (f.grade === 'SAFE') fileFindings.get(f.file).safe += 1;
    if (f.grade === 'REVIEW') fileFindings.get(f.file).review += 1;
  }
  for (const entry of data.files) {
    assert.equal(typeof entry.file, 'string');
    const expected = fileFindings.get(entry.file) || { safe: 0, review: 0 };
    assert.equal(entry.safe, expected.safe, `${entry.file} SAFE count must match findings`);
    assert.equal(entry.review, expected.review, `${entry.file} REVIEW count must match findings`);
  }
  // Worst first: SAFE desc, then REVIEW desc.
  for (let i = 1; i < data.files.length; i++) {
    const prev = data.files[i - 1];
    const cur = data.files[i];
    assert.ok(prev.safe > cur.safe
      || (prev.safe === cur.safe && prev.review >= cur.review),
    'files list must be sorted worst first');
  }
  assert.ok(data.files.some((f) => f.safe > 0), 'at least one file must have SAFE findings');
});

test('Batch 50: pruneMapDataToFile keeps only that file\'s nodes, edges, and findings', () => {
  const { data, findings } = fixtureData();
  const target = findings.find((f) => f.grade === 'SAFE').file;
  const pruned = pruneMapDataToFile(data, target);
  assert.ok(pruned.nodes.length > 0, 'pruned data must keep the target file node');
  assert.ok(pruned.nodes.every((n) => n.file === target), 'every kept node must belong to the target file');
  const keptIds = new Set(pruned.nodes.map((n) => n.id));
  assert.ok(pruned.edges.every((e) => keptIds.has(e.from) && keptIds.has(e.to)),
    'every kept edge must stay inside the target file');
  assert.ok(pruned.findingsList.length > 0, 'pruned findings list must not be empty');
  assert.ok(pruned.findingsList.every((f) => f.file === target),
    'pruned findings list must contain only the target file');
  const expectedSafe = findings.filter((f) => f.file === target && f.grade === 'SAFE').length;
  const expectedReview = findings.filter((f) => f.file === target && f.grade === 'REVIEW').length;
  assert.equal(pruned.summary.safe, expectedSafe);
  assert.equal(pruned.summary.review, expectedReview);
  assert.equal(pruned.summary.files, 1);
  assert.deepEqual(pruned.files, [{ file: target, safe: expectedSafe, review: expectedReview }]);
  // Grades and reasons are untouched by the prune.
  const original = findings.filter((f) => f.file === target && f.grade !== 'KEEP');
  assert.deepEqual(
    pruned.findingsList.map((f) => `${f.symbol}:${f.grade}:${f.reason}`).sort(),
    original.map((f) => `${f.symbol || f.category}:${f.grade}:${f.reason}`).sort(),
  );
});

test('Batch 50: pruneMapDataToFile on a clean file yields an empty, valid view', () => {
  const { data } = fixtureData();
  const clean = data.files.find((f) => f.safe === 0 && f.review === 0);
  assert.ok(clean, 'fixture must have a clean file for this test');
  const pruned = pruneMapDataToFile(data, clean.file);
  assert.equal(pruned.summary.safe, 0);
  assert.equal(pruned.summary.review, 0);
  assert.equal(pruned.findingsList.length, 0);
  assert.equal(pruned.nodes.filter((n) => n.kind === 'file').length, 1);
});

test('Batch 50: rendered HTML carries the file picker (button, drawer, search, All files, paging)', () => {
  const { data } = fixtureData();
  const html = renderHtml(data);
  assert.ok(html.includes('id="files-btn"'), 'toolbar must have a Files button');
  assert.ok(html.includes('id="file-picker"'), 'stage must contain the file picker drawer');
  assert.ok(html.includes('id="file-search"'), 'picker must have a search input');
  assert.ok(html.includes('id="all-files-btn"'), 'picker must have an All files way back');
  assert.ok(html.includes('id="file-more"'), 'picker must page the list with Show more');
  assert.ok(html.includes('id="file-list"'), 'picker must have a file list container');
  assert.ok(html.includes('selectedFile'), 'picker script must track the selected file');
  assert.ok(html.includes('Show more ('), 'paging button must show the remaining count');
  // The embedded data must carry the files list the picker renders from.
  assert.ok(html.includes('"files":'), 'embedded map data must include the files list');
  // Still single-file and offline: no external scripts.
  assert.equal(/<script[^>]+src=/i.test(html), false, 'map must remain 100% offline');
  // Batch 49 behaviour is the default, not replaced by the picker.
  assert.ok(html.includes('<option value="SAFE" selected>'), 'filter must still default to SAFE');
  assert.ok(html.includes('Start here:'), 'guided start panel must still be the default');
});
