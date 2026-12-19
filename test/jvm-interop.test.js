'use strict';

// JVM cross-file member / accessor / constructor credit (batch 127,
// Kotlin step 2 interop half). Before this batch, a live cross-file
// property or field read graded REVIEW "reachable from outside
// this file" with 0 readers, a Java getX() call onto a Kotlin
// property credited nothing, a Kotlin synthetic-property read of a
// Java getter credited nothing, and a constructed class's public
// constructors stayed REVIEW. The probe
// (hidden_files/kotlin-interop-measure-2026-12-18/) measured 16 /
// 17 / 27 / 6 findings across the first four packages, every live
// interop use uncredited; after: 7 / 9 / 20 / 4, all controls.
// The channels credit only an unambiguous target: receiver typing
// and the supertype graph narrow the candidates, and exactly one
// survivor earns the credit — an ambiguous read credits neither.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { scan } = require('../src/index.js');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'jvm-interop');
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
  'a-kotlin-reads': { total: 7, grades: { REVIEW: 7 } },
  'b-java-reads': { total: 6, grades: { REVIEW: 6 } }, // batch 130: 9 before (Reader main/args/class no longer grade)
  'c-ctors': { total: 17, grades: { REVIEW: 17 } }, // batch 130: 20 before (Factory main/args/class)
  // Batch 128: d-internal carries a Kotlin Gradle build, so its
  // module is proven complete and the dead internals grade SAFE.
  'd-internal': { total: 4, grades: { SAFE: 4 } },
  'e-ambiguity': { total: 10, grades: { REVIEW: 10 } }, // batch 133: 9 before — importedField cascades behind the dead StaticReader.read
  // Batch 134: identical call shapes (help/0 on a Util receiver)
  // from three caller files in three packages. Candidate
  // resolution is memoized per (caller file, name, arity); a
  // key missing the caller file would hand p2's call p1's
  // candidate list and leave p2.Util.help uncredited (verified
  // by breaking the key: 6 findings, p2 help REVIEW).
  'f-call-shapes': { total: 5, grades: { REVIEW: 5 } },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`jvm-interop ${pkg}: designed totals per package`, () => {
    const f = findingsFor(pkg);
    assert.equal(f.length, spec.total,
      `${pkg} total: got ${JSON.stringify(f.map((x) => `${x.grade}:${x.category}:${x.file}:${x.symbol || ''}`))}`);
    assert.deepEqual(gradeCounts(f), spec.grades, `${pkg} grades`);
  });
}

test('f-call-shapes: identical call shapes resolve per caller file', () => {
  const f = findingsFor('f-call-shapes');
  // help/0 on a Util receiver is called from p1.Main (same
  // package), p2.Main (same package) and p3.Caller (imports
  // p1.Util): each call credits its own package's Util.help,
  // and the help(int) overload credits by arity.
  assert.equal(bySymbol(f, 'p1/Util.java', 'help'), undefined, 'p1 help must not be flagged');
  assert.equal(bySymbol(f, 'p2/Util.java', 'help'), undefined, 'p2 help must not be flagged');
  assert.equal(bySymbol(f, 'p1/Util.java', 'deadHelp').grade, 'REVIEW', 'p1 deadHelp stays REVIEW');
  assert.equal(bySymbol(f, 'p2/Util.java', 'deadHelp').grade, 'REVIEW', 'p2 deadHelp stays REVIEW');
});

test('a-kotlin-reads: Kotlin reads credit Kotlin and Java members across files', () => {
  const f = findingsFor('a-kotlin-reads');
  // Top-level val (bare read), member prop, written var, companion
  // prop, object prop, Java field, Java static field, and the Java
  // getter behind the synthetic property `j.label` are all read
  // from Reader.kt: no finding.
  for (const symbol of ['topVal', 'memberProp', 'mutableProp', 'companionProp',
    'singletonProp', 'Companion']) {
    assert.equal(bySymbol(f, 'Holder.kt', symbol), undefined, `${symbol} must not be flagged`);
  }
  for (const symbol of ['javaField', 'javaStaticField', 'getLabel']) {
    assert.equal(bySymbol(f, 'JavaHolder.java', symbol), undefined, `${symbol} must not be flagged`);
  }
  // Dead controls stay REVIEW (non-private members are never SAFE).
  for (const symbol of ['topDeadVal', 'memberDeadProp', 'companionDead', 'singletonDead']) {
    assert.equal(bySymbol(f, 'Holder.kt', symbol).grade, 'REVIEW', `${symbol} must stay REVIEW`);
  }
  for (const symbol of ['javaDeadField', 'javaStaticDead', 'getDeadLabel']) {
    assert.equal(bySymbol(f, 'JavaHolder.java', symbol).grade, 'REVIEW', `${symbol} must stay REVIEW`);
  }
});

test('b-java-reads: Java reads credit Java fields and Kotlin properties', () => {
  const f = findingsFor('b-java-reads');
  // Field + static field reads, and every Kotlin accessor form:
  // facade getter (getKtTopVal), member getter (getKtProp),
  // setter (setKtMutable), @JvmField companion field access,
  // Companion getter, object INSTANCE getter.
  for (const symbol of ['field', 'staticField']) {
    assert.equal(bySymbol(f, 'JavaHolder2.java', symbol), undefined, `${symbol} must not be flagged`);
  }
  for (const symbol of ['ktTopVal', 'ktProp', 'ktMutable', 'ktCompanion',
    'ktCompanionProp', 'ktSingletonProp']) {
    assert.equal(bySymbol(f, 'KotlinHolder.kt', symbol), undefined, `${symbol} must not be flagged`);
  }
  for (const symbol of ['deadField', 'staticDead']) {
    assert.equal(bySymbol(f, 'JavaHolder2.java', symbol).grade, 'REVIEW', `${symbol} must stay REVIEW`);
  }
  for (const symbol of ['ktTopDead', 'ktDeadProp', 'ktCompanionDead', 'ktSingletonDead']) {
    assert.equal(bySymbol(f, 'KotlinHolder.kt', symbol).grade, 'REVIEW', `${symbol} must stay REVIEW`);
  }
});

test('c-ctors: constructor calls credit the invoked constructor only', () => {
  const f = findingsFor('c-ctors');
  const ctors = f.filter((x) => x.symbol === 'constructor');
  // Gadget(int) via Kotlin + super(7), Gadget(int,int) via Java,
  // SubGadget() via Java, Widget secondary ctor via Kotlin,
  // SecondaryOnly(int), Base(int) via `Sub : Base(1)`, and the
  // exact-arity Varargs(int) (preferred over the varargs overload)
  // are constructed: no finding. Four constructors remain REVIEW:
  // DeadWidget's, SecondaryOnly(int,int), Base(int,int), and the
  // varargs Varargs constructor.
  assert.equal(ctors.length, 4, `expected 4 unconstructed constructors, got ${JSON.stringify(ctors.map((x) => `${x.file}:${x.startLine}`))}`);
  assert.ok(ctors.every((x) => x.grade === 'REVIEW'));
  // Widget.size is read from both factories (a.size, getSize()).
  assert.equal(bySymbol(f, 'Widgets.kt', 'size') && bySymbol(f, 'Widgets.kt', 'size').startLine, 7,
    'only DeadWidget.size (line 7) keeps its REVIEW — Widget.size is credited');
  assert.equal(bySymbol(f, 'Widgets.kt', 'DeadWidget').grade, 'REVIEW');
});

test('d-internal: internal members used in-module are credited, dead ones SAFE in the proven module', () => {
  const f = findingsFor('d-internal');
  // internalUsed / internalMethodUsed were already credited by the
  // call channel; internalValUsed / internalPropUsed join them
  // through the member-read channel.
  for (const symbol of ['internalUsed', 'internalValUsed', 'internalMethodUsed', 'internalPropUsed']) {
    assert.equal(bySymbol(f, 'Api.kt', symbol), undefined, `${symbol} must not be flagged`);
  }
  // Batch 128 built the internal tier: this package's Gradle
  // build proves the module complete, so the dead internals
  // grade SAFE (they were REVIEW while boundaries were
  // unproven). The full boundary matrix lives in
  // test/kotlin-internal.test.js.
  for (const symbol of ['internalDead', 'internalValDead', 'internalMethodDead', 'internalPropDead']) {
    const finding = bySymbol(f, 'Api.kt', symbol);
    assert.equal(finding.grade, 'SAFE', `${symbol} must grade SAFE`);
    assert.match(finding.reason, /proven-complete module/);
  }
});

test('e-ambiguity: receiver typing, super reads, and static imports decide', () => {
  const f = findingsFor('e-ambiguity');
  // Left.shared is read through a Left-typed parameter: credited.
  // Right.shared is read only through a call result (receiver type
  // untracked), so the read is ambiguous and credits neither —
  // Right.shared keeps its REVIEW (the fail-open limit).
  const shared = f.filter((x) => x.symbol === 'shared');
  assert.equal(shared.length, 1, 'exactly one shared keeps its REVIEW');
  assert.equal(shared[0].startLine, 9, 'the surviving shared is Right.shared at line 9');
  assert.equal(bySymbol(f, 'Holders.kt', 'rightOnly'), undefined,
    'r.rightOnly (constructor-typed receiver) must credit Right.rightOnly');
  assert.equal(bySymbol(f, 'Holders.kt', 'leftOnly').grade, 'REVIEW');
  // super.baseProp credits Base.baseProp across files; the Child
  // override keeps its own REVIEW (a super read never counts as a
  // use of the override).
  assert.equal(bySymbol(f, 'Holders.kt', 'baseProp'), undefined,
    'Base.baseProp must be credited by the super read');
  const override = bySymbol(f, 'Child.kt', 'baseProp');
  assert.equal(override.grade, 'REVIEW');
  assert.match(override.reason, /override property/);
  assert.equal(bySymbol(f, 'Holders.kt', 'baseDead').grade, 'REVIEW');
  // A statically imported field read bare credits its field,
  // attributed to the reading definition (batch 133): the only
  // reader, StaticReader.read, has no live caller, so the field
  // surfaces as a REVIEW cascade naming it.
  const importedField = bySymbol(f, 'Statics.java', 'importedField');
  assert.equal(importedField.grade, 'REVIEW');
  assert.deepEqual(importedField.evidence.cascade.via,
    ['src/main/java/com/example/StaticReader.java:read']);
  assert.equal(bySymbol(f, 'Statics.java', 'unimportedField').grade, 'REVIEW');
});
