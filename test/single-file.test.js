'use strict';

/**
 * Single-file mode tests (batch 50).
 *
 * The CLI accepts a file path: it still scans the file's whole project
 * (a function can be called from another file), but reports, fixes,
 * proves, and maps only that file's findings.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'bin', 'deadcode-map.js');
const { resolveProjectRoot } = require('../src/discover');

function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-single-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'package.json'),
    JSON.stringify({ name: 'demo', version: '1.0.0', main: 'src/index.js' }, null, 2));
  // index.js calls live() from utils.js, so live must never be flagged.
  fs.writeFileSync(path.join(dir, 'src', 'index.js'),
    'const { live } = require("./utils");\nconsole.log(live());\n');
  // utils.js: live (called from index.js), dead + alsoDead (unexported, uncalled).
  fs.writeFileSync(path.join(dir, 'src', 'utils.js'),
    'function live() { return 1; }\nfunction dead() { return 2; }\nfunction alsoDead() { return 3; }\nmodule.exports = { live };\n');
  // other.js: its own dead function, in a different file.
  fs.writeFileSync(path.join(dir, 'src', 'other.js'),
    'function otherDead() { return 9; }\nmodule.exports = {};\n');
  return dir;
}

function run(args, opts) {
  return spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', ...(opts || {}) });
}

// --fix is git-backed (refuses outside a git repo unless --force), so
// tests that exercise a real --fix need a committed repo.
function initGit(dir) {
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test']);
  execFileSync('git', ['-C', dir, 'add', '.']);
  execFileSync('git', ['-C', dir, 'commit', '-qm', 'init']);
}

function jsonReport(dir, target, extra) {
  const out = path.join(dir, 'report.json');
  const r = run([target, '--json', out, '--no-color', ...(extra || [])], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}

test('Single-file: dead function in the target file is SAFE, live function is not flagged', () => {
  const dir = makeProject();
  const report = jsonReport(dir, 'src/utils.js');
  assert.equal(report.root, dir);
  assert.ok(report.findings.length > 0, 'target file must have findings');
  assert.ok(report.findings.every((f) => f.file === 'src/utils.js'),
    'every finding must be in the target file');
  const bySymbol = new Map(report.findings.map((f) => [f.symbol, f]));
  assert.equal(bySymbol.get('dead').grade, 'SAFE');
  assert.equal(bySymbol.get('alsoDead').grade, 'SAFE');
  assert.ok(!bySymbol.has('live'), 'live() is called from index.js and must not be flagged');
  assert.ok(!bySymbol.has('otherDead'), 'other.js findings must not leak into single-file mode');
});

test('Single-file: absolute path works the same as a relative path', () => {
  const dir = makeProject();
  const rel = jsonReport(dir, 'src/utils.js');
  const abs = jsonReport(dir, path.join(dir, 'src', 'utils.js'));
  assert.deepEqual(
    abs.findings.map((f) => `${f.file}:${f.symbol}:${f.grade}`).sort(),
    rel.findings.map((f) => `${f.file}:${f.symbol}:${f.grade}`).sort(),
  );
});

test('Single-file: a clean file reports 0 findings and --fail-on passes', () => {
  const dir = makeProject();
  const report = jsonReport(dir, 'src/index.js');
  assert.equal(report.findings.length, 0, 'index.js has no dead code');
  const fail = run(['src/index.js', '--fail-on', 'safe', '--no-color'], { cwd: dir });
  assert.equal(fail.status, 0, fail.stderr);
  const failTarget = run(['src/utils.js', '--fail-on', 'safe', '--no-color'], { cwd: dir });
  assert.equal(failTarget.status, 1, 'target file with SAFE findings must fail --fail-on safe');
});

test('Single-file: --fix deletes only the target file\'s SAFE items', () => {
  const dir = makeProject();
  initGit(dir);
  const r = run(['src/utils.js', '--fix', '--no-color'], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  const utils = fs.readFileSync(path.join(dir, 'src', 'utils.js'), 'utf8');
  assert.ok(!utils.includes('dead()'), 'dead() must be removed from utils.js');
  assert.ok(!utils.includes('alsoDead()'), 'alsoDead() must be removed from utils.js');
  assert.ok(utils.includes('live()'), 'live() must survive --fix');
  const other = fs.readFileSync(path.join(dir, 'src', 'other.js'), 'utf8');
  assert.ok(other.includes('otherDead()'), 'other.js must be untouched by single-file --fix');
  const index = fs.readFileSync(path.join(dir, 'src', 'index.js'), 'utf8');
  assert.ok(index.includes('live()'), 'index.js must be untouched by single-file --fix');
  // A re-scan of the target file now finds nothing.
  const after = jsonReport(dir, 'src/utils.js');
  assert.equal(after.findings.length, 0);
});

test('Single-file: --fix --cascade also stays inside the target file', () => {
  const dir = makeProject();
  initGit(dir);
  const r = run(['src/utils.js', '--fix', '--cascade', '--no-color'], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  const other = fs.readFileSync(path.join(dir, 'src', 'other.js'), 'utf8');
  assert.ok(other.includes('otherDead()'), 'other.js must survive --fix --cascade');
});

test('Single-file: --map contains only the target file', () => {
  const dir = makeProject();
  const out = path.join(dir, 'map.html');
  const r = run(['src/utils.js', '--map', out, '--no-color'], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  const html = fs.readFileSync(out, 'utf8');
  assert.ok(html.includes('src/utils.js'), 'map must contain the target file');
  assert.ok(!html.includes('otherDead'), 'map must not contain the other file\'s dead symbol');
  assert.ok(!html.includes('src/other.js'), 'map must not contain the other file at all');
  assert.ok(!html.includes('src/index.js'), 'map must not contain the caller file either');
});

test('Single-file: --prove proves only the target file\'s SAFE findings', () => {
  const dir = makeProject();
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'test']);
  execFileSync('git', ['-C', dir, 'add', '.']);
  execFileSync('git', ['-C', dir, 'commit', '-qm', 'init']);
  const r = run(['src/utils.js', '--prove', '--test-command', 'node -e process.exit(0)', '--no-color'], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /proven/, 'prove must report proven deletions');
  assert.match(r.stdout, /src\/utils\.js/, 'prove must name the target file');
  assert.ok(!r.stdout.includes('otherDead'), 'prove must not touch the other file');
  const other = fs.readFileSync(path.join(dir, 'src', 'other.js'), 'utf8');
  assert.ok(other.includes('otherDead()'), 'other.js must be untouched by single-file --prove');
});

test('Single-file: a map or report written inside the project does not poison the next scan', () => {
  const dir = makeProject();
  // Baseline: dead is SAFE.
  let report = jsonReport(dir, 'src/utils.js');
  assert.equal(report.findings.find((f) => f.symbol === 'dead').grade, 'SAFE');
  // Write the map and the JSON report inside the project, then re-scan.
  // Both files embed the symbol name, reasons, and delete diffs — if
  // they counted as string mentions, dead would demote to REVIEW and a
  // later --fix would silently delete nothing.
  let r = run(['src/utils.js', '--map', 'out.html', '--no-color'], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  r = run(['src/utils.js', '--json', 'report.json', '--no-color'], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  report = jsonReport(dir, 'src/utils.js');
  assert.equal(report.findings.find((f) => f.symbol === 'dead').grade, 'SAFE',
    'the tool\'s own outputs must not count as string mentions');
  // And --fix still works after mapping.
  initGit(dir);
  r = run(['src/utils.js', '--fix', '--no-color'], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /removed 2 SAFE/);
  const utils = fs.readFileSync(path.join(dir, 'src', 'utils.js'), 'utf8');
  assert.ok(!utils.includes('dead()') && !utils.includes('alsoDead()'));
});

test('Single-file: a nonexistent file is a clean usage error (exit 2)', () => {
  const dir = makeProject();
  const r = run(['src/nope.js', '--no-color'], { cwd: dir });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no such file or directory/);
});

test('Single-file: --update-baseline is refused in single-file mode', () => {
  const dir = makeProject();
  const r = run(['src/utils.js', '--update-baseline', '--no-color'], { cwd: dir });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--update-baseline is not supported in single-file mode/);
  assert.ok(!fs.existsSync(path.join(dir, '.deadcode-map.json')),
    'a refused baseline write must not create a baseline file');
});

test('Directory scan still finds both files (control: no grading change)', () => {
  const dir = makeProject();
  const report = jsonReport(dir, '.');
  const symbols = new Set(report.findings.map((f) => f.symbol));
  assert.ok(symbols.has('dead'), 'directory scan must still find dead()');
  assert.ok(symbols.has('otherDead'), 'directory scan must still find otherDead()');
  assert.ok(!symbols.has('live'), 'directory scan must not flag live()');
});

test('resolveProjectRoot: nearest manifest wins, no marker falls back to the parent dir', () => {
  const dir = makeProject();
  assert.equal(resolveProjectRoot(path.join(dir, 'src', 'utils.js')), dir);
  assert.equal(resolveProjectRoot(path.join(dir, 'src', 'index.js')), dir);
  // A nested package.json is the nearer project.
  const nested = path.join(dir, 'packages', 'inner');
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(nested, 'package.json'), '{"name":"inner"}');
  fs.writeFileSync(path.join(nested, 'a.js'), 'function x() { return 1; }\n');
  assert.equal(resolveProjectRoot(path.join(nested, 'a.js')), nested);
  // No marker anywhere above: the file's own directory.
  const lone = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-lone-'));
  assert.equal(resolveProjectRoot(path.join(lone, 'a.js')), lone);
});
