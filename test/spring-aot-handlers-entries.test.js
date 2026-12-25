'use strict';

/**
 * Spring AOT factories and namespace handler
 * registration. A shipped META-INF/spring/aot.factories
 * is the AOT engine's reflective registry:
 * RuntimeHintsRegistrar, BeanRegistrationAotProcessor,
 * BeanFactoryInitializationAotProcessor and library keys
 * alike are loaded from it by interface name at build
 * time, so every key's comma-separated class list names
 * classes nothing in code references. A shipped
 * META-INF/spring.handlers maps an XML schema namespace
 * URI to the NamespaceHandler class Spring's XML parsing
 * infrastructure instantiates by name; the ':' in the
 * URI is backslash-escaped in properties syntax and the
 * value is the single handler class. Both register each
 * named class main-class-shaped (class finding
 * suppressed, non-private methods cascade roots, dead
 * private methods still SAFE) and its non-private method
 * parameters are framework contract, never
 * unused-parameter findings. The same shipped surfaces
 * as the spring.factories reader carry both files:
 * effective Maven/Gradle resource roots (targetPath
 * landing on the Maven side), module-root META-INF,
 * no-build src/main/resources, a war's WEB-INF/classes
 * classpath, and assembly descriptors shipping them to
 * META-INF. Properties syntax is honored: '#'/'!'
 * comments, '=' or ':' separators, backslash line
 * continuations, nested classes with '$'.
 *
 * Controls: an unshipped copy (docs, test resources, a
 * replaced or excluded resource root, a targetPath
 * landing elsewhere) registers nothing; an unescaped
 * ':' in a handlers URI is a properties separator, so
 * that malformed line names no class; a comma in a
 * handlers value is not a class name; and the companion
 * spring.schemas file maps schema locations to
 * classpath resources, not classes.
 *
 * Measured first on
 * hidden_files/spring-aot-handlers-measure-2026-12-25/
 * (9 packages): both files were completely unread,
 * shipped and absent shapes identical (aot 9 findings,
 * handlers 10), the interface-method parameters REVIEW,
 * 0 false SAFE. The web analyzer registers neither file
 * (pinned in test/web-batch15.test.js, not ported — web
 * work is deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'spring-aot-handlers-entries');

const AOT_LIB = 'com/example/MyHints.java';
// Named by a shipped aot.factories: the class finding is
// suppressed, registerHints and the unused public method
// grade REVIEW, its parameters are framework contract,
// Helper is live through the cascade and only the two
// dead private methods are SAFE.
const AOT_REGISTERED = { total: 4, grades: { REVIEW: 2, SAFE: 2 }, registered: true, libFile: AOT_LIB, reason: /aot\.factories/ };
// No shipped registration and no build file: the class,
// its methods and both parameters grade REVIEW and
// Helper cascades behind it.
const AOT_UNREGISTERED = {
  total: 9, grades: { REVIEW: 7, SAFE: 2 }, registered: false, libFile: AOT_LIB,
};
// A Maven/Gradle module whose build ships nothing from
// the file's location: the string mention keeps Helper
// live, but nothing registers.
const AOT_UNSHIPPED_BUILD = {
  total: 7, grades: { REVIEW: 5, SAFE: 2 }, registered: false, libFile: AOT_LIB,
};
const HANDLER_LIB = 'com/example/MyNamespaceHandler.java';
const HANDLER_REGISTERED = { total: 5, grades: { REVIEW: 3, SAFE: 2 }, registered: true, libFile: HANDLER_LIB, reason: /spring\.handlers/ };
const HANDLER_UNREGISTERED = {
  total: 10, grades: { REVIEW: 8, SAFE: 2 }, registered: false, libFile: HANDLER_LIB,
};
const HANDLER_UNSHIPPED_BUILD = {
  total: 8, grades: { REVIEW: 6, SAFE: 2 }, registered: false, libFile: HANDLER_LIB,
};
const PACKAGES = {
  'a-aot-no-file': { ...AOT_UNREGISTERED },
  'b-aot-no-build': { ...AOT_REGISTERED },
  'c-aot-maven': { ...AOT_REGISTERED },
  'd-aot-maven-replaced-root': { ...AOT_UNSHIPPED_BUILD },
  'e-aot-maven-custom-root': { ...AOT_REGISTERED },
  'f-aot-maven-targetpath': { ...AOT_REGISTERED },
  'g-aot-maven-targetpath-off': { ...AOT_UNSHIPPED_BUILD },
  'h-aot-maven-excluded': { ...AOT_UNSHIPPED_BUILD },
  'i-aot-gradle': { ...AOT_REGISTERED },
  'j-aot-gradle-replaced-root': { ...AOT_UNSHIPPED_BUILD },
  'k-aot-gradle-custom-root': { ...AOT_REGISTERED },
  'l-aot-module-root': { ...AOT_REGISTERED },
  'm-aot-docs': { ...AOT_UNREGISTERED },
  'n-aot-test-resources': { ...AOT_UNREGISTERED },
  'o-aot-continuation-list': { ...AOT_REGISTERED },
  'p-aot-colon-separator': { ...AOT_REGISTERED },
  // A library's own AOT key is read the same way.
  'q-aot-custom-key': { ...AOT_REGISTERED },
  'r-aot-assembly-file': { ...AOT_REGISTERED },
  's-aot-assembly-fileset': { ...AOT_REGISTERED },
  't-aot-war-webinf-classes': { ...AOT_REGISTERED },
  // A nested class named with '$' resolves to the outer
  // file; the outer class's own members still grade.
  'u-aot-nested': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: 'com/example/Outer.java', reason: /aot\.factories/,
  },
  'v-aot-kotlin': { ...AOT_REGISTERED, libFile: 'com/example/MyHints.kt' },
  // Only the module shipping the file registers; the
  // sibling's same-named class stays unregistered.
  'w-aot-sibling-modules': {
    total: 15, grades: { REVIEW: 11, SAFE: 4 },
    registered: true, libFile: 'one/src/main/java/com/example/MyHints.java',
    siblingUnregistered: 'two/src/main/java/com/example/MyHints.java',
    reason: /aot\.factories/,
  },
  'x-handlers-no-build': { ...HANDLER_REGISTERED },
  'y-handlers-maven': { ...HANDLER_REGISTERED },
  'z-handlers-maven-replaced-root': { ...HANDLER_UNSHIPPED_BUILD },
  'aa-handlers-maven-targetpath': { ...HANDLER_REGISTERED },
  'ab-handlers-maven-excluded': { ...HANDLER_UNSHIPPED_BUILD },
  'ac-handlers-gradle': { ...HANDLER_REGISTERED },
  'ad-handlers-module-root': { ...HANDLER_REGISTERED },
  'ae-handlers-docs': { ...HANDLER_UNREGISTERED },
  'af-handlers-test-resources': { ...HANDLER_UNREGISTERED },
  'ag-handlers-assembly-file': { ...HANDLER_REGISTERED },
  'ah-handlers-assembly-fileset': { ...HANDLER_REGISTERED },
  'ai-handlers-war-webinf-classes': { ...HANDLER_REGISTERED },
  'aj-handlers-nested': {
    total: 7, grades: { REVIEW: 4, SAFE: 3 },
    registered: true, libFile: 'com/example/Outer.java', reason: /spring\.handlers/,
  },
  'ak-handlers-kotlin': { ...HANDLER_REGISTERED, libFile: 'com/example/MyNamespaceHandler.kt' },
  'al-handlers-sibling-modules': {
    total: 17, grades: { REVIEW: 13, SAFE: 4 },
    registered: true, libFile: 'one/src/main/java/com/example/MyNamespaceHandler.java',
    siblingUnregistered: 'two/src/main/java/com/example/MyNamespaceHandler.java',
    reason: /spring\.handlers/,
  },
  // An unescaped ':' is a properties separator: the line
  // names no handler class.
  'am-handlers-unescaped-colon': { ...HANDLER_UNREGISTERED },
  // The value is the single handler class, not a list.
  'an-handlers-comma-value': { ...HANDLER_UNREGISTERED },
  // spring.schemas maps schema locations to classpath
  // resources, not classes.
  'ao-spring-schemas-only': { ...HANDLER_UNREGISTERED },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`spring-aot-handlers-entries ${pkg}: shipped aot.factories / spring.handlers registers the named class`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const libEntry = [...result.discovery.entries.entries()]
      .find(([f]) => f.endsWith(spec.libFile));
    assert.equal(Boolean(libEntry), spec.registered,
      `${pkg}: named class ${spec.registered ? 'registers' : 'registers nothing'}`);
    if (spec.registered) {
      assert.match(libEntry[1], spec.reason,
        `${pkg}: entry reason names the registry file`);
    }
    if (spec.siblingUnregistered) {
      const sibling = [...result.discovery.entries.keys()]
        .find((f) => f.endsWith(spec.siblingUnregistered));
      assert.equal(sibling, undefined,
        `${pkg}: the sibling module's class registers nothing`);
    }
  });
}
