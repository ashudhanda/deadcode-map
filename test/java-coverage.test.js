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
  // Records also carry class + descriptor (batch 129).
  assert.deepEqual(entry.functions.get('3:constructor'), { name: 'constructor', line: 3, hits: 1, arity: 0, className: 'com/example/Worker', desc: '()V' });
  assert.deepEqual(entry.functions.get('8:executedPrivate'), { name: 'executedPrivate', line: 8, hits: 1, arity: 0, className: 'com/example/Worker', desc: '()I' });
  assert.deepEqual(entry.functions.get('13:deadPrivate'), { name: 'deadPrivate', line: 13, hits: 0, arity: 0, className: 'com/example/Worker', desc: '()I' });
  // Inner-class methods merge into the outer sourcefile; descriptor
  // arity counts primitives, object types, and arrays.
  assert.deepEqual(entry.functions.get('9:innerRun'), { name: 'innerRun', line: 9, hits: 1, arity: 3, className: 'com/example/Worker$Inner', desc: '(ILjava/lang/String;[I)V' });
  // <clinit> names no definition and is not recorded. A method
  // without a line (Kover's shape, batch 123) is recorded line-less,
  // keyed by class + name + full descriptor.
  for (const rec of entry.functions.values()) {
    assert.notEqual(rec.name, '<clinit>');
  }
  assert.deepEqual(entry.functions.get('~com/example/Worker:noLine:()V'), {
    name: 'noLine', line: null, hits: 1, arity: 0, className: 'com/example/Worker', desc: '()V',
  });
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
  // Records carry the descriptor too (batch 129): same-arity
  // overloads separate by descriptor parameter types.
  assert.deepEqual(entry.functions.get('9:executedPrivate'), { name: 'executedPrivate', line: 9, hits: 4, arity: 0, desc: '()I' });
  assert.deepEqual(entry.functions.get('3:constructor'), { name: 'constructor', line: 3, hits: 1, arity: 0, desc: '()V' });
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

// ---- Batch 123: Kover XML (measured 2026-12-18,
// hidden_files/kover-measure-2026-12-18/) ----
//
// Kover writes JaCoCo-shaped XML through the IntelliJ coverage
// engine, with two differences: <method> elements carry no `line`
// attribute and no METHOD counter. Before this batch,
// auto-discovery found no Kover report at any standard location
// (12 SAFE where the explicit path gave 9), and an explicit report
// parsed to 0 function records, so two executed one-line methods
// stayed SAFE with 100% coverage evidence. A root report.xml also
// string-mentioned every method it listed.

const KOVER_WORKER_JAVA = `package com.example;

public class Worker {
    private int bareField;

    private Worker() {
        bareField = 42;
    }

    private Worker(int seed) {
        bareField = seed;
    }

    public int run() {
        return bareField;
    }

    private int reflectiveMulti() {
        int x = 1;
        return x + 1;
    }

    private int reflectiveOneLine() { return 5; }

    private int deadMulti() {
        int y = 2;
        return y;
    }

    private int deadOneLine() { return 9; }

    private int process(int value) {
        return value * 2;
    }

    private int process(String text) {
        return text.length();
    }

    private int pick(int value) { return value; }

    private int pick(String text, int value) { return value; }
}
`;

// Line map for KOVER_WORKER_JAVA: ctor() body 8, ctor(int) body 12,
// reflectiveMulti 20-21, reflectiveOneLine 24, deadMulti 27-28,
// deadOneLine 31, process(int) 34, process(String) 38, pick(int)
// 41, pick(String,int) 43. Executed: ctor(), reflectiveMulti,
// reflectiveOneLine, process(int), pick(int). Shaped exactly like
// the IntelliJ writer's output: no method `line` attribute, method
// counters INSTRUCTION/BRANCH/LINE only.
function koverXml() {
  return `<?xml version="1.0" ?>
<report name="Intellij Coverage Report">
<package name="com/example">
<class name="com/example/Worker" sourcefilename="Worker.java">
<method name="&lt;init&gt;" desc="()V">
<counter type="INSTRUCTION" missed="0" covered="5"/>
<counter type="BRANCH" missed="0" covered="0"/>
<counter type="LINE" missed="0" covered="2"/>
</method>
<method name="&lt;init&gt;" desc="(I)V">
<counter type="INSTRUCTION" missed="5" covered="0"/>
<counter type="BRANCH" missed="0" covered="0"/>
<counter type="LINE" missed="2" covered="0"/>
</method>
<method name="run" desc="()I">
<counter type="INSTRUCTION" missed="0" covered="2"/>
<counter type="BRANCH" missed="0" covered="0"/>
<counter type="LINE" missed="0" covered="1"/>
</method>
<method name="reflectiveMulti" desc="()I">
<counter type="INSTRUCTION" missed="0" covered="5"/>
<counter type="BRANCH" missed="0" covered="0"/>
<counter type="LINE" missed="0" covered="2"/>
</method>
<method name="reflectiveOneLine" desc="()I">
<counter type="INSTRUCTION" missed="0" covered="1"/>
<counter type="BRANCH" missed="0" covered="0"/>
<counter type="LINE" missed="0" covered="1"/>
</method>
<method name="deadMulti" desc="()I">
<counter type="INSTRUCTION" missed="3" covered="0"/>
<counter type="BRANCH" missed="0" covered="0"/>
<counter type="LINE" missed="2" covered="0"/>
</method>
<method name="deadOneLine" desc="()I">
<counter type="INSTRUCTION" missed="1" covered="0"/>
<counter type="BRANCH" missed="0" covered="0"/>
<counter type="LINE" missed="1" covered="0"/>
</method>
<method name="process" desc="(I)I">
<counter type="INSTRUCTION" missed="0" covered="3"/>
<counter type="BRANCH" missed="0" covered="0"/>
<counter type="LINE" missed="0" covered="1"/>
</method>
<method name="process" desc="(Ljava/lang/String;)I">
<counter type="INSTRUCTION" missed="2" covered="0"/>
<counter type="BRANCH" missed="0" covered="0"/>
<counter type="LINE" missed="1" covered="0"/>
</method>
<method name="pick" desc="(I)I">
<counter type="INSTRUCTION" missed="0" covered="1"/>
<counter type="BRANCH" missed="0" covered="0"/>
<counter type="LINE" missed="0" covered="1"/>
</method>
<method name="pick" desc="(Ljava/lang/String;I)I">
<counter type="INSTRUCTION" missed="1" covered="0"/>
<counter type="BRANCH" missed="0" covered="0"/>
<counter type="LINE" missed="1" covered="0"/>
</method>
<method name="&lt;clinit&gt;" desc="()V">
<counter type="INSTRUCTION" missed="0" covered="2"/>
<counter type="BRANCH" missed="0" covered="0"/>
<counter type="LINE" missed="0" covered="1"/>
</method>
<counter type="INSTRUCTION" missed="12" covered="20"/>
<counter type="BRANCH" missed="0" covered="0"/>
<counter type="LINE" missed="7" covered="9"/>
<counter type="METHOD" missed="5" covered="7"/>
</class>
<sourcefile name="Worker.java">
<line nr="8" mi="0" ci="3" mb="0" cb="0"/>
<line nr="12" mi="3" ci="0" mb="0" cb="0"/>
<line nr="16" mi="0" ci="2" mb="0" cb="0"/>
<line nr="20" mi="0" ci="2" mb="0" cb="0"/>
<line nr="21" mi="0" ci="3" mb="0" cb="0"/>
<line nr="24" mi="0" ci="1" mb="0" cb="0"/>
<line nr="27" mi="2" ci="0" mb="0" cb="0"/>
<line nr="28" mi="1" ci="0" mb="0" cb="0"/>
<line nr="31" mi="1" ci="0" mb="0" cb="0"/>
<line nr="34" mi="0" ci="3" mb="0" cb="0"/>
<line nr="38" mi="2" ci="0" mb="0" cb="0"/>
<line nr="41" mi="0" ci="1" mb="0" cb="0"/>
<line nr="43" mi="1" ci="0" mb="0" cb="0"/>
<counter type="INSTRUCTION" missed="12" covered="20"/>
<counter type="BRANCH" missed="0" covered="0"/>
<counter type="LINE" missed="7" covered="9"/>
</sourcefile>
<counter type="INSTRUCTION" missed="12" covered="20"/>
<counter type="BRANCH" missed="0" covered="0"/>
<counter type="LINE" missed="7" covered="9"/>
<counter type="METHOD" missed="5" covered="7"/>
<counter type="CLASS" missed="0" covered="1"/>
</package>
<counter type="INSTRUCTION" missed="12" covered="20"/>
<counter type="BRANCH" missed="0" covered="0"/>
<counter type="LINE" missed="7" covered="9"/>
<counter type="METHOD" missed="5" covered="7"/>
<counter type="CLASS" missed="0" covered="1"/>
</report>
`;
}

function koverWorkerDir() {
  const dir = tmpDir();
  write(dir, 'src/main/java/com/example/Worker.java', KOVER_WORKER_JAVA);
  return dir;
}

test('java coverage: Kover XML parses line-less method records keyed by class + name + descriptor', () => {
  const dir = koverWorkerDir();
  write(dir, 'build/reports/kover/report.xml', koverXml());
  const cov = parseCoverage(dir);
  const worker = path.join(dir, 'src/main/java/com/example/Worker.java');
  const entry = cov.get(worker);
  assert.ok(entry, 'Kover report auto-discovered at build/reports/kover/report.xml');
  assert.equal(entry.source, 'kover');
  assert.deepEqual([...entry.coveredLines].sort((a, b) => a - b), [8, 16, 20, 21, 24, 34, 41]);
  // No `line` attribute and no METHOD counter: hits come from the
  // INSTRUCTION counter, records are line-less.
  assert.deepEqual(entry.functions.get('~com/example/Worker:reflectiveOneLine:()I'), {
    name: 'reflectiveOneLine', line: null, hits: 1, arity: 0, className: 'com/example/Worker', desc: '()I',
  });
  assert.deepEqual(entry.functions.get('~com/example/Worker:deadOneLine:()I'), {
    name: 'deadOneLine', line: null, hits: 0, arity: 0, className: 'com/example/Worker', desc: '()I',
  });
  // Same-arity overloads keep distinct records (full descriptor in
  // the key): keying by arity alone merged them and attributed the
  // executed one's hits to the dead one.
  assert.equal(entry.functions.get('~com/example/Worker:process:(I)I').hits, 1);
  assert.equal(entry.functions.get('~com/example/Worker:process:(Ljava/lang/String;)I').hits, 0);
  // Constructors are stored under the parser's name, told apart by
  // descriptor; <clinit> is not recorded.
  assert.equal(entry.functions.get('~com/example/Worker:constructor:()V').hits, 1);
  assert.equal(entry.functions.get('~com/example/Worker:constructor:(I)V').hits, 0);
  for (const rec of entry.functions.values()) assert.notEqual(rec.name, '<clinit>');
});

test('java coverage: line-less records match by (name, arity) uniqueness, never by guessing', () => {
  const dir = koverWorkerDir();
  write(dir, 'build/reports/kover/report.xml', koverXml());
  const cov = parseCoverage(dir);
  const worker = path.join(dir, 'src/main/java/com/example/Worker.java');
  // Unique (name, arity): exact identity for a one-line definition.
  assert.deepEqual(coverageForFunction(cov, worker, 'reflectiveOneLine', 24, 24, 0), { hits: 1, line: null, source: 'kover' });
  assert.deepEqual(coverageForFunction(cov, worker, 'deadOneLine', 31, 31, 0), { hits: 0, line: null, source: 'kover' });
  // Arity separates pick(int) from pick(String, int).
  assert.deepEqual(coverageForFunction(cov, worker, 'pick', 41, 41, 1), { hits: 1, line: null, source: 'kover' });
  assert.deepEqual(coverageForFunction(cov, worker, 'pick', 43, 43, 2), { hits: 0, line: null, source: 'kover' });
  // Same-arity overloads (process int vs String, both arity 1):
  // two records, ambiguous — null, so the body-line check decides.
  assert.equal(coverageForFunction(cov, worker, 'process', 33, 35, 1), null);
  assert.equal(coverageForFunction(cov, worker, 'process', 37, 39, 1), null);
  // Constructors by arity.
  assert.deepEqual(coverageForFunction(cov, worker, 'constructor', 7, 9, 0), { hits: 1, line: null, source: 'kover' });
  assert.deepEqual(coverageForFunction(cov, worker, 'constructor', 11, 13, 1), { hits: 0, line: null, source: 'kover' });
  // Corroboration reaches one-line definitions through the record.
  assert.equal(coverageCorroboratesDead(cov, worker, 'deadOneLine', 31, 31, 0), true);
  assert.equal(coverageCorroboratesDead(cov, worker, 'reflectiveOneLine', 24, 24, 0), false);
  // The bare field has no line and no record: no signal either way.
  assert.equal(coverageCorroboratesDead(cov, worker, 'bareField', 4, 4, undefined), false);
});

test('java coverage: the same (name, arity) in two classes of one file stays ambiguous', () => {
  const dir = koverWorkerDir();
  write(dir, 'build/reports/kover/report.xml', `<?xml version="1.0" ?>
<report name="Intellij Coverage Report">
<package name="com/example">
<class name="com/example/Worker" sourcefilename="Worker.java">
<method name="reflectiveOneLine" desc="()I"><counter type="INSTRUCTION" missed="0" covered="1"/></method>
</class>
<class name="com/example/Worker$Inner" sourcefilename="Worker.java">
<method name="reflectiveOneLine" desc="()I"><counter type="INSTRUCTION" missed="1" covered="0"/></method>
</class>
<sourcefile name="Worker.java">
<line nr="24" mi="0" ci="1" mb="0" cb="0"/>
</sourcefile>
</package>
</report>
`);
  const cov = parseCoverage(dir);
  const worker = path.join(dir, 'src/main/java/com/example/Worker.java');
  const entry = cov.get(worker);
  // Both records survive (class name in the key)…
  assert.equal(entry.functions.get('~com/example/Worker:reflectiveOneLine:()I').hits, 1);
  assert.equal(entry.functions.get('~com/example/Worker$Inner:reflectiveOneLine:()I').hits, 0);
  // …so identity is ambiguous and the body-line check decides.
  assert.equal(coverageForFunction(cov, worker, 'reflectiveOneLine', 24, 24, 0), null);
});

test('java coverage: a lined JaCoCo record wins over a line-less Kover record for the same method', () => {
  const dir = koverWorkerDir();
  write(dir, 'jacoco.xml', `<?xml version="1.0"?>
<report><package name="com/example">
<class name="com/example/Worker" sourcefilename="Worker.java">
<method name="reflectiveOneLine" desc="()I" line="24"><counter type="METHOD" missed="1" covered="0"/></method>
</class>
<sourcefile name="Worker.java"><line nr="24" mi="1" ci="0" mb="0" cb="0"/></sourcefile>
</package></report>
`);
  write(dir, 'build/reports/kover/report.xml', koverXml());
  const cov = parseCoverage(dir);
  const worker = path.join(dir, 'src/main/java/com/example/Worker.java');
  // Merged sources disagree on the label, and the lined identity
  // (hits 0) is the precise one — the line-less record (hits 1)
  // must not override it.
  assert.equal(cov.get(worker).source, 'merged');
  assert.deepEqual(coverageForFunction(cov, worker, 'reflectiveOneLine', 24, 24, 0), { hits: 0, line: 24, source: 'merged' });
});

test('java coverage: auto-discovery finds every standard Kover location', () => {
  const layouts = [
    'build/reports/kover/report.xml',
    'build/reports/kover/reportDebug.xml',
    'build/reports/kover/xml/report.xml',
    'target/site/kover/report.xml',
    'report.xml',
  ];
  for (const layout of layouts) {
    const dir = koverWorkerDir();
    write(dir, layout, koverXml());
    const entry = parseCoverage(dir).get(path.join(dir, 'src/main/java/com/example/Worker.java'));
    assert.ok(entry, layout);
    assert.equal(entry.source, 'kover', layout);
  }
  // Per-module: the report under a subproject's build directory.
  const mod = tmpDir();
  write(mod, 'app/src/main/java/com/example/Worker.java', KOVER_WORKER_JAVA);
  write(mod, 'app/build/reports/kover/report.xml', koverXml());
  const entry = parseCoverage(mod).get(path.join(mod, 'app/src/main/java/com/example/Worker.java'));
  assert.ok(entry, 'per-module Kover report');
  assert.equal(entry.source, 'kover');
});

test('java coverage: findModuleCoverageFiles lists Kover layouts and skips non-reports', () => {
  const dir = tmpDir();
  write(dir, 'mod-a/build/reports/kover/report.xml', koverXml());
  write(dir, 'mod-a/build/reports/kover/reportRelease.xml', koverXml());
  write(dir, 'mod-a/build/reports/kover/xml/report.xml', koverXml());
  write(dir, 'mod-b/target/site/kover/report.xml', koverXml());
  write(dir, 'mod-a/build/reports/kover/other.xml', koverXml());
  write(dir, 'mod-a/build/reports/kover/report.ic', 'not xml');
  write(dir, 'fixtures/x/build/reports/kover/report.xml', koverXml());
  write(dir, 'node_modules/x/build/reports/kover/report.xml', koverXml());
  const found = findModuleCoverageFiles(dir).map((f) => path.relative(dir, f).split(path.sep).join('/'));
  assert.deepEqual(found.sort(), [
    'mod-a/build/reports/kover/report.xml',
    'mod-a/build/reports/kover/reportRelease.xml',
    'mod-a/build/reports/kover/xml/report.xml',
    'mod-b/target/site/kover/report.xml',
  ]);
});

test('java coverage: a Kover directory input merges its variant reports', () => {
  const dir = koverWorkerDir();
  write(dir, 'build/reports/kover/report.xml', koverXml());
  write(dir, 'build/reports/kover/reportDebug.xml', koverXml());
  write(dir, 'build/reports/kover/other.xml', koverXml());
  const cov = parseCoverage(dir, 'build/reports/kover');
  const entry = cov.get(path.join(dir, 'src/main/java/com/example/Worker.java'));
  assert.ok(entry, 'report*.xml under a kover/ directory is collected');
  assert.equal(entry.source, 'kover');
  assert.equal(entry.functions.size, 11);
});

test('java coverage: Kover source label comes from the report name or a kover/ path', () => {
  // Custom title, canonical path: the path carries the signal.
  const byPath = koverWorkerDir();
  write(byPath, 'build/reports/kover/report.xml', koverXml().replace('Intellij Coverage Report', 'my-project'));
  assert.equal(parseCoverage(byPath).get(path.join(byPath, 'src/main/java/com/example/Worker.java')).source, 'kover');
  // Default title, copied to the root: the name carries the signal.
  const byName = koverWorkerDir();
  write(byName, 'report.xml', koverXml());
  assert.equal(parseCoverage(byName).get(path.join(byName, 'src/main/java/com/example/Worker.java')).source, 'kover');
  // A JaCoCo report keeps its label.
  const jacoco = workerDir();
  write(jacoco, 'jacoco.xml', jacocoXml());
  assert.equal(parseCoverage(jacoco).get(path.join(jacoco, 'src/main/java/com/example/Worker.java')).source, 'jacoco');
});

test('java coverage: a root Kover report.xml never string-mentions the methods it lists', () => {
  const dir = koverWorkerDir();
  write(dir, 'report.xml', koverXml());
  const result = scan(dir, { javaSafe: true });
  const bySymbol = new Map();
  for (const f of result.findings) {
    if (!bySymbol.has(f.symbol)) bySymbol.set(f.symbol, []);
    bySymbol.get(f.symbol).push(f);
  }
  // Dead methods stay SAFE (the report's own method names are not
  // string references), corroborated where coverage shows 0%.
  for (const name of ['deadMulti', 'deadOneLine']) {
    const f = bySymbol.get(name)[0];
    assert.equal(f.grade, 'SAFE', name);
    assert.doesNotMatch(f.reason, /referenced by name as a string/);
    assert.equal(f.evidence.coverageCorroborated, true, name);
  }
  // Executed one-liners demote through their line-less records —
  // the false SAFE this batch closes.
  for (const name of ['reflectiveOneLine', 'reflectiveMulti']) {
    const f = bySymbol.get(name)[0];
    assert.equal(f.grade, 'REVIEW', name);
    assert.match(f.reason, /coverage records show this function was executed/);
  }
  // Same-arity overloads separate by body lines: process(int)
  // executed, process(String) dead and corroborated.
  const processes = bySymbol.get('process');
  assert.deepEqual(processes.map((f) => f.grade).sort(), ['REVIEW', 'SAFE']);
  assert.equal(processes.find((f) => f.grade === 'SAFE').evidence.coverageCorroborated, true);
  // Arity separates pick(int) from pick(String, int) by record.
  const picks = bySymbol.get('pick');
  assert.deepEqual(picks.map((f) => f.grade).sort(), ['REVIEW', 'SAFE']);
  assert.match(picks.find((f) => f.grade === 'REVIEW').reason, /coverage records show this function was executed/);
  assert.equal(picks.find((f) => f.grade === 'SAFE').evidence.coverageCorroborated, true);
  // The reflectively-constructed private constructor demotes; the
  // dead one corroborates. bareField is read by run(), so it has
  // no finding at all (the uncorroborated bare-field case is the
  // fixture's, below).
  const ctors = bySymbol.get('constructor');
  assert.deepEqual(ctors.map((f) => f.grade).sort(), ['REVIEW', 'SAFE']);
  assert.equal(bySymbol.has('bareField'), false);
});

test('java coverage: a renamed Kover-shaped XML is excluded from the string index by content', () => {
  const dir = koverWorkerDir();
  write(dir, 'my-coverage-output.xml', koverXml());
  const result = scan(dir, { javaSafe: true, coveragePath: 'my-coverage-output.xml' });
  const dead = result.findings.find((f) => f.symbol === 'deadOneLine');
  assert.equal(dead.grade, 'SAFE');
  assert.doesNotMatch(dead.reason, /referenced by name as a string/);
  assert.equal(dead.evidence.coverageCorroborated, true);
});

test('java coverage: Kover end-to-end on the java-kover fixture', () => {
  const fixture = path.join(__dirname, '..', 'fixtures', 'java-kover');
  const result = scan(fixture, { javaSafe: true });
  // Batch 126's JVM cross-file credit proves Main's construction
  // of Worker and its run() call, so the Worker class and run
  // carry no finding (−2 REVIEW vs batch 125). Batch 130: Main's
  // `args` parameter is part of the launcher contract and no
  // longer grades (−1 REVIEW).
  assert.equal(result.findings.length, 16);
  const byGrade = {};
  for (const f of result.findings) byGrade[f.grade] = (byGrade[f.grade] || 0) + 1;
  assert.deepEqual(byGrade, { REVIEW: 6, SAFE: 7, KEEP: 3 });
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
  // The fixture report is a real IntelliJ-engine report (generated
  // 2026-12-18 by running the fixture's Main under the coverage
  // agent): executed members demote, dead members corroborate.
  for (const name of ['reflectiveMulti', 'reflectiveOneLine']) {
    const f = one(name);
    assert.equal(f.grade, 'REVIEW', name);
    assert.match(f.reason, /coverage records show this function was executed/);
    assert.equal(f.evidence.coverageSource, 'kover', name);
  }
  for (const name of ['deadMulti', 'deadOneLine']) {
    const f = one(name);
    assert.equal(f.grade, 'SAFE', name);
    assert.equal(f.evidence.coverageCorroborated, true, name);
  }
  assert.deepEqual(bySymbol.get('process').map((f) => f.grade).sort(), ['REVIEW', 'SAFE']);
  // Batch 129: same-arity overloads separate by descriptor
  // parameter types, so process(int) demotes through its
  // function record (batch 123 fell back to body lines) and
  // process(String) corroborates through its own 0-hit record.
  const processInt = bySymbol.get('process').find((f) => f.grade === 'REVIEW');
  assert.match(processInt.reason, /coverage records show this function was executed/);
  const processString = bySymbol.get('process').find((f) => f.grade === 'SAFE');
  assert.equal(processString.evidence.coverageCorroborated, true);
  assert.deepEqual(bySymbol.get('pick').map((f) => f.grade).sort(), ['REVIEW', 'SAFE']);
  assert.deepEqual(bySymbol.get('constructor').map((f) => f.grade).sort(), ['REVIEW', 'SAFE']);
  assert.equal(one('bareField').evidence.coverageCorroborated, undefined);
  // Without coverage the executed members are SAFE: the demotion
  // above is coverage doing the work, not static analysis.
  const bareResult = scan(fixture, { javaSafe: true, noCoverage: true });
  assert.equal(bareResult.findings.find((f) => f.symbol === 'reflectiveOneLine').grade, 'SAFE');
});

test('java coverage: a relative scan root still auto-discovers coverage', () => {
  const dir = koverWorkerDir();
  write(dir, 'build/reports/kover/report.xml', koverXml());
  const rel = path.relative(process.cwd(), dir);
  const entry = parseCoverage(rel).get(path.join(dir, 'src/main/java/com/example/Worker.java'));
  assert.ok(entry, 'relative root resolves auto-discovered reports once, not twice');
  assert.equal(entry.source, 'kover');
});
