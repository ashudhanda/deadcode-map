'use strict';

/**
 * Batch 126: Kotlin support. The FP rate on SAFE is the claim that
 * matters. Every live symbol in the Kotlin fixture must NOT be
 * flagged SAFE; every planted dead item must be found at its
 * designed grade.
 *
 * These tests run with kotlinSafe: true (and javaSafe: true for
 * the mixed package) — they measure the Kotlin grading engine
 * itself. By default Kotlin SAFE is OFF, mirroring the Java gate
 * (batch 9): a plain scan reports Kotlin private findings at
 * REVIEW at most, with the gate named in the reason; see the
 * 'kotlin: SAFE is off by default' test below.
 *
 * Measured before this batch (probe at
 * hidden_files/kotlin-measure-2026-12-18/, each package scanned as
 * its own root at batch 124 with --java-safe): 5 findings total,
 * all Java — every .kt file was invisible (.kt not in CODE_EXTS,
 * no parse-kotlin.js). 19 planted Kotlin items were missed, and
 * mixed Java/Kotlin repos got no interop evidence (Kotlin callers
 * invisible, Java facade calls credited nothing, Gradle MainKt
 * mainClass resolved to no entry). False-SAFE was 0 only because
 * invisibility is fail-open.
 *
 * Expected grades are designed in
 * hidden_files/kotlin-fixture-design-2026-12-18.md, which also
 * lists the sharp proofs and the flagged uncertainties (cascade
 * crediting, class-finding emission, data-class property grade,
 * annotated-private KEEP, stereotype ceiling, dead expect/actual
 * pair, Java field crediting from Kotlin, delegated properties).
 *
 * Grading rules pinned here: private declarations are
 * SAFE-eligible only with kotlinSafe; internal/public/protected
 * grade REVIEW at most; Kotlin files never get file-level
 * findings; capitalized unused imports grade SAFE (gated),
 * lowercase unused imports REVIEW, KDoc links count as import
 * use; a top-level fun main (or a Gradle mainClass) makes its
 * file an entry while dead privates inside still surface;
 * data-class properties and override functions never grade SAFE;
 * expect/actual never grade SAFE; .main.kts scripts parse as
 * code while build.gradle.kts stays config; a file with parse
 * ERROR nodes (the when-guard in Broken.kt) fails open with no
 * findings at all.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const { discover } = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'kotlin-basic');

const A_MAIN = 'src/main/kotlin/com/example/Main.kt';
const A_SERVICE = 'src/main/kotlin/com/example/Service.kt';
const A_UTIL = 'src/main/kotlin/com/example/Util.kt';
const A_CALLER = 'src/main/kotlin/com/example/Caller.kt';
const A_DEAD = 'src/main/kotlin/com/example/Dead.kt';
const A_LAUNCHER = 'src/main/kotlin/com/example/Launcher.kt';
const A_DATA = 'src/main/kotlin/com/example/Data.kt';
const A_SHAPES = 'src/main/kotlin/com/example/Shapes.kt';
const A_OPS = 'src/main/kotlin/com/example/Ops.kt';
const A_VEC = 'src/main/kotlin/com/example/math/Vec.kt';
const A_BROKEN = 'src/main/kotlin/com/example/Broken.kt';
const A_TEST = 'src/test/kotlin/com/example/ServiceTest.kt';

const B_JAVA = 'src/main/java/com/example/JavaSide.java';
const B_KOTLIN = 'src/main/kotlin/com/example/KotlinSide.kt';
const B_MAIN = 'src/main/kotlin/com/example/Main.kt';
const B_FACADE = 'src/main/kotlin/com/example/Facade.kt';

const C_APP = 'src/main/kotlin/com/example/App.kt';
const C_CONTROLLER = 'src/main/kotlin/com/example/HelloController.kt';
const C_SERVICE = 'src/main/kotlin/com/example/GreeterService.kt';
const C_PLAIN = 'src/main/kotlin/com/example/PlainHelper.kt';

const D_COMMON = 'src/commonMain/kotlin/com/example/Platform.kt';
const D_JVM = 'src/jvmMain/kotlin/com/example/PlatformJvm.kt';
const D_IOS = 'src/iosMain/kotlin/com/example/PlatformIos.kt';

const E_MAIN = 'src/Main.kt';
const E_DEAD = 'src/Dead.kt';
const E_UTIL = 'src/Util.kt';

const F_SCRIPT = 'scripts/job.main.kts';

function findingsFor(pkg, opts) {
  return scan(path.join(FIXTURE, pkg), { kotlinSafe: true, javaSafe: true, ...opts }).findings;
}

function bySymbol(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

function gradeCounts(findings) {
  const grades = {};
  for (const f of findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
  return grades;
}

const PACKAGES = {
  'a-kotlin-app': { total: 63, grades: { SAFE: 27, REVIEW: 31, KEEP: 5 } }, // batch 133: 62/30 before — utilUsed cascades behind the dead callUtil
  // Batch 128: b-mixed carries a Kotlin Gradle build, so its
  // module is proven complete and the dead internal grades SAFE.
  'b-mixed': { total: 5, grades: { SAFE: 4, REVIEW: 1 } },
  'c-spring-kotlin': { total: 8, grades: { SAFE: 1, REVIEW: 5, KEEP: 2 } },
  'd-kmp': { total: 7, grades: { SAFE: 3, REVIEW: 4 } },
  'e-plain': { total: 6, grades: { SAFE: 3, REVIEW: 3 } },
  'f-script': { total: 2, grades: { SAFE: 1, REVIEW: 1 } },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`kotlin-basic ${pkg}: designed totals per package`, () => {
    const f = findingsFor(pkg);
    assert.equal(f.length, spec.total,
      `${pkg} total: got ${JSON.stringify(f.map((x) => `${x.grade}:${x.category}:${x.file}:${x.symbol || ''}`))}`);
    assert.deepEqual(gradeCounts(f), spec.grades, `${pkg} grades`);
  });
}

test('a-kotlin-app: planted dead privates are found at SAFE', () => {
  const f = findingsFor('a-kotlin-app');
  // Top-level privates (fun, val, const, recursion-only, arity-2
  // overload, cascade pair, suspend, inline, delegated).
  for (const symbol of ['deadTopLevel', 'recursiveDead', 'format', 'cascadeOuter',
    'cascadeInner', 'suspendDead', 'inlineDead']) {
    assert.equal(bySymbol(f, A_MAIN, symbol).grade, 'SAFE', `${symbol} must be SAFE`);
    assert.equal(bySymbol(f, A_MAIN, symbol).category, 'function', `${symbol} must be a function finding`);
  }
  for (const symbol of ['deadTopVal', 'DEAD_CONST', 'lazyDead']) {
    assert.equal(bySymbol(f, A_MAIN, symbol).grade, 'SAFE', `${symbol} must be SAFE`);
    assert.equal(bySymbol(f, A_MAIN, symbol).category, 'variable', `${symbol} must be a variable finding`);
  }
  // The arity-1 overload has no finding: format/2 is the only
  // `format` finding, and it is the dead one.
  assert.equal(f.filter((x) => x.file === A_MAIN && x.symbol === 'format').length, 1,
    'only format/2 may be flagged');
  // Member privates, the unused local, and the private nested class.
  assert.equal(bySymbol(f, A_SERVICE, 'deadMethod').grade, 'SAFE');
  assert.equal(bySymbol(f, A_SERVICE, 'deadMethod').category, 'method');
  assert.equal(bySymbol(f, A_SERVICE, 'deadField').grade, 'SAFE');
  assert.equal(bySymbol(f, A_SERVICE, 'deadField').category, 'variable');
  assert.equal(bySymbol(f, A_SERVICE, 'unusedLocal').grade, 'SAFE');
  // Classes grade REVIEW even when private (Java precedent: a class
  // is never proven dead in this batch — reflection and framework
  // instantiation reach classes by name).
  assert.equal(bySymbol(f, A_SERVICE, 'NestedDead').grade, 'REVIEW');
  assert.equal(bySymbol(f, A_SERVICE, 'NestedDead').category, 'class');
  // Scope: Service.tick is called, OtherService.tick is not — exactly
  // one tick finding, and it is SAFE.
  const ticks = f.filter((x) => x.file === A_SERVICE && x.symbol === 'tick');
  assert.equal(ticks.length, 1, 'only OtherService.tick may be flagged');
  assert.equal(ticks[0].grade, 'SAFE');
  // File scope: Util.kt's formatTag is dead even though Main.kt has
  // a live private with the same name and arity.
  assert.equal(bySymbol(f, A_UTIL, 'formatTag').grade, 'SAFE');
  assert.equal(bySymbol(f, A_UTIL, 'utilPrivateDead').grade, 'SAFE');
  // Orphan file: privates surface as symbol findings, no file finding.
  assert.equal(bySymbol(f, A_DEAD, 'orphanPrivate').grade, 'SAFE');
  assert.equal(bySymbol(f, A_DEAD, 'orphanVal').grade, 'SAFE');
  assert.equal(bySymbol(f, A_DEAD, 'orphanPrivateMethod').grade, 'SAFE');
  assert.equal(bySymbol(f, A_DEAD, 'PrivateOrphanClass').grade, 'REVIEW');
  // Dead privates inside entry files and data classes still surface.
  assert.equal(bySymbol(f, A_LAUNCHER, 'launcherDead').grade, 'SAFE');
  assert.equal(bySymbol(f, A_DATA, 'deadPointHelper').grade, 'SAFE');
  // Unused private operator / infix / extension surface too.
  assert.equal(bySymbol(f, A_OPS, 'minus').grade, 'SAFE');
  assert.equal(bySymbol(f, A_OPS, 'unusedInfix').grade, 'SAFE');
  assert.equal(bySymbol(f, A_OPS, 'unusedExt').grade, 'SAFE');
  // A dead private member of an object literal surfaces; the
  // object literal's live members never do (okio measurement:
  // object-literal members double-collected as local functions
  // graded SAFE — this pins the fix).
  assert.equal(bySymbol(f, A_OPS, 'deadObjectHelper').grade, 'SAFE');
  assert.equal(bySymbol(f, A_OPS, 'next'), undefined);
  assert.equal(bySymbol(f, A_OPS, 'n'), undefined);
  // Unused capitalized imports (incl. the aliased one).
  assert.equal(bySymbol(f, A_MAIN, 'UUID').grade, 'SAFE');
  assert.equal(bySymbol(f, A_MAIN, 'UUID').category, 'import');
  assert.equal(bySymbol(f, A_MAIN, 'HMap').grade, 'SAFE');
  assert.equal(bySymbol(f, A_MAIN, 'HMap').category, 'import');
});

test('a-kotlin-app: SAFE false-positive rate is 0%', () => {
  const f = findingsFor('a-kotlin-app');
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set([
    `import:${A_MAIN}:UUID`, `import:${A_MAIN}:HMap`,
    `function:${A_MAIN}:deadTopLevel`, `variable:${A_MAIN}:deadTopVal`,
    `variable:${A_MAIN}:DEAD_CONST`, `function:${A_MAIN}:recursiveDead`,
    `function:${A_MAIN}:format`, `function:${A_MAIN}:cascadeOuter`,
    `function:${A_MAIN}:cascadeInner`, `function:${A_MAIN}:suspendDead`,
    `function:${A_MAIN}:inlineDead`, `variable:${A_MAIN}:lazyDead`,
    `variable:${A_SERVICE}:unusedLocal`, `method:${A_SERVICE}:deadMethod`,
    `variable:${A_SERVICE}:deadField`,
    `method:${A_SERVICE}:tick`,
    `function:${A_UTIL}:formatTag`, `function:${A_UTIL}:utilPrivateDead`,
    `function:${A_DEAD}:orphanPrivate`, `variable:${A_DEAD}:orphanVal`,
    `method:${A_DEAD}:orphanPrivateMethod`,
    `function:${A_LAUNCHER}:launcherDead`,
    `method:${A_DATA}:deadPointHelper`,
    `method:${A_OPS}:minus`, `function:${A_OPS}:unusedInfix`,
    `function:${A_OPS}:unusedExt`, `function:${A_OPS}:deadObjectHelper`,
  ]);
  assert.equal(safe.length, expectedSafe.size,
    `expected ${expectedSafe.size} SAFE findings, got ${safe.length}: ${JSON.stringify(safe.map((s) => `${s.category}:${s.file}:${s.symbol || ''}`))}`);
  for (const s of safe) {
    const key = `${s.category}:${s.file}${s.symbol ? ':' + s.symbol : ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
});

test('a-kotlin-app: live symbols are never flagged', () => {
  const f = findingsFor('a-kotlin-app');
  for (const [file, symbol] of [
    // Entry + called top-levels; template / callable-ref / trailing
    // lambda / operator-import credits.
    [A_MAIN, 'main'], [A_MAIN, 'usedHelper'], [A_MAIN, 'liveTopVal'],
    [A_MAIN, 'formatTag'], [A_MAIN, 'templateLabel'], [A_MAIN, 'refTarget'],
    [A_MAIN, 'runTwice'], [A_MAIN, 'withParam'], [A_MAIN, 'suspendLive'],
    [A_MAIN, 'File'], [A_MAIN, 'LocalDate'], [A_MAIN, 'Vec'], [A_MAIN, 'plus'],
    // Members with live callers / readers.
    [A_SERVICE, 'Service'], [A_SERVICE, 'live'], [A_SERVICE, 'helper'],
    [A_SERVICE, 'liveField'],
    [A_LAUNCHER, 'Launcher'], [A_LAUNCHER, 'launcherHelper'],
    // Data class: x read + destructured, y destructured only.
    [A_DATA, 'Point'], [A_DATA, 'x'], [A_DATA, 'y'], [A_DATA, 'doubledX'],
    // Supertype credit (the dispatched override is asserted by
    // count below: Shapes.kt holds two `greet` overrides).
    // UnusedGreeter is credited by its implementer's supertype
    // reference — the implementer itself carries the REVIEW, so
    // the pair is surfaced once, at the actionable unit.
    [A_SHAPES, 'Greeter'], [A_SHAPES, 'FriendlyGreeter'], [A_SHAPES, 'UnusedGreeter'],
    [A_SHAPES, 'Base'], [A_SHAPES, 'Child'], [A_SHAPES, 'run'],
    // Operator / infix / extension uses in the same file.
    [A_OPS, 'Meter'], [A_OPS, 'n'], [A_OPS, 'value'], [A_OPS, 'doubled'],
    [A_OPS, 'plus'], [A_OPS, 'opsDemo'], [A_OPS, 'shl2'], [A_OPS, 'bang'],
    [A_VEC, 'Vec'], [A_VEC, 'x'], [A_VEC, 'plus'],
  ]) {
    assert.equal(bySymbol(f, file, symbol), undefined, `${file}:${symbol} must not be flagged`);
  }
});

test('a-kotlin-app: visibility ceiling, guards and keeps are never SAFE', () => {
  const f = findingsFor('a-kotlin-app');
  // internal / public / protected: REVIEW at most.
  for (const [file, symbol] of [
    [A_MAIN, 'internalDead'], [A_MAIN, 'publicDead'], [A_MAIN, 'PUBLIC_CONST'],
    [A_MAIN, 'entrySuspend'], [A_SERVICE, 'internalDeadMethod'],
    [A_SERVICE, 'publicDeadMethod'], [A_SERVICE, 'create'], [A_SERVICE, 'Companion'],
    [A_SERVICE, 'OtherService'], [A_SERVICE, 'go'],
    [A_UTIL, 'internalUtil'], [A_CALLER, 'callUtil'],
    // Batch 133: utilUsed's only caller is the dead callUtil, so
    // it surfaces as a REVIEW cascade instead of staying live.
    [A_UTIL, 'utilUsed'],
    [A_DEAD, 'orphanFunction'], [A_DEAD, 'OrphanClass'], [A_DEAD, 'orphanMethod'],
    [A_DATA, 'UnusedData'],
    [A_SHAPES, 'UnusedGreeterImpl'], [A_SHAPES, 'greet'], [A_SHAPES, 'protectedDead'],
    [A_OPS, 'publicExt'], [A_OPS, 'objectDemo'], [A_VEC, 'minus'],
  ]) {
    assert.equal(bySymbol(f, file, symbol).grade, 'REVIEW', `${file}:${symbol} must be REVIEW`);
  }
  // Shapes.kt holds two `greet` overrides: FriendlyGreeter's is
  // dispatched through the interface (no finding), UnusedGreeterImpl's
  // is not — exactly one greet finding, REVIEW, never SAFE.
  const greets = f.filter((x) => x.file === A_SHAPES && x.symbol === 'greet');
  assert.equal(greets.length, 1, 'only the undispatched override may be flagged');
  assert.equal(greets[0].grade, 'REVIEW');
  assert.match(greets[0].reason, /override/i,
    'the override REVIEW reason names the dispatch risk');
  // Lowercase unused import: REVIEW (operator/extension conventions
  // can use it invisibly).
  assert.equal(bySymbol(f, A_MAIN, 'abs').grade, 'REVIEW');
  assert.equal(bySymbol(f, A_MAIN, 'abs').category, 'import');
  // Write-only field, unused parameter: REVIEW, never SAFE.
  assert.equal(bySymbol(f, A_SERVICE, 'writeOnlyField').grade, 'REVIEW');
  assert.equal(bySymbol(f, A_MAIN, 'unusedParam').grade, 'REVIEW');
  // An author-suppressed property is REVIEW even with --kotlin-safe.
  const suppressed = bySymbol(f, A_MAIN, 'suppressedVal');
  assert.equal(suppressed.grade, 'REVIEW', 'suppressedVal must be REVIEW, not SAFE');
  assert.match(suppressed.reason, /Suppress/, 'suppressed REVIEW reason names the marker');
  // Annotated private member: KEEP (Java any-annotation precedent).
  assert.equal(bySymbol(f, A_MAIN, 'annotatedDead').grade, 'KEEP');
  // Data-class properties: REVIEW, never SAFE (generated
  // equals/hashCode/toString/copy/componentN read them).
  assert.equal(bySymbol(f, A_DATA, 'label').grade, 'REVIEW');
  assert.equal(bySymbol(f, A_DATA, 'a').grade, 'REVIEW');
});

test('a-kotlin-app: test sources are KEEP at most, never SAFE', () => {
  const f = findingsFor('a-kotlin-app');
  assert.equal(bySymbol(f, A_TEST, 'ServiceTest').grade, 'KEEP');
  assert.equal(bySymbol(f, A_TEST, 'testLive').grade, 'KEEP');
  assert.equal(bySymbol(f, A_TEST, 'testHelper').grade, 'KEEP');
  assert.equal(bySymbol(f, A_TEST, 'deadInTest').grade, 'KEEP');
  assert.equal(f.filter((x) => x.file === A_TEST && x.grade === 'SAFE').length, 0);
});

test('kotlin: a file with parse ERROR nodes fails open, other files unaffected', () => {
  const f = findingsFor('a-kotlin-app');
  // Broken.kt is deliberately invalid Kotlin: no findings at all,
  // not even for the planted dead private.
  assert.equal(f.filter((x) => x.file === A_BROKEN).length, 0,
    `Broken.kt must yield no findings, got: ${JSON.stringify(f.filter((x) => x.file === A_BROKEN).map((x) => `${x.file}:${x.symbol || ''}`))}`);
  assert.equal(bySymbol(f, A_BROKEN, 'deadInBroken'), undefined);
  assert.equal(bySymbol(f, A_BROKEN, 'classify'), undefined);
  // Fail-open is per file: the rest of the package still grades.
  assert.equal(bySymbol(f, A_MAIN, 'deadTopLevel').grade, 'SAFE');
});

test('kotlin: top-level main and Gradle mainClass register entries', () => {
  const aDir = path.join(FIXTURE, 'a-kotlin-app');
  const aDiscovery = discover(aDir, {});
  const mainReason = aDiscovery.entries.get(path.join(aDir, A_MAIN));
  assert.ok(mainReason && /main/i.test(mainReason),
    `Main.kt must be a main entry, got ${mainReason}`);
  const launcherReason = aDiscovery.entries.get(path.join(aDir, A_LAUNCHER));
  assert.ok(launcherReason && /main class/i.test(launcherReason),
    `Launcher.kt must be a Gradle main-class entry, got ${launcherReason}`);
  // A plain package with no build file still gets its main entry.
  const eDir = path.join(FIXTURE, 'e-plain');
  const eDiscovery = discover(eDir, {});
  const eReason = eDiscovery.entries.get(path.join(eDir, E_MAIN));
  assert.ok(eReason && /main/i.test(eReason),
    `e-plain Main.kt must be a main entry, got ${eReason}`);
  // The Spring app file is an entry (discovery names it by its
  // app basename; the graph additionally registers it through its
  // runApplication main — the c-package findings above prove the
  // entry treatment end to end).
  const cDir = path.join(FIXTURE, 'c-spring-kotlin');
  const cDiscovery = discover(cDir, {});
  const cReason = cDiscovery.entries.get(path.join(cDir, C_APP));
  assert.ok(cReason && /main|app/i.test(cReason),
    `App.kt must be an entry, got ${cReason}`);
  // The .main.kts script is an executable entry.
  const fDir = path.join(FIXTURE, 'f-script');
  const fDiscovery = discover(fDir, {});
  assert.ok(fDiscovery.entries.has(path.join(fDir, F_SCRIPT)),
    'job.main.kts must be registered as an entry');
});

test('kotlin: SAFE is off by default — Kotlin findings are REVIEW at most', () => {
  const f = scan(path.join(FIXTURE, 'a-kotlin-app'), {}).findings;
  assert.equal(f.length, 63, 'the gate withholds the verdict, never the finding');
  assert.deepEqual(gradeCounts(f), { REVIEW: 58, KEEP: 5 }); // batch 133: 57 before — utilUsed cascades at REVIEW
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0,
    `default scan must find 0 SAFE on the Kotlin fixture, got: ${JSON.stringify(f.filter((x) => x.grade === 'SAFE').map((x) => `${x.file}:${x.symbol || ''}`))}`);
  // The planted dead items are still reported — at REVIEW, with the
  // gate named in the reason.
  for (const symbol of ['deadTopLevel', 'deadTopVal', 'recursiveDead']) {
    const found = bySymbol(f, A_MAIN, symbol);
    assert.equal(found.grade, 'REVIEW', `${symbol} must be REVIEW by default`);
    assert.match(found.reason, /Kotlin SAFE is disabled by default/,
      `${symbol} must name the gate in its reason`);
  }
  assert.equal(bySymbol(f, A_MAIN, 'UUID').grade, 'REVIEW',
    'an unused capitalized Kotlin import must be REVIEW by default');
  assert.equal(bySymbol(f, A_SERVICE, 'deadMethod').grade, 'REVIEW',
    'a dead Kotlin private method must be REVIEW by default');
  // Non-gated grades do not move.
  assert.equal(bySymbol(f, A_MAIN, 'internalDead').grade, 'REVIEW');
  assert.equal(bySymbol(f, A_MAIN, 'annotatedDead').grade, 'KEEP');
  assert.equal(bySymbol(f, A_DATA, 'label').grade, 'REVIEW');
});

test('b-mixed: Java/Kotlin interop credits both directions', () => {
  const f = findingsFor('b-mixed');
  // Kotlin callers credit Java methods across files: no finding (in
  // the pre-batch probe these graded REVIEW for lack of evidence).
  for (const symbol of ['JavaSide', 'calledFromKotlin', 'packagePrivateFromKotlin',
    'javaStatic', 'callsKotlin', 'callsFacade']) {
    assert.equal(bySymbol(f, B_JAVA, symbol), undefined, `${symbol} must not be flagged`);
  }
  // The Java field read from Kotlin (`j.javaField`) is credited
  // by the cross-file member-read channel (batch 127, Kotlin
  // step 2): no finding.
  assert.equal(bySymbol(f, B_JAVA, 'javaField'), undefined,
    'a Java field read from Kotlin must not be flagged');
  assert.equal(bySymbol(f, B_JAVA, 'deadPrivate').grade, 'SAFE');
  // Java facade calls credit Kotlin top-level functions, including
  // the @file:JvmName variant.
  assert.equal(bySymbol(f, B_KOTLIN, 'kotlinHelper'), undefined,
    'KotlinSideKt.kotlinHelper() must credit kotlinHelper');
  assert.equal(bySymbol(f, B_FACADE, 'facadeHelper'), undefined,
    'MathFacade.facadeHelper() must credit facadeHelper');
  assert.equal(bySymbol(f, B_KOTLIN, 'kotlinMain'), undefined);
  assert.equal(bySymbol(f, B_MAIN, 'main'), undefined);
  // Kotlin grading still applies inside the mixed package.
  assert.equal(bySymbol(f, B_KOTLIN, 'kotlinDead').grade, 'SAFE');
  // Batch 128: the package's Gradle build proves the module
  // complete, so the dead internal grades SAFE (was REVIEW
  // while module boundaries were unproven).
  assert.equal(bySymbol(f, B_KOTLIN, 'kotlinInternal').grade, 'SAFE');
  assert.equal(bySymbol(f, B_FACADE, 'facadeDead').grade, 'SAFE');
  assert.equal(bySymbol(f, B_FACADE, 'facadePublicDead').grade, 'REVIEW');
});

test('c-spring-kotlin: framework keeps and the stereotype ceiling', () => {
  const f = findingsFor('c-spring-kotlin');
  // The controller and its annotated handler are KEEP. App and
  // GreeterService are credited by real type references
  // (runApplication<App>(), the injected constructor property),
  // so they carry no finding at all — used code is used, framework
  // or not.
  assert.equal(bySymbol(f, C_APP, 'App'), undefined);
  assert.equal(bySymbol(f, C_CONTROLLER, 'HelloController').grade, 'KEEP');
  assert.equal(bySymbol(f, C_CONTROLLER, 'hello').grade, 'KEEP');
  assert.equal(bySymbol(f, C_SERVICE, 'GreeterService'), undefined);
  // Live wiring: main entry, injected property, called helpers.
  assert.equal(bySymbol(f, C_APP, 'main'), undefined);
  assert.equal(bySymbol(f, C_CONTROLLER, 'service'), undefined);
  assert.equal(bySymbol(f, C_CONTROLLER, 'greet'), undefined);
  assert.equal(bySymbol(f, C_SERVICE, 'greet'), undefined);
  // Private members of stereotype classes: REVIEW at most (Java
  // @Service precedent) — never SAFE.
  assert.equal(bySymbol(f, C_CONTROLLER, 'deadHandlerHelper').grade, 'REVIEW');
  assert.equal(bySymbol(f, C_CONTROLLER, 'unusedField').grade, 'REVIEW');
  assert.equal(bySymbol(f, C_SERVICE, 'deadServiceHelper').grade, 'REVIEW');
  // The plain contrast class proves the ceiling is scoped: its dead
  // private grades SAFE in the same package.
  assert.equal(bySymbol(f, C_PLAIN, 'plainDead').grade, 'SAFE');
  assert.equal(bySymbol(f, C_PLAIN, 'plainLive'), undefined);
  assert.equal(bySymbol(f, C_PLAIN, 'PlainHelper').grade, 'REVIEW');
  assert.equal(bySymbol(f, C_PLAIN, 'run').grade, 'REVIEW');
});

test('d-kmp: expect/actual pairing credits live pairs, never grades SAFE', () => {
  const f = findingsFor('d-kmp');
  // Live pair: expect called from greet, actuals credited by pairing.
  for (const [file, symbol] of [
    [D_COMMON, 'platformName'], [D_COMMON, 'platformVersion'],
    [D_JVM, 'platformName'], [D_JVM, 'platformVersion'],
    [D_IOS, 'platformName'], [D_IOS, 'platformVersion'],
  ]) {
    assert.equal(bySymbol(f, file, symbol), undefined, `${file}:${symbol} must not be flagged`);
  }
  // Dead pair: REVIEW on the expect and both actuals, never SAFE.
  assert.equal(bySymbol(f, D_COMMON, 'unusedPlatform').grade, 'REVIEW');
  assert.equal(bySymbol(f, D_JVM, 'unusedPlatform').grade, 'REVIEW');
  assert.equal(bySymbol(f, D_IOS, 'unusedPlatform').grade, 'REVIEW');
  // Ordinary grading still applies in common and platform code.
  assert.equal(bySymbol(f, D_COMMON, 'greet').grade, 'REVIEW');
  assert.equal(bySymbol(f, D_COMMON, 'deadCommon').grade, 'SAFE');
  assert.equal(bySymbol(f, D_COMMON, 'deadCommonVal').grade, 'SAFE');
  assert.equal(bySymbol(f, D_JVM, 'deadJvm').grade, 'SAFE');
});

test('e-plain: no build file, visibility grading only', () => {
  const f = findingsFor('e-plain');
  assert.equal(bySymbol(f, E_MAIN, 'main'), undefined);
  assert.equal(bySymbol(f, E_MAIN, 'live'), undefined);
  assert.equal(bySymbol(f, E_MAIN, 'deadPrivate').grade, 'SAFE');
  assert.equal(bySymbol(f, E_MAIN, 'deadVal').grade, 'SAFE');
  assert.equal(bySymbol(f, E_MAIN, 'deadPublic').grade, 'REVIEW');
  assert.equal(bySymbol(f, E_DEAD, 'orphanPrivate').grade, 'SAFE');
  assert.equal(bySymbol(f, E_DEAD, 'orphan').grade, 'REVIEW');
  assert.equal(bySymbol(f, E_UTIL, 'internalPlain').grade, 'REVIEW');
});

test('f-script: .main.kts parses as code, build scripts stay config', () => {
  const f = findingsFor('f-script');
  assert.equal(bySymbol(f, F_SCRIPT, 'runJob'), undefined);
  assert.equal(bySymbol(f, F_SCRIPT, 'liveScriptVal'), undefined);
  assert.equal(bySymbol(f, F_SCRIPT, 'deadScriptHelper').grade, 'SAFE');
  assert.equal(bySymbol(f, F_SCRIPT, 'scriptPublicDead').grade, 'REVIEW');
  assert.equal(f.filter((x) => x.file.endsWith('.gradle.kts')).length, 0,
    'build.gradle.kts / settings.gradle.kts must produce no findings');
});

test('kotlin: no Kotlin file is a dead file, build scripts are silent everywhere', () => {
  for (const pkg of Object.keys(PACKAGES)) {
    const f = findingsFor(pkg);
    assert.equal(
      f.filter((x) => x.category === 'file' && (x.file.endsWith('.kt') || x.file.endsWith('.kts'))).length,
      0, `${pkg}: Kotlin files are never dead-file candidates in this batch`);
    assert.equal(f.filter((x) => x.file.endsWith('.gradle.kts')).length, 0,
      `${pkg}: Gradle build scripts must produce no findings`);
  }
});

test('kotlin-basic: every Kotlin source file is present and non-empty', () => {
  // Guards the fixture itself: a renamed or emptied file would
  // silently shrink the designed totals above.
  for (const [pkg, files] of Object.entries({
    'a-kotlin-app': [A_MAIN, A_SERVICE, A_UTIL, A_CALLER, A_DEAD, A_LAUNCHER,
      A_DATA, A_SHAPES, A_OPS, A_VEC, A_BROKEN, A_TEST],
    'b-mixed': [B_JAVA, B_KOTLIN, B_MAIN, B_FACADE],
    'c-spring-kotlin': [C_APP, C_CONTROLLER, C_SERVICE, C_PLAIN],
    'd-kmp': [D_COMMON, D_JVM, D_IOS],
    'e-plain': [E_MAIN, E_DEAD, E_UTIL],
    'f-script': [F_SCRIPT],
  })) {
    for (const file of files) {
      const text = fs.readFileSync(path.join(FIXTURE, pkg, file), 'utf8');
      assert.ok(text.trim().length > 0, `${pkg}/${file} must exist and be non-empty`);
    }
  }
});
