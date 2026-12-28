'use strict';

/**
 * The last script-block surfaces: ConvertTo-Html
 * calculated properties, variable-held blocks invoked
 * later (`$b = { ... }; & $b`, `. $b`, `$b.Invoke()`,
 * [scriptblock]::Create), ValidateScript attribute
 * blocks, and delay-bind parameter blocks. Each was
 * measured first on
 * hidden_files/script-block-surfaces-measure-2026-12-28/
 * (52 packages): every registering shape naming a .ps1
 * graded exactly like the unreferenced control
 * (4 findings, 2 SAFE / 2 REVIEW, no entry) — a code
 * file only the block runs graded file + symbol SAFE —
 * while a Write-Host inside a ConvertTo-Html or
 * variable-held block and the same text in a bash step
 * wrongly registered through the generic path-token
 * scan, and a Set-Location inside a block did not move
 * the caller.
 *
 * ConvertTo-Html evaluates a calculated property like
 * Select-Object (a bare block, or a hashtable
 * Expression value), in this session. A stored block
 * runs only where it is invoked (& / . / Invoke /
 * InvokeReturnAsIs) or handed to a cmdlet or function
 * parameter that takes one; a block defined in a child
 * scope, a job or a -Parallel runspace is not visible
 * to the caller, and a caller block is not visible
 * inside a job. A ValidateScript block runs when a
 * value binds: a called function's or a run script's
 * parameter, or a validated variable assignment; an
 * uncalled function and an unrun script run nothing.
 * A delay-bind block evaluates per pipeline object for
 * a typed pipeline-binding parameter named explicitly
 * (Rename-Item -NewName, a defined function's
 * ValueFromPipeline parameter); without pipeline
 * input, positionally, or on an untyped, non-pipeline
 * or [scriptblock] parameter it never evaluates. The
 * web analyzer does not follow script files.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'script-block-surfaces-entries');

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
const APP = {
  total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'],
};
const PY = {
  total: 4, grades: { SAFE: 2, REVIEW: 2 },
  entries: ['ci/__init__.py', 'ci/runner.py'],
};

const PACKAGES = {
  'a-html-positional-hash': { ...REG },
  'b-html-property-hash': { ...REG },
  'c-html-bare-block': { ...REG },
  'd-html-property-bare-block': { ...REG },
  'e-html-abbrev-param': { ...REG },
  'f-html-abbrev-keys': { ...REG },
  'g-html-mixed-names': { ...REG },
  'h-html-fragment-title': { ...REG },
  'i-html-assignment': { ...REG },
  'j-html-multiline': { ...REG },
  'k-html-node': { ...REG },
  'l-html-echo-control': { ...MENTIONED },
  'm-html-name-control': { ...UNREG },
  'n-html-unknown-param-control': { ...UNREG },
  'o-html-ambiguous-param-control': { ...UNREG },
  'p-html-inputobject-hash-control': { ...UNREG },
  'q-html-inputobject-block-control': { ...UNREG },
  'r-html-meta-hash-control': { ...UNREG },
  's-html-expression-string-control': { ...UNREG },
  't-html-variable': { ...REG },
  'u-html-expression-variable': { ...REG },
  'v-html-cd-moves-caller': { ...APP },
  'w-html-python': { ...PY },
  'x-html-function-called': { ...REG },
  'y-html-in-bash-control': { ...MENTIONED },
  'z-var-call': { ...REG },
  'aa-var-dot': { ...REG },
  'ab-var-invoke': { ...REG },
  'ac-var-invoke-return': { ...REG },
  'ad-var-invoke-assignment': { ...REG },
  'ae-var-call-args': { ...REG },
  'af-var-typed': { ...REG },
  'ag-var-script-scope': { ...REG },
  'ah-var-global-scope': { ...REG },
  'ai-var-alias-copy': { ...REG },
  'aj-var-reassign-block': { ...REG },
  'ak-var-multiline': { ...REG },
  'al-var-closure': { ...REG },
  'am-var-literal-invoke': { ...REG },
  'an-var-never-invoked-control': { ...UNREG },
  'ao-var-invoke-before-assign-control': { ...UNREG },
  'ap-var-reassign-value-control': { ...UNREG },
  'aq-var-unknown-call-control': { ...UNREG },
  'ar-var-unknown-invoke-control': { ...UNREG },
  'as-var-echo-control': { ...MENTIONED },
  'at-var-node': { ...REG },
  'au-var-cd-moves-caller': { ...APP },
  'av-var-dot-cd-moves-caller': { ...APP },
  'aw-var-child-scope-control': { ...UNREG },
  'ax-var-caller-in-child': { ...REG },
  'ay-var-in-job-control': { ...UNREG },
  'az-var-in-parallel-control': { ...UNREG },
  'ba-var-function-invokes': { ...REG },
  'bb-var-function-local-control': { ...UNREG },
  'bc-var-dot-sourced': { ...REG },
  'bd-var-script-defined-control': { ...UNREG },
  'be-var-in-ps-script': { ...REG },
  'bf-var-foreach-object': { ...REG },
  'bg-var-foreach-process': { ...REG },
  'bh-var-where-object': { ...REG },
  'bi-var-measure-command': { ...REG },
  'bj-var-sort-object': { ...REG },
  'bk-var-select-expression': { ...REG },
  'bl-var-array-foreach': { ...REG },
  'bm-var-array-where': { ...REG },
  'bn-var-register-action': { ...REG },
  'bo-var-start-job': { ...REG },
  'bp-var-invoke-command': { ...REG },
  'bq-var-threadjob': { ...REG },
  'br-var-iex': { ...REG },
  'bs-var-function-scriptblock-param': { ...REG },
  'bt-var-function-scriptblock-var': { ...REG },
  'bu-var-function-scriptblock-positional': { ...REG },
  'bv-var-function-scriptblock-not-called-control': { ...UNREG },
  'bw-var-in-bash-control': { ...MENTIONED },
  'bx-create-assign-call': { ...REG },
  'by-create-assign-invoke': { ...REG },
  'bz-create-direct-call': { ...REG },
  'ca-create-direct-invoke': { ...REG },
  'cb-create-double-quoted': { ...REG },
  'cc-create-node': { ...REG },
  'cd-create-never-invoked-control': { ...UNREG },
  'ce-create-variable-string-control': { ...UNREG },
  'cf-create-expanded-string-control': { ...UNREG },
  'cg-create-echo-control': { ...MENTIONED },
  'ch-validate-function-call': { ...REG },
  'ci-validate-function-positional': { ...REG },
  'cj-validate-function-multiline': { ...REG },
  'ck-validate-script-param': { ...REG },
  'cl-validate-script-multiline-param': { ...REG },
  'cm-validate-variable': { ...REG },
  'cn-validate-variable-typed': { ...REG },
  'co-validate-error-message': { ...REG },
  'cp-validate-two-params': { ...REG },
  'cq-validate-function-not-called-control': { ...UNREG },
  'cr-validate-script-not-run-control': { ...UNREG },
  'cs-validate-echo-control': { ...MENTIONED },
  'ct-validate-in-bash-control': { ...MENTIONED },
  'cu-validate-in-ps-script': { ...REG },
  'cv-validate-cd-moves-caller': { ...APP },
  'cw-delay-rename': { ...REG },
  'cx-delay-rename-abbrev': { ...REG },
  'cy-delay-rename-alias': { ...REG },
  'cz-delay-rename-whatif': { ...REG },
  'da-delay-rename-variable': { ...REG },
  'db-delay-rename-multiline': { ...REG },
  'dc-delay-function': { ...REG },
  'dd-delay-function-valuefrompipeline': { ...REG },
  'de-delay-function-abbrev-param': { ...REG },
  'df-delay-function-variable': { ...REG },
  'dg-delay-cd-moves-caller': { ...APP },
  'dh-delay-rename-no-pipeline-control': { ...UNREG },
  'di-delay-rename-positional-control': { ...UNREG },
  'dj-delay-rename-unknown-param-control': { ...UNREG },
  'dk-delay-rename-ambiguous-param-control': { ...UNREG },
  'dl-delay-function-no-pipeline-control': { ...UNREG },
  'dm-delay-function-nonpipeline-control': { ...UNREG },
  'dn-delay-function-untyped-control': { ...UNREG },
  'do-delay-function-scriptblock-control': { ...UNREG },
  'dp-delay-echo-control': { ...MENTIONED },
  'dq-delay-in-bash-control': { ...MENTIONED },
  'dr-delay-function-not-defined-control': { ...UNREG },
  'ds-unreferenced': { ...UNREG },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`script-block-surfaces-entries ${pkg}: block code is followed`, () => {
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

test('script-block-surfaces-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});
