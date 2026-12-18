'use strict';

/**
 * Kotlin coverage identity tests (batch 129): Kover/JaCoCo
 * function records for Kotlin carry JVM identity the source
 * name + declared arity cannot express — a suspend
 * descriptor adds a Continuation parameter, an extension's
 * adds the receiver, Kover merges a member function's
 * `$default` synthetic into a record whose descriptor leads
 * with the enclosing class, internal members compile to
 * module-mangled names (`internalOne$probe_a`), a property's
 * execution lives on its `getX`/`setX`/`isX` accessor records,
 * and a local function compiles to `<host>$<name>`. Measured
 * on real reports generated from compiled Kotlin (kotlinc
 * 2.0.21 under the IntelliJ coverage agent and the JaCoCo
 * agent; hidden_files/kotlin-kover-measure-2026-12-19/):
 * before this batch, 12 executed members graded SAFE at 100%
 * coverage — `--fix` would delete live code — and 10 dead
 * members lost their 0% corroboration. The fix matches
 * records through descriptor parameter shapes, enclosing
 * class, mangled/host names and accessor aggregates; hints
 * only narrow a candidate set, never create a match. The
 * shape/class tiers also close the Java Kover limits batch
 * 123 recorded (same-arity overloads and same-named members
 * of two classes fell back to body lines alone).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scan } = require('../src/index');
const {
  parseCoverage, coverageForFunction, coverageForProperty, coverageCorroboratesDead,
} = require('../src/coverage');

function write(dir, rel, content) {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-kcov-'));
}

// A Kover-shaped (line-less) report over one Kotlin file with
// the identity traps: suspend + extension + defaults-merged
// descriptors, a mangled internal, same-arity overloads, a
// same-named member in a second class, property accessors,
// and a local function. Hits: suspendOne, extOne,
// withDefaults, internalOne$mod, process(int), Worker
// reflectiveOne, getComputed, hostLive$localHelper executed;
// the rest at 0.
function koverKotlinXml() {
  const method = (name, desc, covered) => `
      <method name="${name}" desc="${desc}">
        <counter type="INSTRUCTION" missed="${covered ? 0 : 2}" covered="${covered ? 3 : 0}"/>
        <counter type="LINE" missed="${covered ? 0 : 1}" covered="${covered ? 1 : 0}"/>
      </method>`;
  return `<?xml version="1.0" ?>
<report name="Intellij Coverage Report">
<package name="com/example">
<class name="com/example/Worker" sourcefilename="Worker.kt">${method('suspendOne', '(Lkotlin/coroutines/Continuation;)Ljava/lang/Object;', true)}${method('suspendDead', '(Lkotlin/coroutines/Continuation;)Ljava/lang/Object;', false)}${method('extOne', '(Ljava/lang/String;)I', true)}${method('extDead', '(Ljava/lang/String;)I', false)}${method('withDefaults', '(Lcom/example/Worker;II)I', true)}${method('internalOne$mod', '()I', true)}${method('internalDead$mod', '()I', false)}${method('process', '(I)I', true)}${method('process', '(Ljava/lang/String;)I', false)}${method('reflectiveOne', '()I', true)}${method('getComputed', '()I', true)}${method('getComputedDead', '()I', false)}${method('isReady', '()Z', true)}${method('setBacked', '(I)V', true)}${method('hostLive$localHelper', '()I', true)}
</class>
<class name="com/example/Second" sourcefilename="Worker.kt">${method('reflectiveOne', '()I', false)}
</class>
<sourcefile name="Worker.kt">
<line nr="10" mi="0" ci="3" mb="0" cb="0"/>
<line nr="11" mi="2" ci="0" mb="0" cb="0"/>
</sourcefile>
</package>
</report>
`;
}

function kotlinCovDir() {
  const dir = tmpDir();
  write(dir, 'src/main/kotlin/com/example/Worker.kt', 'package com.example\n\nclass Worker\n');
  write(dir, 'build/reports/kover/report.xml', koverKotlinXml());
  return dir;
}

test('kotlin coverage: suspend descriptor arity (+ Continuation) matches through hints', () => {
  const dir = kotlinCovDir();
  const cov = parseCoverage(dir);
  const worker = path.join(dir, 'src/main/kotlin/com/example/Worker.kt');
  const hints = { arities: [1], paramShapes: [['Continuation']], className: 'Worker' };
  assert.deepEqual(coverageForFunction(cov, worker, 'suspendOne', 10, 10, 0, hints), { hits: 1, line: null, source: 'kover' });
  assert.deepEqual(coverageForFunction(cov, worker, 'suspendDead', 11, 11, 0, hints), { hits: 0, line: null, source: 'kover' });
  // Without hints the declared arity 0 never matches the
  // descriptor arity 1: the pre-batch-129 false SAFE.
  assert.equal(coverageForFunction(cov, worker, 'suspendOne', 10, 10, 0), null);
});

test('kotlin coverage: extension receiver and Kover defaults-merged descriptors match through shapes', () => {
  const dir = kotlinCovDir();
  const cov = parseCoverage(dir);
  const worker = path.join(dir, 'src/main/kotlin/com/example/Worker.kt');
  assert.deepEqual(
    coverageForFunction(cov, worker, 'extOne', 10, 10, 0, { arities: [1], paramShapes: [['String']], className: 'Worker' }),
    { hits: 1, line: null, source: 'kover' },
  );
  // Kover merges the $default synthetic: the record's
  // descriptor leads with the enclosing class.
  assert.deepEqual(
    coverageForFunction(cov, worker, 'withDefaults', 10, 10, 2, { arities: [2, 3], paramShapes: [['int', 'int'], ['Worker', 'int', 'int']], className: 'Worker' }),
    { hits: 1, line: null, source: 'kover' },
  );
  assert.equal(coverageForFunction(cov, worker, 'withDefaults', 10, 10, 2), null);
});

test('kotlin coverage: module-mangled internal names match only with the mangled hint', () => {
  const dir = kotlinCovDir();
  const cov = parseCoverage(dir);
  const worker = path.join(dir, 'src/main/kotlin/com/example/Worker.kt');
  const hints = { mangled: true, arities: [0], paramShapes: [[]], className: 'Worker' };
  assert.deepEqual(coverageForFunction(cov, worker, 'internalOne', 10, 10, 0, hints), { hits: 1, line: null, source: 'kover' });
  assert.deepEqual(coverageForFunction(cov, worker, 'internalDead', 11, 11, 0, hints), { hits: 0, line: null, source: 'kover' });
  assert.equal(coverageForFunction(cov, worker, 'internalOne', 10, 10, 0), null);
  // A local function's synthetic record must not match its
  // host through the mangled rule (the host is private, so
  // its hints carry no mangled flag — pinned here directly):
  // hostLive$localHelper is not a candidate for hostLive.
  assert.equal(coverageForFunction(cov, worker, 'hostLive', 10, 10, 0, { arities: [0], paramShapes: [[]], className: 'Worker' }), null);
  // The local function itself matches through its host name.
  assert.deepEqual(
    coverageForFunction(cov, worker, 'localHelper', 10, 10, 0, { hostName: 'hostLive', arities: [0], paramShapes: [[]], className: 'Worker' }),
    { hits: 1, line: null, source: 'kover' },
  );
});

test('kotlin coverage: descriptor shapes separate same-arity overloads; class separates same-named members', () => {
  const dir = kotlinCovDir();
  const cov = parseCoverage(dir);
  const worker = path.join(dir, 'src/main/kotlin/com/example/Worker.kt');
  // process(Int) executed, process(String) dead: same name,
  // same arity, same class — the descriptor shape decides.
  assert.deepEqual(
    coverageForFunction(cov, worker, 'process', 10, 10, 1, { arities: [1], paramShapes: [['int']], className: 'Worker' }),
    { hits: 1, line: null, source: 'kover' },
  );
  assert.deepEqual(
    coverageForFunction(cov, worker, 'process', 11, 11, 1, { arities: [1], paramShapes: [['String']], className: 'Worker' }),
    { hits: 0, line: null, source: 'kover' },
  );
  // Without shapes the pair stays ambiguous (batch-123 limit).
  assert.equal(coverageForFunction(cov, worker, 'process', 10, 10, 1), null);
  // reflectiveOne exists in Worker (executed) and Second
  // (dead): the class hint decides.
  assert.deepEqual(
    coverageForFunction(cov, worker, 'reflectiveOne', 10, 10, 0, { arities: [0], paramShapes: [[]], className: 'Worker' }),
    { hits: 1, line: null, source: 'kover' },
  );
  assert.deepEqual(
    coverageForFunction(cov, worker, 'reflectiveOne', 11, 11, 0, { arities: [0], paramShapes: [[]], className: 'Second' }),
    { hits: 0, line: null, source: 'kover' },
  );
  assert.equal(coverageForFunction(cov, worker, 'reflectiveOne', 10, 10, 0), null);
});

test('kotlin coverage: a shape never excludes a sole candidate', () => {
  const dir = kotlinCovDir();
  const cov = parseCoverage(dir);
  const worker = path.join(dir, 'src/main/kotlin/com/example/Worker.kt');
  // A wrong shape (type erasure the hint cannot predict)
  // costs the narrowing, never the match: extOne is the sole
  // extOne record, so it still matches by arity.
  assert.deepEqual(
    coverageForFunction(cov, worker, 'extOne', 10, 10, 0, { arities: [1], paramShapes: [['Object']], className: 'Worker' }),
    { hits: 1, line: null, source: 'kover' },
  );
});

test('kotlin coverage: property accessors aggregate (getX / isX / setX)', () => {
  const dir = kotlinCovDir();
  const cov = parseCoverage(dir);
  const worker = path.join(dir, 'src/main/kotlin/com/example/Worker.kt');
  assert.deepEqual(
    coverageForProperty(cov, worker, ['getComputed', 'setComputed'], 10, 10, { className: 'Worker' }),
    { hits: 1, source: 'kover' },
  );
  assert.deepEqual(
    coverageForProperty(cov, worker, ['getComputedDead', 'setComputedDead'], 11, 11, { className: 'Worker' }),
    { hits: 0, source: 'kover' },
  );
  assert.deepEqual(
    coverageForProperty(cov, worker, ['isReady', 'setReady'], 10, 10, { className: 'Worker' }),
    { hits: 1, source: 'kover' },
  );
  assert.deepEqual(
    coverageForProperty(cov, worker, ['getBacked', 'setBacked'], 10, 12, { className: 'Worker' }),
    { hits: 1, source: 'kover' },
  );
  assert.equal(coverageForProperty(cov, worker, ['getMissing', 'setMissing'], 10, 10, { className: 'Worker' }), null);
  // Corroboration reads the accessor aggregate: a dead
  // one-line getter corroborates, an executed one does not.
  assert.equal(coverageCorroboratesDead(cov, worker, 'computedDead', 11, 11, undefined, { propertyNames: ['getComputedDead', 'setComputedDead'], className: 'Worker' }), true);
  assert.equal(coverageCorroboratesDead(cov, worker, 'computed', 10, 10, undefined, { propertyNames: ['getComputed', 'setComputed'], className: 'Worker' }), false);
});

function fixtureFindings(pkg) {
  const root = path.join(__dirname, '..', 'fixtures', 'kotlin-kover', pkg);
  const result = scan(root, { kotlinSafe: true });
  const bySymbolLine = new Map();
  for (const f of result.findings) bySymbolLine.set(`${f.symbol}@${f.startLine}`, f);
  return { root, result, bySymbolLine };
}

for (const pkg of ['a-kover', 'b-jacoco']) {
  test(`kotlin coverage: ${pkg} fixture — executed members demote, dead members corroborate`, () => {
    const { result, bySymbolLine } = fixtureFindings(pkg);
    // The fixture reports are real engine reports (IntelliJ
    // coverage agent for a-kover, JaCoCo agent + CLI for
    // b-jacoco) from running the fixture's Main, which invokes
    // members reflectively with computed names. Both engines
    // grade identically: 60 findings (36 REVIEW / 18 SAFE /
    // 6 KEEP).
    assert.equal(result.findings.length, 60);
    const byGrade = {};
    for (const f of result.findings) byGrade[f.grade] = (byGrade[f.grade] || 0) + 1;
    assert.deepEqual(byGrade, { REVIEW: 36, SAFE: 18, KEEP: 6 });
    const demoted = [
      'reflectiveMulti@19', 'reflectiveOne@24', 'suspendOne@33', 'suspendMulti@35',
      'extOne@42', 'withDefaults@46', 'process@59', 'computed@63', 'computedMulti@67',
      'isReady@73', 'backed@75', 'inlineReflective@85', 'hostLive@101', 'lambdaHost@111',
      'companionOne@117', 'innerOne@129', 'objOne@136', 'topOne@145', 'topExtOne@149',
      'topComputed@157', 'topSuspendOne@159', 'otherOne@4', 'constructor@3',
    ];
    for (const key of demoted) {
      const f = bySymbolLine.get(key);
      assert.ok(f, key);
      assert.equal(f.grade, 'REVIEW', key);
      assert.match(f.reason, /coverage/, key);
    }
    // Property demotions name the accessor evidence.
    for (const key of ['computed@63', 'isReady@73', 'backed@75', 'topComputed@157']) {
      assert.match(bySymbolLine.get(key).reason, /getter\/setter was executed/, key);
    }
    const corroborated = [
      'deadMulti@26', 'deadOne@31', 'suspendDead@40', 'extDead@44', 'defaultsDead@48',
      'process@61', 'computedDead@65', 'inlineDead@90', 'hostDead@106', 'companionDead@119',
      'reflectiveOne@124', 'innerDead@131', 'objDead@138', 'topDead@147', 'topExtDead@151',
      'otherDead@6', 'constructor@11',
    ];
    for (const key of corroborated) {
      const f = bySymbolLine.get(key);
      assert.ok(f, key);
      assert.equal(f.grade, 'SAFE', key);
      assert.equal(f.evidence.coverageCorroborated, true, key);
    }
    // The bare field stays SAFE uncorroborated: no accessor
    // record and no body lines exist for it (recorded limit).
    const bare = bySymbolLine.get('bareField@5');
    assert.equal(bare.grade, 'SAFE');
    assert.equal(bare.evidence.coverageCorroborated, undefined);
    // @JvmName members are KEEP by the annotation rule;
    // coverage identity is moot for them.
    assert.equal(bySymbolLine.get('renamed@95').grade, 'KEEP');
    assert.equal(bySymbolLine.get('renamedD@98').grade, 'KEEP');
    // Internal members of this module grade REVIEW: Main's
    // computed-name reflection voids the module proof
    // (batch 128), coverage or not.
    assert.equal(bySymbolLine.get('internalOne@50').grade, 'REVIEW');
    // Without coverage the executed members are SAFE: the
    // demotions above are coverage doing the work.
    const root = path.join(__dirname, '..', 'fixtures', 'kotlin-kover', pkg);
    const bareResult = scan(root, { kotlinSafe: true, noCoverage: true });
    const bareBy = new Map(bareResult.findings.map((f) => [`${f.symbol}@${f.startLine}`, f]));
    for (const key of ['suspendOne@33', 'extOne@42', 'computed@63', 'withDefaults@46']) {
      assert.equal(bareBy.get(key).grade, 'SAFE', key);
    }
  });
}

test('kotlin coverage: c-internal fixture — internal identity in a proven module', () => {
  const { result, bySymbolLine } = fixtureFindings('c-internal');
  // The lib module is proven-complete and the app module's
  // reflection sits outside it, so internal members are
  // SAFE-eligible and coverage identity decides: executed
  // internal members (mangled records) demote, dead ones
  // corroborate.
  assert.equal(result.findings.length, 7);
  const byGrade = {};
  for (const f of result.findings) byGrade[f.grade] = (byGrade[f.grade] || 0) + 1;
  assert.deepEqual(byGrade, { REVIEW: 4, SAFE: 3 });
  for (const key of ['internalOne@4', 'internalMulti@6', 'privateOne@22']) {
    const f = bySymbolLine.get(key);
    assert.equal(f.grade, 'REVIEW', key);
    assert.match(f.reason, /coverage records show this function was executed/, key);
  }
  const computed = bySymbolLine.get('internalComputed@18');
  assert.equal(computed.grade, 'REVIEW');
  assert.match(computed.reason, /getter\/setter was executed/);
  for (const key of ['internalDead@11', 'internalDeadMulti@13', 'internalComputedDead@20']) {
    const f = bySymbolLine.get(key);
    assert.equal(f.grade, 'SAFE', key);
    assert.equal(f.evidence.coverageCorroborated, true, key);
  }
  const root = path.join(__dirname, '..', 'fixtures', 'kotlin-kover', 'c-internal');
  const bareResult = scan(root, { kotlinSafe: true, noCoverage: true });
  assert.equal(bareResult.findings.filter((f) => f.grade === 'SAFE').length, 7);
});
