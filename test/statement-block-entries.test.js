'use strict';

/**
 * The remaining PowerShell statement and block
 * spellings: if / elseif / else, while, for,
 * do-while / do-until, switch, try / catch / finally
 * and trap blocks, Where-Object -FilterScript blocks
 * (the `?` / `where` aliases too), Measure-Command
 * blocks, and function / filter definitions.
 * Each was measured first on
 * hidden_files/statement-block-measure-2026-12-28/
 * (52 packages): every shape naming a .ps1 graded
 * exactly like the unreferenced control (4 findings,
 * 2 SAFE / 2 REVIEW, no entry) — a code file only the
 * block runs graded file + symbol SAFE — including a
 * function that is defined and then called, while a
 * Write-Host inside a block, the same Where-Object /
 * Measure-Command / if text in a bash step, and a
 * multiline function that is never called wrongly
 * registered through the generic path-token scan, and
 * a Set-Location inside an if block did not move the
 * caller.
 *
 * A statement block runs in this session, so its
 * Set-Location moves the caller, and a command in
 * the condition runs too — a comparison or a
 * Test-Path that merely names a file registers
 * nothing. Where-Object's simplified syntax (31
 * comparison-operator switches beside -Property /
 * -Value) runs no block, mixing the syntaxes or
 * naming an unknown or ambiguous parameter is a
 * binding error, and an exact parameter name wins
 * over prefix ambiguity (-Not, -In). Measure-Command
 * runs its block in the current scope. A function or
 * filter body registers nothing until the function
 * is called; a dot-sourced or imported definition
 * persists for the caller, one defined in a child
 * scope or process does not, and a caller-defined
 * function is not visible inside a job or a
 * -Parallel runspace. A class method body runs only
 * when the type is used, which this reader does not
 * follow. The web analyzer does not follow script
 * files.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'statement-block-entries');

const REG = {
  total: 1, grades: { REVIEW: 1 }, entries: ['ci/runner.js'],
};
const UNREG = {
  total: 4, grades: { SAFE: 2, REVIEW: 2 }, entries: [],
};
// The name is only printed or passed on a surface that
// cannot run it: the string-mention net holds it at
// REVIEW, but nothing registers an entry.
const MENTIONED = {
  total: 2, grades: { REVIEW: 2 }, entries: [],
};

const PACKAGES = {
  'a-if-ps1': { ...REG },
  'b-if-node': { ...REG },
  'c-if-echo-control': { ...MENTIONED },
  'd-elseif-else-ps1': { ...REG },
  'e-else-multiline': { ...REG },
  'f-while-ps1': { ...REG },
  'g-while-multiline': { ...REG },
  'h-for-ps1': { ...REG },
  'i-do-while-ps1': { ...REG },
  'j-do-until-ps1': { ...REG },
  'k-switch-ps1': { ...REG },
  'l-switch-default': { ...REG },
  'm-switch-regex': { ...REG },
  'n-switch-file': { ...REG },
  'o-switch-scriptblock-clause': { ...REG },
  'p-try-ps1': { ...REG },
  'q-catch-ps1': { ...REG },
  'r-catch-typed': { ...REG },
  's-finally-ps1': { ...REG },
  't-try-multiline': { ...REG },
  'u-trap-ps1': { ...REG },
  'v-if-multiline': { ...REG },
  'w-if-assignment': { ...REG },
  'x-if-condition-command': { ...REG },
  'y-while-condition-command': { ...REG },
  'z-if-condition-compare-control': { ...MENTIONED },
  'aa-if-condition-test-path-control': { ...MENTIONED },
  'ab-if-cd-moves-caller': { total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'] },
  'ac-try-cd-moves-caller': { total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'] },
  'ad-if-in-ps-script': { ...REG },
  'ae-if-python': { total: 4, grades: { SAFE: 2, REVIEW: 2 }, entries: ['ci/__init__.py', 'ci/runner.py'] },
  'af-where-pipe': { ...REG },
  'ag-where-alias-question': { ...REG },
  'ah-where-alias-where': { ...REG },
  'ai-where-filterscript': { ...REG },
  'aj-where-abbrev-param': { ...REG },
  'ak-where-multiline': { ...REG },
  'al-where-echo-control': { ...MENTIONED },
  'am-where-simplified-control': { ...UNREG },
  'an-where-simplified-not-control': { ...UNREG },
  'ao-where-simplified-in-control': { ...UNREG },
  'ap-where-block-plus-property-control': { ...UNREG },
  'aq-where-unknown-param-control': { ...UNREG },
  'ar-where-ambiguous-param-control': { ...UNREG },
  'as-where-variable-control': { ...UNREG },
  'at-where-inputobject': { ...REG },
  'au-where-cd-moves-caller': { total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'] },
  'av-where-in-if': { ...REG },
  'aw-where-in-ps-script': { ...REG },
  'ax-where-python': { total: 4, grades: { SAFE: 2, REVIEW: 2 }, entries: ['ci/__init__.py', 'ci/runner.py'] },
  'ay-measure-command': { ...REG },
  'az-measure-expression': { ...REG },
  'ba-measure-abbrev-param': { ...REG },
  'bb-measure-multiline': { ...REG },
  'bc-measure-echo-control': { ...MENTIONED },
  'bd-measure-unknown-param-control': { ...UNREG },
  'be-measure-variable-control': { ...UNREG },
  'bf-measure-inputobject': { ...REG },
  'bg-measure-cd-moves-caller': { total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'] },
  'bh-function-not-called-control': { ...UNREG },
  'bi-function-called': { ...REG },
  'bj-function-multiline-not-called-control': { ...UNREG },
  'bk-function-multiline-called': { ...REG },
  'bl-function-node-not-called-control': { ...MENTIONED },
  'bm-function-called-before-defined-control': { ...UNREG },
  'bn-function-scope-prefix': { ...REG },
  'bo-function-with-params': { ...REG },
  'bp-function-param-block': { ...REG },
  'bq-function-begin-process-end': { ...REG },
  'br-function-assignment-call': { ...REG },
  'bs-function-pipelined-call': { ...REG },
  'bt-function-call-operator': { ...REG },
  'bu-function-redefined-control': { ...UNREG },
  'bv-function-self-recursive': { ...REG },
  'bw-function-nested': { ...REG },
  'bx-function-cd-moves-caller': { total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'] },
  'by-function-defined-in-if': { ...REG },
  'bz-function-called-in-where': { ...REG },
  'ca-function-called-in-call-block': { ...REG },
  'cb-function-defined-in-call-block-control': { ...UNREG },
  'cc-function-called-in-job-control': { ...UNREG },
  'cd-function-called-in-parallel-control': { ...UNREG },
  'ce-filter-not-called-control': { ...UNREG },
  'cf-filter-called': { ...REG },
  'cg-function-in-script-not-called-control': { ...UNREG },
  'ch-function-in-script-called': { ...REG },
  'ci-dot-sourced-function-called': { ...REG },
  'cj-script-function-not-persist-control': { ...UNREG },
  'ck-imported-function-called': { ...REG },
  'cl-class-method-not-called-control': { ...UNREG },
  'cm-class-method-node-control': { ...MENTIONED },
  'cn-where-in-bash-control': { ...MENTIONED },
  'co-measure-in-bash-control': { ...MENTIONED },
  'cp-if-in-bash-control': { ...MENTIONED },
  'cq-function-in-bash': { ...REG },
  'cr-unreferenced': { ...UNREG },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`statement-block-entries ${pkg}: block code is followed`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const entries = [...result.discovery.entries.keys()]
      .map((f) => path.relative(dir, f).split(path.sep).join('/'))
      .sort();
    assert.deepEqual(entries, [...spec.entries].sort(), `${pkg} entries`);
  });
}

test('statement-block-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});
