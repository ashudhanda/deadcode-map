'use strict';

/**
 * Batch 141: Maven assembly descriptor reading. The assembly
 * plugin builds a distribution archive from a descriptor file
 * no other reader opens. A <file> <source> names one checked-in
 * file the build copies into the archive — deleting it fails
 * the build, so it is a build input, never dead. A <fileSet>
 * ships every code file under its <directory> matching its
 * Ant-style <includes>/<excludes> (no <includes> ships the
 * whole tree; *.py matches the top level only, **\/*.js every
 * depth, sub/*.js one level down) — shipped scripts are product
 * surface, like served assets. JVM sources are the exception: a
 * fileSet over src/main/java ships sources for reference (the
 * predefined src descriptor's shape), and a JVM class becomes
 * live through the archive manifest, never by being copied —
 * .java/.kt register only through an explicit <file> or a
 * shipped META-INF/MANIFEST.MF whose launch attributes name
 * them. <componentDescriptors> merge shared collections into
 * the assembly; <descriptorSourceDirectory> runs every assembly
 * descriptor in a directory (component files there ship
 * nothing alone); <inlineDescriptors> carries descriptors in
 * the pom; archiveBaseDirectory prepends to fileSet
 * directories; descriptor values interpolate through the
 * effective model. The predefined descriptorRefs register
 * nothing (bin/jar-with-dependencies ship no local code files;
 * src/project ship sources for reference). skipAssembly,
 * phase-none and pluginManagement-only assemblies register
 * nothing. Entry status keeps the shipped file, never its dead
 * exports.
 *
 * Measured before this batch (probe at HEAD 974f63b, each
 * package scanned as its own root, --java-safe;
 * hidden_files/assembly-measure-2026-12-21/): shipped scripts
 * graded file SAFE (b nested, c tool, d widget+deep, h
 * run+plain-dead, o/p/q/s/u/v/w/x/z run/extra/deep) or file
 * REVIEW with no entry evidence (a run, b live — the
 * descriptor's own text string-mentions them), and the
 * META-INF manifest's Boot graded REVIEW; 0 registered. The
 * assembly <archive> manifest mainClass already registered
 * through the generic mainClass reading (package i pins it).
 * After: every registering package reports the entry and no
 * shipped-file finding, every control is unchanged, and
 * h-component's other/plain.js demotes file SAFE -> REVIEW
 * because the now-live payload code string-mentions its name
 * (the string net working as designed). The web analyzer reads
 * no build files (pinned in test/web-batch15.test.js, not
 * ported — web work is deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');
const { discover } = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'assembly-entries');
const BOOT = 'src/main/java/com/example/Boot.java';

// entries: files the assembly registers, with the entry reason
// each must carry. controls: files that must stay unregistered
// with a SAFE file finding (or the named symbol grade).
const PACKAGES = {
  'a-file-js': {
    total: 13, grades: { SAFE: 4, REVIEW: 9 },
    entries: { 'payload/run.js': /assembly descriptor \(dist\.xml <file> <source>\)/ },
    controls: ['payload/plain-dead.js'],
    deadExports: [['payload/run.js', 'runDead'], ['payload/util.js', 'utilDead']],
  },
  'b-fileset-js': {
    total: 16, grades: { SAFE: 5, REVIEW: 11 },
    entries: {
      'src/main/payload/live.js': /<fileSet> src\/main\/payload/,
      'src/main/payload/sub/nested.js': /<fileSet> src\/main\/payload/,
      'src/main/payload/util.js': /<fileSet> src\/main\/payload/,
    },
    controls: ['src/main/payload/excluded.js', 'other/plain-dead.js'],
    deadExports: [['src/main/payload/live.js', 'liveDead'], ['src/main/payload/sub/nested.js', 'nestedDead']],
  },
  'c-fileset-py': {
    total: 14, grades: { SAFE: 5, REVIEW: 9 },
    entries: { 'payload/tool.py': /<fileSet> payload/ },
    controls: ['payload/sub/deep.py', 'other/plain.py'],
    deadExports: [['payload/tool.py', 'tool_dead']],
  },
  'd-fileset-noincludes': {
    total: 13, grades: { REVIEW: 9, SAFE: 4 },
    entries: {
      'bundle/widget.js': /<fileSet> bundle/,
      'bundle/sub/deep.js': /<fileSet> bundle/,
    },
    controls: ['other/plain-dead.js'],
    deadExports: [['bundle/widget.js', 'appDead'], ['bundle/sub/deep.js', 'deepDead']],
  },
  'e-unreferenced': { total: 11, grades: { SAFE: 4, REVIEW: 7 }, controls: ['payload/run.js'] },
  'f-skipassembly': { total: 11, grades: { SAFE: 4, REVIEW: 7 }, controls: ['payload/run.js'] },
  'g-descriptorref-src': { total: 11, grades: { REVIEW: 7, SAFE: 4 }, controls: ['src/main/payload/run.js'] },
  'h-component': {
    total: 13, grades: { REVIEW: 10, SAFE: 3 },
    entries: {
      'payload/run.js': /payload\.xml <fileSet> payload/,
      'payload/plain-dead.js': /payload\.xml <fileSet> payload/,
    },
    deadExports: [['payload/run.js', 'runDead']],
  },
  'i-archive-mainclass': {
    total: 8, grades: { REVIEW: 5, SAFE: 3 },
    entries: { [BOOT]: /Maven main class \(pom\.xml <mainClass> in maven-assembly-plugin\)/ },
    launcher: BOOT,
  },
  'j-manifest-meta-inf': {
    total: 8, grades: { REVIEW: 5, SAFE: 3 },
    entries: { [BOOT]: /MANIFEST\.MF <Main-Class> via assembly descriptor <file> in dist\.xml/ },
    launcher: BOOT,
  },
  'k-manifest-docs': { total: 9, grades: { REVIEW: 6, SAFE: 3 }, bootControl: true },
  'l-property-paths': {
    total: 13, grades: { SAFE: 4, REVIEW: 9 },
    entries: {
      'payload/run.js': /<file> <source>/,
      'payload/util.js': /<fileSet> \$\{payload\.dir\}/,
    },
    controls: ['payload/plain-dead.js'],
    deadExports: [['payload/run.js', 'runDead']],
  },
  'm-java-fileset': { total: 9, grades: { REVIEW: 6, SAFE: 3 }, bootControl: true },
  'n-java-file': {
    total: 12, grades: { REVIEW: 8, SAFE: 4 },
    entries: { 'payload/Demo.java': /<file> <source>/ },
  },
  'o-inherited': {
    total: 12, grades: { SAFE: 4, REVIEW: 8 },
    entries: { 'child/payload/run.js': /<file> <source>/ },
    controls: ['child/payload/plain-dead.js'],
    deadExports: [['child/payload/run.js', 'runDead']],
  },
  'p-descriptor-source-dir': {
    total: 14, grades: { SAFE: 5, REVIEW: 9 },
    entries: { 'payload/run.js': /<file> <source>/ },
    controls: ['payload/comp.js', 'payload/notes.js'],
    deadExports: [['payload/run.js', 'runDead']],
  },
  'q-inline': {
    total: 12, grades: { SAFE: 4, REVIEW: 8 },
    entries: { 'payload/run.js': /inline descriptor <file> <source>/ },
    controls: ['payload/plain-dead.js'],
    deadExports: [['payload/run.js', 'runDead']],
  },
  'r-phase-none': { total: 11, grades: { SAFE: 4, REVIEW: 7 }, controls: ['payload/run.js'] },
  's-multi': {
    total: 11, grades: { REVIEW: 8, SAFE: 3 },
    entries: {
      'payload/run.js': /dist\.xml <file> <source>/,
      'payload/extra.js': /extra\.xml <file> <source>/,
    },
    deadExports: [['payload/run.js', 'runDead'], ['payload/extra.js', 'extraDead']],
  },
  't-kts': {
    total: 12, grades: { SAFE: 4, REVIEW: 8 },
    entries: { 'payload/tool.kts': /<fileSet> payload/ },
    controls: ['payload/plain-dead.js'],
    deadExports: [['payload/tool.kts', 'toolDead']],
  },
  'u-plugin-level': {
    total: 10, grades: { REVIEW: 7, SAFE: 3 },
    entries: { 'payload/run.js': /<file> <source>/ },
    deadExports: [['payload/run.js', 'runDead']],
  },
  'v-archivebase': {
    total: 12, grades: { SAFE: 4, REVIEW: 8 },
    entries: { 'src/main/payload/run.js': /<fileSet> payload/ },
    controls: ['payload/plain-dead.js'],
    deadExports: [['src/main/payload/run.js', 'runDead']],
  },
  'w-pattern-shape': {
    total: 14, grades: { REVIEW: 9, SAFE: 5 },
    entries: { 'payload/sub/deep.js': /<fileSet> payload/ },
    controls: ['payload/top.js', 'payload/sub/deeper/deepest.js'],
    deadExports: [['payload/sub/deep.js', 'deepDead']],
  },
  'x-missing': {
    total: 10, grades: { REVIEW: 7, SAFE: 3 },
    entries: { 'payload/run.js': /<file> <source>/ },
    deadExports: [['payload/run.js', 'runDead']],
  },
  'y-managed-only': { total: 11, grades: { SAFE: 4, REVIEW: 7 }, controls: ['payload/run.js'] },
  'z-plugin-config': {
    total: 12, grades: { SAFE: 4, REVIEW: 8 },
    entries: { 'payload/run.js': /<file> <source>/ },
    controls: ['payload/plain-dead.js'],
    deadExports: [['payload/run.js', 'runDead']],
  },
};

function fileFinding(findings, file) {
  return findings.find((f) => f.file === file && !f.symbol);
}

function symbolFinding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`assembly-entries ${pkg}: shipped files register, controls stay`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const discovery = discover(dir, {});
    for (const [file, reason] of Object.entries(spec.entries || {})) {
      const got = discovery.entries.get(path.join(dir, file));
      assert.ok(got && reason.test(got), `${pkg}: ${file} must be an assembly entry, got ${got}`);
      assert.equal(fileFinding(result.findings, file), undefined,
        `${pkg}: a shipped file is never a file finding`);
    }
    for (const file of spec.controls || []) {
      assert.equal(discovery.entries.has(path.join(dir, file)), false,
        `${pkg}: ${file} is not shipped and registers nothing`);
      const finding = fileFinding(result.findings, file);
      assert.ok(finding && finding.grade === 'SAFE',
        `${pkg}: the unshipped control ${file} stays file SAFE`);
    }
    for (const [file, symbol] of spec.deadExports || []) {
      const finding = symbolFinding(result.findings, file, symbol);
      assert.ok(finding && finding.grade === 'REVIEW',
        `${pkg}: entry status keeps the shipped file, never its dead export ${symbol}`);
    }
    if (spec.launcher) {
      assert.equal(symbolFinding(result.findings, spec.launcher, 'Boot'), undefined,
        `${pkg}: the registered launcher class is never a class finding`);
      const dead = symbolFinding(result.findings, spec.launcher, 'deadPrivate');
      assert.ok(dead && dead.grade === 'SAFE',
        `${pkg}: entry status keeps the class, never its dead methods`);
    }
    if (spec.bootControl) {
      assert.equal(discovery.entries.has(path.join(dir, BOOT)), false,
        `${pkg}: nothing registers Boot`);
      const boot = symbolFinding(result.findings, BOOT, 'Boot');
      assert.ok(boot && boot.grade === 'REVIEW',
        `${pkg}: the control Boot class stays REVIEW`);
    }
  });
}

test('assembly-entries h-component: live payload code string-mentions the stray file', () => {
  const dir = path.join(FIXTURE, 'h-component');
  const result = scan(dir, { javaSafe: true });
  const stray = fileFinding(result.findings, 'other/plain.js');
  assert.ok(stray && stray.grade === 'REVIEW' && /string/.test(stray.reason),
    'the stray file demotes to REVIEW: live shipped code references its name as a string');
});

test('assembly-entries n-java-file: the shipped Java file is an entry, its class still grades', () => {
  const dir = path.join(FIXTURE, 'n-java-file');
  const result = scan(dir, { javaSafe: true });
  const demo = symbolFinding(result.findings, 'payload/Demo.java', 'Demo');
  assert.ok(demo && demo.grade === 'REVIEW',
    'a plain entry (not a main class) never suppresses the class finding');
  const dead = symbolFinding(result.findings, 'payload/Demo.java', 'deadPrivate');
  assert.ok(dead && dead.grade === 'SAFE', 'its dead private method stays SAFE');
});

test('assembly-entries a-file-js: the shipped script keeps its imported util live', () => {
  const dir = path.join(FIXTURE, 'a-file-js');
  const result = scan(dir, { javaSafe: true });
  assert.equal(fileFinding(result.findings, 'payload/util.js'), undefined,
    'util.js is imported by the shipped entry and produces no file finding');
  const util = symbolFinding(result.findings, 'payload/util.js', 'util');
  assert.equal(util, undefined, 'the imported util symbol is live');
});
