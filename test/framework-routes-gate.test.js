'use strict';

/**
 * Batch 56: the `routes/` / `views/` entry pattern is gated the same
 * way batch 54 gated `app/` / `pages/` — a file under `routes/` is an
 * entry point only when its nearest package is a SvelteKit, Remix or
 * Ember app, and `views/` is not an entry pattern at all (no framework
 * in the scanned languages invokes files under a `views/` directory
 * by path; Django / Vue / Flask / NestJS / Express views are imported
 * modules). Audit 2026-12-04 §2.2 follow-up (b).
 *
 * Measured before gating (batch56-work): dropping the ungated pattern
 * changes nothing on django / nestjs / express (byte-identical
 * finding sets), while a production SvelteKit app's 4 route files
 * and a Remix app's 2 route files all flip to SAFE without the gate
 * — the false positives the gate exists to prevent. The file gate
 * lives in src/discover.js (ROUTES_DIR_PATTERN, per package since
 * batch 55's walk); the symbol keeps live in frameworks/sveltekit.json,
 * frameworks/remix.json and frameworks/ember.json, each with a
 * `requires` gate and entryPatterns routes/ — the same shape as
 * next.json, so a route file's symbols are KEEP the way a pages/
 * file's symbols are (confidence.js keepSymbols). The web analyzer
 * still applies routes/ / views/ unconditionally (web work
 * deprioritized 1 Dec 2026) — the CLI/web divergence on the gate
 * fixture is pinned in test/web-batch15.test.js, not ported.
 *
 * The fixture `fixtures/framework-routes-gate/` holds a SvelteKit
 * app, a Remix app, an Ember app, a plain Express app and a plain
 * lib sharing a monorepo with the SvelteKit app: the three framework
 * apps' route files must have no file finding and their symbols must
 * be KEEP; the plain app's and plain lib's orphan files must surface
 * as SAFE; dead lib code inside the SvelteKit app must still surface.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scan } = require('../src/index');
const { loadFrameworks, packApplies } = require('../src/rules/frameworks');

const ROOT = path.join(__dirname, '..');
const PACKS = loadFrameworks(path.join(ROOT, 'frameworks'));
const SVELTEKIT_PACK = PACKS.find((p) => p._file === 'sveltekit.json');
const REMIX_PACK = PACKS.find((p) => p._file === 'remix.json');
const EMBER_PACK = PACKS.find((p) => p._file === 'ember.json');
assert.ok(SVELTEKIT_PACK, 'sveltekit.json pack must load');
assert.ok(REMIX_PACK, 'remix.json pack must load');
assert.ok(EMBER_PACK, 'ember.json pack must load');

function mkRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-b56-'));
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

// --- Unit: packApplies for the three new packs ------------------------

test('batch56: sveltekit.json applies only with an @sveltejs/kit dependency', () => {
  const noSignal = { deps: new Set(), configFiles: new Set() };
  assert.equal(packApplies(SVELTEKIT_PACK, noSignal), false);
  assert.equal(packApplies(SVELTEKIT_PACK, { deps: new Set(['@sveltejs/kit']), configFiles: new Set() }), true);
  assert.equal(packApplies(SVELTEKIT_PACK, { deps: new Set(['svelte']), configFiles: new Set() }), false,
    'plain svelte is not SvelteKit — only the kit dependency counts');
  assert.equal(packApplies(SVELTEKIT_PACK, { deps: new Set(['@sveltejs/kit']), configFiles: new Set(['svelte.config.js']) }), true);
});

test('batch56: remix.json applies on either @remix-run dependency (array form)', () => {
  const noSignal = { deps: new Set(), configFiles: new Set() };
  assert.equal(packApplies(REMIX_PACK, noSignal), false);
  assert.equal(packApplies(REMIX_PACK, { deps: new Set(['@remix-run/node']), configFiles: new Set() }), true);
  assert.equal(packApplies(REMIX_PACK, { deps: new Set(['@remix-run/react']), configFiles: new Set() }), true,
    'a react-only Remix app (another adapter) still counts');
  assert.equal(packApplies(REMIX_PACK, { deps: new Set(['react']), configFiles: new Set() }), false,
    'react alone is not Remix');
});

test('batch56: ember.json applies only with an ember-source dependency', () => {
  const noSignal = { deps: new Set(), configFiles: new Set() };
  assert.equal(packApplies(EMBER_PACK, noSignal), false);
  assert.equal(packApplies(EMBER_PACK, { deps: new Set(['ember-source']), configFiles: new Set() }), true);
  assert.equal(packApplies(EMBER_PACK, { deps: new Set(['ember-cli']), configFiles: new Set() }), false,
    'ember-cli alone is not an Ember app');
});

test('batch56: packageDependency accepts a list — any entry matches, a non-string never does', () => {
  const list = { _file: 'list.json', requires: { packageDependency: ['a', 'b'] } };
  assert.equal(packApplies(list, { deps: new Set(['b']), configFiles: new Set() }), true);
  assert.equal(packApplies(list, { deps: new Set(['c']), configFiles: new Set() }), false);
  const junk = { _file: 'junk.json', requires: { packageDependency: [42, null] } };
  assert.equal(packApplies(junk, { deps: new Set(['42']), configFiles: new Set() }), true,
    'a list with no string entry is no gate at all, so a typo cannot silently disable a pack');
});

// --- End to end: the gate fixture ---------------------------------------

const GATE_EXPECTED_SAFE = new Set([
  'SAFE|file|plain-app/src/routes/orphan.js|',
  'SAFE|function|plain-app/src/routes/orphan.js|orphanHandler',
  'SAFE|file|plain-app/src/views/orphan.py|',
  'SAFE|file|plain-lib/src/routes/orphan.js|',
  'SAFE|function|plain-lib/src/routes/orphan.js|orphanHandler',
  'SAFE|file|sveltekit-app/src/lib/dead.js|',
  'SAFE|function|sveltekit-app/src/lib/dead.js|neverCalled',
]);

const GATE_EXPECTED_REVIEW = new Set([
  'REVIEW|function|plain-app/src/views/orphan.py|orphan_view',
]);

const GATE_EXPECTED_KEEP = new Set([
  'KEEP|class|ember-app/app/routes/about.js|AboutRoute',
  'KEEP|class|ember-app/app/routes/index.js|IndexRoute',
  'KEEP|method|ember-app/app/routes/index.js|model',
  'KEEP|function|remix-app/app/routes/_index.tsx|Index',
  'KEEP|function|remix-app/app/routes/home.tsx|Home',
  'KEEP|function|remix-app/app/routes/home.tsx|loader',
  'KEEP|function|sveltekit-app/src/routes/+layout.js|load',
  'KEEP|function|sveltekit-app/src/routes/+page.js|load',
  'KEEP|function|sveltekit-app/src/routes/+server.js|GET',
  'KEEP|function|sveltekit-app/src/routes/about/+page.js|load',
]);

test('batch56: framework apps keep their route files, plain apps surface theirs', () => {
  const findings = scan(path.join(ROOT, 'fixtures', 'framework-routes-gate')).findings;
  const keys = new Set(findings.map(key));
  const expected = new Set([...GATE_EXPECTED_SAFE, ...GATE_EXPECTED_REVIEW, ...GATE_EXPECTED_KEEP]);
  assert.deepEqual(keys, expected, 'no other findings may appear on the gate fixture');
  assert.equal(findings.length, 18, 'the gate fixture carries exactly 18 findings');
  // Every KEEP names its pack and the routes/ pattern.
  for (const f of findings.filter((x) => x.grade === 'KEEP')) {
    assert.ok(/framework pack (sveltekit|remix|ember)\.json: matches \(\^|\/\)routes\//.test(f.reason),
      `KEEP reason must name its pack and the routes/ pattern, got: ${f.reason}`);
  }
  // Live controls: the imported route handler and its importer have no findings.
  assert.equal(findings.find((f) => f.symbol === 'liveHandler'), undefined, 'the imported liveHandler stays live');
  assert.equal(findings.find((f) => f.file.endsWith('plain-app/src/main.js')), undefined, 'main.js has no findings');
  // No route file in a framework app gets a file finding.
  for (const f of findings.filter((x) => x.category === 'file')) {
    assert.ok(!/\/(routes)\//.test(f.file) || f.file.startsWith('plain-'),
      `only plain packages may have a routes/ file finding, got: ${f.file}`);
  }
});

test('batch56: a Remix app with only @remix-run/react keeps its routes (array OR, end to end)', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({ dependencies: { '@remix-run/react': '^2.0.0', react: '^18.0.0' } }),
    'app/routes/home.tsx': 'export default function Home() { return null; }\nexport function loader() { return { ok: true }; }\n',
    'app/routes/orphan.tsx': 'export default function Orphan() { return null; }\n',
  });
  const findings = scan(dir).findings;
  for (const symbol of ['Home', 'loader', 'Orphan']) {
    const f = findings.find((x) => x.symbol === symbol);
    assert.ok(f, `${symbol} must have a finding`);
    assert.equal(f.grade, 'KEEP', `${symbol} must stay KEEP with only @remix-run/react present, got ${f.grade}`);
  }
  assert.equal(findings.find((f) => f.category === 'file'), undefined, 'no route file may get a file finding');
});

test('batch56: views/ is not an entry pattern — an unimported views module surfaces', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({ dependencies: { django: '^5.0.0' } }),
    'myapp/views.py': 'def orphan_view(request):\n    return "x"\n',
    'myapp/views/__init__.py': '',
    'myapp/views/detail.py': 'def detail_view(request):\n    return "y"\n',
  });
  const findings = scan(dir).findings;
  const fileFinding = findings.find((x) => x.file.endsWith('myapp/views/detail.py') && x.category === 'file');
  assert.ok(fileFinding, 'myapp/views/detail.py must get a file finding once views/ stops being an entry');
  assert.equal(fileFinding.grade, 'SAFE');
  const viewsPy = findings.find((x) => x.file.endsWith('myapp/views.py') && x.category === 'file');
  assert.ok(viewsPy, 'myapp/views.py must get a file finding too');
  assert.equal(viewsPy.grade, 'SAFE');
});

test('batch56: a plain routes/ directory next to a SvelteKit app is ordinary code (per package)', () => {
  const dir = mkRepo({
    'apps/web/package.json': JSON.stringify({ devDependencies: { '@sveltejs/kit': '^2.0.0' } }),
    'apps/web/src/routes/+page.js': 'export function load() { return { title: "home" }; }\n',
    'apps/lib/package.json': JSON.stringify({ name: 'plain-lib', private: true }),
    'apps/lib/src/routes/orphan.js': 'export function orphanHandler(req, res) { res.send("x"); }\n',
  });
  const findings = scan(dir).findings;
  const load = findings.find((x) => x.symbol === 'load');
  assert.ok(load, 'load must have a finding');
  assert.equal(load.grade, 'KEEP', `the SvelteKit route load must stay KEEP, got ${load.grade}`);
  const orphanFile = findings.find((x) => x.file.endsWith('apps/lib/src/routes/orphan.js') && x.category === 'file');
  assert.ok(orphanFile, 'the plain lib orphan must get a file finding');
  assert.equal(orphanFile.grade, 'SAFE', 'the sibling SvelteKit app must not gate the plain lib');
});
