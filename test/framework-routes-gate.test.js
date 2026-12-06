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
 *
 * Batch 59 extends the same fixture with Remix app-shell entry
 * files: `app/root.tsx`, `app/entry.client.tsx` and
 * `app/entry.server.tsx` in the Remix app (all KEEP, no file
 * finding — the framework loads them by path), the same three paths
 * in the plain app (all SAFE — no Remix dependency, so they are
 * ordinary code), a `Nav` component imported only by root.tsx (live
 * only because root.tsx is a reachability seed — the discover.js
 * layer), and a dead `DeadNav` component (SAFE). Audit 2026-12-04
 * §2.2 follow-up (b); research backlog 2026-12-06 ~10:09 entry,
 * step 2 (the Remix root.tsx / entry probe).
 *
 * Batch 60 narrows the SvelteKit side to `+`-prefixed route
 * modules: only `+page` / `+layout` / `+server` / `+error` files
 * under `routes/` are loaded by the framework. A plain helper
 * (`src/routes/helpers.js`, `src/routes/blog/helpers.js`) is an
 * ordinary module — it surfaces as SAFE with its dead symbols —
 * and a helper imported by a route file (`live-helper.js`, imported
 * by `+page.js`) stays live. Remix and Ember keep the
 * whole-directory rule (their `orphan.tsx` / `about.js` route files
 * are not `+`-prefixed and stay KEEP). Batch-56 follow-up,
 * "SvelteKit `+`-prefix filename precision".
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
  'SAFE|file|plain-app/app/entry.client.tsx|',
  'SAFE|function|plain-app/app/entry.client.tsx|hydrate',
  'SAFE|file|plain-app/app/entry.server.tsx|',
  'SAFE|function|plain-app/app/entry.server.tsx|handleRequest',
  'SAFE|file|plain-app/app/root.tsx|',
  'SAFE|function|plain-app/app/root.tsx|loader',
  'SAFE|function|plain-app/app/root.tsx|App',
  'SAFE|file|plain-app/src/routes/orphan.js|',
  'SAFE|function|plain-app/src/routes/orphan.js|orphanHandler',
  'SAFE|file|plain-app/src/views/orphan.py|',
  'SAFE|file|plain-lib/src/routes/orphan.js|',
  'SAFE|function|plain-lib/src/routes/orphan.js|orphanHandler',
  'SAFE|file|remix-app/app/components/DeadNav.tsx|',
  'SAFE|function|remix-app/app/components/DeadNav.tsx|DeadNav',
  'SAFE|file|sveltekit-app/src/lib/dead.js|',
  'SAFE|function|sveltekit-app/src/lib/dead.js|neverCalled',
  // Batch 60: plain helpers under routes/ are ordinary modules.
  'SAFE|file|sveltekit-app/src/routes/helpers.js|',
  'SAFE|function|sveltekit-app/src/routes/helpers.js|deadHelper',
  'SAFE|variable|sveltekit-app/src/routes/helpers.js|deadConst',
  'SAFE|file|sveltekit-app/src/routes/blog/helpers.js|',
  'SAFE|function|sveltekit-app/src/routes/blog/helpers.js|deadBlogHelper',
]);

const GATE_EXPECTED_REVIEW = new Set([
  'REVIEW|function|plain-app/src/views/orphan.py|orphan_view',
]);

const GATE_EXPECTED_KEEP = new Set([
  'KEEP|class|ember-app/app/routes/about.js|AboutRoute',
  'KEEP|class|ember-app/app/routes/index.js|IndexRoute',
  'KEEP|method|ember-app/app/routes/index.js|model',
  'KEEP|function|remix-app/app/entry.client.tsx|hydrate',
  'KEEP|function|remix-app/app/entry.server.tsx|handleRequest',
  'KEEP|function|remix-app/app/root.tsx|links',
  'KEEP|function|remix-app/app/root.tsx|loader',
  'KEEP|function|remix-app/app/root.tsx|App',
  'KEEP|function|remix-app/app/root.tsx|ErrorBoundary',
  'KEEP|function|remix-app/app/routes/_index.tsx|Index',
  'KEEP|function|remix-app/app/routes/home.tsx|Home',
  'KEEP|function|remix-app/app/routes/home.tsx|loader',
  'KEEP|function|sveltekit-app/src/routes/+layout.js|load',
  'KEEP|function|sveltekit-app/src/routes/+page.js|load',
  'KEEP|function|sveltekit-app/src/routes/+server.js|GET',
  'KEEP|function|sveltekit-app/src/routes/about/+page.js|load',
  // Batch 60: the nested route next to the dead blog helper stays KEEP.
  'KEEP|function|sveltekit-app/src/routes/blog/+page.js|load',
]);

test('batch56: framework apps keep their route files, plain apps surface theirs', () => {
  const findings = scan(path.join(ROOT, 'fixtures', 'framework-routes-gate')).findings;
  const keys = new Set(findings.map(key));
  const expected = new Set([...GATE_EXPECTED_SAFE, ...GATE_EXPECTED_REVIEW, ...GATE_EXPECTED_KEEP]);
  assert.deepEqual(keys, expected, 'no other findings may appear on the gate fixture');
  assert.equal(findings.length, 39, 'the gate fixture carries exactly 39 findings');
  // Every KEEP names its pack and a framework entry pattern (routes/,
  // or the batch-59 Remix app-shell patterns).
  for (const f of findings.filter((x) => x.grade === 'KEEP')) {
    assert.ok(/framework pack (sveltekit|remix|ember)\.json: matches \(\^|\/\)(routes\/|app\/(root|entry))/.test(f.reason),
      `KEEP reason must name its pack and the entry pattern, got: ${f.reason}`);
  }
  // Live controls: the imported route handler and its importer have no findings.
  assert.equal(findings.find((f) => f.symbol === 'liveHandler'), undefined, 'the imported liveHandler stays live');
  assert.equal(findings.find((f) => f.file.endsWith('plain-app/src/main.js')), undefined, 'main.js has no findings');
  // Batch 60: the helper imported by +page.js stays live too.
  assert.equal(findings.find((f) => f.symbol === 'liveHelper'), undefined, 'liveHelper imported by +page.js stays live');
  // Batch 59: Nav is imported only by root.tsx — it stays live only
  // because root.tsx is a framework entry (a reachability seed).
  assert.equal(findings.find((f) => f.symbol === 'Nav'), undefined, 'Nav imported only by root.tsx stays live');
  // No route file in a framework app gets a file finding — except a
  // SvelteKit file under routes/ whose basename is not +-prefixed
  // (batch 60: a plain helper is an ordinary module, not a route).
  for (const f of findings.filter((x) => x.category === 'file')) {
    const isSvelteKitHelper = f.file.startsWith('sveltekit-app/src/routes/')
      && !path.basename(f.file).startsWith('+');
    assert.ok(!/\/(routes)\//.test(f.file) || f.file.startsWith('plain-') || isSvelteKitHelper,
      `only plain packages (or SvelteKit non-+ helpers) may have a routes/ file finding, got: ${f.file}`);
    assert.ok(!/remix-app\/app\/(root|entry\.client|entry\.server)\.tsx$/.test(f.file),
      `a Remix app-shell entry file must never get a file finding, got: ${f.file}`);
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

// --- Batch 59: Remix app-shell entry files ------------------------------

test('batch59: remix.json entryPatterns cover root.tsx and entry.client/server.tsx', () => {
  const patterns = (REMIX_PACK.entryPatterns || []).map((p) => new RegExp(p));
  const matches = (rel) => patterns.some((re) => re.test(rel));
  for (const rel of ['app/root.tsx', 'app/root.jsx', 'app/root.ts', 'app/root.js', 'app/entry.client.tsx', 'app/entry.server.jsx']) {
    assert.ok(matches(rel), `${rel} must match a remix.json entryPattern`);
  }
  assert.ok(matches('app/routes/home.tsx'), 'routes/ still matches via its own pattern');
  for (const rel of ['app/components/Nav.tsx', 'app/root.css', 'app/entry.worker.ts', 'app/entrypoint.tsx']) {
    assert.ok(!matches(rel), `${rel} must not match any remix.json entryPattern`);
  }
  // The patterns use the (^|/) segment form shared with routes/ (so a
  // monorepo app at apps/web/app/root.tsx matches); a nested src/app/
  // path matches the same way, which is the accepted over-match of
  // that form, not a separate case.
  assert.ok(matches('apps/web/app/root.tsx'), 'a monorepo Remix app shell must match');
});

test('batch59: a Remix app next to a plain lib gates root.tsx per package', () => {
  const dir = mkRepo({
    'apps/web/package.json': JSON.stringify({ dependencies: { '@remix-run/node': '^2.0.0' } }),
    'apps/web/app/root.tsx': 'export function loader() { return { ok: true }; }\nexport default function App() { return null; }\n',
    'apps/web/app/entry.client.tsx': 'export default function hydrate() { return null; }\n',
    'apps/web/app/entry.server.tsx': 'export default function handleRequest(request) { return null; }\n',
    'apps/web/app/routes/_index.tsx': 'export default function Index() { return null; }\n',
    'apps/lib/package.json': JSON.stringify({ name: 'plain-lib', private: true }),
    'apps/lib/app/root.tsx': 'export function loader() { return { ok: true }; }\nexport default function App() { return null; }\n',
    'apps/lib/app/entry.client.tsx': 'export default function hydrate() { return null; }\n',
  });
  const findings = scan(dir).findings;
  for (const symbol of ['App', 'loader', 'hydrate', 'handleRequest', 'Index']) {
    const f = findings.find((x) => x.symbol === symbol && x.file.includes('apps/web/'));
    assert.ok(f, `${symbol} must have a finding in the Remix app`);
    assert.equal(f.grade, 'KEEP', `the Remix app's ${symbol} must stay KEEP, got ${f.grade}`);
  }
  assert.equal(findings.find((f) => f.category === 'file' && f.file.includes('apps/web/')), undefined,
    'no file in the Remix app may get a file finding');
  for (const symbol of ['App', 'loader', 'hydrate']) {
    const f = findings.find((x) => x.symbol === symbol && x.file.includes('apps/lib/'));
    assert.ok(f, `${symbol} must have a finding in the plain lib`);
    assert.equal(f.grade, 'SAFE', `the plain lib's ${symbol} must surface as SAFE, got ${f.grade}`);
  }
  const libRoot = findings.find((x) => x.category === 'file' && x.file.endsWith('apps/lib/app/root.tsx'));
  assert.ok(libRoot, 'the plain lib root.tsx must get a file finding');
  assert.equal(libRoot.grade, 'SAFE', 'the sibling Remix app must not gate the plain lib');
});

test('batch59: a component imported only by root.tsx stays live (entry seeds reachability)', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({ dependencies: { '@remix-run/react': '^2.0.0', react: '^18.0.0' } }),
    'app/root.tsx': 'import { Nav } from "./components/Nav";\nexport default function App() { return <Nav />; }\n',
    'app/components/Nav.tsx': 'export function Nav() { return null; }\n',
    'app/components/Dead.tsx': 'export function Dead() { return null; }\n',
  });
  const findings = scan(dir).findings;
  assert.equal(findings.find((f) => f.symbol === 'Nav'), undefined, 'Nav imported only by root.tsx stays live');
  const dead = findings.find((f) => f.symbol === 'Dead');
  assert.ok(dead, 'Dead must have a finding');
  assert.equal(dead.grade, 'SAFE', 'an unimported component next to root.tsx still surfaces');
});

// --- Batch 60: SvelteKit +-prefix precision ------------------------------

test('batch60: sveltekit.json entryPatterns match only +-prefixed route modules', () => {
  const patterns = (SVELTEKIT_PACK.entryPatterns || []).map((p) => new RegExp(p));
  const matches = (rel) => patterns.some((re) => re.test(rel));
  for (const rel of ['src/routes/+page.js', 'src/routes/+page.server.ts', 'src/routes/+layout.js', 'src/routes/+server.js', 'src/routes/+error.svelte', 'src/routes/blog/+page.js', 'src/routes/blog/[slug]/+page.server.js', 'apps/web/src/routes/+page.ts']) {
    assert.ok(matches(rel), `${rel} must match a sveltekit.json entryPattern`);
  }
  for (const rel of ['src/routes/helpers.js', 'src/routes/blog/helpers.js', 'src/routes/data.remote.js', 'src/routes/foo+bar.js', 'src/lib/+page.js', 'routes.js', 'src/routes.js']) {
    assert.ok(!matches(rel), `${rel} must not match any sveltekit.json entryPattern`);
  }
});

test('batch60: a plain helper under routes/ surfaces in a SvelteKit app, a remote file too, a + file stays KEEP', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({ devDependencies: { '@sveltejs/kit': '^2.0.0', svelte: '^5.0.0' } }),
    'src/routes/+page.js': 'import { liveHelper } from "./live-helper.js";\nexport function load() { return { x: liveHelper() }; }\n',
    'src/routes/+server.js': 'export function GET() { return new Response("ok"); }\n',
    'src/routes/live-helper.js': 'export function liveHelper() { return "live"; }\n',
    'src/routes/helpers.js': 'export function deadHelper() { return 1; }\nexport const deadConst = 42;\n',
    'src/routes/blog/+page.js': 'export function load() { return { blog: true }; }\n',
    'src/routes/blog/helpers.js': 'export function deadBlogHelper() { return 2; }\n',
    // A remote-function file is an ordinary module too: it is imported
    // by page code, not loaded by path, so an unimported one surfaces.
    'src/routes/data.remote.js': 'export const getData = () => { return 1; };\n',
    // A + in the middle of the basename is not a route module.
    'src/routes/foo+bar.js': 'export function fooBar() { return 3; }\n',
  });
  const findings = scan(dir).findings;
  for (const symbol of ['load', 'GET']) {
    const f = findings.find((x) => x.symbol === symbol);
    assert.ok(f, `${symbol} must have a finding`);
    assert.equal(f.grade, 'KEEP', `the route module's ${symbol} must stay KEEP, got ${f.grade}`);
  }
  assert.equal(findings.find((f) => f.symbol === 'liveHelper'), undefined, 'liveHelper imported by +page.js stays live');
  for (const symbol of ['deadHelper', 'deadConst', 'deadBlogHelper', 'getData', 'fooBar']) {
    const f = findings.find((x) => x.symbol === symbol);
    assert.ok(f, `${symbol} must have a finding`);
    assert.equal(f.grade, 'SAFE', `${symbol} must surface as SAFE, got ${f.grade}`);
  }
  for (const file of ['src/routes/helpers.js', 'src/routes/blog/helpers.js', 'src/routes/data.remote.js', 'src/routes/foo+bar.js']) {
    const f = findings.find((x) => x.category === 'file' && x.file.endsWith(file));
    assert.ok(f, `${file} must get a file finding`);
    assert.equal(f.grade, 'SAFE', `${file} must surface as a SAFE file, got ${f.grade}`);
  }
  assert.equal(findings.find((f) => f.category === 'file' && path.basename(f.file).startsWith('+')), undefined,
    'no +-prefixed route file may get a file finding');
});

test('batch60: a SvelteKit app next to a plain lib gates routes/ per package', () => {
  const dir = mkRepo({
    'apps/web/package.json': JSON.stringify({ devDependencies: { '@sveltejs/kit': '^2.0.0' } }),
    'apps/web/src/routes/+page.js': 'export function load() { return { title: "home" }; }\n',
    'apps/web/src/routes/helpers.js': 'export function deadWebHelper() { return 1; }\n',
    'apps/lib/package.json': JSON.stringify({ name: 'plain-lib', private: true }),
    'apps/lib/src/routes/+page.js': 'export function load() { return { title: "lib" }; }\n',
    'apps/lib/src/routes/helpers.js': 'export function deadLibHelper() { return 2; }\n',
  });
  const findings = scan(dir).findings;
  const webLoad = findings.find((x) => x.symbol === 'load' && x.file.includes('apps/web/'));
  assert.ok(webLoad, 'the SvelteKit route load must have a finding');
  assert.equal(webLoad.grade, 'KEEP', `the SvelteKit route load must stay KEEP, got ${webLoad.grade}`);
  const webHelper = findings.find((x) => x.symbol === 'deadWebHelper');
  assert.ok(webHelper, 'the SvelteKit plain helper must have a finding');
  assert.equal(webHelper.grade, 'SAFE', `the SvelteKit plain helper must surface as SAFE, got ${webHelper.grade}`);
  // The plain lib has no @sveltejs/kit dep, so even its +-prefixed
  // file is ordinary code — the gate is per package, not per repo.
  const libLoad = findings.find((x) => x.symbol === 'load' && x.file.includes('apps/lib/'));
  assert.ok(libLoad, 'the plain lib load must have a finding');
  assert.equal(libLoad.grade, 'SAFE', `the plain lib's +page.js is ordinary code, got ${libLoad.grade}`);
  const libHelper = findings.find((x) => x.symbol === 'deadLibHelper');
  assert.ok(libHelper, 'the plain lib helper must have a finding');
  assert.equal(libHelper.grade, 'SAFE', `the plain lib helper must surface as SAFE, got ${libHelper.grade}`);
});
