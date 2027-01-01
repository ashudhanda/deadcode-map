'use strict';

/**
 * require() credit by value flow: `const plugin = require('./x')`
 * binds the default export, but the inline spellings bind nothing,
 * so they credited only the file. Measured first on a 43-package
 * probe: `plugins: [require('./local/plugin.js')]` in a
 * postcss.config.js left the default export REVIEW ("never
 * imported") with its helper cascading, unlike the ESM default
 * import of the same plugin; `require('./x').default` credited the
 * export but not its callees; an assignment or destructuring
 * assignment bound nothing; a ternary/logical declarator bound
 * nothing; and `require(`./x`)` with a static template literal had
 * no import edge at all (false SAFE for the file and its helper).
 *
 * Where the value goes now decides the credit, recorded at parse
 * time: a value that escapes (array/object literal, call argument
 * or callee, return, property assignment, ternary branch, logical
 * operand) credits the default export through a synthetic local
 * whose use sits at the require() itself, so a require inside a
 * dead definition in ordinary code still grades REVIEW and a dead
 * file's require keeps nothing alive. A member read credits that
 * member, a spread / computed key / rest destructure credits every
 * export, and an assignment binds its target like a declarator (a
 * plain assignment target is a write, not a read, so an
 * assigned-but-never-read binding leaves the plugin REVIEW; an
 * augmented assignment still reads). A discarded value — a bare
 * statement, `void`/`typeof`/`!`, an if/ternary test, a non-final
 * sequence element, a discarded logical operand — credits nothing
 * beyond the file edge. A named-only module required inline keeps
 * its named exports REVIEW, matching the const-binding model: the
 * binding is the default export, not the namespace.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'require-entries');

const CLEAN = { total: 0, grades: {} };
const CONTROL = { total: 4, grades: { SAFE: 2, REVIEW: 2 } };
const EXTRA = { total: 1, grades: { REVIEW: 1 } };
const CFG = ['postcss.config.js', 'src/index.js'];
const MAIN = ['src/index.js'];

const PACKAGES = {
  'a-unreferenced': { ...CONTROL, entries: MAIN },
  'b-esm-default-import': { ...CLEAN, entries: CFG },
  'c-inline-array': { ...CLEAN, entries: CFG },
  'd-const-used': { ...CLEAN, entries: CFG },
  'e-const-unused': {
    total: 3, grades: { REVIEW: 2, SAFE: 1 }, entries: CFG,
  },
  'f-require-call': { ...CLEAN, entries: CFG },
  'g-member-named': { ...CLEAN, entries: CFG },
  'h-destructure': { ...CLEAN, entries: CFG },
  'i-side-effect': { total: 2, grades: { REVIEW: 2 }, entries: CFG },
  'j-normal-const': { ...CLEAN, entries: MAIN },
  'k-normal-inline-call': { ...CLEAN, entries: MAIN },
  'l-cjs-const': { ...CLEAN, entries: CFG },
  'm-cjs-inline': { ...CLEAN, entries: CFG },
  'n-assign-used': { ...CLEAN, entries: CFG },
  'o-member-default': { ...CLEAN, entries: CFG },
  'p-ternary-inline': { ...CLEAN, entries: CFG },
  'q-dead-file': {
    total: 5, grades: { SAFE: 3, REVIEW: 2 }, entries: MAIN,
  },
  'r-return-used': { ...CLEAN, entries: CFG },
  's-array-literal': { ...CLEAN, entries: CFG },
  't-normal-dead-fn': {
    total: 3, grades: { REVIEW: 2, SAFE: 1 }, entries: MAIN,
  },
  'u-comment-control': { ...CONTROL, entries: CFG },
  'v-named-only-inline': { total: 3, grades: { REVIEW: 3 }, entries: CFG },
  'w-assign-unused': {
    total: 4, grades: { REVIEW: 3, KEEP: 1 }, entries: CFG,
  },
  'x-declarator-ternary-used': { ...EXTRA, entries: CFG },
  'y-declarator-ternary-unused': {
    total: 4, grades: { REVIEW: 3, SAFE: 1 }, entries: CFG,
  },
  'z-template-literal': { ...EXTRA, entries: CFG },
  'za-module-exports-require': { ...EXTRA, entries: CFG },
  'zb-exports-prop-require': { ...EXTRA, entries: CFG },
  'zc-spread': { ...CLEAN, entries: CFG },
  'zd-void': { total: 3, grades: { REVIEW: 3 }, entries: CFG },
  'ze-if-test': { total: 3, grades: { REVIEW: 3 }, entries: CFG },
  'zf-computed-string-member': { ...EXTRA, entries: CFG },
  'zg-optional-member': { ...EXTRA, entries: CFG },
  'zh-destructure-assign': { ...EXTRA, entries: CFG },
  'zi-new-require': { ...EXTRA, entries: CFG },
  'zj-const-member-default': { ...EXTRA, entries: CFG },
  'zk-computed-key': { ...CLEAN, entries: CFG },
  'zl-rest-destructure': { ...CLEAN, entries: CFG },
  'zm-assignment-escapes': {
    total: 1, grades: { KEEP: 1 }, entries: CFG,
  },
  'zn-sequence-discarded': {
    total: 2, grades: { REVIEW: 2 }, entries: CFG,
  },
  'zo-logical-discarded': {
    total: 2, grades: { REVIEW: 2 }, entries: CFG,
  },
  'zp-logical-value': { ...CLEAN, entries: CFG },
  'zq-dynamic-template': { ...EXTRA, entries: CFG },
  // The unreferenced plugin control (4) plus the write-only
  // variable: a plain assignment target is not a read.
  'zr-plain-assign-unused-var': {
    total: 5, grades: { SAFE: 3, REVIEW: 2 }, entries: MAIN,
  },
  // An augmented assignment reads its target, so `total` is used
  // and only the unreferenced plugin control remains.
  'zs-augmented-assign-var': { ...CONTROL, entries: MAIN },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`require-entries ${pkg}: require() credits by value flow`, () => {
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

test('require-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});
