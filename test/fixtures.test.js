'use strict';

/**
 * Fixture tests: the FP rate on SAFE is the claim that matters.
 * Every live symbol in the fixtures must NOT be flagged SAFE;
 * every planted dead item must be found at SAFE or REVIEW.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');

function findingsFor(dir) {
  return scan(path.join(ROOT, 'fixtures', dir)).findings;
}

function bySymbol(findings, file, symbol) {
  return findings.find((f) => f.file.endsWith(file) && f.symbol === symbol);
}

function byCategory(findings, file, category) {
  return findings.find((f) => f.file.endsWith(file) && f.category === category && !f.symbol);
}

test('js-file-stringrefs: a local name matching strings elsewhere does not keep its file alive', () => {
  const f = findingsFor('js-file-stringrefs');
  // The file is genuinely dead: no importers, and neither the file nor
  // its top-level component is referenced anywhere. Its locals (`url`,
  // `data`) appear in strings elsewhere, but locals are not the file's
  // public names — before the fix they kept the file at REVIEW (umami's
  // SettingsButton.tsx was kept alive the same way, by its local `url`
  // matching 116 files).
  assert.equal(byCategory(f, 'src/unused-widget.js', 'file').grade, 'SAFE');
  // The exported-but-unimported component itself stays REVIEW.
  assert.equal(bySymbol(f, 'src/unused-widget.js', 'UnusedWidget').grade, 'REVIEW');
});

test('js-file-methods: a class method name matching strings elsewhere does not keep its file alive', () => {
  const f = findingsFor('js-file-methods');
  // The file is genuinely dead: no importers, and neither the file
  // nor its class is referenced anywhere. Its method `url` shares a
  // name with the word in the entry file's string, but a method is
  // not the file's public name (batch 27) — the SettingsButton
  // locals fix (batch 22) skipped locals; methods were the
  // remaining over-match in the same loop.
  assert.equal(byCategory(f, 'dead.js', 'file').grade, 'SAFE');
  assert.equal(bySymbol(f, 'dead.js', 'Widget').grade, 'SAFE');
  assert.equal(bySymbol(f, 'dead.js', 'url').grade, 'REVIEW');
});

test('py-file-methods: a class method name matching strings elsewhere does not keep its file alive', () => {
  const f = findingsFor('py-file-methods');
  assert.equal(byCategory(f, 'dead.py', 'file').grade, 'SAFE');
  // A module-level Python class is exported by design, so it stays
  // REVIEW; the JS class above is unexported, hence SAFE there.
  assert.equal(bySymbol(f, 'dead.py', 'Widget').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'dead.py', 'get').grade, 'REVIEW');
});

test('js-findid-coverage: same-line siblings with different grades both survive (batch 27)', () => {
  const dir = path.join(ROOT, 'fixtures', 'js-findid-coverage');
  const f = scan(dir, { coveragePath: path.join(dir, 'lcov.info') }).findings;
  const fns = f.filter((x) => x.category === 'function' && x.file.endsWith('multi.js'));
  assert.equal(fns.length, 2, 'both arrow functions must be reported');
  const grades = fns.map((x) => x.grade).sort();
  assert.deepEqual(grades, ['REVIEW', 'SAFE']);
  assert.notEqual(fns[0].id, fns[1].id);
});

test('py-import-shadow: a module-level assignment shadowing an import is graded, not swallowed (batch 27)', () => {
  const f = findingsFor('py-import-shadow');
  // `from x import helper` then `helper = 5`: the assignment is a
  // real definition, not the import binding — deleting it would
  // resurrect the import binding, so it is REVIEW, never invisible.
  // The old name-based importLocals skip hid it entirely.
  const helper = f.find((x) => x.category === 'variable' && x.file.endsWith('index.py') && x.symbol === 'helper');
  assert.equal(helper.grade, 'REVIEW');
});

test('py-import-nested: a nested function shadowing an imported name is graded (batch 27)', () => {
  const f = findingsFor('py-import-nested');
  // `import json` then a nested `def json()` inside outer(): the
  // nested definition is a different binding and is SAFE on its own
  // evidence (the import itself is a separate SAFE dead-import
  // finding — the import binding is not swallowed either).
  const fn = f.find((x) => x.category === 'function' && x.file.endsWith('index.py') && x.symbol === 'json');
  assert.equal(fn.grade, 'SAFE');
  const imp = f.find((x) => x.category === 'import' && x.file.endsWith('index.py') && x.symbol === 'json');
  assert.equal(imp.grade, 'SAFE');
});

test('js-import-shadow: a local const shadowing an imported name is graded (batch 27)', () => {
  const f = findingsFor('js-import-shadow');
  // `import foo` then a local `const foo = 1` inside bar(): the local
  // is a different binding and is SAFE; the unused import is a
  // separate SAFE dead-import finding.
  const local = f.find((x) => x.category === 'variable' && x.file.endsWith('index.js') && x.symbol === 'foo');
  assert.equal(local.grade, 'SAFE');
  const imp = f.find((x) => x.category === 'import' && x.file.endsWith('index.js') && x.symbol === 'foo');
  assert.equal(imp.grade, 'SAFE');
  // The require binding itself is still only a dead-import finding,
  // never a dead-variable finding (see js-basic unusedImport).
});

test('js-import-reexport: a local function sharing a re-exported name is graded (batch 27)', () => {
  const f = findingsFor('js-import-reexport');
  // `export { foo } from './foo.js'` exports the OTHER module's foo.
  // A local `function foo()` in the same file is a separate, dead
  // binding: the parser used to mark it exported (the re-export entry
  // counted as a local export) and record the re-export name as a
  // same-file reference, hiding it entirely. Both are fixed: the
  // function is SAFE, and the re-exported foo in foo.js stays live.
  const fn = f.find((x) => x.category === 'function' && x.file.endsWith('index.js') && x.symbol === 'foo');
  assert.equal(fn.grade, 'SAFE');
  assert.equal(bySymbol(f, 'foo.js', 'foo'), undefined, 'the re-exported foo stays live');
});

test('js-import-multiline: a multi-line destructured require is a dead import, not a shadowing definition (batch 27)', () => {
  const f = findingsFor('js-import-multiline');
  // `const {\n  foo,\n} = require('./foo.js')` with foo never
  // referenced: the binding must surface as a dead import. The old
  // topLevelDefNames guard only recognised bindings on the require
  // line itself, so the multi-line form was shielded as a
  // "conditional definition" and produced no finding at all.
  const imp = f.find((x) => x.category === 'import' && x.file.endsWith('index.js') && x.symbol === 'foo');
  assert.equal(imp.grade, 'SAFE');
  const variable = f.find((x) => x.category === 'variable' && x.file.endsWith('index.js') && x.symbol === 'foo');
  assert.equal(variable, undefined, 'the binding itself is not a dead variable');
  // Batch 132: the export behind the dead import surfaces in the
  // same run — foo is imported by index.js but no live definition
  // there uses it, so the def-level cascade grades it SAFE
  // alongside the dead import instead of waiting for a re-scan.
  const target = bySymbol(f, 'foo.js', 'foo');
  assert.equal(target.grade, 'SAFE', 'foo surfaces SAFE through the def-level cascade');
  assert.equal(f.length, 2, 'the dead import and its cascade target are the findings');
});

test('js-dead-barrel: a barrel nobody imports does not pin its target SAFE (batch 27)', () => {
  const f = findingsFor('js-dead-barrel');
  // `export * as lib from './lib.js'` in a barrel nobody imports:
  // the re-export pin ("exported via a package re-export — public
  // API") used to hold libFn/libFn2 at REVIEW, and the dead barrel's
  // conduit kept helper invisible entirely. The pin only holds while
  // a re-exporter is alive; a dead barrel's exports die with it.
  assert.equal(byCategory(f, 'barrel.js', 'file').grade, 'SAFE');
  assert.equal(byCategory(f, 'lib.js', 'file').grade, 'SAFE');
  assert.equal(bySymbol(f, 'lib.js', 'libFn').grade, 'SAFE');
  assert.equal(bySymbol(f, 'lib.js', 'libFn2').grade, 'SAFE');
  assert.equal(bySymbol(f, 'lib.js', 'helper').grade, 'SAFE');
});

test('js-live-barrel: a barrel the entry point imports keeps its target alive (batch 27)', () => {
  const f = findingsFor('js-live-barrel');
  // Control for the dead-barrel test: the same barrel imported by the
  // entry point (which calls lib.libFn()) keeps every symbol live —
  // the namespace re-export counts as a use, so nothing is flagged.
  assert.equal(f.length, 0, 'a live barrel keeps its whole target alive');
});

test('js-dead-cycle: a dead import cycle is seeded and reported (batch 27)', () => {
  const f = findingsFor('js-dead-cycle');
  // Batch 27 Bug 2: two files importing only each other had no live
  // importer and no entry point, so the fixpoint had no seed — zero
  // findings. Seedable SCCs (no live importer, no entry, no string
  // mention from outside) are now added to deadFiles when the fixpoint
  // stalls, and get their file findings — plus their symbols, in the
  // pass right after seeding — in the next iteration.
  for (const [file, fn, via] of [['cycA.js', 'aFn', 'cycB.js'], ['cycB.js', 'bFn', 'cycA.js']]) {
    const fileFinding = byCategory(f, file, 'file');
    assert.equal(fileFinding.grade, 'SAFE', `${file} must be SAFE`);
    assert.ok(fileFinding.evidence.cascade, `${file} must carry cascade evidence`);
    assert.deepEqual(fileFinding.evidence.cascade.via, [via]);
    assert.equal(bySymbol(f, file, fn).grade, 'SAFE', `${fn} must be SAFE`);
  }
  // Self-loops are the same shape: a file importing only itself has
  // no live importer for the file branch, so self.js and solo.js grade
  // directly — and their functions grade too. That last part needed a
  // fix of its own: a self-import used to add the file to its own
  // symbol's importedBy, so the function was a live root in the very
  // iteration its file died, and after that the symbol pass was
  // skipped for the dead file — the function was never reported.
  // graph.js now skips the self-add for REAL imports only. The
  // member-use channel is deliberately untouched: a member call in
  // the defining file (`lookup.as_oracle(...)`) IS a real use of a
  // same-named method, and cutting it hid Django's whole `as_oracle`
  // family on the real-repo check — same-file member uses still
  // credit the symbol.
  assert.equal(byCategory(f, 'self.js', 'file').grade, 'SAFE');
  assert.equal(bySymbol(f, 'self.js', 'sFn').grade, 'SAFE');
  assert.equal(byCategory(f, 'solo.js', 'file').grade, 'SAFE');
  assert.equal(bySymbol(f, 'solo.js', 'soloFn').grade, 'SAFE');
  // A string-mentioned self-loop is not seeded: the file is named by
  // path from the entry point ('./quoted.js'), so it stays REVIEW —
  // and it stays visible (the self-import no longer hides it from the
  // file branch either). Its exported function is REVIEW too: it is
  // the surface a path reference loads.
  const quoted = byCategory(f, 'quoted.js', 'file');
  assert.equal(quoted.grade, 'REVIEW');
  assert.deepEqual(quoted.evidence.stringRefs, ['main.js']);
  assert.equal(bySymbol(f, 'quoted.js', 'qFn').grade, 'REVIEW');
  // Controls: a cycle reached from the entry point stays live.
  for (const [file, fn] of [['live-cyc-a.js', 'laFn'], ['live-cyc-b.js', 'lbFn']]) {
    assert.equal(byCategory(f, file, 'file'), undefined, `${file} must stay live`);
    assert.equal(bySymbol(f, file, fn), undefined, `${fn} must stay live`);
  }
});

test('js-basic: live symbols are never flagged', () => {
  const f = findingsFor('js-basic');
  for (const [file, symbol] of [
    ['src/index.js', null],
    ['src/used.js', 'usedFn'],
    ['src/used.js', 'privateUsed'],
    ['src/helper.js', 'helper'],
  ]) {
    if (symbol) assert.equal(bySymbol(f, file, symbol), undefined, `${symbol} must not be flagged`);
  }
  // No live symbol may be SAFE.
  const live = ['usedFn', 'privateUsed', 'helper'];
  for (const finding of f.filter((x) => x.grade === 'SAFE')) {
    assert.ok(!live.includes(finding.symbol), `live symbol flagged SAFE: ${finding.symbol}`);
  }
});

test('js-basic: planted dead items are found', () => {
  const f = findingsFor('js-basic');
  assert.equal(byCategory(f, 'src/dead-file.js', 'file').grade, 'SAFE');
  assert.equal(bySymbol(f, 'src/used.js', 'unusedImport').grade, 'SAFE');
  assert.equal(byCategory(f, 'src/used.js', 'unreachable').grade, 'SAFE');
  // Exported-but-never-imported is REVIEW, never SAFE.
  assert.equal(bySymbol(f, 'src/used.js', 'privateDead').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'src/used.js', 'unusedExport').grade, 'REVIEW');
  // Same-file use is alive, not a finding: helper() calls sameFileOnly()
  // in its own file, so it is used — never REVIEW, never SAFE.
  assert.equal(bySymbol(f, 'src/helper.js', 'sameFileOnly'), undefined);
  // String-referenced symbol is REVIEW, never SAFE.
  assert.equal(bySymbol(f, 'src/string-ref.js', 'stringOnlyFn').grade, 'REVIEW');
  assert.equal(byCategory(f, 'src/string-ref.js', 'file').grade, 'REVIEW');
  // Dynamic-import target is REVIEW, never SAFE.
  assert.equal(bySymbol(f, 'src/lazy-target.js', 'lazyFn').grade, 'REVIEW');
});

test('js-basic: SAFE false-positive rate is 0%', () => {
  const f = findingsFor('js-basic');
  const safe = f.filter((x) => x.grade === 'SAFE');
  // Planted SAFE items: dead-file, unused import, unreachable code.
  // dynamic.js file is also genuinely dead (nothing imports it).
  // lazy-target.js is second-order dead (cascade): its only importer is
  // dead dynamic.js, which loads it via import() — deleting dynamic.js
  // leaves lazy-target.js unreferenced in the same run.
  const expectedSafe = new Set([
    'file:src/dead-file.js', 'file:src/dynamic.js', 'file:src/lazy-target.js',
    'import:src/used.js:unusedImport', 'unreachable:src/used.js',
  ]);
  const lazyTarget = byCategory(f, 'src/lazy-target.js', 'file');
  assert.equal(lazyTarget.grade, 'SAFE');
  assert.ok(lazyTarget.evidence.cascade, 'lazy-target.js must carry cascade evidence');
  assert.deepEqual(lazyTarget.evidence.cascade.via, ['src/dynamic.js']);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
  const fpRate = safe.filter((s) => !expectedSafe.has(`${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`)).length / Math.max(safe.length, 1);
  assert.ok(fpRate < 0.05, `SAFE FP rate ${fpRate} exceeds 5% target`);
});

test('js-require: a plain unused const foo = require() import is SAFE, like the ESM equivalent', () => {
  const f = findingsFor('js-require');
  // The parser records both an import and a variable definition for a
  // plain require binding, and the variable definition used to shield
  // the import via the same-name top-level-definition skip (the
  // conditional-definition rule for Django's utils/copy.py). The
  // binding is the import itself, not a second definition, so an
  // unreferenced plain require is SAFE — exactly like the ESM import
  // in the same fixture. A require that IS used stays unflagged.
  assert.equal(bySymbol(f, 'cjs-unused.js', 'foo').grade, 'SAFE');
  assert.equal(bySymbol(f, 'cjs-unused.js', 'foo').category, 'import');
  assert.equal(bySymbol(f, 'unused-esm.mjs', 'foo').grade, 'SAFE');
  assert.equal(bySymbol(f, 'cjs-used.js', 'foo'), undefined, 'a used require must not be flagged');
  const safe = f.filter((x) => x.grade === 'SAFE');
  assert.deepEqual(new Set(safe.map((s) => `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`)), new Set([
    'import:cjs-unused.js:foo',
    'import:unused-esm.mjs:foo',
    'file:unused-esm.mjs',
  ]));
});

test('js-subpath-imports: # specifiers resolve to import edges (exact, wildcard, conditional, dynamic, nearest manifest)', () => {
  const f = findingsFor('js-subpath-imports');
  // `#used` IS imported by main.js, so src/used.js stays an entry point
  // and gets no file finding. `#unused` is imported nowhere, so
  // src/unused.js grades normally instead of being silently kept (Knip
  // 6.46.0 #2408 shape: before the fix both targets were entries).
  assert.equal(byCategory(f, 'src/used.js', 'file'), undefined, 'an imported subpath target stays an entry point');
  // REVIEW, not SAFE: the package.json `imports` declaration itself
  // mentions the name, so the string pass holds the file at REVIEW —
  // the fix surfaces the file, it does not claim the declaration is
  // not a mention. The planted dead export inside is SAFE.
  assert.equal(byCategory(f, 'src/unused.js', 'file').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'src/unused.js', 'unusedFn').grade, 'SAFE');
  // The `#` specifier now resolves to a real import edge, so the
  // imported export is live — before the fix every one of these graded
  // SAFE (the batch-25 follow-up this test locks in).
  assert.equal(bySymbol(f, 'src/used.js', 'usedFn'), undefined, 'exact #used edge keeps usedFn live');
  assert.equal(bySymbol(f, 'src/utils/helpers.js', 'helperFn'), undefined, 'wildcard #utils/* edge keeps helperFn live');
  assert.equal(byCategory(f, 'src/utils/helpers.js', 'file'), undefined, 'wildcard target is live via the edge, not just string-mentioned');
  assert.equal(bySymbol(f, 'src/cond.js', 'condFn'), undefined, 'conditional #cond edge falls through the missing browser target to default');
  assert.equal(bySymbol(f, 'src/dyn.js', 'dynFn'), undefined, 'dynamic import(#dyn) edge keeps dynFn live');
  // Nearest manifest wins: src/nested/main.js imports `#used`, and the
  // nested package.json maps it to nested-used.js — not to the root
  // manifest's src/used.js. If the resolver used the root map,
  // nestedUsedFn would still grade SAFE here.
  assert.equal(bySymbol(f, 'src/nested/nested-used.js', 'nestedUsedFn'), undefined, 'nearest-manifest #used edge keeps nestedUsedFn live');
  assert.equal(byCategory(f, 'src/nested/nested-used.js', 'file'), undefined, 'nested target is an entry via its own #used import');
  // Lock the whole SAFE set: the only planted dead item is unusedFn.
  assert.deepEqual(new Set(f.filter((x) => x.grade === 'SAFE').map((s) => `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`)), new Set([
    'function:src/unused.js:unusedFn',
  ]));
});

test('js-script-entries: --flag=path tokens in package.json scripts are entries', () => {
  const f = findingsFor('js-script-entries');
  // `--knexfile=./knexfile.js` and `--config=./config/app.js` name real
  // files, so both are entry points (before the fix the whole token
  // never existed on disk and knexfile.js graded REVIEW via the string
  // pass). The space-separated `--input ./seed.js` and the bare
  // `server.js` token already worked; the `--config=./missing.js`
  // token names nothing on disk and must not break the scan.
  for (const file of ['knexfile.js', 'config/app.js', 'seed.js', 'server.js']) {
    assert.equal(byCategory(f, file, 'file'), undefined, `${file} must be an entry point, not a finding`);
  }
  // Control: a file no script names is still flagged.
  assert.equal(byCategory(f, 'dead.js', 'file').grade, 'SAFE');
  assert.equal(bySymbol(f, 'dead.js', 'deadFn').grade, 'SAFE');
});

test('py-basic: live symbols are never flagged, framework kept', () => {
  const f = findingsFor('py-basic');
  for (const symbol of ['used_fn', 'format_name', '_double']) {
    assert.equal(bySymbol(f, 'utils.py', symbol), undefined, `${symbol} must not be flagged`);
  }
  assert.equal(bySymbol(f, 'app.py', 'hello').grade, 'KEEP'); // @app.route
  assert.equal(bySymbol(f, 'test_utils.py', 'test_used_fn').grade, 'KEEP');
  assert.equal(bySymbol(f, 'utils.py', '__init__').grade, 'KEEP');
  assert.equal(bySymbol(f, 'utils.py', '__str__').grade, 'KEEP');
});

test('py-basic: planted dead items are found, SAFE FP rate 0%', () => {
  const f = findingsFor('py-basic');
  assert.equal(byCategory(f, 'dead_module.py', 'file').grade, 'SAFE');
  assert.equal(bySymbol(f, 'utils.py', '_private_dead').grade, 'SAFE');
  assert.equal(bySymbol(f, 'utils.py', 'dead_fn').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'utils.py', 'Greeter').grade, 'REVIEW');
  // Methods are REVIEW at most, never SAFE.
  assert.equal(bySymbol(f, 'utils.py', 'unused_method').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'utils.py', 'greet').grade, 'REVIEW');
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set(['file:dead_module.py', 'function:utils.py:_private_dead']);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
});

test('py-basic: runnable __main__ script is an entry point, comments are not unreachable', () => {
  const f = findingsFor('py-basic');
  assert.equal(bySymbol(f, 'run.py', 'run'), undefined, 'run() in a __main__ script must not be flagged');
  assert.equal(byCategory(f, 'run.py', 'file'), undefined, 'a __main__ script must not be a dead file');
  assert.equal(f.filter((x) => x.category === 'unreachable').length, 0, 'trailing comment after return must not be unreachable');
});

test('py-relative: relative imports resolve, live symbols are never flagged', () => {
  const f = findingsFor('py-relative');
  // Every live symbol must have NO finding at all. With broken relative
  // resolution these all came back REVIEW ("0 callers, but referenced
  // by name as a string elsewhere") and their files came back REVIEW too.
  assert.equal(bySymbol(f, 'pkg/utils.py', 'helper_fn'), undefined);
  assert.equal(bySymbol(f, 'pkg/core.py', 'run'), undefined);
  assert.equal(bySymbol(f, 'shared.py', 'shared_fn'), undefined);
  assert.equal(byCategory(f, 'pkg/utils.py', 'file'), undefined);
  assert.equal(byCategory(f, 'pkg/core.py', 'file'), undefined);
  assert.equal(byCategory(f, 'shared.py', 'file'), undefined);
  assert.equal(byCategory(f, 'pkg/__init__.py', 'file'), undefined);
  // __init__.py imports are re-exports of the package namespace
  // (`from . import utils` makes pkg.utils importable) — never dead
  // imports, even though nothing in the file itself uses the names.
  assert.equal(bySymbol(f, 'pkg/__init__.py', 'utils'), undefined);
  assert.equal(bySymbol(f, 'pkg/__init__.py', 'run'), undefined);
  // deep.py is genuinely unimported: the file is SAFE, the exported
  // function is REVIEW, never SAFE.
  assert.equal(byCategory(f, 'pkg/sub/deep.py', 'file').grade, 'SAFE');
  assert.equal(bySymbol(f, 'pkg/sub/deep.py', 'deep').grade, 'REVIEW');
});

test('py-relative: SAFE false-positive rate is 0%', () => {
  const f = findingsFor('py-relative');
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set(['file:pkg/sub/deep.py']);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
});

test('py-imports: module dunders are KEEP, never SAFE or deleted', () => {
  const f = findingsFor('py-imports');
  // __version__ / __author__ are read by packaging tooling, __all__
  // defines the public exports — all three were flagged SAFE before.
  assert.equal(bySymbol(f, 'pkg/__init__.py', '__version__').grade, 'KEEP');
  assert.equal(bySymbol(f, 'pkg/__init__.py', '__author__').grade, 'KEEP');
  assert.equal(bySymbol(f, 'pkg/__init__.py', '__all__').grade, 'KEEP');
  // The names listed in __all__ are live: main.py imports them.
  assert.equal(bySymbol(f, 'pkg/__init__.py', 'helper'), undefined);
});

test('py-imports: dotted imports bind the top-level name', () => {
  const f = findingsFor('py-imports');
  // `import pkg.sub` binds `pkg`; used as pkg.sub.deep_fn() — the
  // submodule and its function are live.
  assert.equal(bySymbol(f, 'pkg/sub.py', 'deep_fn'), undefined);
  assert.equal(byCategory(f, 'pkg/sub.py', 'file'), undefined);
  // `import os.path` binds `os`; unused here, so the dead import is
  // found (before, the import statement leaked its own names into the
  // reference set and no unused Python import was ever flagged).
  assert.equal(bySymbol(f, 'unused_imports.py', 'os').grade, 'SAFE');
  assert.equal(bySymbol(f, 'unused_imports.py', 'os').category, 'import');
  // The used import on the next line is not flagged.
  assert.equal(bySymbol(f, 'unused_imports.py', 'json'), undefined);
  assert.equal(bySymbol(f, 'unused_imports.py', 'alive'), undefined);
});

test('py-imports: SAFE false-positive rate is 0%', () => {
  const f = findingsFor('py-imports');
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set(['import:unused_imports.py:os']);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
});

test('py-multiline: multi-line imports resolve, dead ones are found (CLI parity)', () => {
  const f = findingsFor('py-multiline');
  assert.equal(bySymbol(f, 'multiline.py', 'defaultdict').grade, 'SAFE');
  assert.equal(bySymbol(f, 'multiline.py', 'OrderedDict').grade, 'SAFE');
  assert.equal(bySymbol(f, 'multiline.py', 'regex').grade, 'SAFE');
  assert.equal(bySymbol(f, 'multiline.py', 'Counter'), undefined);
  assert.equal(bySymbol(f, 'multiline.py', 'ospath'), undefined);
  assert.equal(bySymbol(f, 'multiline.py', 'json'), undefined);
  assert.equal(bySymbol(f, 'multiline.py', 'build'), undefined);
  assert.equal(byCategory(f, 'multiline.py', 'file'), undefined);
});

test('py-multiline: SAFE false-positive rate is 0% (CLI)', () => {
  const f = findingsFor('py-multiline');
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set([
    'import:multiline.py:defaultdict', 'import:multiline.py:OrderedDict',
    'import:multiline.py:regex',
  ]);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
});

test('js-framework: Next.js route files are never flagged', () => {
  const f = findingsFor('js-framework');
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0);
  assert.equal(f.filter((x) => x.grade === 'REVIEW').length, 0);
  assert.ok(f.every((x) => x.grade === 'KEEP'));
});

test('js-framework: middleware / proxy files are framework entry points at any depth', () => {
  const f = findingsFor('js-framework');
  // docker/proxy.ts is the Next.js middleware (Next 15.2+ renames
  // middleware.ts to proxy.ts). The default-exported middleware function
  // and the config.matcher export are framework-resolved, never dead.
  assert.equal(byCategory(f, 'docker/proxy.ts', 'file').grade, 'KEEP');
  assert.equal(bySymbol(f, 'docker/proxy.ts', 'middleware').grade, 'KEEP');
  assert.equal(bySymbol(f, 'docker/proxy.ts', 'config').grade, 'KEEP');
  // The type-only import is used (parameter type) — not a dead import.
  assert.equal(bySymbol(f, 'docker/proxy.ts', 'NextRequest'), undefined);
});

test('js-string: prose mentions are not string references', () => {
  const f = findingsFor('js-string');
  // Mentioned only as words in sentences (string literals, README, .txt).
  assert.equal(bySymbol(f, 'src/index.js', 'render').grade, 'SAFE');
  assert.equal(bySymbol(f, 'src/index.js', 'named').grade, 'SAFE');
  // Mentioned only inside a URL-encoded token: `%70age` is not a
  // reference to `age` (a digit before the name breaks the boundary).
  assert.equal(bySymbol(f, 'src/index.js', 'age').grade, 'SAFE');
  // Mentioned as code: dotted string and whole string in config.json.
  // Both helpers are module-private (never exported), so no string
  // elsewhere can reference them: SAFE, like the prose mentions.
  // (An exported helper named the same way stays REVIEW — see
  // local-string-entries.)
  assert.equal(bySymbol(f, 'src/index.js', 'handler').grade, 'SAFE');
  assert.equal(bySymbol(f, 'src/index.js', 'wired').grade, 'SAFE');
  // No other SAFE findings: nothing live is flagged, no file is dead.
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set(['function:src/index.js:render', 'function:src/index.js:named', 'function:src/index.js:age', 'function:src/index.js:handler', 'function:src/index.js:wired']);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
});

test('py-string: docstring prose is not a string reference', () => {
  const f = findingsFor('py-string');
  // Mentioned only in a docstring, a sentence string, and README prose.
  assert.equal(bySymbol(f, 'main.py', '_load').grade, 'SAFE');
  // Mentioned as code: dotted string and whole string in config.yaml.
  assert.equal(bySymbol(f, 'main.py', 'sync').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'main.py', 'dump').grade, 'REVIEW');
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set(['function:main.py:_load']);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
});

test('fixtures: fixture directories are excluded by default, includeFixtures opts back in', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-fixtures-'));
  const write = (rel, content) => {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  };
  write('package.json', JSON.stringify({ name: 't', main: 'src/index.js' }));
  write('src/index.js', "const { live } = require('./live');\nconsole.log(live());\n");
  write('src/live.js', 'function live() { return 1; }\nmodule.exports = { live };\n');
  // Planted dead code in fixture dirs at several depths.
  write('fixtures/dead.js', 'function plantedDead() { return 1; }\nmodule.exports = { plantedDead };\n');
  write('test/fixtures/dead2.js', 'function plantedDead2() { return 1; }\nmodule.exports = { plantedDead2 };\n');
  write('src/__fixtures__/dead3.js', 'function plantedDead3() { return 1; }\nmodule.exports = { plantedDead3 };\n');
  const def = scan(dir).findings;
  assert.equal(def.length, 0, `fixture dirs must be excluded by default, got: ${JSON.stringify(def.map((f) => `${f.file}:${f.symbol || ''}`))}`);
  const inc = scan(dir, { includeFixtures: true }).findings;
  assert.ok(inc.some((f) => f.symbol === 'plantedDead'), 'plantedDead must be found with includeFixtures');
  assert.ok(inc.some((f) => f.symbol === 'plantedDead2'), 'plantedDead2 must be found with includeFixtures');
  assert.ok(inc.some((f) => f.symbol === 'plantedDead3'), 'plantedDead3 must be found with includeFixtures');
});

test('ts-types: references in type positions count as uses', () => {
  const f = findingsFor('ts-types');
  // import type bindings used only as annotations / type arguments /
  // typeof — the axios declaration-consumer / umami api-client shape.
  for (const symbol of ['Client', 'Response', 'User', 'CustomResponse']) {
    assert.equal(bySymbol(f, 'src/consumer.ts', symbol), undefined, `${symbol} is used in a type position and must not be flagged`);
  }
  assert.equal(bySymbol(f, 'src/consumer.ts', 'client'), undefined, 'declare const client is used via typeof');
  assert.equal(bySymbol(f, 'src/consumer.ts', 'request'), undefined, 'request is called with type arguments');
  assert.equal(bySymbol(f, 'src/consumer.ts', 'runCheck'), undefined, 'runCheck is imported by the entry point');
  // The genuinely dead items are still found.
  assert.equal(bySymbol(f, 'src/consumer.ts', 'UnusedImport').grade, 'SAFE');
  assert.equal(bySymbol(f, 'src/consumer.ts', 'UnusedImport').category, 'import');
  assert.equal(bySymbol(f, 'src/consumer.ts', 'LocalDead').grade, 'SAFE');
  assert.equal(bySymbol(f, 'src/client.ts', 'NeverUsed').grade, 'REVIEW');
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set([
    'import:src/consumer.ts:UnusedImport', 'type:src/consumer.ts:LocalDead',
  ]);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
});

test('ts-enum-forin: an enum iterated with for...in is used (Knip 6.49.0 #2460)', () => {
  const f = findingsFor('ts-enum-forin');
  // Knip 6.49.0 fixed enum members iterated with `for...in` being
  // reported as unused (#2460). deadcode-map never had that shape:
  // enum members are not definitions, and the `for...in` right-hand
  // side is a bare read of the enum, so the enum is live. This test
  // pins that — Color (for...in), Status (Object.keys) and Local
  // (for...in inside a live function) must have no finding at all.
  for (const symbol of ['Color', 'Status', 'Local']) {
    assert.equal(bySymbol(f, 'src/enums.ts', symbol) ?? bySymbol(f, 'src/local.ts', symbol), undefined, `${symbol} is read at runtime and must not be flagged`);
  }
  // Enum members are not definitions, so no member can ever be a finding.
  const members = ['Red', 'Green', 'Blue', 'Active', 'Paused', 'One', 'Two', 'A', 'B', 'X', 'Y'];
  assert.equal(f.filter((x) => members.includes(x.symbol)).length, 0, 'enum members must never be findings');
  // The genuinely dead enums are still found.
  assert.equal(bySymbol(f, 'src/enums.ts', 'NeverTouched').grade, 'SAFE');
  assert.equal(bySymbol(f, 'src/dead.ts', 'Dead').grade, 'SAFE');
  const safe = f.filter((x) => x.grade === 'SAFE');
  assert.equal(safe.length, 2, 'exactly the two dead enums are SAFE');
});

test('js-dynamic-import-destructure: names destructured from await import() are real imports (Knip 6.51.0 #2480)', () => {
  const f = findingsFor('js-dynamic-import-destructure');
  // Knip 6.51.0 #2480 fixed namespace member access through dynamic
  // imports; its fixture destructures `Helpers` out of
  // `await import('./dynamic-only')`. deadcode-map credited the
  // member-access form (`ns.called()`) already, via the graph's
  // member-use channel — but a name destructured straight out of the
  // awaited import graded REVIEW "exported but never imported", the
  // same false REVIEW require() destructuring never had. Both forms
  // must now have no finding at all.
  for (const [file, symbol] of [
    ['src/mod-direct.js', 'called'], ['src/mod-direct.js', 'readVal'],
    ['src/mod-direct.js', 'renamed'], ['src/mod-direct.js', 'defFn'],
    ['src/mod-ns.js', 'called'], ['src/mod-ns.js', 'readVal'],
  ]) {
    assert.equal(bySymbol(f, file, symbol), undefined, `${symbol} in ${file} is imported via dynamic import() and must not be flagged`);
  }
  // Controls: the member-access form and require() destructuring were
  // already correct, and stay correct.
  for (const [file, symbol] of [
    ['src/mod-member.js', 'called'], ['src/mod-member.js', 'readVal'],
    ['src/mod-require.js', 'called'], ['src/mod-require.js', 'readVal'],
  ]) {
    assert.equal(bySymbol(f, file, symbol), undefined, `${symbol} in ${file} must not be flagged`);
  }
  // The genuinely dead exports are still found, in every module.
  for (const file of ['src/mod-direct.js', 'src/mod-ns.js', 'src/mod-member.js', 'src/mod-require.js']) {
    assert.equal(bySymbol(f, file, 'neverCalled').grade, 'SAFE');
    assert.equal(bySymbol(f, file, 'neverVal').grade, 'SAFE');
  }
  // Batch 112: non-call member reads of a namespace whose name is
  // also used bare in the importer (`extra.extra` — the SST infra
  // shape — a local `bareVal` beside `bareNs.bareVal`, optional
  // chain, assignment binding, direct `(await import()).directVal`,
  // .then() member + destructured forms, a promise variable,
  // computed `ns['compVal']` / ns[`compTpl`], require() member read
  // and `ns.default`) all graded SAFE: the graph inferred member
  // reads as references-minus-bare, and only member CALLS had a
  // rescue. The parser now records memberRefs explicitly.
  for (const [file, symbol] of [
    ['src/mod-member-same.js', 'extra'], ['src/mod-member-bare.js', 'bareVal'],
    ['src/mod-member-optional.js', 'optVal'], ['src/mod-member-assign.js', 'assignVal'],
    ['src/mod-member-direct.js', 'directVal'], ['src/mod-member-then.js', 'thenVal'],
    ['src/mod-member-then.js', 'thenDestructured'], ['src/mod-member-promise.js', 'promiseVal'],
    ['src/mod-member-computed.js', 'compVal'], ['src/mod-member-computed.js', 'compTpl'],
    ['src/mod-member-req.js', 'reqVal'], ['src/mod-member-default.js', 'defMemberFn'],
    ['src/mod-member-promise-all.js', 'promiseAllVal'],
  ]) {
    assert.equal(bySymbol(f, file, symbol), undefined, `${symbol} in ${file} is member-read and must not be flagged`);
  }
  // Precision control: an object-literal key is not a member read,
  // so controlVal (named only as `{ controlVal: 99 }` in a
  // side-effect importer) is genuinely dead — the old inference
  // over-kept it.
  assert.equal(bySymbol(f, 'src/mod-member-control.js', 'controlVal').grade, 'SAFE');
  for (const [file, symbol] of [
    ['src/mod-member-same.js', 'neverSame'], ['src/mod-member-bare.js', 'neverBare'],
    ['src/mod-member-optional.js', 'neverOpt'], ['src/mod-member-assign.js', 'neverAssign'],
    ['src/mod-member-direct.js', 'neverDirect'], ['src/mod-member-then.js', 'neverThen'],
    ['src/mod-member-promise.js', 'neverPromise'], ['src/mod-member-computed.js', 'neverComp'],
    ['src/mod-member-req.js', 'neverReq'], ['src/mod-member-default.js', 'neverDefault'],
    ['src/mod-member-control.js', 'neverControl'], ['src/mod-member-promise-all.js', 'neverPromiseAll'],
  ]) {
    assert.equal(bySymbol(f, file, symbol).grade, 'SAFE', `${symbol} in ${file} is planted dead`);
  }
  // Parser pin: memberRefs holds member reads only — no object keys,
  // no method/field declaration names, no exports.NAME writes.
  const { parseJsTs } = require('../src/parse-js');
  const parsed = parseJsTs('x.js',
    "const a = ns.foo; const b = ns['bar']; const { qux, ren: r } = obj;"
    + ' const o = { keyOnly: 1, method() {} }; exports.out = 1;'
    + ' class C { field = 1; meth() {} }', '.js');
  assert.deepEqual(parsed.memberRefs, ['bar', 'foo', 'qux', 'ren']);
  const safe = f.filter((x) => x.grade === 'SAFE');
  assert.equal(safe.length, 21, 'exactly the planted dead exports plus the object-key control are SAFE');
});

test('js-jsdoc-link: an import used only in a JSDoc {@link} is live', () => {
  const f = findingsFor('js-jsdoc-link');
  // ObjectDirective / FunctionDirective are referenced only in JSDoc
  // doc links (`@deprecated use {@link FunctionDirective} instead`,
  // `{@linkcode ObjectDirective}`) — TypeScript resolves the link
  // target, so the imports are used, not dead (vuejs/vue
  // types/options.d.ts imports them exactly this way).
  for (const symbol of ['ObjectDirective', 'FunctionDirective']) {
    assert.equal(bySymbol(f, 'src/options.ts', symbol), undefined, `${symbol} is linked from JSDoc and must not be flagged`);
  }
  // The genuinely dead imports are still found: one never mentioned
  // at all, and one mentioned only in a prose comment sentence — a
  // bare word in prose is not a {@link}, so it stays flaggable.
  assert.equal(bySymbol(f, 'src/options.ts', 'UnusedDirective').grade, 'SAFE');
  assert.equal(bySymbol(f, 'src/options.ts', 'UnusedDirective').category, 'import');
  assert.equal(bySymbol(f, 'src/options.ts', 'PlainMention').grade, 'SAFE');
  assert.equal(bySymbol(f, 'src/options.ts', 'PlainMention').category, 'import');
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set([
    'import:src/options.ts:UnusedDirective', 'import:src/options.ts:PlainMention',
  ]);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
});

test('py-annotations: string annotations, TYPE_CHECKING and __all__ count as uses', () => {
  const f = findingsFor('py-annotations');
  // TYPE_CHECKING imports used only in string annotations.
  for (const symbol of ['Context', 'Buffer', 'TypeAdapter']) {
    assert.equal(bySymbol(f, 'pkg/core.py', symbol), undefined, `${symbol} is used in a string annotation and must not be flagged`);
  }
  // Names re-exported via __all__ (tuple form) are live re-exports.
  for (const symbol of ['Annotated', 'get_type_hints']) {
    assert.equal(bySymbol(f, 'pkg/core.py', symbol), undefined, `${symbol} is re-exported via __all__ and must not be flagged`);
  }
  assert.equal(bySymbol(f, 'pkg/core.py', 'run'), undefined, 'run is re-exported by the package __init__');
  // Module re-exported from __init__: its contents are public API, and
  // attribute use through the package (pkg.colors.RED) counts as use.
  assert.equal(bySymbol(f, 'pkg/colors.py', 'RED'), undefined, 'typer.colors.RED shape: used via the package attribute');
  assert.equal(bySymbol(f, 'pkg/colors.py', 'GREEN'), undefined);
  assert.equal(bySymbol(f, 'pkg/colors.py', 'BLUE').grade, 'REVIEW', 're-exported but never used anywhere: REVIEW at most, never SAFE');
  // The genuinely dead import is still found.
  assert.equal(bySymbol(f, 'pkg/core.py', 'os').grade, 'SAFE');
  assert.equal(bySymbol(f, 'pkg/core.py', 'os').category, 'import');
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set(['import:pkg/core.py:os']);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
});

test('py-reexports: redundant aliases, noqa imports and compat shims are re-exports, never dead imports', () => {
  const f = findingsFor('py-reexports');
  // `from . import helpers as helpers` in __init__ re-exports the module.
  assert.equal(bySymbol(f, 'pkg/helpers.py', 'assist'), undefined, 'helpers.assist is used through the package');
  assert.equal(byCategory(f, 'pkg/helpers.py', 'file'), undefined, 'a re-exported module is not a dead file');
  // Compat shim: its imports ARE its public API.
  for (const symbol of ['json', 'socket', 'OrderedDict', 'urlparse']) {
    assert.equal(bySymbol(f, 'pkg/compat.py', symbol), undefined, `${symbol} in a compat shim is a re-export, never a dead import`);
  }
  // An explicit re-export or backwards-compatibility comment on the
  // import line marks it intentional (requests keeps to_native_string
  // "for backwards compatibility" and should_bypass_proxies as a
  // "re-export for external consumers"): never a dead import. The
  // comment may sit on a middle line of a multi-line import or on the
  // line directly above it.
  assert.equal(bySymbol(f, 'pkg/core.py', 'Counter'), undefined, 'Counter is re-exported by comment, never a dead import');
  assert.equal(bySymbol(f, 'pkg/core.py', 'OrderedDict'), undefined, 'OrderedDict is kept for backwards compatibility, never a dead import');
  // The genuinely dead import is still found.
  assert.equal(bySymbol(f, 'pkg/core.py', 'os').grade, 'SAFE');
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set(['import:pkg/core.py:os']);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
});

test('js-reexports: export { X } re-exports an import, and .js imports resolve to .ts files', () => {
  const f = findingsFor('js-reexports');
  // `import { helper } from './lib.js'` resolves to lib.ts (TS ESM
  // style), and `export { helper }` in reexport.ts counts as a use.
  assert.equal(bySymbol(f, 'src/reexport.ts', 'helper'), undefined, 'export { helper } is a use of the imported binding');
  assert.equal(bySymbol(f, 'src/lib.ts', 'helper'), undefined, 'helper is imported (and re-exported) through the .js specifier');
  assert.equal(bySymbol(f, 'src/runner.ts', 'run'), undefined, 'run is imported through the .js specifier');
  assert.equal(byCategory(f, 'src/runner.ts', 'file'), undefined);
  assert.equal(byCategory(f, 'src/lib.ts', 'file'), undefined);
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0);
});

test('js-export-list: local export { ... } lists do not count as uses, but re-exporting an import does', () => {
  const f = findingsFor('js-export-list');
  // A locally defined name in a local `export { ... }` list is a public
  // export, not a use: it grades REVIEW (exported but never imported),
  // never invisible and never SAFE. This holds for a single-line list,
  // an `as` alias (the LOCAL name is the definition), and a multi-line
  // list. A name imported by the entry point has no finding, and the
  // unexported dead function is SAFE.
  assert.equal(bySymbol(f, 'src/lib.js', 'onlyExported').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'src/lib.js', 'aliasedFn').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'src/lib.js', 'multiExported').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'src/lib.js', 'deadFn').grade, 'SAFE');
  assert.equal(bySymbol(f, 'src/lib.js', 'importedFn'), undefined, 'importedFn is imported and called by the entry point');
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 1);
});

test('js-alias: tsconfig paths aliases (@/* and exact @util) resolve to real files', () => {
  const f = findingsFor('js-alias');
  // Both the star alias and the exact alias import helper from util.ts.
  assert.equal(bySymbol(f, 'src/lib/util.ts', 'helper'), undefined, 'helper is imported through @/lib/util and @util');
  assert.equal(byCategory(f, 'src/lib/util.ts', 'file'), undefined, 'util.ts is imported through an alias');
  // An exported-but-unimported function in the same file is still REVIEW.
  assert.equal(bySymbol(f, 'src/lib/util.ts', 'unusedFn').grade, 'REVIEW');
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0);
});

test('py-decorated: a decorated method is a method (REVIEW, never SAFE); bare annotations and TypeAlias strings and %-format placeholders are live', () => {
  const f = findingsFor('py-decorated');
  // @contextmanager def session is called from main.py via an instance
  // (the member-use rule attributes it), so it has no finding. An
  // UNCALLED decorated method must be a method (REVIEW cap), never a
  // SAFE function — before the fix its kind was 'function' because the
  // decorator wrapper hid the class-body parent.
  assert.equal(bySymbol(f, 'app.py', 'session'), undefined, 'session is called via an instance in main.py');
  assert.equal(bySymbol(f, 'app.py', 'unused_ctx').grade, 'REVIEW');
  // A bare annotation (`timeout: int`, no value) creates no binding.
  assert.equal(bySymbol(f, 'app.py', 'timeout'), undefined, 'a bare annotation is a type declaration, not a definition');
  // "Response" inside a TypeAlias value is a forward reference.
  assert.equal(bySymbol(f, 'app.py', 'Response'), undefined, 'a TypeAlias value string is a forward reference');
  // %(complete_func)s in a template string is a runtime lookup.
  assert.equal(bySymbol(f, 'app.py', 'complete_func'), undefined, 'a %-format placeholder is a use');
  // The template itself and the alias are exported but unimported: REVIEW.
  assert.equal(bySymbol(f, 'app.py', 'TEMPLATE').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'app.py', 'Hook').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'app.py', 'make_client'), undefined);
  assert.equal(bySymbol(f, 'app.py', 'run'), undefined);
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0);
});

test('monorepo: a private sub-package under a published root is still a library', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-monorepo-'));
  const write = (rel, content) => {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  };
  // Root is the published package (exports); the sub-package is marked
  // private because it is published through the root (preact's compat/
  // and hooks/ layout). Its exports are public API — REVIEW, never SAFE.
  write('package.json', JSON.stringify({ name: 'root-pkg', main: 'index.js', exports: { '.': './index.js' } }));
  write('index.js', 'console.log("root");\n');
  write('packages/sub/package.json', JSON.stringify({ name: 'sub-pkg', private: true, main: 'src/index.js' }));
  write('packages/sub/src/index.js', 'export function pubFn() { return 1; }\nexport const pubVal = 1;\n');
  const f = scan(dir).findings;
  assert.equal(bySymbol(f, 'packages/sub/src/index.js', 'pubFn').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'packages/sub/src/index.js', 'pubVal').grade, 'REVIEW');
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0);
});

test('py-pydantic: model fields, validators and overload groups are framework-invoked, never SAFE', () => {
  const f = findingsFor('py-pydantic');
  // Pydantic BaseModel fields (populated from external data) and
  // @dataclass fields: either no finding (a string hit or a call
  // proves them used) or a KEEP finding — never SAFE or REVIEW.
  for (const symbol of ['name', 'schema_', 'vocabulary', 'x', 'y', 'extra_field']) {
    const found = bySymbol(f, 'models.py', symbol);
    assert.ok(!found || found.grade === 'KEEP', `${symbol} is a model field — must be KEEP or absent, never ${found && found.grade}`);
  }
  // @model_validator is invoked by Pydantic at validation time.
  const check = bySymbol(f, 'models.py', 'check');
  assert.ok(!check || check.grade === 'KEEP', '@model_validator is framework-invoked');
  // The @overload group (2 stubs + implementation) is kept whole; the
  // implementation is called from main.py, so it may also be absent.
  const get = bySymbol(f, 'models.py', 'get');
  assert.ok(!get || get.grade === 'KEEP', 'an overload group is kept, stubs and implementation alike');
  // A genuinely unused plain function in the same library is still REVIEW.
  assert.equal(bySymbol(f, 'models.py', 'unused_fn').grade, 'REVIEW');
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0);
});

test('py-class-attrs: framework-consumed class attributes are never SAFE', () => {
  const f = findingsFor('py-class-attrs');
  // (c) Config/theme class: a subclass of an externally-defined base
  // whose body defines only attributes is read by the framework at
  // runtime (the Pygments Style subclass shape) — KEEP, never SAFE.
  for (const symbol of ['background_color', 'default_style', 'styles']) {
    assert.equal(bySymbol(f, 'theme.py', symbol).grade, 'KEEP', `${symbol} is a config-class attribute`);
  }
  // (b) Override of an externally-defined parent attribute (the
  // Werkzeug Response.default_mimetype shape): the parent source is
  // not in the repo, so it cannot be proven dead — REVIEW, never SAFE.
  // The class defines a method, so the config-class rule does not fire.
  assert.equal(bySymbol(f, 'response.py', 'default_mimetype').grade, 'REVIEW');
  // (a) Chained-assignment aliases of a method defined in the same
  // class (the NullSession `popitem = _fail` shape): the names are one
  // object with the method, part of the class interface — KEEP.
  for (const symbol of ['clear', 'pop', 'popitem']) {
    assert.equal(bySymbol(f, 'sessions.py', symbol).grade, 'KEEP', `${symbol} is an alias of the _fail method`);
  }
  // (d) A class attribute documented with a Sphinx `#:` comment is part
  // of the class's documented public API (the pickle_based shape) —
  // REVIEW, never SAFE.
  assert.equal(bySymbol(f, 'sessions.py', 'pickle_based').grade, 'REVIEW');
  // Negatives (batch 33): class attributes of a LIVE class are public
  // surface — readable by attribute lookup from anywhere the class is
  // reachable — so they are REVIEW, never SAFE, even with no reader
  // in the repo. Plain, Child and Widget are all imported by the
  // entry point, so their dead attributes grade REVIEW here.
  for (const symbol of ['dead_attr', 'child_dead_attr', 'first', 'second']) {
    assert.equal(bySymbol(f, 'plain.py', symbol).grade, 'REVIEW', `${symbol} is a class attribute of a live class`);
  }
  // Module-level names keep the old grade: the chained module-level
  // assignment is still SAFE.
  assert.equal(bySymbol(f, 'plain.py', '_first').grade, 'SAFE');
  assert.equal(bySymbol(f, 'plain.py', '_second').grade, 'SAFE');
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set([
    'variable:plain.py:_first', 'variable:plain.py:_second',
  ]);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
});

test('py-batch14-class-attrs: class attributes of a live class are public surface, never SAFE (batch 33)', () => {
  const f = findingsFor('py-batch14-class-attrs');
  // The Typer shape: annotated class attributes on a live, exported
  // class (imported by the entry point) are public API — downstream
  // code can read CommandGroup.command_class without any in-repo
  // reference. Before the fix all three graded SAFE.
  assert.equal(bySymbol(f, 'plain.py', 'command_class').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'plain.py', 'group_class').grade, 'REVIEW');
  // The Django shape: a plain class attribute on a live mixin class.
  assert.equal(bySymbol(f, 'plain.py', 'handles_files').grade, 'REVIEW');
  assert.match(bySymbol(f, 'plain.py', 'handles_files').reason, /live class HandlerMixin/);
  // Negatives: a class attribute read via self in the same file is
  // live (no finding), and a class-body lambda is a method — REVIEW
  // by the method rule, not by this one.
  assert.equal(bySymbol(f, 'plain.py', 'limit'), undefined);
  assert.equal(bySymbol(f, 'plain.py', 'run').grade, 'REVIEW');
  // Nothing in this fixture is SAFE any more.
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0);
});

test('py-class-attr-dead: class attributes of a dead class stay SAFE (batch 33 boundary)', () => {
  const f = findingsFor('py-class-attr-dead');
  // The public-surface rule fires only for a LIVE class. Orphan lives
  // in a module nothing imports (dead file, app repo via manage.py),
  // and Inner belongs to a factory nothing calls — so their
  // attributes are dead with their classes, not public surface.
  assert.equal(bySymbol(f, 'deadmod.py', 'orphan_attr').grade, 'SAFE');
  assert.equal(bySymbol(f, 'factory.py', 'hidden').grade, 'SAFE');
  // Controls: the dead classes and the dead module-level variable.
  assert.equal(bySymbol(f, 'deadmod.py', 'Orphan').grade, 'SAFE');
  assert.equal(bySymbol(f, 'deadmod.py', 'orphan_var').grade, 'SAFE');
  assert.equal(bySymbol(f, 'factory.py', 'make_widget').grade, 'SAFE');
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set([
    'file:deadmod.py',
    'class:deadmod.py:Orphan',
    'variable:deadmod.py:orphan_attr',
    'variable:deadmod.py:orphan_var',
    'file:factory.py',
    'function:factory.py:make_widget',
    'variable:factory.py:hidden',
  ]);
  assert.deepEqual(new Set(safe.map((s) => `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`)), expectedSafe);
});

test('ts-ambient: declare module augmentation is declaration merging, never dead', () => {
  const f = findingsFor('ts-ambient');
  assert.equal(bySymbol(f, 'src/devtools.ts', 'StoreMutators').grade, 'KEEP');
  assert.equal(byCategory(f, 'src/devtools.ts', 'file'), undefined, 'the augmentation file is imported by the entry point');
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0);
});

test('ts-testfile: a file literally named test.ts holds type-test functions — KEEP, never SAFE', () => {
  const f = findingsFor('ts-testfile');
  assert.equal(byCategory(f, 'src/foo/test.ts', 'file').grade, 'KEEP');
  assert.equal(bySymbol(f, 'src/foo/test.ts', '_test').grade, 'KEEP');
  assert.equal(bySymbol(f, 'src/lib.ts', 'usedFn'), undefined);
  assert.equal(bySymbol(f, 'src/lib.ts', 'unusedExport').grade, 'REVIEW');
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0);
});

test('unreachable: code marked pragma: no cover / istanbul ignore is intentional, never flagged', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-pragma-'));
  const write = (rel, content) => {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  };
  write('package.json', JSON.stringify({ name: 't', main: 'src/index.js' }));
  write('src/index.js', "const { run } = require('./lib');\nconsole.log(run());\n");
  write('src/lib.js', [
    'function run() { return 1; }',
    'function gen() {',
    '  /* istanbul ignore next */',
    '  throw new Error("never");',
    '  return 2;',
    '}',
    'module.exports = { run, gen };',
    '',
  ].join('\n'));
  write('main.py', "from mod import run\n\nif __name__ == '__main__':\n    print(run())\n");
  write('mod.py', [
    'def run():',
    '    return 1',
    '',
    '',
    'def gen():',
    '    raise RuntimeError("never")  # pragma: no cover',
    '    yield 1',
    '',
  ].join('\n'));
  const f = scan(dir).findings;
  assert.equal(byCategory(f, 'src/lib.js', 'unreachable'), undefined, 'the istanbul-ignored return is intentional');
  assert.equal(byCategory(f, 'mod.py', 'unreachable'), undefined, 'the pragma: no cover yield is intentional');
  // gen is exported but never imported: still REVIEW (the pragma only
  // covers the unreachable statement inside it, not the function).
  assert.equal(bySymbol(f, 'src/lib.js', 'gen').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'mod.py', 'gen').grade, 'REVIEW');
});

test('js-methods: a method is not used by its own declaration line; new counts as a constructor call', () => {
  const f = findingsFor('js-methods');
  // A method's own declaration line used to leak its name into the
  // file's references, so methods never got findings at all.
  assert.equal(bySymbol(f, 'src/widget.js', 'neverCalled').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'src/widget.js', 'neverCalled').category, 'method');
  // The constructor is called via `new Widget()` in the entry point,
  // and used() is called on the instance — neither is flagged.
  assert.equal(bySymbol(f, 'src/widget.js', 'constructor'), undefined);
  assert.equal(bySymbol(f, 'src/widget.js', 'used'), undefined);
  assert.equal(bySymbol(f, 'src/widget.js', 'Widget'), undefined);
});

test('js-app vs js-library: exported-but-uncalled is SAFE in an app, REVIEW in a library', () => {
  const app = findingsFor('js-app');
  assert.equal(bySymbol(app, 'src/lib.js', 'usedFn'), undefined);
  assert.equal(bySymbol(app, 'src/lib.js', 'neverCalled').grade, 'SAFE', 'app-internal export with 0 callers is dead');
  assert.equal(bySymbol(app, 'src/lib.js', 'privateDead').grade, 'SAFE');
  assert.equal(bySymbol(app, 'src/lib.js', 'UNUSED_CONST').grade, 'SAFE');
  const lib = findingsFor('js-library');
  assert.equal(bySymbol(lib, 'src/lib.js', 'usedFn'), undefined);
  assert.equal(bySymbol(lib, 'src/lib.js', 'neverCalled').grade, 'REVIEW', 'published-library export is public API, never SAFE');
  assert.equal(bySymbol(lib, 'src/lib.js', 'UNUSED_CONST').grade, 'REVIEW');
  assert.equal(bySymbol(lib, 'src/lib.js', 'privateDead').grade, 'SAFE', 'unexported dead code is SAFE even in a library');
});

test('js-cascade: symbols used only by dead code are dead in the same run', () => {
  const f = findingsFor('js-cascade');
  assert.equal(byCategory(f, 'src/dead-root.js', 'file').grade, 'SAFE');
  const mid = byCategory(f, 'src/dead-mid.js', 'file');
  assert.equal(mid.grade, 'SAFE', 'dead-mid is imported only by dead-root');
  assert.ok(mid.evidence.cascade, 'dead-mid must carry cascade evidence');
  assert.deepEqual(mid.evidence.cascade.via, ['src/dead-root.js']);
  assert.equal(mid.evidence.cascade.iteration, 2);
  const leaf = byCategory(f, 'src/dead-leaf.js', 'file');
  assert.equal(leaf.grade, 'SAFE', 'dead-leaf is imported only by dead-mid');
  assert.ok(leaf.evidence.cascade, 'dead-leaf must carry cascade evidence');
  assert.deepEqual(leaf.evidence.cascade.via, ['src/dead-mid.js']);
  assert.equal(leaf.evidence.cascade.iteration, 3);
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set([
    'file:src/dead-root.js', 'file:src/dead-mid.js', 'file:src/dead-leaf.js',
  ]);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
});

test('js-cascade-chain: a dead chain longer than six files is fully reported (batch 27)', () => {
  const f = findingsFor('js-cascade-chain');
  // Batch 27 Bug 1: the fixpoint used to stop after 6 iterations, so
  // f7 and f8 of an 8-file dead chain got no finding at all. The loop
  // now runs to fixpoint (bounded by the file count), one link per
  // iteration, each carrying its cascade evidence.
  for (let i = 1; i <= 8; i++) {
    const file = byCategory(f, `f${i}.js`, 'file');
    assert.equal(file.grade, 'SAFE', `f${i}.js must be SAFE`);
    if (i === 1) {
      assert.equal(file.evidence.cascade, undefined, 'the chain root carries no cascade evidence');
    } else {
      assert.equal(file.evidence.cascade.iteration, i, `f${i}.js surfaces in iteration ${i}`);
      assert.deepEqual(file.evidence.cascade.via, [`f${i - 1}.js`]);
    }
    assert.equal(bySymbol(f, `f${i}.js`, `f${i}fn`).grade, 'SAFE', `f${i}fn must be SAFE`);
  }
  // The live side stays live.
  assert.equal(bySymbol(f, 'livehelper.js', 'liveFn'), undefined);
});

test('js-cascade-evidence: a string referrer that died in a later pass stops being cited (batch 27)', () => {
  const f = findingsFor('js-cascade-evidence');
  // Batch 27 Bug 4: echo.js stayed REVIEW (live k.js still mentions
  // it by path, './echo.js'), but its evidence kept citing l.js too,
  // even though l.js itself died SAFE in iteration 2. The
  // first-evidence rule keeps the grade and reason; only the live
  // referrer list is refreshed.
  const echo = byCategory(f, 'echo.js', 'file');
  assert.equal(echo.grade, 'REVIEW');
  assert.deepEqual(echo.evidence.stringRefs, ['k.js'], 'only the live referrer is cited');
  assert.equal(bySymbol(f, 'echo.js', 'echoFn').grade, 'REVIEW');
  assert.equal(byCategory(f, 'm.js', 'file').grade, 'SAFE');
  const l = byCategory(f, 'l.js', 'file');
  assert.equal(l.grade, 'SAFE');
  assert.equal(l.evidence.cascade.iteration, 2);
  assert.deepEqual(l.evidence.cascade.via, ['m.js']);
});

test('js-findid: two distinct findings sharing one base id are both kept (batch 27)', () => {
  const f = findingsFor('js-findid');
  // Batch 27 B7: the finding id was category:file:symbol:startLine,
  // so a second distinct finding with the same id was silently
  // dropped. A finding carrying rangeStart is now disambiguated on
  // collision only (`base#rangeStart`); existing ids are unchanged.
  const methods = f.filter((x) => x.category === 'method' && x.file.endsWith('dup-methods.js') && x.symbol === 'a');
  assert.equal(methods.length, 2, 'both duplicate methods must be reported');
  assert.equal(methods[0].grade, 'REVIEW');
  assert.equal(methods[1].grade, 'REVIEW');
  const imports = f.filter((x) => x.category === 'import' && x.file.endsWith('imports.js') && x.symbol === 'a');
  assert.equal(imports.length, 2, 'both dead imports on one line must be reported');
  assert.equal(imports[0].grade, 'SAFE');
  assert.equal(imports[1].grade, 'SAFE');
  const vars = f.filter((x) => x.category === 'variable' && x.file.endsWith('multi-declarator.js') && x.symbol === 'a');
  assert.equal(vars.length, 2, 'both declarators must be reported');
  const unreachable = f.filter((x) => x.category === 'unreachable' && x.file.endsWith('unreachable.js'));
  assert.equal(unreachable.length, 2, 'both unreachable statements on one line must be reported');
  assert.equal(unreachable[0].grade, 'SAFE');
  assert.equal(unreachable[1].grade, 'SAFE');
  // Every finding in the fixture has a unique id.
  const ids = f.map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length, 'finding ids must be unique');
  // The disambiguated ids keep the base id plus the source offset.
  assert.ok(methods.some((m) => /^method:dup-methods\.js:a:1#\d+$/.test(m.id)), 'second method carries a suffixed id');
  assert.ok(imports.some((m) => /^import:imports\.js:a:1#\d+$/.test(m.id)), 'second import carries a suffixed id');
  assert.ok(unreachable.some((m) => /^unreachable:unreachable\.js::1#\d+$/.test(m.id)), 'second unreachable carries a suffixed id');
});

test('same-file cascade: a helper used only by a dead sibling is dead too (JS + Python)', () => {
  for (const [dir, file, dead] of [
    ['js-same-file-cascade', 'src/cascade.js', ['deadOuter', 'deadInner', 'selfOnly', 'ping', 'pong']],
    ['py-same-file-cascade', 'cascade.py', ['_dead_outer', '_dead_inner', '_self_only', '_ping', '_pong']],
  ]) {
    const f = findingsFor(dir);
    for (const symbol of dead) {
      assert.equal(bySymbol(f, file, symbol).grade, 'SAFE', `${dir}: ${symbol} is used only by dead code`);
    }
    // Live helpers are never flagged: called by a live function, called
    // at the top level, or aliased by a top-level variable initializer.
    for (const symbol of (dir.startsWith('js')
      ? ['liveOuter', 'liveInner', 'topCalled', 'topHelper', 'aliased', 'alias']
      : ['live_outer', 'live_inner', 'top_called', 'top_helper', 'aliased', 'alias'])) {
      assert.equal(bySymbol(f, file, symbol), undefined, `${dir}: ${symbol} must not be flagged`);
    }
    const safe = f.filter((x) => x.grade === 'SAFE');
    const expectedSafe = new Set(dead.map((s) => `function:${file}:${s}`));
    for (const s of safe) {
      const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
      assert.ok(expectedSafe.has(key), `${dir}: unexpected SAFE finding (false positive): ${key}`);
    }
  }
});

test('py-typer: @app.command() / @app.callback() are CLI entry points', () => {
  const f = findingsFor('py-typer');
  assert.equal(bySymbol(f, 'app.py', 'main').grade, 'KEEP', '@app.command() is a CLI entry point');
  assert.equal(bySymbol(f, 'app.py', 'callback').grade, 'KEEP', '@app.callback() is a Typer entry point');
  assert.equal(bySymbol(f, 'app.py', 'helper').grade, 'REVIEW', 'plain exported function in a library is REVIEW, never SAFE');
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0);
});

test('py-framework-receiver: a decorator receiver bound to a framework constructor keeps its handler (batch 47)', () => {
  const f = findingsFor('py-framework-receiver');
  // FastAPI: canonical spellings keep via the raw decorator text.
  assert.equal(bySymbol(f, 'fastapi_routes.py', 'handler_app').grade, 'KEEP', '@app.get on app = FastAPI() is KEEP');
  assert.equal(bySymbol(f, 'fastapi_routes.py', 'handler_router').grade, 'KEEP', '@router.get on router = APIRouter() is KEEP');
  // Non-canonical router variables keep via receiver resolution.
  const api = bySymbol(f, 'fastapi_routes.py', 'handler_api');
  assert.equal(api.grade, 'KEEP', '@api.post on api = APIRouter() is KEEP');
  assert.ok(api.reason.indexOf('via api = APIRouter(...)') >= 0, `reason must name the resolution, got: ${api.reason}`);
  assert.equal(bySymbol(f, 'fastapi_routes.py', 'handler_r1').grade, 'KEEP', '@r1.get on r1 = APIRouter() is KEEP');
  assert.equal(bySymbol(f, 'fastapi_routes.py', 'handler_users_router').grade, 'KEEP', '@users_router.get keeps via the router.get substring');
  // Negatives: a non-framework receiver and an unlisted method stay REVIEW.
  assert.equal(bySymbol(f, 'fastapi_routes.py', 'handler_plain').grade, 'REVIEW', '@plain.get on plain = object() stays REVIEW');
  assert.equal(bySymbol(f, 'fastapi_routes.py', 'handler_unknown_method').grade, 'REVIEW', '@api.unknown names no pack method and stays REVIEW');
  // Flask: a renamed app and a blueprint variable both resolve.
  assert.equal(bySymbol(f, 'flask_views.py', 'view_app').grade, 'KEEP', '@app.route on app = Flask() is KEEP');
  assert.equal(bySymbol(f, 'flask_views.py', 'view_application').grade, 'KEEP', '@application.route on application = Flask() is KEEP');
  assert.equal(bySymbol(f, 'flask_views.py', 'view_bp').grade, 'KEEP', '@bp.route on bp = Blueprint() is KEEP');
  // Typer: a renamed Typer instance resolves to app.command.
  assert.equal(bySymbol(f, 'typer_cmds.py', 'cmd_cli').grade, 'KEEP', '@cli.command on cli = typer.Typer() is KEEP');
  assert.equal(bySymbol(f, 'typer_cmds.py', 'cmd_app').grade, 'KEEP', '@app.command on app = typer.Typer() is KEEP');
  // Ambiguity: one name bound to two constructors resolves nothing.
  assert.equal(bySymbol(f, 'ambiguous.py', 'handler_ambiguous').grade, 'REVIEW', 'an ambiguous receiver stays REVIEW');
  // Annotated assignment records the receiver too.
  assert.equal(bySymbol(f, 'annotated.py', 'handler_annotated').grade, 'KEEP', '@api.get on api: APIRouter = APIRouter() is KEEP');
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0, 'no SAFE may come out of the receiver fixture');
});

test('py-framework-app: a module-level framework app object is the server entry point (batch 48)', () => {
  const f = findingsFor('py-framework-app');
  // Bare apps: the variable is KEEP and the file is an entry file (KEEP), never REVIEW / SAFE.
  const app = bySymbol(f, 'bare_fastapi.py', 'app');
  assert.equal(app.grade, 'KEEP', 'app = FastAPI() with no importer is the server entry point, never REVIEW');
  assert.ok(app.reason.indexOf('framework pack fastapi.json') >= 0 && app.reason.indexOf('app = FastAPI(...)') >= 0, `reason must name the pack and the assignment, got: ${app.reason}`);
  assert.equal(byCategory(f, 'bare_fastapi.py', 'file').grade, 'KEEP', 'a file defining only the app object is an entry file, never SAFE');
  const flaskApp = bySymbol(f, 'bare_flask.py', 'app');
  assert.equal(flaskApp.grade, 'KEEP', 'app = Flask(__name__) with no importer is the server entry point');
  assert.ok(flaskApp.reason.indexOf('framework pack flask.json') >= 0, `reason must name the pack, got: ${flaskApp.reason}`);
  assert.equal(byCategory(f, 'bare_flask.py', 'file').grade, 'KEEP');
  // Name-independent: a sub-application and a Typer CLI keep too.
  assert.equal(bySymbol(f, 'subapp.py', 'subapi').grade, 'KEEP', 'subapi = FastAPI() keeps — the keep is name-independent');
  assert.equal(bySymbol(f, 'typer_cli.py', 'cli').grade, 'KEEP', 'cli = Typer() keeps — Typer maps to the app role');
  // Entry semantics keep the file, not its symbols: an app used by a
  // decorator has no finding, its handler is KEEP, and a dead helper
  // in the same file is still REVIEW.
  assert.equal(bySymbol(f, 'main_fastapi.py', 'app'), undefined, 'app used by @app.get has no finding');
  assert.equal(bySymbol(f, 'main_fastapi.py', 'read_root').grade, 'KEEP', '@app.get handler is KEEP');
  assert.equal(bySymbol(f, 'main_fastapi.py', 'dead_helper').grade, 'REVIEW', 'a dead helper inside main.py is still REVIEW');
  assert.equal(byCategory(f, 'main_fastapi.py', 'file').grade, 'KEEP', 'main.py is an entry file');
  assert.equal(bySymbol(f, 'main_flask.py', 'application'), undefined, 'application used by @application.route has no finding — the Flask name-independence is proven by the file KEEP below, whose reason names "application"');
  assert.equal(bySymbol(f, 'main_flask.py', 'index').grade, 'KEEP', '@application.route handler is KEEP via receiver resolution');
  assert.equal(bySymbol(f, 'main_flask.py', 'dead_helper').grade, 'REVIEW', 'a dead helper inside main.py is still REVIEW');
  const mainFlaskFile = byCategory(f, 'main_flask.py', 'file');
  assert.equal(mainFlaskFile.grade, 'KEEP', 'main.py is an entry file');
  assert.ok(mainFlaskFile.reason.indexOf('"application"') >= 0, `file reason must name the application variable, got: ${mainFlaskFile.reason}`);
  // Negatives: a non-framework constructor and a plain value stay REVIEW.
  assert.equal(bySymbol(f, 'plain.py', 'plain').grade, 'REVIEW', 'plain = object() stays REVIEW');
  assert.equal(bySymbol(f, 'plain.py', 'x').grade, 'REVIEW', 'x = 5 stays REVIEW');
  assert.equal(byCategory(f, 'plain.py', 'file').grade, 'SAFE', 'a file with no app object stays a dead-file candidate');
  // A function-local app is not a module-level entry point.
  assert.equal(bySymbol(f, 'local_app.py', 'app'), undefined, 'a local app = FastAPI() has no finding (returned by its own function)');
  assert.equal(byCategory(f, 'local_app.py', 'file').grade, 'SAFE', 'a local app does not make its file an entry file');
  // An ambiguous receiver resolves to nothing.
  assert.equal(bySymbol(f, 'ambiguous.py', 'api').grade, 'REVIEW', 'an ambiguous receiver stays REVIEW');
  assert.equal(byCategory(f, 'ambiguous.py', 'file').grade, 'SAFE');
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 3, 'only the three genuinely dead files are SAFE');
});

test('py-nested-imports: a nested package absolute import resolves from its own package root (batch 57)', () => {
  const f = findingsFor('py-nested-imports');
  // The imported module is live in both packages: no file finding and
  // no live_fn finding, even though nothing imports the package from
  // outside the monorepo scan root. Before the fix both util.py files
  // read as unimported (plain-js file SAFE, plain-lib file REVIEW).
  assert.equal(byCategory(f, 'packages/plain-lib/app/util.py', 'file'), undefined, 'plain-lib util.py is imported by main.py and caller.py — no file finding');
  assert.equal(bySymbol(f, 'packages/plain-lib/app/util.py', 'live_fn'), undefined, 'plain-lib live_fn is imported — no finding');
  assert.equal(byCategory(f, 'packages/plain-js/app/util.py', 'file'), undefined, 'plain-js util.py is imported by main.py — no file finding');
  // Batch 132: plain-js is not a library, so run() is no public-API
  // conduit — live_fn's only caller is the unimported run(), and the
  // def-level cascade surfaces it REVIEW (capped by run's REVIEW).
  // The cascade via main.py:run is itself the resolution proof:
  // without the resolved edge, util.py would grade file SAFE.
  const plainLive = bySymbol(f, 'packages/plain-js/app/util.py', 'live_fn');
  assert.equal(plainLive.grade, 'REVIEW', 'plain-js live_fn surfaces REVIEW through the def-level cascade');
  assert.deepEqual(plainLive.evidence.cascade.via, ['packages/plain-js/app/main.py:run'], 'the cascade names run() as the only caller');
  // Controls: the genuinely dead files still surface, in both kinds.
  assert.equal(byCategory(f, 'packages/plain-js/app/dead.py', 'file').grade, 'SAFE', 'plain-js dead.py is genuinely unimported — still SAFE');
  assert.equal(bySymbol(f, 'packages/plain-js/app/dead.py', 'dead_fn').grade, 'REVIEW', 'dead_fn stays REVIEW (exported but never imported)');
  assert.equal(byCategory(f, 'packages/plain-lib/app/dead.py', 'file').grade, 'REVIEW', 'plain-lib dead.py is REVIEW — published library kind');
  assert.equal(bySymbol(f, 'packages/plain-lib/app/dead.py', 'dead_fn').grade, 'REVIEW', 'plain-lib dead_fn stays REVIEW (public API)');
  // The cross-directory importer is itself unimported (library REVIEW),
  // but it is not a dead SAFE file, so the cascade does not kill util.py.
  assert.equal(byCategory(f, 'packages/plain-lib/other/caller.py', 'file').grade, 'REVIEW', 'caller.py stays REVIEW (library, unimported)');
  assert.equal(bySymbol(f, 'packages/plain-lib/other/caller.py', 'call_it').grade, 'REVIEW', 'call_it stays REVIEW (public API)');
  // main.py is an entry (basename "main"); its run() is unimported.
  assert.equal(bySymbol(f, 'packages/plain-js/app/main.py', 'run').grade, 'REVIEW', 'run() stays REVIEW — main.py is an entry but run itself is unimported');
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 1, 'only the one genuinely dead file is SAFE');
});

test('py-src-layout: a src-layout package absolute import resolves from its manifest dir, flat layout wins over src/ (batch 58)', () => {
  const f = findingsFor('py-src-layout');
  // The src-layout import resolves: core.py and live_fn are live.
  // Before the fix both read as unimported (file REVIEW + live_fn REVIEW).
  assert.equal(byCategory(f, 'packages/srclib/src/mypkg/core.py', 'file'), undefined, 'srclib core.py is imported by main.py — no file finding');
  assert.equal(bySymbol(f, 'packages/srclib/src/mypkg/core.py', 'live_fn'), undefined, 'srclib live_fn is imported — no finding');
  // Controls: the genuinely dead src-layout file still surfaces.
  assert.equal(byCategory(f, 'packages/srclib/src/mypkg/dead.py', 'file').grade, 'REVIEW', 'srclib dead.py is REVIEW — published library kind');
  assert.equal(bySymbol(f, 'packages/srclib/src/mypkg/dead.py', 'dead_fn').grade, 'REVIEW', 'dead_fn stays REVIEW (public API)');
  // Flat wins: the flat live.py resolves, the src/ shadow stays dead.
  assert.equal(byCategory(f, 'packages/flatlib/flatpkg/live.py', 'file'), undefined, 'flat live.py is imported by main.py — no file finding');
  assert.equal(bySymbol(f, 'packages/flatlib/flatpkg/live.py', 'live_fn'), undefined, 'flat live_fn is imported — no finding');
  assert.equal(byCategory(f, 'packages/flatlib/src/flatpkg/live.py', 'file').grade, 'REVIEW', 'src/ shadow file stays unimported — flat wins');
  assert.equal(bySymbol(f, 'packages/flatlib/src/flatpkg/live.py', 'live_fn').grade, 'REVIEW', 'src/ shadow live_fn stays REVIEW (public API)');
  // main.py run() is unimported in both packages.
  assert.equal(bySymbol(f, 'packages/srclib/src/mypkg/main.py', 'run').grade, 'REVIEW', 'run() stays REVIEW — main.py is an entry but run itself is unimported');
  assert.equal(bySymbol(f, 'packages/flatlib/flatpkg/main.py', 'run').grade, 'REVIEW', 'run() stays REVIEW — main.py is an entry but run itself is unimported');
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0, 'no SAFE findings in this fixture');
});

test('svelte-remote: modules imported only from .svelte components stay live, planted dead items surface SAFE (batch 64)', () => {
  const f = findingsFor('svelte-remote');
  assert.equal(f.length, 11, 'fixture reports 11 findings');
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 7, '7 SAFE findings');
  assert.equal(f.filter((x) => x.grade === 'KEEP').length, 2, '2 KEEP findings (the route loads)');
  assert.equal(f.filter((x) => x.grade === 'REVIEW').length, 2, '2 REVIEW findings (the unimported deps)');
  // Live remote exports: imported from +page.svelte, from route code,
  // via an extensionless specifier, via a namespace import, via a
  // lang="ts" script, and via a module script — none may be flagged.
  for (const symbol of ['getPosts', 'createPost', 'deletePost', 'getUsers', 'getStats', 'getX', 'getTyped', 'moduleHelper']) {
    assert.equal(f.find((x) => x.symbol === symbol), undefined, `${symbol} is live and must have no finding`);
  }
  // Planted dead items still surface as SAFE.
  for (const [file, symbol] of [
    ['src/routes/data.remote.js', 'deadRemote'],
    ['src/routes/users.remote.js', 'deadUserFn'],
    ['src/routes/stats.remote.js', 'deadStats'],
    ['src/routes/typed.remote.js', 'deadTyped'],
    ['src/lib/moduleHelper.js', 'deadModuleHelper'],
    ['src/lib/deadLib.js', 'deadLib'],
  ]) {
    const found = bySymbol(f, file, symbol);
    assert.ok(found, `${file} ${symbol} must have a finding`);
    assert.equal(found.grade, 'SAFE', `${file} ${symbol} must surface as SAFE, got ${found.grade}`);
  }
  assert.equal(byCategory(f, 'src/lib/deadLib.js', 'file').grade, 'SAFE', 'deadLib.js surfaces as a SAFE dead file');
  // No finding may name a .svelte file: components contribute imports
  // only — no file finding (dynamic loading cannot be ruled out) and
  // no dead-import finding (imports may be used in markup).
  assert.equal(f.filter((x) => x.file.endsWith('.svelte')).length, 0, 'no finding may name a .svelte file');
});

test('config-referenced scripts are entries, never dead files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-config-entries-'));
  const write = (rel, content) => {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  };
  write('package.json', JSON.stringify({
    name: 't', main: 'src/index.js',
    scripts: { build: 'node scripts/build.js', gen: 'tsx scripts/gen.ts' },
  }));
  write('src/index.js', "console.log('hi');\n");
  write('scripts/build.js', "console.log('build');\n");
  write('scripts/gen.ts', "console.log('gen');\n");
  write('scripts/mkdocs_hook.py', "def on_config(config):\n    return config\n");
  write('docs/js/custom.js', "console.log('docs asset');\n");
  write('mkdocs.yml', [
    'site_name: t',
    'markdown_extensions:',
    '  - scripts.mkdocs_hook:',
    'extra_javascript:',
    '  - docs/js/custom.js',
    '',
  ].join('\n'));
  const f = scan(dir).findings;
  for (const file of ['scripts/build.js', 'scripts/gen.ts', 'scripts/mkdocs_hook.py', 'docs/js/custom.js']) {
    assert.equal(byCategory(f, file, 'file'), undefined, `${file} is referenced from package.json scripts / mkdocs.yml and must not be flagged`);
  }
});

test('files under tests/ or test/ directories are test code — KEEP at most, never SAFE', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-test-dirs-'));
  const write = (rel, content) => {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  };
  write('package.json', JSON.stringify({ name: 't', main: 'src/index.js' }));
  write('src/index.js', "const { usedFn } = require('./lib');\nconsole.log(usedFn());\n");
  write('src/lib.js', 'function usedFn() { return 1; }\nmodule.exports = { usedFn };\n');
  // Type-test helper under tests/ (the axios shape) and a test util
  // under src/test/ (the umami shape): declarations ARE the test.
  write('tests/helpers/type-check.js', 'function deadHelper() { return 1; }\nmodule.exports = { deadHelper };\n');
  write('src/test/test-utils.tsx', 'export function renderAll() { return 1; }\n');
  const f = scan(dir).findings;
  assert.equal(byCategory(f, 'tests/helpers/type-check.js', 'file').grade, 'KEEP');
  assert.equal(bySymbol(f, 'tests/helpers/type-check.js', 'deadHelper').grade, 'KEEP');
  assert.equal(byCategory(f, 'src/test/test-utils.tsx', 'file').grade, 'KEEP');
  assert.equal(bySymbol(f, 'src/test/test-utils.tsx', 'renderAll').grade, 'KEEP');
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0);
});

test('js-deps: README-only deps are flagged, real imports are not', () => {
  const f = findingsFor('js-deps');
  const dep = (name) => f.find((x) => x.category === 'dependency' && x.symbol === name);
  // Mentioned only in README / .txt prose — dead dependencies.
  for (const name of ['left-pad', 'moment', 'unused-dep', '@dead/scope']) {
    assert.equal(dep(name).grade, 'REVIEW', `${name} must be flagged REVIEW`);
  }
  // Live: subpath import, plain require, scoped require, config string,
  // package.json script, scoped config string, dynamic import.
  for (const name of ['lodash', 'express', '@scope/pkg', 'chalk', 'rimraf', '@other/plugin', 'dyn-dep']) {
    assert.equal(dep(name), undefined, `${name} must not be flagged`);
  }
  // Nothing in this fixture is SAFE.
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0);
});

test('js-dep-prefix: a dep named only as a longer hyphenated name is flagged', () => {
  const f = findingsFor('js-dep-prefix');
  const dep = (name) => f.find((x) => x.category === 'dependency' && x.symbol === name);
  // Batch 27: `left-pad` is named nowhere as itself — the scripts name
  // only `left-pad-x` (a different package) and the config handler is
  // `left-pad-x` too; the old `\b` match kept it alive through the
  // hyphen. `tool` is the same shape for a word name: only `toolkit`
  // is ever named. `moment` is the prose-only control.
  for (const name of ['left-pad', 'moment', 'tool']) {
    assert.equal(dep(name).grade, 'REVIEW', `${name} must be flagged REVIEW`);
  }
  // `real-dep` is named exactly in a script — live, never flagged.
  assert.equal(dep('real-dep'), undefined, 'real-dep must not be flagged');
});

test('js-ns-reexport: a namespace re-export from a dead barrel does not pin its target (batch 27)', () => {
  const f = findingsFor('js-ns-reexport');
  // Batch 27 Bug 3: `export * as lib from './lib.js'` pinned libFn at
  // REVIEW ("exported via a package re-export") even though the barrel
  // itself is dead — and the pin also kept libFn a conduit, hiding
  // helper entirely. The pin now applies only while a re-exporter is
  // live: with the barrel dead, both symbols grade on their own
  // evidence (SAFE in iteration 2, via the barrel).
  assert.equal(byCategory(f, 'barrel.js', 'file').grade, 'SAFE');
  const lib = byCategory(f, 'lib.js', 'file');
  assert.equal(lib.grade, 'SAFE');
  assert.equal(lib.evidence.cascade.iteration, 2);
  assert.deepEqual(lib.evidence.cascade.via, ['barrel.js']);
  const libFn = bySymbol(f, 'lib.js', 'libFn');
  assert.equal(libFn.grade, 'SAFE', 'a dead barrel must not pin its target at REVIEW');
  assert.equal(libFn.evidence.cascade.iteration, 2);
  const helper = bySymbol(f, 'lib.js', 'helper');
  assert.equal(helper.grade, 'SAFE', 'a helper called only by the unpinned export is dead too');
  assert.equal(helper.evidence.cascade.iteration, 2);
  // The live barrel still pins its target: no findings there.
  for (const symbol of ['liveFn', 'liveHelper']) {
    assert.equal(bySymbol(f, 'live-target.js', symbol), undefined, `${symbol} must stay live`);
  }
  assert.equal(byCategory(f, 'live-index.js', 'file'), undefined, 'the live barrel has no file finding');
  assert.equal(byCategory(f, 'live-target.js', 'file'), undefined, 'the live target has no file finding');
});

test('js-method-conduits: a helper called only by a dead class method is dead; via a live class method it is live', () => {
  const f = findingsFor('js-method-conduits');
  // Live class: instantiated and its method called in the entry point,
  // so the method is a conduit and liveHelper stays alive through it.
  assert.equal(bySymbol(f, 'src/live.js', 'Live'), undefined);
  assert.equal(bySymbol(f, 'src/live.js', 'doLiveWork'), undefined);
  assert.equal(bySymbol(f, 'src/live.js', 'liveHelper'), undefined);
  // Dead class: never constructed, imported, or referenced. Its method
  // is still REVIEW (methods are never SAFE), but it is no longer a
  // conduit, so the helper only it calls is SAFE — before the fix the
  // conduit hid deadHelper entirely (no finding at all).
  assert.equal(bySymbol(f, 'src/dead.js', 'Dead').grade, 'SAFE');
  assert.equal(bySymbol(f, 'src/dead.js', 'doDeadWork').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'src/dead.js', 'deadHelper').grade, 'SAFE');
  assert.equal(bySymbol(f, 'src/dead.js', 'usedFn'), undefined);
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set(['class:src/dead.js:Dead', 'function:src/dead.js:deadHelper']);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
});

test('py-method-conduits: a helper called only by a dead class method is dead; via a live class method it is live', () => {
  const f = findingsFor('py-method-conduits');
  assert.equal(bySymbol(f, 'live_mod.py', 'Live'), undefined);
  assert.equal(bySymbol(f, 'live_mod.py', 'do_live_work'), undefined);
  assert.equal(bySymbol(f, 'live_mod.py', '_live_helper'), undefined);
  // _Dead is module-private and never constructed: its method is
  // REVIEW, but no longer a conduit, so _dead_helper is SAFE.
  assert.equal(bySymbol(f, 'dead_mod.py', '_Dead').grade, 'SAFE');
  assert.equal(bySymbol(f, 'dead_mod.py', 'do_dead_work').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'dead_mod.py', '_dead_helper').grade, 'SAFE');
  assert.equal(bySymbol(f, 'dead_mod.py', 'used_fn'), undefined);
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set(['class:dead_mod.py:_Dead', 'function:dead_mod.py:_dead_helper']);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
});

test('js-reexport-comments: trailing / inline / multi-line comments on re-export lines do not break re-export detection', () => {
  const f = findingsFor('js-reexport-comments');
  // Every helper reaches the entry point only through the barrel's
  // re-exports — if a comment broke the re-export edge, each helper
  // would come back REVIEW ("exported but never imported").
  for (const symbol of ['helperA', 'helperB', 'helperC', 'helperD']) {
    assert.equal(bySymbol(f, 'src/lib.ts', symbol), undefined, `${symbol} is live through a commented re-export`);
  }
  assert.equal(byCategory(f, 'src/lib.ts', 'file'), undefined);
  assert.equal(byCategory(f, 'src/reexport.ts', 'file'), undefined);
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0);
});

test('js-manual-scripts: files under scripts/ and tools/ are hand-run entries, symbols included', () => {
  const f = findingsFor('js-manual-scripts');
  // Neither script file is a dead file, and neither script's functions
  // are flagged: the operator invokes them by hand (argv dispatch, or
  // by editing the script), not through the import graph.
  assert.equal(byCategory(f, 'scripts/deploy.js', 'file'), undefined, 'scripts/deploy.js is an entry point, never a dead file');
  assert.equal(bySymbol(f, 'scripts/deploy.js', 'deploy'), undefined);
  assert.equal(bySymbol(f, 'scripts/deploy.js', 'rollback'), undefined);
  assert.equal(bySymbol(f, 'scripts/deploy.js', 'migrate').grade, 'KEEP', 'migrate() is unreferenced but hand-run — KEEP, never SAFE');
  assert.equal(byCategory(f, 'tools/audit.py', 'file'), undefined, 'tools/audit.py is an entry point, never a dead file');
  assert.equal(bySymbol(f, 'tools/audit.py', 'audit').grade, 'KEEP', 'audit() is unreferenced but hand-run — KEEP, never SAFE');
  // The heuristic is scoped: a genuinely dead function in ordinary
  // source is still SAFE.
  assert.equal(bySymbol(f, 'src/lib.js', 'deadFn').grade, 'SAFE');
  assert.equal(bySymbol(f, 'src/lib.js', 'usedFn'), undefined);
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set(['function:src/lib.js:deadFn']);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
});

test('js-hoisted: function declarations after return are hoisted, never unreachable', () => {
  const f = findingsFor('js-hoisted');
  // SvelteKit FP-12: `get_data_type`, `apply_handle`,
  // `create_leaf_loader` / `create_layout_loader` are all declared
  // below a `return` in the same function and called above it. A
  // function declaration hoists, so the declaration itself always runs
  // (at function entry) — it is not unreachable code.
  assert.equal(byCategory(f, 'src/hoisted.js', 'unreachable'), undefined, 'hoisted helpers after return must not be unreachable');
  for (const symbol of ['build', 'runWithThrow', 'makeAsync', 'makeGen']) {
    assert.equal(bySymbol(f, 'src/hoisted.js', symbol), undefined, `${symbol} must not be flagged`);
  }
  // The detector still works: a plain statement after `return` is
  // genuinely unreachable and stays SAFE.
  assert.equal(byCategory(f, 'src/still-dead.js', 'unreachable').grade, 'SAFE');
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set(['unreachable:src/still-dead.js']);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
});

test('js-hoisted: class and const declarations after return do NOT hoist, still unreachable', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-hoisted-neg-'));
  const write = (rel, content) => {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  };
  write('package.json', JSON.stringify({ name: 't', main: 'src/index.js' }));
  write('src/index.js', "const { run } = require('./lib');\nconsole.log(run());\n");
  write('src/lib.js', [
    'function run() { return 1; }',
    'function deadClass() {',
    '  return 1;',
    '  class Hidden {}',
    '}',
    'function deadConst() {',
    '  return 1;',
    '  const x = 2;',
    '}',
    'module.exports = { run, deadClass, deadConst };',
    '',
  ].join('\n'));
  const f = scan(dir).findings;
  // A class declaration sits in the temporal dead zone until its line
  // runs, and a const initializer never runs after a return — unlike a
  // function declaration, neither is hoisted into usable code.
  const unreachable = f.filter((x) => x.category === 'unreachable' && x.file.endsWith('src/lib.js'));
  assert.equal(unreachable.length, 2, 'class + const after return are both unreachable');
  for (const u of unreachable) assert.equal(u.grade, 'SAFE');
});

test('ts-e2e-spec: *.e2e-spec.ts / *.e2e-spec.js files are test files — KEEP, never SAFE', () => {
  const f = findingsFor('ts-e2e-spec');
  // NestJS FP-14: 22 `sample/*/e2e/*.e2e-spec.ts` files were graded SAFE
  // although each sample runs them via its own vitest.config.e2e.mts
  // (`include: ['e2e/**/*.e2e-spec.ts']`, `test:e2e` script). The
  // `.e2e-spec.` suffix is a test-file marker like `.spec.` / `.test.`.
  for (const file of ['e2e/cats/cats.e2e-spec.ts', 'e2e/cats/cats.e2e-spec.js']) {
    // A test file is an entry point, so it is reachable and never gets
    // a file finding at all — the same as `*.spec.ts` / `*.test.ts`.
    assert.equal(byCategory(f, file, 'file'), undefined, `${file} is a test entry point, never a dead file`);
    assert.equal(bySymbol(f, file, 'unusedHelper').grade, 'KEEP', 'unused import in a test file is kept');
  }
  // The specs are entries, so the modules they import stay live.
  assert.equal(byCategory(f, 'src/cats/cats.module.ts', 'file'), undefined);
  assert.equal(byCategory(f, 'src/cats/cats.service.ts', 'file'), undefined);
  assert.equal(byCategory(f, 'src/cats/unused-helper.ts', 'file'), undefined);
  // The fix is filename-based, not directory-based: a non-spec file
  // under e2e/ and a plain unimported file are still dead.
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set(['file:e2e/helpers/seed-data.ts', 'file:src/orphan.ts']);
  assert.deepEqual(new Set(safe.map((s) => `${s.category}:${s.file}`)), expectedSafe);
});

test('py-probe: an uppercase `# NOQA` import-as-probe is intentional, never SAFE', () => {
  const f = findingsFor('py-probe');
  // Django FP-13: `from PIL import Image  # NOQA` inside try/except in
  // db/models/fields/files.py exists to test whether Pillow is
  // installed; the import IS the use. The noqa marker was missed
  // because the check was case-sensitive (`noqa` but not `NOQA`).
  assert.equal(bySymbol(f, 'checks.py', 'Image'), undefined, 'uppercase # NOQA probe import must not be flagged');
  assert.equal(bySymbol(f, 'checks.py', '_Image2'), undefined, 'lowercase # noqa: F401 probe import must not be flagged');
  // Control: a genuinely unused import with no marker is still SAFE.
  assert.equal(bySymbol(f, 'checks.py', 'os').grade, 'SAFE');
  assert.equal(bySymbol(f, 'checks.py', 'os').category, 'import');
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set(['import:checks.py:os']);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
});

test('py-attr-overrides: framework-consumed class attributes via override family and attribute lookup (FP-6)', () => {
  const f = findingsFor('py-attr-overrides');
  // (R1b) An attribute that overrides one defined on an ancestor class
  // is part of the inherited interface (Django's GIS `arity`, read as
  // `self.arity` by the base Func): REVIEW, never SAFE. Area reaches
  // Func.arity through its grandparent GeoFunc, so the resolution is
  // transitive, not direct-base only.
  for (const [file, symbol] of [
    ['funcs.py', 'arity'],
    ['funcs.py', 'template'],
    ['funcs.py', 'supports_x'],
  ]) {
    const hit = f.filter((x) => x.file.endsWith(file) && x.symbol === symbol);
    assert.ok(hit.length > 0, `${file}:${symbol} must be flagged`);
    assert.equal(hit[0].grade, 'REVIEW', `${file}:${symbol} overrides an ancestor attribute`);
  }
  assert.equal(bySymbol(f, 'funcs.py', 'arity').grade, 'REVIEW');
  // (R1a) The base side of the same family: an attribute a subclass
  // overrides is part of the class interface (Django's
  // `BaseDatabaseFeatures.supports_*`, overridden per backend).
  assert.equal(bySymbol(f, 'base.py', 'supports_x').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'base.py', 'template').grade, 'REVIEW');
  // (R2) An attribute read as `obj.<name>` in another file is live
  // through attribute lookup, even when the defining file is never
  // imported for it (Django's `connection.features.supports_y`).
  assert.equal(bySymbol(f, 'base.py', 'supports_y').grade, 'REVIEW');
  // A class-body assignment aliasing a method of the same class is one
  // object with that method (Django's `IE_sanitize =
  // sanitize_file_name`): KEEP. An assignment whose value is a
  // builtin, not a same-class method, is a class attribute of a live
  // class — REVIEW by the batch-33 public-surface rule (see below).
  assert.equal(bySymbol(f, 'alias.py', 'clean_name').grade, 'KEEP');
  // A class body under `if` still belongs to the class (Django's
  // psycopg3-only `integerfield_type_map` / `adapt_integerfield_value`
  // under `if is_psycopg3:`): the attribute read by the conditional
  // method is live, and the conditional attribute with no reader is a
  // class attribute of the live Ops class — REVIEW by the batch-33
  // public-surface rule (see below), not SAFE.
  assert.equal(bySymbol(f, 'ops.py', 'data_map'), undefined, 'data_map is read by the conditional method');
  // Negatives (batch 33): a class attribute of a live class is public
  // surface — REVIEW, never SAFE — even when no subclass overrides it
  // and nothing reads it. BaseFeatures, Func's subclasses and Ops are
  // all imported by the entry point, so the formerly-SAFE attributes
  // below now grade REVIEW. A module-level variable that shares its
  // name with an attribute read elsewhere (`obj._timeout`) is still SAFE.
  for (const [file, symbol] of [
    ['base.py', 'dead_base_attr'],
    ['base.py', 'dead_feature'],
    ['funcs.py', 'dead_sub_attr'],
    ['ops.py', 'dead_cond_attr'],
    ['alias.py', 'other'],
  ]) {
    assert.equal(bySymbol(f, file, symbol).grade, 'REVIEW', `${file}:${symbol} is a class attribute of a live class`);
  }
  assert.equal(bySymbol(f, 'globals_mod.py', '_timeout').grade, 'SAFE');
  // (R1c) An attribute a subclass overrides with a @property method,
  // not a plain attribute, is still an override (Django's PostgreSQL
  // `prohibits_null_characters_in_text_exception`, a @cached_property
  // over the base class's plain attribute): REVIEW, never SAFE.
  assert.equal(bySymbol(f, 'base.py', 'cached_flag').grade, 'REVIEW');
  // A class attribute the repo's own docs promise as public API
  // (Sphinx `.. attribute::` in docs.txt) is public interface even
  // when no code reads it (Django's `BaseTaskBackend.supports_get_result`,
  // documented in docs/ref/tasks.txt): REVIEW, never SAFE.
  assert.equal(bySymbol(f, 'base.py', 'documented_flag').grade, 'REVIEW');
  // Negatives (batch 33): the only SAFE finding left in this fixture
  // is a module-level variable. Every class attribute of a live class
  // is REVIEW by the public-surface rule — see the loop above.
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set([
    'variable:globals_mod.py:_timeout',
  ]);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
  assert.deepEqual(new Set(safe.map((s) => `${s.category}:${s.file}:${s.symbol}`)), expectedSafe);
});

test('py-try-import: an unused import inside try/except is an availability probe (FP-13)', () => {
  const f = findingsFor('py-try-import');
  // Django FP-13: `try: import numpy` (contrib/gis/shortcuts.py) and
  // `try: from PIL import Image` (db/models/fields/files.py) exist to
  // test whether the dependency is installed; the import IS the use.
  // Without a `# NOQA` marker they are REVIEW, never SAFE — a leftover
  // optional import in a try block looks identical, so a human checks.
  assert.equal(bySymbol(f, 'probe.py', 'numpy').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'probe.py', 'Image').grade, 'REVIEW');
  // A try-wrapped import that IS referenced afterwards is live.
  assert.equal(bySymbol(f, 'probe.py', 'usedlib'), undefined, 'used try-wrapped import must not be flagged');
  // Control: a plain unused import with no try and no marker is SAFE.
  assert.equal(bySymbol(f, 'probe.py', 'deadlib').grade, 'SAFE');
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set(['import:probe.py:deadlib']);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
  assert.deepEqual(new Set(safe.map((s) => `${s.category}:${s.file}:${s.symbol}`)), expectedSafe);
});

test('ts-test-d: type-test files are test code, never SAFE (Vue FP-7)', () => {
  const f = findingsFor('ts-test-d');
  // `*.test-d.ts` files are run by the type checker (`tsc -p
  // tsconfig.test.json` in vuejs-core's `test-dts-only` script): the
  // file is a test entry, so it is never flagged as a dead file at all,
  // and its declarations ARE the test, so unused ones are KEEP, never SAFE.
  assert.equal(byCategory(f, 'src/types.test-d.ts', 'file'), undefined, 'a test-d file is an entry point, never a dead file');
  assert.equal(bySymbol(f, 'src/types.test-d.ts', 'UnusedTestType').grade, 'KEEP');
  assert.equal(bySymbol(f, 'src/types.test-d.ts', 'unusedTestConst').grade, 'KEEP');
  // The type-only import keeps the interface live through the test file.
  assert.equal(bySymbol(f, 'src/lib.ts', 'Widget'), undefined);
  assert.equal(bySymbol(f, 'src/lib.ts', 'usedFn'), undefined);
  // Dead equivalents in a normal file still grade as before: an
  // unexported dead function is SAFE, an exported-but-uncalled one is
  // REVIEW (unknown kind: no manifest signal either way).
  assert.equal(bySymbol(f, 'src/lib.ts', 'deadPrivate').grade, 'SAFE');
  assert.equal(bySymbol(f, 'src/lib.ts', 'deadExport').grade, 'REVIEW');
  const safe = f.filter((x) => x.grade === 'SAFE');
  assert.deepEqual(new Set(safe.map((s) => `${s.category}:${s.file}:${s.symbol}`)), new Set(['function:src/lib.ts:deadPrivate']));
});

test('js-workspace-selfref: imports of the package own name resolve to in-repo source (Vue FP-8)', () => {
  const f = findingsFor('js-workspace-selfref');
  // `@scope/a` resolves to packages/a/src/index.ts and the subpath
  // `@scope/a/src/util` to packages/a/src/util.ts — the imports are
  // real edges, so the imported symbols are live, not dead.
  for (const [file, symbol] of [
    ['packages/a/src/index.ts', 'usedFn'],
    ['packages/a/src/index.ts', 'usedConst'],
    ['packages/a/src/util.ts', 'usedUtil'],
  ]) {
    assert.equal(bySymbol(f, file, symbol), undefined, `${file}:${symbol} is imported via the workspace package name and must not be flagged`);
  }
  // Dead equivalents still grade SAFE: exported-but-uncalled symbols in
  // this private workspace (app kind) are dead, whether imported by
  // name or by subpath.
  assert.equal(bySymbol(f, 'packages/a/src/index.ts', 'deadExport').grade, 'SAFE');
  assert.equal(bySymbol(f, 'packages/a/src/util.ts', 'deadUtil').grade, 'SAFE');
  const safe = f.filter((x) => x.grade === 'SAFE');
  assert.deepEqual(new Set(safe.map((s) => `${s.category}:${s.file}:${s.symbol}`)), new Set([
    'function:packages/a/src/index.ts:deadExport',
    'function:packages/a/src/util.ts:deadUtil',
  ]));
});

test('js-global-scripts: globals called from other classic scripts are live (Django admin JS)', () => {
  const f = findingsFor('js-global-scripts');
  // core.js, widget.js and calls.js use no module system: the top-level
  // functions are page globals, and widget.js calls globalFn() by bare
  // name — a real call, so globalFn is live with no finding at all.
  assert.equal(bySymbol(f, 'core.js', 'globalFn'), undefined, 'globalFn is called from widget.js and must not be flagged');
  // The template loads all three scripts, so no file is a dead file.
  assert.equal(byCategory(f, 'core.js', 'file').grade, 'REVIEW');
  assert.equal(byCategory(f, 'widget.js', 'file').grade, 'REVIEW');
  // Dead equivalents still grade SAFE: a global nothing calls, and a
  // name two classic scripts both define (the call in calls.js is
  // ambiguous and rescues neither definition).
  assert.equal(bySymbol(f, 'core.js', 'deadGlobal').grade, 'SAFE');
  assert.equal(bySymbol(f, 'core.js', 'clash').grade, 'SAFE');
  assert.equal(bySymbol(f, 'widget.js', 'clash').grade, 'SAFE');
  // A global constructed with `new` from another classic script is
  // live too: `new MemoryStats()` in use-stats.js constructs the
  // global defined in stats.js (vuejs/vue dbmon: monitor.js builds
  // `new MemoryStats()` from memory-stats.js). A constructor nothing
  // builds stays SAFE.
  assert.equal(bySymbol(f, 'stats.js', 'MemoryStats'), undefined, 'MemoryStats is constructed from use-stats.js and must not be flagged');
  assert.equal(bySymbol(f, 'stats.js', 'DeadStats').grade, 'SAFE');
  const safe = f.filter((x) => x.grade === 'SAFE');
  assert.deepEqual(new Set(safe.map((s) => `${s.category}:${s.file}:${s.symbol}`)), new Set([
    'function:core.js:deadGlobal',
    'function:core.js:clash',
    'function:widget.js:clash',
    'function:stats.js:DeadStats',
  ]));
});

test('js-jsx-pragma: an unused memo import in a JSX file is SAFE; pragma names are credited', () => {
  const f = findingsFor('js-jsx-pragma');
  // Preact demo/suspense.jsx shape: `memo` is imported alongside the
  // JSX pragma names but never referenced — no JSX transform calls
  // `memo` (the classic transform calls `createElement` / `h`, the
  // automatic runtime calls `jsx` / `jsxs`), there is no `@jsx`
  // comment naming it, and the file even carries an
  // eslint-disable-next-line for unused vars. The SAFE is a true
  // positive: deleting `memo` from the import changes nothing. The
  // pragma names themselves ARE credited — `createElement` and
  // `Fragment` are never referenced in text either, but the transform
  // needs them, so they are never flagged.
  assert.equal(bySymbol(f, 'demo.jsx', 'memo').grade, 'SAFE');
  assert.equal(bySymbol(f, 'demo.jsx', 'memo').category, 'import');
  assert.equal(bySymbol(f, 'demo.jsx', 'createElement'), undefined, 'createElement is the JSX pragma factory');
  assert.equal(bySymbol(f, 'demo.jsx', 'Fragment'), undefined, 'Fragment is the JSX fragment factory');
  assert.equal(bySymbol(f, 'used.jsx', 'memo'), undefined, 'a used memo import must not be flagged');
  const safe = f.filter((x) => x.grade === 'SAFE');
  assert.deepEqual(new Set(safe.map((s) => `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`)), new Set([
    'import:demo.jsx:memo',
  ]));
});

test('py-django-backend: nested classes reached only through a live class factory are alive (same-file cascade fixpoint)', () => {
  const f = findingsFor('py-django-backend');
  // Django's postgis `base.py` shape: `if is_psycopg3:` classes
  // (`GeometryType`, `GeographyType`) used only by the methods of a
  // class nested inside `postgis_adapters()`, which a live
  // `DatabaseWrapper` method calls. The nested class is reached only
  // through a kept-method conduit, so class liveness must iterate to
  // a fixpoint — otherwise the nested class never counts as live, its
  // methods never become conduits, and the names they use look dead.
  // Private names are used so the library public-API REVIEW does not
  // mask the cascade (the public names are covered by py-conditional).
  assert.equal(bySymbol(f, 'backend.py', '_GeometryType'), undefined, '_GeometryType is used by _BaseDumper.get_key, reachable from the live DatabaseWrapper');
  assert.equal(bySymbol(f, 'backend.py', '_GeographyType'), undefined, '_GeographyType is used by _BaseDumper.get_key, reachable from the live DatabaseWrapper');
  assert.equal(bySymbol(f, 'backend.py', '_make_adapters'), undefined, '_make_adapters is called by DatabaseWrapper.register_adapters');
  // The nested classes themselves are locals of the factory: no finding.
  assert.equal(bySymbol(f, 'backend.py', '_BaseDumper'), undefined);
  assert.equal(bySymbol(f, 'backend.py', '_TextDumper'), undefined);
  // Genuinely dead code in the same file is still found: the fixpoint
  // adds liveness only through conduits that really run.
  assert.equal(bySymbol(f, 'backend.py', '_dead_helper').grade, 'SAFE');
  assert.equal(bySymbol(f, 'backend.py', '_DeadType').grade, 'SAFE');
  const safe = f.filter((x) => x.grade === 'SAFE');
  assert.deepEqual(new Set(safe.map((s) => `${s.category}:${s.file}:${s.symbol}`)), new Set([
    'function:backend.py:_dead_helper',
    'class:backend.py:_DeadType',
  ]));
});

test('py-conditional: conditional module-level definitions are public; conditional imports are re-exports; __unittest is kept', () => {
  const f = findingsFor('py-conditional');
  // A class / function defined under a module-level `if` is still a
  // module-level public binding (Django's postgis `if is_psycopg3:
  // class GeographyType`): in a published library it is REVIEW, never SAFE.
  assert.equal(bySymbol(f, 'cond.py', 'PublicWidget').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'cond.py', 'public_fn').grade, 'REVIEW');
  // The version-gated import IS the public API on its branch
  // (Django's utils/copy.py): no dead-import finding for it, and the
  // backport definition is live through its importer.
  assert.equal(bySymbol(f, 'shim.py', 'replace'), undefined, 'the conditional import of replace is the alternate branch of the same public name');
  // Dead equivalents still grade SAFE: a private conditional
  // definition, a private module-level function, and a plain unused
  // import that shares no name with a definition.
  assert.equal(bySymbol(f, 'cond.py', '_dead_fn').grade, 'SAFE');
  assert.equal(bySymbol(f, 'cond.py', '_cond_dead').grade, 'SAFE');
  assert.equal(bySymbol(f, 'shim.py', 'deepcopy').grade, 'SAFE');
  // `__unittest = True` is read by the test runner (Django's
  // contrib/messages/test.py): KEEP, never SAFE.
  assert.equal(bySymbol(f, 'test_helpers.py', '__unittest').grade, 'KEEP');
  const safe = f.filter((x) => x.grade === 'SAFE');
  assert.deepEqual(new Set(safe.map((s) => `${s.category}:${s.file}:${s.symbol}`)), new Set([
    'function:cond.py:_dead_fn',
    'function:cond.py:_cond_dead',
    'import:shim.py:deepcopy',
  ]));
});

test('js-shared-name: a method and a const sharing a name are graded separately (NestJS missingFile)', () => {
  const f = findingsFor('js-shared-name');
  const byKind = (file, category, symbol) => f.find((x) => x.file.endsWith(file) && x.category === category && x.symbol === symbol);
  // The Live method reads the module const of the same name, and the
  // class is live (constructed in the entry point), so the method is a
  // conduit and the const is live through it: no finding for the const.
  assert.equal(byKind('src/live.js', 'variable', 'shared'), undefined, 'the const is read by the live method of the same name');
  // The method itself is still only REVIEW (methods are never SAFE),
  // never invisible: the conduit keeps its callees alive, not itself.
  assert.equal(byKind('src/live.js', 'method', 'shared').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'src/live.js', 'Live'), undefined);
  // Precision: the same name shape with a method that never reads the
  // const must NOT rescue the const — the collision alone is nothing.
  assert.equal(byKind('src/dead.js', 'variable', 'orphan').grade, 'SAFE');
  assert.equal(byKind('src/dead.js', 'method', 'orphan').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'src/dead.js', 'Dead').grade, 'SAFE');
  const safe = f.filter((x) => x.grade === 'SAFE');
  assert.deepEqual(new Set(safe.map((s) => `${s.category}:${s.file}:${s.symbol}`)), new Set([
    'variable:src/dead.js:orphan',
    'class:src/dead.js:Dead',
    'file:src/dead.js:null',
  ]));
});

test('py-django-tags: template-tag render functions are KEEP, not REVIEW (batch 18, batch-15 item 3)', () => {
  const f = findingsFor('py-django-tags');
  // The render functions are invoked by the template engine through
  // the @register.tag parser (func=<name>), never by in-repo code —
  // before this rule they graded REVIEW with "0 callers, but file
  // uses dynamic imports/reflection". The string-registered and
  // multi-line-decorator shapes count too.
  for (const symbol of ['search_form', 'admin_actions', 'string_rendered', 'multi_line']) {
    assert.equal(bySymbol(f, 'templatetags.py', symbol).grade, 'KEEP', `${symbol} must be KEEP`);
  }
  // The tag parsers themselves stay KEEP by their decorator.
  for (const symbol of ['search_form_tag', 'admin_actions_tag', 'change_list_object_tools_tag', 'orphan_tag', 'string_rendered_tag', 'multi_line_tag']) {
    assert.equal(bySymbol(f, 'templatetags.py', symbol).grade, 'KEEP', `${symbol} must be KEEP`);
  }
  // Same-file only: the same name in another file is an ordinary
  // exported function, REVIEW, never KEEP.
  assert.equal(bySymbol(f, 'other.py', 'search_form').grade, 'REVIEW');
  // A local sharing a tag name is a coincidence, never KEEP — it
  // grades on its own evidence. The cross-file string mention of
  // its name cannot reference a nested local, so it is SAFE.
  assert.equal(bySymbol(f, 'other.py', 'admin_actions').grade, 'SAFE');
  // Planted dead items are still found, SAFE FP rate 0%.
  assert.equal(bySymbol(f, 'templatetags.py', '_dead_private').grade, 'SAFE');
  assert.equal(bySymbol(f, 'other.py', '_dead_outer').grade, 'SAFE');
  const safe = f.filter((x) => x.grade === 'SAFE');
  assert.deepEqual(new Set(safe.map((s) => `${s.category}:${s.file}:${s.symbol}`)), new Set([
    'function:templatetags.py:_dead_private',
    'function:other.py:_dead_outer',
    'function:other.py:admin_actions',
  ]));
});

test('js-file-pathrefs: a file is string-referenced only when a string names it by path (batch 31)', () => {
  const f = findingsFor('js-file-pathrefs');
  // The umami cases, pinned: svg/Link.js shares its stem with the
  // live common/Link.js import and with UI labels (`title: 'Link'`,
  // labels.json) — none of those strings names THIS file by path, so
  // it is SAFE; lib/react.js shares its stem with the package name
  // 'react' and is SAFE the same way. Before the fix both graded
  // REVIEW (umami: 48 and 480 string refs).
  assert.equal(byCategory(f, 'src/components/svg/Link.js', 'file').grade, 'SAFE');
  assert.equal(byCategory(f, 'src/lib/react.js', 'file').grade, 'SAFE');
  assert.equal(bySymbol(f, 'src/lib/react.js', 'useReactThing').grade, 'REVIEW');
  // The named default export grades like any other exported symbol:
  // the file is SAFE, the symbol is REVIEW (never imported as the
  // default). Before batch 32 the symbol got no finding at all.
  assert.equal(bySymbol(f, 'src/components/svg/Link.js', 'SvgLink').grade, 'REVIEW');
  // Path-shaped mentions DO keep a file alive: a relative path, a
  // bare filename with its extension, and an alias-prefixed suffix.
  // Each file's exported symbol is deliberately not named after the
  // file, so only the path attribution can keep it at REVIEW.
  for (const [file, via] of [
    ['src/kept-by-path.js', 'src/index.js'],
    ['src/kept-by-name.js', 'src/index.js'],
    ['src/components/svg/KeptSvg.js', 'src/index.js'],
    ['src/kept-by-relative.js', 'src/sub/loader.js'],
    // A Django-style nested quote: the path sits inside an outer
    // quoted template tag, so a naive quoted-string scan pairs the
    // outer quotes and drops it — the token pass must find it.
    ['src/kept-by-template.js', 'templates/base.html'],
  ]) {
    const finding = byCategory(f, file, 'file');
    assert.equal(finding.grade, 'REVIEW', `${file} must stay REVIEW`);
    assert.deepEqual(finding.evidence.stringRefs, [via], `${file} must cite only ${via}`);
  }
  // An import specifier is not a free string mention: the token
  // `common` inside './components/common/Link.js' must not keep the
  // unexported `common` function (or its file) alive.
  assert.equal(bySymbol(f, 'src/dead-common.js', 'common').grade, 'SAFE');
  assert.equal(byCategory(f, 'src/dead-common.js', 'file').grade, 'SAFE');
  // A bare filename as one word of a longer command (`node
  // script-word.js` in the package.json script, run from the package
  // root) is not a reference to this file under src/ — the filename
  // token pass only matches a filename right after a quote.
  assert.equal(byCategory(f, 'src/script-word.js', 'file').grade, 'SAFE');
  // The symbol stays REVIEW: this fixture's package has no kind
  // signal (no `private`, no `exports`), so an exported symbol is
  // REVIEW, never SAFE — only the file grade is the path-mention pin.
  assert.equal(bySymbol(f, 'src/script-word.js', 'scriptWordFn').grade, 'REVIEW');
  // The symbol loop is deliberately unchanged: a config naming a
  // handler by bare name still keeps the handler's file at REVIEW.
  const handlers = byCategory(f, 'src/handlers.js', 'file');
  assert.equal(handlers.grade, 'REVIEW');
  assert.deepEqual(handlers.evidence.stringRefs, ['config.json']);
  assert.equal(bySymbol(f, 'src/handlers.js', 'wired').grade, 'REVIEW');
  // Controls: the live files stay live.
  assert.equal(byCategory(f, 'src/components/common/Link.js', 'file'), undefined);
  assert.equal(bySymbol(f, 'src/components/common/Link.js', 'CommonLink'), undefined);
  assert.equal(byCategory(f, 'src/sub/loader.js', 'file'), undefined);
  assert.equal(bySymbol(f, 'src/sub/loader.js', 'loadKept'), undefined);
});
