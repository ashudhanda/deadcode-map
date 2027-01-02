'use strict';

/**
 * Electron entries: the main process loads preload and utility
 * scripts by path, electron-builder loads its hook files by
 * path, and Electron Forge loads local maker / publisher /
 * plugin files by name, so nothing imports them. Measured first
 * on a 15-package probe: every genuine shape graded REVIEW only
 * through the generic string mention, identical to a
 * package.json description naming the same path and to a
 * preload key in a file that never imports electron; the
 * comment and unreferenced controls graded SAFE.
 *
 * A JS/TS file importing electron registers its webPreferences
 * `preload` values, session preloads (registerPreloadScript
 * filePath, setPreloads) and utilityProcess.fork targets as
 * plain entries: those files run top-level, so a dead export or
 * local inside one still flags. electron-builder hook keys
 * (package.json `build`, electron-builder.yml/toml,
 * electron-builder.config.js) and Forge maker / publisher /
 * plugin names (forge.config.js, package.json `config.forge`)
 * register as tool-config files: their exports are invoked by
 * the tool, so they grade KEEP. A `config.forge` path string
 * registers the config file as a plain entry. A bare package
 * name, builder `files` packaging scope, a comment, and a
 * preload key without the electron import register nothing.
 * graph.js suppresses electron-builder.* and forge.config.*
 * configs in the string-mention index; package.json is not
 * suppressed, so a description mention stays REVIEW.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const {
  electronEntries, electronBuilderObjectEntries, forgeTextEntries,
} = require('../src/discover');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'electron-entries');

const CONTROL = { total: 4, grades: { REVIEW: 2, SAFE: 2 } };
const MENTION = { total: 2, grades: { REVIEW: 2 } };
const ENTRY_ONLY = { total: 1, grades: { REVIEW: 1 } };
const TOOL = { total: 1, grades: { KEEP: 1 } };
const ENT = ['src/index.js', 'src/plugin.js'];

const PACKAGES = {
  'a-unreferenced': { ...CONTROL, entries: ['src/index.js'] },
  'b-preload-join': { ...ENTRY_ONLY, entries: ENT },
  'c-preload-string': { ...ENTRY_ONLY, entries: ENT },
  'd-preload-constant': { ...ENTRY_ONLY, entries: ENT },
  'e-preload-file-url': { ...ENTRY_ONLY, entries: ENT },
  'f-utility-fork': { ...ENTRY_ONLY, entries: ENT },
  'g-register-preload-script': { ...ENTRY_ONLY, entries: ENT },
  'h-set-preloads': { ...ENTRY_ONLY, entries: ENT },
  'i-builder-package-hooks': { ...TOOL, entries: ENT },
  'j-builder-yml': { ...TOOL, entries: ENT },
  'k-builder-config-js': {
    ...TOOL, entries: ['electron-builder.config.js', ...ENT],
  },
  'l-builder-mac-sign': { ...TOOL, entries: ENT },
  'm-forge-config-path': { ...ENTRY_ONLY, entries: ENT },
  'n-forge-config-makers': {
    ...TOOL, entries: ['forge.config.js', ...ENT],
  },
  'o-forge-package-plugins': { ...TOOL, entries: ENT },
  'p-comment-control': { ...CONTROL, entries: ['src/index.js'] },
  'q-description-control': { ...MENTION, entries: ['src/index.js'] },
  'r-no-electron-import-control': {
    ...MENTION, entries: ['src/index.js'],
  },
  's-builder-files-control': { ...MENTION, entries: ['src/index.js'] },
  't-builder-yml-comment-control': {
    ...CONTROL, entries: ['src/index.js'],
  },
  'u-forge-bare-maker-control': {
    ...CONTROL, entries: ['forge.config.js', 'src/index.js'],
  },
  'v-nested-preload': {
    ...ENTRY_ONLY,
    entries: ['app/src/index.js', 'app/src/plugin.js', 'src/index.js'],
  },
  'w-dead-local-in-preload': {
    total: 2, grades: { REVIEW: 1, SAFE: 1 }, entries: ENT,
  },
  'x-preload-extensionless': { ...ENTRY_ONLY, entries: ENT },
  'y-builder-bare-hook-control': {
    ...CONTROL, entries: ['src/index.js'],
  },
  'z-electron-require': { ...ENTRY_ONLY, entries: ENT },
  'za-builder-toml': { ...TOOL, entries: ENT },
  'zb-forge-publishers': {
    ...TOOL, entries: ['forge.config.js', ...ENT],
  },
  'zc-preload-resolve-bare': { ...ENTRY_ONLY, entries: ENT },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`electron-entries ${pkg}: Electron-loaded files are entries`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const entries = [...result.discovery.entries.keys()]
      .map((f) => path.relative(dir, f).split(path.sep).join('/'))
      .sort();
    assert.deepEqual(entries, [...spec.entries].sort(), `${pkg} entries`);
  });
}

test('electron-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});

test('electron-entries: readers label what they register', () => {
  const dir = path.join(FIXTURE, 'b-preload-join');
  const plugin = path.join(dir, 'src/plugin.js');
  const text = fs.readFileSync(path.join(dir, 'src/index.js'), 'utf8');
  const found = electronEntries([path.join(dir, 'src')], text, [plugin]);
  assert.deepEqual(
    [...found.values()],
    ['Electron preload script (webPreferences.preload)'],
    'a preload path registers with its label');
  const noImport = electronEntries([path.join(dir, 'src')],
    "export const opts = { webPreferences: { preload: './plugin.js' } };",
    [plugin]);
  assert.deepEqual(
    [...noImport.keys()], [],
    'a preload key without the electron import registers nothing');
  const builder = electronBuilderObjectEntries(dir, {
    afterSign: './src/plugin.js',
    files: ['./src/plugin.js'],
    mac: { sign: 'my-hook-module' },
  }, [plugin]);
  assert.deepEqual(
    [...builder.entries.values()],
    ['electron-builder hook file (afterSign)'],
    'a hook path registers; files scope and a bare module do not');
  assert.deepEqual(
    [...builder.toolFiles], [plugin],
    'a hook export is invoked by electron-builder itself');
  const forge = forgeTextEntries(dir,
    "module.exports = { makers: [{ name: './src/plugin.js' },"
    + " { name: '@electron-forge/maker-zip' }] };",
    [plugin]);
  assert.deepEqual(
    [...forge.entries.values()],
    ['Electron Forge maker file (makers)'],
    'a local maker name registers; a bare package name does not');
});
