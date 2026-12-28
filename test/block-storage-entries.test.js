'use strict';

/**
 * The remaining block-storage shapes: a script block
 * stored by Set-Variable / New-Variable, in a
 * hashtable or an array, or returned from a function
 * and invoked by the caller, plus ArgumentCompleter
 * attribute blocks. Each was measured first on
 * hidden_files/block-storage-measure-2026-12-28/
 * (50 packages): every registering shape naming a
 * .ps1 graded exactly like the unreferenced control
 * (4 findings, 2 SAFE / 2 REVIEW, no entry) — a code
 * file only the block runs graded file + symbol SAFE —
 * while a Write-Host inside any of them and the same
 * text in a bash step wrongly registered through the
 * generic path-token scan, and a Set-Location inside
 * a stored or returned block did not move the caller.
 *
 * Set-Variable / New-Variable store the -Value in
 * the named variable (positional Name then Value,
 * -Scope script/global/local, abbreviated parameter
 * names); -WhatIf stores nothing and an unknown or
 * ambiguous parameter is a binding error. A block in
 * a hashtable or an array runs only where its member
 * or index path is invoked (& $h.Run, & $arr[0],
 * .Invoke()) or handed to a cmdlet or function
 * parameter that takes one. A function outputs a
 * bare or returned block without running it; the
 * block runs only where the caller invokes the
 * returned value ($b = Get-Runner; & $b,
 * & (Get-Runner)). Scope rules match variable-held
 * blocks: a definition in a child scope or job does
 * not persist for the caller, a caller block is not
 * visible inside a job, a dot-sourced definition
 * persists, a function-local block does not. An
 * ArgumentCompleter block runs only when completion
 * is requested for the parameter, never on
 * definition, registration or call, so it is
 * deliberately not credited. The web analyzer does
 * not follow script files.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'block-storage-entries');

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

const PACKAGES = {
  'a-setvar-named': { ...REG },
  'b-setvar-positional': { ...REG },
  'c-setvar-name-positional': { ...REG },
  'd-setvar-value-positional': { ...REG },
  'e-newvar-named': { ...REG },
  'f-newvar-positional': { ...REG },
  'g-setvar-scope-script': { ...REG },
  'h-setvar-scope-global': { ...REG },
  'i-setvar-scope-local': { ...REG },
  'j-setvar-abbrev': { ...REG },
  'k-setvar-quoted-name': { ...REG },
  'l-setvar-alias': { ...REG },
  'm-newvar-alias': { ...REG },
  'n-setvar-passthru': { ...REG },
  'o-setvar-force-description': { ...REG },
  'p-setvar-alias-value': { ...REG },
  'q-setvar-create-value': { ...REG },
  'r-setvar-hash-value': { ...REG },
  's-setvar-cd-moves-caller': { ...APP },
  't-setvar-node': { ...REG },
  'u-setvar-echo-control': { ...MENTIONED },
  'v-setvar-in-bash-control': { ...MENTIONED },
  'w-setvar-never-invoked-control': { ...UNREG },
  'x-setvar-unknown-param-control': { ...UNREG },
  'y-setvar-ambiguous-param-control': { ...UNREG },
  'z-setvar-whatif-control': { ...UNREG },
  'aa-setvar-reassign-value-control': { ...UNREG },
  'ab-setvar-reassign-block': { ...REG },
  'ac-newvar-whatif-control': { ...UNREG },
  'ad-setvar-invoke': { ...REG },
  'ae-setvar-foreach-object': { ...REG },
  'af-setvar-child-scope-control': { ...UNREG },
  'ag-setvar-in-job-control': { ...UNREG },
  'ah-remove-variable-control': { ...UNREG },
  'ai-clear-variable-control': { ...UNREG },
  'aj-setvar-function-local-control': { ...UNREG },
  'ak-setvar-dot-sourced': { ...REG },
  'al-hash-member-call': { ...REG },
  'am-hash-index-call': { ...REG },
  'an-hash-dot': { ...REG },
  'ao-hash-invoke': { ...REG },
  'ap-hash-invoke-return': { ...REG },
  'aq-hash-quoted-key': { ...REG },
  'ar-hash-ordered': { ...REG },
  'as-hash-multiline': { ...REG },
  'at-hash-two-keys': { ...REG },
  'au-hash-member-assign': { ...REG },
  'av-hash-index-assign': { ...REG },
  'aw-hash-alias-to-var': { ...REG },
  'ax-hash-copy': { ...REG },
  'ay-hash-nested': { ...REG },
  'az-hash-foreach-object': { ...REG },
  'ba-hash-sort-object': { ...REG },
  'bb-hash-start-job': { ...REG },
  'bc-hash-function-param': { ...REG },
  'bd-hash-cd-moves-caller': { ...APP },
  'be-hash-node': { ...REG },
  'bf-hash-echo-control': { ...MENTIONED },
  'bg-hash-in-bash-control': { ...MENTIONED },
  'bh-hash-wrong-key-control': { ...UNREG },
  'bi-hash-never-invoked-control': { ...UNREG },
  'bj-hash-reassign-control': { ...UNREG },
  'bk-hash-member-reassign-control': { ...UNREG },
  'bl-hash-child-scope-control': { ...UNREG },
  'bm-hash-in-job-control': { ...UNREG },
  'bn-hash-value-command': { ...REG },
  'bo-hash-scoped': { ...REG },
  'bp-array-index-call': { ...REG },
  'bq-array-dot': { ...REG },
  'br-array-invoke': { ...REG },
  'bs-array-second': { ...REG },
  'bt-array-negative-index': { ...REG },
  'bu-array-comma': { ...REG },
  'bv-array-element-assign': { ...REG },
  'bw-array-alias-to-var': { ...REG },
  'bx-array-of-var': { ...REG },
  'by-array-multiline': { ...REG },
  'bz-array-foreach-object': { ...REG },
  'ca-array-cd-moves-caller': { ...APP },
  'cb-array-echo-control': { ...MENTIONED },
  'cc-array-in-bash-control': { ...MENTIONED },
  'cd-array-wrong-index-control': { ...UNREG },
  'ce-array-never-invoked-control': { ...UNREG },
  'cf-array-reassign-control': { ...UNREG },
  'cg-array-nested-hash': { ...REG },
  'ch-hash-array-value': { ...REG },
  'ci-return-bare-assign': { ...REG },
  'cj-return-keyword-assign': { ...REG },
  'ck-return-direct-call': { ...REG },
  'cl-return-direct-dot': { ...REG },
  'cm-return-direct-invoke': { ...REG },
  'cn-return-assign-invoke': { ...REG },
  'co-return-local-var': { ...REG },
  'cp-return-local-bare-var': { ...REG },
  'cq-return-param-block': { ...REG },
  'cr-return-conditional': { ...REG },
  'cs-return-with-args': { ...REG },
  'ct-return-body-runs': { ...REG },
  'cu-return-cd-moves-caller': { ...APP },
  'cv-return-node': { ...REG },
  'cw-return-echo-control': { ...MENTIONED },
  'cx-return-in-bash-control': { ...MENTIONED },
  'cy-return-never-called-control': { ...UNREG },
  'cz-return-never-invoked-control': { ...UNREG },
  'da-return-reassign-control': { ...UNREG },
  'db-return-into-hash': { ...REG },
  'dc-return-into-array': { ...REG },
  'dd-return-setvar-value': { ...REG },
  'de-return-function-local-control': { ...UNREG },
  'df-return-child-scope-control': { ...UNREG },
  'dg-return-dot-sourced-function': { ...REG },
  'dh-completer-function-called-control': { ...UNREG },
  'di-completer-function-defined-control': { ...UNREG },
  'dj-completer-register-control': { ...UNREG },
  'dk-completer-script-param-control': { ...UNREG },
  'dl-completer-echo-control': { ...MENTIONED },
  'dm-completer-in-bash-control': { ...MENTIONED },
  'dn-completer-register-echo-control': { ...MENTIONED },
  'do-unreferenced': { ...UNREG },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`block-storage-entries ${pkg}: block code is followed`, () => {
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

test('block-storage-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});
