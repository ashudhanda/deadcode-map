'use strict';

/**
 * esbuild build-script entries: esbuild has no config file, so
 * its entries live in an arbitrary script that imports the
 * package and calls build/buildSync/context with an entryPoints
 * option, so nothing imports them. Measured first on a
 * 16-package probe: with the build script wired through a
 * package.json script every entry shape graded REVIEW only
 * through the generic string mention, indistinguishable from an
 * outfile control or an entryPoints key in a file that never
 * imports esbuild; with the build script itself unreferenced
 * the entry graded false SAFE. The esbuild CLI in a package.json
 * script already registers through the shell scan.
 *
 * The gate is the file importing or requiring esbuild (or
 * esbuild-wasm, which exposes the same build API). The script
 * is read, never executed: comments are blanked and only
 * literal entryPoints values count (a string array, a record
 * of paths, {in, out} objects whose in is the entry and whose
 * out names the output, a same-file constant or spread, a path
 * wrapper). Paths resolve from the script directory, and from
 * a literal absWorkingDir when one is declared. Unlike the
 * bundler configs, the script's other strings keep counting as
 * mentions, so an outfile naming a source file still grades
 * REVIEW rather than SAFE. A dead local inside an entry file
 * still grades normally.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const { esbuildEntries } = require('../src/discover');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'esbuild-entries');

const LIVE = { total: 0, grades: {} };
const BUILT = ['build.mjs', 'src/admin.js', 'src/index.js'];

const PACKAGES = {
  'a-unreferenced': {
    total: 3, grades: { SAFE: 2, REVIEW: 1 }, entries: ['src/index.js'],
  },
  'b-array': { ...LIVE, entries: BUILT },
  'c-record': { ...LIVE, entries: BUILT },
  'd-in-out': { ...LIVE, entries: BUILT },
  'e-require': { ...LIVE, entries: ['build.cjs', 'src/admin.js', 'src/index.js'] },
  'f-context': { ...LIVE, entries: BUILT },
  'g-variable': { ...LIVE, entries: BUILT },
  'h-outfile-control': {
    total: 1, grades: { REVIEW: 1 }, entries: ['build.mjs', 'src/index.js'],
  },
  'i-no-import': {
    total: 1, grades: { REVIEW: 1 }, entries: ['build.mjs', 'src/index.js'],
  },
  'j-comment-control': {
    total: 3, grades: { SAFE: 2, REVIEW: 1 },
    entries: ['build.mjs', 'src/index.js'],
  },
  'k-abs-working-dir': { ...LIVE, entries: BUILT },
  'l-dynamic-import': { ...LIVE, entries: BUILT },
  'm-nested': {
    ...LIVE, entries: ['app/build.mjs', 'app/src/admin.js', 'src/index.js'],
  },
  'n-cli-script': { ...LIVE, entries: ['src/admin.js', 'src/index.js'] },
  'o-wasm': { ...LIVE, entries: BUILT },
  'p-options-variable': { ...LIVE, entries: BUILT },
  'q-dead-build-script': {
    // The entry registers even though nothing runs the build
    // script; the script itself still grades on its own.
    total: 1, grades: { SAFE: 1 }, entries: ['src/admin.js', 'src/index.js'],
  },
  'r-extensionless': { ...LIVE, entries: BUILT },
  's-resolve-wrapper': { ...LIVE, entries: BUILT },
  't-dead-local-in-entry': {
    total: 1, grades: { SAFE: 1 }, entries: BUILT,
  },
  'u-spread': { ...LIVE, entries: BUILT },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`esbuild-entries ${pkg}: entryPoints files are entries`, () => {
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

test('esbuild-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});

test('esbuild-entries: reader gates on the esbuild import', () => {
  const noImport = path.join(FIXTURE, 'i-no-import');
  const text = fs.readFileSync(path.join(noImport, 'build.mjs'), 'utf8');
  assert.deepEqual(
    [...esbuildEntries(noImport, text, [
      path.join(noImport, 'src', 'admin.js'),
    ]).keys()],
    [],
    'an entryPoints key without an esbuild import registers nothing');
  const live = path.join(FIXTURE, 'd-in-out');
  const liveText = fs.readFileSync(path.join(live, 'build.mjs'), 'utf8');
  assert.deepEqual(
    [...esbuildEntries(live, liveText, [
      path.join(live, 'src', 'admin.js'),
    ]).values()],
    ['esbuild entry file'],
    'the in path of an {in, out} entry registers with its label');
});
