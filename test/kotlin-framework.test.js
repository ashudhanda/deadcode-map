'use strict';

/**
 * Batch 130: Kotlin framework packs — Spring/JUnit5/Compose entry
 * shapes, CDI/JAX-RS stereotypes, Ktor modules, AndroidManifest
 * components, and the JVM entry-main rules.
 *
 * Measured before this batch (probe at
 * hidden_files/kotlin-framework-measure-2026-12-19/, each package
 * scanned as its own root at batch 129 with --kotlin-safe
 * --java-safe):
 * - c-compose: 7 findings. A private @Composable called from a
 *   live composable chain (HomeHeader) and one called only from
 *   a @Preview (PreviewOnlyHelper) both emitted KEEP findings —
 *   the annotated-KEEP rule had no arity guard, unlike every
 *   demotion below it, so called annotated privates reported as
 *   findings. HomePreview graded REVIEW (tooling-invoked, but no
 *   pack named @Preview); MainActivity graded REVIEW (no
 *   manifest reader).
 * - d-ktor: the application.conf module function graded REVIEW
 *   (public, unreferenced) — Ktor loads it by reflection, but no
 *   reader parsed application.conf.
 * - e-android: Room's @PrimaryKey field kept via Spring's
 *   "Primary" (substring decorator matching); @Database/@Module
 *   classes and @Provides methods graded REVIEW; manifest-named
 *   classes graded REVIEW.
 * - f-micro: @Singleton/@ApplicationScoped/@Path private members
 *   graded SAFE (no stereotype ceiling for the Jakarta
 *   annotations — Spring equivalents grade REVIEW); the
 *   @ApplicationScoped class kept via Spring's "Scope" substring;
 *   the JAX-RS @GET method graded REVIEW.
 * - g-mains / Java: an entry main's `args` graded REVIEW, and a
 *   Java `public static void main` plus its class graded REVIEW.
 *
 * Fixes pinned here: the annotated/native/serialization KEEPs
 * carry the batch-46 arity guard (a method live code calls gets
 * no finding); decorator matching is boundary-aware; the
 * cdi-jaxrs and android packs name the Jakarta/Micronaut and
 * Android annotations; application.conf/yaml Ktor modules and
 * AndroidManifest components register as framework entries;
 * entry mains (Kotlin and Java) and their parameters are never
 * findings. Controls prove the ceilings are scoped: plain dead
 * privates in the same packages still grade SAFE.
 *
 * Bench follow-up (same batch): boundary-aware matching ended
 * three substring false-keeps on junit5 — @CacheableTask via
 * Spring's "Cacheable", @ValueSource via "Value", and a JFR
 * @Label("Unique Id") field via the JPA pack's "Id" inside the
 * annotation's string argument. The gradle, junit-platform and
 * jfr packs now keep those shapes for their real reasons, and
 * the i-gradle package plus the b-junit sample shapes pin them.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');
const { discover } = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'kotlin-framework');

function findingsFor(pkg) {
  return scan(path.join(FIXTURE, pkg), { kotlinSafe: true, javaSafe: true }).findings;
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
  'a-spring': { total: 22, grades: { SAFE: 2, REVIEW: 13, KEEP: 7 } },
  'b-junit': { total: 19, grades: { REVIEW: 3, KEEP: 16 } },
  'c-compose': { total: 5, grades: { SAFE: 1, REVIEW: 1, KEEP: 3 } },
  'd-ktor': { total: 2, grades: { SAFE: 1, REVIEW: 1 } },
  'd-ktor-yaml': { total: 1, grades: { SAFE: 1 } },
  'e-android': { total: 17, grades: { SAFE: 3, REVIEW: 7, KEEP: 7 } },
  'f-micro': { total: 12, grades: { SAFE: 1, REVIEW: 7, KEEP: 4 } },
  'g-mains': { total: 2, grades: { SAFE: 2 } },
  'h-java-main': { total: 2, grades: { SAFE: 1, KEEP: 1 } },
  'i-gradle': { total: 8, grades: { SAFE: 2, REVIEW: 2, KEEP: 4 } },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`kotlin-framework ${pkg}: designed totals per package`, () => {
    const f = findingsFor(pkg);
    assert.equal(f.length, spec.total,
      `${pkg} total: got ${JSON.stringify(f.map((x) => `${x.grade}:${x.category}:${x.file}:${x.symbol || ''}`))}`);
    assert.deepEqual(gradeCounts(f), spec.grades, `${pkg} grades`);
  });
}

test('a-spring: stereotype ceiling, injection and lifecycle keeps', () => {
  const f = findingsFor('a-spring');
  const svc = 'src/main/kotlin/com/example/UserService.kt';
  const cfg = 'src/main/kotlin/com/example/Config.kt';
  // Constructor-injected but unread: REVIEW via the stereotype
  // ceiling, never SAFE.
  assert.equal(bySymbol(f, svc, 'unusedInjected').grade, 'REVIEW');
  assert.match(bySymbol(f, svc, 'unusedInjected').reason, /@Service/);
  assert.equal(bySymbol(f, svc, 'deadServiceHelper').grade, 'REVIEW');
  // @Bean / @PostConstruct / @Scheduled are container-invoked.
  assert.equal(bySymbol(f, cfg, 'greeter').grade, 'KEEP');
  assert.equal(bySymbol(f, cfg, 'init').grade, 'KEEP');
  assert.equal(bySymbol(f, cfg, 'tick').grade, 'KEEP');
  // Boundary-aware decorator matching: @ConfigurationProperties
  // keeps via its own name, not Spring's "Configuration" prefix.
  assert.match(bySymbol(f, cfg, 'AppProps').reason, /ConfigurationProperties/);
  // Spring Data: the derived query and the custom impl are
  // credited; the impl's genuinely dead private still surfaces.
  const repo = 'src/main/kotlin/com/example/UserRepository.kt';
  assert.equal(bySymbol(f, repo, 'findByEmail'), undefined);
  assert.equal(bySymbol(f, repo, 'customHelper'), undefined);
  assert.equal(bySymbol(f, repo, 'deadImplHelper').grade, 'SAFE');
  // Plain control: the ceiling is scoped to stereotypes.
  assert.equal(bySymbol(f, 'src/main/kotlin/com/example/Plain.kt', 'plainDead').grade, 'SAFE');
});

test('b-junit: JUnit5 and Kotest test shapes never grade SAFE', () => {
  const f = findingsFor('b-junit');
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0);
  // Backtick test names, @Nested, @ParameterizedTest/@MethodSource,
  // @TestFactory and the Kotest FunSpec helper are all test-file
  // KEEPs.
  const t = 'src/test/kotlin/com/example/CalcTest.kt';
  for (const symbol of ['adds numbers', 'setup', 'param', 'factory', 'nestedTest', 'cases']) {
    assert.equal(bySymbol(f, t, symbol).grade, 'KEEP', `${symbol} must be KEEP`);
  }
  assert.equal(bySymbol(f, 'src/test/kotlin/com/example/CalcSpec.kt', 'specHelper').grade, 'KEEP');
  // Test shapes OUTSIDE test directories keep through the
  // junit-platform pack (measured on junit5's sample projects):
  // a main-source @ParameterizedTest method and a
  // @ConfigurationParameter constant.
  const sample = 'src/main/kotlin/sample/SampleCases.kt';
  assert.equal(bySymbol(f, sample, 'sampleCase').grade, 'KEEP');
  assert.match(bySymbol(f, sample, 'sampleCase').reason, /junit-platform\.json/);
  assert.equal(bySymbol(f, sample, 'SAMPLE_KEY').grade, 'KEEP');
  assert.match(bySymbol(f, sample, 'SAMPLE_KEY').reason, /junit-platform\.json/);
});

test('c-compose: called composables are live, previews and manifest keep', () => {
  const f = findingsFor('c-compose');
  const main = 'src/main/kotlin/com/example/MainActivity.kt';
  // The arity guard: a private @Composable live code calls gets
  // no finding (KEEP noise before this batch), whether the chain
  // runs through navigation lambdas or a @Preview.
  assert.equal(bySymbol(f, main, 'HomeHeader'), undefined);
  assert.equal(bySymbol(f, main, 'PreviewOnlyHelper'), undefined);
  assert.equal(bySymbol(f, main, 'headerHelper'), undefined);
  assert.equal(bySymbol(f, main, 'AppNav'), undefined);
  assert.equal(bySymbol(f, main, 'HomeScreen'), undefined);
  // Tooling-invoked and manifest-instantiated shapes keep.
  assert.equal(bySymbol(f, main, 'HomePreview').grade, 'KEEP');
  assert.match(bySymbol(f, main, 'HomePreview').reason, /android\.json/);
  assert.equal(bySymbol(f, main, 'MainActivity').grade, 'KEEP');
  assert.match(bySymbol(f, main, 'MainActivity').reason, /AndroidManifest/);
  // Controls: an uncalled @Composable keeps (annotated rule), a
  // plain dead private still grades SAFE.
  assert.equal(bySymbol(f, main, 'DeadComposable').grade, 'KEEP');
  assert.equal(bySymbol(f, main, 'deadComposeHelper').grade, 'SAFE');
  // Discovery registers the manifest entry.
  const dir = path.join(FIXTURE, 'c-compose');
  const d = discover(dir, {});
  assert.match(d.entries.get(path.join(dir, main)) || '', /AndroidManifest/);
});

test('d-ktor: application.conf module is a framework entry', () => {
  const f = findingsFor('d-ktor');
  const app = 'src/main/kotlin/com/example/Application.kt';
  // The named module function and everything it reaches are live.
  assert.equal(bySymbol(f, app, 'module'), undefined);
  assert.equal(bySymbol(f, app, 'configureRouting'), undefined);
  assert.equal(bySymbol(f, app, 'homeHandler'), undefined);
  assert.equal(bySymbol(f, app, 'deadKtorHelper').grade, 'SAFE');
  // A module named only in a config comment registers nothing.
  assert.equal(bySymbol(f, 'src/main/kotlin/com/example/DeadModule.kt', 'deadModule').grade, 'REVIEW');
  const dir = path.join(FIXTURE, 'd-ktor');
  const d = discover(dir, {});
  assert.match(d.entries.get(path.join(dir, app)) || '', /Ktor application module/);
});

test('d-ktor-yaml: application.yaml module is a framework entry', () => {
  const f = findingsFor('d-ktor-yaml');
  const app = 'src/main/kotlin/com/example/Application.kt';
  assert.equal(bySymbol(f, app, 'module'), undefined);
  assert.equal(bySymbol(f, app, 'yamlHelper'), undefined);
  assert.equal(bySymbol(f, app, 'deadYamlHelper').grade, 'SAFE');
});

test('e-android: Hilt, Room and manifest shapes keep with scoped ceilings', () => {
  const f = findingsFor('e-android');
  const app = 'src/main/kotlin/com/example/App.kt';
  assert.equal(bySymbol(f, app, 'MyApp').grade, 'KEEP');
  assert.equal(bySymbol(f, app, 'MainActivity').grade, 'KEEP');
  // Manifest-only component (no framework annotation): KEEP via
  // the manifest; its dead private still grades SAFE (a manifest
  // class is not a stereotype ceiling).
  assert.equal(bySymbol(f, app, 'SyncService').grade, 'KEEP');
  assert.match(bySymbol(f, app, 'SyncService').reason, /AndroidManifest/);
  assert.equal(bySymbol(f, app, 'startHelper'), undefined);
  assert.equal(bySymbol(f, app, 'deadServiceHelper').grade, 'SAFE');
  // @Inject constructor repo: called members credited, dead one SAFE.
  assert.equal(bySymbol(f, app, 'loadHelper'), undefined);
  assert.equal(bySymbol(f, app, 'deadRepoHelper').grade, 'SAFE');
  // Room: boundary-aware matching names @PrimaryKey itself, not
  // Spring's "Primary".
  const db = 'src/main/kotlin/com/example/Db.kt';
  assert.equal(bySymbol(f, db, 'id').grade, 'KEEP');
  assert.match(bySymbol(f, db, 'id').reason, /PrimaryKey/);
  assert.equal(bySymbol(f, db, 'AppDb').grade, 'KEEP');
  assert.equal(bySymbol(f, db, 'all'), undefined);
  // Hilt module: @Provides keeps, private members ceiling REVIEW.
  const di = 'src/main/kotlin/com/example/Di.kt';
  assert.equal(bySymbol(f, di, 'provideGreeter').grade, 'KEEP');
  assert.equal(bySymbol(f, di, 'provideHelper'), undefined);
  assert.equal(bySymbol(f, di, 'deadModuleHelper').grade, 'REVIEW');
  assert.match(bySymbol(f, di, 'deadModuleHelper').reason, /@Module/);
});

test('f-micro: CDI/JAX-RS stereotypes ceiling and dispatch keeps', () => {
  const f = findingsFor('f-micro');
  const micro = 'src/main/kotlin/com/example/Micro.kt';
  assert.equal(bySymbol(f, micro, 'Greeter').grade, 'KEEP');
  assert.match(bySymbol(f, micro, 'Greeter').reason, /Singleton/);
  // Boundary-aware: @ApplicationScoped keeps via its own name,
  // not Spring's "Scope".
  assert.match(bySymbol(f, micro, 'Counter').reason, /ApplicationScoped/);
  // Container-managed private members: REVIEW, never SAFE.
  assert.equal(bySymbol(f, micro, 'deadSingletonHelper').grade, 'REVIEW');
  assert.equal(bySymbol(f, micro, 'deadScopedHelper').grade, 'REVIEW');
  assert.equal(bySymbol(f, micro, 'deadResourceHelper').grade, 'REVIEW');
  // JAX-RS dispatch: the @GET method keeps.
  assert.equal(bySymbol(f, micro, 'hello').grade, 'KEEP');
  assert.match(bySymbol(f, micro, 'hello').reason, /cdi-jaxrs\.json/);
  // Called helpers are credited; the plain control stays SAFE.
  assert.equal(bySymbol(f, micro, 'greetHelper'), undefined);
  assert.equal(bySymbol(f, micro, 'helloHelper'), undefined);
  assert.equal(bySymbol(f, micro, 'plainMicroDead').grade, 'SAFE');
});

test('g-mains: entry mains and their parameters are never findings', () => {
  const f = findingsFor('g-mains');
  assert.equal(bySymbol(f, 'src/main/kotlin/com/example/Boot.kt', 'args'), undefined);
  assert.equal(bySymbol(f, 'src/main/kotlin/com/example/Boot.kt', 'main'), undefined);
  assert.equal(bySymbol(f, 'src/main/kotlin/com/example/Boot.kt', 'bootHelper'), undefined);
  assert.equal(bySymbol(f, 'src/main/kotlin/com/example/Boot.kt', 'deadBootHelper').grade, 'SAFE');
  // A suspend no-arg main is an entry too: its helper is live.
  assert.equal(bySymbol(f, 'src/main/kotlin/com/example/SuspendMain.kt', 'suspendHelper'), undefined);
  assert.equal(bySymbol(f, 'src/main/kotlin/com/example/SuspendMain.kt', 'deadSuspendHelper').grade, 'SAFE');
});

test('h-java-main: Java entry main, its class and args are never findings', () => {
  const f = findingsFor('h-java-main');
  assert.equal(bySymbol(f, 'src/Main.java', 'Main'), undefined);
  assert.equal(bySymbol(f, 'src/Main.java', 'main'), undefined);
  assert.equal(bySymbol(f, 'src/Main.java', 'args'), undefined);
  assert.equal(bySymbol(f, 'src/Main.java', 'helper'), undefined);
  // The arity guard covers Java too: an annotated private method
  // live code calls gets no finding; an uncalled one keeps.
  assert.equal(bySymbol(f, 'src/Main.java', 'annotatedCalled'), undefined);
  assert.equal(bySymbol(f, 'src/Main.java', 'annotatedDead').grade, 'KEEP');
  assert.equal(bySymbol(f, 'src/Main.java', 'deadHelper').grade, 'SAFE');
});

test('i-gradle: Gradle task shapes and JFR fields keep with scoped ceilings', () => {
  const f = findingsFor('i-gradle');
  const task = 'src/main/kotlin/buildtools/ReportTask.kt';
  // @CacheableTask is a Gradle stereotype: the class keeps, its
  // dead private member ceilings at REVIEW.
  assert.equal(bySymbol(f, task, 'ReportTask').grade, 'KEEP');
  assert.match(bySymbol(f, task, 'ReportTask').reason, /gradle\.json/);
  assert.equal(bySymbol(f, task, 'deadHelper').grade, 'REVIEW');
  assert.match(bySymbol(f, task, 'deadHelper').reason, /@CacheableTask/);
  // @TaskAction is Gradle-invoked; @Input is read reflectively.
  assert.equal(bySymbol(f, task, 'run').grade, 'KEEP');
  assert.equal(bySymbol(f, task, 'title').grade, 'KEEP');
  assert.equal(bySymbol(f, task, 'helper'), undefined);
  // JFR event fields are read by the flight-recorder runtime.
  assert.equal(bySymbol(f, 'src/main/java/buildtools/JfrEvent.java', 'uniqueId').grade, 'KEEP');
  assert.match(bySymbol(f, 'src/main/java/buildtools/JfrEvent.java', 'uniqueId').reason, /jfr\.json/);
  // Controls: plain dead privates still grade SAFE.
  assert.equal(bySymbol(f, 'src/main/java/buildtools/JfrEvent.java', 'deadField').grade, 'SAFE');
  assert.equal(bySymbol(f, 'src/main/kotlin/buildtools/Plain.kt', 'plainDead').grade, 'SAFE');
});

test('kotlin-framework: SAFE false-positive rate is 0%', () => {
  const expectedSafe = {
    'a-spring': ['plainDead', 'deadImplHelper'],
    'b-junit': [],
    'c-compose': ['deadComposeHelper'],
    'd-ktor': ['deadKtorHelper'],
    'd-ktor-yaml': ['deadYamlHelper'],
    'e-android': ['deadRepoHelper', 'deadVmHelper', 'deadServiceHelper'],
    'f-micro': ['plainMicroDead'],
    'g-mains': ['deadBootHelper', 'deadSuspendHelper'],
    'h-java-main': ['deadHelper'],
    'i-gradle': ['deadField', 'plainDead'],
  };
  for (const [pkg, expected] of Object.entries(expectedSafe)) {
    const safe = findingsFor(pkg).filter((x) => x.grade === 'SAFE').map((x) => x.symbol).sort();
    assert.deepEqual(safe, [...expected].sort(), `${pkg} SAFE set`);
  }
});
