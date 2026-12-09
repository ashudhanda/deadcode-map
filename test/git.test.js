'use strict';

/** Git evidence tests: a single-commit history is vacuous and must report
 * age as unavailable, while a real multi-commit history keeps real ages.
 * (Batch 40 — umami issue 3 / NestJS issue 3: shallow-clone git age.) */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'bin', 'deadcode-map.js');
const { gitInfo, isGitRepo } = require('../src/git');

function makeRepo(files, commits) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-git-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test']);
  for (const [i, commit] of commits.entries()) {
    for (const [name, content] of Object.entries(commit.files)) {
      fs.writeFileSync(path.join(dir, name), content);
    }
    execFileSync('git', ['-C', dir, 'add', '-A']);
    const env = { ...process.env };
    if (commit.date) {
      env.GIT_AUTHOR_DATE = commit.date;
      env.GIT_COMMITTER_DATE = commit.date;
    }
    execFileSync('git', ['-C', dir, 'commit', '-qm', `commit ${i + 1}`], { env });
  }
  return dir;
}

const APP = {
  'index.js': "function live() { return 1; }\nfunction dead() { return 2; }\nmodule.exports = { live };\n",
  'entry.js': "const { live } = require('./index');\nconsole.log(live());\n",
};

function makeEmptyRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-git-empty-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  for (const [name, content] of Object.entries(files || {})) {
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

// Capture anything written to process.stderr while fn runs (synchronous).
function captureStderr(fn) {
  const orig = process.stderr.write;
  let out = '';
  process.stderr.write = (chunk, ...rest) => { out += String(chunk); return true; };
  try {
    fn();
  } finally {
    process.stderr.write = orig;
  }
  return out;
}

test('git: a zero-commit repo reports no history and prints nothing to stderr', () => {
  const dir = makeEmptyRepo(APP);
  assert.equal(isGitRepo(dir), true);
  let result;
  const leaked = captureStderr(() => {
    result = gitInfo(dir, [path.join(dir, 'index.js'), path.join(dir, 'entry.js')]);
  });
  assert.equal(leaked, '', 'git rev-list / git log must not leak fatal lines to stderr');
  assert.equal(result.isRepo, true);
  assert.equal(result.info.size, 0, 'no commits means no per-file git info');
});

test('CLI: scanning a zero-commit repo prints nothing to stderr', () => {
  const dir = makeEmptyRepo(APP);
  const r = spawnSync(process.execPath, [BIN, dir, '--json', '-', '--no-cache'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '', 'a fresh git init must scan silently');
  const report = JSON.parse(r.stdout);
  const dead = report.findings.find((f) => f.symbol === 'dead');
  assert.ok(dead, 'dead symbol must be found');
  assert.equal(dead.grade, 'SAFE', 'grade must not change: git is evidence only');
  assert.equal(dead.evidence.gitAgeDays, null);
  assert.equal(dead.evidence.gitCommits, null);
  assert.equal(dead.evidence.gitLastCommit, null);
});

test('CLI: --diff on a zero-commit repo fails with one clean error, no raw git fatal lines', () => {
  const dir = makeEmptyRepo(APP);
  const r = spawnSync(process.execPath, [BIN, dir, '--diff', 'HEAD', '--json', '-', '--no-cache'], { encoding: 'utf8' });
  assert.equal(r.status, 1, r.stderr);
  assert.ok(r.stderr.includes('--diff failed for ref "HEAD"'), 'the CLI error itself must still explain the failure');
  assert.ok(!r.stderr.includes('your current branch'), 'the git log leak must be gone');
  assert.ok(!r.stderr.includes('Not a valid object name HEAD'), 'the merge-base leak must be gone');
  const fatalCount = (r.stderr.match(/fatal: ambiguous argument 'HEAD'/g) || []).length;
  assert.equal(fatalCount, 1, 'the ambiguous-HEAD text survives only once, inside the CLI error message');
});

test('git: a non-repo reports isRepo false with no per-file info', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-git-plain-'));
  fs.writeFileSync(path.join(dir, 'a.js'), 'module.exports = 1;\n');
  assert.equal(isGitRepo(dir), false);
  const { isRepo, info } = gitInfo(dir, [path.join(dir, 'a.js')]);
  assert.equal(isRepo, false);
  assert.equal(info.size, 0);
});

test('git: a single-commit history reports age as unavailable', () => {
  const dir = makeRepo(APP, [{ files: APP }]);
  assert.equal(isGitRepo(dir), true);
  const { isRepo, info } = gitInfo(dir, [path.join(dir, 'index.js'), path.join(dir, 'entry.js')]);
  assert.equal(isRepo, true);
  assert.equal(info.size, 0, 'one commit touches every file, so no file has a real age');
});

test('git: a two-commit history keeps real per-file ages', () => {
  const dir = makeRepo(APP, [
    { files: APP, date: '2026-11-01T10:00:00' },
    { files: { 'entry.js': APP['entry.js'] + '// v2\n' } },
  ]);
  const { isRepo, info } = gitInfo(dir, [path.join(dir, 'index.js'), path.join(dir, 'entry.js')]);
  assert.equal(isRepo, true);
  const index = info.get(path.resolve(dir, 'index.js'));
  const entry = info.get(path.resolve(dir, 'entry.js'));
  assert.ok(index, 'index.js must have git info');
  assert.ok(entry, 'entry.js must have git info');
  assert.equal(index.commits, 1, 'index.js was touched in one commit');
  assert.equal(entry.commits, 2, 'entry.js was touched in both commits');
  assert.ok(index.ageDays > 0, 'index.js was last touched weeks ago');
  assert.equal(index.lastCommit, '2026-11-01');
  assert.equal(entry.ageDays, 0, 'entry.js was touched in the latest commit');
});

test('CLI: findings in a single-commit repo carry null git evidence', () => {
  const dir = makeRepo(APP, [{ files: APP }]);
  const r = spawnSync(process.execPath, [BIN, dir, '--json', '-', '--no-cache'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const report = JSON.parse(r.stdout);
  const dead = report.findings.find((f) => f.symbol === 'dead');
  assert.ok(dead, 'dead symbol must be found');
  assert.equal(dead.grade, 'SAFE', 'grade must not change: git is evidence only');
  assert.equal(dead.evidence.gitAgeDays, null);
  assert.equal(dead.evidence.gitCommits, null);
  assert.equal(dead.evidence.gitLastCommit, null);
});

test('CLI: findings in a multi-commit repo keep real git evidence', () => {
  const dir = makeRepo(APP, [
    { files: APP, date: '2026-11-01T10:00:00' },
    { files: { 'entry.js': APP['entry.js'] + '// v2\n' } },
  ]);
  const r = spawnSync(process.execPath, [BIN, dir, '--json', '-', '--no-cache'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const report = JSON.parse(r.stdout);
  const dead = report.findings.find((f) => f.symbol === 'dead');
  assert.ok(dead, 'dead symbol must be found');
  assert.equal(dead.grade, 'SAFE');
  assert.ok(typeof dead.evidence.gitAgeDays === 'number' && dead.evidence.gitAgeDays > 0);
  assert.equal(dead.evidence.gitCommits, 1);
  assert.equal(dead.evidence.gitLastCommit, '2026-11-01');
});
