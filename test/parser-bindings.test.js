'use strict';

/**
 * Parser binding fixes (local-first fix pass, 1 Dec 2026):
 * syntax-error fail-open, multi-declarator exports, empty re-exports,
 * destructured bindings, Python unpacking / walrus / for / with / except
 * targets, __all__ from the AST, single string records, dynamic-call
 * callee matching, and REVIEW-at-most grading for bindings --fix
 * cannot delete alone. Batch 23 adds Python match-case bindings and
 * comprehension-target scoping to the same set. Batch 24 adds
 * value-pattern dotted names (`case Color.RED:`) as attribute-style
 * references, never bare reads. Batch 32 adds `export default <name>;`
 * as a named default export (the definition is marked exported +
 * isDefault, and the statement is not a use of it).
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

// --- B9: Python match-case bindings ----------------------------------------

test('py: match-case capture names are definitions, not self-references', () => {
  const parsed = parsePy('t.py',
    'def handle(x):\n'
    + '    match x:\n'
    + '        case [a, b]:\n'
    + '            print(a, b)\n'
    + '        case Point(alpha=px, beta=py):\n'
    + '            print(px, py)\n'
    + '        case {"k": v}:\n'
    + '            print(v)\n'
    + '        case [first, *rest]:\n'
    + '            print(first, rest)\n'
    + '        case Point() as p:\n'
    + '            print(p)\n'
    + '        case (u, v):\n'
    + '            print(u, v)\n'
    + '        case Color.RED:\n'
    + '            print("red")\n'
    + '        case y if y > 0:\n'
    + '            print(y)\n'
    + '        case _:\n'
    + '            pass\n', 't.py');
  for (const name of ['a', 'b', 'px', 'py', 'v', 'first', 'rest', 'p', 'u', 'y']) {
    assert.ok(defNames(parsed).includes(name), `${name} must be a definition`);
  }
  // A value pattern binds nothing; the class name is a reference.
  assert.ok(!defNames(parsed).includes('Color') && !defNames(parsed).includes('RED'), 'a value pattern binds nothing');
  assert.ok(parsed.references.has('Color'), 'the class in a value pattern is a reference');
  assert.ok(!defNames(parsed).includes('_'), 'the wildcard binds nothing');
  // Keyword names name a field of the class, not a variable: they must
  // never keep a same-named variable alive.
  assert.ok(parsed.references.has('alpha') && parsed.references.has('beta'), 'keyword names are attribute-style references');
  assert.ok(!parsed.bareReferences.includes('alpha') && !parsed.bareReferences.includes('beta'), 'keyword names must not be bare references');
  // The guard reads the capture it guards.
  assert.ok(parsed.references.has('y'), 'the guard reads the capture');
  // Every capture is a local of the enclosing function, with bindingForm.
  for (const d of parsed.definitions.filter((x) => ['a', 'px', 'v', 'p', 'y'].includes(x.name))) {
    assert.equal(d.bindingForm, 'match', `${d.name} must carry bindingForm 'match'`);
    assert.equal(d.local, true, `${d.name} must be a local`);
  }

  // An unread capture must not reference itself.
  const unused = parsePy('t.py',
    'def f(x):\n'
    + '    match x:\n'
    + '        case [dead1, dead2]:\n'
    + '            print("nothing")\n'
    + '        case Point(x=dead3):\n'
    + '            print("nothing")\n', 't.py');
  for (const name of ['dead1', 'dead2', 'dead3']) {
    assert.ok(defNames(unused).includes(name), `${name} must be a definition`);
    assert.ok(!unused.references.has(name), `${name} must not reference itself`);
  }

  // A module-level capture is a module binding.
  const moduleLevel = parsePy('t.py', 'match x:\n    case [a, b]:\n        print(a, b)\n', 't.py');
  const aDef = moduleLevel.definitions.find((d) => d.name === 'a');
  assert.ok(aDef, 'module-level capture must be a definition');
  assert.equal(aDef.exported, true, 'module-level capture is a module binding');
  assert.equal(aDef.local, false);
});

test('py: unused match-case bindings grade REVIEW, never SAFE', () => {
  const dir = mkRepo({
    'manage.py': '',
    'mod.py': 'def handle(x):\n'
      + '    match x:\n'
      + '        case [dead1, dead2]:\n'
      + '            print("unused")\n'
      + '        case Point(x=dead3):\n'
      + '            print("unused")\n'
      + '        case (dead4, dead5):\n'
      + '            print("unused")\n'
      + '        case [live1, live2]:\n'
      + '            print(live1, live2)\n',
  });
  const before = scan(dir);
  for (const symbol of ['dead1', 'dead2', 'dead3', 'dead4', 'dead5']) {
    const f = before.findings.find((x) => x.symbol === symbol);
    assert.ok(f, `${symbol} must be flagged`);
    assert.equal(f.grade, 'REVIEW', `${symbol} must be REVIEW, not SAFE`);
    assert.match(f.reason, /match-case/, `${symbol} reason must name the binding form`);
  }
  assert.equal(before.findings.find((x) => x.symbol === 'live1'), undefined, 'a used capture must not be flagged');
  assert.equal(before.findings.find((x) => x.symbol === 'live2'), undefined, 'a used capture must not be flagged');
  // --fix refuses a match binding even under --include-review: removing
  // the name alone would corrupt the pattern.
  const deadFinding = before.findings.find((x) => x.symbol === 'dead1');
  const result = applyFix(dir, before.graph, [deadFinding], { includeReview: true });
  assert.equal(result.appliedCount, 0, 'a match binding must not be deleted');
  assert.ok(result.changed.some((c) => c.error && /match binding cannot be deleted alone/.test(c.error)), 'the refusal must name the binding form');
  const src = fs.readFileSync(path.join(dir, 'mod.py'), 'utf8');
  assert.ok(src.includes('case [dead1, dead2]:'), 'the case must survive intact');
});

// --- B11: Python value-pattern dotted names --------------------------------

test('py: value-pattern member names are attribute-style references, never bare reads', () => {
  const parsed = parsePy('t.py',
    'def handle(x):\n'
    + '    match x:\n'
    + '        case Color.RED:\n'
    + '            return 1\n'
    + '        case mod.Color.GREEN:\n'
    + '            return 2\n'
    + '        case [Color.BLUE, y]:\n'
    + '            return y\n'
    + '        case z if z == Color.RED:\n'
    + '            return 3\n'
    + '        case mod.Point(x=px):\n'
    + '            return px\n', 't.py');
  // Member names still count for the cross-file attribute rule.
  for (const name of ['RED', 'GREEN', 'BLUE', 'Point']) {
    assert.ok(parsed.references.has(name), `${name} must be a reference`);
    assert.ok(!parsed.bareReferences.includes(name), `${name} must not be a bare reference`);
  }
  // Only the first part of a dotted name is a bare read (the base object).
  assert.ok(parsed.bareReferences.includes('Color'), 'the pattern base is a bare read');
  assert.ok(parsed.bareReferences.includes('mod'), 'the dotted base is a bare read');
  // A guard is a regular expression, not a pattern: its dotted name is
  // a normal attribute node and behaves the same way.
  assert.ok(parsed.references.has('z'), 'the guard reads the capture');
});

test('py: a local named after a value-pattern member is flagged', () => {
  const dir = mkRepo({
    'manage.py': 'from mod import handle\n\nprint(handle(1))\n',
    'mod.py': 'class Color:\n'
      + '    RED = 1\n'
      + '\n'
      + 'def handle(x):\n'
      + '    RED = 5\n'
      + '    match x:\n'
      + '        case Color.RED:\n'
      + '            return 1\n'
      + '    return 0\n',
  });
  const before = scan(dir);
  const f = before.findings.find((x) => x.symbol === 'RED');
  assert.ok(f, 'the local RED must be flagged — case Color.RED reads the member, not the local');
  assert.equal(f.grade, 'SAFE', 'the local RED must be SAFE');
  assert.equal(before.findings.find((x) => x.symbol === 'Color'), undefined, 'Color is read as the pattern base and must not be flagged');
});

// --- B10: Python comprehension targets ---------------------------------------

test('py: comprehension targets do not shadow module names', () => {
  const list = parsePy('t.py', 'k = 5\nxs = [1, 2]\nys = [k for k in xs]\n', 't.py');
  assert.ok(defNames(list).includes('k'), 'module k must be a definition');
  assert.ok(!list.references.has('k'), 'comprehension reads of k must not count as uses of module k');
  assert.ok(list.references.has('xs'), 'the iterable is a real reference');

  // The iterable is evaluated in the enclosing scope: `[k for k in k]`
  // reads the outer k.
  const selfIterable = parsePy('t.py', 'k = 5\nys = [k for k in k]\n', 't.py');
  assert.ok(selfIterable.references.has('k'), 'the iterable k must count as a use of outer k');

  // Dict / set / generator comprehensions, and multi-target clauses.
  const shapes = parsePy('t.py', 'pairs = []\nzs = {m: n for m, n in pairs}\nss = {q for q in qs}\ngs = (w for w in ws)\n', 't.py');
  for (const name of ['m', 'n', 'q', 'w']) assert.ok(!shapes.references.has(name), `${name} must not leak into references`);
  assert.ok(shapes.references.has('pairs') && shapes.references.has('qs') && shapes.references.has('ws'), 'iterables are real references');

  // An if condition and a later clause's iterable see earlier targets.
  const cond = parsePy('t.py', 'xs = [1, 2]\nys = [x for x in xs if x > 1]\n', 't.py');
  assert.ok(!cond.references.has('x'), 'the if condition reads the comprehension x');
  const chained = parsePy('t.py', 'xs = [[1]]\nys = [y for x in xs for y in x]\n', 't.py');
  assert.ok(!chained.references.has('y'), 'the element reads the comprehension y');
  assert.ok(!chained.references.has('x'), 'the second iterable reads the first clause x');
  assert.ok(chained.references.has('xs'), 'the first iterable is a real reference');

  // Nested comprehensions: the inner iterable reads the outer target.
  const nested = parsePy('t.py', 'xs = [1]\nys = [[y for y in x] for x in xs]\n', 't.py');
  assert.ok(!nested.references.has('y'), 'the inner element reads the inner y');
  assert.ok(!nested.references.has('x'), 'the inner iterable reads the outer x');
  assert.ok(nested.references.has('xs'), 'the outer iterable is a real reference');
});

test('js: export default <identifier> marks the definition exported, not used (batch 32)', () => {
  // `export default SvgLink;` used to count as a use of SvgLink AND
  // leave it unexported, so the symbol got no finding at all (umami
  // svg/Link.tsx, batch 31 fixture). It must behave like
  // `export { SvgLink }`: exported + isDefault, no reference.
  const named = parseJsTs('t.js', 'function SvgLink() { return 1; }\nexport default SvgLink;\n', '.js');
  const def = named.definitions.find((d) => d.name === 'SvgLink');
  assert.ok(def, 'SvgLink must be a definition');
  assert.equal(def.exported, true, 'export default SvgLink must mark the definition exported');
  assert.equal(def.isDefault, true, 'export default SvgLink must mark the definition isDefault');
  assert.deepEqual(named.exports, [{ name: 'default', local: 'SvgLink', kind: 'default', range: named.exports[0].range, isDefault: true }]);
  assert.ok(!named.references.has('SvgLink'), 'the export statement must not count as a use of SvgLink');

  // Any other default value is a genuine expression: its identifiers
  // are real uses, and nothing is marked exported.
  const called = parseJsTs('t.js', 'function foo() {}\nexport default foo();\n', '.js');
  assert.ok(called.references.has('foo'), 'export default foo() must count as a use of foo');
  assert.equal(called.definitions[0].exported, false, 'a called default value exports nothing');
  const member = parseJsTs('t.js', 'const foo = {};\nexport default foo.bar;\n', '.js');
  assert.ok(member.references.has('foo'), 'export default foo.bar must count as a use of foo');
  const literal = parseJsTs('t.js', 'export default 42;\n', '.js');
  assert.deepEqual(literal.exports.map((e) => e.local), ['default'], 'a literal default export keeps the old default/default shape');

  // Re-exporting an import IS a use of the imported binding.
  const reexport = parseJsTs('t.js', "import foo from './x';\nexport default foo;\n", '.js');
  assert.ok(reexport.references.has('foo'), 'export default foo must count as a use of the imported foo');
});

test('js: a named default export grades like any other exported symbol (batch 32)', () => {
  const dir = mkRepo({
    'package.json': '{ "name": "probe", "type": "module", "main": "index.js" }',
    'index.js': "import { liveFn } from './a.js';\nliveFn();\n",
    'a.js': 'export function liveFn() { return 1; }\nfunction SvgLink() { return 1; }\nexport default SvgLink;\n',
  });
  const { findings } = scan(dir);
  const svg = findings.find((x) => x.symbol === 'SvgLink');
  assert.ok(svg, 'SvgLink must get a finding — it was invisible before the fix');
  assert.equal(svg.grade, 'REVIEW', 'an exported symbol no file imports is REVIEW');
  assert.equal(svg.reason, 'exported but never imported by any file in the repo', 'same reason as export { SvgLink }');

  // Guard: imported as the default, it stays live.
  const dir2 = mkRepo({
    'package.json': '{ "name": "probe", "type": "module", "main": "index.js" }',
    'index.js': "import SvgLink from './a.js';\nimport { liveFn } from './a.js';\nliveFn();\nconsole.log(SvgLink);\n",
    'a.js': 'export function liveFn() { return 1; }\nfunction SvgLink() { return 1; }\nexport default SvgLink;\n',
  });
  const { findings: findings2 } = scan(dir2);
  assert.equal(findings2.find((x) => x.symbol === 'SvgLink'), undefined, 'a default-imported SvgLink must stay live');
});

test('py: a module name shadowed by a comprehension is still flagged', () => {
  const dir = mkRepo({
    'manage.py': '',
    'mod.py': 'k = 5\nxs = [1, 2]\nys = [k for k in xs]\nprint(ys)\n',
  });
  const { findings } = scan(dir);
  const kFinding = findings.find((x) => x.symbol === 'k');
  assert.ok(kFinding, 'module k must be flagged — the comprehension reads its own k, not the module k');
  assert.equal(kFinding.grade, 'SAFE', 'an unused module variable in an app repo is SAFE to delete');

  // Guard: when the comprehension's iterable really reads the module
  // name, it stays live.
  const dir2 = mkRepo({
    'manage.py': '',
    'mod.py': 'k = [1, 2]\nys = [v for v in k]\nprint(ys)\n',
  });
  const { findings: findings2 } = scan(dir2);
  assert.equal(findings2.find((x) => x.symbol === 'k'), undefined, 'k read by the iterable must stay live');
});
