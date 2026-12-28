'use strict';

/**
 * pre-commit config and hook-manifest entries: a file run only
 * as a `repo: local` hook in .pre-commit-config.yaml, or named
 * by a hook repo's .pre-commit-hooks.yaml manifest, is an entry
 * point. Measured first on
 * hidden_files/pre-commit-measure-2026-12-28/ (23 packages):
 * no shape registered an entry — a literal path in the YAML
 * only reached REVIEW through the string-mention net, and
 * `entry: python -m ci.runner`, a `language: script` shell
 * script, a `pre-commit hazmat cd` prefix and an args-list
 * path all graded exactly like the unreferenced control
 * (4 findings, 2 SAFE / 2 REVIEW, no entry), so a --fix would
 * delete the live runner and the util only it imports.
 *
 * Only `repo: local` hooks run code from this checkout; a hook
 * under a remote repo URL runs the other repo's manifest. For
 * the command languages (system / unsupported, and python /
 * node whose entry can still name a repo file) entry plus
 * args form one command line run from the repo root, read by
 * the shared shell scan. For script / unsupported_script the
 * entry is a path relative to the hook repository root,
 * followed as a script file. A `pre-commit hazmat cd <dir>
 * <cmd> --` prefix cds before running. Every other language
 * registers nothing: a pygrep entry is a regex, a fail entry
 * is the printed message, a docker / docker_image entry names
 * an image or entrypoint inside a container, and the
 * remaining languages run a console script from an installed
 * environment. A path in a hook name, id, description, files
 * / exclude pattern or a YAML comment registers nothing, and
 * the generic string-mention scan is suppressed for these
 * files so those mentions do not also credit the file. Only
 * the repo-root config counts; a manifest may sit anywhere
 * and resolves from its own directory. Anchors, aliases,
 * merge keys and flow mappings are not read, and the web
 * analyzer does not read these files.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const { preCommitEntries, parsePreCommitHooks } = require('../src/discover');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'pre-commit-entries');

const REG = {
  total: 1, grades: { REVIEW: 1 }, entries: ['ci/runner.js'],
};
const REGPY = {
  total: 1, grades: { REVIEW: 1 },
  entries: ['ci/__init__.py', 'ci/runner.py'],
};
const APP = {
  total: 1, grades: { REVIEW: 1 }, entries: ['app/ci/runner.js'],
};
const UNREG = {
  total: 4, grades: { SAFE: 2, REVIEW: 2 }, entries: [],
};
const UNREGPY = {
  total: 4, grades: { SAFE: 2, REVIEW: 2 },
  entries: ['ci/__init__.py'],
};

const PACKAGES = {
  'a-local-system-node': { ...REG },
  'b-local-unsupported-python': { ...REGPY },
  'c-local-system-python-m': { ...REGPY },
  'd-local-python-m-args': { ...REGPY },
  'e-local-python-entry-file': { ...REGPY },
  'f-local-node-entry-file': { ...REG },
  'g-local-node-flags': { ...REG },
  'h-local-args-flow': { ...REG },
  'i-local-args-block': { ...REG },
  'j-local-args-with-flag': { ...REG },
  'k-quoted-entry-single': { ...REG },
  'l-quoted-entry-double': { ...REG },
  'm-config-yml': { ...REG },
  'n-local-script-sh': { ...REG },
  'o-local-script-bare-sh': { ...REG },
  'p-local-unsupported-script-js': { ...REG },
  'q-local-unsupported-script-py': { ...REGPY },
  'r-local-script-args': { ...REG },
  's-local-system-shell-script': { ...REG },
  't-local-hazmat-cd': { ...REG },
  'u-local-hazmat-cd-python': { ...REGPY },
  'v-local-hazmat-args': { ...REG },
  'w-manifest-system-python': { ...REGPY },
  'x-manifest-node': { ...REG },
  'y-manifest-script-sh': { ...REG },
  'z-manifest-unsupported-script-py': { ...REGPY },
  'aa-manifest-python-m': { ...REGPY },
  'ab-manifest-args-flow': { ...REG },
  'ac-manifest-hazmat-cd': { ...REG },
  'ad-manifest-yml': { ...REG },
  'ae-two-hooks': { ...REG },
  'af-two-repos': { ...REG },
  'ag-hooks-before-repo': { ...REG },
  'ah-keys-reordered': { ...REG },
  'ai-indent-style': { ...REG },
  'aj-stages-manual': { ...REG },
  'ak-additional-dependencies': { ...REGPY },
  'al-top-level-keys': { ...REG },
  'am-nested-manifest': { ...APP },
  'an-local-system-direct-js': { ...REG },
  'ao-local-python-m-flag': { ...REGPY },
  'ap-manifest-script-js': { ...REG },
  'aq-entry-trailing-comment': { ...REG },
  'ar-repo-local-quoted': { ...REG },
  'as-language-quoted': { ...REG },
  'at-args-quoted-flow': { ...REG },
  'au-args-block-quoted': { ...REG },
  'av-entry-block-scalar': { ...REG },
  'aw-second-hook-registers': { ...REG },
  'ax-types-and-exclude': { ...REG },
  'ay-default-stages': { ...REG },
  'ba-unreferenced-js': { ...UNREG },
  'bb-unreferenced-py': { ...UNREGPY },
  'bc-pygrep-control': { ...UNREGPY },
  'bd-fail-control': { ...UNREG },
  'be-remote-repo-control': { ...UNREG },
  'bf-name-only-control': { ...UNREG },
  'bg-files-pattern-control': { ...UNREG },
  'bh-comment-control': { ...UNREG },
  'bi-echo-entry-control': { ...UNREG },
  'bj-echo-args-control': { ...UNREG },
  'bk-bare-name-control': { ...UNREG },
  'bl-id-only-control': { ...UNREG },
  'bm-description-control': { ...UNREG },
  'bn-exclude-pattern-control': { ...UNREG },
  'bo-description-block-control': { ...UNREG },
  'bp-docker-control': { ...UNREG },
  'bq-docker-image-control': { ...UNREG },
  'br-other-language-control': { ...UNREG },
  'bs-manifest-pygrep-control': { ...UNREGPY },
  'bt-manifest-fail-control': { ...UNREG },
  'bu-manifest-name-control': { ...UNREG },
  'bv-manifest-comment-control': { ...UNREG },
  'bw-nested-config-control': { ...UNREG },
  'bx-missing-language-control': { ...UNREG },
  'by-missing-entry-control': { ...UNREG },
  'bz-args-scalar-control': { ...UNREG },
  'ca-remote-and-local-echo-control': { ...UNREG },
  'cb-script-missing-file-control': { ...UNREG },
  'cc-entry-missing-file-control': { ...UNREG },
  'cd-hazmat-wrong-dir-control': { ...UNREG },
  'ce-hazmat-echo-control': { ...UNREG },
  'cf-args-under-remote-control': { ...UNREG },
  'cg-console-script-control': { ...UNREGPY },
  'ch-entry-url-control': { ...UNREG },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`pre-commit-entries ${pkg}: hook entry is followed`, () => {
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

test('pre-commit-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});

test('pre-commit-entries: parser keeps repos and hooks apart', () => {
  const text = fs.readFileSync(
    path.join(FIXTURE, 'ca-remote-and-local-echo-control', '.pre-commit-config.yaml'),
    'utf8');
  const repos = parsePreCommitHooks(text, false);
  assert.deepEqual(repos.map((r) => r.repo),
    ['https://github.com/example/hooks', 'local']);
  assert.deepEqual(repos.map((r) => r.hooks.map((h) => h.entry)),
    [['node ci/runner.js'], ['echo hi']]);
  const dir = path.join(FIXTURE, 'ca-remote-and-local-echo-control');
  assert.deepEqual([...preCommitEntries(dir, text, false)], [],
    'the remote entry registers nothing here');
});
