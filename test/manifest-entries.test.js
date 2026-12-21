'use strict';

/**
 * Batch 140: manifest-file Main-Class reading. A checked-in
 * MANIFEST.MF is a build input no plugin configuration names:
 * Maven Archiver merges a <manifestFile> (and a resources
 * META-INF/MANIFEST.MF) into the archive manifest, Gradle merges
 * manifest.from files, Ant's jar task takes a manifest attribute
 * or nested <manifest> attributes, and an OSGi bundle's
 * META-INF/MANIFEST.MF (or bnd.bnd) names its Bundle-Activator.
 * The launch attributes — Main-Class, Premain-Class, Agent-Class,
 * Launcher-Agent-Class, Bundle-Activator — name classes the JVM
 * or the framework starts by name, so they register as main-class
 * entries (and suppress the launcher class finding, batch 138)
 * exactly like a pom <mainClass>. Maven also reads the launch
 * tags directly (<Bundle-Activator> bundle-plugin instructions,
 * archiver manifest entries) and Gradle reads them as manifest
 * attributes. Manifest parsing follows the JAR specification:
 * main section only, single-space continuations, CRLF/LF/CR,
 * case-insensitive header names. Classes resolve inside the
 * manifest's own module, so one module's manifest never keeps a
 * sibling's same-named class. A manifest the build does not ship
 * (docs, src/test/resources, a per-entry-section Main-Class, a
 * manifestFile pointing at generated build output) registers
 * nothing.
 *
 * Measured before this batch (probe at HEAD 64d258f, each package
 * scanned as its own root, --java-safe;
 * hidden_files/manifest-measure-2026-12-20/): 20 live launcher
 * classes graded REVIEW with no entry evidence, 0 false SAFE.
 * After: every registering package reports the entry and no
 * launcher-class finding, every control is unchanged. The web
 * analyzer reads no build files or manifests (pinned in
 * test/web-batch15.test.js, not ported — web work is
 * deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');
const { discover, manifestLaunchClasses } = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'manifest-entries');

const BOOT = 'src/main/java/com/example/Boot.java';
const ACTIVATOR = 'src/main/java/com/example/Activator.java';
const AGENT = 'src/main/java/com/example/Agent.java';

function symbolFinding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

// launcher: the file the manifest registers (entry + no class
// finding); reason: the entry evidence must name the manifest
// shape. Controls carry no launcher: their Boot class finding
// stays REVIEW and no entry registers.
const PACKAGES = {
  'a-maven-resources': { total: 8, grades: { REVIEW: 5, SAFE: 3 }, launcher: BOOT, symbol: 'Boot', reason: /MANIFEST\.MF \(src\/main\/resources\) <Main-Class>/ },
  'b-maven-manifestfile': { total: 8, grades: { REVIEW: 5, SAFE: 3 }, launcher: BOOT, symbol: 'Boot', reason: /<manifestFile> in maven-jar-plugin/ },
  'c-maven-manifestfile-prop': { total: 8, grades: { REVIEW: 5, SAFE: 3 }, launcher: BOOT, symbol: 'Boot', reason: /<manifestFile> in maven-jar-plugin/ },
  'd-maven-manifestfile-generated': { total: 9, grades: { REVIEW: 6, SAFE: 3 } },
  'e-gradle-from': { total: 8, grades: { REVIEW: 5, SAFE: 3 }, launcher: BOOT, symbol: 'Boot', reason: /manifest\.from/ },
  'f-gradle-resources': { total: 8, grades: { REVIEW: 5, SAFE: 3 }, launcher: BOOT, symbol: 'Boot', reason: /MANIFEST\.MF \(src\/main\/resources\) <Main-Class>/ },
  'g-osgi-root': { total: 14, grades: { REVIEW: 10, SAFE: 4 }, launcher: ACTIVATOR, symbol: 'Activator', reason: /MANIFEST\.MF \(module root\) <Bundle-Activator>/ },
  'h-agent': { total: 14, grades: { REVIEW: 10, SAFE: 4 }, launcher: AGENT, symbol: 'Agent', reason: /<Premain-Class>/ },
  'i-continuation': { total: 8, grades: { REVIEW: 5, SAFE: 3 }, launcher: BOOT, symbol: 'Boot', reason: /MANIFEST\.MF \(src\/main\/resources\) <Main-Class>/ },
  'j-test-resources': { total: 9, grades: { REVIEW: 6, SAFE: 3 } },
  'k-docs': { total: 9, grades: { REVIEW: 6, SAFE: 3 } },
  'l-entry-section': { total: 9, grades: { REVIEW: 6, SAFE: 3 } },
  'm-ant': { total: 8, grades: { REVIEW: 5, SAFE: 3 }, launcher: BOOT, symbol: 'Boot', reason: /Ant main class \(MANIFEST\.MF <Main-Class> via build\.xml <jar manifest=>\)/ },
  'n-ant-attribute': { total: 8, grades: { REVIEW: 5, SAFE: 3 }, launcher: BOOT, symbol: 'Boot', reason: /Ant main class \(<manifest> <Main-Class> in build\.xml <jar>\)/ },
  'o-maven-bundle-pom': { total: 14, grades: { REVIEW: 10, SAFE: 4 }, launcher: ACTIVATOR, symbol: 'Activator', reason: /pom\.xml <Bundle-Activator> in maven-bundle-plugin/ },
  'p-gradle-bundle-attr': { total: 14, grades: { REVIEW: 10, SAFE: 4 }, launcher: ACTIVATOR, symbol: 'Activator', reason: /Gradle main class/ },
  // Batch 144: the pom declares no kotlin-maven-plugin,
  // so Dead.kt / Main.kt are not compiled and grade SAFE
  // on the build proof; Boot stays live through the
  // manifest registration and Helper through Boot.start.
  'q-kotlin': { total: 8, grades: { REVIEW: 3, SAFE: 5 }, launcher: 'src/main/kotlin/com/example/Boot.kt', symbol: 'Boot', reason: /MANIFEST\.MF \(src\/main\/resources\) <Main-Class>/ },
  'r-multi-module': { total: 21, grades: { REVIEW: 15, SAFE: 6 }, launcher: 'child/src/main/java/com/example/Boot.java', symbol: 'Boot', reason: /MANIFEST\.MF \(src\/main\/resources\) <Main-Class>/ },
  's-no-mainclass': { total: 9, grades: { REVIEW: 6, SAFE: 3 } },
  't-gradle-kts-from': { total: 8, grades: { REVIEW: 5, SAFE: 3 }, launcher: BOOT, symbol: 'Boot', reason: /manifest\.from/ },
  'u-maven-war-manifestfile': { total: 8, grades: { REVIEW: 5, SAFE: 3 }, launcher: BOOT, symbol: 'Boot', reason: /<manifestFile> in maven-war-plugin/ },
  'v-resources-prop': { total: 8, grades: { REVIEW: 5, SAFE: 3 }, launcher: BOOT, symbol: 'Boot', reason: /MANIFEST\.MF \(src\/main\/resources\) <Main-Class>/ },
  'w-gradle-from-var': { total: 8, grades: { REVIEW: 5, SAFE: 3 }, launcher: BOOT, symbol: 'Boot', reason: /manifest\.from/ },
  'x-root-no-build': { total: 8, grades: { REVIEW: 5, SAFE: 3 }, launcher: BOOT, symbol: 'Boot', reason: /MANIFEST\.MF \(module root\) <Main-Class>/ },
  'y-bnd': { total: 14, grades: { REVIEW: 10, SAFE: 4 }, launcher: ACTIVATOR, symbol: 'Activator', reason: /bnd\.bnd \(bnd instructions\) <Bundle-Activator>/ },
  'z-webapp': { total: 8, grades: { REVIEW: 5, SAFE: 3 }, launcher: BOOT, symbol: 'Boot', reason: /MANIFEST\.MF \(src\/main\/webapp\) <Main-Class>/ },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`manifest-entries ${pkg}: manifest launch classes register, controls stay`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const discovery = discover(dir, {});
    if (spec.launcher) {
      const reason = discovery.entries.get(path.join(dir, spec.launcher));
      assert.ok(reason && spec.reason.test(reason),
        `${pkg}: ${spec.launcher} must be a manifest entry, got ${reason}`);
      assert.equal(symbolFinding(result.findings, spec.launcher, spec.symbol), undefined,
        `${pkg}: the registered launcher class is never a class finding`);
      const dead = symbolFinding(result.findings, spec.launcher, 'deadPrivate');
      assert.ok(dead && dead.grade === (pkg === 'q-kotlin' ? 'REVIEW' : 'SAFE'),
        `${pkg}: entry status keeps the class, never its dead methods`);
    } else {
      assert.equal(discovery.entries.has(path.join(dir, BOOT)), false,
        `${pkg}: an unshipped manifest registers nothing`);
      const boot = symbolFinding(result.findings, BOOT, 'Boot');
      assert.ok(boot && boot.grade === 'REVIEW',
        `${pkg}: the control Boot class stays REVIEW`);
    }
  });
}

test('manifest-entries r-multi-module: the child manifest never keeps the sibling Boot', () => {
  const dir = path.join(FIXTURE, 'r-multi-module');
  const discovery = discover(dir, {});
  assert.equal(discovery.entries.has(path.join(dir, 'sibling/src/main/java/com/example/Boot.java')), false,
    'the sibling module ships no manifest naming its Boot');
  const result = scan(dir, { javaSafe: true });
  const sibling = symbolFinding(result.findings, 'sibling/src/main/java/com/example/Boot.java', 'Boot');
  assert.ok(sibling && sibling.grade === 'REVIEW', 'the sibling Boot class stays REVIEW');
  const childStart = symbolFinding(result.findings, 'child/src/main/java/com/example/Boot.java', 'start');
  assert.ok(childStart && childStart.grade === 'REVIEW',
    'the launcher start() still grades — no framework dispatch knowledge is invented');
});

test('manifestLaunchClasses: main section, continuations, case and parameters', () => {
  assert.deepEqual(
    manifestLaunchClasses('Manifest-Version: 1.0\nMain-Class: com.example.Boot\n'),
    [{ attr: 'Main-Class', fqcn: 'com.example.Boot' }]);
  assert.deepEqual(
    manifestLaunchClasses('Manifest-Version: 1.0\r\nmain-class: com.example.Bo\r\n ot\r\n'),
    [{ attr: 'Main-Class', fqcn: 'com.example.Boot' }],
    'CRLF, a lower-cased header and a space continuation read as one value');
  assert.deepEqual(
    manifestLaunchClasses('Manifest-Version: 1.0\n\nName: com/example/Boot.class\nMain-Class: com.example.Boot\n'),
    [], 'a per-entry-section Main-Class launches nothing');
  assert.deepEqual(
    manifestLaunchClasses('Bundle-Activator: com.example.Activator;singleton:=true\n'),
    [{ attr: 'Bundle-Activator', fqcn: 'com.example.Activator' }],
    'OSGi parameters after the class name are not part of it');
  assert.deepEqual(
    manifestLaunchClasses('Premain-Class: com.example.Agent\nAgent-Class: com.example.Agent\nLauncher-Agent-Class: com.example.Agent\n'),
    [
      { attr: 'Premain-Class', fqcn: 'com.example.Agent' },
      { attr: 'Agent-Class', fqcn: 'com.example.Agent' },
      { attr: 'Launcher-Agent-Class', fqcn: 'com.example.Agent' },
    ]);
  assert.deepEqual(manifestLaunchClasses('Manifest-Version: 1.0\nCreated-By: probe\n'), []);
  assert.deepEqual(
    manifestLaunchClasses('Bundle-Activator: com.example.\\\n    Activator\n', true),
    [{ attr: 'Bundle-Activator', fqcn: 'com.example.Activator' }],
    'bnd backslash continuations join');
});
