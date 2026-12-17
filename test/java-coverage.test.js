'use strict';

/**
 * Java coverage tests (batch 120): JaCoCo XML parsing, source-root
 * path resolution (Cobertura for Java writes
 * filename="com/example/Foo.java", JaCoCo names files by package +
 * sourcefile — neither resolves against the repo root), overload
 * identity from descriptor arity + line range, <init> constructor
 * records, JaCoCo auto-discovery locations, and the string-net
 * exclusion for jacoco*.xml reports. Before this batch a JaCoCo
 * report contributed nothing (6 reflectively-executed private
 * members stayed SAFE in the probe at
 * hidden_files/java-coverage-measure-2026-12-17/) and a root
 * jacoco.xml demoted genuinely dead methods to REVIEW by string
 * mention. Coverage still only demotes SAFE to REVIEW and
 * corroborates 0% SAFEs; it never promotes.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scan } = require('../src/index');
const {
  parseCoverageXml, parseJacocoXml, parseCoverage, mergeCoverage,
  findModuleCoverageFiles,
  coverageForFunction, coverageCorroboratesDead,
} = require('../src/coverage');

function write(dir, rel, content) {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-jcov-'));
}

const WORKER_JAVA = `package com.example;

public class Worker {
    public int run() {
        return 1;
    }

    private int executedPrivate() {
        int a = 2;
        return a + 1;
    }

    private int deadPrivate() {
        int b = 3;
        return b + 1;
    }
}
`;

// executedPrivate: lines 8-11 (decl 8, body 9-10). deadPrivate: 13-16.
function jacocoXml() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<report name="probe">
  <package name="com/example">
    <class name="com/example/Worker" sourcefilename="Worker.java">
      <method name="&lt;init&gt;" desc="()V" line="3">
        <counter type="INSTRUCTION" missed="0" covered="3"/>
        <counter type="METHOD" missed="0" covered="1"/>
      </method>
      <method name="run" desc="()I" line="4">
        <counter type="METHOD" missed="0" covered="1"/>
      </method>
      <method name="executedPrivate" desc="()I" line="8">
        <counter type="INSTRUCTION" missed="0" covered="4"/>
        <counter type="METHOD" missed="0" covered="1"/>
      </method>
      <method name="deadPrivate" desc="()I" line="13">
        <counter type="INSTRUCTION" missed="4" covered="0"/>
        <counter type="METHOD" missed="1" covered="0"/>
      </method>
      <method name="&lt;clinit&gt;" desc="()V" line="3">
        <counter type="METHOD" missed="0" covered="1"/>
      </method>
      <method name="noLine" desc="()V">
        <counter type="METHOD" missed="0" covered="1"/>
      </method>
      <counter type="LINE" missed="2" covered="4"/>
    </class>
    <class name="com/example/Worker$Inner" sourcefilename="Worker.java">
      <method name="innerRun" desc="(ILjava/lang/String;[I)V" line="9">
        <counter type="METHOD" missed="0" covered="1"/>
      </method>
    </class>
    <sourcefile name="Worker.java">
      <line nr="4" mi="0" ci="2" mb="0" cb="0"/>
      <line nr="5" mi="0" ci="2" mb="0" cb="0"/>
      <line nr="9" mi="1" ci="2" mb="0" cb="0"/>
      <line nr="10" mi="0" ci="2" mb="0" cb="0"/>
      <line nr="14" mi="3" ci="0" mb="0" cb="0"/>
      <line nr="15" mi="3" ci="0" mb="0" cb="0"/>
      <counter type="LINE" missed="2" covered="4"/>
    </sourcefile>
    <counter type="LINE" missed="2" covered="4"/>
  </package>
  <counter type="LINE" missed="2" covered="4"/>
</report>
`;
}

function workerDir() {
  const dir = tmpDir();
  write(dir, 'src/main/java/com/example/Worker.java', WORKER_JAVA);
  return dir;
}

test('java coverage: JaCoCo XML parses lines (ci>0 covered, partial counts) and method records', () => {
  const dir = workerDir();
  write(dir, 'jacoco.xml', jacocoXml());
  const cov = parseJacocoXml(dir);
  const worker = path.join(dir, 'src/main/java/com/example/Worker.java');
  const entry = cov.get(worker);
  assert.ok(entry, 'entry resolves package + sourcefile onto src/main/java');
  assert.equal(entry.source, 'jacoco');
  assert.deepEqual([...entry.allLines].sort((a, b) => a - b), [4, 5, 9, 10, 14, 15]);
  assert.deepEqual([...entry.coveredLines].sort((a, b) => a - b), [4, 5, 9, 10]);
  assert.equal(entry.linesTotal, 6);
  assert.equal(entry.linesCovered, 4);
  // <init> is stored under the parser's constructor name, with arity.
  assert.deepEqual(entry.functions.get('3:constructor'), { name: 'constructor', line: 3, hits: 1, arity: 0 });
  assert.deepEqual(entry.functions.get('8:executedPrivate'), { name: 'executedPrivate', line: 8, hits: 1, arity: 0 });
  assert.deepEqual(entry.functions.get('13:deadPrivate'), { name: 'deadPrivate', line: 13, hits: 0, arity: 0 });
  // Inner-class methods merge into the outer sourcefile; descriptor
  // arity counts primitives, object types, and arrays.
  assert.deepEqual(entry.functions.get('9:innerRun'), { name: 'innerRun', line: 9, hits: 1, arity: 3 });
  // <clinit> names no definition; a method without a line carries no
  // identity. Neither is recorded.
  for (const rec of entry.functions.values()) {
    assert.notEqual(rec.name, '<clinit>');
    assert.notEqual(rec.name, 'noLine');
  }
});

test('java coverage: JaCoCo falls back to the INSTRUCTION counter when no METHOD counter exists', () => {
  const dir = workerDir();
  write(dir, 'jacoco.xml', `<?xml version="1.0"?>
<report><package name="com/example">
<class name="com/example/Worker" sourcefilename="Worker.java">
<method name="executedPrivate" desc="()I" line="8"><counter type="INSTRUCTION" missed="0" covered="4"/></method>
<method name="deadPrivate" desc="()I" line="13"><counter type="INSTRUCTION" missed="4" covered="0"/></method>
</class>
<sourcefile name="Worker.java"><line nr="9" mi="0" ci="2" mb="0" cb="0"/></sourcefile>
</package></report>
`);
  const entry = parseJacocoXml(dir).get(path.join(dir, 'src/main/java/com/example/Worker.java'));
  assert.equal(entry.functions.get('8:executedPrivate').hits, 1);
  assert.equal(entry.functions.get('13:deadPrivate').hits, 0);
});

test('java coverage: parseCoverageXml sniffs the JaCoCo schema (sourcefilename is not filename)', () => {
  const dir = workerDir();
  write(dir, 'report.xml', jacocoXml());
  const cov = parseCoverageXml(dir, 'report.xml');
  const entry = cov.get(path.join(dir, 'src/main/java/com/example/Worker.java'));
  assert.ok(entry);
  assert.equal(entry.source, 'jacoco');
});

test('java coverage: Cobertura for Java resolves source-root-relative filenames', () => {
  const dir = workerDir();
  write(dir, 'coverage.xml', `<?xml version="1.0"?>
<coverage><packages><package name="com.example"><classes>
<class name="com.example.Worker" filename="com/example/Worker.java" line-rate="0.6">
<methods>
<method name="executedPrivate" signature="()I" line-rate="1.0"><lines>
<line number="9" hits="2"/><line number="10" hits="2"/>
</lines></method>
<method name="&lt;init&gt;" signature="()V" line-rate="1.0"><lines>
<line number="3" hits="1"/>
</lines></method>
</methods>
<lines>
<line number="9" hits="2"/><line number="10" hits="2"/><line number="14" hits="0"/><line number="15" hits="0"/>
</lines></class>
</classes></package></packages></coverage>
`);
  const cov = parseCoverage(dir);
  const worker = path.join(dir, 'src/main/java/com/example/Worker.java');
  const entry = cov.get(worker);
  assert.ok(entry, 'com/example/Worker.java resolves to src/main/java/com/example/Worker.java');
  assert.equal(entry.source, 'cobertura');
  assert.deepEqual(entry.functions.get('9:executedPrivate'), { name: 'executedPrivate', line: 9, hits: 4, arity: 0 });
  assert.deepEqual(entry.functions.get('3:constructor'), { name: 'constructor', line: 3, hits: 1, arity: 0 });
  assert.deepEqual([...entry.coveredLines].sort((a, b) => a - b), [9, 10]);
});

test('java coverage: a report path with no file on disk stays fail-open (direct key, matches nothing)', () => {
  const dir = workerDir();
  write(dir, 'coverage.xml', `<?xml version="1.0"?>
<coverage><packages><package name="com.other"><classes>
<class name="com.other.Ghost" filename="com/other/Ghost.java" line-rate="1.0"><lines>
<line number="1" hits="1"/>
</lines></class>
</classes></package></packages></coverage>
`);
  const cov = parseCoverage(dir);
  assert.ok(cov.get(path.join(dir, 'com/other/Ghost.java')), 'unresolvable path keeps its direct key');
  assert.equal(coverageForFunction(cov, path.join(dir, 'src/main/java/com/example/Worker.java'), 'run', 4, 6), null);
});

test('java coverage: an ambiguous suffix registers under every matching file (demotion-only, safe)', () => {
  const dir = tmpDir();
  write(dir, 'a/src/main/java/com/example/Worker.java', WORKER_JAVA);
  write(dir, 'b/src/main/java/com/example/Worker.java', WORKER_JAVA);
  write(dir, 'jacoco.xml', jacocoXml());
  const cov = parseJacocoXml(dir);
  assert.ok(cov.get(path.join(dir, 'a/src/main/java/com/example/Worker.java')));
  assert.ok(cov.get(path.join(dir, 'b/src/main/java/com/example/Worker.java')));
});

test('java coverage: auto-discovery finds the Maven and Gradle JaCoCo locations', () => {
  const maven = workerDir();
  write(maven, 'target/site/jacoco/jacoco.xml', jacocoXml());
  assert.equal(parseCoverage(maven).get(path.join(maven, 'src/main/java/com/example/Worker.java')).source, 'jacoco');
  const gradle = workerDir();
  write(gradle, 'build/reports/jacoco/test/jacocoTestReport.xml', jacocoXml());
  assert.equal(parseCoverage(gradle).get(path.join(gradle, 'src/main/java/com/example/Worker.java')).source, 'jacoco');
  const root = workerDir();
  write(root, 'jacoco.xml', jacocoXml());
  assert.equal(parseCoverage(root).get(path.join(root, 'src/main/java/com/example/Worker.java')).source, 'jacoco');
});

test('java coverage: auto-discovery finds per-module reports in a multi-module build', () => {
  // Batch 122, measured on gson: its real report sits at
  // gson/target/site/jacoco/jacoco.xml (one per Maven module), and
  // root-only auto-discovery attached coverage to 0 of 3,736
  // findings where the explicit path attached it to 664.
  const dir = tmpDir();
  write(dir, 'mod-a/src/main/java/com/example/Worker.java', WORKER_JAVA);
  write(dir, 'mod-a/target/site/jacoco/jacoco.xml', jacocoXml());
  write(dir, 'modules/core/target/site/jacoco-aggregate/jacoco.xml', jacocoXml());
  write(dir, 'mod-b/build/reports/jacoco/test/jacocoTestReport.xml', jacocoXml());
  write(dir, 'mod-b/build/reports/jacoco/integrationTest/jacocoIntegrationTestReport.xml', jacocoXml());
  write(dir, 'mod-c/target/site/cobertura/coverage.xml', `<?xml version="1.0" ?>
<coverage><packages><package name="com.example"><classes>
<class name="com.example.Worker" filename="com/example/Worker.java" line-rate="0.5"><lines>
<line number="9" hits="1"/>
</lines></class>
</classes></package></packages></coverage>
`);
  // Controls: a fixture's planted report, a node_modules copy, a
  // non-jacoco XML in a jacoco report dir, and a build dir deeper
  // than the walk bound register nothing.
  write(dir, 'fixtures/x/target/site/jacoco/jacoco.xml', jacocoXml());
  write(dir, 'node_modules/x/target/site/jacoco/jacoco.xml', jacocoXml());
  write(dir, 'mod-b/build/reports/jacoco/test/other.xml', jacocoXml());
  write(dir, 'a/b/c/d/e/f/target/site/jacoco/jacoco.xml', jacocoXml());
  const found = findModuleCoverageFiles(dir).map((f) => path.relative(dir, f));
  assert.deepEqual(found, [
    'mod-a/target/site/jacoco/jacoco.xml',
    'mod-b/build/reports/jacoco/integrationTest/jacocoIntegrationTestReport.xml',
    'mod-b/build/reports/jacoco/test/jacocoTestReport.xml',
    'mod-c/target/site/cobertura/coverage.xml',
    'modules/core/target/site/jacoco-aggregate/jacoco.xml',
  ]);
  const cov = parseCoverage(dir);
  const worker = path.join(dir, 'mod-a/src/main/java/com/example/Worker.java');
  assert.ok(cov.get(worker), 'module report resolves onto the module source tree');
  // End to end, no --coverage flag: the executed private method
  // demotes to REVIEW, the dead one stays SAFE and corroborated.
  const findings = scan(dir, { javaSafe: true }).findings;
  const bySym = (s) => findings.find((f) => f.symbol === s);
  assert.equal(bySym('executedPrivate').grade, 'REVIEW');
  assert.match(bySym('executedPrivate').reason, /coverage/);
  assert.equal(bySym('deadPrivate').grade, 'SAFE');
  assert.match(bySym('deadPrivate').reason, /coverage corroborates/);
});

test('java coverage: self-closing sourcefile elements do not swallow following files', () => {
  // Batch 122, measured on gson's real report: 17 self-closing
  // <sourcefile name="X.java"/> elements (interfaces, annotations)
  // made the parser regex consume the following sourcefiles, so 11
  // files kept their function records but lost every covered line
  // (executed methods reported 0% coverage).
  const dir = workerDir();
  write(dir, 'jacoco.xml', `<?xml version="1.0" encoding="UTF-8"?>
<report name="probe">
  <package name="com/example">
    <sourcefile name="Marker.java"/>
    <sourcefile name="Worker.java">
      <line nr="9" mi="0" ci="2" mb="0" cb="0"/>
      <line nr="14" mi="3" ci="0" mb="0" cb="0"/>
    </sourcefile>
    <sourcefile name="Empty.java"/>
    <sourcefile name="Other.java">
      <line nr="3" mi="0" ci="1" mb="0" cb="0"/>
    </sourcefile>
  </package>
</report>
`);
  const cov = parseJacocoXml(dir);
  const worker = cov.get(path.join(dir, 'src/main/java/com/example/Worker.java'));
  assert.deepEqual([...worker.coveredLines].sort((a, b) => a - b), [9]);
  assert.deepEqual([...worker.allLines].sort((a, b) => a - b), [9, 14]);
  const other = cov.get(path.join(dir, 'com/example/Other.java'));
  assert.deepEqual([...other.coveredLines], [3]);
  // The Cobertura parser has the same shape: a self-closing class
  // must not eat the class after it.
  const cdir = workerDir();
  write(cdir, 'coverage.xml', `<?xml version="1.0" ?>
<coverage><packages><package name="com.example"><classes>
<class name="com.example.Marker" filename="com/example/Marker.java" line-rate="0"/>
<class name="com.example.Worker" filename="com/example/Worker.java" line-rate="0.5"><lines>
<line number="9" hits="1"/>
<line number="14" hits="0"/>
</lines></class>
</classes></package></packages></coverage>
`);
  const ccov = parseCoverageXml(cdir);
  const cworker = ccov.get(path.join(cdir, 'src/main/java/com/example/Worker.java'));
  assert.deepEqual([...cworker.coveredLines], [9]);
  assert.deepEqual([...cworker.allLines].sort((a, b) => a - b), [9, 14]);
});

test('java coverage: a coverage directory merges jacocoTestReport.xml', () => {
  const dir = workerDir();
  write(dir, 'cov/jacocoTestReport.xml', jacocoXml());
  const cov = parseCoverage(dir, 'cov');
  assert.equal(cov.get(path.join(dir, 'src/main/java/com/example/Worker.java')).source, 'jacoco');
});

test('java coverage: overload records match by range, then descriptor arity', () => {
  const dir = workerDir();
  // process(int) decl line 30, body 31; process(String) wrapped
  // signature: decl line 34, JaCoCo line = body line 36.
  write(dir, 'jacoco.xml', `<?xml version="1.0"?>
<report><package name="com/example">
<class name="com/example/Worker" sourcefilename="Worker.java">
<method name="process" desc="(I)I" line="30"><counter type="METHOD" missed="0" covered="1"/></method>
<method name="process" desc="(Ljava/lang/String;)I" line="36"><counter type="METHOD" missed="1" covered="0"/></method>
<method name="pick" desc="(I)I" line="40"><counter type="METHOD" missed="0" covered="1"/></method>
<method name="pick" desc="(Ljava/lang/String;)I" line="42"><counter type="METHOD" missed="1" covered="0"/></method>
</class>
<sourcefile name="Worker.java"><line nr="31" mi="0" ci="2" mb="0" cb="0"/></sourcefile>
</package></report>
`);
  const cov = parseJacocoXml(dir);
  const worker = path.join(dir, 'src/main/java/com/example/Worker.java');
  // Exact declaration line.
  assert.deepEqual(coverageForFunction(cov, worker, 'process', 30, 32, 1), { hits: 1, line: 30, source: 'jacoco' });
  // Wrapped signature: the record line is a body line inside the
  // range; range membership identifies the overload.
  assert.deepEqual(coverageForFunction(cov, worker, 'process', 34, 37, 1), { hits: 0, line: 36, source: 'jacoco' });
  // Each one-line overload matches its own record exactly.
  assert.deepEqual(coverageForFunction(cov, worker, 'pick', 40, 40, 1), { hits: 1, line: 40, source: 'jacoco' });
  assert.deepEqual(coverageForFunction(cov, worker, 'pick', 42, 42, 1), { hits: 0, line: 42, source: 'jacoco' });
  // A range covering both same-arity records is ambiguous: arity
  // cannot separate (I)I from (Ljava/lang/String;)I by count, so
  // identity is unproven — no signal, never a guess.
  assert.equal(coverageForFunction(cov, worker, 'pick', 39, 44, 1), null);
  // Corroboration reads the same identity.
  assert.equal(coverageCorroboratesDead(cov, worker, 'process', 34, 37, 1), true);
  assert.equal(coverageCorroboratesDead(cov, worker, 'process', 30, 32, 1), false);
});

test('java coverage: arity separates same-range records of different parameter counts', () => {
  const dir = workerDir();
  write(dir, 'jacoco.xml', `<?xml version="1.0"?>
<report><package name="com/example">
<class name="com/example/Worker" sourcefilename="Worker.java">
<method name="handle" desc="(I)V" line="50"><counter type="METHOD" missed="0" covered="1"/></method>
<method name="handle" desc="(II)V" line="52"><counter type="METHOD" missed="1" covered="0"/></method>
</class>
<sourcefile name="Worker.java"><line nr="50" mi="0" ci="2" mb="0" cb="0"/></sourcefile>
</package></report>
`);
  const cov = parseJacocoXml(dir);
  const worker = path.join(dir, 'src/main/java/com/example/Worker.java');
  // A definition range covering both records (49-55, no exact line):
  // arity picks the overload.
  assert.deepEqual(coverageForFunction(cov, worker, 'handle', 49, 55, 2), { hits: 0, line: 52, source: 'jacoco' });
  assert.deepEqual(coverageForFunction(cov, worker, 'handle', 49, 55, 1), { hits: 1, line: 50, source: 'jacoco' });
  // Without arity the same range is ambiguous: no signal.
  assert.equal(coverageForFunction(cov, worker, 'handle', 49, 55), null);
  // An exact (name, definition line) record is identity on its own.
  assert.deepEqual(coverageForFunction(cov, worker, 'handle', 50, 55), { hits: 1, line: 50, source: 'jacoco' });
});

test('java coverage: merging JaCoCo with Cobertura keeps arity and max hits', () => {
  const dir = workerDir();
  write(dir, 'jacoco.xml', jacocoXml());
  write(dir, 'coverage.xml', `<?xml version="1.0"?>
<coverage><packages><package name="com.example"><classes>
<class name="com.example.Worker" filename="com/example/Worker.java" line-rate="0.0">
<methods><method name="executedPrivate" signature="()I" line-rate="0.0"><lines>
<line number="9" hits="0"/>
</lines></method></methods>
<lines><line number="9" hits="0"/></lines></class>
</classes></package></packages></coverage>
`);
  const merged = mergeCoverage([parseCoverage(dir, 'jacoco.xml'), parseCoverage(dir, 'coverage.xml')]);
  const rec = merged.get(path.join(dir, 'src/main/java/com/example/Worker.java')).functions.get('8:executedPrivate');
  assert.equal(rec.hits, 1, 'the run that executed it wins');
  assert.equal(rec.arity, 0);
});

test('java coverage: end-to-end — executed members demote, dead members corroborate, bare fields stay uncorroborated', () => {
  const fixture = path.join(__dirname, '..', 'fixtures', 'java-jacoco');
  const result = scan(fixture, { javaSafe: true });
  const bySymbol = new Map();
  for (const f of result.findings) {
    if (!bySymbol.has(f.symbol)) bySymbol.set(f.symbol, []);
    bySymbol.get(f.symbol).push(f);
  }
  const one = (name) => {
    const list = bySymbol.get(name) || [];
    assert.equal(list.length, 1, `${name}: expected exactly one finding`);
    return list[0];
  };
  for (const name of ['executedPrivate', 'oneLineExecuted']) {
    const f = one(name);
    assert.equal(f.grade, 'REVIEW', name);
    assert.match(f.reason, /coverage records show this function was executed/);
  }
  for (const name of ['deadPrivate', 'oneLineDead']) {
    const f = one(name);
    assert.equal(f.grade, 'SAFE', name);
    assert.equal(f.evidence.coverageCorroborated, true, name);
  }
  // Overloads: the executed one demotes, the dead one corroborates.
  const processes = bySymbol.get('process');
  assert.equal(processes.length, 2);
  assert.deepEqual(processes.map((f) => f.grade).sort(), ['REVIEW', 'SAFE']);
  assert.equal(processes.find((f) => f.grade === 'SAFE').evidence.coverageCorroborated, true);
  const picks = bySymbol.get('pick');
  assert.deepEqual(picks.map((f) => f.grade).sort(), ['REVIEW', 'SAFE']);
  // Both private constructors were constructed reflectively: the
  // one-line one demotes only through its <init> record.
  const ctors = result.findings.filter((f) => f.symbol === 'constructor' && f.file.endsWith('Ctor.java'));
  assert.equal(ctors[0].grade, 'REVIEW');
  assert.match(ctors[0].reason, /coverage records show this function was executed/);
  // A field with covered initializer lines demotes; a bare field
  // carries no coverage signal (JaCoCo emits no line for it), so it
  // stays SAFE without corroboration — the recorded limit.
  assert.equal(one('initField').grade, 'REVIEW');
  assert.match(one('initField').reason, /body lines are covered/);
  const bare = one('bareField');
  assert.equal(bare.grade, 'SAFE');
  assert.equal(bare.evidence.coverageCorroborated, undefined);
  // The live helper called from run() has no finding at all.
  assert.equal(bySymbol.has('liveHelper'), false);
  // Without coverage the executed members are SAFE: the demotion
  // above is coverage doing the work, not static analysis.
  const bareResult = scan(fixture, { javaSafe: true, noCoverage: true });
  const bareExecuted = bareResult.findings.find((f) => f.symbol === 'executedPrivate');
  assert.equal(bareExecuted.grade, 'SAFE');
});

test('java coverage: a root jacoco.xml never string-mentions the methods it lists', () => {
  const dir = workerDir();
  write(dir, 'jacoco.xml', jacocoXml());
  const result = scan(dir, { javaSafe: true });
  const dead = result.findings.find((f) => f.symbol === 'deadPrivate');
  assert.equal(dead.grade, 'SAFE');
  assert.doesNotMatch(dead.reason, /referenced by name as a string/);
  assert.equal(dead.evidence.coverageCorroborated, true);
  const executed = result.findings.find((f) => f.symbol === 'executedPrivate');
  assert.equal(executed.grade, 'REVIEW');
  assert.match(executed.reason, /coverage records show this function was executed/);
});
