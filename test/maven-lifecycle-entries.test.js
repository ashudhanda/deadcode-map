'use strict';

/**
 * Batch 138: lifecycle-bound managed-only Maven plugins + the
 * registered-launcher class suppression. Maven binds core
 * plugins to lifecycle phases by packaging (jar/war/ear/ejb/rar
 * get their packaging plugin at package, pom gets only install
 * + deploy, maven-plugin gets jar:jar + plugin:descriptor),
 * and a lifecycle-bound plugin's pluginManagement configuration
 * and executions take effect with no build declaration — a
 * managed maven-jar-plugin manifest mainClass really is written
 * into the jar. Batch 135 read pluginManagement as inert, so
 * those main classes registered nothing. Now the module's
 * packaging (own pom only, property-substituted, absent or
 * unresolved = jar) selects the bound plugins; a bound plugin
 * with no build declaration gets an effective record synthesized
 * from its managed one, and every bound plugin carries its
 * default-<goal> executions, so <phase>none</phase> on
 * default-jar unbinds jar creation while a phase-none on a
 * custom execution leaves the default execution live. An
 * unknown/custom packaging gets the jar bindings, fail-open.
 * Non-lifecycle plugins (shade, exec, spring-boot) stay inert
 * managed-only.
 *
 * Companion fix, measured in the same probe: even a
 * build-declared main class left its class graded REVIEW,
 * because class suppression keyed only on a main method. A
 * class a build file registers as its main class (Maven or
 * Gradle) is now suppressed like an entry-main holding class —
 * the JVM launches it by name, main method or not (a JavaFX
 * Application subclass has none). Its methods still grade
 * normally: the entry keeps the class, never its dead members.
 *
 * Measured before this batch (probe at HEAD 4be2e3c, each
 * package scanned as its own root, --java-safe;
 * hidden_files/maven-lifecycle-measure-2026-12-20/): 8 packages
 * missed a live managed main-class entry, 1 more lost its entry
 * evidence, and the build-declared control's launcher class
 * still graded REVIEW; 0 false SAFE. After: every registering
 * package reports the entry and no launcher-class finding, and
 * every control is unchanged. The web analyzer reads no build
 * files (pinned in test/web-batch15.test.js, not ported — web
 * work is deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const {
  discover, mavenEntries, mavenPackaging, mavenLifecycleBindings,
} = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'maven-lifecycle-entries');

function symbolFinding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

// Every package carries the same sources: Boot (a JavaFX
// Application shape with no main method — registration is the
// only thing that can make it an entry), Main (main-method
// control), Helper (help() called by both, plus dead controls)
// and Dead (must-stay control). `registers` packages must show
// the Boot entry and no Boot class finding; controls must keep
// the Boot class REVIEW and register nothing.
const PACKAGES = {
  'a-managed-jar-boot': { registers: true },
  'b-managed-jar-main': { registers: false, mainRegisters: true },
  'c-managed-jar-exec': { registers: true },
  'd-build-jar': { registers: true },
  'e-managed-shade': { registers: false },
  'f-managed-exec': { registers: false },
  'g-pom-packaging': { registers: false },
  'h-war': { registers: true },
  'i-parent-managed': { registers: true, prefix: 'app/' },
  'j-phase-none': { registers: false },
  'k-maven-plugin-packaging': { registers: true },
  'l-no-packaging': { registers: true },
  'm-manifest-entries': { registers: true },
  'n-property': { registers: true },
  'o-spring-boot-managed': { registers: false },
  'p-custom-packaging': { registers: true },
  'q-build-phase-none': { registers: false },
  'r-managed-custom-none': { registers: true },
  's-build-custom-none': { registers: true },
  't-ear': { registers: true },
  'u-packaging-property': { registers: true },
  'v-groupless': { registers: true },
  'w-gradle-mainclass': { registers: true },
  // Batch 144: this pom declares no kotlin-maven-plugin,
  // so nothing compiles its .kt files — Boot stays live
  // through its main-class registration, while the
  // unreferenced Dead.kt / Main.kt grade not-compiled.
  'x-kotlin-launcher': { registers: true, kotlin: true, nc: true },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`maven-lifecycle-entries ${pkg}: ${spec.registers ? 'managed main class registers, launcher class suppressed' : 'control registers nothing'}`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    const prefix = spec.prefix || '';
    const ext = spec.kotlin ? 'kt' : 'java';
    const langDir = spec.kotlin ? 'src/main/kotlin/com/example' : 'src/main/java/com/example';
    const boot = `${prefix}${langDir}/Boot.${ext}`;
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    if (spec.registers) {
      assert.equal(result.findings.length, spec.nc ? 13 : 10, `${pkg} total`);
      assert.deepEqual(grades, spec.nc ? { REVIEW: 4, SAFE: 9 } : { REVIEW: 6, SAFE: 4 }, `${pkg} grades`);
      assert.equal(symbolFinding(result.findings, boot, 'Boot'), undefined,
        `${pkg}: the registered launcher class is never a finding`);
    } else {
      assert.equal(result.findings.length, 11, `${pkg} total`);
      assert.deepEqual(grades, { REVIEW: 7, SAFE: 4 }, `${pkg} grades`);
      const bootClass = symbolFinding(result.findings, boot, 'Boot');
      assert.ok(bootClass && bootClass.grade === 'REVIEW' && bootClass.category === 'class',
        `${pkg}: an unregistered Boot stays a REVIEW class finding`);
    }
    // Methods grade normally in every package: registration
    // keeps the class, never its dead members, and the controls
    // are identical registered or not.
    const start = symbolFinding(result.findings, boot, 'start');
    assert.ok(start && start.grade === 'REVIEW', `${pkg}: Boot.start stays REVIEW`);
    const unusedPublic = symbolFinding(result.findings, boot, 'unusedPublic');
    assert.ok(unusedPublic && unusedPublic.grade === 'REVIEW', `${pkg}: Boot.unusedPublic stays REVIEW`);
    const deadPrivate = symbolFinding(result.findings, boot, 'deadPrivate');
    assert.ok(deadPrivate && deadPrivate.grade === 'SAFE', `${pkg}: Boot.deadPrivate stays SAFE`);
    const dead = symbolFinding(result.findings, `${prefix}${langDir}/Dead.${ext}`, 'Dead');
    if (spec.nc) {
      assert.ok(dead && dead.grade === 'SAFE' && /not compiled/.test(dead.reason),
        `${pkg}: Dead.kt is not compiled by a pom with no Kotlin plugin`);
    } else {
      assert.ok(dead && dead.grade === 'REVIEW', `${pkg}: Dead class control stays REVIEW`);
    }
    const deadHelp = symbolFinding(result.findings, `${prefix}${langDir}/Helper.${ext}`, 'deadHelp');
    assert.ok(deadHelp && deadHelp.grade === 'SAFE', `${pkg}: Helper.deadHelp control stays SAFE`);
    const discovery = discover(dir, {});
    const bootReason = discovery.entries.get(path.join(dir, boot));
    if (spec.registers) {
      assert.ok(bootReason && /main class/.test(bootReason),
        `${pkg}: Boot must be a main-class entry, got ${bootReason}`);
    } else {
      assert.ok(!bootReason || !/main class/.test(bootReason),
        `${pkg}: Boot must not be a main-class entry, got ${bootReason}`);
    }
    if (spec.mainRegisters) {
      const mainReason = discovery.entries.get(path.join(dir, `${prefix}${langDir}/Main.${ext}`));
      assert.ok(mainReason && /main class/.test(mainReason),
        `${pkg}: Main gains its Maven entry evidence, got ${mainReason}`);
    }
  });
}

test('maven-lifecycle-entries i-parent-managed: the entry carries its inheritance evidence', () => {
  const dir = path.join(FIXTURE, 'i-parent-managed');
  const discovery = discover(dir, {});
  const reason = discovery.entries.get(path.join(dir, 'app/src/main/java/com/example/Boot.java'));
  assert.ok(/inherited from parent POM/.test(reason),
    `a parent-managed main class names its source, got ${reason}`);
});

test('mavenPackaging: own pom only, absent and unresolved fail open to jar', () => {
  const chainOf = (ownXml, parentXml) => [
    ...(parentXml ? [{ dir: '/p', xml: parentXml }] : []),
    { dir: '/p/app', xml: ownXml },
  ];
  const noSub = (s) => s;
  assert.equal(mavenPackaging(chainOf('<project></project>'), noSub), 'jar');
  assert.equal(mavenPackaging(chainOf('<project><packaging>pom</packaging></project>'), noSub), 'pom');
  assert.equal(mavenPackaging(chainOf('<project><packaging> WAR </packaging></project>'), noSub), 'war');
  assert.equal(mavenPackaging(chainOf('<project><packaging>${pkg.type}</packaging></project>'), noSub), 'jar',
    'an unresolved property fails open to jar');
  assert.equal(mavenPackaging(chainOf('<project><packaging>${pkg.type}</packaging></project>'),
    (s) => s.replace('${pkg.type}', 'ear')), 'ear', 'a resolved property names the packaging');
  assert.equal(mavenPackaging(chainOf('<project></project>', '<project><packaging>war</packaging></project>'), noSub), 'jar',
    'packaging is not inherited from the parent');
  assert.equal(mavenPackaging(chainOf('<project><build><plugins><plugin><packaging>war</packaging></plugin></plugins></build></project>'), noSub), 'jar',
    'a packaging element nested in the build is not the module packaging');
});

test('mavenLifecycleBindings: pom binds no jar goal, unknown packaging fails open to jar', () => {
  const jar = 'org.apache.maven.plugins:maven-jar-plugin';
  assert.ok(mavenLifecycleBindings('jar').has(jar));
  assert.ok(mavenLifecycleBindings('maven-plugin').has(jar), 'maven-plugin packaging still runs jar:jar');
  assert.ok(mavenLifecycleBindings('war').has('org.apache.maven.plugins:maven-war-plugin'));
  assert.ok(!mavenLifecycleBindings('war').has(jar), 'war binds war:war, not jar:jar');
  assert.ok(!mavenLifecycleBindings('pom').has(jar), 'pom packaging binds no packaging plugin');
  assert.ok(mavenLifecycleBindings('bundle').has(jar), 'custom packaging gets the jar bindings');
  assert.deepEqual(mavenLifecycleBindings('jar').get(jar), ['jar'], 'the default execution is default-jar');
});

test('mavenEntries: a managed-only jar plugin registers under jar packaging and not under pom', () => {
  const dir = path.join(FIXTURE, 'a-managed-jar-boot');
  const { codeFiles } = discover(dir, {});
  const managed = fs.readFileSync(path.join(dir, 'pom.xml'), 'utf8');
  const registered = mavenEntries(dir, managed, codeFiles).map((e) => path.relative(dir, e.file));
  assert.ok(registered.includes('src/main/java/com/example/Boot.java'),
    'the lifecycle-bound managed jar plugin registers its main class');
  const pomPackaging = managed.replace('<packaging>jar</packaging>', '<packaging>pom</packaging>');
  const unregistered = mavenEntries(dir, pomPackaging, codeFiles).map((e) => path.relative(dir, e.file));
  assert.ok(!unregistered.includes('src/main/java/com/example/Boot.java'),
    'pom packaging binds no jar goal, so the managed config registers nothing');
  const phaseNone = fs.readFileSync(path.join(FIXTURE, 'j-phase-none', 'pom.xml'), 'utf8');
  const disabled = mavenEntries(dir, phaseNone, codeFiles).map((e) => path.relative(dir, e.file));
  assert.ok(!disabled.includes('src/main/java/com/example/Boot.java'),
    'default-jar bound to phase none unbinds jar creation');
});
