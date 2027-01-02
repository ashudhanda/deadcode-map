'use strict';

/**
 * semantic-release and commitlint entries: both tools load local
 * files named by string in their config, so nothing imports them.
 * Measured first on the electron/release probe packages: every
 * genuine shape (release.config.js plugins, .releaserc.json
 * plugins tuple, package.json `release` plugins,
 * commitlint.config.js extends/parserPreset/plugins,
 * .commitlintrc.json extends, package.json `commitlint` extends)
 * graded the named file REVIEW only through the generic string
 * mention, indistinguishable from a package.json description
 * naming the same path.
 *
 * The config filenames are the documented lists:
 * semantic-release reads .releaserc (JSON/YAML/JS/TS/CJS/MJS),
 * release.config.(js|ts|cjs|mjs) and the package.json `release`
 * key; commitlint reads .commitlintrc
 * (JSON/YAML/JS/TS/CJS/MJS/CTS/MTS),
 * commitlint.config.(js|cjs|mjs|ts|cts|mts) and the package.json
 * `commitlint` key. semantic-release `plugins` entries (a string
 * or a [path, options] tuple) and `extends` shareable configs,
 * and commitlint `extends`, string `plugins` entries, a
 * `parserPreset` (a string, or an object whose `name`/`path`
 * names the preset file) and the `formatter` register as
 * tool-config files when they name a local path: the tool
 * resolves their exports itself, so those exports grade KEEP
 * while a dead local inside one still grades normally. A bare
 * package name is a package lookup, a plugin option string, an
 * inline commitlint plugin object, a `branches`/`helpUrl` value
 * and a comment load nothing. graph.js suppresses these config
 * files in the generic string-mention index so the controls stay
 * controls; package.json is not suppressed, so a description
 * mention stays REVIEW. The JS/TS rc spellings (.releaserc.js,
 * .commitlintrc.js) are entry files like the other legacy rc
 * files, since they carry no .config. segment.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const {
  toolConfigTextEntries, toolConfigObjectEntries,
} = require('../src/discover');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'release-lint-entries');

const CONTROL = { total: 4, grades: { REVIEW: 2, SAFE: 2 } };
const PLUGIN = { total: 1, grades: { KEEP: 1 } };
const ENT = ['src/index.js', 'src/plugin.js'];
const withConfig = (config) => [config, ...ENT];
const controlWith = (config) => [config, 'src/index.js'];

const PACKAGES = {
  'a-unreferenced': { ...CONTROL, entries: ['src/index.js'] },
  'b-release-config-js-plugin-tuple': {
    ...PLUGIN, entries: withConfig('release.config.js'),
  },
  'c-releaserc-json-plugin': { ...PLUGIN, entries: ENT },
  'd-releaserc-yml-extends': { ...PLUGIN, entries: ENT },
  'e-releaserc-js-extends': {
    ...PLUGIN, entries: withConfig('.releaserc.js'),
  },
  'f-release-pkg-plugins': { ...PLUGIN, entries: ENT },
  'g-release-pkg-extends-string': { ...PLUGIN, entries: ENT },
  'h-commitlint-config-js-extends': {
    ...PLUGIN, entries: withConfig('commitlint.config.js'),
  },
  'i-commitlintrc-json-extends': { ...PLUGIN, entries: ENT },
  'j-commitlint-pkg-extends': { ...PLUGIN, entries: ENT },
  'k-commitlint-config-ts-parser-preset': {
    ...PLUGIN, entries: withConfig('commitlint.config.ts'),
  },
  'l-commitlintrc-yml-formatter': { ...PLUGIN, entries: ENT },
  'm-commitlint-js-plugins': {
    ...PLUGIN, entries: withConfig('commitlint.config.js'),
  },
  'n-commitlint-parser-preset-object': { ...PLUGIN, entries: ENT },
  'o-release-constant-plugin': {
    ...PLUGIN, entries: withConfig('release.config.js'),
  },
  'p-commitlint-extensionless': {
    ...PLUGIN, entries: withConfig('commitlint.config.js'),
  },
  'q-nested-release': {
    ...PLUGIN,
    entries: ['app/src/index.js', 'app/src/plugin.js', 'src/index.js'],
  },
  'r-dead-local-in-plugin': {
    total: 2, grades: { KEEP: 1, SAFE: 1 },
    entries: withConfig('release.config.js'),
  },
  's-bare-name-control': {
    ...CONTROL, entries: controlWith('release.config.js'),
  },
  't-comment-control': {
    ...CONTROL, entries: controlWith('release.config.js'),
  },
  'u-description-control': {
    total: 2, grades: { REVIEW: 2 }, entries: ['src/index.js'],
  },
  'v-unrelated-key-control': {
    ...CONTROL, entries: controlWith('commitlint.config.js'),
  },
  'w-release-branches-control': { ...CONTROL, entries: ['src/index.js'] },
  'x-commitlintrc-js-extends': {
    ...PLUGIN, entries: withConfig('.commitlintrc.js'),
  },
  'y-releaserc-noext': { ...PLUGIN, entries: ENT },
  'z-commitlintrc-noext': { ...PLUGIN, entries: ENT },
  'za-release-config-mjs-extends-string': {
    ...PLUGIN, entries: withConfig('release.config.mjs'),
  },
  'zb-commitlint-pkg-parser-preset-object': { ...PLUGIN, entries: ENT },
  'zc-release-plugin-options-control': {
    ...CONTROL, entries: controlWith('release.config.js'),
  },
  'zd-releaserc-ts-plugin': {
    ...PLUGIN, entries: withConfig('.releaserc.ts'),
  },
  'ze-commitlint-config-mts-extends': {
    ...PLUGIN, entries: withConfig('commitlint.config.mts'),
  },
  'zf-commitlint-plugin-object-control': {
    ...CONTROL, entries: controlWith('commitlint.config.js'),
  },
  'zg-commitlint-parser-preset-object-js': {
    ...PLUGIN, entries: withConfig('commitlint.config.js'),
  },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`release-lint-entries ${pkg}: config-loaded files are entries`, () => {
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

test('release-lint-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});

test('release-lint-entries: readers label what they register', () => {
  const dir = path.join(FIXTURE, 'b-release-config-js-plugin-tuple');
  const plugin = path.join(dir, 'src/plugin.js');
  const text = fs.readFileSync(path.join(dir, 'release.config.js'), 'utf8');
  assert.deepEqual(
    [...toolConfigTextEntries(dir, 'release', text, [plugin]).values()],
    ['semantic-release plugin file'],
    'a local plugin path registers with its label');
  assert.deepEqual(
    [...toolConfigTextEntries(dir, 'release',
      "module.exports = { plugins: [['@semantic-release/exec',"
      + " { verifyReleaseCmd: './src/plugin.js' }]],"
      + " branches: ['./src/plugin.js'] };",
      [plugin]).keys()],
    [],
    'a plugin option string and a branches value register nothing');
  const lintDir = path.join(FIXTURE, 'h-commitlint-config-js-extends');
  const lintPlugin = path.join(lintDir, 'src/plugin.js');
  assert.deepEqual(
    [...toolConfigObjectEntries(lintDir, 'commitlint', {
      parserPreset: { path: './src/plugin.js', parserOpts: {} },
      formatter: '@commitlint/format',
    }, [lintPlugin]).values()],
    ['commitlint config file'],
    'a parserPreset object path registers; a bare formatter does not');
  assert.deepEqual(
    [...toolConfigObjectEntries(lintDir, 'commitlint',
      './src/plugin.js', [lintPlugin]).keys()],
    [],
    'a string commitlint block is not a config commitlint loads');
});
