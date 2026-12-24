'use strict';

/**
 * Generic Spring import candidates. ImportCandidates
 * (org.springframework.boot.context.annotation, since
 * Boot 2.7) is not auto-configuration-specific:
 * ImportCandidates.load(annotation, classLoader) reads
 * META-INF/spring/<fully-qualified annotation name>.imports
 * from every jar on the classpath, and a library's
 * ImportSelector imports the named configuration classes
 * the same way Boot's selector imports the classes in
 * AutoConfiguration.imports. A shipped
 * META-INF/spring/*.imports file therefore registers each
 * named class main-class-shaped on every surface the
 * auto-configuration reader uses: effective Maven/Gradle
 * resource roots (targetPath landing on the Maven side),
 * module-root META-INF/spring, no-build
 * src/main/resources, a war's WEB-INF/classes classpath,
 * and assembly descriptors shipping it to META-INF/spring.
 * The file name must be a dotted annotation name (nested
 * annotations keep their '$'); a name with no package, or
 * a malformed segment, names no annotation type and
 * registers nothing. One dotted name is dead:
 * org.springframework.boot.autoconfigure.EnableAutoConfiguration
 * — Boot's selector loads candidates for the
 * AutoConfiguration annotation, never for
 * EnableAutoConfiguration, so a file named for it is the
 * classic starter mistake and registers nothing, exactly
 * like the legacy spring.factories key. An unshipped copy
 * (docs, test resources, a replaced or excluded resource
 * root, a targetPath landing elsewhere) registers nothing.
 *
 * Measured first on
 * hidden_files/spring-imports-measure-2026-12-25/
 * (9 packages): a custom-annotation imports file graded
 * exactly like the no-file control (7 findings, no entry,
 * 0 false SAFE), the AutoConfiguration file registered
 * (6). The web analyzer registers no import candidates
 * (pinned in test/web-batch15.test.js, not ported — web
 * work is deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'spring-imports-entries');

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
  'a-no-file': { ...UNREGISTERED },
  'b-custom-no-build': { ...REGISTERED },
  'c-configuration-custom': { ...REGISTERED },
  // The file is the registration; no annotation needed.
  // No stereotype ceiling, so both dead private methods
  // stay SAFE.
  'd-plain-custom': {
    total: 6, grades: { REVIEW: 4, SAFE: 2 }, registered: true,
  },
  'e-docs': { ...UNREGISTERED },
  'f-test-resources': { ...UNREGISTERED },
  'g-maven': { ...REGISTERED },
  'h-maven-replaced-root': { ...UNREGISTERED },
  'i-maven-custom-root': { ...REGISTERED },
  'j-maven-targetpath': { ...REGISTERED },
  'k-maven-targetpath-off': { ...UNREGISTERED },
  'l-maven-excluded': { ...UNREGISTERED },
  'm-gradle': { ...REGISTERED },
  'n-gradle-replaced-root': { ...UNREGISTERED },
  'o-gradle-custom-root': { ...REGISTERED },
  'p-module-root': { ...REGISTERED },
  // A nested class named with '$' resolves to the outer
  // file; the outer class's own dead private method
  // stays SAFE.
  'q-nested-class': {
    total: 8, grades: { REVIEW: 5, SAFE: 2, KEEP: 1 },
    registered: true, libFile: 'com/example/Outer.java',
  },
  'r-comments-blanks': { ...REGISTERED },
  // A nested annotation keeps its '$' in the file name,
  // exactly as annotation.getName() spells it.
  's-nested-annotation': { ...REGISTERED },
  't-assembly-file': { ...REGISTERED },
  'u-assembly-fileset': { ...REGISTERED },
  'v-war-webinf-classes': { ...REGISTERED },
  'w-kotlin': {
    ...REGISTERED, libFile: 'com/example/LibAutoConfiguration.kt',
  },
  // Boot loads candidates for AutoConfiguration, never
  // for EnableAutoConfiguration: the dead name registers
  // nothing.
  'x-enable-autoconfig-name': { ...UNREGISTERED },
  // No package in the file name: no annotation type is
  // named, so nothing registers.
  'y-no-dot-name': { ...UNREGISTERED },
  // Only the module shipping the imports file registers;
  // the sibling's same-named class stays a KEEP.
  'z-sibling-modules': {
    total: 15, grades: { REVIEW: 10, SAFE: 2, KEEP: 3 },
    registered: true, libFile: 'one/src/main/java/com/example/LibAutoConfiguration.java',
    siblingUnregistered: 'two/src/main/java/com/example/LibAutoConfiguration.java',
  },
  // Both files name the class; either registration is
  // the entry reason.
  'aa-autoconfig-and-custom': { ...REGISTERED },
  // A hyphen is not an identifier character: the file
  // names no annotation type.
  'ab-malformed-name': { ...UNREGISTERED },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`spring-imports-entries ${pkg}: shipped META-INF/spring/*.imports registers the named class`, () => {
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
