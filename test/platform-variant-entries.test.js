'use strict';

/**
 * Platform-variant and native-implementation modules: an import
 * of './Button' loads Button.ios.js / Button.android.js /
 * Button.native.js / Button.web.js on the matching platform
 * (Metro / Expo), and a Platform.native.js beside Platform.java
 * is the J2CL/GWT native implementation of that class. Neither
 * is named by an import, so both graded file SAFE while live —
 * found on the 2026-12-30 bench re-run, where guava's two
 * guava-gwt Platform.native.js files were the only false SAFE
 * findings in the remaining corpus. A variant nobody imports
 * the base name of, with no JVM sibling, stays SAFE, and a
 * dead export inside a live variant stays SAFE.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'platform-variant-entries');

// total findings and their grades; the variant file itself must
// carry no SAFE finding in the registering packages.
const PACKAGES = {
  'a-j2cl-java': { total: 2, grades: { REVIEW: 2 } },
  'b-rn-native': { total: 0, grades: {} },
  'c-rn-ios': { total: 0, grades: {} },
  'd-android-only': { total: 0, grades: {} },
  'e-web': { total: 0, grades: {} },
  'f-orphan-native': { total: 2, grades: { SAFE: 2 } },
  'g-j2cl-ts': { total: 2, grades: { REVIEW: 2 } },
  'h-kotlin-native': { total: 1, grades: { REVIEW: 1 } },
  'i-explicit': { total: 0, grades: {} },
  'j-orphan-ios': { total: 2, grades: { SAFE: 2 } },
  'k-entry-variant': { total: 0, grades: {} },
  'l-index-variant': { total: 0, grades: {} },
  'm-dir-variant': { total: 0, grades: {} },
  'n-windows-macos': { total: 0, grades: {} },
  'o-named-import': { total: 2, grades: { SAFE: 2 } },
  'p-dead-importer': { total: 5, grades: { SAFE: 5 } },
  // The namespace escapes into console.log, so the dynamic
  // import credits the default export of the base and variant.
  'q-dynamic-import': { total: 0, grades: {} },
  'r-variant-only-index': { total: 0, grades: {} },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`platform-variant-entries ${pkg}`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
  });
}

test('platform-variant-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});
