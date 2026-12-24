'use strict';

/**
 * DS superclass annotations under inheritance.
 * By default bnd does not read @Activate / @Reference
 * declared in a base class, so those members register
 * nothing until the build opts in with
 * -dsannotations-options: inherit (a .bnd file, a pom
 * bundle-plugin instruction, or a Gradle bnd
 * instruction), which makes bnd use the DS annotations
 * in the component's class hierarchy. Felix is the
 * opposite default: @Component's inherit attribute
 * defaults to true, so a plain subclass inherits the
 * reference declarations of base classes that
 * themselves carry @Component, and inherit = false
 * opts out (the Felix default and the inherited
 * @Service validity rule are pinned in
 * test/felix-inherit-entries.test.js). Inherited members are framework-invoked
 * under the DS accessibility table (a private @Activate
 * in a base class stays a finding), and an inherited
 * @Reference names its bind/unbind companions exactly
 * as an own one does.
 *
 * Measured first on
 * hidden_files/ds-inherit-optin-2026-12-24/ (16 packages
 * at HEAD 4b4d1c2): every opt-in shape graded exactly
 * like its no-opt-in control, 0 false SAFE. The web
 * analyzer registers no DS components (pinned in
 * test/web-batch15.test.js, not ported — web work is
 * deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'ds-inherit-optin-entries');

const CLEAN = { total: 7, grades: { REVIEW: 5, SAFE: 2 } };
const BASE = 'com/example/Base.java';
const PACKAGES = {
  'a-bnd-activate': { ...CLEAN, gone: [[BASE, 'start']] },
  'b-bnd-reference': { ...CLEAN, gone: [[BASE, 'bindApi'], [BASE, 'unbindApi']] },
  'c-bnd-no-optin': {
    total: 13, grades: { REVIEW: 11, SAFE: 2 },
    kept: [[BASE, 'bindApi'], [BASE, 'unbindApi']],
  },
  'd-bnd-other-options': {
    total: 13, grades: { REVIEW: 11, SAFE: 2 },
    kept: [[BASE, 'bindApi'], [BASE, 'unbindApi']],
  },
  'e-felix-inherit': {
    ...CLEAN, gone: [[BASE, 'api'], [BASE, 'bindApi'], [BASE, 'unbindApi']],
  },
  'f-felix-plain-inherit': {
    ...CLEAN, gone: [[BASE, 'api'], [BASE, 'bindApi'], [BASE, 'unbindApi']],
  },
  'g-felix-inherit-false': {
    total: 14, grades: { REVIEW: 12, SAFE: 2 },
    kept: [[BASE, 'bindApi'], [BASE, 'unbindApi']],
  },
  'h-felix-base-no-component': {
    total: 14, grades: { REVIEW: 12, SAFE: 2 },
    kept: [[BASE, 'bindApi'], [BASE, 'unbindApi']],
  },
  'i-bnd-pom-instruction': { ...CLEAN, gone: [[BASE, 'start']] },
  'j-bnd-gradle-instruction': { ...CLEAN, gone: [[BASE, 'start']] },
  'k-bnd-private-base': {
    total: 8, grades: { KEEP: 1, REVIEW: 5, SAFE: 2 },
    kept: [[BASE, 'start']], keptGrade: 'KEEP',
  },
  'm-felix-class-reference-base': {
    ...CLEAN, gone: [[BASE, 'gotApi'], [BASE, 'lostApi']],
  },
  'n-bnd-grandparent': { ...CLEAN, gone: [[BASE, 'start']] },
  'o-bnd-fake-annotation-base': {
    total: 11, grades: { REVIEW: 9, SAFE: 2 },
    kept: [[BASE, 'start']],
  },
  'p-bnd-field-reference-base': {
    total: 9, grades: { REVIEW: 7, SAFE: 2 },
    gone: [[BASE, 'api']], noHelp: true, // a field calls nothing
  },
  'q-bnd-continuation': { ...CLEAN, gone: [[BASE, 'start']] },
};

function findingIn(findings, [suffix, symbol]) {
  return findings.find((f) => f.file.endsWith(suffix) && f.symbol === symbol);
}

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`ds-inherit-optin-entries ${pkg}: superclass annotations follow the opt-in`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    for (const member of spec.gone || []) {
      assert.equal(findingIn(result.findings, member), undefined,
        `${pkg}: ${member[1]} in ${member[0]} is inherited by the component — never a finding`);
    }
    for (const member of spec.kept || []) {
      const finding = findingIn(result.findings, member);
      assert.ok(finding && finding.grade === (spec.keptGrade || 'REVIEW'),
        `${pkg}: ${member[1]} in ${member[0]} is not inherited here and stays ${spec.keptGrade || 'REVIEW'}`);
    }
    if (spec.gone && spec.gone.length && !spec.noHelp) {
      assert.equal(result.findings.find((f) => f.symbol === 'help'), undefined,
        `${pkg}: what the inherited members call stays live`);
    }
  });
}
