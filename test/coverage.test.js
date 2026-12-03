'use strict';

/**
 * Coverage evidence tests: Cobertura XML + lcov parsing, merging
 * several runs into one signal (union of covered lines per file),
 * and the grade rule — coverage can only demote a would-be SAFE
 * finding to REVIEW, never promote one to SAFE. The demotion uses
 * body lines only: a `def` / `function` line executes when its module
 * is imported, so counting it would demote every function in an
 * imported module.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('node:child_process');
const { scan } = require('../src/index');
const {
  parseCoverageXml, parseLcov, parseCoverage, mergeCoverage,
  coverageForSymbol, coverageForSymbolBody, coverageForFunction,
  coverageCorroboratesDead,
} = require('../src/coverage');

const ROOT = path.join(__dirname, '..');
const CLI_BIN = path.join(ROOT, 'bin', 'deadcode-map.js');

function write(dir, rel, content) {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

// A tiny app: live_fn is imported and called by main.py; _dead is a
// private function nobody calls. Line numbers matter — see the tests.
const APP_PY = 'def live_fn():\n    return 1\n\n\ndef _dead():\n    x = 1\n    return x\n';
const MAIN_PY = 'from app import live_fn\n\nlive_fn()\n';

function appDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-cov-'));
  write(dir, 'app.py', APP_PY);
  write(dir, 'main.py', MAIN_PY);
  return dir;
}

function coberturaXml({ deadBodyHits }) {
  // _dead spans lines 5-7 (def line 5, body lines 6-7). The def line is
  // always hit: importing the module executes it.
  return `<?xml version="1.0" ?>
<coverage><packages><package name=""><classes>
<class name="app" filename="app.py" line-rate="0.5"><lines>
<line number="1" hits="1"/>
<line number="2" hits="1"/>
<line number="5" hits="1"/>
<line number="6" hits="${deadBodyHits ? 1 : 0}"/>
<line number="7" hits="0"/>
</lines></class>
</classes></package></packages></coverage>
`;
}

function lcovInfo({ deadBodyHits }) {
  return `TN:
SF:app.py
DA:1,1
DA:2,1
DA:5,1
DA:6,${deadBodyHits ? 1 : 0}
DA:7,0
end_of_record
`;
}

function bySymbol(findings, file, symbol) {
  return findings.find((f) => f.file.endsWith(file) && f.symbol === symbol);
}

// Cobertura for app.py where exactly the given lines are hit.
function coberturaBodyLines(hitLines) {
  const line = (n) => `<line number="${n}" hits="${hitLines.includes(n) ? 1 : 0}"/>`;
  return `<?xml version="1.0" ?>
<coverage><packages><package name=""><classes>
<class name="app" filename="app.py" line-rate="0.5"><lines>
${[1, 2, 5, 6, 7].map(line).join('\n')}
</lines></class>
</classes></package></packages></coverage>
`;
}

// Two live modules, each with one dead private function, both
// imported by main.py — the same shape as appDir, doubled, so each
// run can cover a different dead symbol.
function twoFileApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-cov-merge-'));
  const mod = (live, dead) => `def ${live}():\n    return 1\n\n\ndef ${dead}():\n    x = 1\n    return x\n`;
  write(dir, 'a.py', mod('live_a', '_dead_a'));
  write(dir, 'b.py', mod('live_b', '_dead_b'));
  write(dir, 'main.py', 'from a import live_a\nfrom b import live_b\n\nlive_a()\nlive_b()\n');
  return dir;
}

function coberturaTwoFile({ aBodyHit, bBodyHit }) {
  const cls = (name, filename, bodyHit) => `<class name="${name}" filename="${filename}" line-rate="0.5"><lines>
<line number="1" hits="1"/>
<line number="2" hits="1"/>
<line number="5" hits="1"/>
<line number="6" hits="${bodyHit ? 1 : 0}"/>
<line number="7" hits="0"/>
</lines></class>`;
  return `<?xml version="1.0" ?>
<coverage><packages><package name=""><classes>
${cls('a', 'a.py', aBodyHit)}
${cls('b', 'b.py', bBodyHit)}
</classes></package></packages></coverage>
`;
}

function lcovTwoFile({ aBodyHit, bBodyHit }) {
  const rec = (file, bodyHit) => `SF:${file}\nDA:1,1\nDA:2,1\nDA:5,1\nDA:6,${bodyHit ? 1 : 0}\nDA:7,0\nend_of_record\n`;
  return `TN:\n${rec('a.py', aBodyHit)}${rec('b.py', bBodyHit)}`;
}

// --- merging ---

test('coverage: mergeCoverage unions covered lines and totals per file', () => {
  // Both runs are parsed against the same root, as a real scan does —
  // the per-file keys are absolute paths under that root.
  const dir = appDir();
  write(dir, 'covA.xml', coberturaBodyLines([1, 2, 5, 6]));
  write(dir, 'covB.xml', coberturaBodyLines([1, 2, 5, 7]));
  write(dir, 'runC.info', 'TN:\nSF:app.py\nDA:1,1\nDA:2,1\nDA:5,1\nDA:6,0\nDA:7,1\nend_of_record\n');
  const app = path.join(dir, 'app.py');
  const mapA = parseCoverageXml(dir, 'covA.xml');
  const mapB = parseCoverageXml(dir, 'covB.xml');
  const merged = mergeCoverage([mapA, mapB]);
  const entry = merged.get(app);
  // Run A covers body line 6, run B covers body line 7: neither alone
  // covers the whole body, the union covers all of it.
  assert.deepEqual([...entry.coveredLines].sort((a, b) => a - b), [1, 2, 5, 6, 7]);
  assert.equal(entry.linesTotal, 5);
  assert.equal(entry.linesCovered, 5);
  assert.equal(entry.pct, 100);
  assert.equal(entry.source, 'cobertura', 'one shared source is kept');
  assert.deepEqual(coverageForSymbolBody(merged, app, 5, 7),
    { pct: 100, linesTotal: 2, linesCovered: 2, source: 'cobertura' });
  assert.equal(coverageForSymbolBody(mapA, app, 5, 7).pct, 50);
  assert.equal(coverageForSymbolBody(mapB, app, 5, 7).pct, 50);
  // Mixed formats merge with source 'merged'.
  const mixed = mergeCoverage([mapA, parseLcov(dir, 'runC.info')]);
  assert.equal(mixed.get(app).source, 'merged');
  assert.equal(mixed.get(app).pct, 100);
  // Merging is idempotent and skips null / empty inputs.
  assert.equal(mergeCoverage([mapA, mapA]).get(app).pct, 80);
  assert.equal(mergeCoverage([null, mapA]).get(app).pct, 80);
  assert.equal(mergeCoverage([]), null);
  assert.equal(mergeCoverage([null]), null);
  // Hand-built maps without allLines fall back to the largest total.
  const handA = new Map([['f.js', { linesTotal: 5, linesCovered: 1, pct: 20, coveredLines: new Set([6]), source: 'lcov' }]]);
  const handB = new Map([['f.js', { linesTotal: 5, linesCovered: 1, pct: 20, coveredLines: new Set([7]), source: 'lcov' }]]);
  const hand = mergeCoverage([handA, handB]).get('f.js');
  assert.equal(hand.linesTotal, 5);
  assert.equal(hand.linesCovered, 2);
  assert.equal(hand.pct, 40);
});

test('coverage: merging a directory of runs demotes what neither run alone demotes', () => {
  const dir = twoFileApp();
  const run1 = write(dir, 'cov/coverage-unit.xml', coberturaTwoFile({ aBodyHit: true, bBodyHit: false }));
  const run2 = write(dir, 'cov/lcov-e2e.info', lcovTwoFile({ aBodyHit: false, bBodyHit: true }));
  // Each run alone rescues only its own file's dead symbol.
  assert.equal(bySymbol(scan(dir, { coveragePath: run1 }).findings, 'a.py', '_dead_a').grade, 'REVIEW');
  assert.equal(bySymbol(scan(dir, { coveragePath: run1 }).findings, 'b.py', '_dead_b').grade, 'SAFE');
  assert.equal(bySymbol(scan(dir, { coveragePath: run2 }).findings, 'a.py', '_dead_a').grade, 'SAFE');
  assert.equal(bySymbol(scan(dir, { coveragePath: run2 }).findings, 'b.py', '_dead_b').grade, 'REVIEW');
  // The merged directory rescues both — and records the mixed source.
  const merged = scan(dir, { coveragePath: 'cov' }).findings;
  assert.equal(bySymbol(merged, 'a.py', '_dead_a').grade, 'REVIEW');
  assert.equal(bySymbol(merged, 'b.py', '_dead_b').grade, 'REVIEW');
  assert.equal(bySymbol(merged, 'a.py', '_dead_a').evidence.coverageSource, 'merged');
  assert.equal(bySymbol(merged, 'b.py', '_dead_b').evidence.coverageSource, 'merged');
});

test('coverage: parseCoverage merges a list of files and skips missing/empty inputs', () => {
  const dir = twoFileApp();
  const run1 = write(dir, 'run1.xml', coberturaTwoFile({ aBodyHit: true, bBodyHit: false }));
  const run2 = write(dir, 'run2.info', lcovTwoFile({ aBodyHit: false, bBodyHit: true }));
  const merged = scan(dir, { coveragePath: [run1, run2] }).findings;
  assert.equal(bySymbol(merged, 'a.py', '_dead_a').grade, 'REVIEW');
  assert.equal(bySymbol(merged, 'b.py', '_dead_b').grade, 'REVIEW');
  // A missing first input is skipped, not fatal: the result is exactly
  // the remaining run's signal.
  const withMissing = scan(dir, { coveragePath: [path.join(dir, 'nope.xml'), run1] }).findings;
  assert.equal(bySymbol(withMissing, 'a.py', '_dead_a').grade, 'REVIEW');
  assert.equal(bySymbol(withMissing, 'b.py', '_dead_b').grade, 'SAFE');
  // Only missing inputs, or an empty list, mean no coverage at all.
  const none = scan(dir, { coveragePath: [path.join(dir, 'nope.xml')] }).findings;
  assert.equal(bySymbol(none, 'a.py', '_dead_a').grade, 'SAFE');
  assert.equal(bySymbol(none, 'b.py', '_dead_b').grade, 'SAFE');
  const empty = scan(dir, { coveragePath: [] }).findings;
  assert.equal(bySymbol(empty, 'a.py', '_dead_a').grade, 'SAFE');
  assert.equal(parseCoverage(dir, []), null);
  assert.equal(parseCoverage(dir, ['missing.xml']), null);
});

test('coverage: a directory with one report behaves like that report; an empty directory is no coverage', () => {
  const dir = appDir();
  write(dir, 'cov/coverage.xml', coberturaXml({ deadBodyHits: true }));
  const single = parseCoverage(dir, 'cov/coverage.xml');
  const viaDir = parseCoverage(dir, 'cov');
  const key = path.join(dir, 'app.py');
  assert.deepEqual([...viaDir.get(key).coveredLines].sort((a, b) => a - b),
    [...single.get(key).coveredLines].sort((a, b) => a - b));
  assert.equal(viaDir.get(key).pct, single.get(key).pct);
  assert.equal(viaDir.get(key).source, 'cobertura', 'a lone report keeps its own source, not merged');
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-cov-emptydir-'));
  fs.mkdirSync(path.join(emptyDir, 'cov'));
  assert.equal(parseCoverage(emptyDir, 'cov'), null);
  assert.equal(parseCoverage(dir, 'missing-dir'), null);
});

test('coverage: a bad or empty report inside a merged directory is skipped', () => {
  const dir = appDir();
  write(dir, 'cov/coverage.xml', coberturaXml({ deadBodyHits: true }));
  write(dir, 'cov/coverage-bad.xml', '<coverage><this is not valid');
  write(dir, 'cov/lcov-empty.info', '');
  write(dir, 'cov/notes.txt', 'not a report');
  const cov = parseCoverage(dir, 'cov');
  const app = cov.get(path.join(dir, 'app.py'));
  assert.equal(app.source, 'cobertura');
  assert.equal(app.pct, 80);
  assert.deepEqual([...app.coveredLines].sort((a, b) => a - b), [1, 2, 5, 6]);
  assert.equal(bySymbol(scan(dir, { coveragePath: 'cov' }).findings, 'app.py', '_dead').grade, 'REVIEW');
});

// --- parsers ---

test('coverage: Cobertura XML parses to per-file line coverage', () => {
  const dir = appDir();
  write(dir, 'coverage.xml', coberturaXml({ deadBodyHits: true }));
  const cov = parseCoverageXml(dir);
  assert.ok(cov, 'coverage map expected');
  const app = cov.get(path.join(dir, 'app.py'));
  assert.equal(app.source, 'cobertura');
  assert.equal(app.linesTotal, 5);
  assert.equal(app.linesCovered, 4);
  assert.equal(app.pct, 80);
  assert.deepEqual([...app.coveredLines].sort((a, b) => a - b), [1, 2, 5, 6]);
  assert.equal(parseCoverageXml(fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-cov-none-'))), null);
});

test('coverage: lcov parses DA lines, checksums, and repeated SF blocks', () => {
  const dir = appDir();
  write(dir, 'lcov.info', `${lcovInfo({ deadBodyHits: true })}TN:
SF:app.py
DA:1,1
DA:2,0
end_of_record
`);
  const cov = parseLcov(dir);
  assert.ok(cov, 'coverage map expected');
  const app = cov.get(path.join(dir, 'app.py'));
  assert.equal(app.source, 'lcov');
  // The second SF block for the same file overwrites the first.
  assert.equal(app.linesTotal, 2);
  assert.equal(app.linesCovered, 1);
  assert.equal(app.pct, 50);
  // A DA line with a checksum third field parses the same way.
  const dir2 = appDir();
  write(dir2, 'lcov.info', 'TN:\nSF:app.py\nDA:6,3,abc123\nend_of_record\n');
  assert.equal(parseLcov(dir2).get(path.join(dir2, 'app.py')).linesCovered, 1);
});

test('coverage: parseCoverage merges auto-discovered reports, explicit path wins, unknown extensions are sniffed', () => {
  const dir = appDir();
  write(dir, 'coverage.xml', coberturaXml({ deadBodyHits: true }));
  write(dir, 'lcov.info', lcovInfo({ deadBodyHits: false }));
  // Both auto-discovered reports are read, not first-wins: the XML
  // covers line 6 and the lcov does not, so the union covers it and
  // the merged source is recorded.
  const merged = parseCoverage(dir).get(path.join(dir, 'app.py'));
  assert.equal(merged.source, 'merged');
  assert.deepEqual([...merged.coveredLines].sort((a, b) => a - b), [1, 2, 5, 6]);
  assert.equal(merged.pct, 80);
  assert.equal(parseCoverage(dir, 'lcov.info').get(path.join(dir, 'app.py')).source, 'lcov');
  // A coverage file with an unknown extension is sniffed by content.
  write(dir, 'cov.txt', lcovInfo({ deadBodyHits: true }));
  assert.equal(parseCoverage(dir, 'cov.txt').get(path.join(dir, 'app.py')).source, 'lcov');
  assert.equal(parseCoverage(dir, 'missing.info'), null);
});

test('coverage: auto-discovery merges all four standard locations', () => {
  const dir = twoFileApp();
  // Each location covers a different line, so the union proves all
  // four files were read: root XML covers a.py line 6, coverage/
  // XML covers b.py line 6, root lcov covers a.py line 7 only,
  // coverage/ lcov covers b.py line 7 only.
  write(dir, 'coverage.xml', coberturaTwoFile({ aBodyHit: true, bBodyHit: false }));
  write(dir, 'coverage/coverage.xml', coberturaTwoFile({ aBodyHit: false, bBodyHit: true }));
  const lcovOneLine = (file, line) => `TN:\nSF:${file}\nDA:${line},1\nend_of_record\n`;
  write(dir, 'lcov.info', lcovOneLine('a.py', 7));
  write(dir, 'coverage/lcov.info', lcovOneLine('b.py', 7));
  const merged = parseCoverage(dir);
  const a = merged.get(path.join(dir, 'a.py'));
  const b = merged.get(path.join(dir, 'b.py'));
  assert.deepEqual([...a.coveredLines].sort((x, y) => x - y), [1, 2, 5, 6, 7]);
  assert.deepEqual([...b.coveredLines].sort((x, y) => x - y), [1, 2, 5, 6, 7]);
  assert.equal(a.source, 'merged');
  assert.equal(b.source, 'merged');
});

test('coverage: a lone auto-discovered report keeps its own source', () => {
  const dir = appDir();
  write(dir, 'coverage/lcov.info', lcovInfo({ deadBodyHits: true }));
  const cov = parseCoverage(dir);
  assert.equal(cov.get(path.join(dir, 'app.py')).source, 'lcov');
  assert.deepEqual([...cov.get(path.join(dir, 'app.py')).coveredLines].sort((a, b) => a - b), [1, 2, 5, 6]);
});

test('coverage: auto-discovery merges unit + e2e runs end to end, with no --coverage flag', () => {
  const dir = twoFileApp();
  // One report per file, like a unit run (XML) and an e2e run
  // (lcov) in the same repo — neither alone rescues both symbols.
  write(dir, 'coverage.xml', `<?xml version="1.0" ?>
<coverage><packages><package name=""><classes>
<class name="a" filename="a.py" line-rate="0.5"><lines>
<line number="1" hits="1"/>
<line number="2" hits="1"/>
<line number="5" hits="1"/>
<line number="6" hits="1"/>
<line number="7" hits="0"/>
</lines></class>
</classes></package></packages></coverage>
`);
  write(dir, 'lcov.info', `TN:
SF:b.py
DA:1,1
DA:2,1
DA:5,1
DA:6,1
DA:7,0
end_of_record
`);
  const findings = scan(dir).findings;
  assert.equal(bySymbol(findings, 'a.py', '_dead_a').grade, 'REVIEW');
  assert.equal(bySymbol(findings, 'b.py', '_dead_b').grade, 'REVIEW');
  // Each file's evidence still names the run that actually covered
  // it — the merge is per file, not a blanket 'merged' stamp.
  assert.equal(bySymbol(findings, 'a.py', '_dead_a').evidence.coverageSource, 'cobertura');
  assert.equal(bySymbol(findings, 'b.py', '_dead_b').evidence.coverageSource, 'lcov');
});

test('coverage: lcov FN/FNDA records parse to per-function hits', () => {
  const dir = appDir();
  write(dir, 'lcov.info', `TN:
SF:app.py
FN:1,live_fn
FNDA:2,live_fn
FN:1,helper
FNDA:3,helper
FN:5,helper
FNDA:0,helper
FN:5,_dead
FNDA:0,_dead
FNDA:9,ghost
FN:6,orphan
DA:1,1
DA:2,1
DA:5,1
DA:6,0
DA:7,0
end_of_record
`);
  const cov = parseLcov(dir);
  const app = cov.get(path.join(dir, 'app.py'));
  assert.equal(app.source, 'lcov');
  // Same-name functions pair in order: the first helper (line 1) gets
  // 3 hits, the second (line 5) gets 0 — each keeps its own count.
  assert.deepEqual(app.functions.get('1:live_fn'), { name: 'live_fn', line: 1, hits: 2 });
  assert.deepEqual(app.functions.get('1:helper'), { name: 'helper', line: 1, hits: 3 });
  assert.deepEqual(app.functions.get('5:helper'), { name: 'helper', line: 5, hits: 0 });
  assert.deepEqual(app.functions.get('5:_dead'), { name: '_dead', line: 5, hits: 0 });
  // An FNDA with no matching FN, and an FN with no FNDA, carry no
  // usable identity and are dropped — never a hit count of 0 by fiat.
  assert.equal(app.functions.get('5:ghost'), undefined);
  assert.equal(app.functions.get('6:orphan'), undefined);
  assert.equal(app.functions.size, 4);
});

test('coverage: Cobertura <method> records parse, and method lines are not double-counted', () => {
  const dir = appDir();
  // Real Cobertura output lists each line twice — once inside its
  // method, once at class level. linesTotal must count each line
  // once (5), not twice (10).
  write(dir, 'coverage.xml', `<?xml version="1.0" ?>
<coverage><packages><package name=""><classes>
<class name="app" filename="app.py" line-rate="0.5"><methods>
<method name="live_fn" signature="live_fn()" line-rate="1"><lines>
<line number="1" hits="1"/>
<line number="2" hits="1"/>
</lines></method>
<method name="_dead" signature="_dead()" line-rate="0"><lines>
<line number="5" hits="0"/>
<line number="6" hits="0"/>
<line number="7" hits="0"/>
</lines></method>
</methods><lines>
<line number="1" hits="1"/>
<line number="2" hits="1"/>
<line number="5" hits="1"/>
<line number="6" hits="0"/>
<line number="7" hits="0"/>
</lines></class>
</classes></package></packages></coverage>
`);
  const cov = parseCoverageXml(dir);
  const app = cov.get(path.join(dir, 'app.py'));
  assert.equal(app.source, 'cobertura');
  assert.equal(app.linesTotal, 5);
  assert.equal(app.linesCovered, 3);
  assert.equal(app.pct, 60);
  assert.deepEqual(app.functions.get('1:live_fn'), { name: 'live_fn', line: 1, hits: 2 });
  assert.deepEqual(app.functions.get('5:_dead'), { name: '_dead', line: 5, hits: 0 });
  assert.equal(app.functions.size, 2);
  // A method with no lines carries no identity.
  const dir2 = appDir();
  write(dir2, 'coverage.xml', `<?xml version="1.0" ?>
<coverage><packages><package name=""><classes>
<class name="app" filename="app.py" line-rate="0.5"><methods>
<method name="_dead" signature="_dead()" line-rate="0"><lines>
</lines></method>
</methods><lines>
<line number="5" hits="1"/>
</lines></class>
</classes></package></packages></coverage>
`);
  assert.equal(parseCoverageXml(dir2).get(path.join(dir2, 'app.py')).functions.size, 0);
});

test('coverage: Cobertura method line attribute wins over the first reported line', () => {
  const dir = appDir();
  // JaCoCo-style producers state the method's first line in the
  // attribute; the <line> elements may start later (first
  // executable line). The attribute is the definition line.
  write(dir, 'coverage.xml', `<?xml version="1.0" ?>
<coverage><packages><package name=""><classes>
<class name="app" filename="app.py" line-rate="0.5"><methods>
<method name="_dead" signature="_dead()" line="5" line-rate="0"><lines>
<line number="6" hits="0"/>
<line number="7" hits="0"/>
</lines></method>
</methods><lines>
<line number="5" hits="1"/>
<line number="6" hits="0"/>
<line number="7" hits="0"/>
</lines></class>
</classes></package></packages></coverage>
`);
  const app = parseCoverageXml(dir).get(path.join(dir, 'app.py'));
  assert.deepEqual(app.functions.get('5:_dead'), { name: '_dead', line: 5, hits: 0 });
});

test('coverage: coverageForFunction matches by (name, line), with a bounded unique-name fallback', () => {
  const dir = appDir();
  write(dir, 'lcov.info', `TN:
SF:app.py
FN:1,live_fn
FNDA:2,live_fn
FN:1,helper
FNDA:3,helper
FN:5,helper
FNDA:0,helper
FN:5,_dead
FNDA:0,_dead
DA:1,1
end_of_record
`);
  const cov = parseLcov(dir);
  const app = path.join(dir, 'app.py');
  assert.deepEqual(coverageForFunction(cov, app, '_dead', 5, 7), { hits: 0, line: 5, source: 'lcov' });
  // Same name, two records, no exact line: ambiguous, no signal —
  // the caller falls back to the body-line check.
  assert.equal(coverageForFunction(cov, app, 'helper', 9, 10), null);
  // Exact line wins over the fallback even when the name is shared.
  assert.deepEqual(coverageForFunction(cov, app, 'helper', 1, 2), { hits: 3, line: 1, source: 'lcov' });
  // Unique name, line off by one (a producer numbering the first
  // body line): accepted, because it is the only record with that
  // name and its line falls inside the definition's range.
  assert.deepEqual(coverageForFunction(cov, app, 'live_fn', 2, 2), { hits: 2, line: 1, source: 'lcov' });
  // Unique name, line far outside the definition: not the same
  // function, no signal.
  assert.equal(coverageForFunction(cov, app, 'live_fn', 20, 22), null);
  assert.equal(coverageForFunction(cov, app, 'nope', 1, 2), null);
  assert.equal(coverageForFunction(cov, path.join(dir, 'missing.py'), '_dead', 5, 7), null);
  assert.equal(coverageForFunction(null, app, '_dead', 5, 7), null);
});

test('coverage: merging runs takes the max hits per function', () => {
  const dir = appDir();
  write(dir, 'runA.info', 'TN:\nSF:app.py\nFN:5,_dead\nFNDA:0,_dead\nDA:5,1\nDA:6,0\nend_of_record\n');
  write(dir, 'runB.info', 'TN:\nSF:app.py\nFN:5,_dead\nFNDA:4,_dead\nDA:5,1\nDA:6,1\nend_of_record\n');
  const merged = mergeCoverage([parseLcov(dir, 'runA.info'), parseLcov(dir, 'runB.info')]);
  const app = merged.get(path.join(dir, 'app.py'));
  assert.equal(app.functions.get('5:_dead').hits, 4);
  assert.equal(app.source, 'lcov');
  // Merging is idempotent for functions too, and a run without
  // function records does not erase the other run's.
  assert.equal(mergeCoverage([parseLcov(dir, 'runA.info'), parseLcov(dir, 'runA.info')]).get(path.join(dir, 'app.py')).functions.get('5:_dead').hits, 0);
  const noFn = new Map([[path.join(dir, 'app.py'), { linesTotal: 2, linesCovered: 1, pct: 50, coveredLines: new Set([5]), source: 'lcov' }]]);
  assert.equal(mergeCoverage([parseLcov(dir, 'runB.info'), noFn]).get(path.join(dir, 'app.py')).functions.get('5:_dead').hits, 4);
});

test('coverage: body-line coverage excludes the definition line', () => {
  const dir = appDir();
  write(dir, 'coverage.xml', coberturaXml({ deadBodyHits: false }));
  const cov = parseCoverage(dir);
  const app = path.join(dir, 'app.py');
  // _dead spans lines 5-7; the def line (5) is hit, the body (6-7) is not.
  assert.deepEqual(coverageForSymbol(cov, app, 5, 7), { pct: 33, linesTotal: 3, linesCovered: 1, source: 'cobertura' });
  assert.deepEqual(coverageForSymbolBody(cov, app, 5, 7), { pct: 0, linesTotal: 2, linesCovered: 0, source: 'cobertura' });
  // A one-line definition has no body lines: no signal, never a demotion.
  assert.equal(coverageForSymbolBody(cov, app, 1, 1), null);
  assert.equal(coverageForSymbolBody(cov, path.join(dir, 'nope.py'), 1, 5), null);
  assert.equal(coverageForSymbolBody(null, app, 1, 5), null);
});

// --- 0%-coverage corroboration (evidence only, never a grade change) ---

test('coverage: coverageCorroboratesDead reads the function record first, then the reported body lines', () => {
  // _one (line 1) and _outer (lines 4-8) have 0-hit records; _inner
  // (lines 6-7) ran twice, so its lines are covered.
  const dir = oneLineApp();
  write(dir, 'lcov.info', lcovFn({ oneHits: 0, outerHits: 0, innerHits: 2 }));
  const cov = parseLcov(dir);
  const app = path.join(dir, 'app.py');
  // A 0-hit record corroborates even a one-line definition, and the
  // record is authoritative: _outer is corroborated even though its
  // nested definition's lines are covered.
  assert.equal(coverageCorroboratesDead(cov, app, '_one', 1, 1), true);
  assert.equal(coverageCorroboratesDead(cov, app, '_outer', 4, 8), true);
  // A record with hits means the function ran: no corroboration.
  assert.equal(coverageCorroboratesDead(cov, app, '_inner', 6, 7), false);
  // No coverage, no file in the report, no such function: no signal.
  assert.equal(coverageCorroboratesDead(null, app, '_one', 1, 1), false);
  assert.equal(coverageCorroboratesDead(cov, path.join(dir, 'nope.py'), '_one', 1, 1), false);
  assert.equal(coverageCorroboratesDead(cov, app, 'nope', 1, 1), false);
  // The same shape in Cobertura.
  const dir2 = oneLineApp();
  write(dir2, 'coverage.xml', coberturaFn({ oneHits: 0, outerHits: 0, innerHits: 2 }));
  const cov2 = parseCoverageXml(dir2);
  const app2 = path.join(dir2, 'app.py');
  assert.equal(coverageCorroboratesDead(cov2, app2, '_one', 1, 1), true);
  assert.equal(coverageCorroboratesDead(cov2, app2, '_outer', 4, 8), true);
  assert.equal(coverageCorroboratesDead(cov2, app2, '_inner', 6, 7), false);
  // A record with hits never corroborates, even for the one-liner.
  const dir3 = oneLineApp();
  write(dir3, 'lcov.info', lcovFn({ oneHits: 3, outerHits: 0, innerHits: 0 }));
  const cov3 = parseLcov(dir3);
  assert.equal(coverageCorroboratesDead(cov3, path.join(dir3, 'app.py'), '_one', 1, 1), false);
});

test('coverage: coverageCorroboratesDead needs reported body lines — absence is not a signal', () => {
  const dir = appDir();
  // No function records at all: only the body-line check applies.
  write(dir, 'lcov.info', lcovInfo({ deadBodyHits: false }));
  const cov = parseLcov(dir);
  const app = path.join(dir, 'app.py');
  // _dead body lines 6-7 are reported and 0-hit: corroborated.
  assert.equal(coverageCorroboratesDead(cov, app, '_dead', 5, 7), true);
  // A one-line definition has no body lines and no record: no signal.
  assert.equal(coverageCorroboratesDead(cov, app, 'live_fn', 1, 2), false);
  // The same file, but the report lists only the def line — the body
  // lines were never instrumented, so 0% would be a claim about
  // absence, not about execution.
  const dir2 = appDir();
  write(dir2, 'lcov.info', 'TN:\nSF:app.py\nDA:1,1\nDA:2,1\nDA:5,1\nend_of_record\n');
  assert.equal(coverageCorroboratesDead(parseLcov(dir2), path.join(dir2, 'app.py'), '_dead', 5, 7), false);
  // A hand-built map without allLines cannot prove the body was
  // reported either: no corroboration.
  const hand = new Map([[app, { linesTotal: 2, linesCovered: 0, pct: 0, coveredLines: new Set(), source: 'lcov' }]]);
  assert.equal(coverageCorroboratesDead(hand, app, '_dead', 5, 7), false);
  // Merged runs take the max hits: 0 + 0 corroborates, 0 + 4 does not.
  const dir3 = appDir();
  write(dir3, 'runA.info', 'TN:\nSF:app.py\nFN:5,_dead\nFNDA:0,_dead\nDA:5,1\nDA:6,0\nend_of_record\n');
  write(dir3, 'runB.info', 'TN:\nSF:app.py\nFN:5,_dead\nFNDA:4,_dead\nDA:5,1\nDA:6,1\nend_of_record\n');
  const mergedZero = mergeCoverage([parseLcov(dir3, 'runA.info'), parseLcov(dir3, 'runA.info')]);
  assert.equal(coverageCorroboratesDead(mergedZero, path.join(dir3, 'app.py'), '_dead', 5, 7), true);
  const mergedRan = mergeCoverage([parseLcov(dir3, 'runA.info'), parseLcov(dir3, 'runB.info')]);
  assert.equal(coverageCorroboratesDead(mergedRan, path.join(dir3, 'app.py'), '_dead', 5, 7), false);
});

// --- grade rule ---

test('coverage: covered body lines demote SAFE to REVIEW (Cobertura + lcov)', () => {
  for (const [name, content] of [['coverage.xml', coberturaXml({ deadBodyHits: true })], ['lcov.info', lcovInfo({ deadBodyHits: true })]]) {
    const dir = appDir();
    write(dir, name, content);
    const f = scan(dir, {}).findings;
    const dead = bySymbol(f, 'app.py', '_dead');
    assert.equal(dead.grade, 'REVIEW', `${name}: covered body must demote to REVIEW`);
    assert.match(dead.reason, /covered by tests/);
    assert.equal(dead.evidence.coveragePct, 67, `${name}: evidence keeps the full-range pct (lines 5-7: hits on 5, 6)`);
    assert.equal(dead.evidence.coverageSource, name === 'coverage.xml' ? 'cobertura' : 'lcov');
    // The live function is untouched, and nothing else goes SAFE.
    assert.equal(bySymbol(f, 'app.py', 'live_fn'), undefined);
    assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0);
  }
});

test('coverage: uncovered body lines stay SAFE — the def line alone never demotes', () => {
  for (const [name, content] of [['coverage.xml', coberturaXml({ deadBodyHits: false })], ['lcov.info', lcovInfo({ deadBodyHits: false })]]) {
    const dir = appDir();
    write(dir, name, content);
    const f = scan(dir, {}).findings;
    // The def line (5) is hit in both files, but the body (6-7) is not:
    // _dead is still provably dead.
    assert.equal(bySymbol(f, 'app.py', '_dead').grade, 'SAFE', `${name}: uncovered body stays SAFE`);
  }
});

test('coverage: a SAFE finding with 0% body coverage carries coverageCorroborated (evidence only)', () => {
  // Without function records: the body lines are reported 0-hit.
  for (const [name, content] of [['coverage.xml', coberturaXml({ deadBodyHits: false })], ['lcov.info', lcovInfo({ deadBodyHits: false })]]) {
    const dir = appDir();
    write(dir, name, content);
    const dead = bySymbol(scan(dir, {}).findings, 'app.py', '_dead');
    assert.equal(dead.grade, 'SAFE', `${name}: corroboration never changes the grade`);
    assert.equal(dead.evidence.coverageCorroborated, true, `${name}: 0% body coverage corroborates`);
    assert.match(dead.reason, /coverage corroborates: 0% of its body ran in the covered runs/);
  }
  // With a 0-hit function record: the one-liner is corroborated too.
  for (const [name, content] of [['lcov.info', lcovFn({ oneHits: 0, outerHits: 0, innerHits: 0 })], ['coverage.xml', coberturaFn({ oneHits: 0, outerHits: 0, innerHits: 0 })]]) {
    const dir = oneLineApp();
    write(dir, name, content);
    const f = scan(dir, {}).findings;
    const one = bySymbol(f, 'app.py', '_one');
    assert.equal(one.grade, 'SAFE');
    assert.equal(one.evidence.coverageCorroborated, true, `${name}: a 0-hit record corroborates a one-line definition`);
    assert.match(one.reason, /coverage corroborates/);
    assert.equal(bySymbol(f, 'app.py', '_outer').evidence.coverageCorroborated, true);
  }
  // No coverage file at all: SAFE, but nothing corroborates it.
  const bare = appDir();
  const bareDead = bySymbol(scan(bare, {}).findings, 'app.py', '_dead');
  assert.equal(bareDead.grade, 'SAFE');
  assert.equal(bareDead.evidence.coverageCorroborated, undefined);
  assert.doesNotMatch(bareDead.reason, /coverage corroborates/);
  // A covered body demotes to REVIEW and carries no corroboration.
  for (const [name, content] of [['coverage.xml', coberturaXml({ deadBodyHits: true })], ['lcov.info', lcovInfo({ deadBodyHits: true })]]) {
    const dir = appDir();
    write(dir, name, content);
    const dead = bySymbol(scan(dir, {}).findings, 'app.py', '_dead');
    assert.equal(dead.grade, 'REVIEW', `${name}: covered body demotes`);
    assert.equal(dead.evidence.coverageCorroborated, undefined);
  }
  // Body lines the report never mentions: SAFE, no corroboration —
  // absence of instrumentation is not evidence of non-execution.
  const partial = appDir();
  write(partial, 'lcov.info', 'TN:\nSF:app.py\nDA:1,1\nDA:2,1\nDA:5,1\nend_of_record\n');
  const partialDead = bySymbol(scan(partial, {}).findings, 'app.py', '_dead');
  assert.equal(partialDead.grade, 'SAFE');
  assert.equal(partialDead.evidence.coverageCorroborated, undefined);
});

test('coverage: a SAFE dead file with 0% coverage carries coverageCorroborated', () => {
  const zero = `<?xml version="1.0" ?>
<coverage><packages><package name=""><classes>
<class name="dead" filename="dead.py" line-rate="0"><lines>
<line number="1" hits="0"/>
<line number="2" hits="0"/>
<line number="3" hits="0"/>
</lines></class>
</classes></package></packages></coverage>
`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-cov-file-corr-'));
  write(dir, 'dead.py', 'def orphan():\n    x = 1\n    return x\n');
  write(dir, 'main.py', 'print("entry")\n');
  write(dir, 'coverage.xml', zero);
  const fileFinding = scan(dir, {}).findings.find((x) => x.category === 'file' && x.file.endsWith('dead.py'));
  assert.equal(fileFinding.grade, 'SAFE');
  assert.equal(fileFinding.evidence.coverageCorroborated, true);
  assert.match(fileFinding.reason, /coverage corroborates: 0% of its lines ran in the covered runs/);
  // Without coverage the same file is SAFE with no corroboration.
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-cov-file-corr2-'));
  write(dir2, 'dead.py', 'def orphan():\n    x = 1\n    return x\n');
  write(dir2, 'main.py', 'print("entry")\n');
  const bare = scan(dir2, {}).findings.find((x) => x.category === 'file' && x.file.endsWith('dead.py'));
  assert.equal(bare.grade, 'SAFE');
  assert.equal(bare.evidence.coverageCorroborated, undefined);
});

test('coverage: --no-coverage ignores the file, explicit --coverage reads it', () => {
  const dir = appDir();
  write(dir, 'coverage.xml', coberturaXml({ deadBodyHits: true }));
  assert.equal(bySymbol(scan(dir, { noCoverage: true }).findings, 'app.py', '_dead').grade, 'SAFE');
  // Explicit path: the coverage file lives outside the scanned repo.
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-cov-out-'));
  const covPath = write(outside, 'cov.info', lcovInfo({ deadBodyHits: true }));
  assert.equal(bySymbol(scan(dir, { coveragePath: covPath }).findings, 'app.py', '_dead').grade, 'REVIEW');
});

test('coverage: a dead file with covered lines is REVIEW, not SAFE', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-cov-file-'));
  write(dir, 'dead.py', 'def orphan():\n    x = 1\n    return x\n');
  write(dir, 'main.py', 'print("entry")\n');
  const xml = `<?xml version="1.0" ?>
<coverage><packages><package name=""><classes>
<class name="dead" filename="dead.py" line-rate="0.66"><lines>
<line number="1" hits="1"/>
<line number="2" hits="1"/>
<line number="3" hits="0"/>
</lines></class>
</classes></package></packages></coverage>
`;
  write(dir, 'coverage.xml', xml);
  const f = scan(dir, {}).findings;
  const fileFinding = f.find((x) => x.category === 'file' && x.file.endsWith('dead.py'));
  assert.equal(fileFinding.grade, 'REVIEW');
  assert.match(fileFinding.reason, /covered by tests/);
  // Without coverage the same file is SAFE.
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-cov-file2-'));
  write(dir2, 'dead.py', 'def orphan():\n    x = 1\n    return x\n');
  write(dir2, 'main.py', 'print("entry")\n');
  assert.equal(scan(dir2, {}).findings.find((x) => x.category === 'file' && x.file.endsWith('dead.py')).grade, 'SAFE');
});

test('coverage: a one-line definition is never demoted by its covered line', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-cov-one-'));
  write(dir, 'app.py', 'def _one(): return 1\n');
  write(dir, 'main.py', 'print("entry")\n');
  write(dir, 'coverage.xml', `<?xml version="1.0" ?>
<coverage><packages><package name=""><classes>
<class name="app" filename="app.py" line-rate="1"><lines>
<line number="1" hits="1"/>
</lines></class>
</classes></package></packages></coverage>
`);
  assert.equal(bySymbol(scan(dir, {}).findings, 'app.py', '_one').grade, 'SAFE');
});

// A one-line private function plus a multi-line function whose nested
// definition's lines are covered — the two holes the function records
// close: the one-liner has no body lines for the range check, and the
// outer function is over-demoted by its nested definition's lines.
function oneLineApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-cov-fn-'));
  write(dir, 'app.py', 'def _one(): return 1\n\n\ndef _outer():\n    x = 1\n    def _inner():\n        return 2\n    return _inner()\n');
  write(dir, 'main.py', 'print("entry")\n');
  return dir;
}

function lcovFn({ oneHits, outerHits, innerHits }) {
  return `TN:
SF:app.py
FN:1,_one
FNDA:${oneHits},_one
FN:4,_outer
FNDA:${outerHits},_outer
FN:6,_inner
FNDA:${innerHits},_inner
DA:1,${oneHits > 0 ? 1 : 0}
DA:4,${outerHits > 0 ? 1 : 0}
DA:5,${outerHits > 0 ? 1 : 0}
DA:6,${innerHits > 0 ? 1 : 0}
DA:7,${innerHits > 0 ? 1 : 0}
DA:8,${outerHits > 0 ? 1 : 0}
end_of_record
`;
}

function coberturaFn({ oneHits, outerHits, innerHits }) {
  const hit = (n) => (n > 0 ? 1 : 0);
  return `<?xml version="1.0" ?>
<coverage><packages><package name=""><classes>
<class name="app" filename="app.py" line-rate="0.5"><methods>
<method name="_one" signature="_one()" line-rate="1"><lines>
<line number="1" hits="${oneHits}"/>
</lines></method>
<method name="_outer" signature="_outer()" line-rate="0"><lines>
<line number="4" hits="${hit(outerHits)}"/>
<line number="5" hits="${hit(outerHits)}"/>
<line number="6" hits="${hit(innerHits)}"/>
<line number="7" hits="${hit(innerHits)}"/>
<line number="8" hits="${hit(outerHits)}"/>
</lines></method>
<method name="_inner" signature="_inner()" line-rate="1"><lines>
<line number="6" hits="${hit(innerHits)}"/>
<line number="7" hits="${hit(innerHits)}"/>
</lines></method>
</methods><lines>
<line number="1" hits="${hit(oneHits)}"/>
<line number="4" hits="${hit(outerHits)}"/>
<line number="5" hits="${hit(outerHits)}"/>
<line number="6" hits="${hit(innerHits)}"/>
<line number="7" hits="${hit(innerHits)}"/>
<line number="8" hits="${hit(outerHits)}"/>
</lines></class>
</classes></package></packages></coverage>
`;
}

test('coverage: a one-line definition IS demoted by its function record (lcov + Cobertura)', () => {
  for (const [name, content] of [['lcov.info', lcovFn({ oneHits: 3, outerHits: 0, innerHits: 0 })], ['coverage.xml', coberturaFn({ oneHits: 3, outerHits: 0, innerHits: 0 })]]) {
    const dir = oneLineApp();
    write(dir, name, content);
    const f = scan(dir, {}).findings;
    const one = bySymbol(f, 'app.py', '_one');
    assert.equal(one.grade, 'REVIEW', `${name}: an executed one-line function is not provably dead`);
    assert.match(one.reason, /coverage records show this function was executed \(3 hits\)/);
    // The outer function was never executed: its record says 0 hits,
    // so it stays SAFE even though it has no covered body lines either.
    assert.equal(bySymbol(f, 'app.py', '_outer').grade, 'SAFE', `${name}: unexecuted function stays SAFE`);
    assert.equal(bySymbol(f, 'app.py', 'x').grade, 'SAFE', `${name}: the unused local is untouched`);
  }
});

test('coverage: a function record of 0 hits never demotes, and no record means no signal', () => {
  for (const [name, content] of [['lcov.info', lcovFn({ oneHits: 0, outerHits: 0, innerHits: 0 })], ['coverage.xml', coberturaFn({ oneHits: 0, outerHits: 0, innerHits: 0 })]]) {
    const dir = oneLineApp();
    write(dir, name, content);
    const f = scan(dir, {}).findings;
    assert.equal(bySymbol(f, 'app.py', '_one').grade, 'SAFE', `${name}: 0 hits stays SAFE`);
    assert.equal(bySymbol(f, 'app.py', '_outer').grade, 'SAFE', `${name}: 0 hits stays SAFE`);
  }
  // No coverage file at all: both stay SAFE, as before.
  const dir = oneLineApp();
  assert.equal(bySymbol(scan(dir, {}).findings, 'app.py', '_one').grade, 'SAFE');
  assert.equal(bySymbol(scan(dir, {}).findings, 'app.py', '_outer').grade, 'SAFE');
});

test('coverage: a nested definition no longer demotes its outer function', () => {
  // The inner definition's lines are covered, which the old
  // body-range check read as the outer function being covered too
  // (50% of its body lines). The outer function's own record says
  // 0 hits — it never ran — so it stays SAFE.
  for (const [name, content] of [['lcov.info', lcovFn({ oneHits: 0, outerHits: 0, innerHits: 2 })], ['coverage.xml', coberturaFn({ oneHits: 0, outerHits: 0, innerHits: 2 })]]) {
    const dir = oneLineApp();
    write(dir, name, content);
    const f = scan(dir, {}).findings;
    assert.equal(bySymbol(f, 'app.py', '_outer').grade, 'SAFE', `${name}: nested lines must not demote the outer function`);
    assert.equal(bySymbol(f, 'app.py', '_one').grade, 'SAFE', `${name}: the unexecuted one-liner stays SAFE`);
  }
});

test('coverage: a one-line Java private method is demoted by its Cobertura method record', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-cov-java-'));
  write(dir, 'App.java', 'public class App {\n    public static void main(String[] args) {\n        System.out.println("entry");\n    }\n    private int _one() { return 1; }\n}\n');
  const xml = (oneHits) => `<?xml version="1.0" ?>
<coverage><packages><package name=""><classes>
<class name="App" filename="App.java" line-rate="0.5"><methods>
<method name="main" signature="main(java.lang.String[])" line-rate="1"><lines>
<line number="2" hits="1"/>
<line number="3" hits="1"/>
</lines></method>
<method name="_one" signature="_one()" line-rate="1"><lines>
<line number="5" hits="${oneHits}"/>
</lines></method>
</methods><lines>
<line number="1" hits="1"/>
<line number="2" hits="1"/>
<line number="3" hits="1"/>
<line number="4" hits="0"/>
<line number="5" hits="${oneHits}"/>
<line number="6" hits="0"/>
</lines></class>
</classes></package></packages></coverage>
`;
  write(dir, 'coverage.xml', xml(2));
  const f = scan(dir, { javaSafe: true }).findings;
  const one = f.find((x) => x.file.endsWith('App.java') && x.symbol === '_one');
  assert.equal(one.grade, 'REVIEW');
  assert.match(one.reason, /coverage records show this function was executed \(2 hits\)/);
  // The same method with 0 hits, and with no coverage file, stays SAFE.
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-cov-java2-'));
  write(dir2, 'App.java', 'public class App {\n    public static void main(String[] args) {\n        System.out.println("entry");\n    }\n    private int _one() { return 1; }\n}\n');
  write(dir2, 'coverage.xml', xml(0));
  assert.equal(scan(dir2, { javaSafe: true }).findings.find((x) => x.file.endsWith('App.java') && x.symbol === '_one').grade, 'SAFE');
  const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-cov-java3-'));
  write(dir3, 'App.java', 'public class App {\n    public static void main(String[] args) {\n        System.out.println("entry");\n    }\n    private int _one() { return 1; }\n}\n');
  assert.equal(scan(dir3, { javaSafe: true }).findings.find((x) => x.file.endsWith('App.java') && x.symbol === '_one').grade, 'SAFE');
});

test('coverage: Java fields and one-line methods carry corroboration only when the signal exists', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-cov-java-corr-'));
  write(dir, 'App.java', 'public class App {\n    public static void main(String[] args) {\n        System.out.println("entry");\n    }\n    private static int[] _deadArr = {\n        1,\n        2\n    };\n    private int _deadField = 5;\n    private int _one() { return 1; }\n}\n');
  // Lines 2-3 (main) hit; every other reported line 0-hit. The _one
  // method record says 0 hits; fields carry no function record.
  write(dir, 'coverage.xml', `<?xml version="1.0" ?>
<coverage><packages><package name=""><classes>
<class name="App" filename="App.java" line-rate="0.5"><methods>
<method name="main" signature="main(java.lang.String[])" line-rate="1"><lines>
<line number="2" hits="1"/>
<line number="3" hits="1"/>
</lines></method>
<method name="_one" signature="_one()" line-rate="0"><lines>
<line number="10" hits="0"/>
</lines></method>
</methods><lines>
<line number="1" hits="1"/>
<line number="2" hits="1"/>
<line number="3" hits="1"/>
<line number="4" hits="0"/>
<line number="5" hits="0"/>
<line number="6" hits="0"/>
<line number="7" hits="0"/>
<line number="8" hits="0"/>
<line number="9" hits="0"/>
<line number="10" hits="0"/>
<line number="11" hits="0"/>
</lines></class>
</classes></package></packages></coverage>
`);
  const f = scan(dir, { javaSafe: true }).findings;
  const bySym = (s) => f.find((x) => x.file.endsWith('App.java') && x.symbol === s);
  // The multi-line field's initializer lines (6-8) are reported 0-hit.
  assert.equal(bySym('_deadArr').grade, 'SAFE');
  assert.equal(bySym('_deadArr').evidence.coverageCorroborated, true);
  assert.match(bySym('_deadArr').reason, /coverage corroborates/);
  // The one-line field's range is only its definition line, which
  // executes at class load and proves nothing either way.
  assert.equal(bySym('_deadField').grade, 'SAFE');
  assert.equal(bySym('_deadField').evidence.coverageCorroborated, undefined);
  // The one-line method is corroborated through its 0-hit record.
  assert.equal(bySym('_one').grade, 'SAFE');
  assert.equal(bySym('_one').evidence.coverageCorroborated, true);
  // With the Java SAFE gate off, the same findings grade REVIEW and
  // carry no corroboration — the flag belongs to SAFE findings only.
  const gated = scan(dir, {}).findings;
  const gatedBySym = (s) => gated.find((x) => x.file.endsWith('App.java') && x.symbol === s);
  assert.equal(gatedBySym('_deadArr').grade, 'REVIEW');
  assert.equal(gatedBySym('_deadArr').evidence.coverageCorroborated, undefined);
  assert.equal(gatedBySym('_one').grade, 'REVIEW');
  assert.equal(gatedBySym('_one').evidence.coverageCorroborated, undefined);
});

// --- CLI wiring ---

test('coverage: --coverage / --no-coverage flags work end to end', () => {
  const dir = appDir();
  const covPath = write(dir, 'cov.info', lcovInfo({ deadBodyHits: true }));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-cov-cli-'));
  const run = (args) => {
    const r = spawnSync(process.execPath, [CLI_BIN, dir, '--json', path.join(out, 'r.json'), '--no-color', ...args], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(fs.readFileSync(path.join(out, 'r.json'), 'utf8')).findings;
  };
  assert.equal(bySymbol(run(['--coverage', covPath]), 'app.py', '_dead').grade, 'REVIEW');
  assert.equal(bySymbol(run(['--coverage', covPath, '--no-coverage']), 'app.py', '_dead').grade, 'SAFE');
});

test('coverage: --coverage <directory> merges its runs end to end', () => {
  const dir = twoFileApp();
  write(dir, 'cov/coverage-unit.xml', coberturaTwoFile({ aBodyHit: true, bBodyHit: false }));
  write(dir, 'cov/lcov-e2e.info', lcovTwoFile({ aBodyHit: false, bBodyHit: true }));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-cov-cli-dir-'));
  const r = spawnSync(process.execPath, [CLI_BIN, dir, '--json', path.join(out, 'r.json'), '--no-color', '--coverage', path.join(dir, 'cov')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const findings = JSON.parse(fs.readFileSync(path.join(out, 'r.json'), 'utf8')).findings;
  assert.equal(bySymbol(findings, 'a.py', '_dead_a').grade, 'REVIEW');
  assert.equal(bySymbol(findings, 'b.py', '_dead_b').grade, 'REVIEW');
});
