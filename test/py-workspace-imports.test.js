'use strict';

/**
 * Batch 68: cross-package Python imports resolve through the
 * workspace-package index (discover.js buildPyWorkspacePackages +
 * graph.js resolvePyModule fallback). A sibling package's top-level
 * name resolves to its package dir — the Python analogue of the JS
 * workspace self-ref — but only after the ancestor-manifest walk
 * fails, so a nearer manifest's own package always wins. Only a
 * package a manifest actually provides (flat, config-declared dir,
 * or src/) is indexed; an undeclared python/ dir provides nothing.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');
const { buildPyWorkspacePackages } = require('../src/discover');

const ROOT = path.join(__dirname, '..');

function findingsFor(dir) {
  return scan(path.join(ROOT, 'fixtures', dir)).findings;
}

function bySymbol(findings, file, symbol) {
  return findings.find((f) => f.file.endsWith(file) && f.symbol === symbol);
}

function byCategory(findings, file, category) {
  return findings.find((f) => f.file.endsWith(file) && f.category === category && !f.symbol);
}

test('py-workspace-imports: index builder maps only provided top-level packages, first manifest wins (batch 68)', () => {
  const idx = (files, manifests, pkgDirs) =>
    buildPyWorkspacePackages(files, new Set(manifests), pkgDirs || new Map());
  // Flat layout: a package directly under the manifest dir is provided.
  assert.deepEqual(
    [...idx(['/repo/app/applib/__init__.py'], ['/repo/app']).entries()],
    [['applib', '/repo/app/applib']]);
  // Config-declared dir: maturin python-source="python" (pydantic-core's shape).
  assert.deepEqual(
    [...idx(['/repo/core/python/corelib/__init__.py'], ['/repo/core'],
      new Map([['/repo/core', ['python']]])).entries()],
    [['corelib', '/repo/core/python/corelib']]);
  // src/ layout is a root too.
  assert.deepEqual(
    [...idx(['/repo/lib/src/srclib/__init__.py'], ['/repo/lib']).entries()],
    [['srclib', '/repo/lib/src/srclib']]);
  // A nested package is not a top-level package: pkg/sub/ is not indexed as "sub".
  assert.deepEqual(
    [...idx(['/repo/app/pkg/sub/__init__.py'], ['/repo/app']).entries()],
    []);
  // A namespace package (no __init__.py) is not indexed.
  assert.deepEqual(
    [...idx(['/repo/app/ns/pkg.py'], ['/repo/app']).entries()],
    []);
  // A lone top-level .py module is not indexed — packages only.
  assert.deepEqual(
    [...idx(['/repo/app/foo.py'], ['/repo/app']).entries()],
    []);
  // An undeclared python/ dir provides nothing — the config is the
  // authority, never a directory-name guess.
  assert.deepEqual(
    [...idx(['/repo/plain/python/ghostpkg/__init__.py'], ['/repo/plain']).entries()],
    []);
  // A directory with no manifest provides nothing.
  assert.deepEqual(
    [...idx(['/repo/nomanifest/pkg/__init__.py'], ['/repo/app']).entries()],
    []);
  // Duplicate name: the first manifest in sorted order wins,
  // regardless of the order the manifests were collected in.
  const files = ['/repo/dup-a/shared/__init__.py', '/repo/dup-b/shared/__init__.py'];
  assert.deepEqual(
    [...idx(files, ['/repo/dup-a', '/repo/dup-b']).entries()],
    [['shared', '/repo/dup-a/shared']]);
  assert.deepEqual(
    [...idx(files, ['/repo/dup-b', '/repo/dup-a']).entries()],
    [['shared', '/repo/dup-a/shared']]);
  // Empty inputs index nothing.
  assert.deepEqual([...idx([], []).entries()], []);
});

test('py-workspace-imports: a sibling package resolves cross-package imports, dead code still surfaces (batch 68)', () => {
  const f = findingsFor('py-workspace-imports');
  assert.equal(f.length, 9, 'fixture reports 9 findings');
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0, '0 SAFE findings');
  assert.equal(f.filter((x) => x.grade === 'REVIEW').length, 6, '6 REVIEW findings');
  assert.equal(f.filter((x) => x.grade === 'KEEP').length, 3, '3 KEEP findings (the test files)');
  // The cross-package imports resolve through the index: no finding
  // for the imported module or its live functions. Before the fix all
  // three read as unimported (file REVIEW + live_fn/core_fn/a_fn REVIEW).
  assert.equal(byCategory(f, 'core-lib/python/corelib/__init__.py', 'file'), undefined, 'corelib __init__.py is imported — no file finding');
  assert.equal(bySymbol(f, 'core-lib/python/corelib/__init__.py', 'live_fn'), undefined, 'corelib live_fn is imported from app/ and tests/ — no finding');
  assert.equal(byCategory(f, 'core-lib/python/corelib/core.py', 'file'), undefined, 'corelib core.py is imported via the submodule — no file finding');
  assert.equal(bySymbol(f, 'core-lib/python/corelib/core.py', 'core_fn'), undefined, 'corelib core_fn is imported from app/main.py — no finding');
  assert.equal(bySymbol(f, 'dup-a/shared/__init__.py', 'a_fn'), undefined, 'shared a_fn is imported — dup-a wins the duplicate name');
  // Controls: the genuinely dead code in the providing packages still
  // surfaces (library kind: REVIEW, never SAFE).
  assert.equal(bySymbol(f, 'core-lib/python/corelib/__init__.py', 'dead_fn').grade, 'REVIEW', 'corelib dead_fn stays REVIEW (public API)');
  assert.equal(bySymbol(f, 'core-lib/python/corelib/core.py', 'core_dead_fn').grade, 'REVIEW', 'corelib core_dead_fn stays REVIEW (public API)');
  assert.equal(byCategory(f, 'app/dead.py', 'file').grade, 'REVIEW', 'app dead.py is genuinely unimported — still REVIEW');
  assert.equal(bySymbol(f, 'app/dead.py', 'dead_fn').grade, 'REVIEW', 'app dead_fn stays REVIEW (public API)');
  // Duplicate-name control: the shadowed package stays dead.
  assert.equal(bySymbol(f, 'dup-b/shared/__init__.py', 'b_fn').grade, 'REVIEW', 'dup-b b_fn stays REVIEW — dup-a wins the shared name');
  // No-config control: the import into plain/python/ does NOT resolve
  // — the file and its function still surface. Before the fix this
  // control and the live packages were indistinguishable.
  assert.equal(bySymbol(f, 'plain/python/ghostpkg/__init__.py', 'ghost_helper').grade, 'REVIEW', 'plain ghost_helper stays REVIEW — python/ is not a root without config');
});
