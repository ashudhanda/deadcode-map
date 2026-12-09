'use strict';

/**
 * MCP server tests: speak JSON-RPC over stdio to the real server.
 * Hermetic and offline — temp fixture copies only, no network.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const MCP_BIN = path.join(ROOT, 'bin', 'deadcode-map-mcp.js');
const CLI_BIN = path.join(ROOT, 'bin', 'deadcode-map.js');
const PLUGIN_DIR = path.join(ROOT, 'plugins', 'deadcode-map');

/** Minimal JSON-RPC client over a spawned MCP server's stdio. */
class McpClient {
  constructor(script, args, opts) {
    this.proc = spawn(process.execPath, [script, ...args], { stdio: ['pipe', 'pipe', 'pipe'], cwd: (opts && opts.cwd) || undefined });
    this.buf = '';
    this.nextId = 1;
    this.pending = new Map();
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => {
      this.buf += chunk;
      let idx;
      while ((idx = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, idx).trim();
        this.buf = this.buf.slice(idx + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch (_) { continue; }
        if (msg.id != null && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(JSON.stringify(msg.error)));
          else resolve(msg.result);
        }
      }
    });
    this.proc.stderr.on('data', () => { /* server logs go to stderr by design */ });
  }

  async start() {
    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'deadcode-map-test', version: '0.1.0' },
    });
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  }

  request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async callTool(name, args) {
    const result = await this.request('tools/call', { name, arguments: args });
    assert.ok(Array.isArray(result.content), 'tool result must have content');
    return result;
  }

  toolText(result) {
    assert.equal(result.content.length, 1);
    assert.equal(result.content[0].type, 'text');
    return result.content[0].text;
  }

  close() {
    this.proc.kill('SIGTERM');
  }
}

function copyFixture(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dcm-mcp-${name}-`));
  fs.cpSync(path.join(ROOT, 'fixtures', name), dir, { recursive: true });
  return dir;
}

async function withClient(script, args, fn, opts) {
  const client = new McpClient(script, args, opts);
  try {
    await client.start();
    await fn(client);
  } finally {
    client.close();
  }
}

test('MCP: initialize reports the server, tools/list has all six tools', async () => {
  await withClient(MCP_BIN, [], async (c) => {
    const tools = await c.request('tools/list', {});
    const names = tools.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['explain_finding', 'fix_safe', 'get_map', 'prove_safe', 'scan_repo', 'status']);
    for (const t of tools.tools) {
      assert.ok(t.inputSchema && t.inputSchema.type === 'object', `${t.name} needs an input schema`);
    }
    const prompts = await c.request('prompts/list', {});
    assert.ok(prompts.prompts.some((p) => p.name === 'cleanup-dead-code'), 'cleanup-dead-code prompt must be listed');
  });
});

test('MCP: the `deadcode-map mcp` subcommand starts the same server', async () => {
  await withClient(CLI_BIN, ['mcp'], async (c) => {
    const tools = await c.request('tools/list', {});
    assert.ok(tools.tools.some((t) => t.name === 'scan_repo'));
  });
});

test('MCP: scan_repo findings match the CLI scan on the same repo', async () => {
  const dir = copyFixture('js-basic');
  // Write the CLI report OUTSIDE the scanned dir: a report.json inside
  // the repo would itself be scanned (its symbol strings count as
  // references) and change the findings.
  const jsonPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-mcp-cli-')), 'report.json');
  const cli = spawnSync(process.execPath, [CLI_BIN, dir, '--json', jsonPath, '--no-color'], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  const cliFindings = JSON.parse(fs.readFileSync(jsonPath, 'utf8')).findings
    .filter((f) => f.grade === 'SAFE' || f.grade === 'REVIEW')
    .map((f) => f.id)
    .sort();
  await withClient(MCP_BIN, [], async (c) => {
    const result = await c.callTool('scan_repo', { path: dir });
    assert.equal(result.isError, undefined, c.toolText(result));
    const payload = JSON.parse(c.toolText(result));
    assert.equal(payload.root, dir);
    assert.equal(payload.summary.byGrade.SAFE, 5);
    assert.equal(payload.summary.byGrade.REVIEW, 8);
    assert.equal(payload.total, cliFindings.length);
    assert.deepEqual(payload.findings.map((f) => f.id).sort(), cliFindings);
    // minGrade SAFE narrows to SAFE only.
    const safeOnly = JSON.parse(c.toolText(await c.callTool('scan_repo', { path: dir, minGrade: 'SAFE' })));
    assert.equal(safeOnly.total, 5);
    assert.ok(safeOnly.findings.every((f) => f.grade === 'SAFE'));
  });
});

test('MCP: scan_repo pages through findings with offset/limit', async () => {
  // Synthetic repo with 183 SAFE findings (3 files x 60 dead functions + 3 dead-file findings).
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-mcp-paging-'));
  for (let f = 0; f < 3; f++) {
    let src = '';
    for (let i = 0; i < 60; i++) src += `function dead${f}_${i}() { return ${i}; }\n`;
    fs.writeFileSync(path.join(dir, `dead${f}.js`), src);
  }
  await withClient(MCP_BIN, [], async (c) => {
    // Default page: first 100 of 183, truncated, note points at the next offset (not the CLI).
    const first = JSON.parse(c.toolText(await c.callTool('scan_repo', { path: dir })));
    assert.equal(first.total, 183);
    assert.equal(first.shown, 100);
    assert.equal(first.offset, 0);
    assert.equal(first.limit, 100);
    assert.equal(first.truncated, true);
    assert.match(first.note, /offset 100/);
    assert.doesNotMatch(first.note, /--json/);
    // Second page: the remaining 83, no longer truncated.
    const second = JSON.parse(c.toolText(await c.callTool('scan_repo', { path: dir, offset: 100 })));
    assert.equal(second.shown, 83);
    assert.equal(second.truncated, false);
    assert.equal(second.note, undefined);
    // Pages are disjoint and cover the whole set.
    const ids = [...first.findings, ...second.findings].map((f) => f.id);
    assert.equal(new Set(ids).size, 183);
    // An explicit small page is the same window as the default page.
    const small = JSON.parse(c.toolText(await c.callTool('scan_repo', { path: dir, offset: 10, limit: 5 })));
    assert.equal(small.shown, 5);
    assert.equal(small.offset, 10);
    assert.equal(small.limit, 5);
    assert.deepEqual(small.findings.map((f) => f.id), first.findings.slice(10, 15).map((f) => f.id));
    // A limit above the total returns everything in one page.
    const all = JSON.parse(c.toolText(await c.callTool('scan_repo', { path: dir, limit: 500 })));
    assert.equal(all.shown, 183);
    assert.equal(all.truncated, false);
    // An offset past the end is an empty page, not an error.
    const past = JSON.parse(c.toolText(await c.callTool('scan_repo', { path: dir, offset: 183 })));
    assert.equal(past.shown, 0);
    assert.equal(past.truncated, false);
    assert.match(past.note, /past the end/);
    // Invalid paging args are validation errors (isError tool results, not crashes).
    for (const bad of [{ limit: 0 }, { limit: 501 }, { offset: -1 }]) {
      const badResult = await c.callTool('scan_repo', { path: dir, ...bad });
      assert.equal(badResult.isError, true, JSON.stringify(bad));
      assert.match(c.toolText(badResult), /Input validation error/);
    }
  });
});

test('MCP: explain_finding returns the full record with evidence and deleteDiff', async () => {
  const dir = copyFixture('js-basic');
  await withClient(MCP_BIN, [], async (c) => {
    const scanned = JSON.parse(c.toolText(await c.callTool('scan_repo', { path: dir })));
    const target = scanned.findings.find((f) => f.symbol === 'unusedImport');
    assert.ok(target, 'unusedImport must be in the scan');
    const explained = JSON.parse(c.toolText(await c.callTool('explain_finding', { path: dir, findingId: target.id })));
    assert.equal(explained.finding.id, target.id);
    assert.equal(explained.finding.grade, 'SAFE');
    assert.ok(explained.finding.evidence, 'full evidence must be present');
    assert.equal(explained.finding.evidence.importers, 0);
    assert.ok(typeof explained.finding.deleteDiff === 'string' && explained.finding.deleteDiff.length > 0, 'deleteDiff must be present');
    // Unknown id is a clean error, not a crash.
    const missing = await c.callTool('explain_finding', { path: dir, findingId: 'function:nope.js:nope:1' });
    assert.equal(missing.isError, true);
    assert.match(c.toolText(missing), /no finding with id/);
  });
});

test('MCP: scan_repo on a missing path returns an error, not a crash', async () => {
  await withClient(MCP_BIN, [], async (c) => {
    const result = await c.callTool('scan_repo', { path: path.join(os.tmpdir(), 'dcm-does-not-exist-xyz') });
    assert.equal(result.isError, true);
    assert.match(c.toolText(result), /no such directory/);
    // The server is still alive after the error.
    const tools = await c.request('tools/list', {});
    assert.ok(tools.tools.some((t) => t.name === 'scan_repo'));
  });
});

test('MCP: scan_repo on a missing relative path tells the caller to use an absolute path', async () => {
  // Audit §3.1 Trap 1: a host may launch the server with a working
  // directory that is not the caller's project, so a relative path
  // resolves against the server cwd — the error must say so and name
  // the directory it resolved against, or the AI retries blindly.
  const serverCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-mcp-cwd-'));
  await withClient(MCP_BIN, [], async (c) => {
    const result = await c.callTool('scan_repo', { path: 'probe-js' });
    assert.equal(result.isError, true);
    const text = c.toolText(result);
    assert.match(text, /no such directory: .*probe-js/);
    assert.match(text, /absolute path/, 'error must tell the caller to use an absolute path');
    assert.ok(text.includes(serverCwd), `error must name the server working directory it resolved against (${serverCwd})`);
  }, { cwd: serverCwd });
});

test('MCP: a relative path resolves against the server working directory (pinned behaviour)', async () => {
  // The other half of Trap 1: a relative path that DOES exist under
  // the server cwd silently scans that repo, not the caller's project.
  // The resolution itself is correct and documented — pin it so a
  // future change cannot silently re-anchor it.
  const serverCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-mcp-cwd-'));
  fs.cpSync(path.join(ROOT, 'fixtures', 'js-basic'), path.join(serverCwd, 'proj'), { recursive: true });
  await withClient(MCP_BIN, [], async (c) => {
    const scanned = JSON.parse(c.toolText(await c.callTool('scan_repo', { path: 'proj' })));
    assert.equal(scanned.root, path.join(serverCwd, 'proj'));
    assert.ok(scanned.total > 0, 'the repo under the server cwd must be scanned');
  }, { cwd: serverCwd });
});

test('MCP: prove_safe breaks reason names the failing test and assertion', async () => {
  // Audit §3.1 Trap 3, end to end: the probe's test counts the export
  // list without naming the dead export, so deleting the genuinely
  // SAFE export breaks the suite — and the reason must say why.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-mcp-prove-'));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: 'probe-prove-breaks', private: true, version: '1.0.0',
    main: 'src/index.js', scripts: { test: 'node test.js' },
  }, null, 2));
  fs.writeFileSync(path.join(dir, 'src', 'index.js'), "'use strict';\nconst { liveFn } = require('./helper');\nconsole.log(liveFn('world'));\n");
  fs.writeFileSync(path.join(dir, 'src', 'helper.js'), "'use strict';\n\nfunction liveFn(name) {\n  return `hello ${name}`;\n}\n\nfunction deadFn(name) {\n  return `goodbye ${name}`;\n}\n\nmodule.exports = { liveFn, deadFn };\n");
  fs.writeFileSync(path.join(dir, 'test.js'), "'use strict';\nconst assert = require('node:assert');\nconst helper = require('./src/helper');\nassert.strictEqual(helper.liveFn('world'), 'hello world');\nassert.strictEqual(Object.keys(helper).length, 2, 'export surface must stay at 2 names');\nconsole.log('test.js: ok');\n");
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test']);
  execFileSync('git', ['-C', dir, 'add', '-A']);
  execFileSync('git', ['-C', dir, 'commit', '-qm', 'probe']);
  await withClient(MCP_BIN, [], async (c) => {
    const scanned = JSON.parse(c.toolText(await c.callTool('scan_repo', { path: dir })));
    assert.equal(scanned.summary.byGrade.SAFE, 1, 'the dead export must grade SAFE');
    const proved = JSON.parse(c.toolText(await c.callTool('prove_safe', { path: dir })));
    assert.equal(proved.status, 'mixed');
    assert.equal(proved.breaks, 1);
    const reason = proved.results[0].reason;
    assert.match(reason, /export surface must stay at 2 names/, 'reason must name the failing assertion');
    assert.match(reason, /test\.js:5/, 'reason must name the failing test file and line');
    assert.doesNotMatch(reason, /loader:2060/, 'reason must not be the old mid-stack fragment');
    assert.ok(fs.existsSync(path.join(dir, 'src', 'helper.js')), 'prove must not modify the working tree');
  });
});

test('MCP: fix_safe with confirm:false refuses and deletes nothing', async () => {
  const dir = copyFixture('js-basic');
  await withClient(MCP_BIN, [], async (c) => {
    const result = await c.callTool('fix_safe', { path: dir, confirm: false });
    assert.equal(result.isError, true);
    assert.match(c.toolText(result), /confirm must be true/);
    assert.ok(fs.existsSync(path.join(dir, 'src', 'dead-file.js')), 'dead file must survive a refused fix');
  });
});

test('MCP: fix_safe refuses on a non-git repo and deletes nothing', async () => {
  // Audit §3.2, MCP side: fix_safe is the same irreversible delete as
  // CLI --fix, and a host that launches the server elsewhere gives the
  // AI no git history to review or undo in.
  const dir = copyFixture('js-basic');
  await withClient(MCP_BIN, [], async (c) => {
    const result = await c.callTool('fix_safe', { path: dir, confirm: true });
    assert.equal(result.isError, true);
    assert.match(c.toolText(result), /not a git repository/, 'refusal must name the missing git repo');
    assert.match(c.toolText(result), /allowNoGit/, 'refusal must name the opt-out flag');
    assert.match(c.toolText(result), /git init/, 'refusal must name the remedy');
    assert.ok(fs.existsSync(path.join(dir, 'src', 'dead-file.js')), 'dead file must survive a refused fix');
  });
});

test('MCP: fix_safe with allowNoGit:true deletes and warns there is no git safety net', async () => {
  const dir = copyFixture('js-basic');
  await withClient(MCP_BIN, [], async (c) => {
    const result = await c.callTool('fix_safe', { path: dir, confirm: true, allowNoGit: true });
    assert.equal(result.isError, undefined, c.toolText(result));
    const payload = JSON.parse(c.toolText(result));
    assert.equal(payload.removed, 5);
    assert.ok(!fs.existsSync(path.join(dir, 'src', 'dead-file.js')), 'dead file should be deleted with allowNoGit');
    assert.ok(!payload.note.includes('Review the change with git diff'), 'no git-diff promise on a non-git project');
    assert.match(payload.note, /cannot be reviewed with git diff/, 'the allowNoGit run must warn that deletions cannot be reviewed or undone');
  });
});

test('MCP: fix_safe with confirm:true deletes SAFE only, in a scratch git repo', async () => {
  const dir = copyFixture('js-basic');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test']);
  execFileSync('git', ['-C', dir, 'add', '-A']);
  execFileSync('git', ['-C', dir, 'commit', '-qm', 'fixture']);
  await withClient(MCP_BIN, [], async (c) => {
    // A REVIEW id must be refused outright.
    const scanned = JSON.parse(c.toolText(await c.callTool('scan_repo', { path: dir })));
    const review = scanned.findings.find((f) => f.grade === 'REVIEW');
    const refused = await c.callTool('fix_safe', { path: dir, findingIds: [review.id], confirm: true });
    assert.equal(refused.isError, true);
    assert.match(c.toolText(refused), /not SAFE/);
    // All SAFE findings, confirmed.
    const result = await c.callTool('fix_safe', { path: dir, confirm: true });
    assert.equal(result.isError, undefined, c.toolText(result));
    const payload = JSON.parse(c.toolText(result));
    assert.equal(payload.removed, 5);
    assert.ok(payload.deletedFiles.includes('src/dead-file.js'));
    assert.ok(!fs.existsSync(path.join(dir, 'src', 'dead-file.js')), 'dead file should be deleted');
    assert.ok(!fs.existsSync(path.join(dir, 'src', 'dynamic.js')), 'dynamic.js (SAFE file) should be deleted');
    assert.ok(!fs.existsSync(path.join(dir, 'src', 'lazy-target.js')), 'lazy-target.js (cascade SAFE file) should be deleted');
    const used = fs.readFileSync(path.join(dir, 'src', 'used.js'), 'utf8');
    assert.ok(used.includes('usedFn'), 'live function must survive fix_safe');
    assert.ok(used.includes('privateDead'), 'REVIEW export must survive fix_safe');
    // The change is uncommitted in git, ready for review.
    const status = execFileSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8' });
    assert.ok(status.length > 0, 'git must show the uncommitted fix');
    assert.match(payload.note, /git diff/);
  });
});

test('MCP: get_map returns a summary and the map resource serves full HTML', async () => {
  const dir = copyFixture('js-basic');
  await withClient(MCP_BIN, [], async (c) => {
    const summary = JSON.parse(c.toolText(await c.callTool('get_map', { path: dir })));
    assert.ok(summary.nodes > 0);
    assert.ok(summary.edges >= 0);
    assert.equal(summary.summary.byGrade.SAFE, 5);
    assert.match(summary.mapResource, /^deadcode:\/\/map\//);
    const res = await c.request('resources/read', { uri: summary.mapResource });
    assert.equal(res.contents.length, 1);
    assert.equal(res.contents[0].mimeType, 'text/html');
    assert.match(res.contents[0].text, /<!DOCTYPE html>/);
    assert.match(res.contents[0].text, /deadcode-map/);
    assert.match(res.contents[0].text, /SAFE/);
  });
});

test('MCP: status returns counts, baseline presence, git flag and test command', async () => {
  const dir = copyFixture('js-basic');
  await withClient(MCP_BIN, [], async (c) => {
    const before = JSON.parse(c.toolText(await c.callTool('status', { path: dir })));
    assert.equal(before.summary.byGrade.SAFE, 5);
    assert.equal(before.baseline.present, false);
    assert.equal(before.gitRepo, false);
    assert.equal(before.filesScanned, 7);
    // Write a baseline and init git: status must reflect both.
    spawnSync(process.execPath, [CLI_BIN, dir, '--update-baseline', '--no-color'], { encoding: 'utf8' });
    execFileSync('git', ['init', '-q'], { cwd: dir });
    const after = JSON.parse(c.toolText(await c.callTool('status', { path: dir })));
    assert.equal(after.baseline.present, true);
    assert.ok(after.baseline.entries > 0);
    assert.equal(after.gitRepo, true);
  });
});

test('MCP: cleanup-dead-code prompt tells the agent the safe workflow', async () => {
  await withClient(MCP_BIN, [], async (c) => {
    const got = await c.request('prompts/get', { name: 'cleanup-dead-code', arguments: { path: '/tmp/example' } });
    const text = got.messages.map((m) => m.content.text).join('\n');
    assert.match(text, /scan_repo/);
    assert.match(text, /SAFE findings first/);
    assert.match(text, /--prove/);
    assert.match(text, /Never delete a REVIEW/);
  });
});

test('Plugin: plugin.json, marketplace.json and .mcp.json parse; SKILL.md has frontmatter', () => {
  const plugin = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.equal(plugin.name, 'deadcode-map');
  assert.equal(plugin.version, require('../package.json').version);
  assert.equal(plugin.author.name, 'Ashu');
  assert.equal(plugin.license, 'MIT');
  assert.ok(plugin.mcpServers['deadcode-map'], 'plugin.json must declare the MCP server');
  const serverEntry = plugin.mcpServers['deadcode-map'];
  assert.equal(serverEntry.type, 'stdio');
  assert.equal(serverEntry.command, 'node');
  assert.ok(Array.isArray(serverEntry.args) && serverEntry.args.length === 1);
  // The file the config points at must exist in the repo.
  const target = serverEntry.args[0].replace('${CLAUDE_PLUGIN_ROOT}', path.join(PLUGIN_DIR));
  assert.ok(fs.existsSync(target), `MCP server file must exist: ${target}`);

  // The repo root is the marketplace: .claude-plugin/marketplace.json
  // lists the plugin at ./plugins/deadcode-map.
  const marketplace = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin', 'marketplace.json'), 'utf8'));
  assert.equal(marketplace.name, 'deadcode-map');
  assert.equal(marketplace.owner.name, 'ashudhanda');
  assert.deepEqual(marketplace.plugins, [{ name: 'deadcode-map', source: './plugins/deadcode-map' }]);

  const mcp = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, '.mcp.json'), 'utf8'));
  assert.deepEqual(mcp.mcpServers, plugin.mcpServers);

  const skill = fs.readFileSync(path.join(PLUGIN_DIR, 'skills', 'deadcode-map', 'SKILL.md'), 'utf8');
  assert.ok(skill.startsWith('---\n'), 'SKILL.md must start with frontmatter');
  const frontmatter = skill.slice(4, skill.indexOf('\n---', 4));
  assert.match(frontmatter, /^name: deadcode-map$/m);
  assert.match(frontmatter, /^description: /m);
  assert.ok(skill.split('\n').length < 500, 'SKILL.md must stay under ~500 lines');
});
