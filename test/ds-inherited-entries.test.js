'use strict';

/**
 * DS companion/lifecycle members inherited from a
 * superclass. A name the descriptor or a reference
 * declares (activate/deactivate/modified, the derived or
 * explicit bind/unbind/updated companions, a reference
 * field) is looked up by the runtime on the component
 * instance, so the search walks the superclass chain
 * under the DS accessibility table: public and protected
 * members are invoked from any superclass, a
 * package-private member only from a superclass in the
 * component's own package, and a private member only in
 * the implementation class itself. The nearest level
 * declaring an accessible member wins; a private
 * declaration in a nearer superclass does not shadow an
 * accessible one above it. A public interface default
 * method is an inherited member the same way.
 *
 * Annotations on superclass members are the opposite
 * case: bnd does not inspect superclasses by default
 * (-dsannotations-options: inherit opts in, unread), so
 * an @Activate or @Reference in a base class registers
 * nothing (j/k controls).
 *
 * Measured first on
 * hidden_files/ds-inherited-2026-12-23/ (18 packages at
 * HEAD cce67ac): every inherited companion/lifecycle
 * member graded REVIEW with its parameter, 0 false SAFE.
 * Java method/field definitions record protectedMember
 * (cache v31) — visibility folds protected into
 * 'package', which cannot express the accessibility
 * table. The web analyzer registers no DS components
 * (pinned in test/web-batch15.test.js, not ported — web
 * work is deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'ds-inherited-entries');

// gone: [file suffix, symbol] pairs that must not be
// findings. kept: pairs that must still grade REVIEW
// (or keptGrade).
const CLEAN = { total: 7, grades: { REVIEW: 5, SAFE: 2 } };
const BASE = 'com/example/Base.java';
const OTHER_BASE = 'com/other/Base.java';
const PACKAGES = {
  'a-control': { ...CLEAN, gone: [['Provider.java', 'bindApi']] },
  'b-osgi-protected-base': {
    ...CLEAN, gone: [[BASE, 'unbindApi'], [BASE, 'updatedApi']],
  },
  'c-osgi-private-base': {
    total: 11, grades: { REVIEW: 7, SAFE: 4 },
    kept: [[BASE, 'unbindApi'], [BASE, 'updatedApi']], keptGrade: 'SAFE',
  },
  'd-osgi-package-base': {
    ...CLEAN, gone: [[BASE, 'unbindApi'], [BASE, 'updatedApi']],
  },
  'e-osgi-package-other-pkg': {
    total: 11, grades: { REVIEW: 9, SAFE: 2 },
    kept: [[OTHER_BASE, 'unbindApi'], [OTHER_BASE, 'updatedApi']],
  },
  'f-osgi-protected-other-pkg': {
    ...CLEAN, gone: [[OTHER_BASE, 'unbindApi'], [OTHER_BASE, 'updatedApi']],
  },
  'g-grandparent': {
    ...CLEAN, gone: [[BASE, 'unbindApi'], [BASE, 'updatedApi']],
  },
  'h-felix-explicit-base': {
    ...CLEAN, gone: [[BASE, 'gotApi'], [BASE, 'lostApi']],
  },
  'i-descriptor-base': {
    total: 7, grades: { REVIEW: 4, SAFE: 3 },
    gone: [[BASE, 'start'], [BASE, 'gotApi'], [BASE, 'lostApi']],
  },
  'j-activate-annotated-base': {
    total: 10, grades: { REVIEW: 8, SAFE: 2 },
    kept: [[BASE, 'start']],
  },
  'k-reference-annotated-base': {
    total: 13, grades: { REVIEW: 11, SAFE: 2 },
    kept: [[BASE, 'bindApi'], [BASE, 'unbindApi']],
  },
  'l-unrelated': {
    total: 12, grades: { REVIEW: 10, SAFE: 2 },
    kept: [['Other.java', 'unbindApi'], ['Other.java', 'updatedApi']],
  },
  'm-kotlin-protected-base': {
    ...CLEAN, gone: [['Base.kt', 'unbindApi'], ['Base.kt', 'updatedApi']],
  },
  'n-shadowed': {
    total: 9, grades: { REVIEW: 7, SAFE: 2 },
    gone: [['Provider.java', 'unbindApi'], [BASE, 'updatedApi']],
    kept: [[BASE, 'unbindApi']],
  },
  'o-descriptor-field-base': {
    total: 10, grades: { REVIEW: 7, SAFE: 3 },
    gone: [[BASE, 'apiField']], noHelp: true, // a field calls nothing
    kept: [[BASE, 'hiddenField']],
  },
  'p-descriptor-private-base': {
    total: 9, grades: { REVIEW: 6, SAFE: 3 },
    kept: [[BASE, 'start']], // descriptor string mention floors it at REVIEW
  },
  'q-felix-field-base': {
    ...CLEAN, gone: [[BASE, 'bindApi'], [BASE, 'unbindApi']],
  },
  'r-interface-default': {
    ...CLEAN, gone: [['Companions.java', 'unbindApi'], ['Companions.java', 'updatedApi']],
  },
  's-private-shadow-grandparent': {
    total: 9, grades: { REVIEW: 6, SAFE: 3 },
    gone: [[BASE, 'unbindApi'], [BASE, 'updatedApi']],
    kept: [['Mid.java', 'unbindApi']], keptGrade: 'SAFE',
  },
  't-import-shadows-same-package': {
    total: 13, grades: { REVIEW: 11, SAFE: 2 },
    gone: [[OTHER_BASE, 'unbindApi'], [OTHER_BASE, 'updatedApi']],
    kept: [[BASE, 'unbindApi'], [BASE, 'updatedApi']],
  },
  'u-wildcard-base': {
    ...CLEAN, gone: [[OTHER_BASE, 'unbindApi'], [OTHER_BASE, 'updatedApi']],
  },
  'v-cycle': {
    ...CLEAN, gone: [['B.java', 'unbindApi'], ['B.java', 'updatedApi']],
  },
  'w-bnd-instruction-base': {
    total: 7, grades: { REVIEW: 4, SAFE: 3 },
    gone: [[BASE, 'start']],
  },
};

function findingIn(findings, [suffix, symbol]) {
  return findings.find((f) => f.file.endsWith(suffix) && f.symbol === symbol);
}

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`ds-inherited-entries ${pkg}: named members resolve through the hierarchy`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    for (const member of spec.gone || []) {
      assert.equal(findingIn(result.findings, member), undefined,
        `${pkg}: ${member[1]} in ${member[0]} is called by the runtime by name — never a finding`);
    }
    for (const member of spec.kept || []) {
      const finding = findingIn(result.findings, member);
      assert.ok(finding && finding.grade === (spec.keptGrade || 'REVIEW'),
        `${pkg}: ${member[1]} in ${member[0]} is not invoked here and stays ${spec.keptGrade || 'REVIEW'}`);
    }
    if (spec.gone && spec.gone.length && !spec.noHelp) {
      assert.equal(result.findings.find((f) => f.symbol === 'help'), undefined,
        `${pkg}: what the inherited members call stays live`);
    }
  });
}
