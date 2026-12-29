'use strict';

/**
 * The remaining shells and the PowerShell process launch:
 * Nushell, elvish and xonsh script files, and
 * Start-Process. Each was measured first on
 * hidden_files/alt-shell-measure-2026-12-27/ (20
 * packages): every shape graded exactly like the
 * unreferenced-script control (4 findings, 2 SAFE /
 * 2 REVIEW, no entry) — a code file only the launched
 * script runs graded file + symbol SAFE — while
 * `bash ci/build.nu` wrongly registered through the
 * generic shell reading.
 *
 * A script named by its interpreter (`nu ci/build.nu`,
 * `elvish ci/build.elv`, `xonsh ci/build.xsh`), a direct
 * `./ci/build.nu`, a `shell: nu` step or a Dockerfile
 * SHELL nu is followed and parsed in its own language:
 * comments and echo register nothing, `cd` moves the
 * working directory, and the script's own directory
 * ($env.FILE_PWD, (path:dir (src)[name]),
 * os.path.dirname(__file__)) names files beside it.
 * Nushell `source` / `source-env` / `use` resolve from
 * the containing file's directory, `run` runs a child
 * script, --config startup files load before the script
 * (unless -n), and --execute is ignored when a script
 * file follows it. Elvish -compileonly and xonsh -n /
 * check only check syntax; an elvish -rc file is not
 * evaluated by a script run, while xonsh --rc files
 * load before it. Start-Process (aliases saps, start)
 * reads -FilePath / -ArgumentList / -WorkingDirectory,
 * with abbreviated parameter names, and launches in a
 * child process; naming a .ps1 / .nu file only opens
 * its file association. An interpreter handed another
 * language's script (bash ci/build.nu, fish
 * ci/build.elv, nu ci/build.sh) registers nothing. The
 * web analyzer does not follow script files.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'alt-shell-entries');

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
const PYTHON = {
  total: 1, grades: { REVIEW: 1 }, entries: ['ci/runner.py'],
};

const PACKAGES = {
  'a-nu-file': { ...REGISTERED },
  'b-nu-flags': { ...REGISTERED },
  'c-nu-bare-file': { ...REGISTERED },
  'd-nu-commands-source': { ...REGISTERED },
  'e-nu-commands-eq': { ...REGISTERED },
  'f-nu-execute': { ...REGISTERED },
  'g-nu-execute-ignored-control': { ...UNREGISTERED },
  'h-nu-shell-step': { ...REGISTERED },
  'i-nu-shell-custom': { ...REGISTERED },
  'j-nu-direct-bash': { ...REGISTERED },
  'k-nu-source-nested': { ...REGISTERED },
  'l-nu-source-env': { ...REGISTERED },
  'm-nu-use-module': { ...REGISTERED },
  'n-nu-use-mod-dir': { ...REGISTERED },
  'o-nu-run': { ...REGISTERED },
  'p-nu-file-pwd': { ...REGISTERED },
  'q-nu-dir-var-join': { ...REGISTERED },
  'r-nu-cd': { ...CD_INSIDE },
  's-nu-comment-echo-control': { ...UNREGISTERED },
  't-nu-config-file': { ...REGISTERED },
  'u-nu-config-skipped-control': { ...UNREGISTERED },
  'v-nu-lsp-control': { ...UNREGISTERED },
  'w-bash-nu-control': { ...UNREGISTERED },
  'x-nu-sh-control': { ...UNREGISTERED },
  'y-nu-python': { ...PYTHON },
  'z-elvish-file': { ...REGISTERED },
  'aa-elvish-c': { ...REGISTERED },
  'ab-elvish-shell-step': { ...REGISTERED },
  'ac-elvish-shell-custom': { ...REGISTERED },
  'ad-elvish-direct-bash': { ...REGISTERED },
  'ae-elvish-use-relative': { ...REGISTERED },
  'af-elvish-src-dir': { ...REGISTERED },
  'ag-elvish-cd': { ...CD_INSIDE },
  'ah-elvish-compileonly-control': { ...UNREGISTERED },
  'ai-elvish-rc-control': { ...UNREGISTERED },
  'aj-elvish-echo-control': { ...UNREGISTERED },
  'ak-fish-elvish-control': { ...UNREGISTERED },
  'al-xonsh-file': { ...REGISTERED },
  'am-xonsh-c': { ...REGISTERED },
  'an-xonsh-shell-step': { ...REGISTERED },
  'ao-xonsh-direct-bash': { ...REGISTERED },
  'ap-xonsh-source': { ...REGISTERED },
  'aq-xonsh-source-foreign': { ...REGISTERED },
  'ar-xonsh-file-dir': { ...REGISTERED },
  'as-xonsh-cd': { ...CD_INSIDE },
  'at-xonsh-no-execute-control': { ...UNREGISTERED },
  'au-xonsh-rc': { ...REGISTERED },
  'av-xonsh-check-control': { ...UNREGISTERED },
  'aw-xonsh-echo-control': { ...UNREGISTERED },
  'ax-bash-xonsh-control': { ...UNREGISTERED },
  'ay-start-process-pwsh': { ...REGISTERED },
  'az-start-process-filepath': { ...REGISTERED },
  'ba-start-process-bat': { ...REGISTERED },
  'bb-start-alias-bat': { ...REGISTERED },
  'bc-saps-alias-pwsh': { ...REGISTERED },
  'bd-start-process-working-directory': { ...APP_CI },
  // The launched program runs in app/, so only the
  // app runner registers; the root runner the argument
  // string also names is mentioned, not run.
  'be-start-process-node-wd': {
    total: 3, grades: { REVIEW: 3 },
    entries: ['app/runner.js'],
  },
  'bf-start-process-ps1-control': { ...UNREGISTERED },
  'bg-start-process-nu-control': { ...UNREGISTERED },
  'bh-start-process-verb-print-control': { ...UNREGISTERED },
  'bi-start-process-in-bash-control': { ...UNREGISTERED },
  'bj-start-process-in-ps-script': { ...REGISTERED },
  'bk-start-process-abbreviated': { ...REGISTERED },
  'bl-nu-dockerfile-shell': { ...REGISTERED },
  'bm-unreferenced-nu': { ...UNREGISTERED },
  'bn-extensionless-nu-direct': { ...REGISTERED },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`alt-shell-entries ${pkg}: a launched script file is followed`, () => {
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

test('alt-shell-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});
