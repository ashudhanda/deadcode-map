'use strict';

/**
 * Felix @Component validity attributes and lifecycle
 * method names. Two attributes decide whether a
 * descriptor is generated at all: ds = false generates
 * no Declarative Services descriptor for the component,
 * and componentAbstract = true marks an abstract
 * service description that is not added to the
 * descriptor, only reused through inheritance — on a
 * concrete class both leave nothing for the runtime to
 * activate, so the class registers nothing, while a
 * subclass still inherits its declarations. Only the
 * literal values count; a constant expression is not
 * read, since unregistering a live component is the
 * unsafe direction. The annotation also names the
 * lifecycle methods in its activate / deactivate /
 * modified attributes instead of annotating them, and
 * the runtime calls them by name on the component
 * instance — private included, and through the
 * superclass chain under the DS accessibility table
 * (a private method in a base class stays a finding).
 * The OSGi and bnd annotations have no such elements,
 * so a bare @Component carrying one is Felix's, and an
 * OSGi @Component with an activate attribute names
 * nothing. enabled = false still registers, lifecycle
 * names included.
 *
 * Measured first on
 * hidden_files/felix-validity-2026-12-24/ (21 packages
 * at HEAD 6f409b7): ds = false and
 * componentAbstract = true on a concrete class
 * registered exactly like the plain control, and every
 * named lifecycle method graded REVIEW with its
 * parameter, 0 false SAFE. The web analyzer registers
 * no DS components (pinned in test/web-batch15.test.js,
 * not ported — web work is deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'felix-validity-entries');

const PROVIDER = 'com/example/Provider.java';
const BASE = 'com/example/Base.java';
// Registered, lifecycle methods unnamed: they grade
// REVIEW under the @Component ceiling and what they
// call cascades REVIEW.
const REGISTERED = { total: 14, grades: { REVIEW: 12, SAFE: 2 }, registered: true };
// No descriptor is generated: the class itself is a
// framework-name KEEP and nothing registers.
const UNREGISTERED = {
  total: 15, grades: { KEEP: 1, REVIEW: 12, SAFE: 2 }, registered: false,
};
// Registered with every lifecycle method named: the
// methods and their parameters are never findings and
// what they call stays live.
const LIFECYCLE = {
  total: 7, grades: { REVIEW: 5, SAFE: 2 }, registered: true,
  gone: [[PROVIDER, 'startUp'], [PROVIDER, 'shutDown'], [PROVIDER, 'configChanged']],
};
const PACKAGES = {
  'a-control': { ...REGISTERED, kept: [[PROVIDER, 'startUp']] },
  'b-component-abstract': { ...UNREGISTERED },
  'c-ds-false': { ...UNREGISTERED },
  'd-explicit-registering': { ...REGISTERED },
  'e-lifecycle-names': { ...LIFECYCLE },
  'f-lifecycle-in-base': {
    total: 7, grades: { REVIEW: 5, SAFE: 2 }, registered: true,
    gone: [[BASE, 'startUp']],
  },
  'g-lifecycle-private-in-base': {
    total: 9, grades: { REVIEW: 7, SAFE: 2 }, registered: true,
    kept: [[BASE, 'startUp']],
  },
  'h-lifecycle-ds-false': {
    total: 13, grades: { KEEP: 1, REVIEW: 10, SAFE: 2 }, registered: false,
    kept: [[PROVIDER, 'startUp']],
  },
  'i-fake-local': {
    total: 13, grades: { KEEP: 1, REVIEW: 10, SAFE: 2 }, registered: false,
    kept: [[PROVIDER, 'startUp']],
  },
  'j-osgi-activate-attr': {
    total: 12, grades: { REVIEW: 10, SAFE: 2 }, registered: true,
    kept: [[PROVIDER, 'startUp']],
  },
  'k-bare-felix-attrs': {
    total: 13, grades: { KEEP: 1, REVIEW: 10, SAFE: 2 }, registered: false,
  },
  'l-bare-lifecycle': { ...LIFECYCLE },
  'm-wildcard-ds-false': { ...UNREGISTERED },
  'n-fq-component-abstract': { ...UNREGISTERED },
  // The base generates no descriptor of its own; only
  // the subclass registers, inheriting the base
  // reference declarations.
  'o-abstract-base-subclass': {
    total: 7, grades: { REVIEW: 5, SAFE: 2 }, registered: true,
    baseRegistered: false, gone: [[BASE, 'bindApi'], [BASE, 'unbindApi']],
  },
  'p-ds-false-base-subclass': {
    total: 7, grades: { REVIEW: 5, SAFE: 2 }, registered: true,
    baseRegistered: false, gone: [[BASE, 'bindApi'], [BASE, 'unbindApi']],
  },
  'q-ds-constant': { ...REGISTERED },
  'r-enabled-false-lifecycle': {
    total: 10, grades: { REVIEW: 8, SAFE: 2 }, registered: true,
    gone: [[PROVIDER, 'startUp']],
  },
  's-activate-empty': { ...REGISTERED, kept: [[PROVIDER, 'startUp']] },
  't-kotlin-lifecycle': {
    total: 7, grades: { REVIEW: 5, SAFE: 2 }, registered: true,
    providerFile: 'com/example/Provider.kt',
    gone: [['com/example/Provider.kt', 'startUp']],
  },
  'u-kotlin-ds-false': {
    total: 12, grades: { KEEP: 1, REVIEW: 9, SAFE: 2 }, registered: false,
    providerFile: 'com/example/Provider.kt',
  },
};

function findingIn(findings, [suffix, symbol]) {
  return findings.find((f) => f.file.endsWith(suffix) && f.symbol === symbol);
}

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`felix-validity-entries ${pkg}: ds/componentAbstract gate registration, lifecycle attributes name methods`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const providerEntry = [...result.discovery.entries.entries()]
      .find(([f]) => f.endsWith(spec.providerFile || PROVIDER));
    assert.equal(Boolean(providerEntry), spec.registered,
      `${pkg}: Provider ${spec.registered ? 'registers' : 'registers nothing'}`);
    if (spec.baseRegistered !== undefined) {
      const baseEntry = [...result.discovery.entries.entries()]
        .find(([f]) => f.endsWith(BASE));
      assert.equal(Boolean(baseEntry), spec.baseRegistered,
        `${pkg}: the base generates no descriptor of its own`);
    }
    for (const member of spec.gone || []) {
      assert.equal(findingIn(result.findings, member), undefined,
        `${pkg}: ${member[1]} in ${member[0]} is named by the descriptor — never a finding`);
    }
    for (const member of spec.kept || []) {
      const finding = findingIn(result.findings, member);
      assert.ok(finding && finding.grade === 'REVIEW',
        `${pkg}: ${member[1]} in ${member[0]} is not invoked here and stays REVIEW`);
    }
    if (spec.gone && spec.gone.length) {
      assert.equal(result.findings.find((f) => f.symbol === 'help'), undefined,
        `${pkg}: what the named methods call stays live`);
    }
  });
}
