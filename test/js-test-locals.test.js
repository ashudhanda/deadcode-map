'use strict';

/**
 * Batch 81: the JS/TS guard controls for the corpus false-SAFE shapes.
 *
 * The bench re-run found 112 false SAFEs in test-file locals across
 * the 13-repo corpus. The guards that cap them at REVIEW are pinned
 * here, in a small vitest test file (fixtures/js-test-locals/):
 *
 * - a generic function is a type test (date-fns `_test`: 98 functions
 *   defined inside `it()` callbacks, never called, whose bodies must
 *   type-check) — REVIEW via the type-params guard;
 * - a destructured binding next to a rest element (umami
 *   `_accessCode`: removing it puts the access code back into the
 *   rest object, which is returned as JSON) — REVIEW via the
 *   rest-destructure guard;
 * - a local whose initializer calls a function (nestjs `clock`:
 *   `vi.useFakeTimers()` installs the fake timers) — REVIEW via the
 *   call-init guard;
 * - a local with an explicit type annotation (date-fns `_assign`:
 *   `const _assign: boolean = result` asserts the initializer is
 *   a boolean) — REVIEW via the type-annotation guard.
 *
 * The controls: a plain dead local and an undecorated dead nested
 * function still grade SAFE — the guards are narrow, and a local
 * with a pure initializer and no hidden work is still dead.
 * Exact set: 6 findings, 2 SAFE / 4 REVIEW / 0 KEEP.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'js-test-locals');
const FILE = 'src/guards.test.ts';

function bySymbol(findings, symbol, grade) {
  return findings.find((f) => f.file.endsWith(FILE) && f.symbol === symbol && (!grade || f.grade === grade));
}

test('js-test-locals: guard controls grade REVIEW, plain dead locals grade SAFE (batch 81)', () => {
  const { findings } = scan(FIXTURE);
  assert.equal(findings.length, 6, 'fixture: 6 findings');
  const counts = { SAFE: 0, REVIEW: 0, KEEP: 0 };
  for (const f of findings) counts[f.grade] += 1;
  assert.deepEqual(counts, { SAFE: 2, REVIEW: 4, KEEP: 0 }, 'fixture: 2 SAFE / 4 REVIEW / 0 KEEP');
  // A generic function is a type test: REVIEW, never SAFE.
  const testFn = bySymbol(findings, '_test', 'REVIEW');
  assert.ok(testFn, '_test REVIEW');
  assert.match(testFn.reason, /type test/, '_test REVIEW reason names the type test');
  // A destructured binding next to a rest element: REVIEW.
  const access = bySymbol(findings, '_accessCode', 'REVIEW');
  assert.ok(access, '_accessCode REVIEW');
  assert.match(access.reason, /rest element/, '_accessCode REVIEW reason names the rest element');
  // A local whose initializer calls a function: REVIEW.
  const clock = bySymbol(findings, 'clock', 'REVIEW');
  assert.ok(clock, 'clock REVIEW');
  assert.match(clock.reason, /side effects/, 'clock REVIEW reason names the call init');
  // A local with an explicit type annotation: REVIEW.
  const assign = bySymbol(findings, '_assign', 'REVIEW');
  assert.ok(assign, '_assign REVIEW');
  assert.match(assign.reason, /type annotation/, '_assign REVIEW reason names the type annotation');
  // A plain dead local and an undecorated dead nested function: SAFE.
  assert.ok(bySymbol(findings, 'dead', 'SAFE'), 'dead SAFE');
  assert.ok(bySymbol(findings, 'neverCalled', 'SAFE'), 'neverCalled SAFE');
  // No finding for the live names: the timer installer (called),
  // the destructured source (read), the rest object (read).
  for (const symbol of ['installTimers', 'team', 'rest']) {
    assert.equal(bySymbol(findings, symbol), undefined, `${symbol}: no finding`);
  }
  // No finding names the test file as a whole (test files are entries).
  assert.equal(findings.filter((f) => f.category === 'file').length, 0, 'no file findings in the fixture');
});
