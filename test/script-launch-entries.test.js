'use strict';

/**
 * Remaining script-launch spellings: a PowerShell encoded
 * command (base64 UTF-16LE), a batch `start` launch, and fish
 * script files. Each was measured first on
 * hidden_files/script-launch-measure-2026-12-27/ (20 packages):
 * every shape graded exactly like the unreferenced-script
 * control (4 findings, 2 SAFE / 2 REVIEW, no entry) — a code
 * file only the launched script runs graded file + symbol SAFE.
 *
 * An encoded command is decoded exactly (strict base64,
 * UTF-16LE) and scanned as PowerShell in a child process, so
 * a script it names follows and its Set-Location resolves its
 * own later commands; invalid base64 and a UTF-8 payload
 * register nothing. Batch `start` launches a batch file (or
 * an interpreter command) in a new process: /wait, /b, a
 * quoted title, /d <dir> and /affinity are read, a bare batch
 * name resolves in the current directory, and naming a .ps1
 * or .fish file only opens its file association, so those
 * register nothing. A fish script named by `fish ci/build.fish`,
 * a direct `./ci/build.fish`, a `shell: fish` step or
 * `source` inside fish is followed and parsed as fish:
 * comments and echo register nothing, `cd` moves the working
 * directory, (status dirname) and a variable set from it name
 * the script's directory, and `fish -n` (syntax check only)
 * executes nothing. An interpreter handed another language's
 * script (bash ci/build.fish, fish ci/build.sh) runs nothing
 * the reader credits. The web analyzer does not follow script
 * files.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'script-launch-entries');

const REGISTERED = {
  total: 1, grades: { REVIEW: 1 }, entries: ['ci/runner.js'],
};
const UNREGISTERED = {
  total: 4, grades: { SAFE: 2, REVIEW: 2 }, entries: [],
};
const CD_INSIDE = {
  total: 5, grades: { REVIEW: 3, SAFE: 2 }, entries: ['app/runner.js'],
};
const APP_CI = {
  total: 5, grades: { REVIEW: 3, SAFE: 2 }, entries: ['app/ci/runner.js'],
};
const NATIVE_IMAGE = {
  total: 6, grades: { SAFE: 3, REVIEW: 3 },
  entries: ['src/main/java/com/example/MyDto.java'],
};
const PYTHON = {
  total: 1, grades: { REVIEW: 1 }, entries: ['ci/runner.py'],
};

const PACKAGES = {
  'a-direct-control': { ...REGISTERED },
  'b-encoded-ps-file': { ...REGISTERED },
  'c-encoded-node': { ...REGISTERED },
  'd-encoded-colon': { ...REGISTERED },
  'e-encoded-short-flag': { ...REGISTERED },
  'f-encoded-working-directory': { ...APP_CI },
  'g-encoded-echo-control': { ...UNREGISTERED },
  'h-encoded-invalid-control': { ...UNREGISTERED },
  'i-encoded-utf8-control': { ...UNREGISTERED },
  'j-encoded-in-bat': { ...REGISTERED },
  'k-encoded-nested': { ...REGISTERED },
  'l-encoded-native-image': { ...NATIVE_IMAGE },
  'm-encoded-set-location': { ...CD_INSIDE },
  'n-start-bat': { ...REGISTERED },
  'o-start-wait': { ...REGISTERED },
  'p-start-title': { ...REGISTERED },
  'q-start-empty-title': { ...REGISTERED },
  'r-start-d-dir': { ...APP_CI },
  's-start-in-bat-bare-inner': { ...REGISTERED },
  't-start-pwsh': { ...REGISTERED },
  'u-start-cmd-c': { ...REGISTERED },
  'v-start-notepad-control': { ...UNREGISTERED },
  'w-start-echo-control': { ...UNREGISTERED },
  'x-start-ps1-control': { ...UNREGISTERED },
  'y-start-bare-bat': { ...REGISTERED },
  'z-start-package-json': { ...REGISTERED },
  'aa-start-in-powershell-control': { ...UNREGISTERED },
  'ab-start-missing-control': { ...UNREGISTERED },
  'ac-start-affinity': { ...REGISTERED },
  'ad-fish-file': { ...REGISTERED },
  'ae-fish-flags': { ...REGISTERED },
  'af-fish-direct-bash': { ...REGISTERED },
  'ag-fish-shell-step': { ...REGISTERED },
  'ah-fish-shell-custom': { ...REGISTERED },
  'ai-fish-command-script': { ...REGISTERED },
  'aj-fish-init-command': { ...REGISTERED },
  'ak-fish-source': { ...REGISTERED },
  'al-fish-nested': { ...REGISTERED },
  'am-fish-status-dirname': { ...REGISTERED },
  'an-fish-set-dir-var': { ...REGISTERED },
  'ao-fish-cd': { ...CD_INSIDE },
  'ap-fish-or': { ...REGISTERED },
  'aq-fish-comment-control': { ...UNREGISTERED },
  'ar-fish-echo-control': { ...UNREGISTERED },
  'as-fish-no-execute-control': { ...UNREGISTERED },
  'at-unreferenced-fish': { ...UNREGISTERED },
  'au-bash-fish-control': { ...UNREGISTERED },
  'av-fish-sh-control': { ...UNREGISTERED },
  'aw-dockerfile-fish-shell': { ...REGISTERED },
  'ax-fish-python': { ...PYTHON },
  'ay-fish-native-image': { ...NATIVE_IMAGE },
  'az-encoded-in-fish': { ...REGISTERED },
  'ba-start-fish-control': { ...UNREGISTERED },
  'bb-fish-bare-file': { ...REGISTERED },
  'bc-fish-extensionless-control': { ...UNREGISTERED },
  'bd-fish-cycle': { ...REGISTERED },
  'be-start-node': { ...REGISTERED },
  'bf-encoded-in-ps': { ...REGISTERED },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`script-launch-entries ${pkg}: a launched script file is followed`, () => {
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

test('script-launch-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});
