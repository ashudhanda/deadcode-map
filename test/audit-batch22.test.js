'use strict';

/**
 * Audit-triage fixes (local-first fix pass, 1 Dec 2026, batch 22):
 * core-scan audit B1–B5 and fix/prove/cache audit B1 (Python chain),
 * B2, B3, B11, plus the bindingForm --fix skip owed from batch 21.
 * Every test below mirrors a repro that failed before the fix.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { discover } = require('../src/discover');
const { scan } = require('../src/index');
const { applyFix, applyFixCascade } = require('../src/fix');
const { parseUnifiedDiff, filterFindingsByDiff } = require('../src/diff');
const { parseJsTs } = require('../src/parse-js');

function mkRepo(files, base) {
  const dir = fs.mkdtempSync(path.join(base || os.tmpdir(), 'dcm-b22-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return dir;
}

function findingsFor(dir, opts) {
  return scan(dir, opts).findings;
}

// --- Core B1: entry patterns are repo-relative only -----------------------

test('discover: a repo under /examples/ (or /app/) has no entry-pattern false positives', () => {
  for (const parent of ['examples', 'app', 'pages', 'scripts', 'tools']) {
    const base = path.join('/tmp', parent);
    fs.mkdirSync(base, { recursive: true });
    const dir = mkRepo({ 'src/util.js': 'export function deadHelper(){return 1}\n' }, base);
    const entries = [...discover(dir).entries.values()];
    assert.deepEqual(entries, [], `checkout under /${parent}/ must not mark files as entries, got: ${entries}`);
  }
});

test('discover: a real src/examples/ file is still an entry', () => {
  const dir = mkRepo({ 'src/examples/x.js': 'export const y = 1;\n' });
  const entries = [...discover(dir).entries.values()];
  assert.ok(entries.some((r) => r.includes('examples')), `src/examples/x.js must stay an entry, got: ${entries}`);
});

// --- Core B4: gitignore character classes ---------------------------------

test('discover: gitignore character classes [jt], [0-9], [!a] are honoured', () => {
  const dir = mkRepo({
    '.gitignore': 'foo.[jt]s\n*.test.[jt]s\nfoo.[0-9].js\nbar.[!a].js\n',
    'foo.js': 'x=1\n',
    'foo.ts': 'x=1\n',
    'foo.5.js': 'x=1\n',
    'foo.x.js': 'x=1\n',
    'a.test.js': 'x=1\n',
    'a.test.ts': 'x=1\n',
    'bar.b.js': 'x=1\n',
    'bar.a.js': 'x=1\n',
    'keep.js': 'x=1\n',
  });
  const basenames = discover(dir).allFiles.map((f) => path.basename(f)).sort();
  assert.deepEqual(basenames, ['.gitignore', 'bar.a.js', 'foo.x.js', 'keep.js']);
});

// --- Core B5: pure-deletion hunk at line 1 --------------------------------

test('diff: a pure-deletion hunk at line 1 marks line 1', () => {
  const diff = parseUnifiedDiff('--- a/src/a.js\n+++ b/src/a.js\n@@ -1,1 +0,0 @@\n-dead line\n');
  assert.deepEqual([...(diff.addedLines.get('src/a.js') || [])], [1]);
  const res = filterFindingsByDiff([{ file: 'src/a.js', startLine: 1, endLine: 1 }], diff, { scope: 'hunk' });
  assert.equal(res.findings.length, 1, 'the finding on the deleted line must be kept');
  assert.equal(res.hidden, 0);
});

// --- Graph B2: bare references ---------------------------------------------

test('graph: a local shadowing an export name does not keep the export alive', () => {
  const dir = mkRepo({
    'a.js': 'export function foo() { return 1; }\nexport function bar() { return 2; }\n',
    'b.js': "import { foo } from './a.js';\nconst bar = 99;\nconsole.log(foo(), bar);\n",
    'index.js': "import './b.js';\n",
    'package.json': JSON.stringify({ main: 'index.js' }),
  });
  const bar = findingsFor(dir).find((f) => f.symbol === 'bar');
  assert.ok(bar, 'bar must be flagged once the shadowing local no longer hides it');
  assert.equal(bar.grade, 'REVIEW');
});

test('graph: member use via a default/require binding still keeps the export alive', () => {
  const byCall = mkRepo({
    'a.js': 'export function foo() { return 1; }\nexport function bar() { return 2; }\n',
    'b.js': "import x from './a.js';\nconsole.log(x.bar());\n",
    'index.js': "import './b.js';\n",
    'package.json': JSON.stringify({ main: 'index.js' }),
  });
  assert.equal(findingsFor(byCall).find((f) => f.symbol === 'bar'), undefined, 'x.bar() must keep bar live');
  const byRead = mkRepo({
    'a.js': 'export function foo() { return 1; }\nexport function bar() { return 2; }\n',
    'b.js': "const x = require('./a.js');\nconst y = x.bar;\nconsole.log(y);\n",
    'index.js': "import './b.js';\n",
    'package.json': JSON.stringify({ main: 'index.js' }),
  });
  assert.equal(findingsFor(byRead).find((f) => f.symbol === 'bar'), undefined, 'const y = x.bar must keep bar live');
});

test('graph: a local plus a member call of the same name still keeps the export alive', () => {
  const dir = mkRepo({
    'a.js': 'export function foo() { return 1; }\nexport function bar() { return 2; }\n',
    'b.js': "import x from './a.js';\nconst bar = 99;\nconsole.log(x.bar(), bar);\n",
    'index.js': "import './b.js';\n",
    'package.json': JSON.stringify({ main: 'index.js' }),
  });
  assert.equal(findingsFor(dir).find((f) => f.symbol === 'bar'), undefined, 'x.bar() must rescue bar despite the shadowing local');
});

// --- Graph B3: named re-export vs module re-export -------------------------

test('graph: a named re-export of a same-stem symbol is not a module re-export', () => {
  const dir = mkRepo({
    'helper.js': 'export function helper() { return 1; }\nexport function other() { return 2; }\n',
    'index.js': "export { helper } from './helper.js';\n",
    'use.js': "import { helper } from './index.js';\nconst other = 99;\nconsole.log(helper(), other);\n",
    'package.json': JSON.stringify({ main: 'use.js' }),
  });
  const other = findingsFor(dir).find((f) => f.symbol === 'other');
  assert.ok(other, 'other must be flagged once the re-export no longer hides it');
  assert.equal(other.grade, 'REVIEW');
});

test('graph: a genuine module re-export still protects the module (typer colors)', () => {
  const dir = mkRepo({
    'pkg/__init__.py': 'from . import colors as colors\n',
    'pkg/colors.py': 'RED = 1\nBLUE = 2\n',
    'app.py': 'import pkg\nprint(pkg.colors.RED)\n',
  });
  const findings = findingsFor(dir);
  assert.equal(findings.find((f) => f.symbol === 'RED'), undefined, 'RED used via pkg.colors must stay live');
  const blue = findings.find((f) => f.symbol === 'BLUE');
  assert.ok(blue, 'BLUE must still be flagged');
  assert.equal(blue.grade, 'REVIEW', 'BLUE stays REVIEW as public API of a re-exported module');
  assert.match(blue.reason, /package re-export/);
});

// --- Fix B1 (Python): chained assignment ------------------------------------

test('fix: deleting one target of a chained assignment leaves a valid chain', () => {
  const bDead = mkRepo({
    'manage.py': '',
    'main.py': 'from mod import a\nprint(a)\n',
    'mod.py': 'def f():\n    return 1\n\na = b = f()\n',
  });
  const s1 = scan(bDead);
  assert.equal(s1.findings.find((f) => f.symbol === 'b').grade, 'SAFE');
  applyFix(bDead, s1.graph, s1.findings.filter((f) => f.grade === 'SAFE'));
  assert.equal(fs.readFileSync(path.join(bDead, 'mod.py'), 'utf8'), 'def f():\n    return 1\n\na = f()\n');

  const aDead = mkRepo({
    'manage.py': '',
    'main.py': 'from mod import b\nprint(b)\n',
    'mod.py': 'def f():\n    return 1\n\na = b = f()\n',
  });
  const s2 = scan(aDead);
  assert.equal(s2.findings.find((f) => f.symbol === 'a').grade, 'SAFE');
  applyFix(aDead, s2.graph, s2.findings.filter((f) => f.grade === 'SAFE'));
  assert.equal(fs.readFileSync(path.join(aDead, 'mod.py'), 'utf8'), 'def f():\n    return 1\n\nb = f()\n');
});

test('fix: deleting every target of a chained assignment removes the whole statement', () => {
  const dir = mkRepo({
    'manage.py': '',
    'main.py': 'import mod\nprint(mod)\n',
    'mod.py': 'def f():\n    return 1\n\na = b = f()\n',
  });
  const s = scan(dir);
  assert.equal(s.findings.filter((f) => f.symbol === 'a' || f.symbol === 'b').length, 2);
  applyFix(dir, s.graph, s.findings.filter((f) => f.grade === 'SAFE'));
  const src = fs.readFileSync(path.join(dir, 'mod.py'), 'utf8');
  assert.ok(!src.includes('a = b'), `chain statement must be gone, got: ${src}`);
  assert.ok(src.includes('def f()'), 'the live function must survive');
});

// --- Fix B2: no global blank-line collapse ----------------------------------

test('fix: --fix leaves string literals byte-identical', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({ main: 'index.js' }),
    'index.js': 'const s = `a\n\n\n\nb`;\nconsole.log(s);\nfunction deadFn() { return 1; }\nmodule.exports = {};\n',
  });
  const s = scan(dir);
  applyFix(dir, s.graph, s.findings.filter((f) => f.grade === 'SAFE'));
  const src = fs.readFileSync(path.join(dir, 'index.js'), 'utf8');
  assert.ok(src.includes('`a\n\n\n\nb`'), `template literal must be untouched, got: ${JSON.stringify(src)}`);
  assert.ok(!src.includes('deadFn'), 'the dead function must still be removed');
});

test('fix: mixed default + named import drops the empty braces', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({ main: 'index.js' }),
    'dep.js': 'export const def = 1;\nexport const a = 2;\n',
    'index.js': "import def, { a } from './dep.js';\nconsole.log(def);\n",
  });
  const s = scan(dir);
  applyFix(dir, s.graph, s.findings.filter((f) => f.grade === 'SAFE'));
  assert.equal(fs.readFileSync(path.join(dir, 'index.js'), 'utf8'), "import def from './dep.js';\nconsole.log(def);\n");
});

// --- Fix B3: commaRange across newlines --------------------------------------

test('fix: deleting the last declarator on its own line removes the comma too', () => {
  const dir = mkRepo({
    'A.java': 'public class A {\n  private int a = 1,\n    b = 2;\n  public int getA() { return a; }\n  public static void main(String[] args) { System.out.println(new A().getA()); }\n}\n',
  });
  const s = scan(dir, { javaSafe: true });
  assert.equal(s.findings.find((f) => f.symbol === 'b').grade, 'SAFE');
  applyFix(dir, s.graph, s.findings.filter((f) => f.grade === 'SAFE'));
  const src = fs.readFileSync(path.join(dir, 'A.java'), 'utf8');
  assert.ok(src.includes('private int a = 1;'), `no dangling comma may remain, got: ${JSON.stringify(src)}`);
  assert.ok(!src.includes('b = 2'), 'b must be gone');
});

test('fix: deleting the last destructured binding on its own line removes the comma too', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({ main: 'index.js' }),
    'index.js': 'function getObj() { return {}; }\nconst { a,\n  b } = getObj();\nconsole.log(a);\nmodule.exports = { getObj };\n',
  });
  const s = scan(dir);
  assert.equal(s.findings.find((f) => f.symbol === 'b').grade, 'SAFE');
  applyFix(dir, s.graph, s.findings.filter((f) => f.grade === 'SAFE'));
  const src = fs.readFileSync(path.join(dir, 'index.js'), 'utf8');
  assert.ok(src.includes('const { a } = getObj();'), `no dangling comma may remain, got: ${JSON.stringify(src)}`);
  assert.doesNotThrow(() => parseJsTs('index.js', src, '.js'), 'result must still parse');
});

// --- bindingForm skip (batch 21) + cascade dryRun (B11) ----------------------

test('fix: --fix --include-review refuses a binding-form definition and says why', () => {
  const dir = mkRepo({
    'manage.py': '',
    'mod.py': 'a, b = 1, 2\nprint(a)\n',
  });
  const s = scan(dir);
  const before = fs.readFileSync(path.join(dir, 'mod.py'), 'utf8');
  const result = applyFix(dir, s.graph, s.findings.filter((f) => f.grade === 'REVIEW'), { includeReview: true });
  assert.equal(fs.readFileSync(path.join(dir, 'mod.py'), 'utf8'), before, 'the unpacking statement must survive');
  assert.ok(result.changed.some((c) => c.file === 'mod.py' && /skipped b.*unpack/.test(c.error || '')),
    `the skip must be reported, got: ${JSON.stringify(result.changed)}`);
});

test('fix: applyFixCascade honours dryRun', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({ main: 'index.js' }),
    'index.js': 'function deadFn() { return 1; }\nconsole.log(1);\nmodule.exports = {};\n',
  });
  const before = fs.readFileSync(path.join(dir, 'index.js'), 'utf8');
  applyFixCascade(dir, () => scan(dir), { dryRun: true });
  assert.equal(fs.readFileSync(path.join(dir, 'index.js'), 'utf8'), before, 'dryRun must not change any file');
});
