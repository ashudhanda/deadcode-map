'use strict';

/**
 * The last launch spellings: C-shell scripts,
 * PowerShell Invoke-Expression and Start-Job, and
 * elvish eval. Each was measured first on
 * hidden_files/launch-spellings-measure-2026-12-27/
 * (28 packages): every script-following shape graded
 * exactly like the unreferenced-script control
 * (4 findings, 2 SAFE / 2 REVIEW, no entry) — a code
 * file only the launched script runs graded file +
 * symbol SAFE — while a literal code string naming a
 * .js file already registered through the generic
 * path-token scan, with the wrong working directory
 * for Start-Job -WorkingDirectory and with no regard
 * for the surface (the same iex / Start-Job text in a
 * default-shell step, and `bash ci/build.csh`, wrongly
 * registered).
 *
 * A csh/tcsh script named by its interpreter
 * (`csh ci/build.csh`, combined flags, -b), a direct
 * `./ci/build.csh`, a `shell: csh` / `shell: tcsh {0}`
 * step or a Dockerfile SHELL is followed and parsed
 * as C shell: comments, echo, `set` / `setenv` /
 * `alias` register nothing, `source` runs in-session
 * (its `cd` moves the caller, `source -h` only records
 * history, and there is no `.` builtin), `$0:h` names
 * the script's directory, and -n / -s execute no
 * script. Invoke-Expression (iex) evaluates its
 * string in the current session — a script path, a
 * literal command, or a Get-Content read (also piped
 * in) — so its Set-Location moves the caller, while
 * $PSScriptRoot inside a Get-Content read still names
 * the caller's script, not the file read. Start-Job
 * (sajb) runs a script block or -FilePath script in a
 * child process from -WorkingDirectory, after an
 * -InitializationScript; a -ComputerName or
 * -DefinitionName job runs nothing from this
 * checkout. Elvish `eval (slurp < ci/helper.elv)`
 * evaluates the file's text in-session, as does a
 * literal eval string. An interpreter handed another
 * language's script registers nothing, whichever pair
 * it is. The web analyzer does not follow script
 * files.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'launch-spellings-entries');

const REGISTERED = {
  total: 1, grades: { REVIEW: 1 }, entries: ['ci/runner.js'],
};
const APP_CI = {
  total: 1, grades: { REVIEW: 1 }, entries: ['app/ci/runner.js'],
};
const UNREGISTERED = {
  total: 4, grades: { SAFE: 2, REVIEW: 2 }, entries: [],
};
// The name is only printed or passed on a surface that
// cannot run it: the string-mention net holds it at
// REVIEW, but nothing registers an entry.
const MENTIONED = {
  total: 2, grades: { REVIEW: 2 }, entries: [],
};
const PYTHON = {
  total: 1, grades: { REVIEW: 1 },
  entries: ['ci/__init__.py', 'ci/runner.py'],
};

const PACKAGES = {
  'a-csh-file': { ...REGISTERED },
  'b-tcsh-file': { ...REGISTERED },
  'c-csh-flags': { ...REGISTERED },
  'd-tcsh-c-inline': { ...REGISTERED },
  'e-csh-c-script': { ...REGISTERED },
  'f-csh-c-echo-control': { ...MENTIONED },
  'g-csh-direct': { ...REGISTERED },
  'h-tcsh-direct-extensionless': { ...REGISTERED },
  'i-csh-shell-step': { ...REGISTERED },
  'j-tcsh-shell-custom': { ...REGISTERED },
  'k-csh-shell-code': { ...REGISTERED },
  'l-csh-dockerfile-shell': { ...REGISTERED },
  'm-tcsh-dockerfile-shell': { ...REGISTERED },
  'n-dockerfile-run-csh': { ...REGISTERED },
  'o-csh-source': { ...REGISTERED },
  'p-csh-source-h-control': { ...UNREGISTERED },
  'q-csh-source-cd': {
    total: 5, grades: { REVIEW: 3, SAFE: 2 }, entries: ['app/runner.js'],
  },
  'r-csh-exec-cd': {
    total: 2, grades: { REVIEW: 2 },
    entries: ['app/runner.js', 'ci/runner.js'],
  },
  's-csh-script-dir': { ...REGISTERED },
  't-csh-script-dir-direct': { ...REGISTERED },
  'u-csh-comment-echo-control': { ...UNREGISTERED },
  'v-csh-set-alias-control': { ...UNREGISTERED },
  'w-csh-n-control': { ...UNREGISTERED },
  'x-tcsh-n-c-control': { ...MENTIONED },
  'y-csh-s-control': { ...UNREGISTERED },
  'z-bash-csh-control': { ...UNREGISTERED },
  'aa-csh-sh-control': { ...UNREGISTERED },
  'ab-csh-ps1-control': { ...UNREGISTERED },
  'ac-csh-missing-control': { ...UNREGISTERED },
  'ad-csh-variable-control': { ...UNREGISTERED },
  'ae-csh-b-flag': { ...REGISTERED },
  'af-csh-python': { ...PYTHON },
  'ag-csh-nested': { ...REGISTERED },
  'ah-source-csh-in-bash-control': { ...UNREGISTERED },
  'ai-dot-in-csh-control': { ...UNREGISTERED },
  'aj-start-process-csh-control': { ...UNREGISTERED },
  'ak-iex-script': { ...REGISTERED },
  'al-iex-literal': { ...REGISTERED },
  'am-iex-command-param': { ...REGISTERED },
  'an-iex-abbreviated-param': { ...REGISTERED },
  'ao-iex-get-content': { ...REGISTERED },
  'ap-iex-gc-path': { ...REGISTERED },
  'aq-iex-pipeline-get-content': { ...REGISTERED },
  'ar-iex-echo-control': { ...MENTIONED },
  'as-iex-variable-control': { ...UNREGISTERED },
  'at-iex-remote-control': { ...UNREGISTERED },
  'au-iex-remote-pipeline-control': { ...UNREGISTERED },
  'av-iex-write-host-control': { ...UNREGISTERED },
  'aw-iex-in-bash-control': { ...MENTIONED },
  'ax-iex-cd-moves-caller': {
    total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'],
  },
  'ay-iex-get-content-cd': {
    total: 5, grades: { REVIEW: 3, SAFE: 2 }, entries: ['app/ci/runner.js'],
  },
  'az-iex-missing-control': { ...UNREGISTERED },
  'ba-iex-in-ps-script': { ...REGISTERED },
  'bb-iex-get-content-psscriptroot-control': { ...UNREGISTERED },
  'bc-iex-script-psscriptroot': { ...REGISTERED },
  'bd-start-job-scriptblock': { ...REGISTERED },
  'be-start-job-positional-scriptblock': { ...REGISTERED },
  'bf-start-job-filepath': { ...REGISTERED },
  'bg-start-job-positional-filepath': { ...REGISTERED },
  'bh-start-job-literalpath': { ...REGISTERED },
  'bi-sajb-alias': { ...REGISTERED },
  'bj-start-job-abbreviated': { ...REGISTERED },
  'bk-start-job-working-directory': { ...APP_CI },
  'bl-start-job-working-directory-filepath': { ...APP_CI },
  'bm-start-job-initialization': { ...APP_CI },
  'bn-start-job-multiline': { ...REGISTERED },
  'bo-start-job-multi-statement': { ...APP_CI },
  'bp-start-job-echo-control': { ...MENTIONED },
  'bq-start-job-in-bash-control': { ...MENTIONED },
  'br-start-job-variable-control': { ...UNREGISTERED },
  'bs-start-job-definition-control': { ...UNREGISTERED },
  'bt-start-job-computername-control': { ...UNREGISTERED },
  'bu-start-job-missing-control': { ...UNREGISTERED },
  'bv-start-job-cd-not-move-caller': {
    total: 2, grades: { REVIEW: 2 },
    entries: ['app/ci/runner.js', 'ci/runner.js'],
  },
  'bw-start-job-in-ps-script': { ...REGISTERED },
  'bx-start-job-name': { ...REGISTERED },
  'by-elvish-eval-slurp': { ...REGISTERED },
  'bz-elvish-eval-slurp-shell-step': { ...REGISTERED },
  'ca-elvish-eval-literal': { ...REGISTERED },
  'cb-elvish-eval-single-quote': { ...REGISTERED },
  'cc-elvish-eval-echo-control': { ...UNREGISTERED },
  'cd-elvish-eval-variable-control': { ...UNREGISTERED },
  'ce-elvish-eval-missing-control': { ...UNREGISTERED },
  'cf-elvish-eval-wrong-ext-control': { ...UNREGISTERED },
  'cg-elvish-eval-cd': {
    total: 5, grades: { REVIEW: 3, SAFE: 2 }, entries: ['app/ci/runner.js'],
  },
  'ch-elvish-eval-options': { ...REGISTERED },
  'ci-builtin-eval': { ...REGISTERED },
  'cj-elvish-eval-in-bash-control': { ...UNREGISTERED },
  'ck-unreferenced': { ...UNREGISTERED },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`launch-spellings-entries ${pkg}: a launched script file is followed`, () => {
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

test('launch-spellings-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});
