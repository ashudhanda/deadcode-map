'use strict';

/**
 * Tests for prove.js extractFailureReason (audit §3.1 Trap 3): a
 * `breaks` reason must name the failing test and assertion, not a
 * mid-stack fragment. The node case below is the verbatim failing
 * output of the batch-74 measurement probe (an export-count test
 * that breaks when the dead export is deleted).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { extractFailureReason } = require('../src/prove');

const NODE_ASSERT_OUTPUT = `node:assert:152
  throw new AssertionError(obj);
  ^

AssertionError [ERR_ASSERTION]: export surface must stay at 2 names

1 !== 2

    at Object.<anonymous> (/tmp/deadcode-map-prove-AbC123/test.js:5:8)
    at Module._compile (node:internal/modules/cjs/loader:1929:14)
    at Object..js (node:internal/modules/cjs/loader:2060:10)
    at Module.load (node:internal/modules/cjs/loader:1651:32)
    at Module._load (node:internal/modules/cjs/loader:1443:12)
    at wrapModuleLoad (node:internal/modules/cjs/loader:261:19)
    at Module.executeUserEntryPoint [as runMain] (node:internal/modules/run_main:154:5)
    at node:internal/main/run_main_module:33:47 {
  generatedMessage: false,
  code: 'ERR_ASSERTION',
  actual: 1,
  expected: 2,
  operator: 'strictEqual',
  diff: 'simple'
}

Node.js v24.22.1
`;

test('prove: failure reason names the assertion, values and test file — not the mid-stack tail', () => {
  const reason = extractFailureReason(NODE_ASSERT_OUTPUT);
  assert.match(reason, /AssertionError \[ERR_ASSERTION\]: export surface must stay at 2 names/);
  assert.match(reason, /1 !== 2/);
  assert.match(reason, /test\.js:5:8/);
  // The old slice(-500) tail starts mid-stack at the loader frame and
  // ends with the assertion object dump — neither may survive.
  assert.doesNotMatch(reason, /loader:2060:10/);
  assert.doesNotMatch(reason, /generatedMessage/);
  assert.ok(reason.length <= 500, `reason must stay short, got ${reason.length}`);
});

test('prove: jest-style output keeps the FAIL file and the failing test name', () => {
  const output = `FAIL src/helper.test.js
  ✕ export surface stays at 2 names (12 ms)
  ● export surface › counts exports
    expect(received).toBe(expected) // Object.is equality
    Expected: 2
    Received: 1
      at Object.<anonymous> (src/helper.test.js:9:22)
`;
  const reason = extractFailureReason(output);
  assert.match(reason, /FAIL src\/helper\.test\.js/);
  assert.match(reason, /export surface stays at 2 names/);
  assert.match(reason, /Expected: 2/);
});

test('prove: pytest-style output keeps the FAILED test and the assert line', () => {
  const output = `============================= test session starts ==============================
collected 1 item

test_thing.py::test_count FAILED                                     [100%]

=============================== FAILURES ================================
____________________________ test_count ____________________________

    def test_count():
>       assert len(exports) == 2
E       assert 1 == 2
E        +  where 1 = len(['liveFn'])

test_thing.py:4: AssertionError
=========================== short test summary info ============================
FAILED test_thing.py::test_count - assert 1 == 2
`;
  const reason = extractFailureReason(output);
  assert.match(reason, /test_count FAILED/);
  assert.match(reason, /assert len\(exports\) == 2/);
});

test('prove: output with no failure marker falls back to the last 500 chars', () => {
  const output = `x`.repeat(600);
  const reason = extractFailureReason(output);
  assert.equal(reason, output.slice(-500));
});

test('prove: empty output still gets a reason', () => {
  assert.equal(extractFailureReason(''), 'test command failed with no output');
  assert.equal(extractFailureReason(null), 'test command failed with no output');
  assert.equal(extractFailureReason('   \n  '), 'test command failed with no output');
});
