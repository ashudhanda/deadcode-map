'use strict';

/**
 * Batch 133: JVM caller-def cascade (def-level cascade step 3).
 * Before this batch, JVM cross-file credit was caller-file keyed
 * (jvmCredited): a helper called only by dead definitions inside
 * live files stayed invisible (measured 2026-12-19 on
 * hidden_files/jvm-cascade-measure-2026-12-19/: 11 method/field/
 * ctor cascade symbols invisible across the probe packages, 0
 * false SAFE). graph.js now attributes every JVM credit to the
 * caller definition enclosing the call/read site
 * (jvmCreditedBy), and the grader computes JVM definition
 * reachability from live roots (entry mains, framework entries,
 * test/config files, coverage, framework keeps, string anchors,
 * library-module public API conduits) over the attributed
 * edges. A target whose callers are all unreachable surfaces
 * under the existing JVM ceilings: public/package/protected
 * REVIEW, proven-module internal SAFE only once every caller is
 * proven SAFE. Findings carry evidence.cascade = { via, depth }.
 * The batch also fixes Java supertype recording: the grammar's
 * superclass/super_interfaces wrappers were never recursed into,
 * so every Java class carried `supertypes: []` and the
 * dispatch-family credit never fired for Java.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');

function findingsFor(pkg, opts) {
  return scan(path.join(ROOT, 'fixtures', 'jvm-cascade', pkg), opts).findings;
}

function bySymbol(findings, file, symbol) {
  return findings.find((f) => f.file.endsWith(file) && f.symbol === symbol);
}

function keys(findings) {
  return findings.map((f) => `${f.grade}|${f.file}|${f.symbol || '(file)'}`).sort();
}

test('jvm-cascade: Java app chain surfaces helper and deep behind dead callers', () => {
  const findings = findingsFor('a-java-app');
  assert.deepEqual(keys(findings), [
    'KEEP|src/test/java/app/ServiceTest.java|ServiceTest',
    'KEEP|src/test/java/app/ServiceTest.java|checks',
    'REVIEW|src/main/java/app/Deep.java|Deep',
    'REVIEW|src/main/java/app/Deep.java|deep',
    'REVIEW|src/main/java/app/Helper.java|Helper',
    'REVIEW|src/main/java/app/Helper.java|helper',
    'REVIEW|src/main/java/app/Service.java|deadPrivate',
    'REVIEW|src/main/java/app/Service.java|deadPublic',
    'REVIEW|src/main/java/app/Service.java|stringAnchored',
  ]);
  assert.deepEqual(bySymbol(findings, 'Helper.java', 'helper').evidence.cascade,
    { via: ['src/main/java/app/Service.java:deadPublic', 'src/main/java/app/Service.java:deadPrivate'], depth: 2 },
    'helper names both dead callers and caps at REVIEW (public ceiling)');
  assert.deepEqual(bySymbol(findings, 'Deep.java', 'deep').evidence.cascade,
    { via: ['src/main/java/app/Helper.java:helper'], depth: 3 },
    'deep cascades one level further through helper');
  assert.equal(bySymbol(findings, 'Shared.java', 'shared'), undefined, 'shared stays live through Service.live');
  assert.equal(bySymbol(findings, 'StaticHelper.java', 'help'), undefined, 'static-init caller keeps its helper live');
  assert.equal(bySymbol(findings, 'TestHelper.java', 'help'), undefined, 'test caller keeps its helper live');
  assert.equal(bySymbol(findings, 'StringHelper.java', 'help'), undefined, 'string-anchored caller keeps its helper live');
});

test('jvm-cascade: Java dispatch family credits overrides from a live interface call', () => {
  const findings = findingsFor('b-java-dispatch');
  assert.deepEqual(keys(findings), [
    'REVIEW|src/main/java/app/Caller.java|Caller',
    'REVIEW|src/main/java/app/Caller.java|deadCall',
    'REVIEW|src/main/java/app/DeadGreeter.java|DeadGreeter',
  ]);
  assert.equal(bySymbol(findings, 'LiveGreeter.java', 'greet'), undefined,
    'the live interface call credits the dispatch family (Java supertypes recorded)');
  assert.equal(bySymbol(findings, 'DeadGreeter.java', 'greet'), undefined,
    'the family credit reaches every override, so DeadGreeter.greet keeps a live caller');
  assert.deepEqual(bySymbol(findings, 'DeadGreeter.java', 'DeadGreeter').evidence.cascade,
    { via: ['src/main/java/app/Caller.java:deadCall'], depth: 2 },
    'the DeadGreeter class itself is constructed only by the dead method');
});

test('jvm-cascade: a dispatch family credited only from a dead method cascades', () => {
  const findings = findingsFor('b2-java-dispatch-dead');
  assert.deepEqual(keys(findings), [
    'REVIEW|src/main/java/app/Caller.java|Caller',
    'REVIEW|src/main/java/app/Caller.java|deadCall',
    'REVIEW|src/main/java/app/Greeter.java|Greeter',
    'REVIEW|src/main/java/app/Helper.java|Helper',
    'REVIEW|src/main/java/app/Helper.java|help',
    'REVIEW|src/main/java/app/Impl.java|Impl',
    'REVIEW|src/main/java/app/Impl.java|greet',
  ]);
  assert.deepEqual(bySymbol(findings, 'Impl.java', 'greet').evidence.cascade,
    { via: ['src/main/java/app/Caller.java:deadCall'], depth: 2 });
  assert.deepEqual(bySymbol(findings, 'Helper.java', 'help').evidence.cascade,
    { via: ['src/main/java/app/Impl.java:greet'], depth: 3 });
  assert.equal(bySymbol(findings, 'Greeter.java', 'greet'), undefined,
    'the abstract interface method is a contract declaration, never flagged');
});

test('jvm-cascade: constructor and field credit from a dead method cascade', () => {
  const findings = findingsFor('c-java-ctor-field');
  assert.deepEqual(keys(findings), [
    'REVIEW|src/main/java/app/Dead.java|Dead',
    'REVIEW|src/main/java/app/Dead.java|dead',
    'REVIEW|src/main/java/app/Gadget.java|Gadget',
    'REVIEW|src/main/java/app/Gadget.java|constructor',
    'REVIEW|src/main/java/app/Gadget.java|value',
    'REVIEW|src/main/java/app/Holder.java|Holder',
    'REVIEW|src/main/java/app/Holder.java|VAL',
  ]);
  assert.deepEqual(bySymbol(findings, 'Gadget.java', 'constructor').evidence.cascade,
    { via: ['src/main/java/app/Dead.java:dead'], depth: 2 });
  assert.deepEqual(bySymbol(findings, 'Holder.java', 'VAL').evidence.cascade,
    { via: ['src/main/java/app/Dead.java:dead'], depth: 2 });
  assert.equal(bySymbol(findings, 'LiveGadget.java', 'constructor'), undefined,
    'the live construction keeps its constructor live');
});

test('jvm-cascade: a library module\'s public API stays a conduit, its package-private chain cascades', () => {
  const findings = findingsFor('d-java-library');
  assert.deepEqual(keys(findings), [
    'REVIEW|src/main/java/com/example/Api.java|Api',
    'REVIEW|src/main/java/com/example/Api.java|run',
    'REVIEW|src/main/java/com/example/PkgDead.java|PkgDead',
    'REVIEW|src/main/java/com/example/PkgDead.java|dead',
    'REVIEW|src/main/java/com/example/PkgHelper.java|PkgHelper',
    'REVIEW|src/main/java/com/example/PkgHelper.java|help',
  ]);
  assert.equal(bySymbol(findings, 'PublicHelper.java', 'help'), undefined,
    'PublicHelper.help is reached through the library API conduit Api.run');
  assert.deepEqual(bySymbol(findings, 'PkgHelper.java', 'help').evidence.cascade,
    { via: ['src/main/java/com/example/PkgDead.java:dead'], depth: 2 },
    'a package-private class is not public surface, so its chain cascades even in a library');
});

test('jvm-cascade: a proven-module internal chain caps at REVIEW, then lifts to SAFE', () => {
  const gated = findingsFor('e-kotlin-internal');
  assert.deepEqual(keys(gated), [
    'REVIEW|src/main/kotlin/app/Deep.kt|deep',
    'REVIEW|src/main/kotlin/app/Helper.kt|helper',
    'REVIEW|src/main/kotlin/app/Service.kt|deadFn',
  ]);
  assert.match(bySymbol(gated, 'Helper.kt', 'helper').reason, /caps at REVIEW/,
    'deadFn is only REVIEW while the Kotlin SAFE gate is off, so helper caps at REVIEW');
  const safe = findingsFor('e-kotlin-internal', { kotlinSafe: true });
  assert.deepEqual(keys(safe), [
    'SAFE|src/main/kotlin/app/Deep.kt|deep',
    'SAFE|src/main/kotlin/app/Helper.kt|helper',
    'SAFE|src/main/kotlin/app/Service.kt|deadFn',
  ]);
  assert.deepEqual(bySymbol(safe, 'Helper.kt', 'helper').evidence.cascade,
    { via: ['src/main/kotlin/app/Service.kt:deadFn'], depth: 2 });
  assert.deepEqual(bySymbol(safe, 'Deep.kt', 'deep').evidence.cascade,
    { via: ['src/main/kotlin/app/Helper.kt:helper'], depth: 3 });
  assert.match(bySymbol(safe, 'Deep.kt', 'deep').reason, /every caller is proven dead/);
  assert.equal(bySymbol(safe, 'Shared.kt', 'shared'), undefined, 'shared stays live through liveFn');
});

test('jvm-cascade: a Kotlin library module keeps its public chain live', () => {
  const findings = findingsFor('f-kotlin-library', { kotlinSafe: true });
  assert.deepEqual(keys(findings), [
    'REVIEW|src/main/kotlin/com/example/Api.kt|api',
    'SAFE|src/main/kotlin/com/example/Api.kt|deadInternal',
    'SAFE|src/main/kotlin/com/example/Api.kt|internalHelper',
  ]);
  assert.equal(bySymbol(findings, 'Api.kt', 'publicHelper'), undefined,
    'publicHelper is reached through the library API conduit api');
});

test('jvm-cascade: a cross-file method cycle with no live root surfaces', () => {
  const findings = findingsFor('g-java-cycle');
  assert.deepEqual(keys(findings), [
    'REVIEW|src/main/java/app/A.java|A',
    'REVIEW|src/main/java/app/A.java|x',
    'REVIEW|src/main/java/app/B.java|B',
    'REVIEW|src/main/java/app/B.java|y',
  ]);
  assert.deepEqual(bySymbol(findings, 'A.java', 'x').evidence.cascade.via,
    ['src/main/java/app/B.java:y'], 'the cycle members name each other as callers');
});

test('jvm-cascade: credit from a reflective caller file stays live (fail-open)', () => {
  const findings = findingsFor('h-java-reflective');
  assert.deepEqual(keys(findings), [
    'REVIEW|src/main/java/app/Reflective.java|dead',
  ]);
  assert.equal(bySymbol(findings, 'Helper.java', 'help'), undefined,
    'the reflective computed lookup may reach Helper.help from code the graph cannot place');
});

test('j-java-enum-dispatch: enum constant bodies join the dispatch family', () => {
  const f = findingsFor('j-java-enum-dispatch', { javaSafe: true });
  // Builder.build (library API) calls policy.make(): the enum's
  // abstract make and both constant-body overrides form one
  // dispatch family, so Helper.makeA/makeB stay live. Before
  // batch 133 the family never formed (same class name) and the
  // helpers cascaded REVIEW behind the unreachable overrides.
  assert.deepEqual(f.map((x) => `${x.grade}:${x.symbol}`).sort(), ['REVIEW:Builder', 'REVIEW:build']);
});

test('k-kotlin-credit-fixes: bench-driven credit fixes keep live helpers live', () => {
  const f = findingsFor('k-kotlin-credit-fixes', { kotlinSafe: true, javaSafe: true });
  // Every helper behind a reflective/dispatch/star-import/
  // factory-function path stays live under the cascade:
  // Helper.help (companion Factory override), SerHelper.tag/
  // restore (serialization callbacks), ShimHelper.shim
  // (@PublishedApi conduit), LabelHelper.label (property
  // dispatch family), ThingHelper.thing (capitalized factory
  // function), ShoutHelper.shout (star-import type resolution).
  for (const symbol of ['help', 'tag', 'restore', 'shim', 'label', 'thing', 'shout', 'MakeThing']) {
    assert.equal(f.find((x) => x.symbol === symbol && x.grade !== 'KEEP'), undefined,
      `${symbol} must not be flagged`);
  }
  assert.equal(f.length, 13);
});

test('l-java-benchmark: benchmark-invoked helpers stay live', () => {
  const f = findingsFor('l-java-benchmark', { javaSafe: true });
  // Caliper-style (main hands the class to a runner) and JMH
  // @Benchmark methods are cascade roots: Worker.work and
  // JmhWorker.work earn no finding.
  assert.equal(f.find((x) => x.symbol === 'work'), undefined);
  assert.equal(f.length, 5);
});

test('m-gradle-renamed-build: a renamed Gradle build file still marks a library module', () => {
  const f = findingsFor('m-gradle-renamed-build', { javaSafe: true });
  // lib/lib.gradle.kts (settings buildFileName) makes lib a
  // library module beside the app module's entry main, so
  // Api.run is a conduit and Helper.help stays live.
  assert.equal(f.find((x) => x.symbol === 'help'), undefined);
  assert.deepEqual(f.map((x) => `${x.grade}:${x.symbol}`).sort(), ['REVIEW:Api', 'REVIEW:run']);
});

test('n-java-serviceloader: ServiceLoader and picocli roots keep helpers live', () => {
  const f = findingsFor('n-java-serviceloader', { javaSafe: true });
  // MyEngine is named in META-INF/services, Cli is a picocli
  // @Command and MyExtension is named in @ExtendWith: all
  // three are framework-instantiated roots, so their helpers
  // earn no finding.
  assert.equal(f.find((x) => x.symbol === 'help'), undefined);
});
