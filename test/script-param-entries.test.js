'use strict';

/**
 * Script-file parameters and the remaining built-in
 * delay-bind parameters. A PowerShell script's
 * param(...) declaration binds the invocation's
 * arguments before the body runs: a [scriptblock],
 * untyped or [object] parameter's block runs only
 * where the body invokes it (& $Block, . $Block,
 * $Block.Invoke(), handed to a cmdlet, function or
 * nested script), a string bound to a [scriptblock]
 * parameter is parsed as code, a default block binds
 * when no argument is supplied, and a typed
 * pipeline-binding parameter's block delay-binds,
 * evaluating per pipeline object only when named
 * explicitly and only with pipeline input. Named
 * (exact, alias, or an unambiguous abbreviation),
 * positional (an explicit Position, else declaration
 * order), splatted and $args arguments all bind; an
 * unknown or ambiguous parameter, an extra positional
 * value, or a missing mandatory parameter is a
 * binding error and the script does not run. The same
 * binding now serves function calls. A built-in
 * cmdlet's typed pipeline-binding parameter
 * delay-binds the same way (Copy-Item -Destination,
 * New-Item -Name, Get-Process -Name, Start-Process
 * -FilePath, Import-Module -Name, and the rest of the
 * table in src/discover.js); a parameter that accepts
 * no pipeline input (-Filter, Out-File -FilePath) and
 * an [object] parameter (-Value) never delay-bind.
 * Measured first on
 * hidden_files/script-param-measure-2026-12-29/
 * (37 packages): every registering shape naming a
 * .ps1 graded exactly like the unreferenced control
 * (4 findings, 2 SAFE / 2 REVIEW, no entry) — a code
 * file only the block runs graded file + symbol SAFE —
 * while a Write-Host inside the block and the same
 * text in a bash step wrongly registered through the
 * generic path-token scan, and a Set-Location inside
 * a block did not move the caller. The web analyzer
 * does not follow script files.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'script-param-entries');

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
  'a-script-named': { ...REG },
  'b-script-positional': { ...REG },
  'c-script-abbrev': { ...REG },
  'd-script-colon': { ...REG },
  'e-script-held-var': { ...REG },
  'f-script-hash-member': { ...REG },
  'g-script-array-element': { ...REG },
  'h-script-dot-invoke': { ...REG },
  'i-script-invoke-method': { ...REG },
  'j-script-foreach-object': { ...REG },
  'k-script-function-param': { ...REG },
  'l-script-nested-script': { ...REG },
  'm-script-untyped': { ...REG },
  'n-script-object-typed': { ...REG },
  'o-script-default': { ...REG },
  'p-script-default-overridden-echo': { ...MENTIONED },
  'q-script-string-arg': { ...REG },
  'r-script-create-arg': { ...REG },
  's-script-splat-hash': { ...REG },
  't-script-splat-array': { ...REG },
  'u-script-alias-param': { ...REG },
  'v-script-position-attr': { ...REG },
  'w-script-named-only-positional-control': { ...UNREG },
  'x-script-positional-binding-false': { ...REG },
  'y-script-positional-binding-false-control': { ...UNREG },
  'z-script-switch-and-block': { ...REG },
  'aa-script-string-then-block': { ...REG },
  'ab-script-mandatory-supplied': { ...REG },
  'ac-script-mandatory-missing-control': { ...UNREG },
  'ad-script-unknown-param-control': { ...UNREG },
  'ae-script-ambiguous-param-control': { ...UNREG },
  'af-script-extra-positional-control': { ...UNREG },
  'ag-script-never-invokes-control': { ...UNREG },
  'ah-script-echo-control': { ...MENTIONED },
  'ai-script-in-bash-control': { ...MENTIONED },
  'aj-script-cd-moves-caller': { ...APP },
  'ak-script-node-block': { ...REG },
  'al-script-pwsh-file': { ...REG },
  'am-script-pwsh-file-string': { ...REG },
  'an-script-dot-source': { ...REG },
  'ao-script-call-operator': { ...REG },
  'ap-script-assignment': { ...REG },
  'aq-script-return-not-captured-control': { ...UNREG },
  'ar-script-args-block': { ...REG },
  'as-script-args-second': { ...REG },
  'at-script-remaining-args': { ...REG },
  'au-script-cmdletbinding-common': { ...REG },
  'av-script-common-unknown-control': { ...UNREG },
  'aw-script-validate-and-block': { ...REG },
  'ax-script-multiline-param': { ...REG },
  'ay-script-comment-help-param': { ...REG },
  'az-import-module-argumentlist': { ...REG },
  'ba-import-module-delay-name': { ...REG },
  'bb-script-two-blocks': { ...REG },
  'bc-script-block-reassigned-control': { ...UNREG },
  'bd-script-function-closure': { ...REG },
  'be-script-child-scope-control': { ...UNREG },
  'bf-script-in-job': { ...REG },
  'bg-script-default-hash': { ...REG },
  'bh-script-default-string': { ...REG },
  'bi-script-parenthesized-function-arg': { ...REG },
  'bj-script-evaluated-argument': { ...REG },
  'bk-script-string-typed-block-control': { ...UNREG },
  'bl-script-delay-named': { ...REG },
  'bm-script-delay-valuefrompipeline': { ...REG },
  'bn-script-delay-abbrev': { ...REG },
  'bo-script-delay-held-var': { ...REG },
  'bp-script-delay-no-pipeline-control': { ...UNREG },
  'bq-script-delay-positional-control': { ...UNREG },
  'br-script-delay-untyped-control': { ...UNREG },
  'bs-script-delay-object-control': { ...UNREG },
  'bt-script-delay-scriptblock-control': { ...UNREG },
  'bu-script-delay-echo-control': { ...MENTIONED },
  'bv-script-delay-in-bash-control': { ...MENTIONED },
  'bw-script-delay-cd-moves-caller': { ...APP },
  'bx-script-delay-and-block': { ...REG },
  'by-script-delay-unknown-param-control': { ...UNREG },
  'bz-function-untyped-param': { ...REG },
  'ca-function-default-block': { ...REG },
  'cb-function-splat': { ...REG },
  'cc-function-alias-param': { ...REG },
  'cd-function-args': { ...REG },
  'ce-function-string-arg': { ...REG },
  'cf-copy-destination-delay': { ...REG },
  'cg-copy-path-delay': { ...REG },
  'ch-move-destination-delay': { ...REG },
  'ci-rename-path-delay': { ...REG },
  'cj-new-name-delay': { ...REG },
  'ck-new-itemtype-delay': { ...REG },
  'cl-remove-path-delay': { ...REG },
  'cm-get-childitem-path-delay': { ...REG },
  'cn-get-childitem-filter-control': { ...UNREG },
  'co-get-content-path-delay': { ...REG },
  'cp-set-content-path-delay': { ...REG },
  'cq-set-content-value-control': { ...UNREG },
  'cr-test-path-delay': { ...REG },
  'cs-resolve-path-delay': { ...REG },
  'ct-split-path-delay': { ...REG },
  'cu-join-childpath-delay': { ...REG },
  'cv-set-location-path-delay': { ...REG },
  'cw-push-location-path-delay': { ...REG },
  'cx-invoke-item-path-delay': { ...REG },
  'cy-get-itemproperty-name-delay': { ...REG },
  'cz-copy-itemproperty-destination-delay': { ...REG },
  'da-get-process-name-delay': { ...REG },
  'db-stop-process-id-delay': { ...REG },
  'dc-get-service-name-delay': { ...REG },
  'dd-get-job-id-delay': { ...REG },
  'de-select-string-pattern-delay': { ...REG },
  'df-export-csv-path-delay': { ...REG },
  'dg-import-csv-path-delay': { ...REG },
  'dh-tee-filepath-delay': { ...REG },
  'di-get-date-format-delay': { ...REG },
  'dj-start-sleep-seconds-delay': { ...REG },
  'dk-get-random-maximum-delay': { ...REG },
  'dl-convertto-json-depth-delay': { ...REG },
  'dm-get-member-name-delay': { ...REG },
  'dn-new-object-typename-delay': { ...REG },
  'do-write-verbose-message-delay': { ...REG },
  'dp-get-module-name-delay': { ...REG },
  'dq-get-command-name-delay': { ...REG },
  'dr-start-process-filepath-delay': { ...REG },
  'ds-start-process-argumentlist-delay': { ...REG },
  'dt-copy-alias-delay': { ...REG },
  'du-copy-abbrev-delay': { ...REG },
  'dv-copy-held-var-delay': { ...REG },
  'dw-copy-whatif-delay': { ...REG },
  'dx-copy-no-pipeline-control': { ...UNREG },
  'dy-copy-positional-control': { ...UNREG },
  'dz-copy-echo-control': { ...MENTIONED },
  'ea-copy-in-bash-control': { ...MENTIONED },
  'eb-copy-unknown-param-control': { ...UNREG },
  'ec-copy-ambiguous-param-control': { ...UNREG },
  'ed-outfile-filepath-control': { ...UNREG },
  'ee-outfile-echo-control': { ...MENTIONED },
  'ef-copy-cd-moves-caller': { ...APP },
  'eg-get-content-alias-delay': { ...REG },
  'eh-set-location-alias-delay': { ...REG },
  'ei-ls-path-delay': { ...REG },
  'ej-cp-alias-delay': { ...REG },
  'ek-unreferenced': { ...UNREG },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`script-param-entries ${pkg}: block code is followed`, () => {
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

test('script-param-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});
