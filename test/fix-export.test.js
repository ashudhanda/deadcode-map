'use strict';

/**
 * Batch 53 — --fix export handling regressions.
 *
 * The 4 Dec real-world audit's top gap (--fix breaks exported code) was
 * never confirmed fixed, and the parent reproduced it three ways on
 * 5 Dec 2026 against the published 0.2.1 CLI:
 * 1. Deleting an exported function left the `export` keyword behind:
 *    `export console.log(usedA());` — a SyntaxError.
 * 2. A standalone file with live top-level code was unlinked whole.
 * 3. --fix --include-review deleted both files of an importer/importee
 *    pair, including all live code.
 * Root cause: a definition's range never includes the `export` keyword
 * (tree-sitter's export_statement wraps the declaration), and a file
 * finding only says "nothing imports this file" — not "the file holds
 * no live code". The fix removes the export with the definition, refuses
 * to unlink a file that still holds live code, and rolls back any edit
 * that leaves the file unparseable.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { scan } = require('../src/index');
const { applyFix, applyFixCascade, resultParses } = require('../src/fix');
const { hasSyntaxErrors: hasJsSyntaxErrors } = require('../src/parse-js');

function writeFile(dir, rel, content) {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

function readFile(dir, rel) {
  return fs.readFileSync(path.join(dir, rel), 'utf8');
}

function exists(dir, rel) {
  return fs.existsSync(path.join(dir, rel));
}

// The fixtures use ESM `export` in a .js file, so `node --check` on
// the .js itself fails spuriously under a CommonJS package.json.
// Copy to .mjs (where `export` is legal) and check that instead.
function assertNodeCheckOk(dir, rel) {
  const mjs = path.join(dir, `${rel}.check.mjs`);
  fs.writeFileSync(mjs, readFile(dir, rel));
  try {
    execFileSync(process.execPath, ['--check', mjs], { stdio: 'pipe' });
  } finally {
    fs.unlinkSync(mjs);
  }
}

function assertParsesOk(dir, rel) {
  assert.equal(hasJsSyntaxErrors(readFile(dir, rel), '.js'), false, `${rel} must still parse after --fix`);
}

// Case 1 (exact repro): entry-point file, deadA is REVIEW (exported but
// never imported). --fix --include-review must remove deadA WITH its
// `export` keyword — never leave `export console.log(...)` behind.
test('case 1: deleting an exported function removes the whole export statement', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixexp-case1-'));
  writeFile(dir, 'package.json', '{"name": "repro1", "version": "1.0.0", "type": "commonjs", "main": "a.js"}\n');
  writeFile(dir, 'a.js', 'export function usedA(){return 1;}\nexport function deadA(){return 2;}\nconsole.log(usedA());\n');
  const before = scan(dir);
  const candidates = before.findings.filter((f) => f.grade === 'SAFE' || f.grade === 'REVIEW');
  const result = applyFix(dir, before.graph, candidates, { includeReview: true });
  assert.equal(result.appliedCount, 1, 'exactly the dead function must be removed');
  assert.equal(result.deletedFiles.length, 0, 'no file must be deleted');
  assert.equal(readFile(dir, 'a.js'), 'export function usedA(){return 1;}\nconsole.log(usedA());\n');
  assertParsesOk(dir, 'a.js');
  assertNodeCheckOk(dir, 'a.js');
});

// Case 2 (exact repro): standalone file, no importers. The file finding
// is SAFE, but the file's top-level code uses usedA — the file must be
// kept in both modes, and only deadA may be removed.
test('case 2: a file is never unlinked while its top-level code uses a live definition', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixexp-case2-'));
  writeFile(dir, 'a.js', 'export function usedA(){return 1;}\nexport function deadA(){return 2;}\nconsole.log(usedA());\n');
  const before = scan(dir);
  // SAFE-only: deadA is REVIEW, so nothing is removed — but the file
  // must survive (the old code unlinked it).
  const safeOnly = applyFix(dir, before.graph, before.findings.filter((f) => f.grade === 'SAFE'));
  assert.equal(safeOnly.deletedFiles.length, 0, 'SAFE-only --fix must not delete the file');
  assert.equal(exists(dir, 'a.js'), true, 'a.js must still exist');
  assert.equal(readFile(dir, 'a.js'), 'export function usedA(){return 1;}\nexport function deadA(){return 2;}\nconsole.log(usedA());\n');
  // --include-review: deadA is removed, the file and the live code stay.
  const withReview = applyFix(dir, before.graph,
    before.findings.filter((f) => f.grade === 'SAFE' || f.grade === 'REVIEW'), { includeReview: true });
  assert.equal(withReview.deletedFiles.length, 0, '--fix --include-review must not delete the file');
  assert.equal(readFile(dir, 'a.js'), 'export function usedA(){return 1;}\nconsole.log(usedA());\n');
  assertParsesOk(dir, 'a.js');
  assertNodeCheckOk(dir, 'a.js');
});

// Case 3 (exact repro): b.js imports usedA from a.js. --fix
// --include-review (and --cascade) must delete the dead importer b.js
// but keep a.js, whose live code b.js used.
test('case 3: --fix --include-review keeps the importee file whose live code the dead importer used', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixexp-case3-'));
  writeFile(dir, 'a.js', 'export function usedA(){return 1;}\nexport function deadA(){return 2;}\nconsole.log(usedA());\n');
  writeFile(dir, 'b.js', "import { usedA } from './a.js';\nconsole.log(usedA());\n");
  const before = scan(dir);
  const result = applyFix(dir, before.graph,
    before.findings.filter((f) => f.grade === 'SAFE' || f.grade === 'REVIEW'), { includeReview: true });
  assert.equal(exists(dir, 'b.js'), false, 'b.js is a dead file with no importers — it is deleted');
  assert.equal(exists(dir, 'a.js'), true, 'a.js must survive: its live code was used');
  assert.equal(readFile(dir, 'a.js'), 'export function usedA(){return 1;}\nconsole.log(usedA());\n');
  assertParsesOk(dir, 'a.js');
  assertNodeCheckOk(dir, 'a.js');
});

test('case 3 (cascade): repeated re-scans never delete the importee file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixexp-case3c-'));
  writeFile(dir, 'a.js', 'export function usedA(){return 1;}\nexport function deadA(){return 2;}\nconsole.log(usedA());\n');
  writeFile(dir, 'b.js', "import { usedA } from './a.js';\nconsole.log(usedA());\n");
  const result = applyFixCascade(dir, () => scan(dir), { includeReview: true, maxPasses: 5 });
  assert.equal(exists(dir, 'b.js'), false, 'b.js is deleted');
  assert.equal(exists(dir, 'a.js'), true, 'a.js must survive every cascade pass');
  assert.equal(readFile(dir, 'a.js'), 'export function usedA(){return 1;}\nconsole.log(usedA());\n');
  assertParsesOk(dir, 'a.js');
  assertNodeCheckOk(dir, 'a.js');
});

// `export { dead, live }`: removing the definition must also remove its
// specifier from the list, or the file breaks with a ReferenceError.
test('export { dead, live } removes the dead specifier and keeps the live export', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixexp-list-'));
  writeFile(dir, 'a.js', 'function dead(){return 1;}\nfunction live(){return 2;}\nexport { dead, live };\nconsole.log(live());\n');
  const before = scan(dir);
  const result = applyFix(dir, before.graph,
    before.findings.filter((f) => f.grade === 'SAFE' || f.grade === 'REVIEW'), { includeReview: true });
  assert.equal(exists(dir, 'a.js'), true, 'the file must survive (its top-level code uses live)');
  const src = readFile(dir, 'a.js');
  assert.ok(!src.includes('dead'), 'no trace of dead may remain');
  assert.ok(src.includes('function live(){return 2;}'), 'live must stay');
  assert.ok(src.includes('export {live };') || src.includes('export { live };'), 'the export list must keep live');
  assert.ok(src.includes('console.log(live());'), 'the top-level use must stay');
  assertParsesOk(dir, 'a.js');
  assertNodeCheckOk(dir, 'a.js');
});

test('export { dead } as the only specifier removes the whole statement', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixexp-list1-'));
  writeFile(dir, 'a.js', 'function dead(){return 1;}\nfunction live(){return 2;}\nexport { dead };\nconsole.log(live());\n');
  const before = scan(dir);
  applyFix(dir, before.graph,
    before.findings.filter((f) => f.grade === 'SAFE' || f.grade === 'REVIEW'), { includeReview: true });
  const src = readFile(dir, 'a.js');
  assert.ok(!src.includes('dead'), 'no trace of dead may remain');
  assert.ok(!src.includes('export'), 'the empty export statement must be gone');
  assert.ok(src.includes('function live(){return 2;}'), 'live must stay');
  assertParsesOk(dir, 'a.js');
  assertNodeCheckOk(dir, 'a.js');
});

test('export { dead as gone } removes the aliased specifier', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixexp-alias-'));
  writeFile(dir, 'a.js', 'function dead(){return 1;}\nfunction live(){return 2;}\nexport { dead as gone, live };\nconsole.log(live());\n');
  const before = scan(dir);
  applyFix(dir, before.graph,
    before.findings.filter((f) => f.grade === 'SAFE' || f.grade === 'REVIEW'), { includeReview: true });
  const src = readFile(dir, 'a.js');
  assert.ok(!src.includes('dead'), 'no trace of dead may remain');
  assert.ok(!src.includes('gone'), 'the alias must go with it');
  assert.ok(src.includes('live'), 'live must stay');
  assertParsesOk(dir, 'a.js');
  assertNodeCheckOk(dir, 'a.js');
});

// `export { dead } from './other.js'` re-exports the OTHER module's
// dead: the local `function dead()` is a separate, dead binding
// (batch 27). Deleting it must leave the re-export statement alone.
test('export { dead } from another module is a re-export: the statement stays', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixexp-reexp-'));
  writeFile(dir, 'other.js', 'export function dead(){return 1;}\n');
  writeFile(dir, 'a.js', 'function dead(){return 9;}\nfunction live(){return 2;}\nexport { dead } from \'./other.js\';\nconsole.log(live());\n');
  const before = scan(dir);
  applyFix(dir, before.graph, before.findings.filter((f) => f.grade === 'SAFE'));
  const src = readFile(dir, 'a.js');
  assert.ok(!src.includes('function dead'), 'the local dead binding must be gone');
  assert.ok(src.includes("export { dead } from './other.js';"), 'the re-export statement must stay');
  assertParsesOk(dir, 'a.js');
  assertNodeCheckOk(dir, 'a.js');
});

// `module.exports = { dead, live }`: removing the definition must also
// remove its property, or the file breaks with a ReferenceError.
test('module.exports = { dead, live } removes the dead property and keeps the live export', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixexp-cjs-'));
  writeFile(dir, 'a.js', 'function dead(){return 1;}\nfunction live(){return 2;}\nmodule.exports = { dead, live };\nconsole.log(live());\n');
  const before = scan(dir);
  applyFix(dir, before.graph,
    before.findings.filter((f) => f.grade === 'SAFE' || f.grade === 'REVIEW'), { includeReview: true });
  const src = readFile(dir, 'a.js');
  assert.ok(!src.includes('dead'), 'no trace of dead may remain');
  assert.ok(src.includes('module.exports = {live };') || src.includes('module.exports = { live };'), 'the live export must stay');
  assert.ok(src.includes('function live(){return 2;}'), 'live must stay');
  assertParsesOk(dir, 'a.js');
  assertNodeCheckOk(dir, 'a.js');
});

test('module.exports = { dead: deadFn, live } removes the property whose value is the dead definition', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixexp-cjspair-'));
  writeFile(dir, 'a.js', 'function deadFn(){return 1;}\nfunction live(){return 2;}\nmodule.exports = { dead: deadFn, live };\nconsole.log(live());\n');
  const before = scan(dir);
  applyFix(dir, before.graph,
    before.findings.filter((f) => f.grade === 'SAFE' || f.grade === 'REVIEW'), { includeReview: true });
  const src = readFile(dir, 'a.js');
  assert.ok(!src.includes('deadFn'), 'no trace of deadFn may remain');
  assert.ok(!src.includes('dead:'), 'the dead property must be gone');
  assert.ok(src.includes('module.exports = {live };') || src.includes('module.exports = { live };'), 'the live export must stay');
  assertParsesOk(dir, 'a.js');
  assertNodeCheckOk(dir, 'a.js');
});

test('export default function dead() removes the whole statement', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixexp-def1-'));
  writeFile(dir, 'a.js', 'export default function dead(){return 1;}\nfunction live(){return 2;}\nconsole.log(live());\n');
  const before = scan(dir);
  applyFix(dir, before.graph,
    before.findings.filter((f) => f.grade === 'SAFE' || f.grade === 'REVIEW'), { includeReview: true });
  const src = readFile(dir, 'a.js');
  assert.ok(!src.includes('dead'), 'no trace of dead may remain');
  assert.ok(!src.includes('export default'), 'the default export statement must be gone');
  assert.ok(src.includes('function live(){return 2;}'), 'live must stay');
  assertParsesOk(dir, 'a.js');
  assertNodeCheckOk(dir, 'a.js');
});

test('export default foo; removes the statement with the definition', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixexp-def2-'));
  writeFile(dir, 'a.js', 'function foo(){return 1;}\nfunction bar(){return 2;}\nexport default foo;\nconsole.log(bar());\n');
  const before = scan(dir);
  applyFix(dir, before.graph,
    before.findings.filter((f) => f.grade === 'SAFE' || f.grade === 'REVIEW'), { includeReview: true });
  const src = readFile(dir, 'a.js');
  assert.ok(!src.includes('function foo'), 'foo must be gone');
  assert.ok(!src.includes('export default'), 'the default export statement must be gone');
  assert.ok(src.includes('function bar(){return 2;}'), 'bar must stay');
  assertParsesOk(dir, 'a.js');
  assertNodeCheckOk(dir, 'a.js');
});

// `export const dead = 1, live = 2`: with only one declarator slated,
// the `export` keyword must stay; with both slated, the whole
// statement goes.
test('export const with several declarators keeps the export keyword on a partial slate', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixexp-multi-'));
  writeFile(dir, 'a.js', 'export const dead = 1, live = 2;\nconsole.log(live);\n');
  const before = scan(dir);
  applyFix(dir, before.graph,
    before.findings.filter((f) => f.grade === 'SAFE' || f.grade === 'REVIEW'), { includeReview: true });
  const src = readFile(dir, 'a.js');
  assert.ok(!src.includes('dead'), 'no trace of dead may remain');
  assert.equal(src, 'export const live = 2;\nconsole.log(live);\n');
  assertParsesOk(dir, 'a.js');
  assertNodeCheckOk(dir, 'a.js');
});

test('export const with every declarator slated removes the whole statement', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixexp-multiall-'));
  writeFile(dir, 'a.js', 'export const dead = 1, gone = 2;\n');
  const before = scan(dir);
  const targets = before.findings.filter((f) => f.file === 'a.js' && (f.grade === 'SAFE' || f.grade === 'REVIEW') && f.category !== 'file');
  const result = applyFix(dir, before.graph, targets, { includeReview: true });
  assert.equal(result.appliedCount, 2, 'both declarators must be removed');
  assert.equal(readFile(dir, 'a.js'), '', 'the whole statement must be gone');
});

// Safety net: resultParses judges syntax only — valid code in all four
// languages passes, broken code fails, and code the checker cannot
// judge (unknown extension) passes through.
test('resultParses: valid code passes, broken code fails, in JS/TS/Python/Java', () => {
  assert.equal(resultParses('a.js', 'export function u(){return 1;}\nconsole.log(u());\n', 'export function u(){return 1;}\nconsole.log(u());\n'), true);
  assert.equal(resultParses('a.js', 'export function u(){return 1;}\nconsole.log(u());\n', 'export function u(){return 1;}\nexport console.log(u());\n'), false, 'the original bug shape must fail');
  assert.equal(resultParses('a.js', 'const a = 1\nconst b = 2\n', 'const a = 1\nconst b = 2\n'), true, 'ASI style must not false-positive');
  assert.equal(resultParses('a.ts', 'export function u(): number { return 1; }\n', 'export function u(): number { return 1; }\nexport console.log(u());\n'), false);
  assert.equal(resultParses('a.py', 'def u():\n    return 1\n', 'def u():\n    return 1\n\ndef d(:\n    return 2\n'), false);
  assert.equal(resultParses('a.py', 'def u():\n    return 1\n', 'def u():\n    return 1\n\nprint(u())\n'), true);
  assert.equal(resultParses('A.java', 'class A {\n  int u() { return 1; }\n}\n', 'class A {\n  int u() { return 1; }\n  int d() { return 2; }\n'), false);
  assert.equal(resultParses('A.java', 'class A {\n  int u() { return 1; }\n}\n', 'class A {\n  int u() { return 1; }\n  int d() { return 2; }\n}\n'), true);
  assert.equal(resultParses('a.txt', 'anything', 'anything else'), true, 'unknown extensions skip the check');
  // The original already fails the check: the net cannot judge it, so
  // it must not block the fix.
  assert.equal(resultParses('a.js', 'export console.log(1);\n', 'export console.log(1);\n'), true);
});

// Safety net, end to end: a deletion that would corrupt the file is
// rolled back — the file on disk is unchanged, nothing is counted, and
// the rollback is reported. The parse here is hand-built with a
// deliberately wrong definition range (it covers only `export f`), so
// the deleter cuts the wrong bytes; the net must catch it.
test('applyFix rolls back an edit that would leave the file unparseable', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixexp-rollback-'));
  const file = path.join(dir, 'a.js');
  const orig = 'export function dead(){return 1;}\nfunction live(){return 2;}\nconsole.log(live());\n';
  fs.writeFileSync(file, orig);
  const parsed = {
    language: 'js',
    imports: [],
    exports: [],
    unreachable: [],
    definitions: [{
      name: 'dead', kind: 'function', exported: true, startLine: 1,
      range: { startIndex: 7, endIndex: 15, startLine: 1, endLine: 1 },
    }],
    topLevelUses: [],
  };
  const graph = { files: new Map([[file, { language: 'js', parsed }]]) };
  const result = applyFix(dir, graph, [
    { file: 'a.js', category: 'function', grade: 'SAFE', symbol: 'dead', startLine: 1 },
  ]);
  assert.equal(fs.readFileSync(file, 'utf8'), orig, 'the file on disk must be unchanged');
  assert.equal(result.appliedCount, 0, 'nothing must be counted as applied');
  assert.ok(result.changed.some((c) => /rolled back/.test(c.error || '')), 'the rollback must be reported');
});

// Positive control for the net: the same hand-built shape with the
// correct definition range is written, not rolled back.
test('applyFix writes a good edit from the same hand-built shape', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixexp-rollback-ok-'));
  const file = path.join(dir, 'a.js');
  fs.writeFileSync(file, 'export function dead(){return 1;}\nfunction live(){return 2;}\nconsole.log(live());\n');
  const parsed = {
    language: 'js',
    imports: [],
    exports: [{
      name: 'dead', local: 'dead', kind: 'named', isDefault: false,
      range: { startIndex: 0, endIndex: 33, startLine: 1, endLine: 1 },
    }],
    unreachable: [],
    definitions: [{
      name: 'dead', kind: 'function', exported: true, startLine: 1,
      range: { startIndex: 7, endIndex: 33, startLine: 1, endLine: 1 },
    }],
    topLevelUses: [],
  };
  const graph = { files: new Map([[file, { language: 'js', parsed }]]) };
  const result = applyFix(dir, graph, [
    { file: 'a.js', category: 'function', grade: 'SAFE', symbol: 'dead', startLine: 1 },
  ]);
  assert.equal(result.appliedCount, 1, 'the good edit must be applied');
  assert.equal(fs.readFileSync(file, 'utf8'), 'function live(){return 2;}\nconsole.log(live());\n');
});
