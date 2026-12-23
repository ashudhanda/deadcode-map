'use strict';

/**
 * DS reference companion methods. A Declarative Services
 * reference names its bind/unbind/updated event methods
 * without annotating them, and the Service Component
 * Runtime calls them by name: Felix puts @Reference on
 * the class (or inside @References) or a field, with
 * bind=/unbind=/updated= naming the methods and
 * bind<Name>/unbind<Name> as the defaults for the
 * reference name (the field name on a field), unless
 * strategy = LOOKUP, which calls none of them; OSGi puts
 * @Reference on the bind method and derives the
 * unbind/updated names by prefix replacement
 * (bind/set/add -> unbind/unset/remove and updated,
 * otherwise un/updated prefixed), explicit
 * unbind=/updated= overriding and "-" declaring none,
 * while a field or @Component(reference = ...) reference
 * has no defaults but explicit bind=/unbind=/updated=
 * still name event methods; bnd derives or names only
 * the unbind method.
 *
 * Measured first on
 * hidden_files/ds-reference-2026-12-23/ (26 packages at
 * HEAD 39e4f09): every companion graded REVIEW with its
 * unused parameter, default-named ones cascading Helper
 * REVIEW, 0 false SAFE; the Kotlin bind method itself
 * stayed KEEP because Kotlin member definitions recorded
 * no annotationDetails (they do now, cache v30). The
 * companion parameters are the runtime contract (the
 * service instance / properties map), never
 * unused-parameter findings.
 *
 * Controls: lookup strategy (defaults and explicit names
 * alike), unbind = "-", a same-named local annotation, an
 * other-package import, @Reference with no @Component,
 * and a plain OSGi field reference (bindApi is no
 * companion without event names). A companion inherited
 * from a superclass resolves through the hierarchy
 * (ds-inherited-entries); ae's private superclass
 * companions stay findings because DS accessibility
 * permits private only in the implementation class
 * itself. The web
 * analyzer registers no DS companions (pinned in
 * test/web-batch15.test.js, not ported — web work is
 * deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'ds-reference-entries');

// gone: companion symbols that must not be findings.
// kept: symbols that must still grade REVIEW.
const CLEAN = { total: 7, grades: { REVIEW: 5, SAFE: 2 } };
const PACKAGES = {
  'a-control': {
    total: 17, grades: { REVIEW: 11, SAFE: 6 },
    kept: ['gotApi', 'lostApi', 'changedApi'], keptGrade: 'SAFE',
  },
  'b-felix-class-explicit': { ...CLEAN, gone: ['gotApi', 'lostApi', 'changedApi'] },
  'c-felix-references': { ...CLEAN, gone: ['gotApi', 'lostApi', 'changedApi'] },
  'd-felix-class-default': { ...CLEAN, gone: ['bindApi', 'unbindApi'] },
  'e-felix-lookup': {
    total: 13, grades: { REVIEW: 11, SAFE: 2 },
    kept: ['bindApi', 'unbindApi'],
  },
  'f-felix-field-default': { ...CLEAN, gone: ['bindApi', 'unbindApi'] },
  'g-felix-field-explicit': { ...CLEAN, gone: ['gotApi', 'lostApi', 'changedApi'] },
  'h-osgi-method-derived': { ...CLEAN, gone: ['bindApi', 'unbindApi', 'updatedApi'] },
  'i-osgi-method-explicit': {
    total: 11, grades: { REVIEW: 9, SAFE: 2 },
    gone: ['bindApi', 'lostApi', 'changedApi'],
    kept: ['unbindApi', 'updatedApi'],
  },
  'j-osgi-method-dash': {
    total: 11, grades: { REVIEW: 9, SAFE: 2 },
    gone: ['bindApi'],
    kept: ['unbindApi', 'updatedApi'],
  },
  'k-osgi-field-explicit': { ...CLEAN, gone: ['gotApi', 'lostApi', 'changedApi'] },
  'l-osgi-component-reference': { ...CLEAN, gone: ['gotApi', 'lostApi', 'changedApi'] },
  'm-bnd-method-derived': {
    total: 9, grades: { REVIEW: 7, SAFE: 2 },
    gone: ['setApi', 'unsetApi'],
    kept: ['updatedApi'],
  },
  'n-bnd-method-explicit': {
    total: 9, grades: { REVIEW: 7, SAFE: 2 },
    gone: ['setApi', 'lostApi'],
    kept: ['unsetApi'],
  },
  'o-fake-local': {
    total: 11, grades: { REVIEW: 9, SAFE: 2 },
    kept: ['gotApi', 'lostApi'],
  },
  'p-other-package': {
    total: 11, grades: { REVIEW: 9, SAFE: 2 },
    kept: ['gotApi', 'lostApi'],
  },
  'q-no-component': {
    total: 13, grades: { REVIEW: 9, SAFE: 4 },
    kept: ['gotApi', 'lostApi'],
  },
  'r-osgi-set-derived': { ...CLEAN, gone: ['setApi', 'unsetApi', 'updatedApi'] },
  's-osgi-add-derived': { ...CLEAN, gone: ['addApi', 'removeApi', 'updatedApi'] },
  't-osgi-plain-derived': { ...CLEAN, gone: ['gotApi', 'ungotApi', 'updatedgotApi'] },
  'u-felix-no-name': { ...CLEAN, gone: ['gotApi', 'lostApi'] },
  'v-kotlin-derived': { ...CLEAN, gone: ['bindApi', 'unbindApi', 'updatedApi'] },
  'w-felix-wildcard': { ...CLEAN, gone: ['gotApi', 'lostApi'] },
  'x-felix-fq': { ...CLEAN, gone: ['gotApi', 'lostApi'] },
  'y-bare': { ...CLEAN, gone: ['gotApi', 'lostApi'] },
  'z-osgi-field-plain': {
    total: 13, grades: { REVIEW: 11, SAFE: 2 },
    kept: ['bindApi', 'unbindApi'],
  },
  'aa-kotlin-explicit': {
    total: 9, grades: { REVIEW: 7, SAFE: 2 },
    gone: ['bindApi', 'lostApi', 'changedApi'],
    kept: ['unbindApi'],
  },
  'ab-felix-two-references': {
    ...CLEAN, gone: ['gotApi', 'lostApi', 'bindSvc', 'unbindSvc'],
  },
  'ac-osgi-reference-array': {
    ...CLEAN, gone: ['gotApi', 'lostApi', 'gotSvc', 'changedSvc'],
  },
  'ad-felix-lookup-explicit': {
    total: 11, grades: { REVIEW: 9, SAFE: 2 },
    kept: ['gotApi', 'lostApi'],
  },
  'ae-superclass-companion': {
    total: 11, grades: { REVIEW: 7, SAFE: 4 },
    gone: ['bindApi'],
  },
  'af-felix-field-name': {
    total: 9, grades: { REVIEW: 7, SAFE: 2 },
    gone: ['bindSvc', 'unbindSvc'],
    kept: ['bindApi'],
  },
};

function symbolFinding(findings, symbol) {
  return findings.find((f) => /Provider\.(java|kt)$/.test(f.file)
    && f.symbol === symbol);
}

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`ds-reference-entries ${pkg}: companions follow the reference`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    for (const member of spec.gone || []) {
      assert.equal(symbolFinding(result.findings, member), undefined,
        `${pkg}: ${member} is called by the runtime by name — never a finding`);
    }
    for (const member of spec.kept || []) {
      const finding = symbolFinding(result.findings, member);
      assert.ok(finding && finding.grade === (spec.keptGrade || 'REVIEW'),
        `${pkg}: ${member} is no companion here and stays ${spec.keptGrade || 'REVIEW'}`);
    }
    if (spec.gone && spec.gone.length) {
      assert.equal(result.findings.find((f) => f.symbol === 'help'), undefined,
        `${pkg}: what the companions call stays live`);
    }
  });
}
