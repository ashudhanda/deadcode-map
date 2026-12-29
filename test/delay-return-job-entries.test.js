'use strict';

/**
 * The remaining delay-bind parameters, script-returned
 * blocks, and job / Invoke-Expression argument binding.
 * Set-Variable, New-Variable, Remove-Variable and
 * Clear-Variable document -Name as accepting pipeline
 * input by property name, so a block named explicitly
 * for -Name delay-binds, evaluating per pipeline object
 * in its own scope (a -Value block beside it is stored
 * under the computed name, which this reader cannot
 * follow; -Value itself is [Object] and never
 * delay-binds). Select-Object -First/-Index, Sort-Object
 * -Top, ConvertTo-Html -Title/-Body, Where-Object
 * -Property and ForEach-Object -MemberName accept no
 * pipeline input, so a block handed to them is only a
 * value and evaluates nothing, while a
 * calculated-property block beside them still runs. A
 * block a script file outputs is handed back to the
 * caller like a defined function's return — assigned,
 * called or dot-sourced through the parenthesized
 * invocation, .Invoke()d, stored in a hashtable or
 * array, or handed to a cmdlet, function or nested
 * script — and runs only where the caller invokes it;
 * a pwsh -File child process returns text, never a
 * live block. Start-Job and Start-ThreadJob
 * -ArgumentList (alias -Args) values bind positionally
 * to the -FilePath script's or -ScriptBlock's param
 * declaration, or as $args, in the job (the
 * initialization script's definitions are the ones the
 * job sees; the caller's are not); Invoke-Command's
 * local -ScriptBlock binds the same way in this
 * session, while its -FilePath exists only in the
 * remoting parameter sets and never runs a file from
 * this checkout. Invoke-Expression has no
 * parameter-passing parameter: evaluated file content
 * or literal code binds only its param defaults (a
 * mandatory parameter with no value fails before the
 * body runs), and a block the code outputs is returned
 * to the caller. Measured first on
 * hidden_files/delay-return-job-measure-2026-12-29/
 * (57 packages): every genuine registering shape graded
 * exactly like the unreferenced control (4 findings,
 * 2 SAFE / 2 REVIEW, no entry), a Set-Location inside
 * a returned block registered the root runner instead
 * of the app one, and iex file content with a
 * mandatory parameter wrongly registered the body. The
 * web analyzer does not follow script files.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'delay-return-job-entries');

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
  'a-set-variable-name-delay': { ...REG },
  'b-new-variable-name-delay': { ...REG },
  'c-remove-variable-name-delay': { ...REG },
  'd-clear-variable-name-delay': { ...REG },
  'e-set-variable-alias-delay': { ...REG },
  'f-new-variable-alias-delay': { ...REG },
  'g-remove-variable-alias-delay': { ...REG },
  'h-clear-variable-alias-delay': { ...REG },
  'i-set-variable-abbrev-delay': { ...REG },
  'j-set-variable-colon-delay': { ...REG },
  'k-set-variable-held-delay': { ...REG },
  'l-set-variable-hash-member-delay': { ...REG },
  'm-set-variable-whatif-delay': { ...REG },
  'n-set-variable-scope-delay': { ...REG },
  'o-set-variable-cd-moves-caller': { ...APP },
  'p-set-variable-echo-control': { ...MENTIONED },
  'q-set-variable-bash-control': { ...MENTIONED },
  'r-set-variable-no-pipeline-control': { ...UNREG },
  's-set-variable-positional-control': { ...UNREG },
  't-new-variable-no-pipeline-control': { ...UNREG },
  'u-remove-variable-positional-control': { ...UNREG },
  'v-set-variable-value-block-control': { ...UNREG },
  'w-set-variable-delay-value-not-stored-control': { ...UNREG },
  'x-set-variable-unknown-param-control': { ...UNREG },
  'y-set-variable-ambiguous-param-control': { ...UNREG },
  'z-set-variable-extra-positional-control': { ...UNREG },
  'aa-remove-variable-include-delay': { ...REG },
  'ab-set-variable-include-delay': { ...REG },
  'ac-set-variable-delay-in-job': { ...REG },
  'ad-set-variable-delay-in-function': { ...REG },
  'ae-set-variable-delay-never-called-control': { ...UNREG },
  'af-select-first-control': { ...UNREG },
  'ag-select-index-control': { ...UNREG },
  'ah-sort-top-control': { ...UNREG },
  'ai-convert-title-control': { ...UNREG },
  'aj-convert-body-control': { ...UNREG },
  'ak-where-property-control': { ...UNREG },
  'al-foreach-membername-control': { ...UNREG },
  'am-select-first-echo-control': { ...MENTIONED },
  'an-sort-top-echo-control': { ...MENTIONED },
  'ao-where-property-echo-control': { ...MENTIONED },
  'ap-foreach-membername-echo-control': { ...MENTIONED },
  'aq-select-first-bash-control': { ...MENTIONED },
  'ar-select-property-beside-first': { ...REG },
  'as-sort-property-beside-top': { ...REG },
  'at-convert-property-beside-title': { ...REG },
  'au-where-filterscript-beside-property-control': { ...UNREG },
  'av-foreach-process-beside-membername-control': { ...UNREG },
  'aw-select-held-first-control': { ...UNREG },
  'ax-sort-held-top-control': { ...UNREG },
  'ay-convert-held-title-control': { ...UNREG },
  'az-where-held-property-control': { ...UNREG },
  'ba-foreach-held-membername-control': { ...UNREG },
  'bb-return-assign-invoke': { ...REG },
  'bc-return-param-passthrough': { ...REG },
  'bd-return-call-paren': { ...REG },
  'be-return-dot-paren': { ...REG },
  'bf-return-invoke-method': { ...REG },
  'bg-return-dot-source-assign': { ...REG },
  'bh-return-call-assign': { ...REG },
  'bi-return-hash': { ...REG },
  'bj-return-array': { ...REG },
  'bk-return-local': { ...REG },
  'bl-return-keyword': { ...REG },
  'bm-return-conditional': { ...REG },
  'bn-return-default-param': { ...REG },
  'bo-return-as-arg': { ...REG },
  'bp-return-as-function-arg': { ...REG },
  'bq-return-set-variable-value': { ...REG },
  'br-return-hash-value': { ...REG },
  'bs-return-array-value': { ...REG },
  'bt-return-member-assign': { ...REG },
  'bu-return-foreach-process': { ...REG },
  'bv-return-foreach-positional': { ...REG },
  'bw-return-where-filterscript': { ...REG },
  'bx-return-function-return': { ...REG },
  'by-return-nested-script': { ...REG },
  'bz-return-cd-moves-caller': { ...APP },
  'ca-return-dot-invoke-cd': { ...APP },
  'cb-return-extensionless': { ...REG },
  'cc-return-subdir-caller': { ...REG },
  'cd-return-twice': { ...REG },
  'ce-return-after-bare': { ...REG },
  'cf-return-reassigned-control': { ...UNREG },
  'cg-return-never-invoked-control': { ...UNREG },
  'ch-return-bare-discarded-control': { ...UNREG },
  'ci-return-echo-control': { ...UNREG },
  'cj-return-bash-control': { ...UNREG },
  'ck-return-pwsh-file-control': { ...UNREG },
  'cl-return-unknown-param-control': { ...UNREG },
  'cm-return-mandatory-missing-control': { ...UNREG },
  'cn-return-child-scope-control': { ...UNREG },
  'co-return-job-output-control': { ...UNREG },
  'cp-return-assign-invoke-args': { ...REG },
  'cq-return-in-job': { ...REG },
  'cr-return-script-in-script': { ...REG },
  'cs-return-two-blocks': { ...REG },
  'ct-return-string-and-block': { ...REG },
  'cu-return-psscriptroot': { ...REG },
  'cv-job-filepath-arglist': { ...REG },
  'cw-job-filepath-positional': { ...REG },
  'cx-threadjob-filepath-arglist': { ...REG },
  'cy-job-scriptblock-arglist': { ...REG },
  'cz-job-arglist-second': { ...REG },
  'da-job-arglist-array': { ...REG },
  'db-job-arglist-array-single': { ...REG },
  'dc-job-arglist-args': { ...REG },
  'dd-job-arglist-args-second': { ...REG },
  'de-job-arglist-held': { ...REG },
  'df-job-arglist-held-array': { ...REG },
  'dg-job-arglist-hash': { ...REG },
  'dh-job-arglist-string': { ...REG },
  'di-job-arglist-abbrev': { ...REG },
  'dj-job-arglist-alias': { ...REG },
  'dk-job-arglist-colon': { ...REG },
  'dl-job-scriptblock-args': { ...REG },
  'dm-job-scriptblock-default': { ...REG },
  'dn-job-filepath-default': { ...REG },
  'do-job-arglist-overrides-default-echo': { ...MENTIONED },
  'dp-job-initialization-function': { ...REG },
  'dq-job-initialization-filepath': { ...REG },
  'dr-job-working-directory-arglist': { ...APP },
  'ds-job-psscriptroot': { ...REG },
  'dt-invoke-local-arglist': { ...REG },
  'du-invoke-local-args': { ...REG },
  'dv-invoke-local-alias': { ...REG },
  'dw-invoke-local-cd': { ...APP },
  'dx-invoke-return-assign': { ...REG },
  'dy-job-arglist-echo-control': { ...MENTIONED },
  'dz-job-arglist-bash-control': { ...MENTIONED },
  'ea-job-unknown-param-control': { ...UNREG },
  'eb-job-computername-control': { ...UNREG },
  'ec-job-definitionname-control': { ...UNREG },
  'ed-threadjob-workingdirectory-control': { ...UNREG },
  'ee-job-mandatory-missing-control': { ...UNREG },
  'ef-job-scriptblock-mandatory-missing-control': { ...MENTIONED },
  'eg-job-extra-arglist-control': { ...UNREG },
  'eh-invoke-filepath-control': { ...UNREG },
  'ei-invoke-filepath-computer-control': { ...UNREG },
  'ej-invoke-filepath-echo-control': { ...MENTIONED },
  'ek-invoke-unknown-param-control': { ...UNREG },
  'el-job-arglist-unknown-var': { ...REG },
  'em-job-arglist-parenthesized-return': { ...REG },
  'en-invoke-arglist-held': { ...REG },
  'eo-iex-file-default': { ...REG },
  'ep-iex-file-plain': { ...REG },
  'eq-iex-return-assign': { ...REG },
  'er-iex-string-call': { ...REG },
  'es-iex-string-default': { ...REG },
  'et-iex-string-return': { ...REG },
  'eu-iex-command-param': { ...REG },
  'ev-iex-getcontent-pipeline': { ...REG },
  'ew-iex-file-cd': { ...APP },
  'ex-iex-member-assign': { ...REG },
  'ey-iex-file-no-default-control': { ...UNREG },
  'ez-iex-file-mandatory-control': { ...UNREG },
  'fa-iex-string-mandatory-control': { ...MENTIONED },
  'fb-iex-echo-control': { ...MENTIONED },
  'fc-iex-bash-control': { ...UNREG },
  'fd-iex-return-never-invoked-control': { ...UNREG },
  'fe-unreferenced': { ...UNREG },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`delay-return-job-entries ${pkg}: block code is followed`, () => {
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

test('delay-return-job-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});
