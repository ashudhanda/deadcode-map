'use strict';

/**
 * Batch 125: Maven .mvn directory reading. maven.config carries
 * command-line arguments for every invocation — a -D user
 * property there overrides the pom's own <properties> in
 * interpolation, and -f / --file names an alternate POM Maven
 * builds instead of ./pom.xml. Settings files (named by -s, or
 * .mvn/settings.xml under Maven 4) contribute active-profile
 * properties, jvm.config -D system properties fill only names
 * nothing else defines, and the source wrapper's
 * MavenWrapperDownloader.java is compiled and run by mvnw. The
 * wrapper properties' distributionUrl pins the Maven major
 * version that decides whether .mvn/settings.xml is read.
 *
 * Measured before this batch (this fixture's probe at HEAD
 * 99d0583, each package scanned as its own root, --java-safe):
 * the whole .mvn directory was skipped by the walk, so 8 live
 * files graded file SAFE — the maven.config -D script, the
 * alternate pom's script, the submodule script under a root
 * .mvn, both nested-mode scripts, the settings-profile script,
 * the Maven 4 project-settings script and the jvm.config
 * script — while 5 overridden pom-default controls were wrongly
 * kept as entries, and the wrapper downloader was invisible.
 * After: every live file is an entry, every control stays SAFE.
 *
 * A pom is read once per applicable .mvn mode (its own
 * directory's and ancestors' — standalone and reactor builds
 * are both real), each mode's layers applied in Maven's
 * precedence (user > settings > pom > system), entries unioned.
 * The web analyzer reads no .mvn directory (pinned in
 * test/web-batch15.test.js, not ported — web work is
 * deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const {
  discover, mavenEntries, parseMavenConfig, mavenJvmProperties,
  mavenSettingsProperties, mavenWrapperMajorVersion,
} = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'maven-config-entries');

function fileFinding(findings, file) {
  return findings.find((f) => f.file === file && f.category === 'file' && !f.symbol);
}
function symbolFinding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

const PACKAGES = {
  'a-config-override': {
    total: 5, grades: { SAFE: 4, REVIEW: 1 }, // batch 130: 11/7 before Java entry mains stopped grading
    live: ['automation/live-seed.js'],
    controls: ['automation/default-seed.js', 'automation/plain-dead.js'],
    deadExports: [['automation/live-seed.js', 'liveSeedDead']],
    mainClasses: ['src/main/java/com/example/LiveMain.java'],
    notMainClasses: ['src/main/java/com/example/DefaultMain.java'],
  },
  'b-alt-pom': {
    total: 5, grades: { SAFE: 4, REVIEW: 1 }, // batch 130: 8/4 before
    live: ['ci/automation/run.js'],
    controls: ['automation/run.js', 'automation/orphan.js', 'ci/plain-dead.js'],
    deadExports: [['ci/automation/run.js', 'ciRunDead']],
    mainClasses: ['ci/src/main/java/com/example/CiMain.java'],
    notMainClasses: [],
  },
  'c-multimodule': {
    total: 4, grades: { SAFE: 3, REVIEW: 1 },
    live: ['app/automation/live.js'],
    controls: ['app/automation/default.js', 'automation/live.js', 'app/plain-dead.js'],
    deadExports: [['app/automation/live.js', 'appLiveDead']],
    mainClasses: [],
    notMainClasses: [],
  },
  'd-nested-config': {
    total: 2, grades: { SAFE: 1, REVIEW: 1 },
    live: ['app/automation/app-live.js', 'app/automation/root-live.js'],
    controls: ['app/automation/default.js'],
    deadExports: [['app/automation/app-live.js', 'appModeLiveDead']],
    mainClasses: [],
    notMainClasses: [],
  },
  'e-wrapper': {
    total: 2, grades: { SAFE: 2 }, // batch 130: 4/2 before (MavenWrapperDownloader main/class no longer grade)
    live: ['automation/build.js', '.mvn/wrapper/MavenWrapperDownloader.java'],
    controls: ['automation/plain-dead.js'],
    deadExports: [],
    mainClasses: [],
    notMainClasses: [],
  },
  'f-settings': {
    total: 3, grades: { SAFE: 2, REVIEW: 1 },
    live: ['automation/settings-live.js'],
    controls: ['automation/default.js', 'automation/inactive.js'],
    deadExports: [['automation/settings-live.js', 'settingsLiveDead']],
    mainClasses: [],
    notMainClasses: [],
  },
  'g-project-settings': {
    total: 1, grades: { SAFE: 1 },
    live: ['automation/proj-live.js'],
    controls: ['automation/default.js'],
    deadExports: [],
    mainClasses: [],
    notMainClasses: [],
  },
  'h-settings-maven3': {
    total: 1, grades: { SAFE: 1 },
    live: ['automation/default.js'],
    controls: ['automation/proj-live.js'],
    deadExports: [],
    mainClasses: [],
    notMainClasses: [],
  },
  'i-jvmconfig': {
    total: 2, grades: { SAFE: 2 },
    live: ['automation/jvm-live.js', 'automation/pom-live.js'],
    controls: ['automation/jvm-other.js', 'automation/plain-dead.js'],
    deadExports: [],
    mainClasses: [],
    notMainClasses: [],
  },
  'j-plain': {
    total: 3, grades: { SAFE: 3 }, // batch 130: 9/6 before
    live: ['automation/default-seed.js'],
    controls: ['automation/live-seed.js'],
    deadExports: [],
    mainClasses: ['src/main/java/com/example/DefaultMain.java'],
    notMainClasses: ['src/main/java/com/example/LiveMain.java'],
  },
  'k-controls': {
    total: 2, grades: { SAFE: 2 },
    live: ['automation/default.js'],
    controls: ['automation/commented.js', 'automation/elsewhere.js'],
    deadExports: [],
    mainClasses: [],
    notMainClasses: [],
  },
  'l-forms': {
    total: 4, grades: { SAFE: 3, REVIEW: 1 },
    live: ['ci/automation/forms-live.js', 'ci/automation/forms-other.js'],
    controls: ['ci/automation/forms-default.js', 'automation/forms-live.js', 'ci/plain-dead.js'],
    deadExports: [['ci/automation/forms-live.js', 'formsLiveDead']],
    mainClasses: [],
    notMainClasses: [],
  },
  'm-alt-dir': {
    total: 3, grades: { SAFE: 2, REVIEW: 1 },
    live: ['backend/automation/dir-live.js'],
    controls: ['backend/automation/dir-default.js', 'automation/dir-live.js'],
    deadExports: [['backend/automation/dir-live.js', 'dirLiveDead']],
    mainClasses: [],
    notMainClasses: [],
  },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`maven-config-entries ${pkg}: .mvn-configured files are entries, controls stay SAFE`, () => {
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
      assert.ok(f && f.grade === 'REVIEW',
        `${pkg}: dead export ${symbol} in a live build script still surfaces`);
    }
    // Main classes register with Maven evidence only when the
    // effective mainClass names them — an overridden pom default
    // is not a Maven main class.
    const discovery = discover(dir, {});
    for (const file of spec.mainClasses) {
      const reason = discovery.entries.get(path.join(dir, file));
      assert.ok(reason && /Maven main class/.test(reason),
        `${pkg}: ${file} must be a Maven main-class entry, got ${reason}`);
    }
    for (const file of spec.notMainClasses) {
      const reason = discovery.entries.get(path.join(dir, file));
      assert.ok(!reason || !/Maven main class/.test(reason),
        `${pkg}: ${file} must not be a Maven main-class entry, got ${reason}`);
    }
  });
}

test('maven-config-entries e-wrapper: the source downloader is an entry, its dead method still surfaces', () => {
  const dir = path.join(FIXTURE, 'e-wrapper');
  const discovery = discover(dir, {});
  const reason = discovery.entries.get(path.join(dir, '.mvn', 'wrapper', 'MavenWrapperDownloader.java'));
  assert.ok(reason && /wrapper downloader/.test(reason),
    `downloader must be a wrapper entry, got ${reason}`);
  const result = scan(dir, { javaSafe: true });
  assert.equal(symbolFinding(result.findings, '.mvn/wrapper/MavenWrapperDownloader.java', 'download'),
    undefined, 'the used private method earns no finding');
  const dead = symbolFinding(result.findings, '.mvn/wrapper/MavenWrapperDownloader.java', 'deadHelper');
  assert.ok(dead && dead.grade === 'SAFE', 'the planted dead private method stays SAFE');
});

test('parseMavenConfig: -D / --define / -f / -s forms, comments and -ff register correctly', () => {
  const parsed = parseMavenConfig([
    '-T2',
    '# -Dseed.script=automation/commented.js',
    '-Dseed.script=automation/live.js',
    '-D',
    'other.script=automation/other.js',
    '--define third.script=automation/third.js',
    '--define=fourth.script=automation/fourth.js',
    '-Dflag',
    '-f',
    'ci/pom-ci.xml',
    '-s ci/settings.xml',
    '-ff',
    '-Dquoted="automation/with space.js"',
  ].join('\n'));
  assert.equal(parsed.properties.get('seed.script'), 'automation/live.js');
  assert.equal(parsed.properties.get('other.script'), 'automation/other.js');
  assert.equal(parsed.properties.get('third.script'), 'automation/third.js');
  assert.equal(parsed.properties.get('fourth.script'), 'automation/fourth.js');
  assert.equal(parsed.properties.get('flag'), 'true');
  assert.equal(parsed.properties.get('quoted'), 'automation/with space.js');
  assert.equal(parsed.file, 'ci/pom-ci.xml');
  assert.equal(parsed.settings, 'ci/settings.xml');

  const long = parseMavenConfig('--file=ci/pom-ci.xml\n--settings=ci/settings.xml\n--global-settings ci/global.xml\n');
  assert.equal(long.file, 'ci/pom-ci.xml');
  assert.equal(long.settings, 'ci/settings.xml');
  assert.equal(long.globalSettings, 'ci/global.xml');

  const attached = parseMavenConfig('-fci/pom-ci.xml\n');
  assert.equal(attached.file, 'ci/pom-ci.xml');

  const failFastOnly = parseMavenConfig('-ff\n');
  assert.equal(failFastOnly.file, null, '-ff is --fail-fast, never an alternate POM');

  const lastWins = parseMavenConfig('-Dseed.script=automation/first.js\n-Dseed.script=automation/second.js\n');
  assert.equal(lastWins.properties.get('seed.script'), 'automation/second.js');
});

test('mavenJvmProperties: only -D system properties, # lines ignored', () => {
  const props = mavenJvmProperties('-Xmx512m -Dseed.script=automation/jvm.js\n# -Dother.script=automation/no.js\n-XX:+UseG1GC\n');
  assert.equal(props.get('seed.script'), 'automation/jvm.js');
  assert.equal(props.has('other.script'), false);
  assert.equal(props.size, 1);
});

test('mavenSettingsProperties: active profiles only', () => {
  const props = mavenSettingsProperties(`<settings>
  <profiles>
    <profile>
      <id>by-default</id>
      <activation><activeByDefault>true</activeByDefault></activation>
      <properties><a>1</a></properties>
    </profile>
    <profile>
      <id>listed</id>
      <properties><b>2</b></properties>
    </profile>
    <profile>
      <id>off</id>
      <properties><c>3</c></properties>
    </profile>
  </profiles>
  <activeProfiles><activeProfile>listed</activeProfile></activeProfiles>
</settings>`);
  assert.equal(props.get('a'), '1');
  assert.equal(props.get('b'), '2');
  assert.equal(props.has('c'), false);
});

test('mavenWrapperMajorVersion: reads the pinned distribution major', () => {
  assert.equal(mavenWrapperMajorVersion(
    'distributionUrl=https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/3.9.9/apache-maven-3.9.9-bin.zip\n'), 3);
  assert.equal(mavenWrapperMajorVersion(
    'distributionUrl=https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/4.0.0/apache-maven-4.0.0-bin.zip\n'), 4);
  assert.equal(mavenWrapperMajorVersion('wrapperVersion=3.3.4\n'), null);
  assert.equal(mavenWrapperMajorVersion(''), null);
});

test('mavenEntries layers: user > settings > pom > system', () => {
  const dir = path.join(FIXTURE, 'a-config-override');
  const text = fs.readFileSync(path.join(dir, 'pom.xml'), 'utf8');
  const { codeFiles } = discover(dir, {});
  const filesOf = (layers) => mavenEntries(dir, text, codeFiles, layers)
    .map((e) => path.relative(dir, e.file));

  assert.ok(filesOf(undefined).includes('automation/default-seed.js'), 'pom property alone');
  assert.ok(filesOf({ user: new Map([['seed.script', 'automation/live-seed.js']]) })
    .includes('automation/live-seed.js'), 'user property overrides the pom');
  assert.ok(!filesOf({ user: new Map([['seed.script', 'automation/live-seed.js']]) })
    .includes('automation/default-seed.js'), 'the overridden pom default registers nothing');
  assert.ok(filesOf({ settings: new Map([['seed.script', 'automation/live-seed.js']]) })
    .includes('automation/live-seed.js'), 'settings property overrides the pom');
  assert.ok(filesOf({
    settings: new Map([['seed.script', 'automation/live-seed.js']]),
    user: new Map([['seed.script', 'automation/plain-dead.js']]),
  }).includes('automation/plain-dead.js'), 'user property overrides settings');
  assert.ok(filesOf({ system: new Map([['seed.script', 'automation/live-seed.js']]) })
    .includes('automation/default-seed.js'), 'system property loses to the pom');
});
