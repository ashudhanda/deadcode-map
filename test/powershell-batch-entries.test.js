'use strict';

/**
 * PowerShell and batch script files named by a command surface:
 * the shell-script reader followed `bash ci/build.sh`, but the
 * Windows spellings of the same shape — `pwsh -File
 * ci/build.ps1`, a `shell: pwsh` step's `./ci/build.ps1`, an
 * Azure PowerShell task's filePath, `call ci\build.bat`, `cmd
 * /c ci\build.bat` — were never read, so a code file only the
 * script runs graded file + symbol SAFE and a native-image
 * invocation inside it recorded nothing. Measured first on
 * hidden_files/powershell-batch-measure-2026-12-27/ (35
 * packages): every shape graded exactly like the
 * unreferenced-script control (4 findings, 2 SAFE / 2 REVIEW,
 * no entry); only dot-sourcing registered, by accident of the
 * shell reader.
 *
 * Each followed file is parsed in its own language: PowerShell
 * comments, Write-Host and Get-Content register nothing, batch
 * rem / :: comments, echo and type register nothing, and
 * $PSScriptRoot / %~dp0 (and a variable assigned from them, and
 * Join-Path) name the script's own directory. Set-Location /
 * Push-Location / Pop-Location and cd /d move the working
 * directory; a dot-sourced or called script shares the session,
 * so its cd moves the caller, while a pwsh -File child
 * process's does not. A bare `build.ps1` is a PATH lookup and
 * follows nothing (PowerShell does not search the current
 * directory); a bare `build.bat` inside a batch file or after
 * `call` does run, cmd searches the current directory first.
 * An encoded command, a variable or a missing file is skipped,
 * not guessed, and a known shell does not execute another
 * language's script by path. The web analyzer does not follow
 * script files (web work is deprioritized; the divergence is a
 * missed entry there, never a false SAFE in the CLI).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'powershell-batch-entries');

// The runner registers and its import is live; only the planted
// dead export in util.js remains, at REVIEW.
const REGISTERED = {
  total: 1, grades: { REVIEW: 1 }, entries: ['ci/runner.js'],
};
// Nothing registers: runner + util grade exactly like the
// unreferenced-script control.
const UNREGISTERED = {
  total: 4, grades: { SAFE: 2, REVIEW: 2 }, entries: [],
};
// A cd inside the script: the app runner registers, the
// same-named root runner stays unregistered.
const CD_INSIDE = {
  total: 5, grades: { REVIEW: 3, SAFE: 2 }, entries: ['app/runner.js'],
};
// A native-image invocation inside the script records like one
// on the surface itself.
const NATIVE_IMAGE = {
  total: 6, grades: { SAFE: 3, REVIEW: 3 },
  entries: ['src/main/java/com/example/MyDto.java'],
};

const PACKAGES = {
  'a-direct-control': { ...REGISTERED },
  'b-pwsh-file': { ...REGISTERED },
  'c-powershell-flags': { ...REGISTERED },
  'd-pwsh-direct': { ...REGISTERED },
  'e-pwsh-call-op': { ...REGISTERED },
  'f-pwsh-dot-source': { ...REGISTERED },
  'g-pwsh-command': { ...REGISTERED },
  'h-azure-powershell-filepath': { ...REGISTERED },
  'i-azure-pwsh-step': { ...REGISTERED },
  'j-cmd-call': { ...REGISTERED },
  'k-cmd-direct': { ...REGISTERED },
  'l-cmd-slash-c': { ...REGISTERED },
  'm-batch-cmd-ext': { ...REGISTERED },
  'n-ps-scriptroot': { ...REGISTERED },
  'o-bat-dp0': { ...REGISTERED },
  'p-ps-nested': { ...REGISTERED },
  'q-bat-nested-call': { ...REGISTERED },
  'r-ps-set-location': { ...CD_INSIDE },
  's-bat-cd-d': { ...CD_INSIDE },
  // Controls: naming the file is not executing it.
  't-unreferenced-ps': { ...UNREGISTERED },
  'u-unreferenced-bat': { ...UNREGISTERED },
  'v-ps-echo-control': { ...UNREGISTERED },
  'w-bat-echo-control': { ...UNREGISTERED },
  'x-ps-comment-control': { ...UNREGISTERED },
  'y-bat-rem-control': { ...UNREGISTERED },
  'z-variable-control': { ...UNREGISTERED },
  'aa-missing-control': { ...UNREGISTERED },
  // A bare name is a PATH lookup, not this checkout.
  'ab-bare-ps-control': { ...UNREGISTERED },
  'ac-package-json-pwsh': { ...REGISTERED },
  'ad-jenkins-bat': { ...REGISTERED },
  'ae-jenkins-powershell': { ...REGISTERED },
  'af-dockerfile-powershell': { ...REGISTERED },
  'ag-native-image-in-ps': { ...NATIVE_IMAGE },
  'ah-import-module': { ...REGISTERED },
  'ai-azure-bash-filepath': { ...REGISTERED },
  'aj-pwsh-positional': { ...REGISTERED },
  // -WorkingDirectory starts the script in app/: its relative
  // commands resolve there, not at the root namesakes.
  'ak-pwsh-working-directory': {
    total: 5, grades: { REVIEW: 3, SAFE: 2 }, entries: ['app/ci/runner.js'],
  },
  'al-call-extensionless': { ...REGISTERED },
  'am-ps-extensionless': { ...REGISTERED },
  // cmd searches the current directory first for a batch file;
  // PowerShell does not search it for a .ps1.
  'an-bare-batch-in-batch': { ...REGISTERED },
  'ao-bare-ps-in-ps-control': { ...UNREGISTERED },
  'ap-cmd-no-slash-c-control': { ...UNREGISTERED },
  'aq-encoded-command-control': { ...UNREGISTERED },
  'ar-ps-get-content-control': { ...UNREGISTERED },
  'as-bat-type-control': { ...UNREGISTERED },
  'at-bat-set-control': { ...UNREGISTERED },
  'au-ps-assign-control': { ...UNREGISTERED },
  'av-push-pop-location': {
    total: 2, grades: { REVIEW: 2 },
    entries: ['app/runner.js', 'ci/runner.js'],
  },
  'aw-join-path': { ...REGISTERED },
  'ax-scriptroot-var': { ...REGISTERED },
  'ay-dp0-var': { ...REGISTERED },
  'az-backtick-continuation': { ...REGISTERED },
  'ba-caret-continuation': { ...REGISTERED },
  'bb-at-call': { ...REGISTERED },
  // A called / dot-sourced script shares the session: its cd
  // moves the caller's next command. A pwsh -File child
  // process's Set-Location does not.
  'bc-call-cd-moves-caller': { ...CD_INSIDE },
  'bd-dot-source-cd': { ...CD_INSIDE },
  'be-executed-cd-stays': {
    total: 2, grades: { REVIEW: 2 },
    entries: ['app/runner.js', 'runner.js'],
  },
  // Include cycle a.ps1 <-> b.ps1 terminates and still registers.
  'bf-ps-cycle': { ...REGISTERED },
  'bg-python-in-bat': {
    total: 1, grades: { REVIEW: 1 }, entries: ['ci/runner.py'],
  },
  'bh-workflow-defaults-shell': { ...REGISTERED },
  'bi-job-defaults-shell-cmd': { ...REGISTERED },
  'bj-composite-action-pwsh': { ...REGISTERED },
  'bk-appveyor-ps-cmd': { ...REGISTERED },
  'bl-dockerfile-cmd-shell': { ...REGISTERED },
  'bm-docker-entrypoint-powershell': { ...REGISTERED },
  'bn-makefile-pwsh': { ...REGISTERED },
  'bo-gitlab-cmd': { ...REGISTERED },
  'bp-azure-cmdline-script': { ...REGISTERED },
  'bq-ps-nested-bat': { ...REGISTERED },
  'br-bat-nested-ps': { ...REGISTERED },
  'bs-native-image-in-bat': { ...NATIVE_IMAGE },
  'bt-ps-variable-control': { ...UNREGISTERED },
  'bu-bare-bat-generic-control': { ...UNREGISTERED },
  'bv-import-module-flags': { ...REGISTERED },
  'bx-azure-powershell-arguments': { ...REGISTERED },
  'by-ps-scriptroot-nested': { ...REGISTERED },
  'bz-bat-dp0-nested': { ...REGISTERED },
  // A known shell does not execute another language's script
  // by path.
  'ca-bash-ps-direct-control': { ...UNREGISTERED },
  'cb-cmd-ps-direct-control': { ...UNREGISTERED },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`powershell-batch-entries ${pkg}: a named script file is followed`, () => {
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

test('powershell-batch-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});
