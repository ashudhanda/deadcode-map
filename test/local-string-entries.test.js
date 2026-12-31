'use strict';

/**
 * A string in another file cannot reference a local binding.
 * Found on the 2026-12-30 REVIEW hand-check: genuinely unused
 * locals in umami (shareId, websiteId, billingStatus, unit) graded
 * REVIEW only because a common name appears as a string elsewhere.
 *
 * A cross-file string mention no longer demotes a definition no
 * string can reach: a nested local (JS/TS or Python), or an
 * unexported, undecorated top-level definition in a JS/TS module
 * file (module scope is file-private). Everything a string can
 * reach keeps the demotion: exported symbols, methods, classic
 * script globals, Python module-level names (getattr reaches
 * underscore-private names too), JVM private members (reflection
 * reaches them by name), and decorated definitions (a decorator
 * may register the definition under a string token). A same-file
 * string mention of a local also keeps its demotion: it can be an
 * eval or a forward reference in the owning scope. Where a more
 * specific ceiling sits behind the string check (a rest
 * destructure, a call initializer), that ceiling now names the
 * REVIEW instead.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'local-string-entries');

const PACKAGES = {
  'a-js-local-other': { total: 5, grades: { SAFE: 3, REVIEW: 2 } },
  'b-js-local-same': { total: 1, grades: { REVIEW: 1 } },
  'c-js-top-unexported-other': { total: 6, grades: { SAFE: 3, REVIEW: 3 } },
  'd-js-exported-other': { total: 1, grades: { REVIEW: 1 } },
  'e-js-methods-other': { total: 3, grades: { REVIEW: 3 } },
  'f-js-classic-global': { total: 3, grades: { REVIEW: 3 } },
  'g-py-local-other': { total: 3, grades: { SAFE: 2, REVIEW: 1 } },
  'h-py-module-other': { total: 3, grades: { REVIEW: 3 } },
  'i-py-local-same': { total: 1, grades: { REVIEW: 1 } },
  'j-java-private-other': { total: 3, grades: { REVIEW: 3 } },
  'k-js-rest-destructure': { total: 1, grades: { REVIEW: 1 } },
  'l-ts-top-unexported': { total: 5, grades: { SAFE: 3, REVIEW: 2 } },
  'm-dead-file-private-name': { total: 3, grades: { SAFE: 2, REVIEW: 1 } },
  'n-dead-file-exported-name': { total: 2, grades: { REVIEW: 2 } },
  'o-decorated-top': { total: 2, grades: { REVIEW: 2 } },
  'p-cjs-top-config': { total: 1, grades: { SAFE: 1 } },
  'q-conduit-callee': { total: 2, grades: { SAFE: 1, REVIEW: 1 } },
  'r-js-local-call-init': { total: 1, grades: { REVIEW: 1 } },
};

const cache = new Map();
function findingsFor(pkg) {
  if (!cache.has(pkg)) {
    cache.set(pkg, scan(path.join(FIXTURE, pkg), { javaSafe: true, kotlinSafe: true }).findings);
  }
  return cache.get(pkg);
}

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`local-string-entries ${pkg}`, () => {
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

test('local-string-entries: the SAFE reason says why the string does not count', () => {
  const local = bySymbol('a-js-local-other', 'deadLocalValue');
  assert.equal(local.grade, 'SAFE');
  assert.match(local.reason, /cannot reference a local binding/);
  assert.deepEqual(local.evidence.stringRefs, [], 'a mention that cannot reference the local is not a string ref');
  const top = bySymbol('c-js-top-unexported-other', 'deadTopHelper');
  assert.equal(top.grade, 'SAFE');
  assert.match(top.reason, /cannot reference a module-private binding/);
  // A live local and a mention-free dead local are unchanged.
  assert.equal(bySymbol('a-js-local-other', 'liveLocalValue'), undefined);
  assert.match(bySymbol('a-js-local-other', 'quietLocalValue').reason, /0 string mentions/);
});

test('local-string-entries: controls a string can reach stay REVIEW', () => {
  for (const [pkg, symbol] of [
    ['d-js-exported-other', 'deadExportedHelper'],
    ['e-js-methods-other', 'deadPublicMethod'],
    ['f-js-classic-global', 'deadGlobalHelper'],
    ['h-py-module-other', '_dead_private_helper'],
    ['h-py-module-other', 'dead_public_helper'],
    ['j-java-private-other', 'deadPrivateField'],
    ['j-java-private-other', 'deadPrivateMethod'],
    ['o-decorated-top', 'DeadDecoratedClass'],
  ]) {
    const f = bySymbol(pkg, symbol);
    assert.equal(f.grade, 'REVIEW', `${pkg} ${symbol} REVIEW`);
    assert.match(f.reason, /referenced by name as a string elsewhere/, `${pkg} ${symbol} string reason`);
  }
  // Same-file strings keep their demotion (eval / forward reference).
  assert.match(bySymbol('b-js-local-same', 'sameFileLocal').reason, /string in this file/);
  assert.match(bySymbol('i-py-local-same', 'LocalPayload').reason, /string in this file/);
});

test('local-string-entries: specific ceilings behind the string check name the REVIEW', () => {
  const rest = bySymbol('k-js-rest-destructure', 'shareThing');
  assert.equal(rest.grade, 'REVIEW');
  assert.match(rest.reason, /rest element/);
  const started = bySymbol('r-js-local-call-init', 'startedThing');
  assert.equal(started.grade, 'REVIEW');
  assert.match(started.reason, /side effects/);
});

test('local-string-entries: a dead file named only by its private helper is SAFE', () => {
  const orphan = findingsFor('m-dead-file-private-name')
    .find((f) => f.category === 'file' && f.file.endsWith('orphan.js'));
  assert.equal(orphan.grade, 'SAFE');
  const exported = findingsFor('n-dead-file-exported-name')
    .find((f) => f.category === 'file' && f.file.endsWith('orphan.js'));
  assert.equal(exported.grade, 'REVIEW', 'an exported name in a string still holds its file at REVIEW');
});
