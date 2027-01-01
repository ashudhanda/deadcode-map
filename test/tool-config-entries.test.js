'use strict';

/**
 * Tool-config entries: ESLint (legacy), PostCSS, Babel, Prettier
 * and Stylelint load local files named by string in their config,
 * so nothing imports them. Measured first on a 28-package probe:
 * every string-locator shape graded REVIEW only through the
 * generic string mention, indistinguishable from a package.json
 * description naming the same path, and the legacy JS rc files
 * (.eslintrc.js, .babelrc.js, .prettierrc.js, .stylelintrc.js,
 * .postcssrc.js) graded false SAFE with their plugin and helper
 * cascading, because they miss the *.config.* entry pattern.
 *
 * A relative locator registers the file as an entry whose exports
 * the tool resolves itself (KEEP, with callees live through the
 * conduit seeding): ESLint legacy `extends`/`parser` (overrides
 * included), PostCSS object-form `plugins` keys and
 * `parser`/`stringifier`/`syntax`, Babel `plugins`/`presets`
 * (tuple first element, `env` nested) and `extends`, Prettier
 * `plugins` and a string `prettier` package.json key, Stylelint
 * `extends`/`plugins`/`customSyntax` — from rc JSON/YAML/TOML/JS
 * files, the tools' *.config.* files, and the package.json
 * blocks, nested packages included. Flat eslint.config.* is not
 * read: it imports its plugins as objects, and its `files` globs
 * are lint scope, not entries. A bare package name, a comment, a
 * settings string and a description register nothing (the
 * description still string-mentions, package.json not being
 * suppressed). A dead local inside a plugin file still grades
 * normally. Configs are read, never executed.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const {
  toolConfigTextEntries, toolConfigObjectEntries,
} = require('../src/discover');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'tool-config-entries');

const KEEP = { total: 1, grades: { KEEP: 1 } };
const CONTROL = { total: 4, grades: { SAFE: 2, REVIEW: 2 } };
const PLUGIN = ['local/plugin.js', 'src/index.js'];
const withConfig = (config) => [config, ...PLUGIN];

const PACKAGES = {
  'a-unreferenced': { ...CONTROL, entries: ['src/index.js'] },
  'b-eslint-flat-import': {
    total: 0, grades: {}, entries: ['eslint.config.js', 'src/index.js'],
  },
  'c-eslintrc-json-extends': { ...KEEP, entries: PLUGIN },
  'd-eslintrc-js-extends': { ...KEEP, entries: withConfig('.eslintrc.js') },
  'e-eslint-pkg-extends': { ...KEEP, entries: PLUGIN },
  'f-postcss-pkg-plugin': { ...KEEP, entries: PLUGIN },
  'g-postcssrc-json': { ...KEEP, entries: PLUGIN },
  'h-postcss-config-object': { ...KEEP, entries: withConfig('postcss.config.js') },
  // A require() inside a config credits the file but not its
  // default export; that shape is unchanged by this reader.
  'i-postcss-config-require': {
    total: 2,
    grades: { REVIEW: 2 },
    entries: ['postcss.config.js', 'src/index.js'],
  },
  'j-babelrc-json-plugin': { ...KEEP, entries: PLUGIN },
  'k-babel-config-json-preset': { ...KEEP, entries: PLUGIN },
  'l-babel-pkg-plugin': { ...KEEP, entries: PLUGIN },
  'm-babel-config-js-string': { ...KEEP, entries: withConfig('babel.config.js') },
  'n-prettierrc-plugin': { ...KEEP, entries: PLUGIN },
  'o-prettier-pkg-plugin': { ...KEEP, entries: PLUGIN },
  'p-stylelintrc-extends': { ...KEEP, entries: PLUGIN },
  'q-stylelint-pkg-plugin': { ...KEEP, entries: PLUGIN },
  'r-control-description': {
    total: 2, grades: { REVIEW: 2 }, entries: ['src/index.js'],
  },
  's-control-comment': {
    ...CONTROL, entries: ['postcss.config.js', 'src/index.js'],
  },
  't-nested-postcss': {
    ...KEEP,
    entries: ['app/local/plugin.js', 'app/src/index.js', 'src/index.js'],
  },
  'u-eslint-flat-files-glob': {
    ...CONTROL, entries: ['eslint.config.js', 'src/index.js'],
  },
  'v-tailwind-config-import': {
    total: 0, grades: {}, entries: ['src/index.js', 'tailwind.config.js'],
  },
  'w-babelrc-js': { ...KEEP, entries: withConfig('.babelrc.js') },
  'x-prettierrc-js': { ...KEEP, entries: withConfig('.prettierrc.js') },
  'y-stylelintrc-js': { ...KEEP, entries: withConfig('.stylelintrc.js') },
  'z-postcssrc-js': { ...KEEP, entries: withConfig('.postcssrc.js') },
  'za-eslintrc-yml': { ...KEEP, entries: PLUGIN },
  'zb-babel-extensionless': { ...KEEP, entries: PLUGIN },
  'zc-eslint-parser-overrides': { ...KEEP, entries: PLUGIN },
  'zd-babel-env-tuple-js': { ...KEEP, entries: withConfig('babel.config.js') },
  'ze-prettier-pkg-string': { ...KEEP, entries: PLUGIN },
  'zf-stylelint-custom-syntax': { ...KEEP, entries: PLUGIN },
  'zg-postcss-parser': { ...KEEP, entries: withConfig('postcss.config.cjs') },
  'zh-bare-name-control': { ...CONTROL, entries: ['src/index.js'] },
  'zi-dead-local-in-plugin': {
    total: 2, grades: { KEEP: 1, SAFE: 1 }, entries: PLUGIN,
  },
  'zj-babelrc-noext': { ...KEEP, entries: PLUGIN },
  'zk-prettierrc-toml': { ...KEEP, entries: PLUGIN },
  'zl-stylelint-config-ts': { ...KEEP, entries: withConfig('stylelint.config.ts') },
  'zm-eslint-settings-control': { ...CONTROL, entries: ['src/index.js'] },
  'zn-babel-constant-plugin': { ...KEEP, entries: withConfig('babel.config.js') },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`tool-config-entries ${pkg}: string locators are entries`, () => {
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

test('tool-config-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});

test('tool-config-entries: readers label what they register', () => {
  const babelDir = path.join(FIXTURE, 'm-babel-config-js-string');
  const babelText = fs.readFileSync(
    path.join(babelDir, 'babel.config.js'), 'utf8');
  assert.deepEqual(
    [...toolConfigTextEntries(babelDir, 'babel', babelText, [
      path.join(babelDir, 'local', 'plugin.js'),
    ]).values()],
    ['Babel plugin file'],
    'a plugins string registers with its label');
  const postcssDir = path.join(FIXTURE, 'f-postcss-pkg-plugin');
  assert.deepEqual(
    [...toolConfigObjectEntries(postcssDir, 'postcss', {
      plugins: { './local/plugin.js': {}, autoprefixer: {} },
    }, [path.join(postcssDir, 'local', 'plugin.js')]).values()],
    ['PostCSS plugin file'],
    'an object-form plugins key registers, a bare name does not');
  const eslintDir = path.join(FIXTURE, 'zm-eslint-settings-control');
  assert.deepEqual(
    [...toolConfigObjectEntries(eslintDir, 'eslint', {
      settings: { x: './local/plugin.js' },
    }, [path.join(eslintDir, 'local', 'plugin.js')]).keys()],
    [],
    'a settings string registers nothing');
});
