'use strict';

/**
 * VS Code workspace entries: a file run only from
 * .vscode/tasks.json (a shell/process task command) or
 * .vscode/launch.json (a debug configuration's program,
 * module or mainClass) is an entry point. Measured first on
 * hidden_files/vscode-tasks-measure-2026-12-30/ (25
 * packages): nothing registered — every genuine shape graded
 * exactly like the unreferenced control (4 findings, 2 false
 * SAFE), because the .vscode directory was not even walked,
 * so a literal path there did not string-mention either and
 * a --fix would delete the live runner and the util only it
 * imports.
 *
 * Both files are JSONC (comments and trailing commas are
 * legal). A task's command plus args (an arg may be a
 * { value, quoting } object) runs from the workspace folder
 * holding the .vscode directory, or from options.cwd when
 * one is set, globally or per task; windows/linux/osx
 * properties override the base command/args/cwd on that OS,
 * so each platform variant is read as its own command line
 * (a file live on one OS is live). ${workspaceFolder} is
 * that workspace folder and ${input:id} resolves to its
 * declared default; editor-state variables (${file} and
 * friends) name no repo file. Every task in the file is
 * runnable, hidden and dependsOn-only ones included, so no
 * label graph is needed; a contributed task type (npm and
 * friends) runs no command of its own. A launch
 * configuration with request "launch" starts its program
 * (debugpy also accepts module, Java mainClass); an attach
 * configuration launches nothing. A path in a label, detail,
 * comment, env value, problemMatcher, settings file or
 * launch name is not a command and registers nothing; the
 * generic string-mention scan is suppressed for .vscode
 * JSON so those mentions do not also credit the file.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const { vscodeEntries } = require('../src/discover');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'vscode-entries');

const REG = {
  total: 1, grades: { REVIEW: 1 }, entries: ['ci/runner.js'],
};
const REGPY = {
  total: 1, grades: { REVIEW: 1 },
  entries: ['ci/__init__.py', 'ci/runner.py'],
};
const UNREG = {
  total: 4, grades: { SAFE: 2, REVIEW: 2 }, entries: [],
};
const UNREGPY = {
  total: 4, grades: { SAFE: 2, REVIEW: 2 },
  entries: ['ci/__init__.py'],
};

const PACKAGES = {
  'a-unreferenced-js': { ...UNREG },
  'aa-launch-module-cwd-src': {
    total: 1, grades: { REVIEW: 1 },
    entries: ['src/ci/__init__.py', 'src/ci/runner.py'],
  },
  'ab-launch-java-mainclass': {
    total: 1, grades: { REVIEW: 1 },
    entries: ['src/main/java/com/example/Main.java'],
  },
  'ac-launch-compound': { ...REG },
  'ad-launch-input-default': { ...REG },
  'af-task-relative-cwd': { ...REG },
  'ag-launch-program-missing-control': { ...UNREG },
  'ai-settings-control': { ...UNREG },
  'aj-task-type-absent': { ...REG },
  'an-task-workspacefolder-args': { ...REG },
  'aq-task-global-platform': { ...REG },
  'ar-task-problem-matcher-control': { ...UNREG },
  'au-task-workspaceroot': { ...REG },
  'b-unreferenced-py': { ...UNREGPY },
  'c-task-shell-string': { ...REG },
  'd-task-shell-args': { ...REG },
  'e-task-process-args': { ...REG },
  'f-task-python-m-args': { ...REGPY },
  'g-task-workspacefolder-script': { ...REG },
  'h-task-options-cwd': { ...REG },
  'i-task-windows-override': { ...REG },
  'j-task-hidden-dependson': { ...REG },
  'k-task-npm-script': { ...REG },
  'l-task-jsonc-comments': { ...REG },
  'm-task-input-default': { ...REG },
  'n-task-nested-vscode': { ...REG },
  'o-launch-node-program-wsf': { ...REG },
  'p-launch-node-program-rel': { ...REG },
  'q-launch-python-program': { ...REGPY },
  'r-launch-python-module': { ...REGPY },
  's-launch-prelaunch-task': { ...REG },
  't-task-args-object': { ...REG },
  'u-task-global-options-cwd': { ...REG },
  'v-task-linux-override': { ...REG },
  'w-task-platform-args-cwd': { ...REG },
  'x-task-input-no-default-control': { ...UNREG },
  'y-task-file-variable-control': { ...UNREG },
  'z1-task-label-control': { ...UNREG },
  'z2-task-detail-control': { ...UNREG },
  'z3-task-comment-control': { ...UNREG },
  'z4-task-env-control': { ...UNREG },
  'z5-launch-attach-program-control': { ...UNREG },
  'z6-launch-name-control': { ...UNREG },
  'z7-task-npm-command-control': { ...UNREG },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`vscode-entries ${pkg}: workspace command is followed`, () => {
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

test('vscode-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});

test('vscode-entries: reader keeps commands and mentions apart', () => {
  const dir = path.join(FIXTURE, 'z1-task-label-control');
  const text = fs.readFileSync(
    path.join(dir, '.vscode', 'tasks.json'), 'utf8');
  assert.deepEqual([...vscodeEntries(dir, dir, text, 'tasks')], [],
    'a label naming the runner registers nothing');
  const live = path.join(FIXTURE, 'c-task-shell-string');
  const liveText = fs.readFileSync(
    path.join(live, '.vscode', 'tasks.json'), 'utf8');
  assert.deepEqual(
    [...vscodeEntries(live, live, liveText, 'tasks')]
      .map((f) => path.relative(live, f).split(path.sep).join('/')),
    ['ci/runner.js']);
});
