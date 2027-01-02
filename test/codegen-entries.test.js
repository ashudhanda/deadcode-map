'use strict';

/**
 * GraphQL Code Generator entries: codegen loads local plugin,
 * preset, schema, type-locator, require and hook files by string
 * from its config, so nothing imports them. Measured first on a
 * 29-package probe: a JS/TS config (codegen.ts/js/mjs/cjs) graded
 * file SAFE with its imported helper cascading, and the invoked
 * file graded file SAFE (export REVIEW, helper file SAFE),
 * exactly like the comment, documents, generates-output,
 * bare-plugin and watch controls; a YAML/JSON/package.json
 * config graded the invoked file REVIEW only through the generic
 * string mention, indistinguishable from a package.json
 * description naming the same path.
 *
 * The config filenames are the documented cosmiconfig list
 * (codegen.ts/js/mjs/cjs/mts/cts/yml/yaml/json, or the `codegen`
 * key in package.json). `plugins` local paths (string and
 * object-key forms), a local `preset`, `schema` code files and
 * globs, a schema `loader`, and type locators (`mappers` /
 * `enumValues` values, `defaultMapper` / `contextType`, the file
 * segment of `fieldContextTypes`) of the form
 * `./models#UserModel` register as tool-config files: codegen
 * resolves their exports itself, so those exports grade KEEP
 * while a dead local inside one still grades normally.
 * `require` modules and lifecycle `hooks` shell commands (root
 * and per-output) register as plain entries. A bare plugin name
 * is a package lookup, and `documents` globs, `generates` output
 * keys and `watch` values are scope, output and watch lists —
 * none of them register. graph.js suppresses codegen.* configs
 * in the generic string-mention index so a comment or settings
 * string registers nothing; package.json is not suppressed, so a
 * description mention stays REVIEW.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const { codegenEntries, codegenObjectEntries } = require('../src/discover');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'codegen-entries');

const CONTROL = { total: 4, grades: { REVIEW: 2, SAFE: 2 } };
const CONFIG_CONTROL = {
  total: 5, grades: { KEEP: 1, REVIEW: 2, SAFE: 2 },
};
const PLUGIN = { total: 1, grades: { KEEP: 1 } };
const TS_PLUGIN = { total: 2, grades: { KEEP: 2 } };
const ENTRY_ONLY = { total: 2, grades: { REVIEW: 2 } };
const ENT = ['src/index.js', 'src/plugin.js'];
const TS_ENT = ['codegen.ts', ...ENT];

const PACKAGES = {
  'a-unreferenced': { ...CONTROL, entries: ['src/index.js'] },
  'b-codegen-ts-plugin': { ...TS_PLUGIN, entries: TS_ENT },
  'c-codegen-yml-plugin-object': { ...PLUGIN, entries: ENT },
  'd-codegen-json-preset': { ...PLUGIN, entries: ENT },
  'e-codegen-js-require': {
    ...ENTRY_ONLY, entries: ['codegen.js', ...ENT],
  },
  'f-codegen-ts-hooks-root': {
    total: 3, grades: { KEEP: 1, REVIEW: 2 }, entries: TS_ENT,
  },
  'g-codegen-yml-hooks-output': { ...ENTRY_ONLY, entries: ENT },
  'h-codegen-ts-schema-file': { ...TS_PLUGIN, entries: TS_ENT },
  'i-codegen-ts-schema-glob': {
    ...TS_PLUGIN,
    entries: [
      'codegen.ts', 'src/index.js',
      'src/schema/helper.js', 'src/schema/plugin.js',
    ],
  },
  'j-codegen-ts-mappers': { ...PLUGIN, entries: TS_ENT },
  'k-codegen-yml-context-type': { ...PLUGIN, entries: ENT },
  'l-package-json-codegen': { ...PLUGIN, entries: ENT },
  'm-codegen-ts-config-import': {
    total: 0, grades: {}, entries: ['codegen.ts', 'src/index.js'],
  },
  'n-comment-control': {
    ...CONFIG_CONTROL, entries: ['codegen.ts', 'src/index.js'],
  },
  'o-description-control': {
    total: 2, grades: { REVIEW: 2 }, entries: ['src/index.js'],
  },
  'p-documents-control': {
    ...CONFIG_CONTROL, entries: ['codegen.ts', 'src/index.js'],
  },
  'q-generates-output-control': {
    ...CONFIG_CONTROL, entries: ['codegen.ts', 'src/index.js'],
  },
  'r-bare-plugin-control': {
    ...CONFIG_CONTROL, entries: ['codegen.ts', 'src/index.js'],
  },
  's-watch-control': {
    ...CONFIG_CONTROL, entries: ['codegen.ts', 'src/index.js'],
  },
  't-nested-codegen-yml': {
    ...PLUGIN,
    entries: ['app/src/index.js', 'app/src/plugin.js', 'src/index.js'],
  },
  'u-codegen-mjs-plugin-extensionless': {
    ...PLUGIN, entries: ['codegen.mjs', ...ENT],
  },
  'v-dead-local-in-plugin': {
    total: 3, grades: { KEEP: 2, SAFE: 1 }, entries: TS_ENT,
  },
  'w-codegen-yaml-default-mapper': { ...PLUGIN, entries: ENT },
  'x-codegen-ts-schema-loader': { ...TS_PLUGIN, entries: TS_ENT },
  'y-codegen-ts-enum-values': { ...PLUGIN, entries: TS_ENT },
  'z-codegen-cjs-require-string': {
    ...ENTRY_ONLY, entries: ['codegen.cjs', ...ENT],
  },
  'za-codegen-ts-field-context': { ...PLUGIN, entries: TS_ENT },
  'zb-codegen-ts-constant-plugin': { ...TS_PLUGIN, entries: TS_ENT },
  'zc-settings-string-control': {
    ...CONTROL, entries: ['codegen.ts', 'src/index.js'],
  },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`codegen-entries ${pkg}: codegen-loaded files are entries`, () => {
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

test('codegen-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});

test('codegen-entries: readers label what they register', () => {
  const dir = path.join(FIXTURE, 'b-codegen-ts-plugin');
  const plugin = path.join(dir, 'src/plugin.js');
  const text = fs.readFileSync(path.join(dir, 'codegen.ts'), 'utf8');
  const found = codegenEntries(dir, text, [plugin]);
  assert.deepEqual(
    [...found.entries.values()],
    ['GraphQL Codegen plugin file (plugins)'],
    'a local plugin path registers with its label');
  assert.deepEqual(
    [...found.toolFiles], [plugin],
    'a plugin export is resolved by codegen itself');
  const controls = codegenEntries(dir,
    'export default { documents: ["./src/plugin.js"],'
    + ' generates: { "./src/plugin.js": { plugins: ["typescript"] } },'
    + ' watch: ["./src/plugin.js"] };',
    [plugin]);
  assert.deepEqual(
    [...controls.entries.keys()], [],
    'documents, generates output and watch register nothing');
  const ymlDir = path.join(FIXTURE, 'c-codegen-yml-plugin-object');
  const objectFound = codegenObjectEntries(ymlDir, {
    generates: {
      'src/generated.ts': { plugins: [{ './src/plugin.js': {} }] },
    },
    hooks: { afterOneFileWrite: ['node ./src/plugin.js'] },
  }, [path.join(ymlDir, 'src/plugin.js')]);
  assert.deepEqual(
    [...objectFound.entries.values()],
    ['GraphQL Codegen plugin file (plugins)'],
    'the object-key plugin form registers; the hook names the same file');
  assert.equal(objectFound.toolFiles.size, 1);
  const hookOnly = codegenObjectEntries(ymlDir, {
    hooks: { afterOneFileWrite: 'node ./src/plugin.js' },
  }, [path.join(ymlDir, 'src/plugin.js')]);
  assert.deepEqual(
    [...hookOnly.entries.values()],
    ['GraphQL Codegen hook command (hooks.afterOneFileWrite)'],
    'a hook command registers as a plain entry');
  assert.equal(hookOnly.toolFiles.size, 0,
    'a hook script export is not invoked by codegen');
  const bare = codegenObjectEntries(ymlDir, {
    generates: { 'src/generated.ts': { plugins: ['typescript'] } },
    config: { contextType: 'MyContext', defaultMapper: 'Partial<{T}>' },
  }, [path.join(ymlDir, 'src/plugin.js')]);
  assert.deepEqual(
    [...bare.entries.keys()], [],
    'a bare plugin name and bare type names register nothing');
});
