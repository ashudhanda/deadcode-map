'use strict';

/**
 * Batch 27: Java coverage demotion (B1) + definition-aware arity
 * liveness (B4).
 *
 * B1 — the generic symbol path demotes a would-be SAFE to REVIEW
 * when coverage reports covered body lines, but the Java branch
 * emitted private-method / private-field / private-constructor SAFE
 * without ever consulting coverage. A covered private method is now
 * REVIEW, like its JS/Python counterpart; a one-line definition has
 * no body lines and stays SAFE.
 *
 * B4 — javaArityIsLive collected calls from every definition whose
 * NAME was in the live set, so a dead private overload sharing a
 * live method's name contributed its own calls: its callee looked
 * live through a method that never runs. Liveness is now tracked
 * per definition — only genuinely live definitions contribute
 * calls. A genuine cross-overload call still rescues the private
 * overload (the batch-9 identity-based self-call exclusion).
 *
 * These tests run with javaSafe: true — they measure the Java
 * grading engine itself. By default Java SAFE is OFF (batch 9
 * gate), so a plain scan reports Java findings at REVIEW at most.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');
const ARITY_DIR = path.join(ROOT, 'fixtures', 'java-batch27-arity');
const COVERAGE_DIR = path.join(ROOT, 'fixtures', 'java-batch27-coverage');

function findingsFor(dir, opts) {
  return scan(dir, { includeFixtures: true, javaSafe: true, ...(opts || {}) }).findings;
}

function bySymbol(findings, file, symbol, grade) {
  return findings.find((f) => f.file.endsWith(file) && f.symbol === symbol && (!grade || f.grade === grade));
}

test('arity: a dead private overload must not rescue its own callee', () => {
  const f = findingsFor(ARITY_DIR);
  // ArityA: public format(String) is a live root; private format(int)
  // is dead (SAFE) and calls helper — helper's only caller never
  // runs, so helper is SAFE too. Before the fix, helper had no
  // finding: the dead overload's call leaked through the shared name.
  assert.equal(bySymbol(f, 'ArityA.java', 'format', 'SAFE').startLine, 6,
    'private format(int) must be SAFE');
  assert.equal(bySymbol(f, 'ArityA.java', 'helper', 'SAFE').startLine, 10,
    'helper must be SAFE — its only caller is the dead format(int) overload');
});

test('arity: a genuine cross-overload call still rescues the private overload', () => {
  const f = findingsFor(ARITY_DIR);
  // ArityC: public format(String) calls format(s.length()) — a real
  // call to the private format(int) from live code.
  assert.equal(bySymbol(f, 'ArityC.java', 'format', 'SAFE'), undefined,
    'private format(int) called by the public overload must get no finding');
  assert.equal(bySymbol(f, 'ArityC.java', 'format', 'REVIEW').startLine, 2,
    'the public format(String) keeps its REVIEW finding');
});

test('arity: SAFE false-positive rate is 0% on the fixture', () => {
  const f = findingsFor(ARITY_DIR);
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set([
    'method:ArityA.java:format',
    'method:ArityA.java:helper',
  ]);
  assert.equal(safe.length, expectedSafe.size, `expected ${expectedSafe.size} SAFE findings, got ${safe.length}: ${JSON.stringify(safe.map((s) => `${s.category}:${s.file}:${s.symbol || ''}`))}`);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
  assert.equal(f.length, 6, `expected 6 findings in total, got ${f.length}`);
  assert.equal(f.filter((x) => x.grade === 'REVIEW').length, 4, 'expected 4 REVIEW findings');
});

test('coverage: a Java private method/field/constructor with covered body lines is REVIEW', () => {
  const f = findingsFor(COVERAGE_DIR, { coveragePath: path.join(COVERAGE_DIR, 'lcov.info') });
  for (const symbol of ['coveredMethod', 'greeting', 'constructor']) {
    const finding = bySymbol(f, 'Covered.java', symbol);
    assert.equal(finding.grade, 'REVIEW', `${symbol} has covered body lines and must be REVIEW, never SAFE`);
    assert.equal(bySymbol(f, 'Covered.java', symbol, 'SAFE'), undefined, `${symbol} must not be SAFE`);
    assert.ok(finding.reason.includes('covered by tests'),
      `${symbol} reason must name the coverage signal`);
  }
  // A one-line definition has no body lines, so coverage can never
  // demote it — it stays SAFE.
  assert.equal(bySymbol(f, 'Covered.java', 'oneLiner').grade, 'SAFE',
    'a one-line private method has no body lines and stays SAFE');
});

test('coverage: without coverage the same symbols are SAFE (control)', () => {
  const f = findingsFor(COVERAGE_DIR, { noCoverage: true });
  for (const symbol of ['coveredMethod', 'greeting', 'constructor', 'oneLiner']) {
    assert.equal(bySymbol(f, 'Covered.java', symbol).grade, 'SAFE',
      `${symbol} must be SAFE with no coverage signal`);
  }
});

test('coverage: SAFE false-positive rate is 0% on the fixture', () => {
  const f = findingsFor(COVERAGE_DIR, { coveragePath: path.join(COVERAGE_DIR, 'lcov.info') });
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set(['method:Covered.java:oneLiner']);
  assert.equal(safe.length, expectedSafe.size, `expected ${expectedSafe.size} SAFE findings, got ${safe.length}: ${JSON.stringify(safe.map((s) => `${s.category}:${s.file}:${s.symbol || ''}`))}`);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
  assert.equal(f.length, 6, `expected 6 findings in total, got ${f.length}`);
  assert.equal(f.filter((x) => x.grade === 'REVIEW').length, 5, 'expected 5 REVIEW findings');
});
