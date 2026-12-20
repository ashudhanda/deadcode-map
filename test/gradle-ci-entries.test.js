'use strict';

/**
 * Batch 139: CI Gradle invocation reading, the Gradle twin of
 * batch 136. A command surface that runs Gradle — a workflow
 * `run:` step, a Makefile recipe, a package.json script, an
 * Azure Gradle task, any shell the readers already scan —
 * selects its build through arguments no checked-in file
 * declares: `gradlew -b ci/build-ci.gradle -Pscript.path=...
 * build`. Each recorded invocation is applied the way
 * Gradle selects a build: -c names the settings file (its
 * directory is the build root), -b names the root build
 * file (with no -c the settings file is not used and the
 * build file's directory is the project directory), -p
 * moves the start directory the settings search begins
 * from (upward). The invocation's -P project properties
 * and -D system properties layer over the selected build's
 * gradle.properties chain (project directory up to the
 * build root, nearest wins; systemProp.* counts only in
 * the root file; org.gradle.project.* system properties
 * feed project properties below -P). Every build file of
 * the selected build is re-read under those layers, -I
 * init scripts are read as build logic for the selected
 * build, and --include-build builds are read the same way.
 * Entries union with the bare readings, so a CI -P override
 * keeps its target live without killing the
 * gradle.properties default a bare local build still uses;
 * a build file only the invocation selects is read under
 * the invocation alone. Build scripts resolve property
 * expressions per project scope: findProperty / property,
 * providers.gradleProperty / systemProperty, System.
 * getProperty, bare Groovy property names, Kotlin
 * `by project` delegates, ?: fallbacks, string
 * concatenation, GString expressions, and def/val/ext
 * bindings of those forms — in Exec commandLine /
 * executable / args / workingDir, NodeTask scripts and
 * mainClass declarations. A build file under Gradle's
 * default <project name>.gradle name (rootProject.name or
 * the directory / path segment) is read like build.gradle.
 *
 * Measured before this batch (probe at HEAD 43906a0, each
 * package scanned as its own root, --java-safe;
 * hidden_files/gradle-ci-measure-2026-12-20/): 14 live
 * files graded file SAFE (alternate build file, alternate
 * settings, init script, <name>.gradle and property-value
 * shapes), 13 more carried false REVIEW file findings, and
 * 5 main classes had no entry evidence. After: every live
 * file is an entry, every control stays SAFE. The web
 * analyzer reads no build files (pinned in
 * test/web-batch15.test.js, not ported — web work is
 * deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');
const { discover, parseGradleArgs, parseGradleProperties } = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'gradle-ci-entries');

function fileFinding(findings, file) {
  return findings.find((f) => f.file === file && f.category === 'file' && !f.symbol);
}
function symbolFinding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

const PACKAGES = {
  'a-alt-build': {
    total: 6, grades: { SAFE: 2, REVIEW: 4 },
    live: ['automation/default.js', 'ci/automation/ci.js'],
    controls: ['automation/dead.js'],
    mainClasses: ['ci/src/main/java/com/example/Boot.java'],
    notMainClasses: [],
  },
  'b-prop-cli': {
    total: 9, grades: { SAFE: 3, REVIEW: 6 },
    live: ['automation/ci.js', 'automation/default.js'],
    controls: [],
    mainClasses: [
      'src/main/java/com/example/CiMain.java',
      'src/main/java/com/example/DefaultMain.java',
    ],
    notMainClasses: ['src/main/java/com/example/Dead.java'],
  },
  'c-prop-file': {
    total: 6, grades: { SAFE: 1, REVIEW: 5 },
    live: ['automation/bare.js', 'automation/from-props.js',
      'automation/from-sys.js', 'automation/gstring.js'],
    controls: ['automation/dead.js'],
    mainClasses: [], notMainClasses: [],
  },
  'd-prop-override': {
    total: 5, grades: { SAFE: 1, REVIEW: 4 },
    live: ['automation/ci.js', 'automation/default.js', 'automation/sysproj.js'],
    controls: ['automation/fallback.js'],
    mainClasses: [], notMainClasses: [],
  },
  'e-alt-settings': {
    total: 4, grades: { SAFE: 1, REVIEW: 3 },
    live: ['app/automation/seed.js', 'modules/tool/automation/run.js'],
    controls: ['automation/dead.js'],
    mainClasses: [], notMainClasses: [],
  },
  'f-project-dir': {
    total: 3, grades: { REVIEW: 3 },
    live: ['app/automation/ci.js', 'app/automation/default.js', 'app/sub/automation/seed.js'],
    controls: [],
    mainClasses: [], notMainClasses: [],
  },
  'g-project-dir-up': {
    total: 2, grades: { REVIEW: 2 },
    live: ['app/automation/ci.js', 'app/automation/default.js'],
    controls: [],
    mainClasses: [], notMainClasses: [],
  },
  'h-init-script': {
    total: 3, grades: { SAFE: 1, REVIEW: 2 },
    live: ['automation/gen.js'],
    controls: ['automation/dead.js'],
    mainClasses: [], notMainClasses: [],
  },
  'i-kotlin-props': {
    total: 7, grades: { SAFE: 2, REVIEW: 5 },
    live: ['automation/bare.js', 'automation/ci.js', 'automation/default.js'],
    controls: [],
    mainClasses: [
      'src/main/java/com/example/CiMain.java',
      'src/main/java/com/example/DefaultMain.java',
    ],
    notMainClasses: [],
  },
  'j-azure-gradle': {
    total: 2, grades: { REVIEW: 2 },
    live: ['automation/ci.js', 'automation/default.js'],
    controls: [],
    mainClasses: [], notMainClasses: [],
  },
  'k-name-buildfile': {
    total: 3, grades: { SAFE: 1, REVIEW: 2 },
    live: ['myapp/automation/x.js'],
    controls: ['myapp/automation/dead.js'],
    mainClasses: [], notMainClasses: [],
  },
  'l-rootname': {
    total: 3, grades: { SAFE: 1, REVIEW: 2 },
    live: ['automation/x.js'],
    controls: ['automation/dead.js'],
    mainClasses: [], notMainClasses: [],
  },
  'm-controls': {
    total: 5, grades: { SAFE: 1, REVIEW: 4 },
    live: ['automation/default.js'],
    controls: ['automation/expr.js'],
    mainClasses: [], notMainClasses: [],
  },
  'n-make-npm': {
    total: 3, grades: { SAFE: 3 },
    live: ['automation/default.js', 'automation/make.js', 'automation/npm.js'],
    controls: [],
    mainClasses: [], notMainClasses: [],
  },
  'o-subprops': {
    total: 4, grades: { REVIEW: 4 },
    live: ['app/automation/from-app.js', 'automation/from-root.js'],
    controls: [],
    mainClasses: [], notMainClasses: [],
  },
  'p-exec-forms': {
    total: 6, grades: { REVIEW: 6 },
    live: ['automation/chosen-ci.js', 'automation/chosen.js',
      'automation/concat-ci.js', 'automation/concat.js',
      'automation/node.js', 'automation/sub/check.js'],
    controls: [],
    mainClasses: [], notMainClasses: [],
  },
  'q-subprojects-prop': {
    total: 6, grades: { SAFE: 1, REVIEW: 5 },
    live: ['one/automation/ci.js', 'one/automation/one.js',
      'two/automation/ci.js', 'two/automation/default.js'],
    controls: ['one/automation/default.js'],
    mainClasses: [], notMainClasses: [],
  },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`gradle-ci-entries ${pkg}: CI invocation entries register, controls stay SAFE`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    for (const file of spec.live) {
      assert.equal(fileFinding(result.findings, file), undefined,
        `${pkg}: ${file} is executed by the Gradle build and must have no file finding`);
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

test('gradle-ci-entries a-alt-build: CI entries carry their evidence, dead symbols still surface', () => {
  const dir = path.join(FIXTURE, 'a-alt-build');
  const discovery = discover(dir, {});
  const reason = discovery.entries.get(path.join(dir, 'ci/automation/ci.js'));
  assert.ok(/via CI gradle invocation/.test(reason),
    `the alternate-build entry names the CI invocation, got ${reason}`);
  const result = scan(dir, { javaSafe: true });
  const dead = symbolFinding(result.findings, 'ci/automation/ci.js', 'ciDead');
  assert.ok(dead && dead.grade === 'REVIEW', 'entry status keeps the file, never its dead symbols');
  assert.equal(symbolFinding(result.findings, 'ci/src/main/java/com/example/Boot.java', 'Boot'), undefined,
    'the registered launcher class is never a class finding');
});

test('gradle-ci-entries e-alt-settings: the alternate settings entry names the invocation', () => {
  const dir = path.join(FIXTURE, 'e-alt-settings');
  const discovery = discover(dir, {});
  const reason = discovery.entries.get(path.join(dir, 'modules/tool/automation/run.js'));
  assert.ok(/via CI gradle invocation/.test(reason),
    `the -c settings entry names the CI invocation, got ${reason}`);
});

test('gradle-ci-entries h-init-script: the init-script entry names its source', () => {
  const dir = path.join(FIXTURE, 'h-init-script');
  const discovery = discover(dir, {});
  const reason = discovery.entries.get(path.join(dir, 'automation/gen.js'));
  assert.ok(/via CI gradle init script/.test(reason),
    `the init-script entry names its source, got ${reason}`);
});

test('gradle-ci-entries o-subprops: the nearest gradle.properties wins per project', () => {
  const dir = path.join(FIXTURE, 'o-subprops');
  const discovery = discover(dir, {});
  assert.equal(discovery.entries.has(path.join(dir, 'app/automation/from-root.js')), false,
    'the app project resolves shared.path from its own gradle.properties, never the root value');
  const result = scan(dir, { javaSafe: true });
  const f = fileFinding(result.findings, 'app/automation/from-root.js');
  assert.ok(f && f.grade === 'REVIEW', 'the shadowed same-named script stays a finding');
});

test('gradle-ci-entries m-controls: echo and expression invocations register nothing', () => {
  const dir = path.join(FIXTURE, 'm-controls');
  const discovery = discover(dir, {});
  assert.equal(discovery.entries.has(path.join(dir, 'automation/echo.js')), false,
    'an echoed gradle command executes nothing');
  assert.equal(discovery.entries.has(path.join(dir, 'automation/expr.js')), false,
    'a -P value carrying a CI expression is dropped, never guessed');
});

test('parseGradleArgs: build selection, properties and value options', () => {
  const parsed = parseGradleArgs(['-b', 'ci/build-ci.gradle', '-c', 'ci/settings.gradle',
    '-p', 'app', '-Pscript.path=a.js', '--project-prop=main.class=com.example.Main',
    '-Dorg.gradle.project.sys.path=b.js', '-I', 'ci/init.gradle',
    '--include-build=../lib', '-x', 'test', '--console=plain', 'build', ':app:check']);
  assert.equal(parsed.buildFile, 'ci/build-ci.gradle');
  assert.equal(parsed.settingsFile, 'ci/settings.gradle');
  assert.equal(parsed.projectDir, 'app');
  assert.equal(parsed.projectProps.get('script.path'), 'a.js');
  assert.equal(parsed.projectProps.get('main.class'), 'com.example.Main');
  assert.equal(parsed.systemProps.get('org.gradle.project.sys.path'), 'b.js');
  assert.deepEqual(parsed.initScripts, ['ci/init.gradle']);
  assert.deepEqual(parsed.includeBuilds, ['../lib']);
  assert.deepEqual(parsed.tasks, ['build', ':app:check']);
  const attached = parseGradleArgs(['-bfoo.gradle', '-Pflag', '--build-cache', '--parallel', '--', 'test']);
  assert.equal(attached.buildFile, 'foo.gradle');
  assert.equal(attached.projectProps.get('flag'), '');
  assert.deepEqual(attached.tasks, ['test']);
  const longFlags = parseGradleArgs(['--build-cache', '--continue', 'build']);
  assert.equal(longFlags.buildFile, null, '--build-cache is not an attached -b');
  assert.equal(longFlags.settingsFile, null, '--continue is not an attached -c');
});

test('parseGradleProperties: separators, comments, continuations and escapes', () => {
  const props = parseGradleProperties([
    '# a comment',
    'script.path=automation/a.js',
    'barePath : automation/b.js',
    'spaced automation/c.js',
    'continued=automation/\\',
    '  d.js',
    'escaped\\=key=automation/e.js',
    '! another comment',
    'systemProp.sys.path=automation/f.js',
    'empty=',
  ].join('\n'));
  assert.equal(props.get('script.path'), 'automation/a.js');
  assert.equal(props.get('barePath'), 'automation/b.js');
  assert.equal(props.get('spaced'), 'automation/c.js');
  assert.equal(props.get('continued'), 'automation/d.js');
  assert.equal(props.get('escaped=key'), 'automation/e.js');
  assert.equal(props.get('systemProp.sys.path'), 'automation/f.js');
  assert.equal(props.get('empty'), '');
});
