'use strict';

/**
 * Storybook entries: a story file is loaded by glob, never
 * imported — the default `.stories.*` convention or a custom
 * `stories` glob in `.storybook/main.*` (a glob string, or a
 * `{ directory, titlePrefix, files }` object, relative to the
 * config directory) — and Storybook renders its named exports
 * by name. `.storybook/preview.*` and `manager.*` are likewise
 * loaded by name, so their imports credit the helpers they use.
 * Measured first on a 10-package probe: everything config-driven
 * graded exactly like the unreferenced control (4 findings, 2
 * false SAFE: the story file and the helper only it imports),
 * because the `.storybook` directory was not even walked; a
 * default `.stories.js` was an entry by filename pattern, but
 * its story export still graded REVIEW and the helper cascaded
 * REVIEW naming it.
 *
 * The gate is the config file existing, not a storybook
 * dependency: the config alone is the signal Storybook reads.
 * The config is read, never executed — only a `stories` key's
 * array value counts, wherever the key sits (a plain default
 * export, a `const config` re-exported by name, CommonJS, a
 * same-file array variable). A glob in a comment, an addons or
 * framework string naming a file, a main config with no
 * `stories` key, a glob matching nothing and an object specifier
 * without `files` register nothing; the generic string-mention
 * scan is suppressed for `.storybook/main.*` so those mentions
 * do not also credit the file. Only story exports are roots: a
 * dead local or unexported definition inside a story file still
 * grades normally, like a dead helper in any other entry file.
 * An MDX story keeps its no-findings shape; MDX imports are
 * already followed by the MDX parser.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const { storybookEntries, storybookStoriesGlobs } = require('../src/discover');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'storybook-entries');

const REG = {
  total: 1, grades: { KEEP: 1 },
  entries: ['.storybook/main.js', 'src/index.js', 'src/widget.story.js'],
};
const UNREG = {
  total: 4, grades: { SAFE: 2, REVIEW: 2 },
  entries: ['.storybook/main.js', 'src/index.js'],
};

const PACKAGES = {
  'a-unreferenced': {
    total: 4, grades: { SAFE: 2, REVIEW: 2 }, entries: ['src/index.js'],
  },
  'b-default-stories-no-config': {
    total: 1, grades: { KEEP: 1 },
    entries: ['src/index.js', 'src/widget.stories.js'],
  },
  'c-default-stories-config': {
    total: 1, grades: { KEEP: 1 },
    entries: ['.storybook/main.js', 'src/index.js', 'src/widget.stories.js'],
  },
  'd-custom-glob': { ...REG },
  'e-object-form': {
    total: 1, grades: { KEEP: 1 },
    entries: ['.storybook/main.ts', 'src/index.js', 'src/widget.story.js'],
  },
  'f-nested': {
    total: 1, grades: { KEEP: 1 },
    entries: [
      'app/.storybook/main.js', 'app/src/index.js',
      'app/src/widget.story.js', 'src/index.js',
    ],
  },
  'g-no-dependency': { ...REG },
  'h-preview-imports-helper': {
    total: 1, grades: { KEEP: 1 },
    entries: ['.storybook/main.js', '.storybook/preview.js', 'src/index.js'],
  },
  'i-manager-imports-helper': {
    total: 0, grades: {},
    entries: ['.storybook/main.js', '.storybook/manager.js', 'src/index.js'],
  },
  'j-main-imports-helper': {
    total: 0, grades: {},
    entries: ['.storybook/main.js', 'src/index.js'],
  },
  'k-comment-addons-control': { ...UNREG },
  'l-extglob-alternation': { ...REG },
  'm-brace-alternation': { ...REG },
  'n-mdx': {
    total: 0, grades: {},
    entries: ['.storybook/main.js', 'src/docs.mdx', 'src/index.js'],
  },
  'o-dead-local-in-story': {
    total: 3, grades: { SAFE: 2, KEEP: 1 },
    entries: ['src/index.js', 'src/widget.stories.js'],
  },
  'p-glob-matches-nothing': { ...UNREG },
  'q-no-stories-key': { ...UNREG },
  'r-variable-config': {
    // The story registers; the config variable itself is a
    // config-file symbol, kept like any other config's.
    total: 2, grades: { KEEP: 2 },
    entries: ['.storybook/main.js', 'src/index.js', 'src/widget.story.js'],
  },
  's-commonjs-config': {
    total: 1, grades: { KEEP: 1 },
    entries: ['.storybook/main.cjs', 'src/index.js', 'src/widget.story.js'],
  },
  't-preview-no-main': {
    total: 1, grades: { KEEP: 1 },
    entries: ['.storybook/preview.js', 'src/index.js'],
  },
  'u-stories-mjs-default': {
    total: 1, grades: { KEEP: 1 },
    entries: ['src/index.js', 'src/widget.stories.mjs'],
  },
  'v-object-no-files-control': { ...UNREG },
  'w-stories-variable-array': { ...REG },
  'y-story-tsx': {
    total: 1, grades: { KEEP: 1 },
    entries: ['.storybook/main.js', 'src/index.js', 'src/widget.story.tsx'],
  },
  'z-same-file-helper': {
    total: 2, grades: { SAFE: 1, KEEP: 1 },
    entries: ['src/index.js', 'src/widget.stories.js'],
  },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`storybook-entries ${pkg}: story glob is followed`, () => {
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

test('storybook-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});

test('storybook-entries: reader keeps globs and mentions apart', () => {
  const control = path.join(FIXTURE, 'k-comment-addons-control');
  const controlText = fs.readFileSync(
    path.join(control, '.storybook', 'main.js'), 'utf8');
  assert.deepEqual(storybookStoriesGlobs(controlText),
    ['../src/**/*.stories.js'],
    'a comment glob and an addons string register nothing');
  assert.deepEqual(
    [...storybookEntries(path.join(control, '.storybook'), controlText, [
      path.join(control, 'src', 'widget.story.js'),
    ])],
    [],
    'the .story.js file no glob matches stays unregistered');
  const live = path.join(FIXTURE, 'e-object-form');
  const liveText = fs.readFileSync(
    path.join(live, '.storybook', 'main.ts'), 'utf8');
  assert.deepEqual(storybookStoriesGlobs(liveText),
    ['../src/**/*.story.js'],
    'the object form joins directory and files, titlePrefix ignored');
});
