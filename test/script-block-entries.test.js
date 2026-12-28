'use strict';

/**
 * The remaining script-block spellings: PowerShell
 * call- / dot-sourced blocks (`& { ... }`, `. { ... }`),
 * ForEach-Object blocks (sequential and -Parallel),
 * the `foreach` statement block, and csh `eval`.
 * Each was measured first on
 * hidden_files/script-block-measure-2026-12-28/
 * (36 packages): every script-file shape graded
 * exactly like the unreferenced control (4 findings,
 * 2 SAFE / 2 REVIEW, no entry) — a code file only the
 * block runs graded file + symbol SAFE — while a
 * literal `node ci/runner.js` inside a block already
 * registered through the generic path-token scan,
 * with no regard for the surface or semantics
 * (`& { Write-Host node ci/runner.js }`, the same
 * ForEach-Object text in a bash step, and a csh
 * `eval "echo node ci/runner.js"` all wrongly
 * registered; a Set-Location / cd inside a block did
 * not move the caller).
 *
 * `& { ... }` runs in a child scope and `. { ... }`
 * in the current scope; the session location either
 * moves is the caller's. A bare block runs nothing;
 * a block stored in a variable runs where it is
 * invoked or handed over (script-block-surfaces). ForEach-Object
 * -Process / -Begin / -End / -RemainingScripts and
 * positional blocks run in this session; -Parallel
 * blocks run in separate runspaces from the caller's
 * working directory and cannot combine with the
 * sequential blocks or -MemberName. C shell eval
 * reads its arguments as csh input; its command
 * substitution is the backquote spelling only, so
 * `eval \`cat ci/build.csh\`` evaluates the file's
 * text and `eval "$(cat ci/build.csh)"` names no
 * file. A POSIX brace group runs in this shell, in
 * a subshell when backgrounded. The web analyzer
 * does not follow script files.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'script-block-entries');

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
  'a-call-block-ps1': { ...REG },
  'b-dot-block-ps1': { ...REG },
  'c-call-nospace': { ...REG },
  'd-dot-nospace': { ...REG },
  'e-call-block-node': { ...REG },
  'f-dot-block-node': { ...REG },
  'g-call-echo-control': { ...MENTIONED },
  'h-dot-echo-control': { ...MENTIONED },
  'i-call-multiline': { ...REG },
  'j-dot-multiline': { ...REG },
  'k-call-nested': { ...REG },
  'l-call-with-arg': { ...REG },
  'm-call-assignment': { ...REG },
  'n-call-assignment-echo-control': { ...MENTIONED },
  'o-call-after-semicolon': { ...REG },
  'p-call-pipelined': { ...REG },
  'q-call-cd-moves-caller': { total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'] },
  'r-dot-cd-moves-caller': { total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'] },
  's-call-in-ps-script': { ...REG },
  't-dot-in-ps-script': { ...REG },
  'u-call-variable-control': { ...REG },
  'v-dot-variable-control': { ...REG },
  'w-bare-block-control': { ...UNREG },
  'x-block-assignment-control': { ...UNREG },
  'y-call-script-path': { ...REG },
  'z-dot-script-path': { ...REG },
  'aa-call-python': { total: 4, grades: { SAFE: 2, REVIEW: 2 }, entries: ['ci/__init__.py', 'ci/runner.py'] },
  'ab-call-in-bash-brace-group': { ...REG },
  'ac-call-echo-in-bash-control': { ...MENTIONED },
  'ad-dot-block-in-bash-control': { ...MENTIONED },
  'ae-bash-brace-group-cd': { total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'] },
  'af-bash-background-brace-cd-not-move': { total: 2, grades: { REVIEW: 2 }, entries: ['app/ci/runner.js', 'ci/runner.js'] },
  'ag-foreach-pipe': { ...REG },
  'ah-foreach-parallel': { ...REG },
  'ai-percent-alias': { ...REG },
  'aj-percent-parallel': { ...REG },
  'ak-foreach-process': { ...REG },
  'al-foreach-begin': { ...REG },
  'am-foreach-end': { ...REG },
  'an-foreach-remaining': { ...REG },
  'ao-foreach-positional-two-blocks': { ...REG },
  'ap-foreach-multiline': { ...REG },
  'aq-parallel-multiline': { ...REG },
  'ar-parallel-throttle': { ...REG },
  'as-parallel-asjob': { ...REG },
  'at-parallel-new-runspace': { ...REG },
  'au-foreach-abbrev-process': { ...REG },
  'av-foreach-abbrev-parallel': { ...REG },
  'aw-foreach-echo-control': { ...MENTIONED },
  'ax-parallel-echo-control': { ...MENTIONED },
  'ay-foreach-cd-moves-caller': { total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'] },
  'az-parallel-cd-not-move-caller': { total: 2, grades: { REVIEW: 2 }, entries: ['app/ci/runner.js', 'ci/runner.js'] },
  'ba-foreach-statement': { ...REG },
  'bb-foreach-statement-multiline': { ...REG },
  'bc-foreach-statement-echo-control': { ...MENTIONED },
  'bd-foreach-statement-cd': { total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'] },
  'be-foreach-property-control': { ...UNREG },
  'bf-foreach-membername-block-control': { ...UNREG },
  'bg-parallel-plus-process-control': { ...UNREG },
  'bh-foreach-unknown-param-control': { ...UNREG },
  'bi-foreach-ambiguous-param-control': { ...UNREG },
  'bj-foreach-in-bash-control': { ...MENTIONED },
  'bk-percent-in-bash-control': { ...MENTIONED },
  'bl-foreach-variable-block-control': { ...REG },
  'bm-foreach-assignment': { ...REG },
  'bn-foreach-in-ps-script': { ...REG },
  'bo-parallel-python': { total: 4, grades: { SAFE: 2, REVIEW: 2 }, entries: ['ci/__init__.py', 'ci/runner.py'] },
  'bp-csh-eval-literal': { ...REG },
  'bq-csh-eval-unquoted': { ...REG },
  'br-csh-eval-single-quote': { ...REG },
  'bs-csh-eval-cat': { ...REG },
  'bt-tcsh-eval-cat': { ...REG },
  'bu-csh-eval-echo-control': { ...MENTIONED },
  'bv-csh-eval-variable-control': { ...UNREG },
  'bw-csh-eval-remote-control': { ...UNREG },
  'bx-csh-eval-dollar-paren-control': { ...UNREG },
  'by-csh-eval-wrong-ext-control': { ...UNREG },
  'bz-csh-eval-missing-control': { ...UNREG },
  'ca-csh-eval-cd-moves-caller': { total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'] },
  'cb-csh-eval-cat-cd': { total: 3, grades: { REVIEW: 3 }, entries: ['app/ci/runner.js'] },
  'cc-csh-eval-in-script': { ...REG },
  'cd-csh-eval-python': { total: 4, grades: { SAFE: 2, REVIEW: 2 }, entries: ['ci/__init__.py', 'ci/runner.py'] },
  'ce-eval-in-pwsh-control': { ...MENTIONED },
  'cf-unreferenced': { ...UNREG },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`script-block-entries ${pkg}: block code is followed`, () => {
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

test('script-block-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});
