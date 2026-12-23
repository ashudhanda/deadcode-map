'use strict';

/**
 * Checked-in OSGi Declarative Services descriptors.
 * The @Component annotation form registers through the
 * descriptor the build generates; a hand-written or
 * Eclipse PDE descriptor checked into the repo names its
 * implementation class only in XML, and the Service
 * Component Runtime reads it only when the bundle
 * manifest's Service-Component header lists the shipped
 * descriptor path (wildcards in the last segment). A
 * descriptor no header names is never read, and a header
 * naming a path the build does not ship reads nothing.
 *
 * Measured first on
 * hidden_files/osgi-descriptor-2026-12-23/ (21 packages
 * at HEAD ca0af83): every header+descriptor shape
 * reported the 8-finding descriptor-only shape (the
 * descriptor's string mention keeps the helper live, but
 * the component class and its public methods graded
 * REVIEW with no entry evidence), the bnd class-name
 * instruction the 11-finding control, 0 false SAFE.
 *
 * Shipped descriptors collect from the effective Maven /
 * Gradle resource roots (targetPath landing rule on the
 * Maven side), the module-root OSGI-INF shape, the
 * no-build src/main/resources shape, and an assembly
 * descriptor shipping the XML. Headers collect from the
 * shipped MANIFEST.MF on the same surfaces, a pom
 * <Service-Component> instruction, a bnd.bnd instruction,
 * and a Gradle manifest attribute / bnd instruction.
 * Matching is per module. An instruction clause naming a
 * class declares that component directly (bnd syntax);
 * a manifest clause is a path. The implementation class
 * must be concrete and public (nested only static /
 * non-inner) and provide any <provide> interface;
 * enabled=false still registers. The descriptor's
 * lifecycle / reference members (activate / deactivate /
 * modified, reference bind / unbind / updated / field,
 * private included) are framework-invoked. The web
 * analyzer registers no DS descriptors (pinned in
 * test/web-batch15.test.js, not ported — web work is
 * deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');
const {
  osgiComponentDescriptors, serviceComponentClauses, serviceComponentMatches,
} = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'osgi-descriptor-entries');

const REG = { total: 7, grades: { REVIEW: 4, SAFE: 3 }, entry: /OSGi Declarative Services component/ };
const CONTROL = { total: 8, grades: { REVIEW: 5, SAFE: 3 }, control: true };

const PACKAGES = {
  'a-control': { total: 11, grades: { REVIEW: 8, SAFE: 3 }, control: true },
  'b-maven-header': { ...REG },
  'c-no-header': { ...CONTROL },
  'd-header-wildcard': { ...REG },
  'e-header-other': { ...CONTROL },
  'f-eclipse-root': { ...REG },
  'g-pom-instruction': { ...REG },
  'h-bnd': { ...REG },
  'i-gradle-attr': { ...REG },
  'j-docs': { ...CONTROL },
  'k-lifecycle': {
    ...REG,
    members: ['start', 'stop', 'changed', 'bindApi', 'unbindApi', 'updatedApi', 'api'],
  },
  'l-enabled-false': { ...REG },
  'm-bnd-classname': { ...REG },
  'o-test-resources': { ...CONTROL },
  'p-replaced-root': { ...CONTROL },
  'r-multi': { total: 6, grades: { REVIEW: 3, SAFE: 3 }, entry: REG.entry, multi: true },
  's-unprovided': { total: 9, grades: { REVIEW: 6, SAFE: 3 }, control: true },
  't-abstract': { ...CONTROL },
  'u-header-list': { ...REG },
  'v-gradle-bnd': { ...REG },
  'w-assembly': { ...REG },
  'x-custom-path': { ...REG },
  'y-manifest-continuation': { ...REG },
  'z-package-private': { ...CONTROL },
  'za-kotlin': { ...REG, kotlin: true },
  'zb-nested': { total: 8, grades: { REVIEW: 5, SAFE: 3 }, entry: REG.entry, nested: true },
  'zc-targetpath': { ...REG },
};

function symbolFinding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`osgi-descriptor-entries ${pkg}: registration follows the header`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const providerFile = spec.kotlin
      ? 'src/main/kotlin/com/example/Provider.kt'
      : spec.nested
        ? 'src/main/java/com/example/Outer.java'
        : 'src/main/java/com/example/Provider.java';
    const providerEntries = [...result.discovery.entries.entries()]
      .filter(([f]) => f.endsWith(spec.kotlin ? 'Provider.kt' : spec.nested ? 'Outer.java' : 'Provider.java'))
      .map(([, reason]) => reason);
    if (spec.entry) {
      assert.ok(providerEntries.some((r) => spec.entry.test(r)),
        `${pkg}: Provider must register, got ${providerEntries.join(' | ') || '(none)'}`);
      if (!spec.nested) {
        assert.equal(symbolFinding(result.findings, providerFile, 'Provider'), undefined,
          `${pkg}: the runtime instantiates the component by name — never a class finding`);
      }
      assert.equal(symbolFinding(result.findings, 'src/main/java/com/example/Helper.java', 'help'), undefined,
        `${pkg}: what the component's methods call stays live`);
      for (const member of spec.members || []) {
        assert.equal(symbolFinding(result.findings, providerFile, member), undefined,
          `${pkg}: the descriptor ${member} member is framework-invoked — never a finding`);
      }
      if (spec.multi) {
        assert.equal(symbolFinding(result.findings, 'src/main/java/com/example/Dead.java', 'Dead'), undefined,
          `${pkg}: the second component in the descriptor registers too`);
      }
    }
    if (spec.control) {
      assert.deepEqual(providerEntries, [], `${pkg}: nothing registers Provider`);
      const provider = symbolFinding(result.findings, providerFile, 'Provider');
      assert.ok(provider && provider.grade === 'REVIEW',
        `${pkg}: the unregistered component class stays REVIEW`);
    }
  });
}

test('osgi descriptor parsing: components, members, services', () => {
  const [c] = osgiComponentDescriptors(`<scr:component activate="start">
    <implementation class="com.example.Provider"/>
    <service><provide interface="com.example.Api"/></service>
    <reference name="api" bind="bindApi" field="api"/>
  </scr:component>`);
  assert.equal(c.impl, 'com.example.Provider');
  assert.deepEqual(c.members, ['start', 'bindApi', 'api']);
  assert.deepEqual(c.services, ['com.example.Api']);
  assert.deepEqual(osgiComponentDescriptors('<web-app><servlet/></web-app>'), []);
  assert.deepEqual(osgiComponentDescriptors('<!-- <component><implementation class="x.Y"/></component> -->'), []);
});

test('service-component clauses and matching', () => {
  assert.deepEqual(
    serviceComponentClauses('OSGI-INF/a.xml, OSGI-INF/*.xml').map((c) => c.name),
    ['OSGI-INF/a.xml', 'OSGI-INF/*.xml']);
  const [clause] = serviceComponentClauses('com.example.Provider;activate:=start;implementation:=com.example.Impl');
  assert.equal(clause.name, 'com.example.Provider');
  assert.equal(clause.implementation, 'com.example.Impl');
  assert.deepEqual(clause.members, ['start']);
  assert.equal(serviceComponentMatches('OSGI-INF/*.xml', 'OSGI-INF/comp.xml'), true);
  assert.equal(serviceComponentMatches('OSGI-INF/*.xml', 'OSGI-INF/sub/comp.xml'), false);
  assert.equal(serviceComponentMatches('/OSGI-INF/comp.xml', 'OSGI-INF/comp.xml'), true);
  assert.equal(serviceComponentMatches('OSGI-INF/other.xml', 'OSGI-INF/comp.xml'), false);
});
