'use strict';

/**
 * Serve-mode tests (batch 51, batch 76).
 *
 * `deadcode-map serve` binds 127.0.0.1 only and deletes through the same
 * SAFE-only applyFix the CLI --fix uses. These tests run a real server
 * on an ephemeral port (port 0) against a small temp project and check
 * the whole loop over HTTP: the map page, the state endpoint, a SAFE
 * delete that edits the file on disk, and every refusal — REVIEW, an
 * unknown id, a path outside the project, and a bad JSON body.
 *
 * Batch 76: in-UI deletes are git-backed like --fix (batch 73). On a
 * project that is not a git repository the server refuses deletes
 * (409) and the served page hides the Delete buttons, unless serve was
 * started with force (the --force opt-out). The success-path tests
 * below therefore run against a git-backed temp project; the refusal
 * tests use a plain temp directory.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { startServe } = require('../src/serve');

function makeProject(t, opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-serve-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'utils.js'),
    'function live() { return 1; }\n'
    + 'function dead() { return 2; }\n'
    + 'function maybeUsed() { return 3; }\n'
    + 'module.exports = { live, maybeUsed };\n');
  fs.writeFileSync(path.join(dir, 'src', 'index.js'),
    "const { live } = require('./utils');\nconsole.log(live());\n");
  // Git-backed by default: deletes are refused on a non-git project
  // (batch 76), so the success-path tests need a repo — with a commit,
  // not just `git init`: an empty repo makes the scan's git commands
  // print "fatal: ... no commits yet" to stderr (pre-existing leak in
  // src/git.js historyDepth, noted in the batch-76 log as a follow-up).
  if (!opts || opts.git !== false) {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@example.com']);
    execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test']);
    execFileSync('git', ['-C', dir, 'add', '-A']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'fixture']);
  }
  return dir;
}

async function start(t, dir, opts) {
  const running = await startServe(dir, { port: 0, ...(opts || {}) });
  t.after(() => running.close());
  return running;
}

async function getJson(url) {
  const res = await fetch(url);
  return { status: res.status, body: await res.json() };
}

async function postJson(url, value, raw) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: raw !== undefined ? raw : JSON.stringify(value),
  });
  return { status: res.status, body: await res.json() };
}

test('Batch 51: serve binds localhost, serves the tree map and state', async (t) => {
  const dir = makeProject(t);
  const running = await start(t, dir);
  assert.ok(running.url.startsWith('http://127.0.0.1:'), 'serve URL must be localhost-only');
  assert.ok(running.port > 0, 'an ephemeral port must be assigned');
  const page = await fetch(running.url);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes('id="tree-svg"'), 'served map must be the tree view');
  assert.ok(html.includes('const SERVE = true'), 'served map must run with SERVE on');
  const state = await getJson(`${running.url}api/state`);
  assert.equal(state.status, 200);
  assert.equal(state.body.ok, true);
  assert.equal(state.body.data.summary.safe, 1, 'project must start with 1 SAFE finding');
  assert.equal(state.body.data.summary.review, 1, 'project must start with 1 REVIEW finding');
  const missing = await getJson(`${running.url}api/nope`);
  assert.equal(missing.status, 404);
  assert.equal(missing.body.ok, false);
});

test('Batch 51: deleting a SAFE finding edits only that function on disk', async (t) => {
  const dir = makeProject(t);
  const running = await start(t, dir);
  const state = await getJson(`${running.url}api/state`);
  const safe = state.body.data.findingsList.find((f) => f.grade === 'SAFE');
  assert.ok(safe, 'project must have a SAFE finding to delete');
  assert.equal(safe.symbol, 'dead');
  const res = await postJson(`${running.url}api/delete`, { id: safe.id });
  assert.equal(res.status, 200, `delete must succeed, got: ${JSON.stringify(res.body)}`);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.removed, 1);
  assert.equal(res.body.data.summary.safe, 0, 'state after delete must show 0 SAFE');
  const src = fs.readFileSync(path.join(dir, 'src', 'utils.js'), 'utf8');
  assert.ok(!src.includes('function dead'), 'the dead function must be gone from disk');
  assert.ok(src.includes('function live'), 'the live function must survive');
  assert.ok(src.includes('function maybeUsed'), 'the REVIEW function must survive');
  // The state endpoint reflects the delete too.
  const after = await getJson(`${running.url}api/state`);
  assert.equal(after.body.data.summary.safe, 0);
});

test('Batch 51: deleting a whole file removes all its SAFE findings', async (t) => {
  const dir = makeProject(t);
  const running = await start(t, dir);
  const res = await postJson(`${running.url}api/delete`, { file: 'src/utils.js' });
  assert.equal(res.status, 200, `file delete must succeed, got: ${JSON.stringify(res.body)}`);
  assert.equal(res.body.removed, 1);
  const src = fs.readFileSync(path.join(dir, 'src', 'utils.js'), 'utf8');
  assert.ok(!src.includes('function dead'), 'the dead function must be gone');
  assert.ok(src.includes('function live'), 'the live function must survive');
});

test('Batch 51: REVIEW findings, unknown ids, and outside paths are refused', async (t) => {
  const dir = makeProject(t);
  const running = await start(t, dir);
  const state = await getJson(`${running.url}api/state`);
  const review = state.body.data.findingsList.find((f) => f.grade === 'REVIEW');
  assert.ok(review, 'project must have a REVIEW finding for the refusal test');
  const refused = await postJson(`${running.url}api/delete`, { id: review.id });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.ok, false);
  assert.match(refused.body.error, /only SAFE/);
  const unknown = await postJson(`${running.url}api/delete`, { id: 'function:src/utils.js:nope:99' });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.ok, false);
  const outside = await postJson(`${running.url}api/delete`, { file: '../escape.js' });
  assert.equal(outside.status, 400);
  assert.equal(outside.body.ok, false);
  assert.match(outside.body.error, /outside the scanned project/);
  const empty = await postJson(`${running.url}api/delete`, {});
  assert.equal(empty.status, 400);
  const badJson = await postJson(`${running.url}api/delete`, null, '{not json');
  assert.equal(badJson.status, 400);
  // Nothing was deleted by any refusal.
  const src = fs.readFileSync(path.join(dir, 'src', 'utils.js'), 'utf8');
  assert.ok(src.includes('function dead'), 'refused deletes must leave the file untouched');
  assert.ok(src.includes('function maybeUsed'), 'refused deletes must leave the file untouched');
});

test('Batch 51: rescan picks up files edited on disk while serving', async (t) => {
  const dir = makeProject(t);
  const running = await start(t, dir);
  fs.writeFileSync(path.join(dir, 'src', 'extra.js'), 'function alsoDead() { return 9; }\n');
  const res = await postJson(`${running.url}api/rescan`, {});
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  // The new file adds 2 SAFE findings: the unimported file itself is
  // dead, and so is the function inside it.
  assert.equal(res.body.data.summary.safe, 3, 'rescan must find the new dead file and function');
});

test('Batch 76: deletes are refused on a non-git repo (409) and nothing changes on disk', async (t) => {
  // The batch-73 audit gap for serve: before this batch, POST
  // /api/delete on a non-git project deleted the SAFE function from
  // disk with no git history to review or undo.
  const dir = makeProject(t, { git: false });
  const running = await start(t, dir);
  assert.equal(running.gitBacked, false, 'temp project must not be a git repo');
  assert.equal(running.deletesEnabled, false, 'deletes must be disabled without git or --force');
  const state = await getJson(`${running.url}api/state`);
  const safe = state.body.data.findingsList.find((f) => f.grade === 'SAFE');
  assert.ok(safe, 'project must have a SAFE finding for the refusal test');
  const byId = await postJson(`${running.url}api/delete`, { id: safe.id });
  assert.equal(byId.status, 409, `delete by id must be refused, got: ${JSON.stringify(byId.body)}`);
  assert.equal(byId.body.ok, false);
  assert.match(byId.body.error, /not a git repository/, 'refusal must name the missing git repo');
  assert.match(byId.body.error, /--force/, 'refusal must name the opt-out flag');
  assert.match(byId.body.error, /git init/, 'refusal must name the remedy');
  const byFile = await postJson(`${running.url}api/delete`, { file: 'src/utils.js' });
  assert.equal(byFile.status, 409, 'delete by file must be refused the same way');
  assert.equal(byFile.body.ok, false);
  // Nothing was deleted by either refusal.
  const src = fs.readFileSync(path.join(dir, 'src', 'utils.js'), 'utf8');
  assert.ok(src.includes('function dead'), 'refused deletes must leave the file untouched');
  const after = await getJson(`${running.url}api/state`);
  assert.equal(after.body.data.summary.safe, 1, 'refused deletes must leave the SAFE count unchanged');
});

test('Batch 76: force allows deletes on a non-git repo (the --force opt-out)', async (t) => {
  const dir = makeProject(t, { git: false });
  const running = await start(t, dir, { force: true });
  assert.equal(running.gitBacked, false);
  assert.equal(running.deletesEnabled, true, 'force must re-enable deletes without git');
  const state = await getJson(`${running.url}api/state`);
  const safe = state.body.data.findingsList.find((f) => f.grade === 'SAFE');
  const res = await postJson(`${running.url}api/delete`, { id: safe.id });
  assert.equal(res.status, 200, `forced delete must succeed, got: ${JSON.stringify(res.body)}`);
  assert.equal(res.body.removed, 1);
  const src = fs.readFileSync(path.join(dir, 'src', 'utils.js'), 'utf8');
  assert.ok(!src.includes('function dead'), 'the dead function must be gone from disk');
  assert.ok(src.includes('function live'), 'the live function must survive');
});

test('Batch 76: the served page carries deletesEnabled=false on a non-git repo, true on a git repo', async (t) => {
  // The Delete buttons are rendered by the client script at runtime,
  // so the served HTML cannot be checked for their absence — the
  // button labels live in the script source either way. The precise
  // check is the injected DELETES_ENABLED constant the buttons are
  // gated on.
  const plain = makeProject(t, { git: false });
  const plainRunning = await start(t, plain);
  const plainHtml = await (await fetch(plainRunning.url)).text();
  assert.ok(plainHtml.includes('const DELETES_ENABLED = false'), 'non-git page must disable deletes in the client');
  assert.ok(plainHtml.includes('In-UI deletion is disabled'), 'non-git page must carry the disabled note');
  const repo = makeProject(t);
  const repoRunning = await start(t, repo);
  assert.equal(repoRunning.gitBacked, true);
  assert.equal(repoRunning.deletesEnabled, true);
  const repoHtml = await (await fetch(repoRunning.url)).text();
  assert.ok(repoHtml.includes('const DELETES_ENABLED = true'), 'git-backed page must enable deletes in the client');
});
