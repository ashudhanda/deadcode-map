'use strict';

/**
 * Batch 136: CI Maven invocation reading. A command surface
 * that runs Maven — a workflow `run:` step, a Makefile recipe,
 * a package.json script, an Azure Maven task, any shell the
 * readers already scan — builds a pom under property layers
 * no checked-in file declares: `mvn -f ci/pom-ci.xml
 * -Dscript.path=... -s ci/settings.xml verify`. Each recorded
 * invocation is applied as an invocation mode: the nearest
 * .mvn mode at or above the invocation's working directory
 * (the configuration Maven finds walking up from there), the
 * invocation's -D properties winning over maven.config's, its
 * -s/-gs settings merging over the mode's. Entries union with
 * the bare and .mvn-mode readings, so a CI -D override keeps
 * its target live without killing the pom default a bare
 * local build still uses; an alternate pom only the
 * invocation builds is read under the invocation alone, so
 * its overridden default stays dead. An exec:java goal
 * registers the exec.mainClass class even when the pom never
 * declares the exec plugin (Maven resolves it by prefix),
 * and a java-goal execution with no <mainClass> element runs
 * the exec.mainClass property's class. A backslash-newline
 * in a shell script is a line continuation, so a wrapped
 * invocation reads as one command.
 *
 * Measured before this batch (probe at HEAD 73211ec, each
 * package scanned as its own root, --java-safe;
 * hidden_files/maven-ci-measure-2026-12-20/): 5 live files
 * graded file SAFE (alternate-pom, settings-profile,
 * Makefile and npm-script shapes), 7 more carried false
 * REVIEW file findings, and 3 main classes had no entry
 * evidence. After: every live file is an entry, every
 * control stays SAFE. The web analyzer reads no build files
 * (pinned in test/web-batch15.test.js, not ported — web work
 * is deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');
const { discover, parseMavenArgs } = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'maven-ci-entries');

function fileFinding(findings, file) {
  return findings.find((f) => f.file === file && f.category === 'file' && !f.symbol);
}
function symbolFinding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

const PACKAGES = {
  'a-ci-alt-pom': {
    total: 3, grades: { SAFE: 1, REVIEW: 2 },
    live: ['automation/ci-live.js', 'automation/ci-util.js', 'automation/root-live.js'],
    controls: ['automation/dead.js'],
    mainClasses: [], notMainClasses: [],
  },
  'b-ci-define': {
    total: 7, grades: { SAFE: 3, REVIEW: 4 },
    live: ['automation/ci-only.js', 'automation/default.js'],
    controls: [],
    mainClasses: [
      'src/main/java/com/example/CiMain.java',
      'src/main/java/com/example/DefaultMain.java',
    ],
    notMainClasses: ['src/main/java/com/example/Dead.java'],
  },
  'c-ci-settings': {
    total: 4, grades: { SAFE: 1, REVIEW: 3 },
    live: ['automation/from-settings.js', 'automation/default.js'],
    controls: ['automation/inactive.js'],
    mainClasses: [], notMainClasses: [],
  },
  'd-ci-cwd': {
    total: 7, grades: { REVIEW: 7 },
    live: [
      'sub/automation/sub-ci.js', 'sub/automation/sub-default.js',
      'sub2/automation/sub2-ci.js', 'sub2/automation/sub2-default.js',
      'automation/root.js',
    ],
    controls: [],
    mainClasses: [], notMainClasses: [],
  },
  'e-ci-alt-override': {
    total: 3, grades: { SAFE: 1, REVIEW: 2 },
    live: ['ci/automation/ci.js'],
    controls: ['ci/automation/alt-default.js'],
    mainClasses: [], notMainClasses: [],
  },
  'f-ci-wrapper': {
    total: 3, grades: { SAFE: 1, REVIEW: 2 },
    live: ['ci/automation/wrapped.js'],
    controls: ['ci/automation/alt-default.js'],
    mainClasses: [], notMainClasses: [],
  },
  'g-ci-exec-java': {
    total: 5, grades: { SAFE: 3, REVIEW: 2 },
    live: ['src/main/java/com/example/Helper.java'],
    controls: [],
    mainClasses: ['src/main/java/com/example/Worker.java'],
    notMainClasses: ['src/main/java/com/example/Dead.java'],
  },
  'h-controls': {
    total: 6, grades: { SAFE: 2, REVIEW: 3, KEEP: 1 },
    live: ['automation/default.js'],
    controls: ['automation/echo-only.js', 'automation/expr.js'],
    mainClasses: [], notMainClasses: [],
  },
  'i-makefile': {
    total: 3, grades: { SAFE: 1, REVIEW: 2 },
    live: ['automation/make-live.js'],
    controls: ['automation/dead.js'],
    mainClasses: [], notMainClasses: [],
  },
  'j-azure': {
    total: 3, grades: { SAFE: 1, REVIEW: 2 },
    live: ['ci/automation/azure.js'],
    controls: ['ci/automation/alt-default.js'],
    mainClasses: [], notMainClasses: [],
  },
  'k-npm-script': {
    total: 3, grades: { SAFE: 3 },
    live: ['automation/npm-live.js'],
    controls: ['automation/dead.js'],
    mainClasses: [], notMainClasses: [],
  },
  'l-ci-mvn-config': {
    total: 4, grades: { SAFE: 1, REVIEW: 3 },
    live: ['automation/ci-wins.js', 'automation/config.js'],
    controls: ['automation/default.js'],
    mainClasses: [], notMainClasses: [],
  },
  'm-exec-java-goal': {
    total: 4, grades: { SAFE: 2, REVIEW: 2 },
    live: [],
    controls: [],
    mainClasses: ['src/main/java/com/example/GoalMain.java'],
    notMainClasses: ['src/main/java/com/example/Dead.java'],
  },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`maven-ci-entries ${pkg}: CI invocation entries register, controls stay SAFE`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    for (const file of spec.live) {
      assert.equal(fileFinding(result.findings, file), undefined,
        `${pkg}: ${file} is executed by the CI Maven build and must have no file finding`);
    }
    for (const file of spec.controls) {
      const f = fileFinding(result.findings, file);
      assert.ok(f && f.grade === 'SAFE', `${pkg}: control ${file} must stay file SAFE`);
    }
    const discovery = discover(dir, {});
    for (const file of spec.mainClasses) {
      const reason = discovery.entries.get(path.join(dir, file));
      assert.ok(reason && /main class/.test(reason),
        `${pkg}: ${file} must be a main-class entry, got ${reason}`);
    }
    for (const file of spec.notMainClasses) {
      const reason = discovery.entries.get(path.join(dir, file));
      assert.ok(!reason || !/main class/.test(reason),
        `${pkg}: ${file} must not be a main-class entry, got ${reason}`);
    }
  });
}

test('maven-ci-entries a-ci-alt-pom: CI entries carry their evidence, dead symbols still surface', () => {
  const dir = path.join(FIXTURE, 'a-ci-alt-pom');
  const discovery = discover(dir, {});
  const reason = discovery.entries.get(path.join(dir, 'automation/ci-live.js'));
  assert.ok(/via CI mvn invocation/.test(reason),
    `the alternate-pom entry names the CI invocation, got ${reason}`);
  const result = scan(dir, { javaSafe: true });
  assert.equal(symbolFinding(result.findings, 'automation/ci-util.js', 'ciUtil'), undefined,
    'the util only the CI script imports is live');
  const dead = symbolFinding(result.findings, 'automation/root-live.js', 'rootLive');
  assert.ok(dead && dead.grade === 'REVIEW', 'entry status keeps the file, never its dead symbols');
});

test('maven-ci-entries d-ci-cwd: the same-named root script stays a finding', () => {
  const dir = path.join(FIXTURE, 'd-ci-cwd');
  const result = scan(dir, { javaSafe: true });
  const f = fileFinding(result.findings, 'automation/sub-ci.js');
  assert.ok(f && f.grade === 'REVIEW',
    'the invocation runs in sub/, so the root copy of sub-ci.js is not its target');
});

test('maven-ci-entries g-ci-exec-java: the exec:java goal names its evidence', () => {
  const dir = path.join(FIXTURE, 'g-ci-exec-java');
  const discovery = discover(dir, {});
  const reason = discovery.entries.get(path.join(dir, 'src/main/java/com/example/Worker.java'));
  assert.ok(/exec:java goal/.test(reason), `goal main class carries its evidence, got ${reason}`);
});

test('parseMavenArgs: goals, attached forms and value options', () => {
  const parsed = parseMavenArgs(['-f', 'ci/pom.xml', '-Dscript.path=a.js', '--define=main.class=com.example.Main',
    '-s', 'ci/settings.xml', '-T', '4', '-P', 'release', '-pl', 'app', '-q', 'exec:java', 'verify']);
  assert.equal(parsed.file, 'ci/pom.xml');
  assert.equal(parsed.settings, 'ci/settings.xml');
  assert.equal(parsed.properties.get('script.path'), 'a.js');
  assert.equal(parsed.properties.get('main.class'), 'com.example.Main');
  assert.deepEqual(parsed.goals, ['exec:java', 'verify']);
  const attached = parseMavenArgs(['-fci/pom.xml', '-Dflag', '-gs', 'global.xml', '--', 'test']);
  assert.equal(attached.file, 'ci/pom.xml');
  assert.equal(attached.properties.get('flag'), 'true');
  assert.equal(attached.globalSettings, 'global.xml');
  assert.deepEqual(attached.goals, ['test']);
  const failFast = parseMavenArgs(['-ff', 'verify']);
  assert.equal(failFast.file, null, '-ff is --fail-fast, never an attached -f');
});
