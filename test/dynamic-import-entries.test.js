'use strict';

/**
 * Dynamic import() credit by value flow: an import() value is a
 * promise of the module namespace, and what it credits depends on
 * where that value goes — the same question require() credit
 * answers. Measured first on a 42-package probe plus 24 more
 * shapes: `(await import('./x')).default` in a config, a `.then`
 * callback reading `m.default`, a namespace binding read as
 * `ns.default()` and a static `import * as ns` all credited the
 * default export through the graph's member channel but left its
 * callees cascading REVIEW, because no local carried the use into
 * the conduit; a namespace or promise escaping as a value (a
 * returned namespace, a `lazy(() => import('./x'))` loader, a
 * spread) credited nothing at all.
 *
 * A member read on the namespace now credits that member through
 * a synthetic local positioned at the read, a destructure binds
 * its names, a namespace/promise binding (and its aliases) is
 * scanned for its uses, a `.then` callback parameter is the
 * namespace, and an escaping namespace/promise credits every
 * export because the consumer may read any of them. A discarded
 * promise/namespace (bare statement, `void`, an if test, a
 * `.catch`-only chain, a `.then` callback that never reads its
 * parameter, `.then(null, onError)`) credits nothing beyond the
 * file edge, and a member read on the promise itself
 * (`import('./x').default`, which is undefined) earns no conduit
 * credit — the graph's member channel still credits the export
 * there, a pre-existing over-credit that only hides a REVIEW.
 * The plugin in every package exports a default that calls a
 * helper plus an `extra` export, so a member credit for the
 * default leaves exactly the `extra` REVIEW, and a credit for
 * every export leaves nothing.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'dynamic-import-entries');

const CLEAN = { total: 0, grades: {} };
// Only the uncredited `extra` export remains.
const EXTRA = { total: 1, grades: { REVIEW: 1 } };
// Plugin, extra and the helper all stay REVIEW: nothing credited.
const NONE = { total: 3, grades: { REVIEW: 3 } };
// The named member is credited; the default and its helper remain.
const NAMED = { total: 2, grades: { REVIEW: 2 } };
const CFG = ['postcss.config.js', 'src/index.js'];
const MAIN = ['src/index.js'];

const PACKAGES = {
  'a-unreferenced': {
    total: 5, grades: { SAFE: 2, REVIEW: 3 }, entries: MAIN,
  },
  'b-static-default': { ...EXTRA, entries: MAIN },
  'c-await-member-default': { ...EXTRA, entries: MAIN },
  'd-await-member-extra': { ...NAMED, entries: MAIN },
  'e-await-member-default-call': { ...EXTRA, entries: MAIN },
  'f-namespace-used': { ...EXTRA, entries: MAIN },
  'g-namespace-unused': { total: 4, grades: { REVIEW: 4 }, entries: MAIN },
  'h-destructure-default-used': { ...EXTRA, entries: MAIN },
  'i-destructure-default-unused': {
    total: 3, grades: { REVIEW: 2, SAFE: 1 }, entries: MAIN,
  },
  'j-bare-import': { ...NONE, entries: MAIN },
  'k-bare-await': { ...NONE, entries: MAIN },
  'l-then-member': { ...EXTRA, entries: MAIN },
  'm-then-destructure-param': { ...EXTRA, entries: MAIN },
  'n-then-param-unused': { ...NONE, entries: MAIN },
  'o-const-member-used': { ...EXTRA, entries: MAIN },
  'p-const-member-unused': {
    total: 3, grades: { REVIEW: 2, SAFE: 1 }, entries: MAIN,
  },
  'q-assign-member-used': { ...EXTRA, entries: MAIN },
  'r-spread-namespace': { ...CLEAN, entries: MAIN },
  's-computed-member': { ...CLEAN, entries: MAIN },
  't-namespace-escapes': { ...CLEAN, entries: MAIN },
  'u-promise-escapes': { ...CLEAN, entries: MAIN },
  'v-lazy-loader': { ...CLEAN, entries: MAIN },
  'w-promise-all': { ...EXTRA, entries: MAIN },
  'x-void-import': { ...NONE, entries: MAIN },
  'y-if-test': { ...NONE, entries: MAIN },
  'z-optional-member': { ...EXTRA, entries: MAIN },
  'aa-ternary-member': { ...EXTRA, entries: MAIN },
  'ab-logical-member': { ...EXTRA, entries: MAIN },
  'ac-dead-function': { total: 4, grades: { REVIEW: 4 }, entries: MAIN },
  'ad-dead-file': {
    total: 7, grades: { REVIEW: 4, SAFE: 3 }, entries: MAIN,
  },
  'ae-then-assign': { ...EXTRA, entries: MAIN },
  // A returned catch result is the namespace or the fallback, so
  // it escapes like a returned promise.
  'af-catch-return': { ...CLEAN, entries: MAIN },
  'ag-config-await-member': { ...EXTRA, entries: CFG },
  'ah-promise-binding-then': { ...EXTRA, entries: MAIN },
  'ai-promise-binding-unused': { total: 4, grades: { REVIEW: 4 }, entries: MAIN },
  'aj-exported-loader': { ...CLEAN, entries: MAIN },
  // Member channel credits the export, no conduit credit: the
  // helper still cascades (see the header note).
  'ak-member-on-promise': { ...NAMED, entries: MAIN },
  'al-destructure-assign': { ...EXTRA, entries: MAIN },
  'am-array-namespace': { ...CLEAN, entries: MAIN },
  'an-generic-loader': { ...CLEAN, entries: MAIN },
  'ao-then-named-member': { ...NAMED, entries: MAIN },
  // The callback reads the member; that the assigned result is
  // never read is not tracked, so only `extra` and the unused
  // variable remain.
  'ap-await-then-chain-unused': { total: 2, grades: { REVIEW: 2 }, entries: MAIN },
  'ba-static-ns-default': { ...CLEAN, entries: MAIN },
  // A namespace binding credits every export at file level, so
  // only the default's helper cascades when `extra` is the member
  // actually read.
  'bb-static-ns-extra': { ...EXTRA, entries: MAIN },
  'bc-static-ns-unused': { ...NONE, entries: MAIN },
  'bd-ns-alias': { ...EXTRA, entries: MAIN },
  'be-promise-alias-then': { ...EXTRA, entries: MAIN },
  'bf-await-promise-member': { ...EXTRA, entries: MAIN },
  'bg-await-promise-ns': { ...EXTRA, entries: MAIN },
  'bh-catch-then': { ...EXTRA, entries: MAIN },
  'bi-catch-discarded': { ...NONE, entries: MAIN },
  'bj-then-handler-name': { ...CLEAN, entries: MAIN },
  'bk-then-null': { ...NONE, entries: MAIN },
  'bl-ns-escape-arg': { ...CLEAN, entries: MAIN },
  'bm-ns-destructure-assign': { ...EXTRA, entries: MAIN },
  // The loader arrow runs when the component renders; that the
  // component itself is unused is the variable finding, and the
  // plugin stays credited.
  'bn-lazy-unused': { ...EXTRA, entries: MAIN },
  'bo-dead-fn-then': { total: 4, grades: { REVIEW: 4 }, entries: MAIN },
  'bp-then-rest-param': { ...CLEAN, entries: MAIN },
  'bq-ns-computed': { ...CLEAN, entries: MAIN },
  'br-promise-escape-arg': { ...CLEAN, entries: MAIN },
  'bt-discarded-member': { ...NAMED, entries: MAIN },
  'bu-ns-spread': { ...CLEAN, entries: MAIN },
  'bv-exported-ns': { ...EXTRA, entries: MAIN },
  'bw-then-async-callback': { ...EXTRA, entries: MAIN },
  'bx-finally-then': { ...EXTRA, entries: MAIN },
  'bz-static-ns-destructure': { ...CLEAN, entries: MAIN },
  'ca-promise-all-destructure-object': { ...EXTRA, entries: MAIN },
  'cb-promise-race-member': { ...EXTRA, entries: MAIN },
  'cc-promise-all-then': { ...EXTRA, entries: MAIN },
  'cd-promise-all-binding': { ...EXTRA, entries: MAIN },
  'ce-namespace-array-index': { ...EXTRA, entries: MAIN },
  'cf-promise-all-second': { ...EXTRA, entries: MAIN },
  'cg-promise-all-unused': { total: 4, grades: { REVIEW: 4 }, entries: MAIN },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`dynamic-import-entries ${pkg}: import() credits by value flow`, () => {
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

test('dynamic-import-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});
