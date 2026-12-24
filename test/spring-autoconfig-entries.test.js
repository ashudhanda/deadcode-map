'use strict';

/**
 * Spring Boot auto-configuration registration. Boot loads
 * an @AutoConfiguration class only when the published jar
 * names it in
 * META-INF/spring/org.springframework.boot.autoconfigure.AutoConfiguration.imports
 * — one class name per line, '#' comments, nested classes
 * with '$' — and never component-scans it, so by design
 * nothing in code references a starter library's entry
 * class. A shipped imports file registers each named
 * class main-class-shaped (class finding suppressed,
 * non-private methods cascade roots, dead private methods
 * still grade under the stereotype ceiling), on every
 * surface a build ships it from: effective Maven/Gradle
 * resource roots (targetPath landing on the Maven side),
 * module-root META-INF/spring, no-build
 * src/main/resources, a war's WEB-INF/classes classpath,
 * and assembly descriptors shipping it to META-INF/spring.
 * The annotation alone registers nothing — Boot loads
 * only through the file — but @AutoConfiguration and the
 * AutoConfigureBefore/After/Order ordering annotations
 * are container stereotypes, so the class grades KEEP
 * and its private members REVIEW at most, exactly like
 * @Configuration. An unshipped copy (docs, test
 * resources, a replaced or excluded resource root, a
 * targetPath landing elsewhere) registers nothing. A
 * different META-INF/spring/*.imports file registers
 * through the generic ImportCandidates reader (see
 * test/spring-imports-entries.test.js), so the
 * s-other-imports-file package registers too.
 * The companion AutoConfiguration.replacements file
 * registers its replacement class (the old name is only
 * a lookup key) — see
 * test/spring-replacements-entries.test.js.
 *
 * Measured first on
 * hidden_files/spring-autoconfig-measure-2026-12-24/
 * (9 packages): the imports file was completely unread,
 * shipped and unshipped shapes identical, and
 * @AutoConfiguration was missing from frameworks/
 * spring.json, so the class graded REVIEW where the
 * @Configuration twin graded KEEP; 0 false SAFE. The web
 * analyzer registers no auto-configurations (pinned in
 * test/web-batch15.test.js, not ported — web work is
 * deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'spring-autoconfig-entries');

const LIB = 'com/example/LibAutoConfiguration.java';
// Named by a shipped imports file: the class finding is
// suppressed, @Bean stays KEEP, the dead private method
// grades REVIEW under the @AutoConfiguration ceiling and
// only Helper's dead private method is SAFE.
const REGISTERED = { total: 6, grades: { REVIEW: 4, SAFE: 1, KEEP: 1 }, registered: true };
// No shipped registration: the class is a stereotype KEEP
// and nothing registers.
const UNREGISTERED = {
  total: 7, grades: { REVIEW: 4, SAFE: 1, KEEP: 2 }, registered: false,
};
const PACKAGES = {
  'a-autoconfig-no-file': { ...UNREGISTERED },
  'b-imports-no-build': { ...REGISTERED },
  'c-configuration-imports': { ...REGISTERED },
  // The file is the registration; no annotation needed.
  // No stereotype ceiling, so both dead private methods
  // stay SAFE.
  'd-plain-imports': {
    total: 6, grades: { REVIEW: 4, SAFE: 2 }, registered: true,
  },
  'e-imports-in-docs': { ...UNREGISTERED },
  'f-imports-in-test-resources': { ...UNREGISTERED },
  'g-maven-imports': { ...REGISTERED },
  'h-maven-replaced-root': { ...UNREGISTERED },
  'i-maven-custom-root': { ...REGISTERED },
  'j-maven-targetpath': { ...REGISTERED },
  'k-maven-targetpath-off': { ...UNREGISTERED },
  'l-maven-excluded': { ...UNREGISTERED },
  'm-gradle-imports': { ...REGISTERED },
  'n-gradle-replaced-root': { ...UNREGISTERED },
  'o-gradle-custom-root': { ...REGISTERED },
  'p-module-root': { ...REGISTERED },
  // A nested class named with '$' resolves to the outer
  // file; the outer class's own dead private method
  // stays SAFE.
  'q-nested': {
    total: 8, grades: { REVIEW: 5, SAFE: 2, KEEP: 1 },
    registered: true, libFile: 'com/example/Outer.java',
  },
  'r-comments-blanks': { ...REGISTERED },
  // com.example.Something is a valid annotation name:
  // the generic imports reader registers it.
  's-other-imports-file': { ...REGISTERED },
  't-assembly-file': { ...REGISTERED },
  'u-assembly-fileset': { ...REGISTERED },
  'v-war-webinf-classes': { ...REGISTERED },
  'w-kotlin': {
    ...REGISTERED, libFile: 'com/example/LibAutoConfiguration.kt',
  },
  'x-order-no-file': { ...UNREGISTERED },
  // A shipped replacements file registers its
  // replacement class; the old name is a lookup key.
  'y-replacements-only': { ...REGISTERED },
  // Only the module shipping the imports file registers;
  // the sibling's same-named class stays a KEEP.
  'z-sibling-modules': {
    total: 15, grades: { REVIEW: 10, SAFE: 2, KEEP: 3 },
    registered: true, libFile: 'one/src/main/java/com/example/LibAutoConfiguration.java',
    siblingUnregistered: 'two/src/main/java/com/example/LibAutoConfiguration.java',
  },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`spring-autoconfig-entries ${pkg}: shipped AutoConfiguration.imports registers the named class`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const libEntry = [...result.discovery.entries.entries()]
      .find(([f]) => f.endsWith(spec.libFile || LIB));
    assert.equal(Boolean(libEntry), spec.registered,
      `${pkg}: LibAutoConfiguration ${spec.registered ? 'registers' : 'registers nothing'}`);
    if (spec.registered) {
      assert.match(libEntry[1], /Spring (Boot auto-configuration|import candidates)/,
        `${pkg}: entry reason names the imports file`);
    }
    if (spec.siblingUnregistered) {
      const sibling = [...result.discovery.entries.keys()]
        .find((f) => f.endsWith(spec.siblingUnregistered));
      assert.equal(sibling, undefined,
        `${pkg}: the sibling module's class registers nothing`);
    }
  });
}
