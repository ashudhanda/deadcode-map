'use strict';

/**
 * The remaining PowerShell script-block surfaces:
 * Sort-Object / Group-Object / Select-Object
 * calculated-property blocks (a bare block, or a
 * hashtable Expression value with abbreviable keys),
 * Compare-Object / Measure-Object / Format-* property
 * blocks, array .ForEach({ ... }) / .Where({ ... })
 * method blocks, and Register-ObjectEvent /
 * Register-EngineEvent -Action blocks. Each was
 * measured first on
 * hidden_files/property-block-measure-2026-12-28/
 * (60 packages): every shape naming a .ps1 graded
 * exactly like the unreferenced control (4 findings,
 * 2 SAFE / 2 REVIEW, no entry) — a code file only the
 * block runs graded file + symbol SAFE — while a
 * Write-Host inside a block and the same text in a
 * bash step wrongly registered through the generic
 * path-token scan, and a Set-Location inside a block
 * did not move the caller.
 *
 * A calculated-property or array method block runs in
 * this session, so its Set-Location moves the caller
 * and a function defined earlier is visible inside it.
 * An event action runs in an isolated event job: its
 * Set-Location does not move the caller and a
 * caller-defined function is not visible there. A
 * block handed to -InputObject, an Expression that is
 * a string or a variable, a Measure-Object hashtable
 * (it takes a bare script block only), a block in the
 * source-identifier position, and an unknown or
 * ambiguous parameter name (a binding error) run
 * nothing. The web analyzer does not follow script
 * files.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'property-block-entries');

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
const ROOTCD = {
  total: 3, grades: { REVIEW: 3 }, entries: ['ci/runner.js'],
};
const PY = {
  total: 4, grades: { SAFE: 2, REVIEW: 2 },
  entries: ['ci/__init__.py', 'ci/runner.py'],
};

const PACKAGES = {
  'a-sort-positional-block': { ...REG },
  'b-sort-property-block': { ...REG },
  'c-sort-expression-hash': { ...REG },
  'd-sort-abbrev-keys': { ...REG },
  'e-sort-alias': { ...REG },
  'f-sort-node': { ...REG },
  'g-sort-echo-control': { ...MENTIONED },
  'h-sort-descending-after': { ...REG },
  'i-sort-two-blocks': { ...REG },
  'j-sort-abbrev-param': { ...REG },
  'k-sort-assignment': { ...REG },
  'l-sort-multiline': { ...REG },
  'm-sort-cd-moves-caller': { ...APP },
  'n-sort-name-control': { ...UNREG },
  'o-sort-unknown-param-control': { ...UNREG },
  'p-sort-ambiguous-param-control': { ...UNREG },
  'q-sort-variable-control': { ...UNREG },
  'r-sort-splat-control': { ...UNREG },
  's-sort-inputobject-block-control': { ...UNREG },
  't-sort-inputobject-hash-control': { ...UNREG },
  'u-group-positional-block': { ...REG },
  'v-group-property-block': { ...REG },
  'w-group-expression-hash': { ...REG },
  'x-group-alias': { ...REG },
  'y-group-ashashtable': { ...REG },
  'z-group-echo-control': { ...MENTIONED },
  'aa-select-expression-hash': { ...REG },
  'ab-select-abbrev-keys': { ...REG },
  'ac-select-property-hash': { ...REG },
  'ad-select-alias': { ...REG },
  'ae-select-mixed': { ...REG },
  'af-select-direct-block': { ...REG },
  'ag-select-property-direct-block': { ...REG },
  'ah-select-first-hash': { ...REG },
  'ai-select-two-calculated': { ...REG },
  'aj-select-multiline': { ...REG },
  'ak-select-echo-control': { ...MENTIONED },
  'al-select-name-control': { ...UNREG },
  'am-select-expression-string-control': { ...UNREG },
  'an-select-name-block-control': { ...UNREG },
  'ao-select-variable-control': { ...UNREG },
  'ap-select-unknown-param-control': { ...UNREG },
  'aq-select-ambiguous-param-control': { ...UNREG },
  'ar-select-cd-moves-caller': { ...APP },
  'as-select-python': { ...PY },
  'at-compare-expression': { ...REG },
  'au-compare-direct-block': { ...REG },
  'av-measure-property-block': { ...REG },
  'aw-measure-alias': { ...REG },
  'ax-measure-hash-control': { ...UNREG },
  'ay-format-table-expression': { ...REG },
  'az-format-table-groupby': { ...REG },
  'ba-format-list-expression': { ...REG },
  'bb-format-wide-expression': { ...REG },
  'bc-format-custom-expression': { ...REG },
  'bd-format-table-alias': { ...REG },
  'be-array-foreach': { ...REG },
  'bf-array-foreach-no-parens': { ...REG },
  'bg-array-where': { ...REG },
  'bh-array-where-mode': { ...REG },
  'bi-array-var-foreach': { ...REG },
  'bj-array-chained': { ...REG },
  'bk-array-assign-foreach': { ...REG },
  'bl-array-multiline': { ...REG },
  'bm-array-echo-control': { ...MENTIONED },
  'bn-array-cd-moves-caller': { ...APP },
  'bo-array-chained-cd': { ...APP },
  'bp-array-string-control': { ...UNREG },
  'bq-array-variable-control': { ...UNREG },
  'br-array-space-control': { ...UNREG },
  'bs-array-foreach-arguments': { ...REG },
  'bt-array-literal-foreach': { ...REG },
  'bu-array-cmdlet-result': { ...REG },
  'bv-array-python': { ...PY },
  'bw-register-object-event': { ...REG },
  'bx-register-object-named': { ...REG },
  'by-register-engine-event': { ...REG },
  'bz-register-positional-action': { ...REG },
  'ca-register-abbrev-param': { ...REG },
  'cb-register-multiline': { ...REG },
  'cc-register-echo-control': { ...MENTIONED },
  'cd-register-cd-stays': { ...ROOTCD },
  'ce-register-no-action-control': { ...UNREG },
  'cf-register-variable-control': { ...UNREG },
  'cg-register-unknown-param-control': { ...UNREG },
  'ch-register-sourceid-block-control': { ...UNREG },
  'ci-register-wmi-event': { ...REG },
  'cj-register-cim-event': { ...REG },
  'ck-register-support-event': { ...REG },
  'cl-register-messagedata-hash-control': { ...UNREG },
  'cm-sort-function-called': { ...REG },
  'cn-array-function-called': { ...REG },
  'co-register-function-control': { ...UNREG },
  'cp-sort-in-ps-script': { ...REG },
  'cq-array-in-ps-script': { ...REG },
  'cr-register-in-ps-script': { ...REG },
  'cs-sort-nested-where': { ...REG },
  'ct-array-nested-sort': { ...REG },
  'cu-array-in-if': { ...REG },
  'cv-function-not-called-control': { ...UNREG },
  'cw-sort-in-bash-control': { ...MENTIONED },
  'cx-array-in-bash-control': { ...MENTIONED },
  'cy-register-in-bash-control': { ...MENTIONED },
  'cz-select-in-bash-control': { ...MENTIONED },
  'da-unreferenced': { ...UNREG },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`property-block-entries ${pkg}: block code is followed`, () => {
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

test('property-block-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});
