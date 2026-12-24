'use strict';

/**
 * Spring Boot auto-configuration replacements. When a
 * starter renames an auto-configuration class, Boot reads
 * META-INF/spring/org.springframework.boot.autoconfigure.
 * AutoConfiguration.replacements from the jar to resolve
 * the old name in excludes and before/after ordering to
 * the new class (old=new, properties syntax); the docs
 * say the imports file should also only reference the
 * replacement class. A shipped replacements file
 * registers its replacement class main-class-shaped
 * (class finding suppressed, non-private methods cascade
 * roots, dead private methods still grade under the
 * stereotype ceiling) on every surface the imports
 * reader uses: effective Maven/Gradle resource roots
 * (targetPath landing on the Maven side), module-root
 * META-INF/spring, no-build src/main/resources, a war's
 * WEB-INF/classes classpath, and assembly descriptors
 * shipping it to META-INF/spring. The old name is only a
 * lookup key — a class still present under it registers
 * nothing. An unshipped copy (docs, test resources, a
 * replaced or excluded resource root, a targetPath
 * landing elsewhere), a different
 * META-INF/spring/*.replacements file, and a malformed
 * entry naming no replacement class register nothing.
 *
 * Measured first on the spring-autoconfig fixture:
 * y-replacements-only graded exactly like the no-file
 * control (7 findings, no entry), 0 false SAFE. The web
 * analyzer registers no replacement classes (pinned in
 * test/web-batch15.test.js, not ported — web work is
 * deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'spring-replacements-entries');

const LIB = 'com/example/LibAutoConfiguration.java';
// Named as the replacement in a shipped replacements
// file: the class finding is suppressed, @Bean stays
// KEEP, the dead private method grades REVIEW under the
// @AutoConfiguration ceiling and only Helper's dead
// private method is SAFE.
const REGISTERED = { total: 6, grades: { REVIEW: 4, SAFE: 1, KEEP: 1 }, registered: true };
// No shipped registration: the class is a stereotype KEEP
// and nothing registers.
const UNREGISTERED = {
  total: 7, grades: { REVIEW: 4, SAFE: 1, KEEP: 2 }, registered: false,
};
const PACKAGES = {
  'a-no-file': { ...UNREGISTERED },
  'b-no-build': { ...REGISTERED },
  // The file is the registration; no annotation needed.
  // No stereotype ceiling, so both dead private methods
  // stay SAFE.
  'c-plain': {
    total: 6, grades: { REVIEW: 4, SAFE: 2 }, registered: true,
  },
  'd-docs': { ...UNREGISTERED },
  'e-test-resources': { ...UNREGISTERED },
  'f-maven': { ...REGISTERED },
  'g-maven-replaced-root': { ...UNREGISTERED },
  'h-maven-custom-root': { ...REGISTERED },
  'i-maven-targetpath': { ...REGISTERED },
  'j-maven-targetpath-off': { ...UNREGISTERED },
  'k-maven-excluded': { ...UNREGISTERED },
  'l-gradle': { ...REGISTERED },
  'm-gradle-replaced-root': { ...UNREGISTERED },
  'n-gradle-custom-root': { ...REGISTERED },
  'o-module-root': { ...REGISTERED },
  // A nested replacement named with '$' resolves to the
  // outer file; the outer class's own dead private
  // method stays SAFE.
  'p-nested': {
    total: 8, grades: { REVIEW: 5, SAFE: 2, KEEP: 1 },
    registered: true, libFile: 'com/example/Outer.java',
  },
  // Properties syntax: '#'/'!' comments, ':' and
  // whitespace separators, a backslash continuation and
  // a duplicate entry all name the same replacement.
  'q-properties-syntax': { ...REGISTERED },
  // The old class is still in the repo: only the
  // replacement registers, the old name is a lookup key.
  'r-old-class-exists': {
    total: 10, grades: { REVIEW: 6, SAFE: 1, KEEP: 3 },
    registered: true, oldUnregistered: 'com/example/OldAutoConfiguration.java',
  },
  's-assembly-file': { ...REGISTERED },
  't-assembly-fileset': { ...REGISTERED },
  'u-war-webinf-classes': { ...REGISTERED },
  'v-kotlin': {
    ...REGISTERED, libFile: 'com/example/LibAutoConfiguration.kt',
  },
  // Only the module shipping the replacements file
  // registers; the sibling's same-named class stays a
  // KEEP.
  'w-sibling-modules': {
    total: 15, grades: { REVIEW: 10, SAFE: 2, KEEP: 3 },
    registered: true, libFile: 'one/src/main/java/com/example/LibAutoConfiguration.java',
    siblingUnregistered: 'two/src/main/java/com/example/LibAutoConfiguration.java',
  },
  // The usual shape: imports and replacements together
  // register the class once.
  'x-imports-and-replacements': { ...REGISTERED },
  'y-other-replacements-file': { ...UNREGISTERED },
  'z-malformed': { ...UNREGISTERED },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`spring-replacements-entries ${pkg}: shipped AutoConfiguration.replacements registers the replacement class`, () => {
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
    if (spec.registered && pkg !== 'x-imports-and-replacements') {
      assert.match(libEntry[1], /auto-configuration replacement/,
        `${pkg}: entry reason names the replacements file`);
    }
    for (const other of [spec.oldUnregistered, spec.siblingUnregistered]) {
      if (!other) continue;
      const entry = [...result.discovery.entries.keys()]
        .find((f) => f.endsWith(other));
      assert.equal(entry, undefined,
        `${pkg}: ${other} registers nothing`);
    }
  });
}
