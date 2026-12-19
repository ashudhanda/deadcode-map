'use strict';

/**
 * Batch 131: Kotlin receiver-context credit — the first
 * hand-verified Kotlin bench corpus (okio + square/moshi +
 * Kotlin/kotlinx-datetime, each SAFE finding grep-verified).
 * Datetime graded 27 SAFE with 13 false positives and moshi
 * 2 SAFE with 2 false positives; every false positive traced
 * to one of these credit gaps, each pinned by a package here:
 *
 * - a-locals: a local function used only through a callable
 *   reference (`::refHelper`, datetime's `::checkIfAllNegative`
 *   and `forEach(::test)`) graded SAFE — the call handler
 *   credited bindings, the callable-reference handler never
 *   did. Overloaded locals (`write_` x3 in TzdataCompiler)
 *   credited only the first binding, so two live overloads
 *   graded SAFE. A call now picks the arity-compatible
 *   overload; a callable reference credits every overload.
 * - b-receiver-lambda: private members called bare inside a
 *   `sequence { }` lambda graded SAFE — the scoped key
 *   carried only the lambda's SequenceScope receiver, never
 *   the enclosing class. Implicit receivers stack, so the
 *   enclosing class is always a scoped context. The same
 *   package pins a function-typed property invoked through
 *   an explicit receiver (`obj.check()`), which never
 *   entered the bare channel private properties grade on.
 * - c-ext-supertype: a private extension on a supertype
 *   (`Directive.helper()`) called bare from a subclass
 *   member graded SAFE — the scoped match compared the
 *   receiver type only by equality. An extension applies
 *   bare inside any subtype of its receiver type.
 * - d-invoked-prop: an internal function-typed extension
 *   property invoked cross-file (`s.shoutCheck()`) earns
 *   member credit through the invoked read, with a real
 *   method candidate winning over the property in graph.js.
 * - e-kdoc: an import used only by a KDoc `@throws` tag
 *   graded SAFE — the KDoc scan read bracketed links only.
 *   Tag targets (@throws/@exception/@see) resolve through
 *   imports exactly like links (the Java parser's rule).
 * - f-callable-prop: a private extension property read only
 *   through a callable reference (`Projection::label`,
 *   moshi's `KTypeProjection::javaType`) graded SAFE.
 * - g-keepalive: a private val whose initializer is a bare
 *   reference to an external object (`private val jsJodaTz
 *   = JsJodaTimeZoneModule`) graded SAFE — the JS-interop
 *   keep-alive idiom; deleting it can drop the @JsModule
 *   import and its registration side effects. It grades
 *   REVIEW; a same-shaped reference to a plain object
 *   stays SAFE.
 *
 * Controls in every package prove the credit is scoped:
 * planted dead locals, members, extensions, properties and
 * imports still grade SAFE.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'kotlin-receiver-credit');

function findingsFor(pkg) {
  return scan(path.join(FIXTURE, pkg), { kotlinSafe: true, javaSafe: true }).findings;
}

function bySymbol(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

function gradeCounts(findings) {
  const grades = {};
  for (const f of findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
  return grades;
}

const PACKAGES = {
  'a-locals': { total: 3, grades: { SAFE: 2, REVIEW: 1 } },
  'b-receiver-lambda': { total: 8, grades: { SAFE: 2, REVIEW: 6 } },
  'c-ext-supertype': { total: 4, grades: { SAFE: 1, REVIEW: 3 } },
  'd-invoked-prop': { total: 2, grades: { SAFE: 1, REVIEW: 1 } },
  'e-kdoc': { total: 3, grades: { SAFE: 1, REVIEW: 2 } },
  'f-callable-prop': { total: 2, grades: { SAFE: 1, REVIEW: 1 } },
  'g-keepalive': { total: 3, grades: { SAFE: 1, REVIEW: 2 } },
};

for (const [pkg, expected] of Object.entries(PACKAGES)) {
  test(`kotlin-receiver-credit ${pkg} grades exactly`, () => {
    const findings = findingsFor(pkg);
    assert.equal(findings.length, expected.total, `${pkg} total`);
    assert.deepEqual(gradeCounts(findings), expected.grades, `${pkg} grades`);
  });
}

test('a-locals: callable-reference and overloaded locals are live', () => {
  const findings = findingsFor('a-locals');
  assert.equal(bySymbol(findings, 'A.kt', 'refHelper'), undefined);
  assert.equal(bySymbol(findings, 'A.kt', 'helper'), undefined);
  assert.equal(bySymbol(findings, 'A.kt', 'write_'), undefined);
  assert.equal(bySymbol(findings, 'A.kt', 'deadLocal').grade, 'SAFE');
  assert.equal(bySymbol(findings, 'A.kt', 'deadWrite_').grade, 'SAFE');
});

test('b-receiver-lambda: members called in a receiver lambda are live', () => {
  const findings = findingsFor('b-receiver-lambda');
  assert.equal(bySymbol(findings, 'B.kt', 'compute'), undefined);
  assert.equal(bySymbol(findings, 'B.kt', 'plain'), undefined);
  assert.equal(bySymbol(findings, 'B.kt', 'check'), undefined);
  assert.equal(bySymbol(findings, 'B.kt', 'deadMember').grade, 'SAFE');
  assert.equal(bySymbol(findings, 'B.kt', 'deadCheck').grade, 'SAFE');
});

test('c-ext-supertype: extension on a supertype called from a subclass is live', () => {
  const findings = findingsFor('c-ext-supertype');
  assert.equal(bySymbol(findings, 'C.kt', 'helper'), undefined);
  assert.equal(bySymbol(findings, 'C.kt', 'deadHelper').grade, 'SAFE');
});

test('d-invoked-prop: invoked extension property earns cross-file credit', () => {
  const findings = findingsFor('d-invoked-prop');
  assert.equal(bySymbol(findings, 'lib/src/main/kotlin/lib/Checks.kt', 'shoutCheck'), undefined);
  assert.equal(bySymbol(findings, 'lib/src/main/kotlin/lib/Checks.kt', 'deadCheck').grade, 'SAFE');
});

test('e-kdoc: @throws tag target keeps its import live', () => {
  const findings = findingsFor('e-kdoc');
  assert.equal(bySymbol(findings, 'E.kt', 'IOException'), undefined);
  assert.equal(bySymbol(findings, 'E.kt', 'FileNotFoundException').grade, 'SAFE');
});

test('f-callable-prop: property read via callable reference is live', () => {
  const findings = findingsFor('f-callable-prop');
  assert.equal(bySymbol(findings, 'F.kt', 'label'), undefined);
  assert.equal(bySymbol(findings, 'F.kt', 'deadLabel').grade, 'SAFE');
});

test('g-keepalive: external-reference initializer grades REVIEW, plain stays SAFE', () => {
  const findings = findingsFor('g-keepalive');
  assert.equal(bySymbol(findings, 'G.kt', 'tzKeepAlive').grade, 'REVIEW');
  assert.equal(bySymbol(findings, 'G.kt', 'plainDead').grade, 'SAFE');
});
