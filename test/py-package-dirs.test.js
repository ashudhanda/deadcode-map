'use strict';

/**
 * Batch 67: Python absolute imports resolve from config-declared
 * package dirs (maturin python-source, setuptools packages.find
 * where / package-dir, hatch packages, poetry packages ... from,
 * setup.cfg package_dir). A bare python/ or lib/ dir with no
 * declaration resolves nothing — the config is the authority, never
 * a directory-name guess.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');
const { pyPackageRootsFromPyproject, pyPackageRootsFromSetupCfg } = require('../src/discover');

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

test('py-package-dirs: parser reads every config shape, and only declared dirs (batch 67)', () => {
  // Maturin: [tool.maturin] python-source (pydantic-core's shape).
  assert.deepEqual(
    pyPackageRootsFromPyproject('[project]\nname = "x"\n\n[tool.maturin]\npython-source = "python"\nmodule-name = "pydantic_core._pydantic_core"\n'),
    ['python']);
  // Setuptools: [tool.setuptools.packages.find] where (list, multiline).
  assert.deepEqual(
    pyPackageRootsFromPyproject('[tool.setuptools.packages.find]\nwhere = [\n  "lib",\n]\n'),
    ['lib']);
  assert.deepEqual(
    pyPackageRootsFromPyproject('[tool.setuptools.packages.find]\nwhere = ["lib", "ext"]\n'),
    ['lib', 'ext']);
  // Setuptools: no `where` means the project root — flat layout, no candidate.
  assert.deepEqual(
    pyPackageRootsFromPyproject('[tool.setuptools.packages.find]\ninclude = ["django*"]\n'),
    []);
  // Setuptools: where = ["."] / ["src"] adds nothing — `.` is the flat
  // candidate already, `src` is the existing fallback.
  assert.deepEqual(
    pyPackageRootsFromPyproject('[tool.setuptools.packages.find]\nwhere = ["."]\n'),
    []);
  assert.deepEqual(
    pyPackageRootsFromPyproject('[tool.setuptools.packages.find]\nwhere = ["src"]\n'),
    []);
  // Setuptools: [tool.setuptools] package-dir — only the "" root mapping.
  assert.deepEqual(
    pyPackageRootsFromPyproject('[tool.setuptools]\npackage-dir = {"" = "pylib", "pkg" = "elsewhere"}\n'),
    ['pylib']);
  // Hatch: [tool.hatch.build.targets.wheel] packages — the parent dir
  // of each listed package path; a bare package name adds nothing.
  assert.deepEqual(
    pyPackageRootsFromPyproject('[tool.hatch.build.targets.wheel]\npackages = ["ext/thirdpkg", "flatpkg"]\n'),
    ['ext']);
  // Poetry: [tool.poetry] packages — each `from` is a package dir;
  // an entry with no `from` adds nothing.
  assert.deepEqual(
    pyPackageRootsFromPyproject('[tool.poetry]\npackages = [{include = "fourthpkg", from = "lib2"}, {include = "other"}]\n'),
    ['lib2']);
  // A section that never appears adds nothing; neither does an empty file.
  assert.deepEqual(pyPackageRootsFromPyproject('[project]\nname = "plain"\n'), []);
  assert.deepEqual(pyPackageRootsFromPyproject(''), []);
  // Unsafe values are never returned, however the config spells them.
  assert.deepEqual(
    pyPackageRootsFromPyproject('[tool.maturin]\npython-source = "../etc"\n'),
    []);
  assert.deepEqual(
    pyPackageRootsFromPyproject('[tool.maturin]\npython-source = "/abs"\n'),
    []);
  // setup.cfg: [options] package_dir root mapping + [options.packages.find] where.
  assert.deepEqual(
    pyPackageRootsFromSetupCfg('[metadata]\nname = setupcfg-app\n\n[options]\npackage_dir =\n    = python\n'),
    ['python']);
  assert.deepEqual(
    pyPackageRootsFromSetupCfg('[options.packages.find]\nwhere = lib\n'),
    ['lib']);
  assert.deepEqual(pyPackageRootsFromSetupCfg(''), []);
  assert.deepEqual(pyPackageRootsFromSetupCfg('[options]\npackage_dir =\n    = ../etc\n'), []);
});

test('py-package-dirs: a config-declared package dir resolves absolute imports, an undeclared one does not (batch 67)', () => {
  const f = findingsFor('py-package-dirs');
  assert.equal(f.length, 29, 'fixture reports 29 findings');
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0, '0 SAFE findings');
  assert.equal(f.filter((x) => x.grade === 'REVIEW').length, 21, '21 REVIEW findings');
  assert.equal(f.filter((x) => x.grade === 'KEEP').length, 8, '8 KEEP findings (the test files)');
  // The live import resolves through every config shape: no finding
  // for the imported module or its live function. Before the fix all
  // six read as unimported (file REVIEW + live_fn REVIEW).
  for (const [pkgPath, pkg] of [
    ['maturin-app/python/mypkg/core.py', 'mypkg'],
    ['setuptools-app/lib/otherpkg/core.py', 'otherpkg'],
    ['hatch-app/ext/thirdpkg/core.py', 'thirdpkg'],
    ['poetry-app/lib2/fourthpkg/core.py', 'fourthpkg'],
    ['setupcfg-app/python/fifthpkg/core.py', 'fifthpkg'],
    ['packagedir-app/pylib/sixthpkg/core.py', 'sixthpkg'],
  ]) {
    assert.equal(byCategory(f, pkgPath, 'file'), undefined, `${pkg} core.py is imported — no file finding`);
    assert.equal(bySymbol(f, pkgPath, 'live_fn'), undefined, `${pkg} live_fn is imported — no finding`);
  }
  // Controls: the genuinely dead files in the configured packages
  // still surface (library kind: REVIEW, never SAFE).
  for (const pkgPath of [
    'maturin-app/python/mypkg/dead.py',
    'setuptools-app/lib/otherpkg/dead.py',
    'hatch-app/ext/thirdpkg/dead.py',
    'poetry-app/lib2/fourthpkg/dead.py',
    'setupcfg-app/python/fifthpkg/dead.py',
    'packagedir-app/pylib/sixthpkg/dead.py',
  ]) {
    assert.equal(byCategory(f, pkgPath, 'file').grade, 'REVIEW', `${pkgPath} is genuinely unimported — still REVIEW`);
    assert.equal(bySymbol(f, pkgPath, 'dead_fn').grade, 'REVIEW', `${pkgPath} dead_fn stays REVIEW (public API)`);
  }
  // main.py run() is unimported in every package.
  for (const pkgPath of [
    'maturin-app/python/mypkg/main.py',
    'setuptools-app/lib/otherpkg/main.py',
    'hatch-app/ext/thirdpkg/main.py',
    'poetry-app/lib2/fourthpkg/main.py',
    'setupcfg-app/python/fifthpkg/main.py',
    'packagedir-app/pylib/sixthpkg/main.py',
  ]) {
    assert.equal(bySymbol(f, pkgPath, 'run').grade, 'REVIEW', `${pkgPath} run() stays REVIEW — main.py is an entry but run itself is unimported`);
  }
  // Flat wins: the flat flatpkg resolves, the python/ shadow stays dead.
  assert.equal(bySymbol(f, 'maturin-app/flatpkg/__init__.py', 'flat_fn'), undefined, 'flat flat_fn is imported — no finding');
  assert.equal(bySymbol(f, 'maturin-app/python/flatpkg/__init__.py', 'shadow_fn').grade, 'REVIEW', 'python/ shadow_fn stays REVIEW (public API) — flat wins');
  // No-config control: the import into plain-app/python/ does NOT
  // resolve — the file and its function still surface. Before the fix
  // this control and the six live packages were indistinguishable.
  assert.equal(byCategory(f, 'plain-app/python/ghostpkg/helper.py', 'file').grade, 'REVIEW', 'plain-app helper.py still surfaces — python/ is not a root without config');
  assert.equal(bySymbol(f, 'plain-app/python/ghostpkg/helper.py', 'ghost_helper').grade, 'REVIEW', 'plain-app ghost_helper stays REVIEW (public API)');
});
