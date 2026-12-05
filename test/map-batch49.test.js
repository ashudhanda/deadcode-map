'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const { buildMapData, renderHtml, startPanelHtml } = require('../src/map');
const { scan } = require('../src/index');

function fixtureData() {
  const fixture = path.join(__dirname, '..', 'fixtures', 'js-basic');
  const { graph, findings } = scan(fixture, { includeFixtures: true });
  return { data: buildMapData(fixture, graph, findings), findings };
}

test('Batch 49: buildMapData adds summary, folder counts, and a SAFE-first list', () => {
  const { data, findings } = fixtureData();
  const safe = findings.filter((f) => f.grade === 'SAFE');
  const review = findings.filter((f) => f.grade === 'REVIEW');
  assert.equal(data.summary.safe, safe.length, 'summary SAFE must match findings');
  assert.equal(data.summary.review, review.length, 'summary REVIEW must match findings');
  assert.equal(data.summary.files, data.nodes.filter((n) => n.kind === 'file').length);
  assert.ok(data.summary.safeFiles > 0, 'fixture must have SAFE files');
  // Folders group by top-level segment and carry their own counts.
  assert.ok(data.folders.length > 0, 'folders must be present');
  for (const f of data.folders) {
    assert.equal(typeof f.folder, 'string');
    assert.ok(f.files > 0);
    assert.equal(f.safe + f.review > 0, true);
  }
  const folderSafe = data.folders.reduce((n, f) => n + f.safe, 0);
  assert.equal(folderSafe, safe.length, 'folder SAFE counts must sum to total SAFE');
  // List is SAFE first, then REVIEW, and never contains KEEP.
  assert.ok(data.findingsList.length > 0);
  assert.ok(data.findingsList.every((f) => f.grade === 'SAFE' || f.grade === 'REVIEW'));
  const firstReview = data.findingsList.findIndex((f) => f.grade === 'REVIEW');
  if (firstReview !== -1) {
    assert.ok(data.findingsList.slice(0, firstReview).every((f) => f.grade === 'SAFE'));
  }
  // Grades and ids are untouched by the map change.
  assert.deepEqual(
    data.findingsList.map((f) => f.grade).sort(),
    findings.filter((f) => f.grade !== 'KEEP').map((f) => f.grade).sort(),
  );
});

test('Batch 49: renderHtml defaults to SAFE-first with a guided start panel', () => {
  const { data } = fixtureData();
  const html = renderHtml(data);
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.equal(/<script[^>]+src=/i.test(html), false, 'map must remain 100% offline with no external scripts');
  // SAFE is the selected default filter, not "All grades".
  assert.ok(html.includes('<option value="SAFE" selected>'), 'filter must default to SAFE');
  assert.ok(!html.includes('<option value="all" selected>'), 'filter must not default to All');
  // Guided start: headline, next step, folder counts, SAFE list rows.
  assert.ok(html.includes('Start here:'), 'panel must open with a guided start');
  assert.ok(html.includes('--fix'), 'panel must name the next step');
  assert.ok(html.includes('Where the dead code is'), 'panel must show folder counts');
  assert.ok(html.includes('start-row'), 'panel must list clickable SAFE rows');
  assert.ok(html.includes('Then review'), 'REVIEW must be present but deferred');
  assert.ok(html.includes('Show all'), 'panel must offer the full graph explicitly');
  assert.ok(!html.includes('Select a node</h2>'), 'empty select-a-node prompt must be gone');
  // Summary strip answers "how much, where" without any click.
  assert.ok(html.includes('id="summary-strip"'), 'summary strip must be present');
});

test('Batch 49: startPanelHtml with no SAFE findings says so plainly', () => {
  const html = startPanelHtml({
    summary: { files: 3, imports: 2, safe: 0, review: 1, safeFiles: 0, reviewFiles: 1 },
    folders: [{ folder: 'src', safe: 0, review: 1, files: 3 }],
    findingsList: [{ file: 'src/a.js', symbol: 'maybe', category: 'function', grade: 'REVIEW', reason: '0 callers', startLine: 1, folder: 'src' }],
  });
  assert.ok(html.includes('No SAFE dead code'));
  assert.ok(html.includes('Then review'));
});
