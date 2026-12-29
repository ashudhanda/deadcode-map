'use strict';

/**
 * Pipeline-returned blocks, Receive-Job output,
 * calculated-property returned blocks, and the
 * Start-Process delay-bind launched program. A block a
 * script, function, Invoke-Expression or local
 * Invoke-Command outputs travels down the pipeline:
 * ForEach-Object and Where-Object bind it as $_ /
 * $PSItem (members as $_.Run), Where-Object and
 * Sort-Object pass it through, Select-Object passes it
 * through, selects or expands a member, and an
 * assignment at a pipeline's head receives the last
 * stage's output. A job's output block is handed back
 * by Receive-Job (by variable, -Name, -Id, a delay-bind
 * name, Wait-Job / Get-Job piping, -Keep to receive
 * twice; consumed otherwise, and Remove-Job ends it)
 * and runs only where the caller invokes it. A
 * calculated property whose Expression outputs a block
 * (a parenthesized invocation, a bare script or
 * function call, a held block) carries that block as
 * the named member of the output object. A
 * Start-Process delay-bind block's returned string is
 * the -FilePath / -ArgumentList / -WorkingDirectory
 * value, and the launched program is followed from it;
 * without pipeline input the block never evaluates.
 * Measured first on
 * hidden_files/pipeline-job-measure-2026-12-29/
 * (30 packages): every genuine pipeline, Receive-Job
 * and calculated-property shape graded exactly like
 * the unreferenced control (4 findings, 2 SAFE /
 * 2 REVIEW, no entry), while Start-Process delay
 * shapes registered only through the generic token
 * scan — the wrong directory for a delay-bind
 * -WorkingDirectory, and no-pipeline and echo controls
 * wrongly registered. The web analyzer does not
 * follow script files.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'pipeline-job-entries');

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
// The app runner registers; the root runner it shadows
// is never named, so it and its util stay SAFE.
const APP5 = {
  total: 5, grades: { REVIEW: 3, SAFE: 2 },
  entries: ['app/ci/runner.js'],
};

const PACKAGES = {
  'a-pipe-script-foreach': { ...REG },
  'b-pipe-fn-foreach': { ...REG },
  'c-pipe-psitem': { ...REG },
  'd-pipe-invoke-method': { ...REG },
  'e-pipe-dot-source': { ...REG },
  'f-pipe-percent-alias': { ...REG },
  'g-pipe-process-named': { ...REG },
  'h-pipe-where-passthrough': { ...REG },
  'i-pipe-where-simplified': { ...REG },
  'j-pipe-sort-passthrough': { ...REG },
  'k-pipe-select-first': { ...REG },
  'l-pipe-held-var': { ...REG },
  'm-pipe-block-literal': { ...REG },
  'n-pipe-iex': { ...REG },
  'o-pipe-invoke-command': { ...REG },
  'p-pipe-call-block': { ...REG },
  'q-pipe-member-producer': { ...REG },
  'r-pipe-select-member': { ...REG },
  's-pipe-expand-member': { ...REG },
  't-pipe-membername': { ...REG },
  'u-pipe-membername-bare': { ...REG },
  'v-pipe-assign-select': { ...REG },
  'w-pipe-assign-foreach-output': { ...REG },
  'x-pipe-assign-fn-where': { ...REG },
  'y-pipe-multiline': { ...REG },
  'z-pipe-inputobject': { ...REG },
  'aa-pipe-delay-destination': { ...REG },
  'ab-pipe-tee-variable': { ...REG },
  'ac-pipe-cd-moves-caller': { ...APP5 },
  'ad-pipe-discarded-control': { ...UNREG },
  'ae-pipe-semicolon-control': { ...UNREG },
  'af-pipe-assign-discarded-control': { ...UNREG },
  'ag-pipe-pwsh-file-control': { ...UNREG },
  'ah-pipe-unknown-control': { ...UNREG },
  'ai-pipe-echo-control': { ...UNREG },
  'aj-pipe-bash-control': { ...UNREG },
  'ak-pipe-group-control': { ...UNREG },
  'al-pipe-select-exclude-control': { ...UNREG },
  'am-receive-assign': { ...REG },
  'an-receive-pipe': { ...REG },
  'ao-receive-name': { ...REG },
  'ap-receive-id': { ...REG },
  'aq-receive-threadjob': { ...REG },
  'ar-receive-filepath': { ...REG },
  'as-receive-keep-twice': { ...REG },
  'at-receive-alias': { ...REG },
  'au-wait-receive-pipe': { ...REG },
  'av-get-job-receive': { ...REG },
  'aw-receive-name-delay': { ...REG },
  'ax-receive-member': { ...REG },
  'ay-receive-member-pipe': { ...REG },
  'az-receive-argumentlist-block': { ...REG },
  'ba-receive-in-function': { ...REG },
  'bb-receive-assign-pipe': { ...REG },
  'bc-receive-consumed-control': { ...UNREG },
  'bd-receive-unknown-control': { ...UNREG },
  'be-receive-removed-control': { ...UNREG },
  'bf-receive-discarded-control': { ...UNREG },
  'bg-receive-bash-control': { ...UNREG },
  'bh-receive-echo-control': { ...UNREG },
  'bi-calc-paren-pipe': { ...REG },
  'bj-calc-bare-pipe': { ...REG },
  'bk-calc-assign': { ...REG },
  'bl-calc-expression-paren': { ...REG },
  'bm-calc-expression-fn': { ...REG },
  'bn-calc-expression-held': { ...REG },
  'bo-calc-abbrev-keys': { ...REG },
  'bp-calc-label': { ...REG },
  'bq-calc-expand': { ...REG },
  'br-calc-input-member': { ...REG },
  'bs-calc-literal-block': { ...REG },
  'bt-calc-cd-moves-caller': { ...APP5 },
  'bu-calc-discarded-control': { ...UNREG },
  'bv-calc-sort-member-control': { ...UNREG },
  'bw-calc-inputobject-control': { ...UNREG },
  'bx-calc-bash-control': { ...UNREG },
  'by-start-delay-filepath': { ...REG },
  'bz-start-delay-args': { ...REG },
  'ca-start-delay-both': { ...REG },
  'cb-start-delay-workdir': { ...APP },
  'cc-start-delay-held': { ...REG },
  'cd-start-delay-abbrev': { ...REG },
  'ce-start-delay-colon': { ...REG },
  'cf-start-delay-alias': { ...REG },
  'cg-start-delay-pipeline-string': { ...REG },
  'ch-start-delay-args-array': { ...REG },
  'ci-start-delay-bat': { ...REG },
  'cj-start-delay-side-effect': { ...REG },
  'ck-start-delay-filepath-workdir-literal': { ...APP },
  'cl-start-delay-no-pipe-control': { ...MENTIONED },
  'cm-start-delay-args-no-pipe-control': { ...MENTIONED },
  'cn-start-delay-echo-control': { ...MENTIONED },
  'co-start-delay-verb-print-control': { ...UNREG },
  'cp-start-delay-ps1-control': { ...UNREG },
  'cq-start-delay-bash-control': { ...MENTIONED },
  'cr-start-literal-regression': { ...REG },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`pipeline-job-entries ${pkg}: block code is followed`, () => {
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

test('pipeline-job-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});
