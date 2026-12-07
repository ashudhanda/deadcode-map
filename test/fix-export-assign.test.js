'use strict';

/**
 * Batch 66 — close the batch-53 §5 leftovers: `exports.X = ...` /
 * `module.exports.X = ...` assignments and Python `__all__` entries.
 *
 * The parser recorded no export entry for either shape, so the
 * definition never got a finding at all: the assignment's right-hand
 * side counted as a use (`exports.deadFn = deadFn` kept deadFn
 * alive), and every `__all__` string addRef'd its name (so a local
 * definition listed in `__all__` looked used too). Both now grade
 * REVIEW as exported-but-unimported public names, and --fix
 * --include-review removes the definition with its export (the
 * assignment statement, or the `"name"` string from `__all__`).
 *
 * The same batch fixes the aliased-export credit gap the new export
 * entries exposed: an importer names the EXPORT name (`live`), the
 * usage map is keyed by the LOCAL name (`liveFn`), so a live aliased
 * export graded REVIEW "exported but never imported" even while
 * imported — through a named import (`module.exports = { live:
 * liveFn }` + `const { live } = require(...)`) and through member
 * use (`mod.live()`). The graph now translates export names to
 * locals for both channels, and fix.js's unlink guard looks usage
 * up by local name too.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scan } = require('../src/index');
const { applyFix } = require('../src/fix');
const { hasSyntaxErrors: hasJsSyntaxErrors } = require('../src/parse-js');
const { hasSyntaxErrors: hasPySyntaxErrors } = require('../src/parse-py');

function writeFile(dir, rel, content) {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

function readFile(dir, rel) {
  return fs.readFileSync(path.join(dir, rel), 'utf8');
}

function finding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

function fixReview(dir, before) {
  return applyFix(dir, before.graph,
    before.findings.filter((f) => f.grade === 'SAFE' || f.grade === 'REVIEW'),
    { includeReview: true });
}

function assertJsParsesOk(dir, rel) {
  assert.equal(hasJsSyntaxErrors(readFile(dir, rel), '.js'), false, `${rel} must still parse after --fix`);
}

function assertPyParsesOk(dir, rel) {
  assert.equal(hasPySyntaxErrors(readFile(dir, rel)), false, `${rel} must still parse after --fix`);
}

// Live entry point so the cascade does not discount the importer's
// usage: an importer that is itself a dead file keeps nothing alive.
const PKG = '{"name": "probe", "version": "1.0.0", "type": "commonjs", "main": "index.js"}\n';

test('exports.X assignment: dead export grades REVIEW and --fix removes the definition with its assignment', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixassign-case1-'));
  writeFile(dir, 'package.json', PKG);
  writeFile(dir, 'mixed.js',
    'function deadFn() { return 1; }\n'
    + 'exports.deadFn = deadFn;\n'
    + 'function liveFn() { return 2; }\n'
    + 'module.exports.liveFn = liveFn;\n');
  writeFile(dir, 'index.js', "const mod = require('./mixed.js');\nconsole.log(mod.liveFn());\n");
  const before = scan(dir);
  const dead = finding(before.findings, 'mixed.js', 'deadFn');
  assert.ok(dead, 'deadFn must get a finding (it was invisible before batch 66)');
  assert.equal(dead.grade, 'REVIEW', 'an exported-but-unimported symbol grades REVIEW, not SAFE');
  assert.equal(dead.reason, 'exported but never imported by any file in the repo');
  assert.equal(finding(before.findings, 'mixed.js', 'liveFn'), undefined, 'liveFn is imported by the live entry point');
  const result = fixReview(dir, before);
  assert.equal(result.appliedCount, 1, 'exactly the dead function must be removed');
  assert.equal(readFile(dir, 'mixed.js'),
    'function liveFn() { return 2; }\nmodule.exports.liveFn = liveFn;\n',
    'the definition AND its exports.deadFn assignment must go, the live export stays');
  assertJsParsesOk(dir, 'mixed.js');
});

test('module.exports.X assignment: same shape, and an anonymous export has no symbol finding', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixassign-case2-'));
  writeFile(dir, 'package.json', PKG);
  writeFile(dir, 'mixed.js',
    'function deadFn() { return 1; }\n'
    + 'module.exports.deadFn = deadFn;\n'
    + 'exports.anon = function() { return 3; };\n'
    + 'function liveFn() { return 2; }\n'
    + 'module.exports.liveFn = liveFn;\n');
  writeFile(dir, 'index.js', "const mod = require('./mixed.js');\nconsole.log(mod.liveFn());\n");
  const before = scan(dir);
  const dead = finding(before.findings, 'mixed.js', 'deadFn');
  assert.ok(dead && dead.grade === 'REVIEW', 'deadFn via module.exports.X grades REVIEW');
  assert.equal(finding(before.findings, 'mixed.js', 'anon'), undefined,
    'an anonymous function assigned to exports.X binds no local definition — the file finding covers it');
  const result = fixReview(dir, before);
  assert.equal(readFile(dir, 'mixed.js'),
    'exports.anon = function() { return 3; };\n'
    + 'function liveFn() { return 2; }\n'
    + 'module.exports.liveFn = liveFn;\n');
  assertJsParsesOk(dir, 'mixed.js');
});

test('aliased export stays live through member use: exports.aliased = aliasedLive + mod.aliased()', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixassign-case3-'));
  writeFile(dir, 'package.json', PKG);
  writeFile(dir, 'mixed.js',
    'function aliasedLive() { return 3; }\n'
    + 'exports.aliased = aliasedLive;\n'
    + 'function deadFn() { return 1; }\n'
    + 'exports.dead = deadFn;\n');
  writeFile(dir, 'index.js', "const mod = require('./mixed.js');\nconsole.log(mod.aliased());\n");
  const before = scan(dir);
  assert.equal(finding(before.findings, 'mixed.js', 'aliasedLive'), undefined,
    'aliasedLive is used via mod.aliased() — the graph must translate the export name to the local');
  const dead = finding(before.findings, 'mixed.js', 'deadFn');
  assert.ok(dead && dead.grade === 'REVIEW', 'the unimported alias deadFn still grades REVIEW');
});

test('aliased export stays live through a named import: module.exports = { live: liveFn } + const { live } = require(...)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixassign-case4-'));
  writeFile(dir, 'package.json', PKG);
  writeFile(dir, 'pair.js',
    'function liveFn() { return 1; }\n'
    + 'function deadFn() { return 2; }\n'
    + 'module.exports = { live: liveFn, dead: deadFn };\n');
  writeFile(dir, 'index.js', "const { live } = require('./pair.js');\nconsole.log(live());\n");
  const before = scan(dir);
  assert.equal(finding(before.findings, 'pair.js', 'liveFn'), undefined,
    'liveFn is imported as live — the named-import channel must translate the export name to the local');
  const dead = finding(before.findings, 'pair.js', 'deadFn');
  assert.ok(dead && dead.grade === 'REVIEW', 'the unimported pair value deadFn still grades REVIEW');
});

test('ESM alias stays live: export { liveFn as live } + import { live }', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixassign-case5-'));
  writeFile(dir, 'package.json', '{"name": "probe", "version": "1.0.0", "type": "module"}\n');
  writeFile(dir, 'esm.mjs',
    'function liveFn() { return 1; }\n'
    + 'function deadFn() { return 2; }\n'
    + 'export { liveFn as live, deadFn as dead };\n');
  writeFile(dir, 'index.mjs', "import { live } from './esm.mjs';\nconsole.log(live());\n");
  const before = scan(dir);
  assert.equal(finding(before.findings, 'esm.mjs', 'liveFn'), undefined,
    'liveFn is imported as live');
  const dead = finding(before.findings, 'esm.mjs', 'deadFn');
  assert.ok(dead && dead.grade === 'REVIEW', 'the unimported alias deadFn still grades REVIEW');
});

test('re-export of an import stays live: exports.helper = helper keeps the require alive', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixassign-case6-'));
  writeFile(dir, 'package.json', PKG);
  writeFile(dir, 'helper.js', 'function helperFn() { return 9; }\nmodule.exports = helperFn;\n');
  writeFile(dir, 'mixed.js', "const helper = require('./helper.js');\nexports.helper = helper;\n");
  writeFile(dir, 'index.js', "const mod = require('./mixed.js');\nconsole.log(typeof mod.helper);\n");
  const before = scan(dir);
  assert.equal(finding(before.findings, 'mixed.js', 'helper'), undefined,
    're-exporting an import is a use of the import, not an export of a local');
  assert.equal(finding(before.findings, 'helper.js', 'helperFn'), undefined,
    'helperFn is reached through the re-export');
});

test('shorthand inside an exports-assignment object is a use: exports.obj = { bar } keeps bar alive', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixassign-case7-'));
  writeFile(dir, 'package.json', PKG);
  writeFile(dir, 'mixed.js',
    'function bar() { return 1; }\n'
    + 'exports.obj = { bar };\n');
  // The entry point imports the module but never calls bar — bar's
  // only "use" is the shorthand inside the exported object, so the
  // old code graded it SAFE (deleting bar would break exports.obj).
  writeFile(dir, 'index.js', "const mod = require('./mixed.js');\nconsole.log(typeof mod.obj);\n");
  const before = scan(dir);
  assert.equal(finding(before.findings, 'mixed.js', 'bar'), undefined,
    'bar is the exported object\'s value — the old /^exports\\./ prefix match wrongly excluded it and graded bar SAFE');
});

test('comma-shared export assignment is skipped, never half-deleted', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixassign-case8-'));
  writeFile(dir, 'package.json', PKG);
  writeFile(dir, 'mixed.js',
    'function foo() { return 1; }\n'
    + 'function bar() { return 2; }\n'
    + 'exports.a = foo, exports.b = bar;\n'
    + 'function liveFn() { return 3; }\n'
    + 'module.exports.liveFn = liveFn;\n');
  writeFile(dir, 'index.js', "const mod = require('./mixed.js');\nconsole.log(mod.liveFn());\n");
  const before = scan(dir);
  assert.ok(finding(before.findings, 'mixed.js', 'foo'), 'foo grades REVIEW through the shared assignment');
  const original = readFile(dir, 'mixed.js');
  const result = fixReview(dir, before);
  assert.equal(readFile(dir, 'mixed.js'), original,
    'the shared line must survive untouched — deleting to end-of-line would eat the live sibling');
  assert.ok(result.changed.some((c) => c.error && c.error.includes('foo')),
    '--fix must report why foo was skipped, not silently drop it');
  assertJsParsesOk(dir, 'mixed.js');
});

test('Python __all__: listed local definitions grade REVIEW and --fix removes the definition with its list entry', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixassign-case9-'));
  writeFile(dir, 'mod.py',
    'def dead_fn():\n'
    + '    return 1\n'
    + '\n'
    + 'def live_fn():\n'
    + '    return 2\n'
    + '\n'
    + '__all__ = ["dead_fn", "live_fn"]\n');
  writeFile(dir, '__main__.py', 'from mod import live_fn\nprint(live_fn())\n');
  const before = scan(dir);
  const dead = finding(before.findings, 'mod.py', 'dead_fn');
  assert.ok(dead, 'dead_fn must get a finding (it was invisible before batch 66)');
  assert.equal(dead.grade, 'REVIEW', 'a __all__-listed public name grades REVIEW, not SAFE');
  assert.equal(finding(before.findings, 'mod.py', 'live_fn'), undefined, 'live_fn is imported by the live entry point');
  const result = fixReview(dir, before);
  assert.equal(result.appliedCount, 1, 'exactly the dead function must be removed');
  assert.equal(readFile(dir, 'mod.py'),
    '\ndef live_fn():\n    return 2\n\n__all__ = ["live_fn"]\n',
    'the definition AND its "dead_fn" string must go, the live entry stays');
  assertPyParsesOk(dir, 'mod.py');
});

test('Python __all__: removing the last entry leaves an empty list, never deletes the statement', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixassign-case10-'));
  writeFile(dir, 'mod.py',
    'def dead_fn():\n'
    + '    return 1\n'
    + '\n'
    + '__all__ = ["dead_fn"]\n');
  writeFile(dir, '__main__.py', 'import mod\nprint(mod.__all__)\n');
  const before = scan(dir);
  assert.ok(finding(before.findings, 'mod.py', 'dead_fn'), 'dead_fn grades REVIEW');
  fixReview(dir, before);
  assert.equal(readFile(dir, 'mod.py'), '\n__all__ = []\n',
    'an empty __all__ still means "export nothing" — deleting the statement would flip `import *` to import every public name');
  assertPyParsesOk(dir, 'mod.py');
});

test('Python __all__ re-export stays live: from typing import Annotated + __all__ keeps the import', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixassign-case11-'));
  writeFile(dir, 'reexport.py', 'from typing import Annotated\n\n__all__ = ["Annotated"]\n');
  writeFile(dir, '__main__.py', 'from reexport import Annotated\nprint(Annotated)\n');
  const before = scan(dir);
  assert.equal(finding(before.findings, 'reexport.py', 'Annotated'), undefined,
    'a name listed in __all__ that is an import is a live re-export, not a dead definition');
});
