'use strict';

/**
 * Batch 100: command files register the files they execute as
 * entry points — vercel.json command keys, Procfile process
 * lines, justfile recipes, and Netlify's [dev] command + local
 * [[plugins]] packages (the last three surfaces batch 99 left
 * unread, plus Vercel's analogue of the Netlify build command).
 *
 * Measured before this batch (probe at
 * hidden_files/command-files-measure-2026-12-13/): 69 findings,
 * 60 SAFE / 9 REVIEW. The root build/dev/install/ignore scripts
 * in vercel.json, the Procfile worker/release scripts, the
 * justfile recipe scripts and the Netlify [dev] command script
 * graded file + symbol SAFE; the local plugin's lifecycle
 * exports (onPreBuild / onSuccess, called by Netlify by name)
 * graded SAFE. A `--fix` would delete live entry scripts.
 *
 * The readers (src/discover.js vercelCommands, procfileEntries,
 * justfileEntries, netlifyDevCommands, netlifyLocalPlugins) run
 * only the command values through the shared shell scan
 * (echo/printf/rm segments and shell comments register
 * nothing). A filename in a comment, an env value, a rewrite
 * destination, a [plugins.inputs] value or an unexpanded
 * variable registers nothing; a registry plugin name names no
 * local file. A local plugin's entry file (package.json main,
 * else index.js) registers as an exact-file entry under the
 * netlify-plugin kind — its own ungated pack, because a local
 * plugin commonly carries its own package.json and sits in a
 * nested package the netlify.toml gate would not reach
 * (measured: with the netlify kind it graded REVIEW through
 * the string mention instead of KEEP). Entry semantics are the
 * package.json-script ones: the file is kept and its imports
 * are live, but a dead export inside it still surfaces.
 *
 * Fixture `fixtures/command-entries/`: the probe shapes plus a
 * null + echo vercel command, Procfile.dev, just variable
 * interpolation / @ prefix / backtick assignment / extra.just /
 * set working-directory with a same-named root control, and a
 * main-declaring local plugin with registry + inputs controls.
 * Exact set: 79 findings, 67 SAFE / 7 REVIEW / 5 KEEP. Probe
 * after: 69 -> 57 findings, SAFE 60 -> 47.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const {
  vercelCommands, procfileEntries, justfileEntries,
  netlifyDevCommands, netlifyLocalPlugins, netlifyLocalPluginEntry,
} = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'command-entries');

function bySymbol(findings, file, symbol, grade) {
  return findings.find((f) => f.file === file && f.symbol === symbol && (!grade || f.grade === grade));
}

function byFile(findings, file, grade) {
  return findings.find((f) => f.file === file && f.category === 'file' && !f.symbol && (!grade || f.grade === grade));
}

test('command-entries: command files are entries, controls stay SAFE (batch 100)', () => {
  const { findings } = scan(FIXTURE);
  assert.equal(findings.length, 79, `exactly 79 findings, got: ${JSON.stringify(findings.map((f) => `${f.grade} ${f.file}::${f.symbol || '(file)'}`))}`);
  const byGrade = {};
  for (const f of findings) byGrade[f.grade] = (byGrade[f.grade] || 0) + 1;
  assert.deepEqual(byGrade, { SAFE: 67, REVIEW: 7, KEEP: 5 }, '67 SAFE / 7 REVIEW / 5 KEEP');

  // Every live command-executed file produces no file finding,
  // and the module only vercel/ci/gen.js imports produces no
  // finding.
  for (const file of [
    'vercel/build-root.mjs', 'vercel/ci/gen.js', 'vercel/dev-server.js',
    'vercel/install-check.js', 'vercel/ignore-check.js', 'vercel/fn-install.js',
    'procfile/server.js', 'procfile/worker.py', 'procfile/ci/release.js',
    'procfile/dev-tool.js',
    'just/build-root.js', 'just/ci/gen.js', 'just/var-tool.js',
    'just/stamp-tool.js', 'just/quiet-tool.js', 'just/extra-tool.js',
    'just/serve.py', 'just-wd/sub/tool.js',
    'netlify/dev-server.js',
    'netlify/plugins/local-plugin/index.js',
    'netlify/plugins/main-plugin/lib/entry.js',
  ]) {
    assert.equal(byFile(findings, file), undefined, `${file}: no file finding (live command entry)`);
  }
  assert.equal(findings.find((f) => f.file === 'vercel/ci/util.js' && f.symbol === 'util'), undefined,
    'vercel/ci/util.js util: no finding (imported by a live entry)');

  // Entry is not a blanket keep: a dead export inside a live
  // command script still surfaces SAFE.
  assert.ok(bySymbol(findings, 'vercel/build-root.mjs', 'deadInBuildRoot', 'SAFE'),
    'deadInBuildRoot: SAFE inside a live entry file');
  assert.ok(bySymbol(findings, 'just/build-root.js', 'deadInBuildRoot', 'SAFE'),
    'just deadInBuildRoot: SAFE inside a live entry file');

  // Local plugin lifecycle exports are KEEP — Netlify calls
  // them by name; the dead export beside them is hidden by the
  // same gate (the accepted trade-off).
  for (const [file, symbol] of [
    ['netlify/plugins/local-plugin/index.js', 'onPreBuild'],
    ['netlify/plugins/local-plugin/index.js', 'onSuccess'],
    ['netlify/plugins/local-plugin/index.js', 'deadInPlugin'],
    ['netlify/plugins/main-plugin/lib/entry.js', 'onBuild'],
    ['netlify/plugins/main-plugin/lib/entry.js', 'deadInMainPlugin'],
  ]) {
    assert.ok(bySymbol(findings, file, symbol, 'KEEP'), `${file}: ${symbol} KEEP`);
  }

  // Precision controls: named only in an env value / rewrite
  // destination / echo command / comment / unexpanded variable,
  // the same-named file outside the just working directory, the
  // [plugins.inputs] package, and planted dead modules — all
  // surface.
  for (const [file, symbol] of [
    ['vercel/envctl.js', 'envCtl'],
    ['vercel/rewritectl.js', 'rewriteCtl'],
    ['vercel-controls/echoctl.js', 'echoCtl'],
    ['vercel/plain-dead.js', 'plainDead'],
    ['procfile/commentctl.js', 'commentCtl'],
    ['procfile/plain-dead.js', 'plainDead'],
    ['just/commentctl.js', 'commentCtl'],
    ['just/varctl.js', 'varCtl'],
    ['just/plain-dead.js', 'plainDead'],
    ['just-wd/tool.js', 'rootTool'],
    ['netlify/plain-dead.js', 'plainDead'],
  ]) {
    assert.ok(byFile(findings, file, 'SAFE'), `${file}: file SAFE`);
    assert.ok(bySymbol(findings, file, symbol, 'SAFE'), `${file}: ${symbol} SAFE`);
  }
  assert.ok(bySymbol(findings, 'netlify/plugins/inputsctl/index.js', 'onPreBuild', 'SAFE'),
    'inputsctl onPreBuild: SAFE (a [plugins.inputs] package registers nothing)');
});

test('command-entries: readers read command values only (batch 100)', () => {
  const vercel = vercelCommands(fs.readFileSync(path.join(FIXTURE, 'vercel', 'vercel.json'), 'utf8'));
  assert.deepEqual(vercel.map((c) => c.source), [
    'vercel.json buildCommand', 'vercel.json devCommand',
    'vercel.json installCommand', 'vercel.json ignoreCommand',
    'vercel.json functions["api/task.js"].installCommand',
  ], 'vercel: four command keys + functions installCommand, env/rewrites out');
  assert.deepEqual(vercelCommands('{"buildCommand": null}'), [], 'vercel: null command registers nothing');
  assert.deepEqual(vercelCommands('not json'), [], 'vercel: invalid JSON registers nothing');

  const procDir = path.join(FIXTURE, 'procfile');
  const proc = [...procfileEntries(procDir, fs.readFileSync(path.join(procDir, 'Procfile'), 'utf8'))]
    .map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(proc.sort(), ['procfile/ci/release.js', 'procfile/server.js', 'procfile/worker.py'],
    'procfile: process commands only, comment out');

  const justDir = path.join(FIXTURE, 'just');
  const just = [...justfileEntries(justDir, fs.readFileSync(path.join(justDir, 'justfile'), 'utf8'))]
    .map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(just.sort(), [
    'just/build-root.js', 'just/ci/gen.js', 'just/quiet-tool.js',
    'just/serve.py', 'just/stamp-tool.js', 'just/var-tool.js',
  ], 'justfile: recipe bodies + interpolated variable + backtick, controls out');

  const wdDir = path.join(FIXTURE, 'just-wd');
  const wd = [...justfileEntries(wdDir, fs.readFileSync(path.join(wdDir, 'justfile'), 'utf8'))]
    .map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(wd, ['just-wd/sub/tool.js'], 'justfile: set working-directory resolves recipes');

  const toml = fs.readFileSync(path.join(FIXTURE, 'netlify', 'netlify.toml'), 'utf8');
  assert.deepEqual(netlifyDevCommands(toml), [{ command: 'node dev-server.js', source: '[dev] command' }],
    'netlify: [dev] command read');
  assert.deepEqual(netlifyLocalPlugins(toml), ['./plugins/local-plugin', './plugins/main-plugin'],
    'netlify: local plugins only, registry + inputs out');
  const netlifyDir = path.join(FIXTURE, 'netlify');
  assert.equal(
    path.relative(FIXTURE, netlifyLocalPluginEntry(netlifyDir, './plugins/main-plugin')).split(path.sep).join('/'),
    'netlify/plugins/main-plugin/lib/entry.js',
    'netlify: plugin entry resolves through package.json main');
});
