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
 * unclassified (their role policy is step 3) — pinned
 * unchanged below.
 *
 * Batch 144 (step 2): not-compiled grading. A JVM file in a
 * module with declared roots that no compiled root covers —
 * outside every root, or filtered out by a compiler
 * include/exclude pattern — is not compiled by the build.
 * Discovery computes the candidates under a completeness
 * proof (every build system present in the module agrees on
 * the root union; unresolved parents, unreadable root or
 * pattern values, bulk sourceSets configuration, KotlinCompile
 * patterns, composite builds, and Ant/Bazel build files void
 * it), and grading decides liveness: a candidate live code
 * references is implicitly compiled (javac compiles a
 * referenced excluded source) and grades normally, while an
 * unreferenced candidate's file and members grade SAFE on
 * the build proof, demoted to REVIEW by a live string
 * mention, coverage, or an author suppression marker.
 * Maven patterns come from the non-profile effective model
 * (per-goal sets, execution lists append unless
 * combine.children="override"); Maven 4 per-source
 * includes/excludes filter their root; the kotlin, gmavenplus
 * and scala plugins add their roots. Gradle reads per-set
 * include/exclude ops in script order and JavaCompile task
 * patterns (KotlinCompile patterns void the proof); every
 * declared set compiles, bare custom sets included.
 *
 * Batch 145 (step 3): bare custom source-set roles. A
 * declared Gradle set no role reaches is classified by
 * how the build uses it: the testFixtures set is test
 * code; a set a Test task is wired to (testClassesDirs
 * or classpath naming its output — every spelling:
 * sourceSets.<name>, sourceSets["<name>"], getByName, a
 * val bound to one) or whose output the test set's
 * classpath consumes is a test root; a set whose output
 * the main set consumes ships with main; an Android
 * build's other declared sets are main variants. Any
 * other declared set is bare custom: compiled on
 * demand, never shipped and never test-run, so it
 * grades main-like (no test KEEP) without the library
 * public-API conduit (what only its public members call
 * cascades), and an entry main inside it stays a live
 * cascade root without making its module an entry
 * module (the shipped library keeps its conduit).
 * Main-class resolution prefers a custom-root match over
 * the /src/main/ heuristic after main roots. A Test task
 * merely named like a set wires nothing. The reader
 * also learns top-level Kotlin delegate blocks
 * (`val checks by sourceSets.creating { ... }`), whose
 * srcDirs previously never became compiled roots, so
 * the set's files graded not-compiled SAFE.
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
// The moved-root shape before batch 143, and the bare
// custom set's main-like shape (batch 145): FixtureData
// grades as main code and TestOnlyTarget cascades.
const MOVED = { total: 11, grades: { REVIEW: 7, SAFE: 4 } };
const REPLACED = { total: 12, grades: { REVIEW: 4, SAFE: 4, KEEP: 4 } };
// Step 2: the stale file grades SAFE on the build proof
// (file + class + two methods) instead of like live code.
const REPLACED_NC = { total: 13, grades: { REVIEW: 2, SAFE: 7, KEEP: 4 } };
const NC_MOVED = { total: 12, grades: { SAFE: 8, REVIEW: 4 } };
const ADDITIVE = { total: 13, grades: { REVIEW: 4, SAFE: 5, KEEP: 4 } };
const KOTLIN_CTRL = { total: 5, grades: { KEEP: 4, SAFE: 1 } };
const PREF = { total: 6, grades: { REVIEW: 1, SAFE: 5 } };

// fixture: the FixtureData file (KEEP x4, in testFiles).
// moved: the FixtureData file grading as main code (not in
// testFiles). stale: a file outside the declared roots that
// still grades like live code because the not-compiled
// proof is void or another build system compiles it.
// staleNc: a not-compiled file grading SAFE on the build
// proof (file finding + class finding).
const PACKAGES = {
  'a-control-standard': { ...CTRL, fixture: 'src/test/java/com/example/FixtureData.java' },
  'b-maven-testdir': { ...CTRL, fixture: 'specs/com/example/FixtureData.java' },
  'c-maven-testdir-testnamed': { ...CTRL, fixture: 'specs/com/example/WorkerTest.java', fixtureClass: 'WorkerTest' },
  'd-gradle-testdir': { ...CTRL, fixture: 'verification/com/example/FixtureData.java' },
  'e-gradle-testdir-kts': { ...CTRL, fixture: 'specs/com/example/FixtureData.java' },
  'f-buildhelper-test': { ...CTRL, fixture: 'itests/com/example/FixtureData.java' },
  'g-gradle-suite': { ...CTRL, fixture: 'src/integrationTest/java/com/example/FixtureData.java' },
  'h-gradle-suite-custom': { ...CTRL, fixture: 'src/functionalCheck/java/com/example/FixtureData.java' },
  'i-maven-maindir-replace': { ...REPLACED_NC, fixture: 'src/test/java/com/example/FixtureData.java', staleNc: 'src/main/java/com/example/Old.java', staleClass: 'Old' },
  'j-gradle-maindir-replace': { ...REPLACED_NC, fixture: 'src/test/java/com/example/FixtureData.java', staleNc: 'src/main/java/com/example/Old.java', staleClass: 'Old' },
  'k-maven-maindir-property': { ...REPLACED_NC, fixture: 'src/test/java/com/example/FixtureData.java', staleNc: 'src/main/java/com/example/Old.java', staleClass: 'Old' },
  'l-buildhelper-main': { ...ADDITIVE, fixture: 'src/test/java/com/example/FixtureData.java' },
  'm-gradle-main-append': { ...ADDITIVE, fixture: 'src/test/java/com/example/FixtureData.java' },
  'n-maven-exclude': { ...REPLACED_NC, fixture: 'src/test/java/com/example/FixtureData.java', staleNc: 'src/main/java/com/example/Excluded.java', staleClass: 'Excluded' },
  'o-gradle-exclude': { ...REPLACED_NC, fixture: 'src/test/java/com/example/FixtureData.java', staleNc: 'src/main/java/com/example/Excluded.java', staleClass: 'Excluded' },
  'p-kotlin-testdir': { ...KOTLIN_CTRL, fixture: 'specs/com/example/FixtureData.kt', kotlin: true },
  'q-maven4-sources': { ...CTRL, fixture: 'specs/com/example/FixtureData.java' },
  'r-gradle-custom-ss': { ...MOVED, custom: 'checks/com/example/FixtureData.java' },
  's-maven-parent-testdir': { ...CTRL, fixture: 'child/specs/com/example/FixtureData.java' },
  't-gradle-testdir-var': { ...CTRL, fixture: 'specs/com/example/FixtureData.java' },
  'u-maven-mainclass-pref': { ...PREF, launcher: 'code/com/example/Boot.java', reason: /Maven main class/ },
  'v-entry-module-testmain': { total: 5, grades: { KEEP: 2, REVIEW: 1, SAFE: 2 }, entryModule: true },
  'w-gson-trap': { ...NC_MOVED, ncMoved: 'specs/com/example/FixtureData.java' },
  'x-buildhelper-mgmt': { ...NC_MOVED, ncMoved: 'itests/com/example/FixtureData.java' },
  'y-buildhelper-phasenone': { ...NC_MOVED, ncMoved: 'itests/com/example/FixtureData.java' },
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
  'ak-maven-gradle-agree': { ...REPLACED_NC, fixture: 'src/test/java/com/example/FixtureData.java', staleNc: 'src/main/java/com/example/Old.java', staleClass: 'Old' },
  'al-maven-gradle-disagree': { ...REPLACED, fixture: 'src/test/java/com/example/FixtureData.java', stale: 'src/main/java/com/example/Old.java', staleClass: 'Old' },
  'am-maven-exclude-referenced': { total: 11, grades: { REVIEW: 3, SAFE: 4, KEEP: 4 }, fixture: 'src/test/java/com/example/FixtureData.java', referenced: 'src/main/java/com/example/Excluded.java' },
  'an-gradle-kotlin-exclude': { total: 9, grades: { KEEP: 4, SAFE: 5 }, fixture: 'specs/com/example/FixtureData.kt', kotlin: true, staleNc: 'src/main/kotlin/com/example/Excluded.kt', staleClass: 'Excluded' },
  'ao-maven4-source-excludes': { total: 14, grades: { REVIEW: 2, SAFE: 8, KEEP: 4 }, fixture: 'src/test/java/com/example/FixtureData.java', staleNc: 'src/main/java/com/example/Excluded.java', staleClass: 'Excluded' },
  'ap-maven-compiler-includes': { total: 10, grades: { SAFE: 6, KEEP: 4 }, fixture: 'src/test/java/com/example/FixtureData.java', staleNc: 'src/main/java/com/example/Dead.java', staleClass: 'Dead' },
  'aq-gradle-compile-task-exclude': { total: 14, grades: { REVIEW: 2, SAFE: 8, KEEP: 4 }, fixture: 'src/test/java/com/example/FixtureData.java', staleNc: 'src/main/java/com/example/Excluded.java', staleClass: 'Excluded' },
  'ar-maven-unresolved-parent': { ...REPLACED, fixture: 'src/test/java/com/example/FixtureData.java', stale: 'src/main/java/com/example/Old.java', staleClass: 'Old' },
  'as-ant-void': { ...REPLACED, fixture: 'src/test/java/com/example/FixtureData.java', stale: 'src/main/java/com/example/Old.java', staleClass: 'Old' },
  'at-stale-test-root': { total: 14, grades: { KEEP: 4, REVIEW: 2, SAFE: 8 }, fixture: 'specs/com/example/FixtureData.java', staleNc: 'src/test/java/com/example/StaleData.java', staleClass: 'StaleData' },
  'au-gradle-unreadable-srcdirs': { ...REPLACED, fixture: 'src/test/java/com/example/FixtureData.java', stale: 'extra/com/example/Extra.java', staleClass: 'Extra' },
  'av-maven-kotlin-plugin': { total: 8, grades: { KEEP: 4, REVIEW: 2, SAFE: 2 }, fixture: 'src/test/kotlin/com/example/FixtureData.kt', kotlin: true, stale: 'src/main/java/com/example/Stray.kt', staleClass: 'Stray' },
  'aw-gradle-test-exclude': { total: 14, grades: { REVIEW: 2, SAFE: 8, KEEP: 4 }, fixture: 'src/test/java/com/example/FixtureData.java', staleNc: 'src/test/java/com/example/StaleData.java', staleClass: 'StaleData' },
  'ax-maven-test-excludes': { total: 14, grades: { REVIEW: 2, SAFE: 8, KEEP: 4 }, fixture: 'src/test/java/com/example/FixtureData.java', staleNc: 'src/test/java/com/example/StaleData.java', staleClass: 'StaleData' },
  'az-maven-exclude-string-ref': { total: 14, grades: { REVIEW: 4, SAFE: 6, KEEP: 4 }, fixture: 'src/test/java/com/example/FixtureData.java', stringRef: 'src/main/java/com/example/Excluded.java' },
  'ba-maven-module-info': { ...CTRL, fixture: 'src/test/java/com/example/FixtureData.java', moduleInfo: true },
  'bb-gradle-sourcesets-create': { total: 12, grades: { REVIEW: 2, SAFE: 3, KEEP: 7 }, fixture: 'src/test/java/com/example/FixtureData.java', createSet: 'src/tools/java/com/example/ToolMain.java' },
  'bc-gradle-kotlin-in-java-dir': { total: 12, grades: { REVIEW: 4, SAFE: 4, KEEP: 4 }, fixture: 'src/test/java/com/example/FixtureData.java', stale: 'src/main/java/com/example/KtHelper.kt', staleClass: 'KtHelper' },
  'bd-maven-antrun-copy-void': { ...REPLACED, fixture: 'src/test/java/com/example/FixtureData.java', stale: 'src/main/java/com/example/Old.java', staleClass: 'Old' },
  'be-gwt-void': { ...REPLACED, fixture: 'src/test/java/com/example/FixtureData.java', stale: 'src/main/java/com/example/Old.java', staleClass: 'Old' },
  'bf-maven-exec-replaces-excludes': { total: 13, grades: { REVIEW: 5, SAFE: 4, KEEP: 4 }, fixture: 'src/test/java/com/example/FixtureData.java', stale: 'src/main/java/com/example/Excluded.java', staleClass: 'Excluded' },
  'bg-gradle-suite-register': { ...CTRL, fixture: 'src/archUnit/java/com/example/FixtureData.java' },
  'bh-gradle-composite-void': { ...REPLACED, fixture: 'src/test/java/com/example/FixtureData.java', stale: 'src/main/java/com/example/Old.java', staleClass: 'Old' },
  'bi-gradle-custom-library': { total: 10, grades: { REVIEW: 7, SAFE: 3 }, customLibrary: 'tooling/com/example/ToolApi.java' },
  'bj-gradle-custom-toolmain': { total: 7, grades: { REVIEW: 3, SAFE: 4 }, customToolMain: 'tooling/com/example/ToolMain.java' },
  'bk-gradle-test-wired': { ...CTRL, fixture: 'checks/com/example/FixtureData.java' },
  'bl-gradle-test-wired-kts': { ...CTRL, fixture: 'src/integrationTest/java/com/example/FixtureData.java' },
  'bm-gradle-test-unwired': { ...MOVED, custom: 'checks/com/example/FixtureData.java' },
  'bn-gradle-testfixtures': { ...CTRL, fixture: 'fixturelib/com/example/FixtureData.java' },
  'bo-gradle-test-consumed': { ...CTRL, fixture: 'checks/com/example/FixtureData.java' },
  'bp-kotlin-test-wired': { ...KOTLIN_CTRL, fixture: 'checks/com/example/FixtureData.kt', kotlin: true },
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
    if (spec.custom) {
      const f = symbolFinding(result.findings, spec.custom, 'deadFixture');
      assert.ok(f && f.grade === 'SAFE', `${pkg}: a bare custom set grades main-like — its private helper grades SAFE`);
      const t = symbolFinding(result.findings, 'src/main/java/com/example/TestOnlyTarget.java', 'target');
      assert.ok(t && t.grade === 'REVIEW' && t.evidence.cascade, `${pkg}: what only the custom set calls cascades`);
      assert.equal(testFiles.has(path.join(dir, spec.custom)), false, `${pkg}: a bare custom set is not a test root`);
      const customFiles = (discovery.sourceRoots && discovery.sourceRoots.customFiles) || new Set();
      assert.ok(customFiles.has(path.join(dir, spec.custom)), `${pkg}: discovery classifies the file as bare custom`);
    }
    if (spec.customLibrary) {
      const customFiles = (discovery.sourceRoots && discovery.sourceRoots.customFiles) || new Set();
      assert.ok(customFiles.has(path.join(dir, spec.customLibrary)), `${pkg}: the tools set is bare custom`);
      const toolOnly = symbolFinding(result.findings, 'src/main/java/com/example/Helper.java', 'toolOnly');
      assert.ok(toolOnly && toolOnly.grade === 'REVIEW' && toolOnly.evidence.cascade,
        `${pkg}: no library conduit for a custom set — what only its public member calls cascades`);
      assert.equal(symbolFinding(result.findings, 'src/main/java/com/example/Helper.java', 'apiHelper'), undefined,
        `${pkg}: the shipped library's conduit still protects its own helpers`);
      const deadTool = symbolFinding(result.findings, spec.customLibrary, 'deadTool');
      assert.ok(deadTool && deadTool.grade === 'SAFE', `${pkg}: the custom set's dead private grades SAFE`);
    }
    if (spec.customToolMain) {
      const customFiles = (discovery.sourceRoots && discovery.sourceRoots.customFiles) || new Set();
      assert.ok(customFiles.has(path.join(dir, spec.customToolMain)), `${pkg}: the tools set is bare custom`);
      assert.equal(symbolFinding(result.findings, 'src/main/java/com/example/Deep.java', 'deep'), undefined,
        `${pkg}: a tool launcher does not strip the library conduit — the API helper stays live`);
      assert.equal(symbolFinding(result.findings, 'src/main/java/com/example/Deep.java', 'Deep'), undefined,
        `${pkg}: the API helper's class stays live through the conduit`);
      assert.equal(symbolFinding(result.findings, spec.customToolMain, 'ToolMain'), undefined,
        `${pkg}: the tool launcher itself is a live entry main`);
      assert.equal(symbolFinding(result.findings, 'src/main/java/com/example/Helper.java', 'help'), undefined,
        `${pkg}: what the tool launcher calls stays live`);
      const deadTool = symbolFinding(result.findings, spec.customToolMain, 'deadTool');
      assert.ok(deadTool && deadTool.grade === 'SAFE', `${pkg}: the tool's dead private grades SAFE`);
    }
    if (spec.stale) {
      const f = symbolFinding(result.findings, spec.stale, spec.staleClass);
      assert.ok(f && f.grade === 'REVIEW', `${pkg}: the proof is void or another build compiles it, so the file grades like live code`);
      const nc = (discovery.sourceRoots && discovery.sourceRoots.notCompiled) || new Map();
      assert.equal(nc.has(path.join(dir, spec.stale)), false, `${pkg}: no not-compiled candidate for the stale file`);
    }
    if (spec.staleNc) {
      const cls = symbolFinding(result.findings, spec.staleNc, spec.staleClass);
      assert.ok(cls && cls.grade === 'SAFE' && /not compiled/.test(cls.reason),
        `${pkg}: the not-compiled class grades SAFE on the build proof, got ${cls && cls.grade}`);
      const fileF = result.findings.find((f) => f.file === spec.staleNc && f.category === 'file');
      assert.ok(fileF && fileF.grade === 'SAFE' && /not compiled/.test(fileF.reason),
        `${pkg}: the not-compiled file grades SAFE, got ${fileF && fileF.grade}`);
      const nc = (discovery.sourceRoots && discovery.sourceRoots.notCompiled) || new Map();
      assert.ok(nc.has(path.join(dir, spec.staleNc)), `${pkg}: discovery records the not-compiled candidate`);
    }
    if (spec.ncMoved) {
      const cls = symbolFinding(result.findings, spec.ncMoved, 'FixtureData');
      assert.ok(cls && cls.grade === 'SAFE' && /not compiled/.test(cls.reason),
        `${pkg}: the never-compiled fixture grades SAFE on the build proof, got ${cls && cls.grade}`);
      const fileF = result.findings.find((f) => f.file === spec.ncMoved && f.category === 'file');
      assert.ok(fileF && fileF.grade === 'SAFE', `${pkg}: the never-compiled fixture file grades SAFE`);
      const t = symbolFinding(result.findings, 'src/main/java/com/example/TestOnlyTarget.java', 'target');
      assert.ok(t && t.grade === 'REVIEW' && t.evidence.cascade, `${pkg}: the target only the dead fixture called cascades`);
      assert.equal(testFiles.has(path.join(dir, spec.ncMoved)), false, `${pkg}: nothing classifies the moved file as test`);
    }
    if (spec.referenced) {
      assert.equal(symbolFinding(result.findings, spec.referenced, 'help'), undefined,
        `${pkg}: a referenced excluded source is implicitly compiled — its called member stays live`);
      assert.equal(symbolFinding(result.findings, spec.referenced, 'Excluded'), undefined,
        `${pkg}: the implicitly compiled class is live`);
      assert.equal(result.findings.find((f) => f.file === spec.referenced && f.category === 'file'), undefined,
        `${pkg}: no file finding for an implicitly compiled file`);
      const nc = (discovery.sourceRoots && discovery.sourceRoots.notCompiled) || new Map();
      assert.ok(nc.has(path.join(dir, spec.referenced)), `${pkg}: the candidate exists; liveness is grading's call`);
    }
    if (spec.moduleInfo) {
      assert.equal(result.findings.find((f) => f.file === 'src/main/java/module-info.java'), undefined,
        `${pkg}: module-info.java is a JPMS descriptor builds compile separately — never a finding`);
      const nc = (discovery.sourceRoots && discovery.sourceRoots.notCompiled) || new Map();
      assert.equal(nc.has(path.join(dir, 'src/main/java/module-info.java')), false, `${pkg}: no candidate for module-info.java`);
    }
    if (spec.createSet) {
      const nc = (discovery.sourceRoots && discovery.sourceRoots.notCompiled) || new Map();
      assert.equal(nc.has(path.join(dir, spec.createSet)), false, `${pkg}: sourceSets.create declares a compiled set`);
      assert.equal(result.findings.find((f) => f.file === spec.createSet && f.grade === 'SAFE'), undefined,
        `${pkg}: the created set's launcher grades as live code`);
      const customFiles = (discovery.sourceRoots && discovery.sourceRoots.customFiles) || new Set();
      assert.ok(customFiles.has(path.join(dir, spec.createSet)), `${pkg}: a created set with no Test wiring is bare custom`);
    }
    if (spec.stringRef) {
      const cls = symbolFinding(result.findings, spec.stringRef, 'Excluded');
      assert.ok(cls && cls.grade === 'REVIEW' && /not compiled/.test(cls.reason) && /string/.test(cls.reason),
        `${pkg}: a reflective string mention demotes the not-compiled class to REVIEW`);
      const fileF = result.findings.find((f) => f.file === spec.stringRef && f.category === 'file');
      assert.ok(fileF && fileF.grade === 'REVIEW', `${pkg}: the string mention demotes the file finding too`);
    }
    if (spec.launcher) {
      const got = discovery.entries.get(path.join(dir, spec.launcher));
      assert.ok(got && spec.reason.test(got), `${pkg}: the declared main root's Boot registers, got ${got}`);
      assert.equal(discovery.entries.has(path.join(dir, 'src/main/java/com/example/Boot.java')), false,
        `${pkg}: the stale src/main copy does not register`);
      assert.equal(symbolFinding(result.findings, spec.launcher, 'Boot'), undefined,
        `${pkg}: the registered launcher class is never a class finding`);
      const stale = symbolFinding(result.findings, 'src/main/java/com/example/Boot.java', 'Boot');
      assert.ok(stale && stale.grade === 'SAFE' && /not compiled/.test(stale.reason),
        `${pkg}: the stale copy is not compiled and grades SAFE on the build proof`);
      const staleFile = result.findings.find((f) => f.file === 'src/main/java/com/example/Boot.java' && f.category === 'file');
      assert.ok(staleFile && staleFile.grade === 'SAFE', `${pkg}: the stale copy's file grades SAFE`);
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
