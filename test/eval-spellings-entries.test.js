'use strict';

/**
 * The remaining in-session eval spellings: bash/fish
 * `eval` of file content, sourced process substitution,
 * and PowerShell Invoke-Command / Start-ThreadJob
 * script blocks. Each was measured first on
 * hidden_files/eval-spellings-measure-2026-12-27/
 * (30 packages): every file-content shape graded
 * exactly like the unreferenced control (4 findings,
 * 2 SAFE / 2 REVIEW, no entry) — a code file only the
 * evaluated text runs graded file + symbol SAFE —
 * while a literal code string naming a .js file
 * already registered through the generic path-token
 * scan, with no regard for the surface or semantics
 * (`eval "echo node ci/runner.js"`, the same
 * Invoke-Command / Start-ThreadJob text in a bash
 * step, and a Start-ThreadJob -WorkingDirectory,
 * a parameter the cmdlet does not have, all wrongly
 * registered; a `cd` inside eval / Invoke-Command
 * did not move the caller).
 *
 * Bash/sh/zsh eval evaluates a literal command or a
 * cat read of a file (`eval "$(cat ci/build.sh)"`,
 * the backtick and `$(<file)` spellings) in this
 * session, as does a sourced process substitution
 * (`source <(cat ci/build.sh)`, zsh `=(...)`); a
 * `bash <(...)` runs the same text in a child. Fish
 * eval takes `(cat ci/build.fish)` or
 * `"$(cat ci/build.fish)"`, its process substitution
 * is `source (cat ci/build.fish | psub)`, and
 * `cat ci/build.fish | source` reads stdin — fish has
 * no `<(...)` or backticks. Invoke-Command with no
 * remote target runs its script block locally (its
 * Set-Location moves the caller); -FilePath is
 * remoting-only and alone is a parameter-binding
 * error, as is any remote target or remoting-only
 * parameter. Start-ThreadJob runs a script block or
 * -FilePath script in a separate runspace from the
 * caller's directory, after an -InitializationScript;
 * it has no -WorkingDirectory or -LiteralPath. An
 * interpreter handed another language's script
 * registers nothing, whichever pair it is. The web
 * analyzer does not follow script files.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'eval-spellings-entries');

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
const PYTHON = {
  total: 1, grades: { REVIEW: 1 },
  entries: ['ci/__init__.py', 'ci/runner.py'],
};

const PACKAGES = {
  'a-bash-eval-cat': { ...REG },
  'b-bash-eval-backtick': { ...REG },
  'c-bash-eval-redirect-read': { ...REG },
  'd-bash-eval-unquoted-cat': { ...REG },
  'e-bash-eval-literal': { ...REG },
  'f-bash-eval-single-quote': { ...REG },
  'g-bash-eval-unquoted-literal': { ...REG },
  'h-bash-eval-echo-control': { ...MENTIONED },
  'i-bash-echo-eval-control': { ...UNREG },
  'j-bash-eval-variable-control': { ...UNREG },
  'k-bash-eval-remote-control': { ...UNREG },
  'l-bash-eval-wrong-ext-control': { ...UNREG },
  'm-bash-eval-missing-control': { ...UNREG },
  'n-bash-eval-in-script': { ...REG },
  'o-bash-eval-cd-moves-caller': { total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'] },
  'p-bash-eval-cat-cd': { total: 5, grades: { REVIEW: 3, SAFE: 2 }, entries: ['app/ci/runner.js'] },
  'q-bash-eval-python': { ...PYTHON },
  'r-bash-builtin-eval': { ...REG },
  's-bash-eval-extensionless': { ...REG },
  't-bash-eval-txt': { ...REG },
  'u-bash-eval-multiple-cat': { total: 5, grades: { REVIEW: 3, SAFE: 2 }, entries: ['app/ci/runner.js'] },
  'v-bash-eval-comment-control': { ...UNREG },
  'w-zsh-eval-cat': { ...REG },
  'x-sh-eval-cat': { ...REG },
  'y-bash-eval-in-pwsh-control': { ...MENTIONED },
  'z-bash-eval-cat-fish-control': { ...UNREG },
  'aa-bash-source-psub': { ...REG },
  'ab-bash-dot-psub': { ...REG },
  'ac-bash-source-psub-echo': { ...REG },
  'ad-bash-source-psub-remote-control': { ...UNREG },
  'ae-bash-source-psub-cd': { total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'] },
  'af-zsh-source-equals-psub': { ...REG },
  'ag-bash-interpreter-psub': { ...REG },
  'ah-bash-interpreter-psub-cd-not-move': {
    total: 2, grades: { REVIEW: 2 },
    entries: ['app/ci/runner.js', 'ci/runner.js'],
  },
  'ai-bash-source-psub-wrong-ext-control': { ...UNREG },
  'aj-bash-source-psub-missing-control': { ...UNREG },
  'ak-fish-eval-cat': { ...REG },
  'al-fish-eval-dollar-cat': { ...REG },
  'am-fish-eval-literal': { ...REG },
  'an-fish-eval-single-quote': { ...REG },
  'ao-fish-eval-echo-control': { ...MENTIONED },
  'ap-fish-eval-variable-control': { ...UNREG },
  'aq-fish-eval-remote-control': { ...UNREG },
  'ar-fish-eval-wrong-ext-control': { ...UNREG },
  'as-fish-source-psub': { ...REG },
  'at-fish-pipe-source': { ...REG },
  'au-fish-source-bash-psub-control': { ...UNREG },
  'av-fish-eval-backtick-control': { ...UNREG },
  'aw-fish-eval-cd-moves-caller': { total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'] },
  'ax-fish-eval-in-script': { ...REG },
  'ay-fish-source-psub-echo': { ...REG },
  'az-fish-eval-string-collect': { ...REG },
  'ba-invoke-command-scriptblock': { ...REG },
  'bb-invoke-command-positional': { ...REG },
  'bc-icm-alias': { ...REG },
  'bd-invoke-command-abbreviated': { ...REG },
  'be-invoke-command-nonewscope': { ...REG },
  'bf-invoke-command-argumentlist': { ...REG },
  'bg-invoke-command-multiline': { ...REG },
  'bh-invoke-command-multi-statement': { total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'] },
  'bi-invoke-command-cd-moves-caller': { total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'] },
  'bj-invoke-command-echo-control': { ...MENTIONED },
  'bk-invoke-command-variable-control': { ...UNREG },
  'bl-invoke-command-filepath-alone-control': { ...UNREG },
  'bm-invoke-command-computername-control': { ...UNREG },
  'bn-invoke-command-session-control': { ...UNREG },
  'bo-invoke-command-connectionuri-control': { ...UNREG },
  'bp-invoke-command-vmname-control': { ...UNREG },
  'bq-invoke-command-hostname-control': { ...UNREG },
  'br-invoke-command-positional-computer-control': { ...UNREG },
  'bs-invoke-command-in-bash-control': { ...MENTIONED },
  'bt-invoke-command-in-ps-script': { ...REG },
  'bu-invoke-command-ambiguous-param-control': { ...UNREG },
  'bv-invoke-command-asjob-control': { ...UNREG },
  'bw-invoke-command-containerid-control': { ...UNREG },
  'bx-invoke-command-python': { ...PYTHON },
  'by-threadjob-scriptblock': { ...REG },
  'bz-threadjob-positional-block': { ...REG },
  'ca-threadjob-filepath': { ...REG },
  'cb-threadjob-positional-filepath': { ...REG },
  'cc-threadjob-abbreviated': { ...REG },
  'cd-threadjob-abbreviated-filepath': { ...REG },
  'ce-threadjob-name-throttle': { ...REG },
  'cf-threadjob-initialization': { total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'] },
  'cg-threadjob-multiline': { ...REG },
  'ch-threadjob-multi-statement': { total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'] },
  'ci-threadjob-cd-not-move-caller': {
    total: 2, grades: { REVIEW: 2 },
    entries: ['app/ci/runner.js', 'ci/runner.js'],
  },
  'cj-threadjob-echo-control': { ...MENTIONED },
  'ck-threadjob-variable-control': { ...UNREG },
  'cl-threadjob-workingdirectory-control': { total: 4, grades: { REVIEW: 4 }, entries: [] },
  'cm-threadjob-literalpath-control': { ...UNREG },
  'cn-threadjob-in-bash-control': { ...MENTIONED },
  'co-threadjob-missing-control': { ...UNREG },
  'cp-threadjob-wrong-ext-control': { ...UNREG },
  'cq-threadjob-in-ps-script': { ...REG },
  'cr-threadjob-ambiguous-param-control': { ...UNREG },
  'cs-threadjob-initialization-filepath': { total: 5, grades: { REVIEW: 3, SAFE: 2 }, entries: ['app/ci/runner.js'] },
  'ct-unreferenced': { ...UNREG },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`eval-spellings-entries ${pkg}: evaluated code is followed`, () => {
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

test('eval-spellings-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});
