'use strict';

/**
 * Batch 135: Maven parent-POM inheritance. A pom is read as its
 * effective model: children inherit properties, build plugins,
 * executions (merged by id) and plugin configuration from their
 * parent chain, and a parent's <pluginManagement> configures
 * the plugins the child actually declares. Precedence, highest
 * first: child build, parent build, child pluginManagement,
 * parent pluginManagement; execution config over plugin config.
 * Configuration merges element by element (a child element
 * replaces the parent's; combine.children="append" appends
 * list children — including at pluginManagement injection time;
 * combine.self="override" suppresses the parent element).
 * <inherited>false</inherited> on a plugin or execution stops
 * it passing to children; <phase>none</phase> disables an
 * execution. ${project.basedir} and relative script paths
 * resolve against the child module. Parent lookup: the
 * relativePath (file or directory, default ../pom.xml) counts
 * only when its coordinates match the <parent> element;
 * otherwise a same-checkout pom with matching coordinates
 * stands in for the repository copy. Main classes resolve
 * inside the module's own tree (nearest pom directory), so a
 * parent mainClass no longer registers a child module's
 * same-named class.
 *
 * Measured before this batch (probe at HEAD 090a84e, each
 * package scanned as its own root, --java-safe;
 * hidden_files/maven-parent-measure-2026-12-20/): 15 live
 * files graded file SAFE (inherited exec scripts, managed
 * scripts, property-driven scripts, execution-merge scripts,
 * grandparent/relativePath/reactor/cycle/profile/alternate-pom
 * shapes), 2 more carried false REVIEW file findings, 2 main
 * classes had no entry evidence, and one entry was a false
 * keep. After: every live file is an entry, every control
 * stays SAFE, the false keep is gone. The web analyzer reads
 * no build files (pinned in test/web-batch15.test.js, not
 * ported — web work is deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const {
  discover, mavenEntries, mavenParentRef, mavenPomCoordinates, mergeXmlConfig,
} = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'maven-parent-entries');

function fileFinding(findings, file) {
  return findings.find((f) => f.file === file && f.category === 'file' && !f.symbol);
}
function symbolFinding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

const PACKAGES = {
  'a-build-inherited': {
    total: 7, grades: { SAFE: 3, REVIEW: 4 },
    live: ['automation/seed.js', 'app/automation/seed.js', 'app/automation/seed-util.js'],
    controls: ['automation/plain-dead.js', 'app/automation/plain-dead.js'],
    mainClasses: ['app/src/main/java/com/example/App.java'],
    notMainClasses: [],
  },
  'b-managed': {
    total: 6, grades: { SAFE: 3, REVIEW: 3 },
    live: ['app/automation/managed.js', 'app/automation/managed-exec.js'],
    controls: ['bare/automation/managed.js'],
    mainClasses: ['app/src/main/java/com/example/ManagedMain.java'],
    notMainClasses: ['bare/src/main/java/com/example/ManagedMain.java'],
  },
  'c-properties': {
    total: 10, grades: { SAFE: 3, REVIEW: 7 },
    live: ['automation/prop-seed.js', 'automation/parent-default.js',
      'app/automation/prop-seed.js', 'app/automation/child-override.js',
      'app/automation/basedir-seed.js'],
    controls: ['app/automation/parent-default.js', 'app/automation/plain-dead.js'],
    mainClasses: ['app/src/main/java/com/example/PropMain.java'],
    notMainClasses: [],
  },
  'd-exec-merge': {
    total: 11, grades: { SAFE: 3, REVIEW: 8 },
    live: ['automation/seed.js', 'automation/parent-only.js', 'automation/disabled.js',
      'app/automation/child-seed.js', 'app/automation/extra.js'],
    controls: ['app/automation/seed.js', 'app/automation/disabled.js',
      'app/automation/parent-only.js'],
    mainClasses: [],
    notMainClasses: [],
  },
  'e-config-merge': {
    total: 11, grades: { SAFE: 5, REVIEW: 6 },
    live: ['app/automation/build-a.js', 'app/automation/child-b.js',
      'app/automation/managed-a.js', 'app2/automation/only.js'],
    controls: ['app2/automation/build-a.js', 'app2/automation/managed-a.js'],
    mainClasses: ['app/src/main/java/com/example/ChildMain.java',
      'src/main/java/com/example/ParentMain.java'],
    notMainClasses: ['app/src/main/java/com/example/ParentMain.java'],
  },
  'f-noninherited': {
    total: 3, grades: { SAFE: 1, REVIEW: 2 },
    live: ['automation/parent-plugin.js'],
    controls: ['app/automation/parent-plugin.js'],
    mainClasses: [],
    notMainClasses: [],
  },
  'g-grandparent': {
    total: 1, grades: { REVIEW: 1 },
    live: ['mid/app/automation/gp-seed.js'],
    controls: [],
    mainClasses: [],
    notMainClasses: [],
  },
  'h-relativepath': {
    total: 3, grades: { REVIEW: 3 },
    live: ['parent/automation/flat-seed.js', 'app/automation/flat-seed.js',
      'app2/automation/flat-seed.js'],
    controls: [],
    mainClasses: [],
    notMainClasses: [],
  },
  'i-gav-mismatch': {
    total: 3, grades: { SAFE: 1, REVIEW: 2 },
    live: ['automation/agg.js'],
    controls: ['app/automation/agg.js'],
    mainClasses: [],
    notMainClasses: [],
  },
  'j-empty-relativepath': {
    total: 2, grades: { REVIEW: 2 },
    live: ['automation/reactor-seed.js', 'app/automation/reactor-seed.js'],
    controls: [],
    mainClasses: [],
    notMainClasses: [],
  },
  'k-cycle': {
    total: 4, grades: { REVIEW: 4 },
    live: ['a/automation/a-seed.js', 'a/automation/b-seed.js',
      'b/automation/a-seed.js', 'b/automation/b-seed.js'],
    controls: [],
    mainClasses: [],
    notMainClasses: [],
  },
  'l-profile-parent': {
    total: 2, grades: { REVIEW: 2 },
    live: ['automation/profile-seed.js', 'app/automation/profile-seed.js'],
    controls: [],
    mainClasses: [],
    notMainClasses: [],
  },
  'm-alt-pom-parent': {
    total: 2, grades: { REVIEW: 2 },
    live: ['automation/alt-seed.js', 'ci/automation/alt-seed.js'],
    controls: [],
    mainClasses: [],
    notMainClasses: [],
  },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`maven-parent-entries ${pkg}: inherited entries register, controls stay SAFE`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    for (const file of spec.live) {
      assert.equal(fileFinding(result.findings, file), undefined,
        `${pkg}: ${file} is build-executed through the effective model and must have no file finding`);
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

test('maven-parent-entries a-build-inherited: dead export in a live inherited script still surfaces', () => {
  const dir = path.join(FIXTURE, 'a-build-inherited');
  const result = scan(dir, { javaSafe: true });
  const dead = symbolFinding(result.findings, 'app/automation/seed.js', 'seed');
  assert.ok(dead && dead.grade === 'REVIEW', 'entry status keeps the file, never its dead symbols');
  assert.equal(symbolFinding(result.findings, 'app/automation/seed-util.js', 'seedUtil'), undefined,
    'the util only the inherited script imports is live');
  const discovery = discover(dir, {});
  const reason = discovery.entries.get(path.join(dir, 'app/src/main/java/com/example/App.java'));
  assert.ok(/inherited from parent POM/.test(reason),
    `inherited main class carries its evidence, got ${reason}`);
});

test('mergeXmlConfig: child element wins, containers merge, append and override hold', () => {
  assert.equal(
    mergeXmlConfig('<mainClass>com.example.Parent</mainClass>', '<mainClass>com.example.Child</mainClass>'),
    '<mainClass>com.example.Child</mainClass>');
  const archive = mergeXmlConfig(
    '<archive><manifest><mainClass>com.example.Parent</mainClass><addClasspath>true</addClasspath></manifest></archive>',
    '<archive><manifest><mainClass>com.example.Child</mainClass></manifest></archive>');
  assert.ok(archive.includes('<mainClass>com.example.Child</mainClass>'), 'child mainClass wins');
  assert.ok(archive.includes('<addClasspath>true</addClasspath>'), 'parent sibling survives the container merge');
  const replaced = mergeXmlConfig(
    '<arguments><argument>a.js</argument></arguments>',
    '<arguments><argument>b.js</argument></arguments>');
  assert.ok(!replaced.includes('a.js') && replaced.includes('b.js'), 'child list replaces by default');
  const appended = mergeXmlConfig(
    '<arguments><argument>a.js</argument></arguments>',
    '<arguments combine.children="append"><argument>b.js</argument></arguments>');
  assert.ok(appended.indexOf('a.js') < appended.indexOf('b.js'), 'append keeps parent items first');
  const overridden = mergeXmlConfig(
    '<arguments><argument>a.js</argument></arguments>',
    '<arguments combine.self="override"><argument>b.js</argument></arguments>');
  assert.ok(!overridden.includes('a.js') && overridden.includes('b.js'), 'override suppresses the parent element');
});

test('mavenParentRef: absent, empty and valued relativePath are distinct', () => {
  const base = '<project><parent><groupId>g</groupId><artifactId>a</artifactId><version>1</version>%s</parent></project>';
  assert.equal(mavenParentRef(base.replace('%s', '')).relativePath, null);
  assert.equal(mavenParentRef(base.replace('%s', '<relativePath/>')).relativePath, '');
  assert.equal(mavenParentRef(base.replace('%s', '<relativePath>../p/pom.xml</relativePath>')).relativePath, '../p/pom.xml');
  assert.equal(mavenParentRef('<project></project>'), null);
});

test('mavenPomCoordinates: parent and dependency coordinates do not leak', () => {
  const xml = '<project><parent><groupId>pg</groupId><artifactId>pa</artifactId><version>9</version></parent>'
    + '<artifactId>mine</artifactId>'
    + '<dependencies><dependency><groupId>dg</groupId><artifactId>da</artifactId><version>2</version></dependency></dependencies></project>';
  const coords = mavenPomCoordinates(xml);
  assert.equal(coords.artifactId, 'mine');
  assert.equal(coords.groupId, null, 'groupId is inherited, not read from the parent block');
  assert.equal(coords.version, null);
});

test('mavenEntries: ancestors fold in only through the effective model', () => {
  const dir = path.join(FIXTURE, 'a-build-inherited', 'app');
  const childText = fs.readFileSync(path.join(dir, 'pom.xml'), 'utf8');
  const parentText = fs.readFileSync(path.join(FIXTURE, 'a-build-inherited', 'pom.xml'), 'utf8');
  const { codeFiles } = discover(path.join(FIXTURE, 'a-build-inherited'), {});
  const alone = mavenEntries(dir, childText, codeFiles).map((e) => path.relative(dir, e.file));
  assert.ok(!alone.includes('automation/seed.js'), 'a bare child pom alone registers nothing');
  const inherited = mavenEntries(dir, childText, codeFiles, null,
    [{ dir: path.join(FIXTURE, 'a-build-inherited'), text: parentText }])
    .map((e) => path.relative(dir, e.file));
  assert.ok(inherited.includes('automation/seed.js'), 'the inherited exec script resolves in the child');
  assert.ok(!inherited.includes('automation/plain-dead.js'), 'controls stay out');
});
