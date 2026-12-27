'use strict';

/**
 * Inline Python code: code that never touches a file still
 * executes the modules it imports. Measured first on
 * hidden_files/inline-interpreter-measure-2026-12-27/ (24
 * packages): JS inline code (`node -e "require('./ci/runner.js')"`)
 * already registers through the path-token scan, but every
 * Python shape — `python3 -c "import ci.runner"`, a
 * `shell: python` run block, a python heredoc,
 * `runpy.run_module` inside -c, `cd ci && python3 -c "import
 * runner"`, `PYTHONPATH=. python3 -c ...` — graded exactly
 * like the unreferenced control (4 findings, 2 SAFE), so a
 * --fix would delete live code.
 *
 * The reader follows Python's own resolution rules: for -c
 * and stdin the current directory is sys.path[0] (unless
 * -I / -P / PYTHONSAFEPATH removes it), PYTHONPATH entries
 * follow (ignored under -I and -E), a literal
 * sys.path.insert/append in the code adds its directory,
 * and os.chdir moves where relative entries resolve. A
 * dotted import registers the module file and every package
 * __init__.py on the way; `from pkg import name` registers
 * pkg/name.py when that submodule exists. Literal
 * importlib.import_module / __import__ / runpy calls and
 * exec of a literal string or file run too. Strings,
 * comments, TYPE_CHECKING and `if False:` blocks, a
 * relative import, a variable module name, an unknown flag
 * and a -c argument after the code register nothing. The
 * web analyzer does not read inline code.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'inline-python-entries');

const REGISTERED = {
  total: 1, grades: { REVIEW: 1 },
  entries: ['ci/__init__.py', 'ci/runner.py'],
};
const SRC_REGISTERED = {
  total: 1, grades: { REVIEW: 1 },
  entries: ['src/ci/__init__.py', 'src/ci/runner.py'],
};
const APP_REGISTERED = {
  total: 1, grades: { REVIEW: 1 },
  entries: ['app/ci/__init__.py', 'app/ci/runner.py'],
};
const UNREGISTERED = {
  total: 4, grades: { SAFE: 2, REVIEW: 2 },
  entries: ['ci/__init__.py'],
};
const SRC_UNREGISTERED = {
  total: 4, grades: { SAFE: 2, REVIEW: 2 },
  entries: ['src/ci/__init__.py'],
};

const PACKAGES = {};
for (const name of [
  'b-python-c-import', 'c-python-c-from', 'd-python-c-from-package',
  'e-shell-python', 'f-shell-python-custom', 'g-shell-python3-custom',
  'h-shell-python-defaults', 'i-heredoc', 'j-heredoc-dash',
  'k-heredoc-unquoted', 'q-cd-c', 's-runpy-module', 't-runpy-path',
  'u-importlib-module', 'v-dunder-import', 'w-exec-open',
  'x-exec-string', 'y-makefile', 'z-package-json', 'aa-justfile',
  'ab-gitlab', 'ac-dockerfile-run', 'ad-dockerfile-shell-python',
  'ae-azure-python-script', 'af-shell-script-file', 'ag-pwsh-step',
  'ah-cmd-step', 'ai-python-versioned', 'aj-py-launcher',
  'ak-combined-flags', 'al-attached-c', 'an-sudo-prefix',
  'at-try-import', 'av-composite-action', 'aw-uv-run', 'ay-echo-pipe',
  'az-herestring', 'ba-start-process-python-c',
  'bb-batch-start-python-c', 'bc-sh-c-python-c', 'bh-spec-from-file',
  'bi-stdin-file', 'bj-cat-pipe', 'bk-timeout-prefix',
]) PACKAGES[name] = { ...REGISTERED };
for (const name of [
  'm-pythonpath-env', 'n-pythonpath-export', 'o-syspath-insert-shell',
  'p-syspath-append-c', 'am-env-prefix', 'ap-safepath-pythonpath',
  'aq-python-m-pythonpath', 'bd-export-then-python',
  'be-fish-set-pythonpath', 'bf-pwsh-env-pythonpath',
  'bg-dockerfile-env-pythonpath',
]) PACKAGES[name] = { ...SRC_REGISTERED };
for (const name of [
  'l-heredoc-cd', 'r-working-directory', 'au-chdir',
  'ax-uv-run-directory',
]) PACKAGES[name] = { ...APP_REGISTERED };
for (const name of [
  'a-unreferenced', 'ca-echo-control', 'cb-shell-python-comment',
  'cc-shell-python-string', 'cd-isolated-control',
  'ce-safepath-control', 'cf-safepath-env-control',
  'cg-cat-heredoc-control', 'ci-c-arg-control', 'cj-help-control',
  'ck-unknown-module-control', 'cl-relative-import-control',
  'cm-variable-import-control', 'cp-type-checking-control',
  'cq-if-false-control', 'cr-unknown-flag-control',
  'ct-echo-command-control', 'cu-assignment-control',
]) PACKAGES[name] = { ...UNREGISTERED };
for (const name of [
  'cn-isolated-pythonpath-control', 'co-e-flag-pythonpath-control',
  'cs-pythonpath-wrong-dir-control',
]) PACKAGES[name] = { ...SRC_UNREGISTERED };
PACKAGES['ao-namespace-package'] = {
  total: 1, grades: { REVIEW: 1 }, entries: ['ci/runner.py'],
};
PACKAGES['ar-python-m-package'] = {
  total: 1, grades: { REVIEW: 1 },
  entries: ['ci/__init__.py', 'ci/__main__.py'],
};
PACKAGES['as-multiple-imports'] = {
  total: 1, grades: { REVIEW: 1 },
  entries: ['ci/__init__.py', 'ci/runner.py', 'ci/util.py'],
};
PACKAGES['ch-script-heredoc-data-control'] = {
  total: 4, grades: { SAFE: 2, REVIEW: 2 },
  entries: ['ci/__init__.py', 'ci/other.py'],
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`inline-python-entries ${pkg}: inline code registers its imports`, () => {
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

test('inline-python-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});
