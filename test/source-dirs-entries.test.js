'use strict';

/**
 * Batch 143: custom source directories, step 1 — a per-module
 * source-root model feeding main/test classification. Maven
 * <sourceDirectory>/<testSourceDirectory> (declaring replaces
 * the src/main/java / src/test/java default; the effective
 * model folds the parent chain and interpolates properties),
 * Maven 4 <sources> by scope, and build-helper add-source /
 * add-test-source executions (build-declared only, phase-none
 * inert) declare where the compiler reads. Gradle sourceSets
 * java/kotlin srcDirs assignment and setSrcDirs replace the
 * default src/<set>/java, srcDir/srcDirs calls and += append;
 * JvmTestSuite suites are test roots at src/<suite>/java plus
 * their declared srcDirs; Android androidTest/test sets are
 * test roots; Kotlin multiplatform sets split by name ("Test"
 * is a test set, "Main" a main set) and dependsOn edges carry
 * the role (a set a main set depends on ships as main code —
 * okio's hashFunctions). A file under a declared
 * test root — but no module's main root — is test code: KEEP,
 * a cascade root, and never an entry-module signal. The path
 * regexes stay as the fail-open fallback, and a root value
 * the reader cannot resolve falls back to the defaults:
 * roots never shrink on unverifiable input. A
 * <sourceDirectory> inside a plugin's <configuration> (gson's
 * templating trap) is never a compilation root. Main-class
 * resolution prefers a match under a declared main root over
 * the /src/main/ heuristic. Bare custom source sets stay
 * unclassified (their role policy is step 3), and replaced
 * main roots / excludes do not yet grade not-compiled files
 * (step 2) — both pinned unchanged below.
 *
 * Measured before this batch (probe at HEAD 7930d03, each
 * package scanned as its own root, --java-safe --kotlin-safe;
 * hidden_files/source-dirs-measure-2026-12-21/): nine moved
 * test roots graded their FixtureData as main code (3 REVIEW
 * + a policy-false SAFE --fix would delete) and surfaced
 * TestOnlyTarget/target() as cascade REVIEW; the suite root
 * regex saved target() but not the fixture KEEP; the Kotlin
 * moved root cascaded Helper.testOnly. After: every moved
 * root matches the src/test/java control, every control is
 * unchanged. The web analyzer reads no build files (pinned
 * in test/web-batch15.test.js, not ported — web work is
 * deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');
const { discover } = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'source-dirs-entries');

// The control shape: Dead REVIEW x2, three private SAFE,
// FixtureData KEEP x4, TestOnlyTarget/target() live.
const CTRL = { total: 9, grades: { REVIEW: 2, SAFE: 3, KEEP: 4 } };
// The moved-root shape before this batch (and the pinned
// step-3 shape for a bare custom source set): FixtureData
// grades as main code and TestOnlyTarget cascades.
const MOVED = { total: 11, grades: { REVIEW: 7, SAFE: 4 } };
const REPLACED = { total: 12, grades: { REVIEW: 4, SAFE: 4, KEEP: 4 } };
const ADDITIVE = { total: 13, grades: { REVIEW: 4, SAFE: 5, KEEP: 4 } };
const KOTLIN_CTRL = { total: 5, grades: { KEEP: 4, SAFE: 1 } };
const PREF = { total: 5, grades: { REVIEW: 3, SAFE: 2 } };

// fixture: the FixtureData file (KEEP x4, in testFiles).
// moved: the FixtureData file grading as main code (not in
// testFiles). stale: a not-compiled file pinned grading
// like live code until step 2.
const PACKAGES = {
  'a-control-standard': { ...CTRL, fixture: 'src/test/java/com/example/FixtureData.java' },
  'b-maven-testdir': { ...CTRL, fixture: 'specs/com/example/FixtureData.java' },
  'c-maven-testdir-testnamed': { ...CTRL, fixture: 'specs/com/example/WorkerTest.java', fixtureClass: 'WorkerTest' },
  'd-gradle-testdir': { ...CTRL, fixture: 'verification/com/example/FixtureData.java' },
  'e-gradle-testdir-kts': { ...CTRL, fixture: 'specs/com/example/FixtureData.java' },
  'f-buildhelper-test': { ...CTRL, fixture: 'itests/com/example/FixtureData.java' },
  'g-gradle-suite': { ...CTRL, fixture: 'src/integrationTest/java/com/example/FixtureData.java' },
  'h-gradle-suite-custom': { ...CTRL, fixture: 'src/functionalCheck/java/com/example/FixtureData.java' },
  'i-maven-maindir-replace': { ...REPLACED, fixture: 'src/test/java/com/example/FixtureData.java', stale: 'src/main/java/com/example/Old.java', staleClass: 'Old' },
  'j-gradle-maindir-replace': { ...REPLACED, fixture: 'src/test/java/com/example/FixtureData.java', stale: 'src/main/java/com/example/Old.java', staleClass: 'Old' },
  'k-maven-maindir-property': { ...REPLACED, fixture: 'src/test/java/com/example/FixtureData.java', stale: 'src/main/java/com/example/Old.java', staleClass: 'Old' },
  'l-buildhelper-main': { ...ADDITIVE, fixture: 'src/test/java/com/example/FixtureData.java' },
  'm-gradle-main-append': { ...ADDITIVE, fixture: 'src/test/java/com/example/FixtureData.java' },
  'n-maven-exclude': { ...REPLACED, fixture: 'src/test/java/com/example/FixtureData.java', stale: 'src/main/java/com/example/Excluded.java', staleClass: 'Excluded' },
  'o-gradle-exclude': { ...REPLACED, fixture: 'src/test/java/com/example/FixtureData.java', stale: 'src/main/java/com/example/Excluded.java', staleClass: 'Excluded' },
  'p-kotlin-testdir': { ...KOTLIN_CTRL, fixture: 'specs/com/example/FixtureData.kt', kotlin: true },
  'q-maven4-sources': { ...CTRL, fixture: 'specs/com/example/FixtureData.java' },
  'r-gradle-custom-ss': { ...MOVED, moved: 'checks/com/example/FixtureData.java' },
  's-maven-parent-testdir': { ...CTRL, fixture: 'child/specs/com/example/FixtureData.java' },
  't-gradle-testdir-var': { ...CTRL, fixture: 'specs/com/example/FixtureData.java' },
  'u-maven-mainclass-pref': { ...PREF, launcher: 'code/com/example/Boot.java', reason: /Maven main class/ },
  'v-entry-module-testmain': { total: 5, grades: { KEEP: 2, REVIEW: 1, SAFE: 2 }, entryModule: true },
  'w-gson-trap': { ...MOVED, moved: 'specs/com/example/FixtureData.java' },
  'x-buildhelper-mgmt': { ...MOVED, moved: 'itests/com/example/FixtureData.java' },
  'y-buildhelper-phasenone': { ...MOVED, moved: 'itests/com/example/FixtureData.java' },
  'z-maven-unreadable-prop': { ...CTRL, fixture: 'src/test/java/com/example/FixtureData.java' },
  'aa-cross-module-union': { total: 4, grades: { REVIEW: 2, SAFE: 2 }, union: true },
  'ab-android-testdir': { ...CTRL, fixture: 'checks/com/example/FixtureData.java' },
  'ac-mpp-testdir': { ...KOTLIN_CTRL, fixture: 'specs/com/example/FixtureData.kt', kotlin: true, proof: true },
  'ad-suite-srcdirs': { ...CTRL, fixture: 'checks/com/example/FixtureData.java' },
  'ae-gradle-append-test': { total: 13, grades: { KEEP: 8, REVIEW: 2, SAFE: 3 }, fixture: 'extra-tests/com/example/ExtraData.java', fixtureClass: 'ExtraData' },
  'af-maven-profile-testdir': { ...CTRL, fixture: 'specs/com/example/FixtureData.java' },
  'ag-gradle-subprojects': { ...CTRL, fixture: 'child/specs/com/example/FixtureData.java' },
  'ah-kotlin-suite-proof': { ...KOTLIN_CTRL, fixture: 'checks/com/example/FixtureData.kt', kotlin: true, proofBlocked: true },
  'ai-gradle-mainclass-pref': { ...PREF, launcher: 'code/com/example/Boot.java', reason: /Gradle main class/ },
  'aj-mpp-dependson': { total: 5, grades: { KEEP: 4, SAFE: 1 }, fixture: 'src/jvmTest/kotlin/com/example/FixtureData.kt', kotlin: true, dependsOn: true },
};

function symbolFinding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`source-dirs-entries ${pkg}: declared roots classify, controls stay`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const discovery = discover(dir, {});
    const testFiles = (discovery.sourceRoots && discovery.sourceRoots.testFiles) || new Set();
    if (spec.fixture) {
      const cls = spec.fixtureClass || 'FixtureData';
      for (const symbol of [cls, 'use', 'unusedFixture', 'deadFixture']) {
        const f = symbolFinding(result.findings, spec.fixture, symbol);
        assert.ok(f && f.grade === 'KEEP', `${pkg}: ${symbol} in the test root is KEEP, got ${f && f.grade}`);
      }
      if (discovery.sourceRoots) {
        assert.ok(testFiles.has(path.join(dir, spec.fixture)), `${pkg}: the fixture file is classified by its declared test root`);
      }
      if (spec.kotlin) {
        assert.equal(symbolFinding(result.findings, 'src/main/kotlin/com/example/Helper.kt', 'testOnly'), undefined,
          `${pkg}: the internal only the test root calls stays live`);
        assert.equal(symbolFinding(result.findings, 'src/jvmMain/kotlin/com/example/Helper.kt', 'testOnly'), undefined,
          `${pkg}: the internal only the test root calls stays live`);
      } else {
        const prefix = spec.fixture.startsWith('child/') ? 'child/' : '';
        assert.equal(symbolFinding(result.findings, `${prefix}src/main/java/com/example/TestOnlyTarget.java`, 'target'), undefined,
          `${pkg}: the target only the test root calls stays live`);
        assert.equal(symbolFinding(result.findings, `${prefix}src/main/java/com/example/TestOnlyTarget.java`, 'TestOnlyTarget'), undefined,
          `${pkg}: the target class only the test root calls stays live`);
      }
    }
    if (spec.moved) {
      const f = symbolFinding(result.findings, spec.moved, 'deadFixture');
      assert.ok(f && f.grade === 'SAFE', `${pkg}: an unclassified root's private helper still grades SAFE (pinned)`);
      const t = symbolFinding(result.findings, 'src/main/java/com/example/TestOnlyTarget.java', 'target');
      assert.ok(t && t.grade === 'REVIEW' && t.evidence.cascade, `${pkg}: the cascade pin holds`);
      assert.equal(testFiles.has(path.join(dir, spec.moved)), false, `${pkg}: nothing classifies the moved file as test`);
    }
    if (spec.stale) {
      const f = symbolFinding(result.findings, spec.stale, spec.staleClass);
      assert.ok(f && f.grade === 'REVIEW', `${pkg}: the not-compiled file still grades like live code until step 2`);
    }
    if (spec.launcher) {
      const got = discovery.entries.get(path.join(dir, spec.launcher));
      assert.ok(got && spec.reason.test(got), `${pkg}: the declared main root's Boot registers, got ${got}`);
      assert.equal(discovery.entries.has(path.join(dir, 'src/main/java/com/example/Boot.java')), false,
        `${pkg}: the stale src/main copy does not register`);
      assert.equal(symbolFinding(result.findings, spec.launcher, 'Boot'), undefined,
        `${pkg}: the registered launcher class is never a class finding`);
      const stale = symbolFinding(result.findings, 'src/main/java/com/example/Boot.java', 'Boot');
      assert.ok(stale && stale.grade === 'REVIEW', `${pkg}: the stale copy stays REVIEW`);
    }
    if (spec.entryModule) {
      const tm = symbolFinding(result.findings, 'specs/com/example/TestMain.java', 'TestMain');
      assert.ok(tm && tm.grade === 'KEEP', `${pkg}: the test root's launcher is test code`);
      assert.equal(symbolFinding(result.findings, 'src/main/java/com/example/Deep.java', 'deep'), undefined,
        `${pkg}: the library conduit stays — a test-root main does not make an entry module`);
      const up = symbolFinding(result.findings, 'src/main/java/com/example/Helper.java', 'unusedPublic');
      assert.ok(up && up.grade === 'REVIEW', `${pkg}: the conduit method itself still grades REVIEW`);
    }
    if (spec.union) {
      const helper = path.join(dir, 'b/src/main/java/com/example/Helper.java');
      assert.equal(testFiles.has(helper), false, `${pkg}: a file main in any module stays main`);
      if (discovery.sourceRoots) {
        assert.ok(discovery.sourceRoots.mainFiles.has(helper), `${pkg}: b's main root covers its Helper`);
      }
      const f = symbolFinding(result.findings, 'b/src/main/java/com/example/Helper.java', 'deadHelper');
      assert.ok(f && f.grade === 'SAFE', `${pkg}: b's Helper grades as main code, not KEEP`);
    }
    if (spec.proof) {
      const proof = discovery.kotlinModules.get(path.join(dir, spec.fixture));
      assert.ok(proof && proof.sourceSet === 'test' && proof.proven,
        `${pkg}: the declared test root places the file in a proven test source set`);
      const main = discovery.kotlinModules.get(path.join(dir, 'src/jvmMain/kotlin/com/example/Helper.kt'));
      assert.ok(main && main.sourceSet === 'main' && main.proven, `${pkg}: the main root places Helper in a proven main source set`);
    }
    if (spec.proofBlocked) {
      const proof = discovery.kotlinModules.get(path.join(dir, spec.fixture));
      assert.ok(proof && proof.sourceSet === 'test' && !proof.proven,
        `${pkg}: roots split main/test but never remove a proof blocker`);
    }
    if (spec.dependsOn) {
      // jvmTest reads src/shared, but nonJvmMain dependsOn
      // the shared set: it ships as main code (okio's
      // hashFunctions shape), so the union rule keeps it
      // main — its dead private grades SAFE, never KEEP.
      const shared = path.join(dir, 'src/shared/kotlin/com/example/Shared.kt');
      assert.equal(testFiles.has(shared), false, `${pkg}: a set a main set depends on stays main`);
      if (discovery.sourceRoots) {
        assert.ok(discovery.sourceRoots.mainFiles.has(shared), `${pkg}: the dependsOn edge gives shared a main root`);
      }
      const dead = symbolFinding(result.findings, 'src/shared/kotlin/com/example/Shared.kt', 'deadShared');
      assert.ok(dead && dead.grade === 'SAFE', `${pkg}: shared's dead private grades as main code`);
      assert.equal(symbolFinding(result.findings, 'src/shared/kotlin/com/example/Shared.kt', 'testOnly'), undefined,
        `${pkg}: the member only the test root calls stays live`);
    }
  });
}
