'use strict';

/**
 * Batch 124: Gradle multi-project builds. settings.gradle(.kts)
 * declares the subprojects (include, projectDir, buildFileName),
 * and a build file can configure other projects through
 * project(':x') {}, subprojects {} and allprojects {} blocks. A
 * task or main class declared in such a block belongs to that
 * project: its relative script paths, workingDir, $projectDir,
 * NodeTask script and main-class sources resolve from the
 * subproject's directory, never the directory of the file that
 * declares it. Build files Gradle loads under a custom
 * buildFileName are read too.
 *
 * Measured before this batch (this fixture at HEAD abb460a, each
 * package scanned as its own root, --java-safe): a-project-block
 * 21 findings / 8 SAFE, b-subprojects 12 / 5, c-allprojects
 * 5 / 2, d-custom-dir 7 / 2, e-buildfilename 6 / 3, f-nested
 * 8 / 3 — the live subproject scripts graded file SAFE (the
 * project-block Exec resolved 'automation/seed.js' from the root,
 * keeping the same-named root control instead), and the
 * buildFileName build files were never read at all. A --fix would
 * delete scripts the build runs. After: a 19 / 6, b 10 / 3,
 * c 4 / 1, d 7 / 2 (same totals — the live script and the root
 * control swap places), e 4 / 1, f 7 / 2 — every remaining SAFE
 * is a control. g-own-build (subproject with its own
 * build.gradle) and h-plain (no build files) are unchanged;
 * i-computed-include keeps its totals with the live script and
 * the root control swapped (the path-segment fallback).
 *
 * The readers (src/discover.js gradleSettingsProjects,
 * gradleEntries) parse include() in Groovy and Kotlin forms
 * (intermediate projects included, as Gradle creates them),
 * project(':x').projectDir / .buildFileName and
 * rootProject.buildFileName; a build file belongs to the nearest
 * settings file at or above its directory. Scoped blocks are
 * masked out of the enclosing scope and read once per project
 * they apply to, with the entry reason naming the scope. A
 * project path the settings parser did not see (computed
 * include) falls back to its path-segment directory — entry
 * registration is the safe direction. Main-class registration
 * stays evidence for Java (grading is visibility-based), but it
 * is now precise: project(':app')'s mainClass registers app's
 * class, not lib's same-FQCN class. The web analyzer reads no
 * build files (pinned in test/web-batch15.test.js, not ported —
 * web work is deprioritized, 1 Dec 2026).
 *
 * Batch 146: computed settings includes. Real settings files
 * name subprojects through helper functions (junit5's
 * includeProject, which also derives each buildFileName from a
 * template), loops over literal lists, variables, directory
 * scans and rootProject.children derivation — the literal
 * reader saw none of them, so every renamed build file stayed
 * unread and its live scripts graded file SAFE (probe:
 * hidden_files/settings-computed-2026-12-22/, 10 of 13
 * packages missed their entries; the old descriptor regexes
 * even created bogus ':$name' projects from templates). The
 * settings reader now evaluates string/list bindings, helper
 * calls, loops and templates; an unresolvable template or an
 * uncalled helper registers nothing (packages r/s). After:
 * every registering package matches the t-direct control (6
 * findings; the two-project packages 16 — Helper class/live
 * REVIEW in both modules, same FQCN in two modules is
 * genuinely ambiguous), controls unchanged. junit5's 24
 * projects now resolve with their derived build files; the
 * bench corpus stays byte-identical (its renamed build files
 * register ApiReportGenerator and ConsoleLauncher through real
 * Gradle main-class entries instead of heuristics, and the
 * documentation tools set classifies through its actual
 * sourceSets.create).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const { discover, gradleEntries, gradleSettingsProjects } = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'gradle-settings-entries');

function fileFinding(findings, file) {
  return findings.find((f) => f.file === file && f.category === 'file' && !f.symbol);
}
function symbolFinding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

const PACKAGES = {
  'a-project-block': {
    total: 13, grades: { SAFE: 6, REVIEW: 7 }, // batch 130: 19/13 before Java entry mains stopped grading
    live: ['app/automation/seed.js', 'app/automation/bydir.js', 'app/ci/check.js'],
    controls: ['app/automation/disabled.js', 'app/check.js', 'automation/seed.js', 'app/plain-dead.js'],
    deadExports: [['app/automation/seed.js', 'seedDead']],
  },
  'b-subprojects': {
    total: 10, grades: { SAFE: 3, REVIEW: 7 },
    live: ['one/automation/gen.js', 'one/automation/web.js', 'two/automation/gen.js', 'two/automation/web.js'],
    controls: ['automation/gen.js', 'automation/web.js', 'one/plain-dead.js'],
    deadExports: [['one/automation/gen.js', 'genDead'], ['two/automation/web.js', 'webDead']],
  },
  'c-allprojects': {
    total: 4, grades: { SAFE: 1, REVIEW: 3 },
    live: ['automation/gen.js', 'sub/automation/gen.js'],
    controls: ['sub/plain-dead.js'],
    deadExports: [['automation/gen.js', 'genDead']],
  },
  'd-custom-dir': {
    total: 4, grades: { SAFE: 2, REVIEW: 2 }, // batch 130: 7/5 before
    live: ['modules/core/automation/seed.js'],
    controls: ['automation/seed.js'],
    deadExports: [['modules/core/automation/seed.js', 'seedDead']],
  },
  'e-buildfilename': {
    total: 4, grades: { SAFE: 1, REVIEW: 3 },
    live: ['automation/root.js', 'runner/automation/run.js'],
    controls: ['runner/plain-dead.js'],
    deadExports: [['runner/automation/run.js', 'runDead']],
  },
  'f-nested': {
    total: 7, grades: { SAFE: 2, REVIEW: 5 },
    live: ['libs/util/gen.js', 'libs/mid.js', 'libs/util/mid.js'],
    controls: ['gen.js', 'mid.js'],
    deadExports: [['libs/util/gen.js', 'genDead']],
  },
  'g-own-build': {
    total: 2, grades: { SAFE: 1, REVIEW: 1 }, // batch 130: 5/4 before
    live: ['app/automation/seed.js'],
    controls: [],
    deadExports: [['app/automation/seed.js', 'seedDead']],
  },
  'h-plain': {
    total: 3, grades: { SAFE: 2, REVIEW: 1 }, // batch 130: 6/4 before
    live: [],
    controls: ['app/automation/seed.js'],
    deadExports: [],
  },
  'i-computed-include': {
    total: 3, grades: { SAFE: 1, REVIEW: 2 },
    live: ['app/automation/seed.js'],
    controls: ['automation/seed.js'],
    deadExports: [['app/automation/seed.js', 'seedDead']],
  },
  // Batch 146: computed settings. Registering packages match
  // the t-direct control; r/s register nothing.
  'j-kotlin-helper': {
    total: 16, grades: { SAFE: 6, REVIEW: 10 },
    live: ['app/automation/run.js', 'lib/automation/run.js'],
    controls: ['app/plain-dead.js', 'lib/plain-dead.js'],
    deadExports: [['app/automation/run.js', 'runDead'], ['lib/automation/run.js', 'runDead']],
  },
  'k-groovy-helper': {
    total: 6, grades: { SAFE: 3, REVIEW: 3 },
    live: ['app/automation/run.js'],
    controls: ['app/plain-dead.js'],
    deadExports: [['app/automation/run.js', 'runDead']],
  },
  'l-kotlin-loop': {
    total: 16, grades: { SAFE: 6, REVIEW: 10 },
    live: ['app/automation/run.js', 'lib/automation/run.js'],
    controls: ['app/plain-dead.js', 'lib/plain-dead.js'],
    deadExports: [['app/automation/run.js', 'runDead'], ['lib/automation/run.js', 'runDead']],
  },
  'm-groovy-loop': {
    total: 6, grades: { SAFE: 3, REVIEW: 3 },
    live: ['app/automation/run.js'],
    controls: ['app/plain-dead.js'],
    deadExports: [['app/automation/run.js', 'runDead']],
  },
  'n-var-template': {
    total: 6, grades: { SAFE: 3, REVIEW: 3 },
    live: ['app/automation/run.js'],
    controls: ['app/plain-dead.js'],
    deadExports: [['app/automation/run.js', 'runDead']],
  },
  'o-children': {
    total: 6, grades: { SAFE: 3, REVIEW: 3 },
    live: ['app/automation/run.js'],
    controls: ['app/plain-dead.js'],
    deadExports: [['app/automation/run.js', 'runDead']],
  },
  'p-for-loop': {
    total: 6, grades: { SAFE: 3, REVIEW: 3 },
    live: ['app/automation/run.js'],
    controls: ['app/plain-dead.js'],
    deadExports: [['app/automation/run.js', 'runDead']],
  },
  'q-dirscan': {
    total: 6, grades: { SAFE: 3, REVIEW: 3 },
    live: ['apps/app/automation/run.js'],
    controls: ['apps/app/plain-dead.js'],
    deadExports: [['apps/app/automation/run.js', 'runDead']],
  },
  'r-helper-uncalled': {
    total: 8, grades: { SAFE: 4, REVIEW: 4 },
    live: [],
    controls: ['app/automation/run.js', 'app/plain-dead.js'],
    deadExports: [['app/automation/run.js', 'runDead']],
  },
  's-template-unbound': {
    total: 8, grades: { SAFE: 4, REVIEW: 4 },
    live: [],
    controls: ['app/automation/run.js', 'app/plain-dead.js'],
    deadExports: [['app/automation/run.js', 'runDead']],
  },
  't-direct': {
    total: 6, grades: { SAFE: 3, REVIEW: 3 },
    live: ['app/automation/run.js'],
    controls: ['app/plain-dead.js'],
    deadExports: [['app/automation/run.js', 'runDead']],
  },
  'u-helper-projectdir': {
    total: 6, grades: { SAFE: 3, REVIEW: 3 },
    live: ['modules/app/automation/run.js'],
    controls: ['modules/app/plain-dead.js'],
    deadExports: [['modules/app/automation/run.js', 'runDead']],
  },
  'v-helper-in-loop': {
    total: 6, grades: { SAFE: 3, REVIEW: 3 },
    live: ['app/automation/run.js'],
    controls: ['app/plain-dead.js'],
    deadExports: [['app/automation/run.js', 'runDead']],
  },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`gradle-settings-entries ${pkg}: subproject entries resolve per project, controls stay SAFE`, () => {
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
    for (const [file, symbol] of spec.deadExports) {
      const f = symbolFinding(result.findings, file, symbol);
      assert.ok(f && f.grade === 'REVIEW', `${pkg}: dead export ${symbol} in ${file} still surfaces`);
    }
    // Java grading is directory-independent: the planted dead
    // private methods stay SAFE in every package that has them.
    for (const file of [
      'app/src/main/java/com/example/AppMain.java',
      'lib/src/main/java/com/example/AppMain.java',
      'modules/core/src/main/java/com/example/CoreMain.java',
    ]) {
      if (fs.existsSync(path.join(dir, file))) {
        const f = symbolFinding(result.findings, file, 'deadMethod');
        assert.ok(f && f.grade === 'SAFE', `${pkg}: deadMethod in ${file} stays SAFE`);
      }
    }
  });
}

test('gradle-settings-entries: entry reasons name the project scope', () => {
  const dir = path.join(FIXTURE, 'a-project-block');
  const discovery = discover(dir, {});
  const reason = (file) => discovery.entries.get(path.join(dir, file));
  assert.match(reason('app/automation/seed.js'), /Exec task, project ':app'/);
  assert.match(reason('app/ci/check.js'), /Exec task, project ':app'/, 'workingDir resolves inside the project');
  assert.match(reason('app/automation/bydir.js'), /Exec task, project ':app'/, '$projectDir is the subproject');
  assert.match(reason('app/src/main/java/com/example/AppMain.java'), /Gradle main class.*project ':app'/);
  // Precision: lib's same-FQCN class is an entry only by its own
  // main() signature, never by app's mainClass declaration.
  assert.doesNotMatch(reason('lib/src/main/java/com/example/AppMain.java') || '', /Gradle main class/);
  assert.equal(reason('automation/seed.js'), undefined, 'same-named root file is not kept');
});

test('gradleSettingsProjects: include forms, intermediates, descriptors', () => {
  const dir = path.join(FIXTURE, 'a-project-block');
  const a = gradleSettingsProjects(dir, fs.readFileSync(path.join(dir, 'settings.gradle'), 'utf8'));
  assert.deepEqual([...a.projects.keys()].sort(), [':app', ':lib']);
  assert.equal(a.projects.get(':app').dir, path.join(dir, 'app'));
  assert.ok(!a.projects.has(':ghost'), 'commented-out include registers nothing');

  const fdir = path.join(FIXTURE, 'f-nested');
  const f = gradleSettingsProjects(fdir, fs.readFileSync(path.join(fdir, 'settings.gradle'), 'utf8'));
  assert.deepEqual([...f.projects.keys()].sort(), [':libs', ':libs:util'], 'intermediate project exists');
  assert.equal(f.projects.get(':libs').dir, path.join(fdir, 'libs'));
  assert.equal(f.projects.get(':libs:util').dir, path.join(fdir, 'libs', 'util'));

  const ddir = path.join(FIXTURE, 'd-custom-dir');
  const d = gradleSettingsProjects(ddir, fs.readFileSync(path.join(ddir, 'settings.gradle.kts'), 'utf8'));
  assert.equal(d.projects.get(':core').dir, path.join(ddir, 'modules', 'core'), 'projectDir moves the subproject');

  const edir = path.join(FIXTURE, 'e-buildfilename');
  const e = gradleSettingsProjects(edir, fs.readFileSync(path.join(edir, 'settings.gradle'), 'utf8'));
  assert.equal(e.rootBuildFileName, 'root.gradle');
  assert.equal(e.projects.get(':runner').buildFileName, 'runner.gradle');

  const idir = path.join(FIXTURE, 'i-computed-include');
  const i = gradleSettingsProjects(idir, fs.readFileSync(path.join(idir, 'settings.gradle'), 'utf8'));
  assert.deepEqual([...i.projects.keys()], [':app'],
    'batch 146: the Groovy list loop now names its project');
});

test('gradleSettingsProjects: computed includes, helpers, loops, templates (batch 146)', () => {
  const read = (pkg, file) => {
    const dir = path.join(FIXTURE, pkg);
    return gradleSettingsProjects(dir, fs.readFileSync(path.join(dir, file), 'utf8'));
  };
  const j = read('j-kotlin-helper', 'settings.gradle.kts');
  assert.deepEqual([...j.projects.keys()].sort(), [':app', ':lib']);
  assert.equal(j.projects.get(':app').buildFileName, 'app.gradle.kts');
  assert.equal(j.projects.get(':lib').buildFileName, 'lib.gradle.kts');
  const k = read('k-groovy-helper', 'settings.gradle');
  assert.equal(k.projects.get(':app').buildFileName, 'app.gradle');
  const o = read('o-children', 'settings.gradle.kts');
  assert.equal(o.projects.get(':app').buildFileName, 'app.build.gradle.kts',
    'children derivation names the non-default build file');
  const q = read('q-dirscan', 'settings.gradle.kts');
  assert.equal(q.projects.get(':app').dir, path.join(FIXTURE, 'q-dirscan', 'apps', 'app'),
    'directory scan moves the project under apps/');
  const u = read('u-helper-projectdir', 'settings.gradle.kts');
  assert.equal(u.projects.get(':app').dir, path.join(FIXTURE, 'u-helper-projectdir', 'modules', 'app'));
  const r = read('r-helper-uncalled', 'settings.gradle.kts');
  assert.equal(r.projects.size, 0, 'an uncalled helper registers nothing');
  const s = read('s-template-unbound', 'settings.gradle.kts');
  assert.deepEqual([...s.projects.keys()], [':app'], 'the loop include resolves');
  assert.equal(s.projects.get(':app').buildFileName, null,
    'an unbound template segment names no build file');
  for (const pkg of Object.keys(PACKAGES)) {
    const dir = path.join(FIXTURE, pkg);
    const settings = fs.readdirSync(dir).find((f) => f.startsWith('settings.gradle'));
    if (!settings) continue;
    const parsed = gradleSettingsProjects(dir, fs.readFileSync(path.join(dir, settings), 'utf8'));
    for (const key of parsed.projects.keys()) {
      assert.ok(!key.includes('$'), `${pkg}: no bogus template project ${key}`);
    }
  }
});

test('gradle-settings-entries: computed settings register the launcher class (batch 146)', () => {
  for (const pkg of ['j-kotlin-helper', 't-direct', 'q-dirscan']) {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true });
    const boots = result.findings.filter((f) => f.file.endsWith('Boot.java'));
    assert.equal(boots.find((f) => f.symbol === 'Boot'), undefined,
      `${pkg}: the registered launcher class has no class finding`);
    for (const symbol of ['deadMethod']) {
      assert.ok(boots.find((f) => f.symbol === symbol && f.grade === 'SAFE'),
        `${pkg}: Boot.${symbol} stays SAFE`);
    }
    const discovery = discover(dir, {});
    const reasons = [...discovery.entries.values()];
    assert.ok(reasons.some((r) => /Gradle main class/.test(r)),
      `${pkg}: the main class registers through the renamed build file`);
  }
  const control = scan(path.join(FIXTURE, 'r-helper-uncalled'), { javaSafe: true });
  assert.ok(control.findings.find((f) => f.symbol === 'Boot' && f.grade === 'REVIEW'),
    'r-helper-uncalled: the unread build file registers no launcher');
});

test('gradleEntries: a project block without settings falls back to path segments', () => {
  const dir = path.join(FIXTURE, 'i-computed-include');
  const text = fs.readFileSync(path.join(dir, 'build.gradle'), 'utf8');
  const { codeFiles } = discover(dir, {});
  const files = gradleEntries(dir, text, codeFiles, dir).map((e) => path.relative(dir, e.file));
  assert.ok(files.includes('app/automation/seed.js'), 'project block resolves into the subproject directory');
  assert.ok(!files.includes('automation/seed.js'), 'same-named root file stays out');
});
