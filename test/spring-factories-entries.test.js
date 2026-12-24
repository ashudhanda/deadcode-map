'use strict';

/**
 * Spring factories registration. A shipped
 * META-INF/spring.factories is the reflective registry
 * Spring Boot and Spring Framework read from the jar:
 * EnvironmentPostProcessor, ApplicationListener,
 * ApplicationContextInitializer, FailureAnalyzer,
 * SpringApplicationRunListener,
 * BootstrapRegistryInitializer and
 * AutoConfigurationImportFilter are still loaded from it
 * (the Boot docs require the file for the first kinds),
 * and libraries define their own keys the same way, so
 * every key's comma-separated class list names classes
 * nothing in code references. A shipped file registers
 * each named class main-class-shaped (class finding
 * suppressed, non-private methods cascade roots, dead
 * private methods still SAFE) and its non-private method
 * parameters are framework contract, never
 * unused-parameter findings. The same shipped surfaces
 * as the AutoConfiguration.imports reader carry it:
 * effective Maven/Gradle resource roots (targetPath
 * landing on the Maven side), module-root META-INF,
 * no-build src/main/resources, a war's WEB-INF/classes
 * classpath, and assembly descriptors shipping it to
 * META-INF. Properties syntax is honored: '#'/'!'
 * comments, '=' or ':' separators, backslash line
 * continuations, nested classes with '$'.
 *
 * The one dead key is the legacy
 * org.springframework.boot.autoconfigure.EnableAutoConfiguration:
 * Boot 2.7 moved auto-configuration to the imports file
 * and Boot 3 removed the factories key, so a class named
 * only there registers nothing (o-legacy-key) — a Boot
 * 2.x-only starter stays a false REVIEW rather than
 * hiding a class current Boot never loads. Unshipped
 * copies (docs, test resources, a replaced or excluded
 * resource root, a targetPath landing elsewhere)
 * register nothing.
 *
 * Measured first on the spring-autoconfig probe
 * (hidden_files/spring-autoconfig-measure-2026-12-24/,
 * g/h packages): the file was completely unread, shipped
 * and absent shapes identical at 10 findings, the
 * interface-method parameters REVIEW, 0 false SAFE. The
 * web analyzer registers no factories classes (pinned in
 * test/web-batch15.test.js, not ported — web work is
 * deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'spring-factories-entries');

const LIB = 'com/example/MyEnvPostProcessor.java';
// Named by a shipped spring.factories: the class finding
// is suppressed, the interface method and the unused
// public method grade REVIEW, its parameters are
// framework contract, Helper is live through the cascade
// and only the two dead private methods are SAFE.
const REGISTERED = { total: 4, grades: { REVIEW: 2, SAFE: 2 }, registered: true };
// No shipped registration and no build file: the class,
// its methods and both parameters grade REVIEW and
// Helper cascades behind it.
const UNREGISTERED = {
  total: 9, grades: { REVIEW: 7, SAFE: 2 }, registered: false,
};
// A Maven/Gradle module whose build ships nothing from
// the file's location: the string mention keeps Helper
// live, but nothing registers.
const UNSHIPPED_BUILD = {
  total: 7, grades: { REVIEW: 5, SAFE: 2 }, registered: false,
};
const PACKAGES = {
  'a-no-file': { ...UNREGISTERED },
  'b-no-build': { ...REGISTERED },
  'c-maven': { ...REGISTERED },
  'd-maven-replaced-root': { ...UNSHIPPED_BUILD },
  'e-maven-custom-root': { ...REGISTERED },
  'f-maven-targetpath': { ...REGISTERED },
  'g-maven-targetpath-off': { ...UNSHIPPED_BUILD },
  'h-maven-excluded': { ...UNSHIPPED_BUILD },
  'i-gradle': { ...REGISTERED },
  'j-gradle-replaced-root': { ...UNSHIPPED_BUILD },
  'k-gradle-custom-root': { ...REGISTERED },
  'l-module-root': { ...REGISTERED },
  'm-docs': { ...UNREGISTERED },
  'n-test-resources': { ...UNREGISTERED },
  // The legacy auto-configuration key alone registers
  // nothing on current Boot.
  'o-legacy-key': { ...UNREGISTERED },
  // A live key beside the dead one still registers.
  'p-legacy-plus-live': { ...REGISTERED },
  'q-continuation-list': { ...REGISTERED },
  'r-colon-separator': { ...REGISTERED },
  // A library's own key is read the same way.
  's-custom-key': { ...REGISTERED },
  't-assembly-file': { ...REGISTERED },
  'u-assembly-fileset': { ...REGISTERED },
  'v-war-webinf-classes': { ...REGISTERED },
  // A nested class named with '$' resolves to the outer
  // file; the outer class's own members still grade.
  'w-nested': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: 'com/example/Outer.java',
  },
  'x-kotlin': {
    ...REGISTERED, libFile: 'com/example/MyEnvPostProcessor.kt',
  },
  // Only the module shipping the file registers; the
  // sibling's same-named class stays unregistered.
  'y-sibling-modules': {
    total: 15, grades: { REVIEW: 11, SAFE: 4 },
    registered: true, libFile: 'one/src/main/java/com/example/MyEnvPostProcessor.java',
    siblingUnregistered: 'two/src/main/java/com/example/MyEnvPostProcessor.java',
  },
  'z-listener': {
    ...REGISTERED, libFile: 'com/example/MyListener.java',
  },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`spring-factories-entries ${pkg}: shipped spring.factories registers the named class`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const libEntry = [...result.discovery.entries.entries()]
      .find(([f]) => f.endsWith(spec.libFile || LIB));
    assert.equal(Boolean(libEntry), spec.registered,
      `${pkg}: named class ${spec.registered ? 'registers' : 'registers nothing'}`);
    if (spec.registered) {
      assert.match(libEntry[1], /spring\.factories/,
        `${pkg}: entry reason names the factories file`);
    }
    if (spec.siblingUnregistered) {
      const sibling = [...result.discovery.entries.keys()]
        .find((f) => f.endsWith(spec.siblingUnregistered));
      assert.equal(sibling, undefined,
        `${pkg}: the sibling module's class registers nothing`);
    }
  });
}
