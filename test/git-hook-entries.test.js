'use strict';

/**
 * Git-hook runner entries: husky, lefthook, lint-staged,
simple-git-hooks, nano-staged and yorkie name
 * shell commands a git hook executes by path, and nothing
 * imports the files those commands run. Measured first
 * (hidden_files/git-hook-measure-2026-12-29/, 13 packages): a
 * runner named only by .husky/pre-commit, a lefthook scripts
 * job or a lint-staged JS config graded exactly like the
 * unreferenced control (4 findings, 2 false SAFE — the .husky
 * and .lefthook directories were not even walked), and a runner
 * named by lefthook.yml, a .lintstagedrc or package.json only
 * reached REVIEW through the string-mention net, so a --fix
 * would delete the live hook runner and the util only it
 * imports.
 *
 * Husky hooks are shell scripts at .husky/<hook-name> run from
 * the repository root (a nested .husky cds into its package);
 * legacy husky read package.json `husky.hooks`, .huskyrc* and
 * husky.config.js. Lefthook reads its config at the root only
 * (lefthook.yml and the .yaml/.toml/.json/.jsonc, dotfile,
 * .config/ and lefthook-local spellings): commands and jobs
 * carry `run:`, `files:` and skip/only `run:` probes, scripts
 * live under <source_dir>/<hook>/, `root:` moves the working
 * directory, `extends:` files are followed, and `skip: true`
 * disables a hook or job outright. lint-staged reads the
 * package.json object, .lintstagedrc in JSON or YAML, and JS
 * configs whose command strings (including function returns)
 * are read without executing the module.
 *
 * Only command values register: a glob, a hook or command name,
 * an env value, a comment, an echo segment, a remote lefthook
 * config, a nested lefthook.yml and an unknown hook name all
 * register nothing, and the generic string-mention scan is
 * suppressed for these config files so those mentions do not
 * also credit the file. package.json is not suppressed, so an
 * echo or glob mention there still reaches REVIEW.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const { lefthookEntries, parseSimpleYaml } = require('../src/discover');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'git-hook-entries');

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
const MENTION = {
  total: 2, grades: { REVIEW: 2 }, entries: [],
};
const regWith = (config) => ({
  total: 1, grades: { REVIEW: 1 }, entries: ['ci/runner.js', config],
});
const unregWith = (config) => ({
  total: 4, grades: { SAFE: 2, REVIEW: 2 }, entries: [config],
});

const PACKAGES = {
  'a-husky-pre-commit': { ...REG },
  'b-husky-pre-push': { ...REGPY },
  'c-husky-commit-msg': { ...REG },
  'd-husky-nested-cd': { ...APP },
  'e-husky-v8-header': { ...REG },
  'f-husky-two-hooks': { ...REG },
  'g-husky-lint-staged': { ...REG },
  'h-husky-pkg-hooks': { ...REG },
  'i-huskyrc-json': { ...REG },
  'j-huskyrc-yaml': { ...REG },
  'k-huskyrc-extensionless': { ...REG },
  'l-huskyrc-js': regWith('.huskyrc.js'),
  'm-husky-config-js': regWith('husky.config.js'),
  'n-husky-pkg-subdir': { ...APP },
  'o-lefthook-commands': { ...REG },
  'p-lefthook-jobs': { ...REG },
  'q-lefthook-jobs-group': { ...REG },
  'r-lefthook-script': { ...REG },
  's-lefthook-script-js': {
    total: 1, grades: { REVIEW: 1 },
    entries: ['.lefthook/pre-commit/check.js'],
  },
  't-lefthook-root': { ...APP },
  'u-lefthook-files': { ...REG },
  'v-lefthook-skip-run': { ...REG },
  'w-lefthook-only-run': { ...REG },
  'x-lefthook-toml': { ...REG },
  'y-lefthook-json': { ...REG },
  'z-lefthook-jsonc': { ...REG },
  'aa-lefthook-dotfile': { ...REG },
  'ab-lefthook-config-dir': { ...REG },
  'ac-lefthook-local': { ...REG },
  'ad-lefthook-extends': { ...REG },
  'ae-lefthook-source-dir': { ...REG },
  'af-lefthook-block-run': { ...REG },
  'ag-lefthook-script-args': { ...REG },
  'ah-lefthook-custom-hook': { ...REG },
  'ai-lefthook-python': { ...REGPY },
  'aj-lintstaged-pkg': { ...REG },
  'ak-lintstaged-pkg-array': { ...REG },
  'al-lintstaged-rc-json': { ...REG },
  'am-lintstaged-rc-yaml': { ...REG },
  'an-lintstaged-rc-yml': { ...REG },
  'ao-lintstaged-rc-ext-json': { ...REG },
  'ap-lintstaged-rc-ext-yaml': { ...REG },
  'aq-lintstaged-js': regWith('lint-staged.config.js'),
  'ar-lintstaged-js-array': regWith('lint-staged.config.js'),
  'as-lintstaged-js-function': regWith('lint-staged.config.js'),
  'at-lintstaged-js-export-fn': regWith('lint-staged.config.js'),
  'au-lintstaged-cjs': regWith('.lintstagedrc.cjs'),
  'av-lintstaged-mjs': regWith('lint-staged.config.mjs'),
  'aw-lintstaged-subdir': { ...APP },
  'ax-lintstaged-advanced': { ...REG },
  'ay-lintstaged-concat': regWith('lint-staged.config.js'),
  'az-lintstaged-python': { ...REGPY },
  'ba-unreferenced': { ...UNREG },
  'bb-husky-echo': { ...UNREG },
  'bc-husky-comment': { ...UNREG },
  'bd-husky-sh-suffix': { ...UNREG },
  'be-husky-unknown-hook': { ...UNREG },
  'bf-husky-underscore': { ...UNREG },
  'bg-huskyrc-unknown-hook': { ...UNREG },
  'bh-lefthook-glob-only': { ...UNREG },
  'bi-lefthook-name-only': { ...UNREG },
  'bj-lefthook-env-only': { ...UNREG },
  'bk-lefthook-comment': { ...UNREG },
  'bl-lefthook-nested': { ...UNREG },
  'bm-lefthook-remotes': { ...UNREG },
  'bn-lefthook-echo': { ...UNREG },
  'bo-lefthook-script-missing': { ...UNREG },
  'bp-lintstaged-glob-only': { ...UNREG },
  'bq-lintstaged-echo-js': unregWith('lint-staged.config.js'),
  'br-lintstaged-comment-js': unregWith('lint-staged.config.js'),
  'bs-husky-pkg-echo': { ...MENTION },
  'bt-lintstaged-pkg-glob': { ...MENTION },
  'bu-lefthook-extends-missing': { ...UNREG },
  'bv-husky-config-js-echo': unregWith('husky.config.js'),
  'bw-lefthook-hook-skip-true': { ...UNREG },
  'bx-lefthook-job-skip-true': { ...UNREG },
  'by-sgh-pkg': { ...REG },
  'bz-sgh-pkg-py': { ...REGPY },
  'ca-sgh-dot-js': regWith('.simple-git-hooks.js'),
  'cb-sgh-mjs': regWith('simple-git-hooks.mjs'),
  'cc-sgh-cjs': regWith('.simple-git-hooks.cjs'),
  'cd-sgh-json': { ...REG },
  'ce-sgh-json-nodot': { ...REG },
  'cf-sgh-pre-receive': { ...REG },
  'cg-sgh-subdir': { ...APP },
  'ch-nano-pkg': { ...REG },
  'ci-nano-pkg-array': { ...REG },
  'cj-nano-pkg-py': { ...REGPY },
  'ck-nano-dot-js': regWith('.nano-staged.js'),
  'cl-nano-cjs': regWith('nano-staged.cjs'),
  'cm-nano-mjs': regWith('.nano-staged.mjs'),
  'cn-nano-json': { ...REG },
  'co-nano-rc': { ...REG },
  'cp-nano-subdir': { ...APP },
  'cq-yorkie-pkg': { ...REG },
  'cr-yorkie-py': { ...REGPY },
  'cs-yorkie-pre-receive': { ...REG },
  'ct-husky-pre-receive': { ...REG },
  'cu-sgh-unknown': { ...MENTION },
  'cv-sgh-echo': { ...MENTION },
  'cw-sgh-preserve-unused': { ...MENTION },
  'cx-sgh-echo-js': unregWith('.simple-git-hooks.js'),
  'cy-sgh-comment-js': unregWith('.simple-git-hooks.js'),
  'cz-nano-glob-only': { ...UNREG },
  'da-nano-echo-js': unregWith('.nano-staged.js'),
  'db-nano-pkg-glob': { ...MENTION },
  'dc-yorkie-unknown': { ...MENTION },
  'dd-yorkie-echo': { ...MENTION },
  'de-sgh-json-unknown': { ...UNREG },
  'df-nano-rc-glob': { ...UNREG },
  'dg-nano-js-function': regWith('.nano-staged.js'),
  'dh-ghooks-pkg': { ...REG },
  'di-ghooks-shell': { ...REG },
  'dj-ghooks-nested-cd': { ...APP },
  'dk-ghooks-nested-root': { ...MENTION },
  'dl-ghooks-unknown': { ...MENTION },
  'dm-ghooks-echo': { ...MENTION },
  'dn-precommit-array': { ...REG },
  'do-precommit-object-py': { ...REGPY },
  'dp-precommit-json-template': { ...UNREG },
  'dq-ghooks-opt': { ...REG },
  'dr-ghooks-update': { ...REG },
  'ds-precommit-named-path': { ...MENTION },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`git-hook-entries ${pkg}: hook command is followed`, () => {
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

test('git-hook-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});

test('git-hook-entries: lefthook reader keeps globs and env apart from run', () => {
  const dir = path.join(FIXTURE, 'bh-lefthook-glob-only');
  const config = parseSimpleYaml(
    fs.readFileSync(path.join(dir, 'lefthook.yml'), 'utf8'));
  assert.equal(
    config['pre-commit'].commands.check.glob, 'ci/runner.js');
  assert.deepEqual([...lefthookEntries(dir, config)], [],
    'a glob naming the runner registers nothing');
});
