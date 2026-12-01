'use strict';

/**
 * Parser binding fixes (local-first fix pass, 1 Dec 2026):
 * syntax-error fail-open, multi-declarator exports, empty re-exports,
 * destructured bindings, Python unpacking / walrus / for / with / except
 * targets, __all__ from the AST, single string records, dynamic-call
 * callee matching, and REVIEW-at-most grading for bindings --fix
 * cannot delete alone.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseJsTs } = require('../src/parse-js');
const { parsePy } = require('../src/parse-py');
const { scan } = require('../src/index');
const { applyFix } = require('../src/fix');

function mkRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-bindings-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return dir;
}

function defNames(parsed) {
  return parsed.definitions.map((d) => d.name);
}

// --- B1: syntax-error fail-open ------------------------------------------

test('js: a file with a syntax error fails open (no partial findings)', () => {
  const parsed = parseJsTs('t.js', 'import { used } from "./a";\nconst broken = ;\nexport const dead = 1;\nconst s = "keepme";\n', '.js');
  assert.equal(parsed.hasErrors, true, 'hasErrors must be set');
  assert.deepEqual(parsed.definitions, [], 'no definitions from a broken parse');
  assert.deepEqual(parsed.imports, [], 'no imports from a broken parse');
  assert.ok(parsed.strings.some((s) => s.includes('keepme')), 'strings still protect names elsewhere');
});

test('py: a file with a syntax error fails open (no partial findings)', () => {
  const parsed = parsePy('t.py', 'import os\nx = \ndef dead():\n    pass\ns = "keepme"\n', 't.py');
  assert.equal(parsed.hasErrors, true, 'hasErrors must be set');
  assert.deepEqual(parsed.definitions, [], 'no definitions from a broken parse');
  assert.deepEqual(parsed.imports, [], 'no imports from a broken parse');
  assert.ok(parsed.strings.some((s) => s.includes('keepme')), 'strings still protect names elsewhere');
});

// --- B2: multi-declarator exports ----------------------------------------

test('js: export const a = 1, b = 2 exports both names', () => {
  const parsed = parseJsTs('t.js', 'export const a = 1, b = 2;\n', '.js');
  assert.deepEqual(parsed.exports.map((e) => e.name), ['a', 'b']);
  for (const d of parsed.definitions) assert.equal(d.exported, true, `${d.name} must be exported`);
});

// --- B3: empty re-export --------------------------------------------------

test('js: export {} from does not inherit previous export names', () => {
  const parsed = parseJsTs('t.js', "export { a } from './a';\nexport {} from './b';\n", '.js');
  assert.equal(parsed.imports.length, 2);
  assert.deepEqual(parsed.imports[0].names, [{ imported: 'a', local: 'a', kind: 'named' }]);
  assert.deepEqual(parsed.imports[1].names, [], 'empty clause binds no names');
  assert.equal(parsed.imports[1].source, './b');
});

// --- B4: destructured bindings --------------------------------------------

test('js: destructured bindings are definitions, not self-references', () => {
  const parsed = parseJsTs('t.js',
    'const { dead, x: renamed, ...rest } = obj;\n'
    + 'const [a, , b = 1, ...tail] = arr;\n'
    + 'const { x: { y } } = o;\n', '.js');
  for (const name of ['dead', 'renamed', 'rest', 'a', 'b', 'tail', 'y']) {
    assert.ok(defNames(parsed).includes(name), `${name} must be a definition`);
    assert.ok(!parsed.references.has(name), `${name} must not reference itself`);
  }
});

test('js: --fix removes one object-destructured binding and keeps the rest', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({ main: 'index.js' }),
    'index.js': 'function getObj() { return {}; }\nconst { dead, live } = getObj();\nconsole.log(live);\nmodule.exports = { getObj };\n',
  });
  const before = scan(dir);
  const deadFinding = before.findings.find((f) => f.symbol === 'dead');
  assert.ok(deadFinding, 'dead binding must be flagged');
  assert.equal(deadFinding.grade, 'SAFE', 'object-pattern binding is safely removable');
  const result = applyFix(dir, before.graph, before.findings.filter((f) => f.grade === 'SAFE'));
  assert.equal(result.appliedCount, 1);
  const src = fs.readFileSync(path.join(dir, 'index.js'), 'utf8');
  assert.ok(src.includes('const { live } = getObj();'), `only dead must go, got: ${src}`);
  assert.doesNotThrow(() => parseJsTs('index.js', src, '.js'), 'result must still parse');
});

test('js: --fix removes one declarator of const a = 1, b = 2 and keeps the other', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({ main: 'index.js' }),
    'index.js': 'const a = 1, b = 2;\nconsole.log(a);\nmodule.exports = {};\n',
  });
  const before = scan(dir);
  const bFinding = before.findings.find((f) => f.symbol === 'b');
  assert.ok(bFinding, 'b must be flagged');
  assert.equal(bFinding.grade, 'SAFE');
  const result = applyFix(dir, before.graph, before.findings.filter((f) => f.grade === 'SAFE'));
  assert.equal(result.appliedCount, 1);
  const src = fs.readFileSync(path.join(dir, 'index.js'), 'utf8');
  assert.ok(src.includes('const a = 1;'), `a must survive intact, got: ${src}`);
  assert.ok(!src.includes('b = 2'), 'b must be gone');
  assert.doesNotThrow(() => parseJsTs('index.js', src, '.js'), 'result must still parse');
});

test('js: array-destructured bindings are REVIEW, never SAFE', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({ main: 'index.js' }),
    'index.js': 'function getArr() { return [1, 2]; }\nconst [a, b] = getArr();\nconsole.log(a);\nmodule.exports = { getArr };\n',
  });
  const { findings } = scan(dir);
  const bFinding = findings.find((f) => f.symbol === 'b');
  assert.ok(bFinding, 'b must be flagged');
  assert.equal(bFinding.grade, 'REVIEW', 'removing b would shift later elements');
  assert.match(bFinding.reason, /array-destructured/);
});

// --- B5: Python binding targets --------------------------------------------

test('py: unpacking, walrus, for, with and except targets are definitions', () => {
  const unpacked = parsePy('t.py', 'a, b = 1, 2\n', 't.py');
  assert.deepEqual(defNames(unpacked), ['a', 'b']);
  assert.ok(!unpacked.references.has('a') && !unpacked.references.has('b'), 'targets must not self-reference');

  const walrus = parsePy('t.py', 'if (x := foo()):\n    pass\n', 't.py');
  assert.ok(defNames(walrus).includes('x'), 'walrus target must be a definition');
  assert.ok(!walrus.references.has('x'), 'walrus target must not self-reference');
  assert.ok(walrus.references.has('foo'), 'the walrus value is a real reference');

  const loop = parsePy('t.py', 'for k, v in xs:\n    pass\n', 't.py');
  assert.deepEqual(defNames(loop), ['k', 'v']);
  assert.ok(!loop.references.has('k') && !loop.references.has('v'), 'for targets must not self-reference');
  assert.ok(loop.references.has('xs'), 'the iterable is a real reference');

  const withAlias = parsePy('t.py', 'with open(f) as fh:\n    pass\n', 't.py');
  assert.ok(defNames(withAlias).includes('fh'), 'with alias must be a definition');
  assert.ok(!withAlias.references.has('fh'), 'with alias must not self-reference');

  const exceptAlias = parsePy('t.py', 'try:\n    pass\nexcept E as e:\n    pass\n', 't.py');
  assert.ok(defNames(exceptAlias).includes('e'), 'except alias must be a definition');
  assert.ok(!exceptAlias.references.has('e'), 'except alias must not self-reference');
});

test('py: binding-form targets grade REVIEW, never SAFE', () => {
  // A manage.py makes this an app repo (discover.js fileKind): in an
  // app there is no public surface to protect, so the exported
  // branches do not fire and the binding-form reason is what surfaces.
  const dir = mkRepo({
    'manage.py': '',
    'mod.py': 'a, b = 1, 2\nxs = [1, 2]\nfor k in xs:\n    pass\nif (w := 1):\n    pass\n',
  });
  const { findings } = scan(dir);
  for (const [symbol, word] of [['a', 'unpacking'], ['b', 'unpacking'], ['k', 'for-loop'], ['w', 'walrus']]) {
    const f = findings.find((x) => x.symbol === symbol);
    assert.ok(f, `${symbol} must be flagged`);
    assert.equal(f.grade, 'REVIEW', `${symbol} must be REVIEW, not SAFE`);
    assert.match(f.reason, new RegExp(word), `${symbol} reason must name the binding form`);
  }
});

// --- B6: __all__ from the AST ----------------------------------------------

test('py: __all__ comes from the top-level AST assignment only', () => {
  const fromDocstring = parsePy('t.py', '"""__all__ = ["phantom"]"""\n', 't.py');
  assert.ok(!fromDocstring.exports.some((e) => e.name === 'phantom'), 'docstring __all__ must not export');

  const two = parsePy('t.py', '__all__ = ["a"]\n__all__ = ["b"]\n', 't.py');
  assert.ok(two.exports.some((e) => e.name === 'a'), 'first __all__ honoured');
  assert.ok(two.exports.some((e) => e.name === 'b'), 'second __all__ honoured');

  const augmented = parsePy('t.py', '__all__ = ["a"]\n__all__ += ["b"]\n', 't.py');
  assert.ok(augmented.exports.some((e) => e.name === 'a'), 'plain __all__ honoured');
  assert.ok(augmented.exports.some((e) => e.name === 'b'), 'augmented __all__ honoured');

  const local = parsePy('t.py', 'def f():\n    __all__ = ["x"]\n', 't.py');
  assert.ok(!local.exports.some((e) => e.name === 'x'), 'local __all__ must not export');

  const top = parsePy('t.py', '__all__ = ["a", "b"]\n', 't.py');
  assert.ok(top.exports.some((e) => e.name === 'a') && top.exports.some((e) => e.name === 'b'), 'top-level __all__ honoured');
});

// --- B7: single string records ----------------------------------------------

test('py: each string literal is recorded once', () => {
  const parsed = parsePy('t.py', 's = "%(x)s" % d\n', 't.py');
  assert.deepEqual(parsed.strings, ['"%(x)s"']);
});

// --- B8: dynamic-call callee -------------------------------------------------

test('py: dynamic calls match the full callee', () => {
  const parsed = parsePy('t.py',
    'importlib.import_module("mod")\n'
    + 'obj.getattr("x")\n'
    + 'getattr(o, "y")\n'
    + '__import__("m")\n'
    + 'obj.eval("1")\n', 't.py');
  assert.equal(parsed.dynamic, true);
  assert.equal(parsed.dynamicReasons.length, 3, `expected 3 dynamic reasons, got: ${parsed.dynamicReasons}`);
  assert.ok(parsed.dynamicReasons.some((r) => r.includes('importlib.import_module')), 'importlib must count');
  assert.ok(parsed.dynamicReasons.some((r) => r.includes('getattr') && r.includes('line 3')), 'bare getattr must count');
  assert.ok(parsed.dynamicReasons.some((r) => r.includes('__import__')), '__import__ must count');
  assert.ok(!parsed.dynamicReasons.some((r) => r.includes('line 2')), 'obj.getattr must not count');
  assert.ok(!parsed.dynamicReasons.some((r) => r.includes('line 5')), 'obj.eval must not count');
});
