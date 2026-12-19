'use strict';

/**
 * Batch 132: def-level cross-file cascade. Before this batch,
 * cross-file credit was file-level: a dead definition inside a
 * live file seeded its cross-file callees as live, so a whole
 * dead chain behind one live file stayed invisible (measured
 * 2026-12-19 on hidden_files/def-cascade-measure-2026-12-19/:
 * 10 cross-file cascade symbols invisible across the probe
 * packages, 0 false SAFE). The cascade attributes every
 * cross-file use to the caller definition (or top-level code)
 * that makes it, computes def-level reachability from live
 * roots and public-surface conduits, and surfaces a target
 * whose callers are all unreachable — graded by the existing
 * ceilings, capped at REVIEW while any caller is itself only
 * REVIEW, and lifted to SAFE once every caller is proven SAFE.
 * Findings carry evidence.cascade = { via, depth }.
 *
 * The fixture packages pin the shapes: JS and Python chains,
 * a dead import cycle, a library conduit, a test caller, the
 * JVM chain (step 3, deliberately unchanged), a string anchor,
 * a SAFE root, a consumer-less re-export, a top-level side
 * effect, a Python private chain that reaches SAFE, namespace
 * member precision, an unused import whose target surfaces in
 * the same run, a fully live chain, and a Python __init__
 * re-export with a dead sibling.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');

function findingsFor(pkg) {
  return scan(path.join(ROOT, 'fixtures', 'def-cascade', pkg)).findings;
}

function bySymbol(findings, file, symbol) {
  return findings.find((f) => f.file.endsWith(file) && f.symbol === symbol);
}

function keys(findings) {
  return findings.map((f) => `${f.grade}|${f.file}|${f.symbol || '(file)'}`).sort();
}

test('def-cascade: JS chain surfaces helper and deep behind a dead export', () => {
  const findings = findingsFor('a-js-chain');
  assert.deepEqual(keys(findings), [
    'REVIEW|src/a.js|deadFn',
    'REVIEW|src/b.js|helper',
    'REVIEW|src/c.js|deep',
    'SAFE|src/a.js|deadLocal',
  ]);
  const helper = bySymbol(findings, 'src/b.js', 'helper');
  assert.deepEqual(helper.evidence.cascade, { via: ['src/a.js:deadFn', 'src/a.js:deadLocal'], depth: 2 },
    'helper names both dead callers; deadFn is only REVIEW, so helper caps at REVIEW');
  const deep = bySymbol(findings, 'src/c.js', 'deep');
  assert.deepEqual(deep.evidence.cascade, { via: ['src/b.js:helper'], depth: 3 },
    'deep cascades one level further through helper');
  assert.equal(bySymbol(findings, 'src/b.js', 'shared'), undefined, 'shared stays live through liveFn');
  assert.equal(bySymbol(findings, 'src/a.js', 'liveFn'), undefined, 'liveFn stays live');
});

test('def-cascade: Python chain surfaces helper and deep', () => {
  const findings = findingsFor('b-py-chain');
  assert.deepEqual(keys(findings), [
    'REVIEW|a.py|dead_fn',
    'REVIEW|b.py|helper',
    'REVIEW|c.py|deep',
  ]);
  assert.deepEqual(bySymbol(findings, 'b.py', 'helper').evidence.cascade,
    { via: ['a.py:dead_fn'], depth: 2 });
  assert.deepEqual(bySymbol(findings, 'c.py', 'deep').evidence.cascade,
    { via: ['b.py:helper'], depth: 3 });
  assert.equal(bySymbol(findings, 'b.py', 'shared'), undefined, 'shared stays live through live_fn');
});

test('def-cascade: a dead import cycle keeps its grades with cascade-accurate reasons', () => {
  const findings = findingsFor('c-js-cycle');
  assert.deepEqual(keys(findings), [
    'REVIEW|src/x.js|xFn',
    'REVIEW|src/y.js|yFn',
    'SAFE|src/x.js|(file)',
    'SAFE|src/y.js|(file)',
  ]);
  assert.deepEqual(bySymbol(findings, 'src/y.js', 'yFn').evidence.cascade,
    { via: ['src/x.js:xFn'], depth: 2 }, 'the cycle members name each other as callers');
  assert.equal(bySymbol(findings, 'src/live.js', 'liveFn'), undefined, 'the live module stays live');
});

test('def-cascade: a library package\'s public surface stays live', () => {
  const findings = findingsFor('d-js-library');
  assert.deepEqual(keys(findings), ['REVIEW|src/a.js|deadExport'],
    'only the export the entry barrel does not re-export surfaces');
  assert.equal(bySymbol(findings, 'src/a.js', 'publicFn'), undefined,
    'publicFn is re-exported by the entry barrel: public API, live');
  assert.equal(bySymbol(findings, 'src/b.js', 'helper'), undefined,
    'helper is reached through the library conduit deadExport, so it stays live');
});

test('def-cascade: a test caller keeps its chain live', () => {
  const findings = findingsFor('e-js-testcaller');
  assert.deepEqual(keys(findings), [], 'testOnlyFn and its helper stay live through the test file');
});

test('def-cascade: the JVM chain surfaces (caller-def anchoring landed in batch 133)', () => {
  const findings = findingsFor('f-java-chain');
  assert.deepEqual(keys(findings), [
    'REVIEW|src/main/java/app/Deep.java|Deep',
    'REVIEW|src/main/java/app/Deep.java|deep',
    'REVIEW|src/main/java/app/Helper.java|Helper',
    'REVIEW|src/main/java/app/Helper.java|helper',
    'REVIEW|src/main/java/app/Service.java|deadPrivate',
    'REVIEW|src/main/java/app/Service.java|deadPublic',
  ], 'Helper.helper and Deep.deep surface through the JVM caller-def cascade');
});

test('def-cascade: a string mention anchors the dead caller, so its callee stays live', () => {
  const findings = findingsFor('g-js-string');
  assert.deepEqual(keys(findings), ['REVIEW|src/a.js|deadFn']);
  assert.equal(bySymbol(findings, 'src/b.js', 'helper'), undefined,
    'deadFn is string-anchored, so helper keeps a reachable caller');
});

test('def-cascade: a SAFE root caps its exported callee at REVIEW', () => {
  const findings = findingsFor('h-js-saferoot');
  assert.deepEqual(keys(findings), [
    'REVIEW|src/b.js|helper',
    'REVIEW|src/c.js|deep',
    'SAFE|src/a.js|deadLocal',
  ]);
  assert.deepEqual(bySymbol(findings, 'src/b.js', 'helper').evidence.cascade,
    { via: ['src/a.js:deadLocal'], depth: 2 },
    'helper\'s only caller is proven dead, but the exported-unknown ceiling holds it at REVIEW');
});

test('def-cascade: a consumer-less re-export does not keep its target live', () => {
  const findings = findingsFor('i-js-reexport');
  assert.deepEqual(keys(findings), [
    'REVIEW|src/a.js|deadFn',
    'REVIEW|src/b.js|helper',
  ]);
  assert.deepEqual(bySymbol(findings, 'src/a.js', 'deadFn').evidence.cascade,
    { via: ['src/barrel.js'], depth: 1 },
    'deadFn is re-exported by the barrel but no consumer imports it');
  assert.deepEqual(bySymbol(findings, 'src/b.js', 'helper').evidence.cascade,
    { via: ['src/a.js:deadFn'], depth: 2 });
  assert.equal(bySymbol(findings, 'src/a.js', 'liveFn'), undefined,
    'liveFn is consumed through the barrel and stays live');
});

test('def-cascade: top-level side-effect use keeps its target live', () => {
  const findings = findingsFor('j-js-sideeffect');
  assert.deepEqual(keys(findings), ['SAFE|src/a.js|deadLocal'],
    'helper is called at module top level, so only the dead local surfaces');
});

test('def-cascade: a Python private chain reaches SAFE once its caller is proven dead', () => {
  const findings = findingsFor('k-py-saferoot');
  assert.deepEqual(keys(findings), [
    'SAFE|a.py|_dead_local',
    'SAFE|b.py|_helper',
  ]);
  assert.deepEqual(bySymbol(findings, 'b.py', '_helper').evidence.cascade,
    { via: ['a.py:_dead_local'], depth: 2 },
    '_helper lifts to SAFE: its only caller is proven SAFE and no ceiling applies');
});

test('def-cascade: namespace member reads are attributed per caller', () => {
  const findings = findingsFor('l-js-namespace');
  assert.deepEqual(keys(findings), [
    'REVIEW|src/a.js|deadFn',
    'REVIEW|src/b.js|helper',
  ]);
  assert.deepEqual(bySymbol(findings, 'src/b.js', 'helper').evidence.cascade,
    { via: ['src/a.js:deadFn'], depth: 2 },
    'ns.shared in the live def does not rescue ns.helper in the dead one');
  assert.equal(bySymbol(findings, 'src/b.js', 'shared'), undefined, 'shared stays live through liveFn');
});

test('def-cascade: an unused import\'s target surfaces in the same run', () => {
  const findings = findingsFor('m-js-unused-import');
  assert.deepEqual(keys(findings), [
    'SAFE|src/a.js|helper',
    'SAFE|src/b.js|helper',
  ]);
  assert.deepEqual(bySymbol(findings, 'src/b.js', 'helper').evidence.cascade,
    { via: ['src/a.js'], depth: 1 },
    'helper is imported but never used, so the export behind the dead import surfaces');
});

test('def-cascade: a fully live chain produces no findings', () => {
  const findings = findingsFor('n-js-livechain');
  assert.deepEqual(keys(findings), [], 'every def is reached from the entry top level');
});

test('def-cascade: a Python __init__ re-export keeps only the consumed name live', () => {
  const findings = findingsFor('o-py-reexport');
  assert.deepEqual(keys(findings), [
    'REVIEW|pkg/a.py|dead_fn',
    'REVIEW|pkg/b.py|helper',
  ]);
  assert.equal(bySymbol(findings, 'pkg/a.py', 'live_fn'), undefined,
    'live_fn is consumed through the package __init__ and stays live');
  assert.deepEqual(bySymbol(findings, 'pkg/b.py', 'helper').evidence.cascade,
    { via: ['pkg/a.py:dead_fn'], depth: 2 });
});
