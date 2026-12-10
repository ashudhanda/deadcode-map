'use strict';

/**
 * Batch 81: Skylos 5.11.0 folder roles — Python test paths no longer
 * blanket-keep unused imports and function locals.
 *
 * Skylos #1337 (released 5.11.0, 2026-12-07) added
 * skylos/deadcode/folder_role_bindings.py: in test / example /
 * benchmark paths, Python imports and function locals are judged
 * like library code — only the names pytest/unittest read from a
 * test module's namespace are kept (test* / Test* names, pytest_
 * hooks in conftest.py, imported @pytest.fixture functions, imported
 * TestCase subclasses). deadcode-map's blanket test-file KEEP hid
 * the same shapes: a dead import in a test file was invisible, and
 * a dead local inside a test function was invisible.
 *
 * Measured before this batch (research 2026-12-10, probe at
 * hidden_files/skylos-folder-roles-2026-12-10/): deadcode-map at
 * batch-80 HEAD reports 19 findings on the probe, 2 REVIEW / 3 SAFE
 * / 14 KEEP — all 4 dead imports in test files KEEP, the dead local
 * KEEP, and the namespace imports (SharedCase, test_helper,
 * pytest_collection_modifyitems) KEEP alongside them, live and dead
 * indistinguishable. On the 13-repo bench corpus the same blanket
 * hides 14 unused test-file imports (django 1, pydantic 13 — all 13
 * pydantic ones hand-verified genuinely dead) and 802 function
 * locals (django 367, typer 6, fastapi 77, pydantic 185, click 56,
 * flask 82, requests 29).
 *
 * The fix is three changes, all Python-shaped, all verified against
 * the corpus before building:
 * (1) src/parse-py.js: an augmented-assignment target is a read, not
 * a definition site — `from m import lst; lst += [...]` reads (and
 * mutates) the imported list. Without this the import change would
 * ship a false SAFE on django tests/auth_tests/urls_admin.py
 * (`urlpatterns += [...]`, the corpus's 1 django test-KEEP import).
 * (2) src/confidence.js import branch: an unused import in a Python
 * test file grades SAFE (REVIEW in try/except) unless it is a
 * namespace name — test* / Test* binding, pytest_ hook in
 * conftest.py, a resolved @pytest.fixture provider, or a resolved
 * TestCase subclass (own name, any ancestor name, or any full
 * dotted base whose last segment ends with TestCase). A fixture
 * requested by parameter name needs no guard: the parameter name
 * already counts as a reference. Non-Python test-file imports keep
 * the blanket KEEP: only Python has the namespace mechanism.
 * (3) src/confidence.js symbol branch: a function's own locals no
 * longer inherit the file-level keep — a local variable grades on
 * its own reads, and an undecorated nested function grades normally
 * (no registration path without a reference). A nested function
 * WITH a decorator stays kept: the decorator may register it (Flask
 * `@app.teardown_appcontext`, Click `@cli.command`,
 * pytest-benchmark `@benchmark` — all live through the decorator,
 * and the framework packs do not list every such decorator; the
 * corpus's decorated nested functions are exactly those shapes).
 * Nested classes and methods stay kept: unmeasured. Binding-form
 * locals (unpack / for-target / walrus / alias) still cap at
 * REVIEW via the existing cap, so a `_` throwaway never grades
 * SAFE.
 * The class inventory gains `fullBases` (parse-py.js) so the
 * TestCase check can see `unittest.TestCase` — the bare `bases`
 * only keep the leading identifier `unittest`. Cache format 13 -> 14.
 *
 * The fixture mirrors the probe plus controls:
 * - src/mylib/fixtures.py: @pytest.fixture `db` (requested by
 *   parameter name), never-requested @pytest.fixture
 *   `never_requested` (KEEP via the pack), plain `plain_helper`
 *   (REVIEW, exported);
 * - tests/hooks.py: `pytest_collection_modifyitems` (imported by
 *   conftest, no finding);
 * - tests/helpers.py: dead `import os` (SAFE), @pytest.fixture
 *   `shared`, `class SharedCase(unittest.TestCase)`, `test_helper`,
 *   `helper_fn` (used, no finding), and the augmented-assignment
 *   control (`from mylib.live import live_list` + `live_list += [1]`
 *   — no finding);
 * - tests/conftest.py: dead `import json` (SAFE), `pytest_plugins`
 *   (KEEP, test file), `from hooks import
 *   pytest_collection_modifyitems` (KEEP, pytest hook in conftest);
 * - tests/test_imports.py: dead `import json` / `import os` (SAFE),
 *   `SharedCase` (KEEP, TestCase), `test_helper` (KEEP, test* name),
 *   `shared` / `db` fixture imports (no finding — requested by
 *   parameter name), `helper_fn` / `live_fn` (used, no finding),
 *   dead local `unused_local` (SAFE), top-level `_unused_top_helper`
 *   (KEEP, test file), the decorated-nested control (`registered`,
 *   KEEP via the decorator guard — `_record` matches no framework
 *   pack, so only the guard keeps it) and the undecorated-nested
 *   control (`never_called`, SAFE).
 * The guard controls (batch 81, corpus false-SAFE shapes): in
 * `test_guards`, a `# noqa: F841` local (`marked_unused`, REVIEW),
 * a call-init local (`started`, REVIEW), and a string-forward-ref
 * local with a call init (`JSONObj`, REVIEW via the call-init guard
 * — `JSON` is live through its bare reference); in
 * `test_string_forward_ref`, a local used only as a string
 * (`JSONSeq`, REVIEW via the string-use guard alone) and a used
 * string local (`ref`, no finding).
 * Exact set: 30 findings, 9 SAFE / 6 REVIEW / 15 KEEP. Pre-fix the
 * same fixture reported 19 findings, 3 SAFE / 2 REVIEW / 14 KEEP.
 *
 * Known limits, recorded not fixed: a fixture imported from a
 * provider the tool cannot resolve (external package, or a
 * `usefixtures` / `getfixturevalue` string name) has no guard — zero
 * occurrences on the bench corpus; a bare `_` from a plain
 * assignment grades SAFE like any other unused local (the same as
 * non-test files today); the web analyzer has no test-file import
 * or locals change, so it false-KEEPS the 5 flipped findings
 * (pinned in test/web-batch15.test.js, not ported).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');
const { parsePy } = require('../src/parse-py');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'py-test-namespace');

function bySymbol(findings, file, symbol, grade) {
  return findings.find((f) => f.file.endsWith(file) && f.symbol === symbol && (!grade || f.grade === grade));
}

function byFile(findings, file, grade) {
  return findings.find((f) => f.file.endsWith(file) && f.category === 'file' && !f.symbol && (!grade || f.grade === grade));
}

// --- parsePy: augmented assignment is a read -----------------------

test('py-test-namespace: augmented assignment targets count as references (batch 81)', () => {
  const r = parsePy('/tmp/t.py', 'from m import lst\nfrom django.urls import path\n\nlst += [path("x", None)]\n');
  assert.ok(r.references.has('lst'), 'lst += [...] reads lst');
  assert.ok(r.references.has('path'), 'path is referenced');
  const r2 = parsePy('/tmp/t2.py', 'x = 1\nx += 2\n');
  assert.ok(r2.references.has('x'), 'x += 2 reads x');
  const r3 = parsePy('/tmp/t3.py', 'x = 1\n');
  assert.ok(!r3.references.has('x'), 'a plain assignment alone is a definition, not a read');
  const r4 = parsePy('/tmp/t4.py', 'a, b = 1, 2\n');
  assert.ok(!r4.references.has('a') && !r4.references.has('b'), 'unpack targets are definitions, not reads');
});

// --- parsePy: full dotted bases ------------------------------------

test('py-test-namespace: class inventory records full dotted bases (batch 81)', () => {
  const r = parsePy('/tmp/t.py', 'import unittest\n\nclass SharedCase(unittest.TestCase):\n    pass\n\nclass Plain(Base):\n    pass\n');
  const shared = r.classes.find((c) => c.name === 'SharedCase');
  assert.deepEqual(shared.bases, ['unittest'], 'bare bases keep the leading identifier');
  assert.deepEqual(shared.fullBases, ['unittest.TestCase'], 'fullBases keep the dotted base');
  const plain = r.classes.find((c) => c.name === 'Plain');
  assert.deepEqual(plain.fullBases, ['Base'], 'a bare base is its own full base');
  const generic = parsePy('/tmp/t2.py', 'class C(CallbackDict[str, t.Any], Other):\n    pass\n');
  assert.deepEqual(generic.classes[0].fullBases, ['CallbackDict[str, t.Any]', 'Other'], 'generics stay one base entry');
});

// --- fixture: exact set --------------------------------------------

test('py-test-namespace: fixture grades dead test imports and locals SAFE, keeps namespace imports (batch 81)', () => {
  const { findings } = scan(FIXTURE);
  assert.equal(findings.length, 30, 'fixture: 30 findings');
  const counts = { SAFE: 0, REVIEW: 0, KEEP: 0 };
  for (const f of findings) counts[f.grade] += 1;
  assert.deepEqual(counts, { SAFE: 9, REVIEW: 6, KEEP: 15 }, 'fixture: 9 SAFE / 6 REVIEW / 15 KEEP');
  // Dead imports in test files: SAFE now.
  for (const [file, symbol] of [
    ['tests/test_imports.py', 'json'],
    ['tests/test_imports.py', 'os'],
    ['tests/conftest.py', 'json'],
    ['tests/helpers.py', 'os'],
  ]) {
    assert.ok(bySymbol(findings, file, symbol, 'SAFE'), `${file} ${symbol} SAFE`);
  }
  // Dead local in a test function: SAFE now.
  assert.ok(bySymbol(findings, 'tests/test_imports.py', 'unused_local', 'SAFE'), 'unused_local SAFE');
  // Undecorated nested function with no callers: SAFE.
  assert.ok(bySymbol(findings, 'tests/test_imports.py', 'never_called', 'SAFE'), 'never_called SAFE');
  // Namespace imports: KEEP, each with its own reason.
  assert.match(
    bySymbol(findings, 'tests/test_imports.py', 'SharedCase', 'KEEP').reason,
    /unittest collects TestCase classes/,
    'SharedCase KEEP (TestCase)'
  );
  assert.match(
    bySymbol(findings, 'tests/test_imports.py', 'test_helper', 'KEEP').reason,
    /pytest collects test names/,
    'test_helper KEEP (test* name)'
  );
  assert.match(
    bySymbol(findings, 'tests/conftest.py', 'pytest_collection_modifyitems', 'KEEP').reason,
    /pytest hook imported into conftest/,
    'pytest_collection_modifyitems KEEP (conftest hook)'
  );
  // Decorated nested function: KEEP via the decorator guard.
  const registered = bySymbol(findings, 'tests/test_imports.py', 'registered', 'KEEP');
  assert.ok(registered, 'registered KEEP');
  assert.match(registered.reason, /decorator may register it/, 'registered KEEP reason names the decorator guard');
  // Guard controls (batch 81): each reads REVIEW with its own reason.
  const marked = bySymbol(findings, 'tests/test_imports.py', 'marked_unused', 'REVIEW');
  assert.ok(marked, 'marked_unused REVIEW');
  assert.match(marked.reason, /noqa/, 'marked_unused REVIEW reason names the noqa marker');
  const started = bySymbol(findings, 'tests/test_imports.py', 'started', 'REVIEW');
  assert.ok(started, 'started REVIEW');
  assert.match(started.reason, /side effects/, 'started REVIEW reason names the call init');
  const jsonObj = bySymbol(findings, 'tests/test_imports.py', 'JSONObj', 'REVIEW');
  assert.ok(jsonObj, 'JSONObj REVIEW');
  assert.match(jsonObj.reason, /side effects/, 'JSONObj REVIEW via the call-init guard (it carries a call init)');
  const jsonSeq = bySymbol(findings, 'tests/test_imports.py', 'JSONSeq', 'REVIEW');
  assert.ok(jsonSeq, 'JSONSeq REVIEW');
  assert.match(jsonSeq.reason, /string forward reference/, 'JSONSeq REVIEW reason names the string use');
  // Top-level test-file symbols: still KEEP.
  for (const [file, symbol] of [
    ['tests/test_imports.py', 'test_uses_fixtures'],
    ['tests/test_imports.py', 'test_uses_helpers'],
    ['tests/test_imports.py', '_unused_top_helper'],
    ['tests/test_imports.py', 'test_registered_nested'],
    ['tests/test_imports.py', 'test_plain_nested'],
    ['tests/test_imports.py', 'test_guards'],
    ['tests/test_imports.py', 'test_string_forward_ref'],
    ['tests/test_imports.py', 'start_something'],
    ['tests/conftest.py', 'pytest_plugins'],
  ]) {
    assert.ok(bySymbol(findings, file, symbol, 'KEEP'), `${file} ${symbol} KEEP`);
  }
  assert.ok(bySymbol(findings, 'tests/helpers.py', 'test_dummy', 'KEEP'), 'test_dummy method KEEP');
  // Fixture decorator still keeps the never-requested fixture.
  assert.ok(bySymbol(findings, 'src/mylib/fixtures.py', 'never_requested', 'KEEP'), 'never_requested KEEP (pytest.fixture)');
  // Exported-but-unimported: REVIEW, unchanged.
  assert.ok(bySymbol(findings, 'src/mylib/fixtures.py', 'plain_helper', 'REVIEW'), 'plain_helper REVIEW');
  assert.ok(bySymbol(findings, 'examples/demo.py', 'run', 'REVIEW'), 'examples run REVIEW');
  // No finding for the live names: fixture imports requested by
  // parameter name, used helpers, the hook definition, and the
  // augmented-assignment import.
  for (const [file, symbol] of [
    ['tests/test_imports.py', 'shared'],
    ['tests/test_imports.py', 'db'],
    ['tests/test_imports.py', 'helper_fn'],
    ['tests/test_imports.py', 'live_fn'],
    ['tests/test_imports.py', 'ref'],
    ['tests/test_imports.py', 'JSON'],
    ['tests/test_imports.py', 'TypeAliasType'],
    ['tests/test_imports.py', 'Union'],
    ['tests/helpers.py', 'shared'],
    ['tests/helpers.py', 'helper_fn'],
    ['tests/helpers.py', 'live_list'],
    ['tests/hooks.py', 'pytest_collection_modifyitems'],
    ['src/mylib/fixtures.py', 'db'],
    ['src/mylib/live.py', 'live_fn'],
    ['src/mylib/live.py', 'live_list'],
  ]) {
    assert.equal(bySymbol(findings, file, symbol), undefined, `${file} ${symbol}: no finding`);
  }
  // No finding names any file as a whole.
  assert.equal(findings.filter((f) => f.category === 'file').length, 0, 'no file findings in the fixture');
  assert.equal(byFile(findings, 'pyproject.toml'), undefined, 'no finding names pyproject.toml');
});
