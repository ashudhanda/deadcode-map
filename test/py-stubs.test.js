'use strict';

/**
 * Batch 75: `.pyi` type stubs are parsed as code, resolver first.
 *
 * Measured before this batch (research 2026-12-09, production-shaped
 * probe at hidden_files/pyi-measure-2026-12-09/): a compiled-extension
 * package whose only source is two `.pyi` stubs (pydantic-core's
 * `pydantic_core._pydantic_core`) was entirely invisible — 0
 * discovered, 0 parsed, 0 string-indexed — so its 7 imports dangled
 * and its 145 stub definitions produced no finding at all, live and
 * dead indistinguishable. The parser already handled stubs (both real
 * pydantic stubs parse clean with the tree-sitter-python grammar), so
 * this batch is resolver + grading, no parser change:
 * - `.pyi` joins CODE_EXTS (discover.js), so stubs are discovered,
 *   parsed by parsePy (the worker and the graph dispatch already fall
 *   through to it), string-indexed and cached like `.py`;
 * - resolvePyModule tries `base.pyi` / `base/__init__.pyi` after the
 *   `.py` candidates, in the ancestor walk and in the batch-68
 *   workspace-package fallback, and pyModuleFile does the same for
 *   relative imports (`from ._ext import Foo` — the pydantic-core
 *   shape; the batch-75 fixture caught that the relative path needed
 *   it too, since the absolute import alone resolved);
 * - a `.py` file always wins over a same-stem `.pyi` (the runtime
 *   module beats the stub; resolving stub-first would re-grade every
 *   repo shipping stubs next to source);
 * - grading (confidence.js): a `.pyi` file is never a dead-file
 *   candidate (a stub describes a compiled module that exists whether
 *   or not this repo imports it) and its definitions floor at REVIEW
 *   — never SAFE, never auto-deleted — while a stub dunder keeps its
 *   KEEP reason and a stub method its method REVIEW;
 * - --fix never touches a `.pyi` file at all (fix.js backstop, also
 *   covering serve-mode deletes, which share applyFix): deleting stub
 *   text does not delete the compiled symbol, it breaks type checking.
 *
 * The fixture mirrors the measurement probe (a compiled-extension
 * package + a planted dead stub symbol + a both-`.py`-and-`.pyi`
 * control + a stub nothing imports):
 * - `mylib/_ext/__init__.pyi` is the compiled extension's stub:
 *   `Foo` / `helper` live (imported by app2.py directly and via the
 *   `mylib/__init__.py` re-export), `dead_stub_fn` surfaces as
 *   REVIEW, `_private_stub_fn` is the sharp pin for the REVIEW floor
 *   (unexported, 0 callers — SAFE without the floor);
 * - `mylib/both.py` + `mylib/both.pyi` pin `.py`-wins: app2.py's
 *   `from mylib.both import both_fn` resolves to the `.py`, the stub
 *   has 0 importers and its symbol floors at REVIEW;
 * - `mylib/unused.pyi` pins the file exemption: no file finding at
 *   all, while its symbol still surfaces as REVIEW.
 * Exact set: 12 findings, 0 SAFE / 10 REVIEW / 2 KEEP.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scan } = require('../src/index');
const { applyFix } = require('../src/fix');

const ROOT = path.join(__dirname, '..');

function scanFixture() {
  return scan(path.join(ROOT, 'fixtures', 'py-stubs'));
}

function bySymbol(findings, file, symbol, grade) {
  return findings.find((f) => f.file.endsWith(file) && f.symbol === symbol && (!grade || f.grade === grade));
}

function byFile(findings, file, grade) {
  return findings.find((f) => f.file.endsWith(file) && f.category === 'file' && !f.symbol && (!grade || f.grade === grade));
}

test('py-stubs: compiled-extension stubs resolve, grade REVIEW, never SAFE (batch 75)', () => {
  const { findings, graph } = scanFixture();
  assert.equal(findings.length, 12, `the stub fixture carries exactly 12 findings, got: ${JSON.stringify(findings.map((f) => `${f.grade} ${f.file}::${f.symbol || '(file)'}`))}`);
  const byGrade = {};
  for (const f of findings) byGrade[f.grade] = (byGrade[f.grade] || 0) + 1;
  assert.deepEqual(byGrade, { REVIEW: 10, KEEP: 2 }, '0 SAFE / 10 REVIEW / 2 KEEP');

  const importersOf = (rel) => [...(graph.importers.get(path.join(ROOT, 'fixtures', 'py-stubs', rel)) || new Set())]
    .map((p) => path.relative(path.join(ROOT, 'fixtures', 'py-stubs'), p)).sort();
  // The two dangling imports from the measurement resolve: the
  // absolute import from app2.py and the relative re-export from
  // mylib/__init__.py both reach the stub.
  assert.deepEqual(importersOf('mylib/_ext/__init__.pyi'), ['app2.py', 'mylib/__init__.py'],
    'the stub gains real importers from the absolute import and the relative re-export');
  // `.py` wins over a same-stem `.pyi`: the import resolves to the
  // runtime module, and the stub itself has no importers.
  assert.deepEqual(importersOf('mylib/both.py'), ['app2.py'], '.py wins: both_fn is imported from the .py file');
  assert.deepEqual(importersOf('mylib/both.pyi'), [], 'the losing .pyi has no importers');
  assert.deepEqual(importersOf('mylib/unused.pyi'), [], 'the unimported stub has no importers');

  // Live stub symbols stay live: no finding for Foo / helper (both
  // imported) or both_fn (imported from the .py).
  for (const [file, symbol] of [
    ['mylib/_ext/__init__.pyi', 'Foo'],
    ['mylib/_ext/__init__.pyi', 'helper'],
    ['mylib/both.py', 'both_fn'],
  ]) {
    assert.equal(bySymbol(findings, file, symbol), undefined, `${file} ${symbol} is live and must have no finding`);
  }
  // The planted dead stub symbol surfaces — REVIEW, never hidden,
  // never SAFE (the stub floor, not the library floor: it is
  // exported, so the library reason fires first — the floor pin is
  // the private name below).
  assert.ok(bySymbol(findings, 'mylib/_ext/__init__.pyi', 'dead_stub_fn', 'REVIEW'),
    'dead_stub_fn surfaces as REVIEW');
  // The sharp pin for the REVIEW floor: a private stub symbol is
  // unexported, with 0 callers and 0 string mentions — it would grade
  // SAFE without the floor, and carries the stub reason with it.
  const priv = bySymbol(findings, 'mylib/_ext/__init__.pyi', '_private_stub_fn', 'REVIEW');
  assert.ok(priv, '_private_stub_fn floors at REVIEW');
  assert.match(priv.reason, /type stub \(\.pyi\) for a compiled module/,
    '_private_stub_fn carries the stub-floor reason');
  // A stub symbol in the losing .pyi and in the unimported stub still
  // surfaces as REVIEW (exported public API of the published package).
  assert.ok(bySymbol(findings, 'mylib/both.pyi', 'both_stub_fn', 'REVIEW'),
    'both_stub_fn in the losing .pyi surfaces as REVIEW');
  assert.ok(bySymbol(findings, 'mylib/unused.pyi', 'unused_stub_fn', 'REVIEW'),
    'unused_stub_fn in the unimported stub surfaces as REVIEW');
  // Stub dunders keep their KEEP reason (the floor sits after it).
  assert.ok(bySymbol(findings, 'mylib/_ext/__init__.pyi', '__all__', 'KEEP'),
    'stub __all__ keeps its dunder KEEP');
  assert.ok(bySymbol(findings, 'mylib/__init__.py', '__all__', 'KEEP'),
    '__init__ __all__ keeps its dunder KEEP');
  // Stub methods grade REVIEW like any method (the call from app.py
  // does not credit the method — same as .py methods — so greet
  // reads REVIEW, never SAFE).
  assert.ok(bySymbol(findings, 'mylib/_ext/__init__.pyi', 'greet', 'REVIEW'),
    'stub method greet grades REVIEW');
  assert.ok(bySymbol(findings, 'mylib/_ext/__init__.pyi', 'value', 'REVIEW'),
    'stub property value grades REVIEW');
  // No `.pyi` file ever gets a file finding — not even the unimported
  // stub or the losing .pyi: a stub is never a dead-file candidate.
  assert.equal(findings.filter((f) => f.file.endsWith('.pyi') && f.category === 'file').length, 0,
    'no .pyi file gets a file finding');
  // The planted dead .py control is unchanged.
  assert.ok(byFile(findings, 'mylib/dead.py', 'REVIEW'), 'dead.py file REVIEW');
  assert.ok(bySymbol(findings, 'mylib/dead.py', 'never_called', 'REVIEW'), 'never_called REVIEW');
});

test('py-stubs: --fix never touches a .pyi file, even with --include-review (batch 75)', () => {
  // Copy the fixture to a temp dir (applyFix writes in place) and run
  // it with --include-review, which selects every REVIEW finding —
  // including the stub ones. The .pyi files must come out
  // byte-identical, and the refusal must be reported per file.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-pyi-fix-'));
  fs.cpSync(path.join(ROOT, 'fixtures', 'py-stubs'), tmp, { recursive: true });
  const before = {};
  for (const rel of ['mylib/_ext/__init__.pyi', 'mylib/both.pyi', 'mylib/unused.pyi']) {
    before[rel] = fs.readFileSync(path.join(tmp, rel), 'utf8');
  }
  const { graph, findings } = scan(tmp);
  const result = applyFix(tmp, graph, findings, { includeReview: true });
  for (const [rel, src] of Object.entries(before)) {
    assert.equal(fs.readFileSync(path.join(tmp, rel), 'utf8'), src, `${rel} must be byte-identical after --fix --include-review`);
  }
  const skips = result.changed.filter((c) => c.file.endsWith('.pyi') && c.error);
  assert.equal(skips.length, 3, 'all three stub files must be reported skipped');
  for (const s of skips) assert.match(s.error, /type stub \(\.pyi\)/, 'the skip must say why');
  assert.equal(result.deletedFiles.filter((f) => f.endsWith('.pyi')).length, 0, 'no stub file may be unlinked');
  fs.rmSync(tmp, { recursive: true, force: true });
});
