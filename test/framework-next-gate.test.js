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
const { discover } = require('../src/discover');
const { loadFrameworks, packApplies, detectFrameworkSignals, activePacks, buildPackageSignalIndex, packageSignalsForFile, activePacksForFile } = require('../src/rules/frameworks');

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
  // Batch 132: live_fn surfaces REVIEW through the def-level
  // cascade — its only caller main() is itself unimported.
  'app/util.py|live_fn',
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
  // Batch 132: live_fn's only caller main() is itself unimported,
  // so it surfaces REVIEW through the def-level cascade — the
  // cascade naming main() also proves the import resolved (an
  // unresolved import would grade util.py file SAFE instead).
  const liveFn = findings.find((f) => f.symbol === 'live_fn');
  assert.equal(liveFn.grade, 'REVIEW', 'live_fn grades REVIEW through the cascade');
  assert.deepEqual(liveFn.evidence.cascade.via, ['app/main.py:main'], 'cascade names main() as the only caller');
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

// --- Batch 55: per-package (nearest-manifest) scoping ------------------
// Batch 54 gated next.json repo-wide: one package.json anywhere naming
// `next` made every package in the repo a Next.js app, so a plain
// package sharing a monorepo with a Next.js app had its dead code
// hidden as KEEP. The gate is now answered per file from its nearest
// package.json (or next.config.*) directory: the Next.js package keeps
// its routes, the plain package surfaces its dead code. The fixture
// `fixtures/framework-next-monorepo/` is that monorepo in miniature:
// a Next.js app next to a plain lib carrying the audit probe's shapes.
// The plain lib's main.py uses `from util import live_fn` (same-dir
// import) rather than the audit probe's `from app.util import live_fn`:
// a package-absolute Python import does not resolve when the package
// is nested below the scan root, which is a pre-existing resolver
// limitation, not the gate — the fixture pins the gate, not the
// resolver.

test('batch55: signals come from the nearest package.json, not the repo', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({ private: true, workspaces: ['packages/*'] }),
    'packages/next-app/package.json': JSON.stringify({ dependencies: { next: '^14.0.0' } }),
    'packages/next-app/app/page.tsx': 'export default function HomePage() { return 1; }\n',
    'packages/plain-lib/package.json': JSON.stringify({ private: true }),
    'packages/plain-lib/app/orphan.py': 'def orphan_fn():\n    return 4\n',
  });
  const discovery = discover(dir);
  const index = buildPackageSignalIndex(PACKS, discovery);
  const nextSig = packageSignalsForFile(index, path.join(dir, 'packages/next-app/app/page.tsx'));
  assert.ok(nextSig.deps.has('next'), 'the Next.js package sees its own next dependency');
  const plainSig = packageSignalsForFile(index, path.join(dir, 'packages/plain-lib/app/orphan.py'));
  assert.equal(plainSig.deps.has('next'), false, 'the plain package must not inherit its sibling next dependency');
  assert.equal(activePacksForFile(PACKS, discovery, path.join(dir, 'packages/next-app/app/page.tsx'), index).some((p) => p._file === 'next.json'), true);
  assert.equal(activePacksForFile(PACKS, discovery, path.join(dir, 'packages/plain-lib/app/orphan.py'), index).some((p) => p._file === 'next.json'), false);
});

test('batch55: a next.config.* above a plain package does not make it Next.js', () => {
  const dir = mkRepo({
    'next.config.js': 'module.exports = {};\n',
    'packages/lib/package.json': JSON.stringify({ private: true }),
    'packages/lib/app/orphan.py': 'def orphan_fn():\n    return 4\n',
    'pages/index.js': 'export default function HomePage() { return 1; }\n',
  });
  const discovery = discover(dir);
  const index = buildPackageSignalIndex(PACKS, discovery);
  assert.equal(activePacksForFile(PACKS, discovery, path.join(dir, 'pages/index.js'), index).some((p) => p._file === 'next.json'), true,
    'a root file still sees the root next.config.* — the nearest boundary is the root');
  assert.equal(activePacksForFile(PACKS, discovery, path.join(dir, 'packages/lib/app/orphan.py'), index).some((p) => p._file === 'next.json'), false,
    'the nested plain package wins over the config file above it');
});

test('batch55: a file with no package boundary above it gets empty signals', () => {
  const dir = mkRepo({
    'app/orphan.py': 'def orphan_fn():\n    return 4\n',
  });
  const discovery = discover(dir);
  const index = buildPackageSignalIndex(PACKS, discovery);
  const sig = packageSignalsForFile(index, path.join(dir, 'app/orphan.py'));
  assert.equal(sig.deps.size, 0);
  assert.equal(sig.configFiles.size, 0);
  assert.equal(activePacksForFile(PACKS, discovery, path.join(dir, 'app/orphan.py'), index).some((p) => p._file === 'next.json'), false);
});

test('batch55: a plain package inside a Next.js monorepo surfaces its dead code', () => {
  const findings = scan(path.join(ROOT, 'fixtures', 'framework-next-monorepo')).findings;
  for (const symbol of ['HomePage', 'deadPageHelper']) {
    const f = findings.find((x) => x.file.endsWith('packages/next-app/app/page.tsx') && x.symbol === symbol);
    assert.ok(f, `${symbol} must have a finding`);
    assert.equal(f.grade, 'KEEP', `${symbol} must stay KEEP in the Next.js package, got ${f.grade}`);
    assert.ok(f.reason.indexOf('next.json') >= 0, `KEEP reason must name next.json, got: ${f.reason}`);
  }
  const safe = findings.filter((f) => f.grade === 'SAFE').map((f) => `${f.file}|${f.symbol || ''}`);
  assert.deepEqual(safe, ['packages/plain-lib/app/orphan.py|'], 'only the dead file is SAFE');
  const review = new Set(findings.filter((f) => f.grade === 'REVIEW').map((f) => `${f.file}|${f.symbol || ''}`));
  assert.deepEqual(review, new Set([
    'packages/plain-lib/app/main.py|main',
    'packages/plain-lib/app/orphan.py|orphan_fn',
    'packages/plain-lib/app/util.py|dead_fn',
    'packages/plain-lib/app/util.py|dead_var',
  ]), 'the plain package grades exactly like the flat audit probe');
  assert.equal(findings.find((f) => f.symbol === 'live_fn'), undefined, 'the imported live_fn stays live');
  assert.equal(findings.length, 7, '2 KEEP + 4 REVIEW + 1 SAFE, nothing else');
});

test('batch55: a nested package without next inside a Next.js app is ordinary code', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({ dependencies: { next: '^14.0.0' } }),
    'app/page.tsx': 'export default function HomePage() { return 1; }\n',
    'packages/lib/package.json': JSON.stringify({ private: true }),
    'packages/lib/app/main.py': 'from util import live_fn\n\ndef main():\n    return live_fn()\n',
    'packages/lib/app/util.py': 'def live_fn():\n    return 1\n\ndef dead_fn():\n    return 2\n\ndead_var = 3\n',
    'packages/lib/app/orphan.py': 'def orphan_fn():\n    return 4\n',
  });
  const findings = scan(dir).findings;
  const home = findings.find((x) => x.file.endsWith('app/page.tsx') && x.symbol === 'HomePage');
  assert.ok(home, 'HomePage must have a finding');
  assert.equal(home.grade, 'KEEP', `the app's own page stays KEEP, got ${home.grade}`);
  const orphan = findings.find((x) => x.file.endsWith('packages/lib/app/orphan.py') && x.category === 'file');
  assert.ok(orphan, 'the nested dead file must get a file finding once it stops being an entry');
  assert.equal(orphan.grade, 'SAFE', `the nested dead file must surface as SAFE, got ${orphan.grade}`);
  const dead = findings.find((x) => x.symbol === 'dead_fn');
  assert.ok(dead, 'dead_fn must have a finding');
  assert.equal(dead.grade, 'REVIEW', `dead_fn must surface as REVIEW, got ${dead.grade}`);
  // Batch 132: live_fn surfaces REVIEW through the def-level
  // cascade (only caller main() is unimported) — still proves
  // the import resolved, since an unresolved import would grade
  // util.py file SAFE and name no caller.
  const liveFn = findings.find((f) => f.symbol === 'live_fn');
  assert.equal(liveFn.grade, 'REVIEW', `live_fn must grade REVIEW through the cascade, got ${liveFn.grade}`);
  assert.deepEqual(liveFn.evidence.cascade.via, ['packages/lib/app/main.py:main'],
    'cascade names main() as the only caller');
});

test('batch55: a next.config.* in one package keeps only that package', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({ private: true }),
    'packages/web/next.config.js': 'module.exports = {};\n',
    'packages/web/pages/index.js': 'export default function HomePage() { return 1; }\nexport function unusedPageExport() { return 2; }\n',
    'packages/lib/package.json': JSON.stringify({ private: true }),
    'packages/lib/app/orphan.py': 'def orphan_fn():\n    return 4\n',
  });
  const findings = scan(dir).findings;
  const home = findings.find((x) => x.file.endsWith('packages/web/pages/index.js') && x.symbol === 'HomePage');
  assert.ok(home, 'HomePage must have a finding');
  assert.equal(home.grade, 'KEEP', `the config-marked package keeps its pages, got ${home.grade}`);
  const orphan = findings.find((x) => x.file.endsWith('packages/lib/app/orphan.py') && x.category === 'file');
  assert.ok(orphan, 'the sibling dead file must get a file finding');
  assert.equal(orphan.grade, 'SAFE', `the sibling dead file must surface as SAFE, got ${orphan.grade}`);
});
