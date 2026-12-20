'use strict';

/**
 * Batch 137 (parse-worker throughput): the plain-object tree
 * snapshot, the sweep attribution, and the batched parser pool.
 *
 * The snapshot must present exactly the native tree's shape —
 * child order, named/anonymous split, field assignment, positions,
 * ERROR/MISSING flags — because every parser pass now runs on it.
 * These tests compare snapshot walks against native cursor walks
 * per grammar, pin the position semantics (CRLF, lone CR, unicode),
 * pin the attribution sweep against the linear scan it replaces
 * (including the non-nesting fallback), and prove the batched
 * pool returns a complete preparsed map whose parses match the
 * synchronous parsers.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { snapshotTree } = require('../src/tree-snapshot');
const { innermostByStart } = require('../src/attribute');
const { parseFilesParallel } = require('../src/parser-pool');
const { parseJsTs } = require('../src/parse-js');
const { parsePy } = require('../src/parse-py');
const { parseJava } = require('../src/parse-java');
const { serializeParsed } = require('../src/cache');

function parseNative(languageName, src) {
  const Parser = require('tree-sitter');
  const parser = new Parser();
  const lang = require(languageName);
  parser.setLanguage(lang.typescript || lang);
  return parser.parse((i) => src.slice(i, Math.min(i + 8192, src.length)));
}

function nativeSequence(root) {
  const cursor = root.walk();
  const seq = [];
  const record = () => seq.push([
    cursor.nodeType,
    cursor.startIndex,
    cursor.endIndex,
    cursor.nodeIsNamed ? 1 : 0,
    cursor.nodeIsMissing ? 1 : 0,
    cursor.currentFieldName || null,
    cursor.startPosition.row,
    cursor.startPosition.column,
    cursor.endPosition.row,
    cursor.endPosition.column,
  ].join(':'));
  record();
  for (;;) {
    if (cursor.gotoFirstChild()) { record(); continue; }
    if (cursor.gotoNextSibling()) { record(); continue; }
    let moved = false;
    while (cursor.gotoParent()) {
      if (cursor.gotoNextSibling()) { record(); moved = true; break; }
    }
    if (!moved) break;
  }
  return seq;
}

function snapshotSequence(root) {
  const seq = [];
  (function rec(node) {
    seq.push([
      node.type,
      node.startIndex,
      node.endIndex,
      node.isNamed ? 1 : 0,
      node.isMissing ? 1 : 0,
      node.fieldName,
      node.startPosition.row,
      node.startPosition.column,
      node.endPosition.row,
      node.endPosition.column,
    ].join(':'));
    for (const child of node.children) rec(child);
  })(root);
  return seq;
}

const SNAPSHOT_CASES = [
  ['tree-sitter-javascript', 'function f(a, b) { const x = a + b; return x; }\nclass C { m() { return 1; } }\n'],
  ['tree-sitter-typescript', 'interface I { x: number }\nconst f = (a: string): number => a.length;\n'],
  ['tree-sitter-python', 'class W:\n    def run(self, x):\n        return x + 1\n\ndef top():\n    return W()\n'],
  ['tree-sitter-java', 'package p;\npublic class C { private int f = 1; public int m(int a) { return a + f; } }\n'],
  ['tree-sitter-javascript', 'const x = ;\nfunction f( { return 1 }\n'],
  ['tree-sitter-javascript', 'const a = 1;\r\nconst s = "héllo😀";\rconst b = 2;\n'],
  ['tree-sitter-python', 'def f(x):\n    if x:\n        return 1\n    return 2\n'],
];

for (const [languageName, src] of SNAPSHOT_CASES) {
  test(`snapshot matches native tree (${languageName}: ${src.slice(0, 24).replace(/\n/g, ' ')}...)`, () => {
    const tree = parseNative(languageName, src);
    const snap = snapshotTree(tree.rootNode, src);
    assert.deepEqual(snapshotSequence(snap), nativeSequence(tree.rootNode));
  });
}

test('snapshot child access mirrors the native node API', () => {
  const src = 'function f(a, b) { return a + b; }';
  const tree = parseNative('tree-sitter-javascript', src);
  const snap = snapshotTree(tree.rootNode, src);
  const nativeFn = tree.rootNode.namedChild(0);
  const snapFn = snap.namedChild(0);
  assert.equal(snapFn.type, 'function_declaration');
  assert.equal(snapFn.childForFieldName('name').type, nativeFn.childForFieldName('name').type);
  assert.equal(snapFn.childForFieldName('parameters').type, 'formal_parameters');
  assert.equal(snapFn.childForFieldName('body').type, 'statement_block');
  assert.equal(snapFn.childForFieldName('nope'), null);
  assert.equal(snapFn.namedChild(99), null);
  assert.equal(snapFn.child(99), null);
  assert.equal(snapFn.namedChildCount, nativeFn.namedChildCount);
  assert.equal(snapFn.childCount, nativeFn.childCount);
  assert.equal(snapFn.parent, snap);
  assert.equal(snap.parent, null);
  assert.equal(snapFn.childForFieldName('name').parent, snapFn);
});

test('snapshot positions: CRLF, lone CR and unicode columns', () => {
  const src = 'const a = 1;\r\nconst s = "héllo😀";\nconst b = 2;';
  const tree = parseNative('tree-sitter-javascript', src);
  const snap = snapshotTree(tree.rootNode, src);
  const second = snap.namedChild(1);
  assert.equal(second.startPosition.row, 1);
  assert.equal(second.startPosition.column, 0);
  const third = snap.namedChild(2);
  assert.equal(third.startPosition.row, 2);
  // The string literal's end column counts UTF-16 units (é = 1, 😀 = 2).
  let str = null;
  (function find(node) {
    if (node.type === 'string') str = node;
    for (const child of node.namedChildren) find(child);
  })(snap);
  assert.ok(str, 'string literal not found');
  assert.equal(str.endPosition.column, 'const s = "héllo😀"'.length);
});

function linearBest(entries, s) {
  const sorted = [...entries].sort((a, b) => a.startIndex - b.startIndex);
  let best = null;
  for (const e of sorted) {
    if (e.startIndex > s) break;
    if (s < e.endIndex) {
      if (!best || (e.endIndex - e.startIndex) < (best.endIndex - best.startIndex)) best = e;
    }
  }
  return best ? best.ref : null;
}

const E = (startIndex, endIndex, ref) => ({ startIndex, endIndex, ref });

test('sweep attribution matches the linear scan', () => {
  const cases = [
    [E(0, 100, 'outer'), E(10, 50, 'mid'), E(20, 30, 'inner'), E(60, 70, 'sibling')],
    [E(0, 50, 'first'), E(0, 50, 'second'), E(10, 20, 'inner')],
    [E(10, 20, 'inner'), E(0, 100, 'outer')],
    [E(0, 10, 'a'), E(20, 30, 'b')],
    [E(10, 10, 'z'), E(0, 100, 'o')],
    [E(0, 10, 'a'), E(10, 20, 'b')],
    [],
  ];
  const starts = [0, 5, 9, 10, 15, 19, 25, 35, 49, 50, 65, 99, 100, 150];
  for (const entries of cases) {
    const map = innermostByStart(entries, starts);
    assert.notEqual(map, null, 'nesting ranges must not fall back');
    for (const s of starts) {
      assert.equal(map.get(s), linearBest(entries, s), `start ${s}`);
    }
  }
});

test('sweep attribution falls back on partially overlapping ranges', () => {
  assert.equal(innermostByStart([E(0, 50, 'a'), E(25, 75, 'b')], [30]), null);
  assert.equal(innermostByStart([E(0, 100, 'a'), E(10, 50, 'b'), E(40, 60, 'c')], [45]), null);
});

test('batched pool returns complete parses matching the sync parsers', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deadcode-pool-'));
  try {
    const codeFiles = [];
    for (let i = 0; i < 120; i++) {
      const f = path.join(dir, `mod${i}.js`);
      fs.writeFileSync(f, `export function fn${i}(x) { return x + ${i}; }\nfunction dead${i}() { return ${i}; }\n`);
      codeFiles.push(f);
    }
    for (let i = 0; i < 40; i++) {
      const f = path.join(dir, `mod${i}.py`);
      fs.writeFileSync(f, `def fn_${i}(x):\n    return x + ${i}\n`);
      codeFiles.push(f);
    }
    for (let i = 0; i < 40; i++) {
      const f = path.join(dir, `C${i}.java`);
      fs.writeFileSync(f, `public class C${i} { public int m${i}(int a) { return a + ${i}; } private int dead() { return 0; } }\n`);
      codeFiles.push(f);
    }
    const preparsed = await parseFilesParallel(dir, { codeFiles }, null, undefined);
    assert.notEqual(preparsed, null, 'pool must engage for 200 files');
    assert.equal(preparsed.size, codeFiles.length);
    for (const f of codeFiles) {
      const src = fs.readFileSync(f, 'utf8');
      const ext = path.extname(f);
      const sync = ext === '.py' ? parsePy(f, src) : ext === '.java' ? parseJava(f, src) : parseJsTs(f, src, ext);
      const pooled = preparsed.get(f);
      assert.ok(pooled, `missing preparsed entry for ${f}`);
      assert.equal(pooled.src, src);
      assert.deepEqual(serializeParsed(pooled.parsed), serializeParsed(sync), `parse mismatch for ${f}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
