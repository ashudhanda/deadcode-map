'use strict';

/**
 * Batch 147: custom webapp directory reading. A war build
 * copies one directory to the archive root — Maven's
 * warSourceDirectory, Gradle's webAppDirName /
 * webAppDirectory, default src/main/webapp — and ships a
 * deployment descriptor (an explicit webXml file replaces
 * the directory's WEB-INF/web.xml). Until this batch the
 * only webapp surface read was the default directory's
 * META-INF/MANIFEST.MF, and it registered unconditionally:
 * a moved directory's descriptor and manifest were
 * invisible (live servlet classes graded REVIEW with no
 * entry evidence, served JS graded file SAFE — a --fix
 * would delete it), web.xml was not read at all, and a
 * stale default manifest in a moved or non-war module
 * registered anyway (false keeps). Now the effective
 * surface registers whole: the directory's manifest
 * launch classes, the descriptor's servlet / filter /
 * listener classes (container-instantiated, like a
 * manifest Main-Class), and its served non-JVM code files
 * (never WEB-INF/ or META-INF/, which are not served).
 * Maven reads warSourceDirectory / webXml /
 * warSourceIncludes / warSourceExcludes from the
 * effective war-plugin config (declared, parent-inherited,
 * managed under war packaging, or packaging alone);
 * Gradle reads webAppDirName / webAppDirectory / webXml
 * assignments, with the default directory gated on the
 * war plugin being applied; Ant reads the war task's
 * webxml attribute. A module with neither build system
 * keeps the default src/main/webapp shape whole.
 *
 * Measured before this batch (probe at HEAD 4477886, each
 * package scanned as its own root, --java-safe;
 * hidden_files/webapp-2026-12-22/): 11 packages missed a
 * live entry, 2 served scripts graded file SAFE, 3 false
 * keeps from the ungated default shape. After: every
 * registering package reports 8 findings with the entry
 * evidence named, every control 9. The web analyzer reads
 * no build files (pinned in test/web-batch15.test.js, not
 * ported — web work is deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');
const { discover, webXmlClasses } = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'webapp-entries');

const BOOT = 'src/main/java/com/example/Boot.java';
const REG = { total: 8, grades: { REVIEW: 5, SAFE: 3 }, launcher: BOOT };
const CONTROL = { total: 9, grades: { REVIEW: 6, SAFE: 3 } };

// launcher: the file the webapp surface registers (entry +
// no class finding); reason: the entry evidence must name
// the surface. Controls carry no launcher: their Boot
// class finding stays REVIEW and no entry registers.
const PACKAGES = {
  'a-maven-default-webxml': { ...REG, reason: /web\.xml \(src\/main\/webapp\) <servlet-class>/ },
  'b-maven-warsource-manifest': { ...REG, reason: /MANIFEST\.MF \(web\) <Main-Class>/ },
  'c-maven-warsource-webxml': { ...REG, reason: /web\.xml \(web\) <servlet-class>/ },
  'd-maven-webxml-custom': { ...REG, reason: /web\.xml \(pom\.xml <webXml> in maven-war-plugin\) <servlet-class>/ },
  'e-maven-default-manifest': { ...REG, reason: /MANIFEST\.MF \(src\/main\/webapp\) <Main-Class>/ },
  'f-maven-moved-stale-default': { ...CONTROL },
  'g-gradle-dirname-manifest': { ...REG, reason: /MANIFEST\.MF \(web\) <Main-Class>/ },
  'h-gradle-webxml-custom': { ...REG, reason: /web\.xml \(build\.gradle webXml\) <servlet-class>/ },
  'i-gradle-default-webxml': { ...REG, reason: /web\.xml \(src\/main\/webapp\) <servlet-class>/ },
  'j-gradle-webappdirectory': { ...REG, reason: /web\.xml \(web\) <servlet-class>/ },
  'k-docs-webxml-control': { ...CONTROL },
  'l-maven-jar-webapp-control': { ...CONTROL },
  'm-maven-webapp-js': { ...REG, reason: /web\.xml \(src\/main\/webapp\) <servlet-class>/, served: 'src/main/webapp/run.js', servedReason: /Maven webapp \(src\/main\/webapp\)/ },
  'n-maven-custom-webapp-js': { ...REG, reason: /web\.xml \(web\) <servlet-class>/, served: 'web/run.js', servedReason: /Maven webapp \(web\)/ },
  'o-ant-war-webxml': { ...REG, reason: /Ant web\.xml \(<servlet-class> via build\.xml <war webxml=>\)/ },
  'p-nobuild-default-webxml': { ...REG, reason: /web\.xml \(src\/main\/webapp\) <servlet-class>/ },
  'q-gradle-nowar-control': { ...CONTROL },
  'r-maven-prop-warsource': { ...REG, reason: /web\.xml \(web\) <servlet-class>/ },
  's-maven-listener-filter': { total: 7, grades: { REVIEW: 4, SAFE: 3 }, launcher: BOOT, reason: /web\.xml \(src\/main\/webapp\) <listener-class>/ },
  't-maven-warsource-excludes': { total: 9, grades: { REVIEW: 5, SAFE: 4 }, launcher: BOOT, reason: /web\.xml \(web\) <servlet-class>/ },
  'u-maven-webxml-overrides': { ...REG, reason: /web\.xml \(pom\.xml <webXml> in maven-war-plugin\) <servlet-class>/ },
  'v-gradle-apply-layout': { ...REG, reason: /web\.xml \(web\) <servlet-class>/ },
  'w-maven-webinf-js-control': { total: 9, grades: { REVIEW: 5, SAFE: 4 }, launcher: BOOT, reason: /web\.xml \(src\/main\/webapp\) <servlet-class>/ },
  'x-gradle-dirname-var': { ...REG, reason: /MANIFEST\.MF \(web\) <Main-Class>/ },
};

function symbolFinding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`webapp-entries ${pkg}: the effective webapp surface registers, controls stay`, () => {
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
        `${pkg}: ${spec.launcher} must be a webapp entry, got ${reason}`);
      assert.equal(symbolFinding(result.findings, spec.launcher, 'Boot'), undefined,
        `${pkg}: the registered class is never a class finding`);
      const dead = symbolFinding(result.findings, spec.launcher, 'deadPrivate');
      assert.ok(dead && dead.grade === 'SAFE',
        `${pkg}: entry status keeps the class, never its dead methods`);
    } else {
      assert.equal(discovery.entries.has(path.join(dir, BOOT)), false,
        `${pkg}: an unshipped webapp surface registers nothing`);
      const boot = symbolFinding(result.findings, BOOT, 'Boot');
      assert.ok(boot && boot.grade === 'REVIEW',
        `${pkg}: the control Boot class stays REVIEW`);
    }
    if (spec.served) {
      const reason = discovery.entries.get(path.join(dir, spec.served));
      assert.ok(reason && spec.servedReason.test(reason),
        `${pkg}: the served script must be a webapp entry, got ${reason}`);
      assert.equal(result.findings.find((f) => f.file === spec.served && !f.symbol), undefined,
        `${pkg}: a served code file is never a file finding`);
    }
  });
}

test('webapp-entries s-maven-listener-filter: filter class registers, commented servlet does not', () => {
  const dir = path.join(FIXTURE, 's-maven-listener-filter');
  const discovery = discover(dir, {});
  const deadReason = discovery.entries.get(path.join(dir, 'src/main/java/com/example/Dead.java'));
  assert.ok(deadReason && /<filter-class>/.test(deadReason),
    `the filter class registers, got ${deadReason}`);
  assert.equal(discovery.entries.has(path.join(dir, 'src/main/java/com/example/Helper.java')), false,
    'a servlet-class inside an XML comment registers nothing');
});

test('webapp-entries u-maven-webxml-overrides: the explicit descriptor replaces the default one', () => {
  const dir = path.join(FIXTURE, 'u-maven-webxml-overrides');
  const discovery = discover(dir, {});
  assert.equal(discovery.entries.has(path.join(dir, 'src/main/java/com/example/Dead.java')), false,
    'the overwritten default descriptor names no live class');
  const result = scan(dir, { javaSafe: true });
  const dead = symbolFinding(result.findings, 'src/main/java/com/example/Dead.java', 'Dead');
  assert.ok(dead && dead.grade === 'REVIEW', 'the Dead class stays REVIEW');
});

test('webapp-entries t/w: excluded and WEB-INF scripts stay file SAFE', () => {
  for (const [pkg, file] of [
    ['t-maven-warsource-excludes', 'web/run.js'],
    ['w-maven-webinf-js-control', 'src/main/webapp/WEB-INF/run.js'],
  ]) {
    const result = scan(path.join(FIXTURE, pkg), { javaSafe: true });
    const finding = result.findings.find((f) => f.file === file && !f.symbol);
    assert.ok(finding && finding.grade === 'SAFE',
      `${pkg}: ${file} is not served and stays a file finding`);
  }
});

test('webXmlClasses: servlet, filter and listener classes only', () => {
  assert.deepEqual(
    webXmlClasses('<web-app><servlet><servlet-class> com.example.Boot </servlet-class></servlet>'
      + '<filter><filter-class>com.example.Dead</filter-class></filter>'
      + '<listener><listener-class>com.example.Helper</listener-class></listener>'
      + '<servlet><jsp-file>/index.jsp</jsp-file></servlet></web-app>'),
    [
      { tag: 'servlet-class', fqcn: 'com.example.Boot' },
      { tag: 'filter-class', fqcn: 'com.example.Dead' },
      { tag: 'listener-class', fqcn: 'com.example.Helper' },
    ]);
  assert.deepEqual(
    webXmlClasses('<!-- <servlet-class>com.example.Boot</servlet-class> -->'),
    [], 'a commented-out class registers nothing');
});
