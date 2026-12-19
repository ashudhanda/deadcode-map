'use strict';

/**
 * Batch 95: Makefile recipe lines register the files they execute
 * as entry points.
 *
 * Measured before this batch (probe at
 * hidden_files/makefile-measure-2026-12-13/): 35 findings,
 * 33 SAFE / 2 REVIEW, 16 of the SAFEs false. A plain recipe script
 * (`node plain-live.js`) and the util only it imports graded
 * file+symbol SAFE; so did a path-shaped `python ci/check.py`, a
 * `--config=` value, a script named only through a make variable
 * (`node $(CHECK)`), a `cd sub && node inner.js` script, a
 * semicolon recipe, and a subdirectory Makefile's script. A
 * Makefile has no code extension, so it is not in the
 * string-mention index either — path-shaped references got no
 * REVIEW net. A `--fix` would delete live build scripts.
 *
 * The reader (src/discover.js makefileEntries) reads only recipe
 * lines (tab / .RECIPEPREFIX, plus the part after `;` on a target
 * line), expands simple variable assignments (`=`, `:=`, `?=`,
 * `+=`, `export`) in recipes, and runs the shared shell scan
 * (echo/printf/rm segments and shell comments register nothing).
 * A filename in a comment, a prerequisite list, a `define` body,
 * or a variable no recipe expands registers nothing. Each recipe
 * line is its own shell (`cd` does not carry) unless .ONESHELL.
 * Every Makefile / GNUmakefile / *.mk in the tree counts, each
 * resolving from its own directory. Entry semantics are the
 * package.json-script ones: the file is kept and its imports are
 * live, but a dead export inside it still surfaces.
 *
 * Fixture `fixtures/makefile-entries/`: the probe shapes plus
 * `+=` / `export` / `?=` variables, an unknown-variable command
 * (`$(PYTHON) ci/unknown-var.js`), `$(CURDIR)`, `-`/`+` recipe
 * prefixes, a backslash-continued recipe, a cd-does-not-carry
 * pair, an included `extra.mk`, a `gnu/GNUmakefile`, and an
 * .ONESHELL subdirectory Makefile. Exact set: 44 findings
 * (batch 132: 45 — plain-util util surfaces through the cascade),
 * 42 SAFE / 2 REVIEW / 0 KEEP. Probe after: 35 -> 25 findings,
 * SAFE 33 -> 23.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const { makefileEntries } = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'makefile-entries');

function bySymbol(findings, file, symbol, grade) {
  return findings.find((f) => f.file === file && f.symbol === symbol && (!grade || f.grade === grade));
}

function byFile(findings, file, grade) {
  return findings.find((f) => f.file === file && f.category === 'file' && !f.symbol && (!grade || f.grade === grade));
}

test('makefile-entries: recipe files are entries, controls stay SAFE (batch 95)', () => {
  const { findings } = scan(FIXTURE);
  // Batch 132: +1 — plain-util's util surfaces SAFE through the
  // def-level cascade: its only caller main() is a proven-dead
  // export in the live plain-live.js entry.
  assert.equal(findings.length, 45, `exactly 45 findings, got: ${JSON.stringify(findings.map((f) => `${f.grade} ${f.file}::${f.symbol || '(file)'}`))}`);
  const byGrade = {};
  for (const f of findings) byGrade[f.grade] = (byGrade[f.grade] || 0) + 1;
  assert.deepEqual(byGrade, { SAFE: 43, REVIEW: 2 }, '43 SAFE / 2 REVIEW / 0 KEEP');

  // Every live recipe-executed file produces no file finding, and
  // the module only plain-live.js imports produces no finding.
  for (const file of [
    'plain-live.js', 'ci/check.py', 'ci/mod.py', 'ci/flag.js',
    'ci/var-check.js', 'semi.js', 'sub/inner.js', 'sub2/tool.js',
    'ci/extra.js', 'ci/extra2.js', 'ci/exported.js',
    'ci/fallback.js', 'ci/unknown-var.js', 'ci/curdir.js',
    'ci/dash.js', 'ci/plus.js', 'ci/cont.js', 'mk-tool.js',
    'gnu/gnu-tool.js', 'oneshell/deep/deep-tool.js', 'inner2.js',
  ]) {
    assert.equal(byFile(findings, file), undefined, `${file}: no file finding (live recipe entry)`);
  }
  const util = findings.find((f) => f.file === 'plain-util.js' && f.symbol === 'util');
  assert.equal(util.grade, 'SAFE',
    'plain-util.js util: SAFE through the def-level cascade (only caller main() is proven dead)');
  assert.deepEqual(util.evidence.cascade.via, ['plain-live.js:main'],
    'plain-util.js util: cascade names main() as the only caller');
  assert.equal(byFile(findings, 'plain-util.js'), undefined,
    'plain-util.js: no file finding (imported by a live entry)');

  // Entry is not a blanket keep: a dead export inside a live
  // recipe script still surfaces SAFE.
  assert.ok(bySymbol(findings, 'plain-live.js', 'deadExportInLive', 'SAFE'),
    'deadExportInLive: SAFE inside a live entry file');
  assert.ok(bySymbol(findings, 'ci/var-check.js', 'varCheck', 'SAFE'),
    'varCheck: dead export in a variable-named entry still surfaces');

  // Precision controls: named only in a comment / echo / rm /
  // prerequisite list / define body / unexpanded variable,
  // same-named files the recipe directory does not point at, the
  // cd-does-not-carry copy, the .ONESHELL shallow copy, and a
  // planted dead module — all surface, file and symbol.
  for (const [file, symbol] of [
    ['comment-only.js', 'commentonly'],
    ['echo-only.js', 'echoonly'],
    ['rm-only.js', 'rmonly'],
    ['prereq-only.js', 'prereqonly'],
    ['define-only.js', 'defineonly'],
    ['var-only.js', 'varonly'],
    ['tool.js', 'tool'],
    ['other/tool.js', 'otherTool'],
    ['sub/inner2.js', 'subInner2'],
    ['oneshell/deep-tool.js', 'shallowTool'],
    ['dead.js', 'dead'],
  ]) {
    assert.ok(byFile(findings, file, 'SAFE'), `${file}: file SAFE`);
    assert.ok(bySymbol(findings, file, symbol, 'SAFE'), `${file}: ${symbol} SAFE`);
  }
});

test('makefile-entries: reader expands variables, skips controls (batch 95)', () => {
  const text = fs.readFileSync(path.join(FIXTURE, 'Makefile'), 'utf8');
  const entries = [...makefileEntries(FIXTURE, text)]
    .map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(entries.sort(), [
    'ci/check.py', 'ci/cont.js', 'ci/curdir.js', 'ci/dash.js',
    'ci/exported.js', 'ci/extra.js', 'ci/extra2.js',
    'ci/fallback.js', 'ci/flag.js', 'ci/mod.py', 'ci/plus.js',
    'ci/unknown-var.js', 'ci/var-check.js', 'inner2.js',
    'plain-live.js', 'semi.js', 'sub/inner.js',
  ], 'root Makefile entries: recipes only, variables expanded, controls out');

  // .ONESHELL carries cd across recipe lines; without it the same
  // shape resolves from the Makefile directory.
  const oneShell = [...makefileEntries(path.join(FIXTURE, 'oneshell'),
    fs.readFileSync(path.join(FIXTURE, 'oneshell', 'Makefile'), 'utf8'))]
    .map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(oneShell, ['oneshell/deep/deep-tool.js'],
    '.ONESHELL: cd carries to the next recipe line');
});
