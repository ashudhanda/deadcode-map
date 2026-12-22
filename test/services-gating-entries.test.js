'use strict';

/**
 * Batch 148: ServiceLoader cascade seeding gated on shipped
 * services files. Batch 133 seeded the JVM cascade from every
 * META-INF/services path in the scan, matched by simple name:
 * a services file in docs, in a replaced or excluded resource
 * root, or nested under a testservices directory no build
 * adds to the classpath kept its provider's helpers live, and
 * a same-named class in a sibling module seeded too. Batch
 * 142 made shipped-ness computable for the main classpath
 * (effective resource roots register providers as main
 * classes), so the ungated reader is gone and every genuine
 * classpath shape registers in discovery instead:
 *
 * - shipped main: Maven/Gradle effective resource roots
 *   (batch 142), a war's WEB-INF/classes, an assembly
 *   descriptor shipping META-INF/services/<iface>, the
 *   module-root META-INF/services shape (Eclipse/OSGi, the
 *   plain jar shape), and src/main/resources in a module
 *   with neither Maven nor Gradle. The provider is an entry,
 *   its class is never a finding, its dead private methods
 *   still grade SAFE, and what its interface methods call
 *   stays live.
 * - test classpath: Maven <testResources> and Gradle test /
 *   jvmTest source-set resources (defaults, custom srcDirs,
 *   includes/excludes, targetPath), JvmTestSuite,
 *   testFixtures and androidTest default resources
 *   directories, and src/test/resources in a no-build
 *   module. The provider is a test-service class: cascade
 *   root like test code, class finding suppressed, but no
 *   entry and no entry-module signal.
 * - unshipped: docs, replaced/excluded roots, targetPath
 *   landing off the classpath root, nested testservices —
 *   nothing registers and the provider chain cascades
 *   exactly like the no-services control.
 *
 * Measured first on hidden_files/services-gating-2026-12-22/
 * (18 packages at HEAD 5b70169): every services file anywhere
 * reported 8 findings (provider class REVIEW, helper live)
 * against the 11-finding no-services control, and the
 * sibling module's same-named Provider kept its helper live.
 * After: shipped and test packages report 7, unshipped
 * packages match the control at 11, the sibling collision
 * surfaces OtherHelper as cascade REVIEW (8). The web
 * analyzer reads no build files (pinned in
 * test/web-batch15.test.js, not ported — web work is
 * deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');
const { discover } = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'services-gating-entries');
const PROVIDER = 'src/main/java/com/example/Provider.java';

// shipped: Provider registers as an entry with the named
// reason. testSvc: Provider registers as a test-service
// class, no entry. control: nothing registers; the whole
// provider chain cascades like r-no-services-control.
const SHIPPED = { total: 7, grades: { REVIEW: 4, SAFE: 3 }, shipped: true };
const TESTSVC = { total: 7, grades: { REVIEW: 4, SAFE: 3 }, testSvc: true };
const CONTROL = { total: 11, grades: { REVIEW: 8, SAFE: 3 }, control: true };

const PACKAGES = {
  'a-maven-main-services': { ...SHIPPED, reason: /ServiceLoader provider \(META-INF\/services\/com\.example\.Api in src\/main\/resources\)/ },
  'b-maven-docs-services': { ...CONTROL },
  'c-maven-test-services': { ...TESTSVC },
  'd-maven-replaced-resources': { ...CONTROL },
  'e-gradle-excluded-services': { ...CONTROL },
  'f-nobuild-main-resources': { ...SHIPPED, reason: /ServiceLoader provider \(META-INF\/services\/com\.example\.Api in src\/main\/resources\)/ },
  'g-nobuild-module-root': { ...SHIPPED, reason: /ServiceLoader provider \(META-INF\/services\/com\.example\.Api in module root\)/ },
  'h-maven-module-root': { ...SHIPPED, reason: /ServiceLoader provider \(META-INF\/services\/com\.example\.Api in module root\)/ },
  'i-war-webinf-classes': { ...SHIPPED, reason: /ServiceLoader provider \(META-INF\/services\/com\.example\.Api in WEB-INF\/classes of src\/main\/webapp\)/ },
  'k-nested-testservices': { ...CONTROL },
  'l-maven-targetpath-out': { ...CONTROL },
  'm-gradle-test-services': { ...TESTSVC },
  'n-maven-testresources-custom': { ...TESTSVC },
  'o-maven-testresources-replaced': { ...CONTROL },
  'p-gradle-test-custom': { ...TESTSVC },
  'q-gradle-test-replaced': { ...CONTROL },
  'r-no-services-control': { ...CONTROL },
  's-assembly-file': { ...SHIPPED, reason: /ServiceLoader provider \(META-INF\/services\/com\.example\.Api\) via assembly descriptor <file>/ },
  't-assembly-fileset': { ...SHIPPED, reason: /ServiceLoader provider \(META-INF\/services\/com\.example\.Api\) via assembly descriptor <fileSet>/ },
  'u-gradle-suite-resources': { ...TESTSVC },
  'v-kmp-jvmtest': { ...TESTSVC },
  'w-maven-test-excludes': { ...CONTROL },
  'x-gradle-test-exclude': { ...CONTROL },
  'y-nobuild-test-resources': { ...TESTSVC },
  'z-gradle-war-webinf': { ...SHIPPED, reason: /ServiceLoader provider \(META-INF\/services\/com\.example\.Api in WEB-INF\/classes of src\/main\/webapp\)/ },
  'aa-maven-test-targetpath-in': { ...TESTSVC },
  'ab-gradle-testfixtures-resources': { ...TESTSVC },
};

function symbolFinding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`services-gating-entries ${pkg}: seeding follows the classpath`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const discovery = discover(dir, {});
    const providerAbs = path.join(dir, PROVIDER);
    if (spec.shipped) {
      const got = discovery.entries.get(providerAbs);
      assert.ok(got && spec.reason.test(got), `${pkg}: Provider must register as shipped, got ${got}`);
      assert.equal(discovery.testServiceClasses.has(providerAbs), false,
        `${pkg}: a shipped provider is no test-service class`);
    }
    if (spec.testSvc) {
      assert.equal(discovery.entries.has(providerAbs), false,
        `${pkg}: a test-classpath provider ships nothing — no entry`);
      const names = discovery.testServiceClasses.get(providerAbs);
      assert.ok(names && names.has('Provider'), `${pkg}: Provider must register as a test-service class`);
    }
    if (spec.control) {
      assert.equal(discovery.entries.has(providerAbs), false,
        `${pkg}: nothing registers Provider`);
      assert.equal(discovery.testServiceClasses.has(providerAbs), false,
        `${pkg}: nothing registers Provider as a test-service class`);
      const helper = symbolFinding(result.findings, 'src/main/java/com/example/Helper.java', 'help');
      assert.ok(helper && helper.grade === 'REVIEW' && /only used by definitions no live code reaches/.test(helper.reason),
        `${pkg}: the unshipped provider's helper cascades REVIEW`);
      const provider = symbolFinding(result.findings, PROVIDER, 'Provider');
      assert.ok(provider && provider.grade === 'REVIEW',
        `${pkg}: the unshipped provider class stays REVIEW`);
    } else {
      assert.equal(symbolFinding(result.findings, PROVIDER, 'Provider'), undefined,
        `${pkg}: the platform instantiates the provider by name — never a class finding`);
      assert.equal(symbolFinding(result.findings, 'src/main/java/com/example/Helper.java', 'help'), undefined,
        `${pkg}: what the provider's interface method calls stays live`);
      assert.equal(symbolFinding(result.findings, 'src/main/java/com/example/Api.java', 'Api'), undefined,
        `${pkg}: the service interface stays live through the provider`);
      const dead = symbolFinding(result.findings, PROVIDER, 'deadPrivate');
      assert.ok(dead && dead.grade === 'SAFE',
        `${pkg}: provider status keeps the class, never its dead methods`);
    }
  });
}

test('services-gating-entries j-sibling-collision: simple names never seed across modules', () => {
  const dir = path.join(FIXTURE, 'j-sibling-collision');
  const result = scan(dir, { javaSafe: true });
  assert.equal(result.findings.length, 8, 'j total');
  const other = symbolFinding(result.findings, 'b/src/main/java/org/other/OtherHelper.java', 'help');
  assert.ok(other && other.grade === 'REVIEW' && /only used by definitions no live code reaches/.test(other.reason),
    'the sibling module\'s same-named Provider is no provider — its helper cascades');
  assert.equal(symbolFinding(result.findings, 'a/src/main/java/com/example/Helper.java', 'help'), undefined,
    'the shipped provider\'s helper stays live');
});
