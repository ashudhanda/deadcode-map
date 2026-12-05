'use strict';

/**
 * Batch 54: the next.json framework pack (and the pages/ + app/
 * entry-pattern in discover.js) only apply when the repo shows
 * Next.js — a `next` entry in a package.json dependency block, or a
 * next.config.* file. Before this batch both applied unconditionally,
 * so a FastAPI/Flask `app/` package, a docs `pages/` tree, or a
 * NestJS `*.middleware.ts` file had all its dead code hidden as
 * KEEP (audit 2026-12-04 §2.2 — the probe repo graded 0 SAFE /
 * 3 KEEP; the same probe now grades 1 SAFE / 4 REVIEW).
 *
 * The fixture `fixtures/framework-next-gate/` is a repo with no
 * Next.js signal at all (no package.json naming next, no
 * next.config.*): every planted dead item must surface, 0 KEEP.
 * The fixture `fixtures/js-batch15-route-files/` is the Next.js
 * control: it carries `next` in its package.json dependencies, so
 * its pages/ exports must stay KEEP. The web analyzer has no such
 * gate (web work deprioritized 1 Dec 2026) — the CLI/web divergence
 * on the gate fixture is pinned in test/web-batch15.test.js, not
 * ported.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scan } = require('../src/index');
const { loadFrameworks, packApplies, detectFrameworkSignals, activePacks } = require('../src/rules/frameworks');

const ROOT = path.join(__dirname, '..');
const PACKS = loadFrameworks(path.join(ROOT, 'frameworks'));
const NEXT_PACK = PACKS.find((p) => p._file === 'next.json');
assert.ok(NEXT_PACK, 'next.json pack must load');

function mkRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-b54-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return dir;
}

function key(f) {
  return `${f.grade}|${f.category}|${f.file}|${f.symbol || ''}`;
}

// --- Unit: packApplies / detectFrameworkSignals / activePacks --------

test('batch54: a pack with no requires always applies', () => {
  assert.equal(packApplies({ _file: 'plain.json' }, { deps: new Set(), configFiles: new Set() }), true);
  assert.equal(packApplies({ _file: 'plain.json', requires: {} }, { deps: new Set(), configFiles: new Set() }), true,
    'an empty requires object is no gate, so a typo cannot silently disable a pack');
});

test('batch54: next.json applies on either detection signal, and on neither it does not', () => {
  const noSignal = { deps: new Set(), configFiles: new Set() };
  assert.equal(packApplies(NEXT_PACK, noSignal), false);
  assert.equal(packApplies(NEXT_PACK, { deps: new Set(['next']), configFiles: new Set() }), true);
  assert.equal(packApplies(NEXT_PACK, { deps: new Set(), configFiles: new Set(['next.config.ts']) }), true);
  assert.equal(packApplies(NEXT_PACK, { deps: new Set(['react']), configFiles: new Set(['vite.config.ts']) }), false,
    'a React dep or a vite config is not a Next.js signal');
});

test('batch54: a malformed configFile regex never applies and never throws', () => {
  const bad = { _file: 'bad.json', requires: { configFile: '([unclosed' } };
  assert.equal(packApplies(bad, { deps: new Set(), configFiles: new Set(['x']) }), false);
});

test('batch54: detectFrameworkSignals reads deps from every package.json in the walk', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({ dependencies: { react: '^18.0.0' } }),
    'apps/web/package.json': JSON.stringify({ devDependencies: { next: '^14.0.0' } }),
    'apps/web/next.config.js': 'module.exports = {};\n',
    'apps/web/pages/index.js': 'export default function HomePage() { return 1; }\n',
  });
  const { discover } = require('../src/discover');
  const discovery = discover(dir);
  const signals = detectFrameworkSignals(discovery);
  assert.ok(signals.deps.has('next'), 'a nested devDependency counts — the same merge discover.js uses');
  assert.ok(signals.deps.has('react'), 'the root dependencies count too');
  assert.ok(signals.configFiles.has('next.config.js'), 'a next.config.* basename anywhere in the walk counts');
});

test('batch54: activePacks filters next.json out for a plain repo and keeps it for a Next.js repo', () => {
  const plain = activePacks(PACKS, { pkg: null, allFiles: [] });
  assert.equal(plain.some((p) => p._file === 'next.json'), false);
  assert.ok(plain.some((p) => p._file === 'django.json'), 'packs with no requires always stay');
  assert.ok(plain.some((p) => p._file === 'flask.json'), 'packs with no requires always stay');
  const next = activePacks(PACKS, { pkg: { dependencies: { next: '^14.0.0' } }, allFiles: [] });
  assert.equal(next.some((p) => p._file === 'next.json'), true);
});

// --- End to end: the gate fixture (no Next.js signal) ------------------

const GATE_EXPECTED_SAFE_FILES = new Set([
  'app/orphan.py',
  'instrumentation.ts',
  'lib-anon.js',
  'lib-config.js',
  'lib-gssp.js',
  'lib-mw.js',
  'middleware.ts',
  'pages/about.js',
  'proxy.ts',
  'src/app/helper.ts',
]);

const GATE_EXPECTED_REVIEW = new Set([
  'app/main.py|main',
  'app/orphan.py|orphan_fn',
  'app/util.py|dead_fn',
  'app/util.py|dead_var',
  'instrumentation.ts|register',
  'lib-anon.js|anonDefault',
  'lib-config.js|config',
  'lib-gssp.js|getServerSideProps',
  'lib-mw.js|middleware',
  'middleware.ts|middleware',
  'middleware.ts|config',
  'pages/about.js|AboutPage',
  'pages/about.js|aboutHelper',
  'pages/index.js|HomePage',
  'pages/index.js|getServerSideProps',
  'pages/index.js|unusedPageExport',
  'proxy.ts|proxy',
  'src/app/helper.ts|appHelper',
]);

test('batch54: a repo with no Next.js signal surfaces every planted dead item, 0 KEEP', () => {
  const findings = scan(path.join(ROOT, 'fixtures', 'framework-next-gate')).findings;
  assert.equal(findings.filter((f) => f.grade === 'KEEP').length, 0,
    `expected 0 KEEP, got: ${JSON.stringify(findings.filter((f) => f.grade === 'KEEP').map(key))}`);
  const safeFiles = new Set(findings.filter((f) => f.grade === 'SAFE').map((f) => f.file));
  assert.deepEqual(safeFiles, GATE_EXPECTED_SAFE_FILES);
  const review = new Set(findings.filter((f) => f.grade === 'REVIEW').map((f) => `${f.file}|${f.symbol || ''}`));
  assert.deepEqual(review, GATE_EXPECTED_REVIEW);
  assert.equal(findings.length, GATE_EXPECTED_SAFE_FILES.size + GATE_EXPECTED_REVIEW.size,
    'no other findings may appear on the gate fixture');
  assert.equal(findings.find((f) => f.symbol === 'liveFn'), undefined, 'the imported liveFn stays live');
  assert.equal(findings.find((f) => f.symbol === 'live_fn'), undefined, 'the imported live_fn stays live');
});

// --- End to end: the Next.js control stays KEEP ------------------------

test('batch54: a repo with a next dependency keeps its pages/ exports (Next.js control)', () => {
  const findings = scan(path.join(ROOT, 'fixtures', 'js-batch15-route-files')).findings;
  for (const symbol of ['HomePage', 'getServerSideProps', 'unusedPageExport']) {
    const f = findings.find((x) => x.file.endsWith('src/pages/index.js') && x.symbol === symbol);
    assert.ok(f, `${symbol} must have a finding`);
    assert.equal(f.grade, 'KEEP', `${symbol} must stay KEEP in a Next.js repo, got ${f.grade}`);
    assert.ok(f.reason.indexOf('next.json') >= 0, `KEEP reason must name next.json, got: ${f.reason}`);
  }
});

test('batch54: a next.config.* file alone is enough to keep pages/ exports', () => {
  const dir = mkRepo({
    'next.config.js': 'module.exports = {};\n',
    'pages/index.js': 'export default function HomePage() { return 1; }\nexport function unusedPageExport() { return 2; }\n',
  });
  const findings = scan(dir).findings;
  for (const symbol of ['HomePage', 'unusedPageExport']) {
    const f = findings.find((x) => x.file.endsWith('pages/index.js') && x.symbol === symbol);
    assert.ok(f, `${symbol} must have a finding`);
    assert.equal(f.grade, 'KEEP', `${symbol} must stay KEEP with only a next.config.js present, got ${f.grade}`);
  }
});

test('batch54: pages/ without any Next.js signal is ordinary code, not a route', () => {
  const dir = mkRepo({
    'pages/index.js': 'export default function HomePage() { return 1; }\nexport function unusedPageExport() { return 2; }\n',
    'pages/about.js': 'export function aboutHelper() { return 3; }\n',
  });
  const findings = scan(dir).findings;
  for (const symbol of ['HomePage', 'unusedPageExport', 'aboutHelper']) {
    const f = findings.find((x) => x.symbol === symbol);
    assert.ok(f, `${symbol} must have a finding`);
    assert.equal(f.grade, 'REVIEW', `${symbol} must surface as REVIEW without a Next.js signal, got ${f.grade}`);
    assert.equal(f.reason.indexOf('next.json'), -1, `no next.json reason may appear, got: ${f.reason}`);
  }
  const fileFinding = findings.find((x) => x.file.endsWith('pages/about.js') && x.category === 'file');
  assert.ok(fileFinding, 'pages/about.js must get a file finding once it stops being an entry');
  assert.equal(fileFinding.grade, 'SAFE');
});

// --- The audit probe, verbatim ------------------------------------------

test('batch54: the audit probe — a FastAPI-style app/ package surfaces its dead code', () => {
  const dir = mkRepo({
    'app/main.py': 'from app.util import live_fn\n\ndef main():\n    return live_fn()\n',
    'app/util.py': 'def live_fn():\n    return 1\n\ndef dead_fn():\n    return 2\n\ndead_var = 3\n',
    'app/orphan.py': 'def orphan_fn():\n    return 4\n',
  });
  const findings = scan(dir).findings;
  assert.equal(findings.filter((f) => f.grade === 'KEEP').length, 0, 'the audit probe graded 0 SAFE / 3 KEEP before this batch');
  assert.ok(findings.find((f) => f.file.endsWith('app/orphan.py') && f.category === 'file' && f.grade === 'SAFE'),
    'the dead file must surface as SAFE, not stay hidden as an entry');
  for (const symbol of ['main', 'orphan_fn', 'dead_fn', 'dead_var']) {
    const f = findings.find((x) => x.symbol === symbol);
    assert.ok(f, `${symbol} must have a finding`);
    assert.equal(f.grade, 'REVIEW', `${symbol} must surface as REVIEW, got ${f.grade}`);
  }
});
