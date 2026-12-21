'use strict';

/**
 * Batch 142: custom resources directories. The resources step
 * (Maven's resources plugin, Gradle's processResources) copies
 * every file under each effective resource root into the build
 * output, so the roots decide which checked-in files ship: a
 * META-INF/MANIFEST.MF shipped to the archive root names
 * launcher classes (batch 140's registration, now gated on the
 * roots instead of the src/main/resources shape), a shipped
 * META-INF/services file names ServiceLoader providers the
 * platform instantiates by name, and a non-JVM code file under
 * a root is shipped product surface (the assembly fileSet
 * rule, batch 141 — JVM sources become live through the
 * manifest, never by being copied).
 *
 * Maven: declaring <resources> replaces the super POM's
 * default src/main/resources (it must be redeclared to keep
 * shipping); entries merge down the parent chain keyed by
 * directory + targetPath, the nearer pom winning per key;
 * includes/excludes filter by Ant pattern against the path
 * under the root; targetPath moves the shipped path, so the
 * manifest registers only when targetPath + relative path
 * lands exactly on META-INF/MANIFEST.MF. <testResources> ship
 * to the test output only. Profile resources union fail-open
 * and never suppress the default alone; an unreadable
 * directory (unresolved property) fails open to the default
 * root; a skipped or phase-none resources goal ships
 * nothing. A resource without <directory> ships
 * src/main/resources.
 *
 * Gradle: srcDirs assignment and setSrcDirs replace the
 * default root; srcDir/srcDirs calls and += append; include/
 * exclude patterns filter every root (a pattern without a
 * slash matches the file name at any depth). Test and custom
 * source sets register nothing. Kotlin multiplatform
 * projects ship jvmMain resources from src/jvmMain/resources
 * plus src/commonMain/resources. An unreadable assignment
 * fails open to the default root; an empty assignment ships
 * nothing. A subprojects block configures the child before
 * the child's own script runs.
 *
 * Measured before this batch (probe at HEAD 7930d03, each
 * package scanned as its own root, --java-safe;
 * hidden_files/resources-measure-2026-12-21/): manifests in
 * custom roots registered nothing (16 packages' Boot graded
 * REVIEW with no entry evidence), manifests in replaced or
 * excluded default roots registered anyway (7 false keeps),
 * services providers in custom roots kept their class
 * finding, and a shipped script graded file SAFE — a --fix
 * would delete a file the build ships. After: every shipped
 * manifest/services/code file registers, every unshipped
 * control stays, and the default-root packages are unchanged.
 * The web analyzer reads no build files (pinned in
 * test/web-batch15.test.js, not ported — web work is
 * deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');
const { discover } = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'resources-entries');
const BOOT = 'src/main/java/com/example/Boot.java';
const CHILD_BOOT = 'child/src/main/java/com/example/Boot.java';
const JVM_BOOT = 'src/jvmMain/java/com/example/Boot.java';
const PROVIDER = 'src/main/java/com/example/Provider.java';

const REG = { total: 8, grades: { REVIEW: 5, SAFE: 3 } };
const CTRL = { total: 9, grades: { REVIEW: 6, SAFE: 3 }, bootControl: true };
const SVC = { total: 12, grades: { REVIEW: 8, SAFE: 4 }, bootControl: true, provider: true };
const CODE = { total: 10, grades: { REVIEW: 7, SAFE: 3 }, bootControl: true, codeResource: true };

// launcher: Boot registers with the named reason, its class
// finding is suppressed, its dead private method stays SAFE.
// bootControl: nothing registers Boot; its class stays REVIEW.
const PACKAGES = {
  'a-maven-custom': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(resources conf\) <Main-Class>/ },
  'b-maven-replace': { ...CTRL },
  'c-maven-redeclare': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(resources conf\) <Main-Class>/ },
  'd-maven-excludes': { ...CTRL },
  'e-maven-includes-miss': { ...CTRL },
  'f-maven-includes-hit': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(src\/main\/resources\) <Main-Class>/ },
  'g-maven-targetpath-out': { ...CTRL },
  'h-maven-targetpath-in': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(resources conf\) <Main-Class>/ },
  'i-maven-parent-inherit': { ...REG, launcher: CHILD_BOOT, reason: /MANIFEST\.MF \(resources conf\) <Main-Class>/ },
  'j-maven-child-replaces': { ...REG, launcher: CHILD_BOOT, reason: /MANIFEST\.MF \(src\/main\/resources\) <Main-Class>/ },
  'k-maven-property': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(resources conf\) <Main-Class>/ },
  'l-maven-testresources-control': { ...CTRL },
  'm-maven-testresources-main': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(src\/main\/resources\) <Main-Class>/ },
  'n-maven-profile-custom': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(resources conf\) <Main-Class>/ },
  'o-maven-profile-readds': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(src\/main\/resources\) <Main-Class>/ },
  'p-maven-unreadable-prop': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(src\/main\/resources\) <Main-Class>/ },
  'q-maven-plain': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(src\/main\/resources\) <Main-Class>/ },
  'r-maven-docs': { ...CTRL },
  's-maven-webapp-independent': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(src\/main\/webapp\) <Main-Class>/ },
  't-maven-services-custom': { ...SVC, reason: /ServiceLoader provider \(META-INF\/services\/com\.example\.Api in resources conf\)/ },
  'u-maven-code-resource': { ...CODE, reason: /Maven resources \(resources payload\)/ },
  'v-maven-empty-resources': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(src\/main\/resources\) <Main-Class>/ },
  'w-maven-basedir-prop': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(resources conf\) <Main-Class>/ },
  'x-maven-nodirectory': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(src\/main\/resources\) <Main-Class>/ },
  'y-maven-multi-exclude-custom': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(resources conf\) <Main-Class>/ },
  'z-gradle-assign-custom': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(resources conf\) <Main-Class>/ },
  'aa-gradle-assign-replace': { ...CTRL },
  'ab-gradle-append': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(src\/main\/resources\) <Main-Class>/ },
  'ac-gradle-kts-set': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(resources conf\) <Main-Class>/ },
  'ad-gradle-test-control': { ...CTRL },
  'ae-gradle-custom-ss-control': { ...CTRL },
  'af-gradle-var': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(resources conf\) <Main-Class>/ },
  'ag-gradle-unreadable': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(src\/main\/resources\) <Main-Class>/ },
  'ah-gradle-dotform': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(resources conf\) <Main-Class>/ },
  'ai-gradle-srcdirs-method': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(resources conf\) <Main-Class>/ },
  'aj-gradle-exclude': { ...CTRL },
  'ak-kmp-jvmmain-custom': { ...REG, launcher: JVM_BOOT, reason: /MANIFEST\.MF \(resources jconf\) <Main-Class>/ },
  'al-kmp-default': { ...REG, launcher: JVM_BOOT, reason: /MANIFEST\.MF \(resources src\/jvmMain\/resources\) <Main-Class>/ },
  'am-gradle-subprojects': { ...REG, launcher: CHILD_BOOT, reason: /MANIFEST\.MF \(resources conf\) <Main-Class>/ },
  'an-gradle-plain': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(src\/main\/resources\) <Main-Class>/ },
  'ao-gradle-services-custom': { ...SVC, reason: /ServiceLoader provider \(META-INF\/services\/com\.example\.Api in resources conf\)/ },
  'ba-maven-resources-skip': { ...CTRL },
  'bb-maven-resources-phase-none': { ...CTRL },
  'bc-gradle-code-resource': { ...CODE, reason: /Gradle resources \(resources payload\)/ },
  'bd-gradle-srcdirs-empty': { ...CTRL },
  'be-maven-services-default': { ...SVC, reason: /ServiceLoader provider \(META-INF\/services\/com\.example\.Api in src\/main\/resources\)/ },
  'bf-gradle-include-miss': { ...CTRL },
  'bg-gradle-include-hit': { ...REG, launcher: BOOT, reason: /MANIFEST\.MF \(src\/main\/resources\) <Main-Class>/ },
  'bh-kmp-commonmain': { ...REG, launcher: JVM_BOOT, reason: /MANIFEST\.MF \(resources src\/commonMain\/resources\) <Main-Class>/ },
};

function fileFinding(findings, file) {
  return findings.find((f) => f.file === file && !f.symbol);
}

function symbolFinding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`resources-entries ${pkg}: shipped files register, unshipped controls stay`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const discovery = discover(dir, {});
    if (spec.launcher) {
      const got = discovery.entries.get(path.join(dir, spec.launcher));
      assert.ok(got && spec.reason.test(got), `${pkg}: Boot must register via its shipped manifest, got ${got}`);
      assert.equal(symbolFinding(result.findings, spec.launcher, 'Boot'), undefined,
        `${pkg}: the registered launcher class is never a class finding`);
      const dead = symbolFinding(result.findings, spec.launcher, 'deadPrivate');
      assert.ok(dead && dead.grade === 'SAFE',
        `${pkg}: entry status keeps the class, never its dead methods`);
    }
    if (spec.bootControl) {
      const bootFile = spec.launcher || BOOT;
      assert.equal(discovery.entries.has(path.join(dir, bootFile)), false,
        `${pkg}: nothing registers Boot`);
      const boot = symbolFinding(result.findings, bootFile, 'Boot');
      assert.ok(boot && boot.grade === 'REVIEW',
        `${pkg}: the unshipped-manifest Boot class stays REVIEW`);
    }
    if (spec.provider) {
      const got = discovery.entries.get(path.join(dir, PROVIDER));
      assert.ok(got && spec.reason.test(got), `${pkg}: Provider must register via its shipped services file, got ${got}`);
      assert.equal(symbolFinding(result.findings, PROVIDER, 'Provider'), undefined,
        `${pkg}: the platform instantiates the provider by name — never a class finding`);
      const dead = symbolFinding(result.findings, PROVIDER, 'deadPrivate');
      assert.ok(dead && dead.grade === 'SAFE',
        `${pkg}: entry status keeps the provider class, never its dead methods`);
      const run = symbolFinding(result.findings, PROVIDER, 'run');
      assert.ok(run && run.grade === 'REVIEW',
        `${pkg}: the interface method still grades — no in-repo caller dispatches it`);
    }
    if (spec.codeResource) {
      const got = discovery.entries.get(path.join(dir, 'payload/run.js'));
      assert.ok(got && spec.reason.test(got), `${pkg}: the shipped script must be a resources entry, got ${got}`);
      assert.equal(fileFinding(result.findings, 'payload/run.js'), undefined,
        `${pkg}: a shipped code file is never a file finding`);
      const dead = symbolFinding(result.findings, 'payload/run.js', 'runDead');
      assert.ok(dead && dead.grade === 'REVIEW',
        `${pkg}: entry status keeps the shipped file, never its dead exports`);
    }
  });
}
