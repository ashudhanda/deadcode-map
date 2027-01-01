'use strict';

/**
 * PM2 ecosystem and nodemon entries: a process manager launches
 * its app script by path, so nothing imports it. Measured first
 * on an 18-package probe: every genuine shape graded REVIEW only
 * through the generic string mention, indistinguishable from a
 * control naming the file in a PM2 `name` or `env` value or a
 * nodemon `watch` list, and a deploy `post-deploy` command
 * graded false SAFE.
 *
 * PM2 reads ecosystem.config.js/.cjs/.mjs, ecosystem.json/.yml/
 * .yaml/.json5, or `apps`/`deploy` blocks embedded in
 * package.json. `apps[].script` registers as an entry, resolved
 * from the config directory and a literal app `cwd`; when the
 * script is a binary (`script: 'node'`, `interpreter: 'none'`)
 * `script + args` goes through the shell scan. Deploy lifecycle
 * commands (pre-setup, post-setup, pre-deploy,
 * pre-deploy-local, post-deploy) are shell commands. Nodemon
 * reads nodemon.json or package.json `nodemonConfig`: `exec`,
 * `events` and `execMap` commands run files by path, while
 * `watch`/`ignore` only select files. The JS config is read,
 * never executed: comments are blanked and only literal values
 * count. graph.js suppresses the ecosystem/nodemon config files
 * in the generic string-mention index so a name/env/watch
 * mention registers nothing; package.json is not suppressed, so
 * a mention there stays REVIEW, as with the hook configs. A
 * dead local inside an entry file still grades normally.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const { pm2TextEntries, nodemonEntries } = require('../src/discover');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'pm2-nodemon-entries');

const LIVE = { total: 0, grades: {} };
const CONTROL = { total: 3, grades: { SAFE: 2, REVIEW: 1 } };
const ECO = ['ecosystem.config.js', 'src/index.js', 'src/runner.js'];
const ECO_CONTROL = ['ecosystem.config.js', 'src/index.js'];
const PLAIN = ['src/index.js', 'src/runner.js'];

const PACKAGES = {
  'a-unreferenced': { ...CONTROL, entries: ['src/index.js'] },
  'b-pm2-js': { ...LIVE, entries: ECO },
  'c-pm2-cjs': {
    ...LIVE,
    entries: ['ecosystem.config.cjs', 'src/index.js', 'src/runner.js'],
  },
  'd-pm2-json': { ...LIVE, entries: PLAIN },
  'e-pm2-cwd': {
    ...LIVE,
    entries: ['app/runner.js', 'ecosystem.config.js', 'src/index.js'],
  },
  'f-pm2-py': {
    ...LIVE,
    entries: ['ecosystem.config.js', 'src/index.js', 'src/worker.py'],
  },
  'g-pm2-name-control': { ...CONTROL, entries: ECO_CONTROL },
  'h-pm2-env-control': { ...CONTROL, entries: ECO_CONTROL },
  'i-pm2-comment-control': { ...CONTROL, entries: ECO_CONTROL },
  'j-pm2-args': { ...LIVE, entries: ECO },
  'k-nodemon-exec': { ...LIVE, entries: PLAIN },
  'l-nodemon-pkg': { ...LIVE, entries: PLAIN },
  'm-nodemon-watch-control': { ...CONTROL, entries: ['src/index.js'] },
  'n-nodemon-events': { ...LIVE, entries: PLAIN },
  'o-pm2-nested': {
    ...LIVE,
    entries: ['app/ecosystem.config.js', 'app/src/runner.js', 'src/index.js'],
  },
  'p-nodemon-execmap': { ...LIVE, entries: PLAIN },
  'q-pm2-deploy': { ...LIVE, entries: ECO },
  'r-pm2-yaml': { ...LIVE, entries: PLAIN },
  's-pm2-package-apps': { ...LIVE, entries: PLAIN },
  't-pm2-constant': { ...LIVE, entries: ECO },
  'u-pm2-script-constant': { ...LIVE, entries: ECO },
  'v-pm2-extensionless': { ...LIVE, entries: ECO },
  'w-pm2-args-array': { ...LIVE, entries: PLAIN },
  'x-nodemon-cwd': { ...LIVE, entries: ['app/runner.js', 'src/index.js'] },
  'y-nodemon-ignore-control': { ...CONTROL, entries: ['src/index.js'] },
  'z-pm2-single-app-json': { ...LIVE, entries: PLAIN },
  'za-dead-local-in-entry': {
    total: 1, grades: { SAFE: 1 }, entries: ECO,
  },
  'zb-pm2-output-control': { ...CONTROL, entries: ECO_CONTROL },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`pm2-nodemon-entries ${pkg}: process config files are entries`, () => {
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

test('pm2-nodemon-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});

test('pm2-nodemon-entries: readers label what they register', () => {
  const dir = path.join(FIXTURE, 'b-pm2-js');
  const text = fs.readFileSync(path.join(dir, 'ecosystem.config.js'), 'utf8');
  assert.deepEqual(
    [...pm2TextEntries(dir, text, [
      path.join(dir, 'src', 'runner.js'),
    ]).values()],
    ['PM2 app script'],
    'an apps[].script registers with its label');
  const nodemonDir = path.join(FIXTURE, 'm-nodemon-watch-control');
  assert.deepEqual(
    [...nodemonEntries(nodemonDir, { watch: ['src/runner.js'] }).keys()],
    [],
    'a watch list registers nothing');
});
