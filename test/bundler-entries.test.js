'use strict';

/**
 * Bundler config entries: webpack/Rspack, Vite, Rollup and tsup
 * load their entry files by path from the config file, and Parcel
 * and tsup also declare entries in package.json, so nothing
 * imports them. Measured first on an 18-package probe: every
 * entry shape graded REVIEW only through the generic string
 * mention — indistinguishable from a control naming the file in
 * output.filename or server.open — and an esbuild build script's
 * entryPoints graded false SAFE (still unread, see below).
 *
 * The config is read, never executed: comments are blanked and
 * only the named keys' literal values count (a string, an array,
 * an object of named entries, a webpack descriptor's `import`, a
 * same-file constant, a path.resolve / resolve / new URL /
 * __dirname-concatenation wrapper). webpack/Rspack read `entry`
 * at any depth and resolve it against `context`; Vite reads
 * rollupOptions `input` at any depth plus the `lib` block's
 * `entry`, resolved against `root`; Rollup reads `input`; tsup
 * reads `entry`, glob values included. A dependOn, filename,
 * outDir, open or comment string naming a file registers
 * nothing: these config files are suppressed in the generic
 * string-mention index. The gate is the config file existing,
 * not a bundler dependency. A dead local inside an entry file
 * still grades normally, like a dead helper in any other entry
 * file. An esbuild entryPoints list inside an arbitrary build
 * script is not read yet — there is no config filename to gate
 * on.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const { bundlerEntries, bundlerPackageEntries } = require('../src/discover');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'bundler-entries');

const UNREG = { total: 3, grades: { SAFE: 2, REVIEW: 1 } };
const LIVE = { total: 0, grades: {} };

const PACKAGES = {
  'a-unreferenced': { ...UNREG, entries: ['src/index.js'] },
  'b-webpack-string': {
    ...LIVE, entries: ['src/admin.js', 'src/index.js', 'webpack.config.js'],
  },
  'c-webpack-object': {
    ...LIVE,
    entries: ['src/admin.js', 'src/helper.js', 'src/index.js', 'webpack.config.js'],
  },
  'd-webpack-descriptor': {
    ...LIVE,
    entries: ['src/admin.js', 'src/helper.js', 'src/index.js', 'webpack.config.js'],
  },
  'e-webpack-control': {
    ...UNREG, entries: ['src/index.js', 'webpack.config.js'],
  },
  'f-webpack-context': {
    ...LIVE, entries: ['src/admin.js', 'src/index.js', 'webpack.config.js'],
  },
  'g-webpack-function': {
    ...LIVE, entries: ['src/admin.js', 'src/index.js', 'webpack.config.js'],
  },
  'h-webpack-multi': {
    ...LIVE,
    entries: ['src/admin.js', 'src/helper.js', 'src/index.js', 'webpack.config.js'],
  },
  'i-vite-input': {
    ...LIVE, entries: ['src/admin.js', 'src/index.js', 'vite.config.js'],
  },
  'j-vite-lib-entry': {
    ...LIVE, entries: ['src/admin.js', 'src/index.js', 'vite.config.ts'],
  },
  'k-vite-control': {
    ...UNREG, entries: ['src/index.js', 'vite.config.js'],
  },
  'l-vite-root': {
    ...LIVE, entries: ['src/admin.js', 'src/index.js', 'vite.config.js'],
  },
  'm-rollup-input': {
    ...LIVE, entries: ['rollup.config.mjs', 'src/admin.js', 'src/index.js'],
  },
  'n-rollup-url': {
    ...LIVE, entries: ['rollup.config.js', 'src/admin.js', 'src/index.js'],
  },
  'o-tsup-glob': {
    ...LIVE,
    entries: ['src/admin.js', 'src/helper.js', 'src/index.js', 'tsup.config.ts'],
  },
  'p-tsup-package': { ...LIVE, entries: ['src/admin.js', 'src/index.js'] },
  'q-parcel-source': { ...LIVE, entries: ['src/admin.js', 'src/index.js'] },
  'r-parcel-targets': { ...LIVE, entries: ['src/admin.js', 'src/index.js'] },
  's-nested-webpack': {
    ...LIVE,
    entries: ['app/src/admin.js', 'app/webpack.config.js', 'src/index.js'],
  },
  't-no-dependency': {
    ...LIVE, entries: ['src/admin.js', 'src/index.js', 'vite.config.js'],
  },
  'u-dead-local-in-entry': {
    total: 1, grades: { SAFE: 1 },
    entries: ['src/admin.js', 'src/index.js', 'webpack.config.js'],
  },
  'v-webpack-variable': {
    // The entry registers through the same-file constant; the
    // constant itself grades KEEP like any config-file symbol.
    total: 1, grades: { KEEP: 1 },
    entries: ['src/admin.js', 'src/index.js', 'webpack.config.js'],
  },
  'w-webpack-dirname': {
    ...LIVE, entries: ['src/admin.js', 'src/index.js', 'webpack.config.js'],
  },
  'x-rspack-object': {
    ...LIVE, entries: ['rspack.config.js', 'src/admin.js', 'src/index.js'],
  },
  'y-entry-extensionless': {
    ...LIVE, entries: ['src/admin.js', 'src/index.js', 'webpack.config.js'],
  },
  'z-vite-environments': {
    ...LIVE, entries: ['src/admin.js', 'src/index.js', 'vite.config.js'],
  },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`bundler-entries ${pkg}: config-loaded files are entries`, () => {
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

test('bundler-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});

test('bundler-entries: reader keeps loaded files and mentions apart', () => {
  const control = path.join(FIXTURE, 'e-webpack-control');
  const controlText = fs.readFileSync(
    path.join(control, 'webpack.config.js'), 'utf8');
  assert.deepEqual(
    [...bundlerEntries(control, 'webpack', controlText, [
      path.join(control, 'src', 'admin.js'),
    ]).keys()],
    [],
    'an output filename or comment mention registers nothing');
  const live = path.join(FIXTURE, 'd-webpack-descriptor');
  const liveText = fs.readFileSync(
    path.join(live, 'webpack.config.js'), 'utf8');
  const labels = [...bundlerEntries(live, 'webpack', liveText, [
    path.join(live, 'src', 'admin.js'),
    path.join(live, 'src', 'helper.js'),
  ]).values()].sort();
  assert.deepEqual(labels,
    ['Webpack entry file', 'Webpack entry file'],
    'the descriptor import and the shared entry register with their label');
  const parcel = path.join(FIXTURE, 'r-parcel-targets');
  const manifest = JSON.parse(fs.readFileSync(
    path.join(parcel, 'package.json'), 'utf8'));
  assert.deepEqual(
    [...bundlerPackageEntries(parcel, manifest, [
      path.join(parcel, 'src', 'admin.js'),
    ]).values()],
    ['Parcel entry file (targets)'],
    'a targets source registers from package.json');
});
