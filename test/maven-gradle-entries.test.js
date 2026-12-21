'use strict';

/**
 * Batch 121: Maven / Gradle build files register the files a
 * build executes by path — exec-maven-plugin and antrun commands,
 * frontend-maven-plugin goal arguments, Gradle Exec tasks (every
 * definition form), exec {} blocks, ant.exec, NodeTask scripts —
 * plus the build's main classes (jar manifest <mainClass>,
 * spring-boot mainClass, exec:java, antrun <java>, application /
 * JavaExec mainClass, jar Main-Class, ant.java).
 *
 * Measured before this batch (probe at
 * hidden_files/maven-gradle-measure-2026-12-17/, each package
 * scanned as its own root, --java-safe): a-maven 39 findings /
 * 13 SAFE, b-gradle and c-gradle-kts 41 / 16 — the build-executed
 * scripts graded file SAFE (seed_db.py named only through a
 * ${property}, sub/check.js under a declared working directory,
 * the legacy task's script, and the asset-util cascade behind
 * gen-assets.js); gen-assets.js itself only reached REVIEW
 * through the string-mention net. A --fix would delete scripts
 * the build runs. After: a-maven 36 / 11, b-gradle 35 / 11,
 * c-gradle-kts 36 / 12 — every remaining SAFE is a control.
 * d-plain (same shapes, no build files) is unchanged at 41 / 16.
 *
 * The readers (src/discover.js mavenEntries, gradleEntries)
 * resolve scripts from the build file's directory (the module
 * basedir) or the working directory the build declares, through
 * the shared shell scan, and register them as pkgEntries — so a
 * dead export inside a live build script still surfaces. Maven
 * ${property} substitution reads <properties> plus
 * ${project.basedir}; a plugin declared only in
 * <pluginManagement> never runs and registers nothing, and a
 * <skip>true</skip> execution registers nothing. Gradle reads
 * def/val/ext string variables, $projectDir / $rootDir, args
 * accumulation (args = replaces, args += appends), and skips
 * enabled = false / onlyIf { false } tasks; comments are blanked
 * first. Main classes resolve by package-path suffix onto the
 * scanned tree; Java grading is visibility-based, so the
 * registration records entry evidence (and covers varargs /
 * final / instance mains the signature pattern misses) rather
 * than moving grades — the Boot.java control (standard String[]
 * main, already an entry by signature) grades identically.
 * Source directories (build-helper <sources>, Gradle sourceSets,
 * testSourceDirectory) register nothing: Java grading is
 * directory-independent, so they move no grade — measured, the
 * src-gen and src/it findings are identical with and without
 * build files. The web analyzer reads no build files (pinned in
 * test/web-batch15.test.js, not ported — web work is
 * deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const { discover, mavenEntries, gradleEntries } = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'maven-gradle-entries');

function fileFinding(findings, file) {
  return findings.find((f) => f.file === file && f.category === 'file' && !f.symbol);
}
function symbolFinding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

// Totals reflect batch 126's JVM cross-file credit: WorkerIT's
// real call to Worker.work() credits the Worker class and the
// work method in every package (−2 REVIEW each vs batch 125).
const PACKAGES = {
  'a-maven': {
    total: 31, grades: { SAFE: 13, REVIEW: 11, KEEP: 7 }, // batch 144: the build-helper execution declares no goals, so src-gen is never added as a source root and Generated.java grades not-compiled SAFE with a file finding (29 before); batch 143: the declared src/it test root KEEPs its helpers (28/11/17 before); batch 130: 34/23 before Java entry mains stopped grading
    live: ['automation/gen-assets.js', 'automation/asset-util.js',
      'automation/seed_db.py', 'automation/sub/check.js'],
    controls: ['automation/comment-only.js', 'automation/legacy.js',
      'automation/plain-dead.js', 'automation/plain_dead.py', 'check.js'],
    mainClasses: ['src/main/java/com/example/Main.java', 'src/main/java/com/example/Boot.java'],
  },
  'b-gradle': {
    total: 28, grades: { SAFE: 9, REVIEW: 12, KEEP: 7 }, // batch 143: the declared src/it test root KEEPs its helpers (27/11/16 before); batch 130: 33/22 before
    live: ['automation/gen-assets.js', 'automation/asset-util.js',
      'automation/seed_db.py', 'automation/sub/check.js', 'automation/legacy.js'],
    controls: ['automation/comment-only.js', 'automation/echo-only.js',
      'automation/plain-dead.js', 'automation/plain_dead.py', 'check.js'],
    mainClasses: ['src/main/java/com/example/Main.java', 'src/main/java/com/example/Worker.java'],
  },
  'c-gradle-kts': {
    total: 29, grades: { SAFE: 10, REVIEW: 12, KEEP: 7 }, // batch 143: the declared src/it test root KEEPs its helpers (28/12/16 before); batch 130: 34/22 before
    live: ['automation/gen-assets.js', 'automation/asset-util.js',
      'automation/seed_db.py', 'automation/sub/check.js'],
    controls: ['automation/comment-only.js', 'automation/echo-only.js',
      'automation/legacy.js', 'automation/plain-dead.js',
      'automation/plain_dead.py', 'check.js'],
    mainClasses: ['src/main/java/com/example/Main.java', 'src/main/java/com/example/Worker.java'],
  },
  'd-plain': {
    total: 33, grades: { SAFE: 16, REVIEW: 17 }, // batch 130: 39/23 before
    live: [],
    controls: ['automation/gen-assets.js', 'automation/asset-util.js',
      'automation/seed_db.py', 'automation/sub/check.js', 'automation/legacy.js',
      'automation/comment-only.js', 'automation/echo-only.js',
      'automation/plain-dead.js', 'automation/plain_dead.py', 'check.js'],
    mainClasses: [],
  },
  'e-maven-extra': {
    total: 7, grades: { SAFE: 2, REVIEW: 5 }, // batch 130: 10/8 before
    live: ['automation/args.js', 'automation/front.js',
      'automation/pluginlevel.js', 'automation/profile.js'],
    controls: ['automation/skipped.js'],
    mainClasses: ['src/main/java/com/example/Main.java'],
  },
  'f-gradle-extra': {
    total: 12, grades: { SAFE: 3, REVIEW: 9 }, // batch 130: 15/12 before
    live: ['automation/nodetask.js', 'automation/ant.js', 'automation/append.js',
      'automation/setargs.js', 'automation/created.js', 'automation/toplevel.js',
      'automation/withtype.js'],
    controls: ['automation/onlyif.js', 'automation/unknownvar.js'],
    mainClasses: ['src/main/java/com/example/Main.java'],
  },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`maven-gradle-entries ${pkg}: build-executed files are entries, controls stay SAFE`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    for (const file of spec.live) {
      assert.equal(fileFinding(result.findings, file), undefined,
        `${pkg}: ${file} is build-executed and must have no file finding`);
    }
    for (const file of spec.controls) {
      const f = fileFinding(result.findings, file);
      assert.ok(f && f.grade === 'SAFE', `${pkg}: control ${file} must stay file SAFE`);
    }
    // Dead exports inside live build scripts still surface: entry
    // status keeps the file, never its dead symbols.
    const deadExport = symbolFinding(result.findings, 'automation/gen-assets.js', 'genAssetsDead');
    if (spec.live.includes('automation/gen-assets.js')) {
      assert.ok(deadExport && deadExport.grade === 'REVIEW',
        `${pkg}: dead export in a live build script still surfaces`);
    }
    // Main classes register as entries with build evidence.
    const discovery = discover(dir, {});
    for (const file of spec.mainClasses) {
      const reason = discovery.entries.get(path.join(dir, file));
      assert.ok(reason && /main class/.test(reason),
        `${pkg}: ${file} must be a main-class entry, got ${reason}`);
    }
    // Java grading is directory-independent: the planted dead
    // private methods stay SAFE in every package.
    for (const [file, symbol] of [
      ['src/main/java/com/example/Main.java', 'deadHelper'],
    ]) {
      if (fs.existsSync(path.join(dir, file))) {
        const f = symbolFinding(result.findings, file, symbol);
        assert.ok(f && f.grade === 'SAFE', `${pkg}: ${symbol} stays SAFE`);
      }
    }
  });
}

test('mavenEntries: pluginManagement and comments register nothing', () => {
  const dir = path.join(FIXTURE, 'a-maven');
  const text = fs.readFileSync(path.join(dir, 'pom.xml'), 'utf8');
  const { codeFiles } = discover(dir, {});
  const files = mavenEntries(dir, text, codeFiles).map((e) => path.relative(dir, e.file));
  assert.ok(files.includes('automation/gen-assets.js'));
  assert.ok(files.includes('automation/seed_db.py'), '${seed.script} property resolves');
  assert.ok(files.includes('automation/sub/check.js'), 'workingDirectory resolves');
  assert.ok(!files.includes('check.js'), 'same-named file outside the working directory stays out');
  assert.ok(!files.includes('automation/plain-dead.js'), 'pluginManagement-only plugin registers nothing');
  assert.ok(!files.includes('automation/comment-only.js'), 'commented-out plugin registers nothing');
  assert.ok(!files.includes('automation/echo-only.js'), 'antrun echo registers nothing');
});

test('gradleEntries: disabled and commented tasks register nothing', () => {
  const dir = path.join(FIXTURE, 'b-gradle');
  const text = fs.readFileSync(path.join(dir, 'build.gradle'), 'utf8');
  const { codeFiles } = discover(dir, {});
  const files = gradleEntries(dir, text, codeFiles, dir).map((e) => path.relative(dir, e.file));
  assert.ok(files.includes('automation/gen-assets.js'));
  assert.ok(files.includes('automation/seed_db.py'), 'def variable resolves');
  assert.ok(files.includes('automation/sub/check.js'), 'workingDir resolves');
  assert.ok(files.includes('automation/legacy.js'), 'task name(type: Exec) registers');
  assert.ok(!files.includes('check.js'), 'same-named file outside workingDir stays out');
  assert.ok(!files.includes('automation/comment-only.js'), 'disabled + commented tasks register nothing');
  assert.ok(!files.includes('automation/echo-only.js'), 'echo command registers nothing');
});
