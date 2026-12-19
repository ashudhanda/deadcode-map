'use strict';

// Kotlin internal tier (batch 128, Kotlin step 2 remainder).
// `internal` is module-scoped: visible only inside the set of
// files compiled together. When discovery proves a Gradle/Maven
// module completely scanned (build files apply the Kotlin
// plugin, no friend paths, no code generation, no source dir
// outside the root), an internal member with no in-module caller
// grades SAFE through the private path — the same proof shape as
// a private member in one file, one level up. An internal member
// of a private class is effectively private and needs no module
// proof. Overrides, open members, annotations, string mentions,
// effectful initializers, data-class properties, and coverage
// keep their REVIEW/KEEP grades. The probe
// (hidden_files/kotlin-internal-measure-2026-12-18/) measured
// every internal member REVIEW before this batch, live ones
// correctly absent.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { scan } = require('../src/index.js');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'kotlin-internal');
const cache = new Map();

function findingsFor(pkg) {
  if (!cache.has(pkg)) {
    cache.set(pkg, scan(path.join(FIXTURE, pkg), { kotlinSafe: true, javaSafe: true }).findings);
  }
  return cache.get(pkg);
}

function bySymbol(findings, fileSuffix, symbol) {
  return findings.find((f) => f.file.endsWith(fileSuffix) && f.symbol === symbol);
}

function gradeCounts(findings) {
  const grades = {};
  for (const f of findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
  return grades;
}

const PACKAGES = {
  'a-gradle-single': { total: 39, grades: { SAFE: 13, REVIEW: 23, KEEP: 3 } }, // batch 133: 38/22 before — refTarget cascades behind the dead useRef
  'b-gradle-multi': { total: 2, grades: { SAFE: 2 } },
  'c-no-build': { total: 3, grades: { SAFE: 1, REVIEW: 2 } },
  'd-maven': { total: 4, grades: { SAFE: 1, REVIEW: 1, KEEP: 2 } },
  'e-friend-paths': { total: 1, grades: { REVIEW: 1 } },
  'f-ksp': { total: 1, grades: { REVIEW: 1 } },
  'g-srcdirs-outside': { total: 1, grades: { REVIEW: 1 } },
  'h-no-kotlin-signal': { total: 1, grades: { REVIEW: 1 } },
  'i-parse-error': { total: 1, grades: { REVIEW: 1 } },
  'j-expect-actual': { total: 6, grades: { REVIEW: 6 } },
  'k-extension-context': { total: 9, grades: { SAFE: 7, REVIEW: 2 } }, // batch 133: 7/6/1 before — Crate.n + Crate cascade behind the dead Crate.bump
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`kotlin-internal ${pkg}: designed totals per package`, () => {
    const f = findingsFor(pkg);
    assert.equal(f.length, spec.total,
      `${pkg} total: got ${JSON.stringify(f.map((x) => `${x.grade}:${x.category}:${x.file}:${x.symbol || ''}`))}`);
    assert.deepEqual(gradeCounts(f), spec.grades, `${pkg} grades`);
  });
}

test('a-gradle-single: dead internals grade SAFE in the proven module', () => {
  const f = findingsFor('a-gradle-single');
  for (const symbol of ['deadInternal', 'deadProp', 'helperOfDead', 'deadMethod',
    'deadMemberProp', 'writtenOnly', 'cascadeTarget', 'cascadeCaller', 'innerInternal',
    'hiddenInternal', 'hiddenProp']) {
    const hit = bySymbol(f, 'Main.kt', symbol);
    assert.equal(hit.grade, 'SAFE', `${symbol} must grade SAFE`);
    assert.match(hit.reason, /internal (function|property) in a proven-complete module/);
  }
  const ctor = f.find((x) => x.symbol === 'constructor' && x.grade === 'SAFE');
  assert.match(ctor.reason, /internal constructor in a proven-complete module/);
});

test('a-gradle-single: live internals earn no finding (main, test friend)', () => {
  const f = findingsFor('a-gradle-single');
  for (const symbol of ['liveInternal', 'liveProp', 'testOnlyInternal', 'compute']) {
    assert.equal(bySymbol(f, 'Main.kt', symbol), undefined, `${symbol} must not be flagged`);
  }
  // Batch 133: the callable reference in useRef credits refTarget
  // (attributed to useRef), but useRef itself has no live caller,
  // so refTarget surfaces as a REVIEW cascade naming useRef.
  const refTarget = bySymbol(f, 'Main.kt', 'refTarget');
  assert.equal(refTarget.grade, 'REVIEW');
  assert.deepEqual(refTarget.evidence.cascade.via, ['src/main/kotlin/com/example/Refs.kt:useRef']);
});

test('a-gradle-single: dispatch, annotation, string and effect guards stay REVIEW/KEEP', () => {
  const f = findingsFor('a-gradle-single');
  const open = f.filter((x) => x.symbol === 'openInternal');
  assert.equal(open.length, 2);
  assert.match(open.find((x) => x.reason.includes('open internal')).reason, /overridable inside the module/);
  assert.match(open.find((x) => x.reason.includes('internal override')).reason, /dispatched through its supertype/);
  assert.equal(bySymbol(f, 'Main.kt', 'annotatedInternal').grade, 'KEEP');
  assert.equal(bySymbol(f, 'Main.kt', 'x').grade, 'REVIEW'); // Point.x data-class property (first x)
  const pointX = f.find((x) => x.symbol === 'x' && x.reason.includes('data-class'));
  assert.equal(pointX.grade, 'REVIEW');
  assert.match(bySymbol(f, 'Main.kt', 'mentionedByName').reason, /string literal/);
  assert.match(bySymbol(f, 'Main.kt', 'effectProp').reason, /initializer calls a function/);
});

test('b-gradle-multi: each settings project is its own proven module', () => {
  const f = findingsFor('b-gradle-multi');
  assert.equal(bySymbol(f, 'Lib.kt', 'libDead').grade, 'SAFE');
  assert.equal(bySymbol(f, 'App.kt', 'appDead').grade, 'SAFE');
  assert.equal(bySymbol(f, 'Lib.kt', 'libLive'), undefined);
});

test('c-no-build: no module proof without a build, effective-private still SAFE', () => {
  const f = findingsFor('c-no-build');
  assert.match(bySymbol(f, 'Plain.kt', 'plainDead').reason, /no Gradle\/Maven module boundary is proven/);
  const hidden = bySymbol(f, 'Plain.kt', 'hiddenPlainInternal');
  assert.equal(hidden.grade, 'SAFE');
  assert.match(hidden.reason, /inside a private class, so effectively private/);
});

test('d-maven: pom module proves internal SAFE, test friend use credited', () => {
  const f = findingsFor('d-maven');
  assert.equal(bySymbol(f, 'MavenMain.kt', 'mavenDead').grade, 'SAFE');
  assert.equal(bySymbol(f, 'MavenMain.kt', 'mavenLive'), undefined);
});

test('unproven boundaries name their blocker', () => {
  assert.match(bySymbol(findingsFor('e-friend-paths'), 'Friend.kt', 'friendDead').reason, /friend paths/);
  assert.match(bySymbol(findingsFor('f-ksp'), 'Ksp.kt', 'kspDead').reason, /code generation/);
  assert.match(bySymbol(findingsFor('g-srcdirs-outside'), 'SrcDirs.kt', 'srcDirsDead').reason, /source directory outside the scanned root/);
  assert.match(bySymbol(findingsFor('h-no-kotlin-signal'), 'NoSignal.kt', 'noSignalDead').reason, /apply no Kotlin plugin/);
  assert.match(bySymbol(findingsFor('i-parse-error'), 'Good.kt', 'goodDead').reason, /parse errors/);
});

test('j-expect-actual: expect members pair with actuals, neither side grades SAFE', () => {
  const f = findingsFor('j-expect-actual');
  const common = 'commonMain/kotlin/com/example/Widget.kt';
  const jvm = 'jvmMain/kotlin/com/example/Widget.kt';
  // Live pairs earn no finding on either side: the common call
  // credits the actual through the compiler pairing, and the
  // expect declaration is live in its own file.
  for (const symbol of ['compute', 'state', 'size', 'v']) {
    assert.equal(bySymbol(f, common, symbol), undefined, `expect ${symbol} must not be flagged`);
    assert.equal(bySymbol(f, jvm, symbol), undefined, `actual ${symbol} must not be flagged`);
  }
  // Dead pairs stay REVIEW with the expect/actual reason — the
  // compiler matches the pair, so neither side is auto-deleted.
  for (const file of [common, jvm]) {
    const dead = bySymbol(f, file, 'deadExpect');
    assert.equal(dead.grade, 'REVIEW');
    assert.match(dead.reason, /expect\/actual declaration/);
    const ctor = bySymbol(f, file, 'constructor');
    assert.equal(ctor.grade, 'REVIEW');
    assert.match(ctor.reason, /expect\/actual declaration/);
  }
  // The Gadget constructor pair is constructed from common
  // code: no constructor finding names Gadget's arity-1 pair
  // (the two constructor findings above are Gizmo's).
  assert.equal(f.filter((x) => x.symbol === 'constructor').length, 2);
});

test('k-extension-context: receiver contexts, overload types and precedence resolve credit', () => {
  const f = findingsFor('k-extension-context');
  // Box.bump is credited by the receiver call; the same-named
  // Crate.bump is not — the receiver type tells them apart.
  const bumps = f.filter((x) => x.symbol === 'bump');
  assert.equal(bumps.length, 1);
  assert.equal(bumps[0].grade, 'SAFE');
  // The bare reads/writes inside Box.bump bind Box's members
  // through the extension receiver: count and reset are live.
  assert.equal(bySymbol(f, 'Box.kt', 'count'), undefined);
  assert.equal(bySymbol(f, 'Box.kt', 'reset'), undefined);
  // Crate.n is written only by the dead Crate.bump. Batch 127
  // credited it at file level (the writing file is live); the
  // batch-133 caller-def cascade attributes the write to
  // Crate.bump, which is proven SAFE, so n grades SAFE and the
  // Crate class itself surfaces REVIEW.
  assert.equal(bySymbol(f, 'Box.kt', 'n').grade, 'SAFE');
  assert.deepEqual(bySymbol(f, 'Box.kt', 'n').evidence.cascade.via,
    ['src/main/kotlin/com/example/internal/Ext.kt:bump']);
  assert.equal(bySymbol(f, 'Box.kt', 'Crate').grade, 'REVIEW');
  // Overloads resolve by argument type: tag(3) credits the Int
  // overload, the String overload is dead.
  const tags = f.filter((x) => x.symbol === 'tag');
  assert.equal(tags.length, 1);
  assert.equal(tags[0].grade, 'SAFE');
  // Member precedence: Gauge.read the member binds the call,
  // the same-signature extension is dead.
  assert.equal(bySymbol(f, 'Box.kt', 'read'), undefined);
  assert.equal(bySymbol(f, 'Ext.kt', 'read').grade, 'SAFE');
  // Extension specificity: Circle.area binds a Circle
  // receiver, Shape.area is dead.
  const areas = f.filter((x) => x.symbol === 'area');
  assert.equal(areas.length, 1);
  assert.equal(areas[0].grade, 'SAFE');
  // Lambda receivers stack with extension receivers: emit
  // binds through Scope inside sequence { }, and the private
  // SequenceScope extension binds through the lambda receiver.
  assert.equal(bySymbol(f, 'Box.kt', 'emit'), undefined);
  assert.equal(bySymbol(f, 'Ext.kt', 'collectAll'), undefined);
  assert.equal(bySymbol(f, 'Ext.kt', 'emitTwice'), undefined);
  assert.equal(bySymbol(f, 'Ext.kt', 'neverEmitted').grade, 'SAFE');
  // Member extensions need their dispatch receiver in scope:
  // Tools.twice is called inside Tools, OtherTools.thrice
  // nowhere.
  assert.equal(bySymbol(f, 'Box.kt', 'twice'), undefined);
  assert.equal(bySymbol(f, 'Box.kt', 'thrice').grade, 'SAFE');
});

test('a-subscan: scanning inside the module voids the proof', () => {
  const f = scan(path.join(FIXTURE, 'a-gradle-single', 'src', 'main', 'kotlin'),
    { kotlinSafe: true, javaSafe: true }).findings;
  assert.equal(bySymbol(f, 'Main.kt', 'deadInternal').grade, 'REVIEW');
  assert.equal(bySymbol(f, 'Main.kt', 'testOnlyInternal').grade, 'REVIEW');
  // Effective-private internals keep their file-scoped proof.
  assert.equal(bySymbol(f, 'Main.kt', 'hiddenInternal').grade, 'SAFE');
  assert.equal(bySymbol(f, 'Main.kt', 'deadPrivateCaller').grade, 'SAFE');
});

test('kotlinSafe off: internal SAFE demotes to REVIEW with the gate note', () => {
  const f = scan(path.join(FIXTURE, 'a-gradle-single'), { javaSafe: true }).findings;
  const hit = bySymbol(f, 'Main.kt', 'deadInternal');
  assert.equal(hit.grade, 'REVIEW');
  assert.match(hit.reason, /Kotlin SAFE is disabled by default/);
});
