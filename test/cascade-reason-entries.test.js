'use strict';

/**
 * Cascade reasons must name the dead caller chain instead of
 * claiming 0 callers. Measured 2026-12-31
 * (hidden_files/cascade-reason-measure-2026-12-31/): a JS #private
 * or public method, a Python _private or public method, and a
 * plain function whose only user was a dead definition all graded
 * with a reason saying "0 in-repo callers" / "0 callers, 0
 * references", and an exported callee whose only caller proved
 * SAFE kept a first-pass reason claiming "a caller is itself only
 * REVIEW". A method a framework handler calls in the same class
 * also graded REVIEW "0 in-repo callers": kept definitions were
 * deleted from the live set along with every method they reach,
 * even though a function callee of a kept definition stays live.
 *
 * Now: a finding whose only users are definitions no live code
 * reaches (or dead files) names them in the reason and in
 * evidence.cascade; a #private method's reason no longer claims
 * an object or framework could call it; a method reached through
 * a kept definition (framework handler, exported caller) is live
 * like a function callee; and a cascade cap reason refreshes
 * when the cap lifts in a later pass while another ceiling holds
 * the grade at REVIEW. Naming is conservative: a method user in
 * another class is not named (it may call its own class's
 * same-named method), JVM members keep their arity-precise
 * reasons, and a genuinely caller-less method still says 0.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'cascade-reason-entries');

const PACKAGES = {
  'a-js-methods-dead-caller': { total: 4, grades: { REVIEW: 4 } },
  'b-py-methods-dead-caller': { total: 4, grades: { REVIEW: 4 } },
  'c-js-exported-caller-method': { total: 1, grades: { REVIEW: 1 } },
  'd-exported-callee-safe-caller': { total: 2, grades: { SAFE: 1, REVIEW: 1 } },
  'e-exported-callee-review-caller': { total: 2, grades: { REVIEW: 2 } },
  'f-java-methods': { total: 4, grades: { SAFE: 3, REVIEW: 1 } },
  'g-js-fn-dead-caller': { total: 3, grades: { SAFE: 3 } },
  'h-py-method-dead-fn': { total: 1, grades: { REVIEW: 1 } },
  'i-js-private-chain': { total: 2, grades: { REVIEW: 2 } },
  'j-method-string-dead-caller': { total: 2, grades: { REVIEW: 2 } },
  'k-nest-handler-helper': { total: 1, grades: { KEEP: 1 } },
  'l-live-method-helper': { total: 0, grades: {} },
  'm-two-classes-same-helper': { total: 3, grades: { REVIEW: 3 } },
  'n-dead-file-method-caller': { total: 3, grades: { SAFE: 2, REVIEW: 1 } },
  'o-method-string-elsewhere': { total: 2, grades: { REVIEW: 2 } },
  'p-py-fn-dead-caller': { total: 2, grades: { REVIEW: 2 } },
};

const cache = new Map();
function findingsFor(pkg) {
  if (!cache.has(pkg)) {
    cache.set(pkg, scan(path.join(FIXTURE, pkg), { javaSafe: true, kotlinSafe: true }).findings);
  }
  return cache.get(pkg);
}

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`cascade-reason-entries ${pkg}`, () => {
    const findings = findingsFor(pkg);
    assert.equal(findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
  });
}

function bySymbol(pkg, symbol) {
  return findingsFor(pkg).find((f) => f.symbol === symbol);
}

test('cascade-reason: dead-caller methods name the caller, not 0 callers', () => {
  const priv = bySymbol('a-js-methods-dead-caller', '#helper');
  assert.match(priv.reason, /only used by definitions no live code reaches \(src\/index\.js:deadCaller\)/);
  assert.match(priv.reason, /#private method can only be called inside its class/);
  assert.deepEqual(priv.evidence.cascade, { via: ['src/index.js:deadCaller'] });
  const pub = bySymbol('a-js-methods-dead-caller', 'publicHelper');
  assert.match(pub.reason, /only used by definitions no live code reaches \(src\/index\.js:deadCaller\)/);
  assert.match(pub.reason, /could still be called via an object or framework/);
  // A genuinely caller-less method still says 0, with no trail.
  const never = bySymbol('a-js-methods-dead-caller', 'neverCalled');
  assert.match(never.reason, /method with 0 in-repo callers/);
  assert.equal(never.evidence.cascade, undefined);
  for (const symbol of ['_helper', 'public_helper']) {
    const f = bySymbol('b-py-methods-dead-caller', symbol);
    assert.match(f.reason, /only used by definitions no live code reaches \(app\.py:dead_caller\)/, symbol);
    assert.deepEqual(f.evidence.cascade, { via: ['app.py:dead_caller'] }, symbol);
  }
  const chain = bySymbol('i-js-private-chain', '#helper');
  assert.match(chain.reason, /\(src\/index\.js:#dead\)/);
  assert.match(bySymbol('i-js-private-chain', '#dead').reason,
    /0 in-repo callers — a #private method can only be called inside its class/);
  assert.doesNotMatch(bySymbol('i-js-private-chain', '#dead').reason, /object or framework/);
});

test('cascade-reason: a method reached through a kept definition is live', () => {
  // Framework handler calling a same-class helper: only the KEEP.
  assert.equal(bySymbol('k-nest-handler-helper', 'helper'), undefined);
  assert.equal(bySymbol('k-nest-handler-helper', 'findAll').grade, 'KEEP');
  // Exported caller (public-surface conduit) calling a method.
  assert.equal(bySymbol('c-js-exported-caller-method', 'helper'), undefined);
  assert.equal(bySymbol('h-py-method-dead-fn', 'helper'), undefined);
  // Live method calling a helper: no findings at all.
  assert.equal(findingsFor('l-live-method-helper').length, 0);
});

test('cascade-reason: cap reason refreshes when the caller proves SAFE', () => {
  const callee = bySymbol('d-exported-callee-safe-caller', 'exportedCallee');
  assert.equal(bySymbol('d-exported-callee-safe-caller', 'privateCaller').grade, 'SAFE');
  assert.equal(callee.grade, 'REVIEW', 'exported ceiling still holds it at REVIEW');
  assert.doesNotMatch(callee.reason, /a caller is itself only REVIEW/);
  assert.match(callee.reason, /no live caller reaches it/);
  // Control: a caller that really is only REVIEW keeps the cap reason.
  const capped = bySymbol('e-exported-callee-review-caller', 'helper');
  assert.match(capped.reason, /a caller is itself only REVIEW, so this caps at REVIEW/);
});

test('cascade-reason: plain functions name their dead user', () => {
  for (const symbol of ['helper', 'exportedHelper']) {
    const f = bySymbol('g-js-fn-dead-caller', symbol);
    assert.equal(f.grade, 'SAFE', symbol);
    assert.match(f.reason, /only used by definitions no live code reaches \(src\/index\.js:deadLocal\)/, symbol);
    assert.doesNotMatch(f.reason, /0 callers/, symbol);
    assert.deepEqual(f.evidence.cascade, { via: ['src/index.js:deadLocal'] }, symbol);
  }
});

test('cascade-reason: naming stays conservative where names can lie', () => {
  // Two classes with a helper each: only class A's helper names
  // the dead caller; class B's helper keeps the 0-callers reason.
  const helpers = findingsFor('m-two-classes-same-helper').filter((f) => f.symbol === 'helper');
  assert.equal(helpers.length, 2);
  assert.equal(helpers.filter((f) => /only used by/.test(f.reason)).length, 1);
  assert.equal(helpers.filter((f) => /0 in-repo callers/.test(f.reason)).length, 1);
  // JVM members keep arity-precise reasons, no name-only trail.
  const javaHelper = bySymbol('f-java-methods', 'helper');
  assert.match(javaHelper.reason, /no live callers by \(name, arity\)/);
  assert.equal(javaHelper.evidence.cascade, undefined);
  // A published Python package's functions are public API; the
  // caller is not named as dead.
  assert.match(bySymbol('p-py-fn-dead-caller', 'helper').reason, /exported public API/);
  assert.equal(bySymbol('p-py-fn-dead-caller', 'helper').evidence.cascade, undefined);
});

test('cascade-reason: dead-file and string-mention trails', () => {
  const deadFile = bySymbol('n-dead-file-method-caller', 'helper');
  assert.match(deadFile.reason, /only used by code no live code reaches \(src\/other\.js\)/);
  assert.deepEqual(deadFile.evidence.cascade, { via: ['src/other.js'] });
  const stringy = bySymbol('o-method-string-elsewhere', 'helper');
  assert.match(stringy.reason, /only used by definitions no live code reaches \(src\/index\.js:deadCaller\), but referenced by name as a string elsewhere/);
  assert.match(bySymbol('j-method-string-dead-caller', 'helper').reason,
    /only used by definitions no live code reaches \(src\/index\.js:deadCaller\)/);
});
