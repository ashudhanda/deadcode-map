'use strict';

/**
 * The remaining PowerShell output-capture surfaces:
 * ForEach-Object -Parallel -AsJob, the -OutVariable /
 * -PipelineVariable common parameters, Group-Object
 * members, and a function's process-block $_ / $input.
 * -AsJob exists only in ForEach-Object's parallel
 * parameter set (and in Invoke-Command's remoting
 * sets, which run elsewhere): it returns a job whose
 * output Receive-Job hands back, while a parallel
 * block without -AsJob outputs straight to the
 * pipeline. -OutVariable stores a stage's output
 * objects in a list ($b[0] is the first) and
 * -PipelineVariable names the current object for
 * downstream stages; only a cmdlet, an advanced
 * function or a [CmdletBinding()] script accepts
 * them. Group-Object's GroupInfo carries the
 * original objects in Group (-NoElement drops them,
 * -AsHashTable keys them by group name). A function,
 * filter, script file or invoked script block in a
 * pipeline binds $_ / $PSItem in its process block
 * and $input in every block, and a ValueFromPipeline
 * parameter takes the pipeline object. Measured
 * first on
 * hidden_files/output-capture-measure-2026-12-29/
 * (56 packages): every genuine shape graded exactly
 * like the unreferenced control (4 findings, 2 SAFE /
 * 2 REVIEW, no entry), and an advanced function's
 * discarded output block wrongly registered. The web
 * analyzer does not follow script files.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'output-capture-entries');

const REG = {
  total: 1, grades: { REVIEW: 1 }, entries: ['ci/runner.js'],
};
const UNREG = {
  total: 4, grades: { SAFE: 2, REVIEW: 2 }, entries: [],
};

const PACKAGES = {
  'a-unreferenced': { ...UNREG },
  'aa-group-discarded-control': { ...UNREG },
  'ab-group-member-object': { ...REG },
  'ac-fn-process': { ...REG },
  'ad-filter': { ...REG },
  'ae-fn-process-member': { ...REG },
  'af-fn-input-end': { ...REG },
  'ag-fn-valuefrompipeline': { ...REG },
  'ah-fn-begin-control': { ...UNREG },
  'ai-fn-no-pipe-control': { ...UNREG },
  'aj-fn-plain-body-control': { ...UNREG },
  'ak-block-process-pipe': { ...REG },
  'al-fn-process-output': { ...REG },
  'am-fn-end-dollar-underscore-control': { ...UNREG },
  'an-bash-control': { ...UNREG },
  'ao-advanced-fn-discarded-control': { ...UNREG },
  'ap-fn-process-psitem': { ...REG },
  'aq-fn-bypropertyname': { ...REG },
  'ar-fn-foreach-input': { ...REG },
  'as-held-block-process': { ...REG },
  'at-script-process': { ...REG },
  'au-group-foreach-group': { ...REG },
  'av-group-select-property': { ...REG },
  'aw-outvar-start-job': { ...REG },
  'ax-asjob-no-parallel-control': { ...UNREG },
  'ay-outvar-colon': { ...REG },
  'az-pipevar-alias': { ...REG },
  'b-asjob-parallel-receive': { ...REG },
  'ba-outvar-script-advanced': { ...REG },
  'bb-group-assign-pipe-group': { ...REG },
  'bc-fn-process-return-member': { ...REG },
  'bd-parallel-wait-receive': { ...REG },
  'c-asjob-parallel-pipe-receive': { ...REG },
  'd-parallel-output-pipe': { ...REG },
  'e-parallel-output-assign': { ...REG },
  'f-asjob-parallel-discarded-control': { ...UNREG },
  'g-asjob-invoke-local-control': { ...UNREG },
  'h-asjob-invoke-remote-control': { ...UNREG },
  'i-asjob-parallel-jobname-control': { ...UNREG },
  'j-outvar-invoke': { ...REG },
  'k-outvar-foreach-stage': { ...REG },
  'l-outvar-alias-append': { ...REG },
  'm-outvar-advanced-fn': { ...REG },
  'n-outvar-plain-fn-control': { ...UNREG },
  'o-outvar-script-control': { ...UNREG },
  'p-outvar-select-member': { ...REG },
  'q-outvar-receive-job': { ...REG },
  'r-pipevar-stage': { ...REG },
  's-outvar-discarded-control': { ...UNREG },
  't-outvar-passthrough-pipe': { ...REG },
  'u-group-pipe-group-foreach': { ...REG },
  'v-group-assign-index': { ...REG },
  'w-group-expand': { ...REG },
  'x-group-noelement-control': { ...UNREG },
  'y-group-ashashtable': { ...REG },
  'z-group-alias': { ...REG },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`output-capture-entries ${pkg}: captured output is followed`, () => {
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

test('output-capture-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});
