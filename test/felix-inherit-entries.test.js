'use strict';

/**
 * Felix @Component inheritance defaults and the
 * inherited @Service validity rule. The Felix SCR
 * annotation's inherit attribute defaults to true:
 * a plain @Component subclass inherits the service,
 * property and reference declarations of base classes
 * that themselves carry @Component, and
 * inherit = false opts out. An inherited @Service
 * naming a type the component does not provide puts
 * the same invalid service list in the subclass's
 * descriptor as an own one does, so the component
 * registers nothing; an own or inherited declaration
 * naming a provided type registers, a Spring @Service
 * on the base is another framework's, and a
 * superclass that is not a component ends the walk,
 * so nothing above it is inherited through it.
 *
 * Measured first on
 * hidden_files/felix-inherit-default-2026-12-24/
 * (15 packages at HEAD 6a613b8): a plain subclass
 * graded its base reference members REVIEW like
 * inherit = false (15 findings against the 8-finding
 * inheriting shape), and an inherited unprovided
 * @Service still registered, 0 false SAFE. The web
 * analyzer registers no DS components (pinned in
 * test/web-batch15.test.js, not ported — web work is
 * deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'felix-inherit-entries');

const BASE = 'com/example/Base.java';
const GRAND = 'com/example/Grand.java';
// Inheriting shape: the base reference and its
// companions are framework-invoked, what they call
// stays live, and the unmentioned Other interface is
// the one extra REVIEW over the 7-finding clean shape.
const INHERITS = { total: 8, grades: { REVIEW: 6, SAFE: 2 }, registered: true };
// Registered, but the base reference is not inherited.
const NO_INHERIT = { total: 14, grades: { REVIEW: 12, SAFE: 2 }, registered: true };
// Not registered: the component class itself is a
// framework-name KEEP and the base members grade
// like the own-unprovided-@Service control.
const UNREGISTERED = {
  total: 15, grades: { KEEP: 1, REVIEW: 12, SAFE: 2 }, registered: false,
};
const PACKAGES = {
  'a-plain-inherit': { ...INHERITS, gone: [[BASE, 'api'], [BASE, 'bindApi'], [BASE, 'unbindApi']] },
  'b-inherit-false': {
    total: 15, grades: { REVIEW: 13, SAFE: 2 }, registered: true,
    kept: [[BASE, 'bindApi'], [BASE, 'unbindApi']],
  },
  'c-inherited-service-valid': { ...INHERITS, gone: [[BASE, 'bindApi'], [BASE, 'unbindApi']] },
  'd-inherited-service-unprovided': { ...UNREGISTERED, kept: [[BASE, 'bindApi'], [BASE, 'unbindApi']] },
  'e-unprovided-inherit-false': { ...NO_INHERIT, kept: [[BASE, 'bindApi'], [BASE, 'unbindApi']] },
  'f-own-service-and-inherited-unprovided': {
    total: 7, grades: { REVIEW: 5, SAFE: 2 }, registered: true,
    gone: [[BASE, 'bindApi'], [BASE, 'unbindApi']],
  },
  'g-inherited-service-no-value': { ...INHERITS, gone: [[BASE, 'bindApi'], [BASE, 'unbindApi']] },
  'h-base-service-no-component': { ...NO_INHERIT, kept: [[BASE, 'bindApi'], [BASE, 'unbindApi']] },
  'i-grandparent-service-unprovided': { ...UNREGISTERED, kept: [[GRAND, 'bindApi'], [GRAND, 'unbindApi']] },
  'j-gap-service-unprovided': { ...NO_INHERIT, kept: [[GRAND, 'bindApi'], [GRAND, 'unbindApi']] },
  'k-wildcard-plain': { ...INHERITS, gone: [[BASE, 'bindApi'], [BASE, 'unbindApi']] },
  'l-spring-service-on-base': { ...INHERITS, gone: [[BASE, 'bindApi'], [BASE, 'unbindApi']] },
  'm-inherited-service-multi': {
    total: 7, grades: { REVIEW: 5, SAFE: 2 }, registered: true,
    gone: [[BASE, 'bindApi'], [BASE, 'unbindApi']],
  },
  'n-own-service-unprovided': { ...UNREGISTERED, kept: [[BASE, 'bindApi'], [BASE, 'unbindApi']] },
  'o-explicit-true-unprovided': { ...UNREGISTERED, kept: [[BASE, 'bindApi'], [BASE, 'unbindApi']] },
};

function findingIn(findings, [suffix, symbol]) {
  return findings.find((f) => f.file.endsWith(suffix) && f.symbol === symbol);
}

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`felix-inherit-entries ${pkg}: inherit defaults to true, inherited @Service gates registration`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const providerEntry = [...result.discovery.entries.entries()]
      .find(([f]) => f.endsWith('com/example/Provider.java'));
    assert.equal(Boolean(providerEntry), spec.registered,
      `${pkg}: Provider ${spec.registered ? 'registers' : 'registers nothing'}`);
    for (const member of spec.gone || []) {
      assert.equal(findingIn(result.findings, member), undefined,
        `${pkg}: ${member[1]} in ${member[0]} is inherited by the component — never a finding`);
    }
    for (const member of spec.kept || []) {
      const finding = findingIn(result.findings, member);
      assert.ok(finding && finding.grade === 'REVIEW',
        `${pkg}: ${member[1]} in ${member[0]} is not inherited here and stays REVIEW`);
    }
    if (spec.gone && spec.gone.length) {
      assert.equal(result.findings.find((f) => f.symbol === 'help'), undefined,
        `${pkg}: what the inherited members call stays live`);
    }
  });
}
