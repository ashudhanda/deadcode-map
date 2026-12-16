'use strict';

/**
 * Batch 114: Nuxt framework-resolved files are entries only when
 * the file's nearest package is a Nuxt app — a `nuxt` /
 * `nuxt-nightly` dependency or a `nuxt.config.*` file. Nuxt loads
 * route middleware and plugins by filename (top-level and
 * *​/index only), local modules from `modules/` (`modules/*.ts`
 * and `modules/*​/index.ts` auto-register), `router.options` by
 * path, global components from `components/global/`, and the
 * Nitro server directories (`server/api`, `server/routes`,
 * `server/middleware`, `server/plugins`, `server/tasks`,
 * recursive) — nothing in the repo imports them. The file rules
 * live in src/discover.js (nuxtDirs, same per-package walk as
 * batches 55/56/59/60/63; srcDir is `app/` when it holds srcDir
 * markers — the Nuxt 4 layout — and the package root otherwise,
 * the Nuxt 3 layout whose `app/` holds only router.options); the
 * symbol keeps live in frameworks/nuxt.json, which receives the
 * same registrations as computed entry patterns, so a file and
 * its symbols never split. The pack also credits the `vue`
 * dependency (keepDependencies): Nuxt consumes it through its
 * runtime and the SFC compiler, so app code never imports it.
 *
 * Measured before gating (research 2026-12-16, probe at
 * hidden_files/nuxt-measure-2026-12-16/): 75 findings, 52 SAFE —
 * 15 live files false-SAFE at file level across a Nuxt 4 and a
 * Nuxt 3 package, 2 import cascades from dead-graded entry
 * files, and the `vue` dependency REVIEW in every Nuxt package.
 * After this batch: 55 findings, 36 SAFE — every false SAFE
 * gone, every control unchanged, the plain package byte-identical.
 * Auto-imported composables/utils names still grade as before
 * (REVIEW through the .vue string net, SAFE from parsed server
 * code): name credit is the next measured step, deliberately not
 * an entry directory, so unused candidates keep surfacing. The
 * web analyzer has no Nuxt pack — the CLI/web divergence on this
 * fixture is pinned in test/web-batch15.test.js, not ported.
 *
 * The fixture `fixtures/framework-nuxt-gate/` holds a Nuxt 4 app
 * (app/ srcDir), a Nuxt 3 app (root srcDir, app/router.options),
 * a config-only app (nuxt.config.ts, no nuxt dependency) and a
 * plain app with the same directory shapes sharing one scan
 * root: the Nuxt apps' framework files must have no file finding
 * and their symbols must be KEEP; nested non-index middleware /
 * plugin / module files, dead code and every plain-app file must
 * surface as SAFE; the auto-imported server util still surfaces
 * SAFE (step 2 owns it).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scan } = require('../src/index');
const { loadFrameworks, packApplies, frameworkKeepsDependency } = require('../src/rules/frameworks');

const ROOT = path.join(__dirname, '..');
const PACKS = loadFrameworks(path.join(ROOT, 'frameworks'));
const NUXT_PACK = PACKS.find((p) => p._file === 'nuxt.json');
assert.ok(NUXT_PACK, 'nuxt.json pack must load');

function mkRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-b114-'));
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

function keysOf(result) {
  return new Set(result.findings.map(key));
}

// --- Unit: packApplies + keepDependencies for nuxt.json ---------------

test('batch114: nuxt.json applies on a nuxt dependency, nuxt-nightly, or a nuxt.config file', () => {
  const noSignal = { deps: new Set(), keywords: new Set(), configFiles: new Set() };
  assert.equal(packApplies(NUXT_PACK, noSignal), false);
  assert.equal(packApplies(NUXT_PACK, { deps: new Set(['nuxt']), keywords: new Set(), configFiles: new Set() }), true);
  assert.equal(packApplies(NUXT_PACK, { deps: new Set(['nuxt-nightly']), keywords: new Set(), configFiles: new Set() }), true,
    'the nightly channel is the same framework');
  assert.equal(packApplies(NUXT_PACK, { deps: new Set(), keywords: new Set(), configFiles: new Set(['nuxt.config.ts']) }), true,
    'a nuxt.config.* file alone identifies the app (the config-only control)');
  assert.equal(packApplies(NUXT_PACK, { deps: new Set(['vue']), keywords: new Set(), configFiles: new Set() }), false,
    'vue alone is not Nuxt — a plain Vue package must not inherit the gate');
});

test('batch114: nuxt.json credits the vue dependency, and only vue', () => {
  assert.equal(frameworkKeepsDependency([NUXT_PACK], 'vue'), 'nuxt.json');
  assert.equal(frameworkKeepsDependency([NUXT_PACK], 'nuxt'), null,
    'the nuxt dependency itself is named by the dev/build scripts, not credited here');
  assert.equal(frameworkKeepsDependency([], 'vue'), null);
});

// --- End to end: the gate fixture ---------------------------------------

const EXPECTED_SAFE = new Set([
  'SAFE|file|nuxt3-app/lib/plain-dead.ts|',
  'SAFE|function|nuxt3-app/lib/plain-dead.ts|plainDead',
  'SAFE|function|nuxt4-app/app/composables/useCounter.ts|deadComposableHelper',
  'SAFE|file|nuxt4-app/app/lib/plain-dead.ts|',
  'SAFE|function|nuxt4-app/app/lib/plain-dead.ts|plainDead',
  // Nested non-index files are never registered by Nuxt.
  'SAFE|file|nuxt4-app/app/middleware/nested/deep.ts|',
  'SAFE|file|nuxt4-app/app/plugins/nested/unregistered.ts|',
  'SAFE|file|nuxt4-app/modules/nested/deep.ts|',
  'SAFE|file|nuxt4-app/server/lib/dead.ts|',
  'SAFE|function|nuxt4-app/server/lib/dead.ts|serverDead',
  // Auto-import name credit is step 2: the server util called
  // without an import still surfaces (the measured gap this
  // batch deliberately leaves for the name-credit mechanism).
  'SAFE|file|nuxt4-app/server/utils/format.ts|',
  'SAFE|function|nuxt4-app/server/utils/format.ts|formatServer',
  'SAFE|function|nuxt4-app/server/utils/format.ts|deadServerUtil',
  // The plain package: same shapes, no Nuxt signal.
  'SAFE|file|plain-app/components/global/g.ts|',
  'SAFE|function|plain-app/components/global/g.ts|globalThing',
  'SAFE|file|plain-app/lib/plain-dead.ts|',
  'SAFE|function|plain-app/lib/plain-dead.ts|plainDead',
  'SAFE|file|plain-app/plugins/p.ts|',
  'SAFE|function|plain-app/plugins/p.ts|plugin',
  'SAFE|file|plain-app/router.options.ts|',
  'SAFE|file|plain-app/server/api/hello.ts|',
  'SAFE|function|plain-app/server/api/hello.ts|handler',
]);

const EXPECTED_REVIEW = new Set([
  // Called only from a .vue page: the raw-text string net demotes
  // it to REVIEW until auto-import name credit lands (step 2).
  'REVIEW|file|nuxt4-app/app/composables/useCounter.ts|',
  'REVIEW|function|nuxt4-app/app/composables/useCounter.ts|useCounter',
  // The nested module's setup method is named by the live
  // modules' setup methods through the string net; its file is
  // SAFE (above), which is the sharp proof.
  'REVIEW|method|nuxt4-app/modules/nested/deep.ts|setup',
  // In the whole-fixture scan the plain app's auth middleware and
  // module read REVIEW through string mentions in the Nuxt apps
  // (definePageMeta middleware: 'auth'); scanned as its own root
  // below they are SAFE, which is the gate proof.
  'REVIEW|file|plain-app/middleware/auth.ts|',
  'REVIEW|function|plain-app/middleware/auth.ts|auth',
  'REVIEW|function|plain-app/modules/mod/index.ts|mod',
  'REVIEW|method|plain-app/router.options.ts|scrollBehavior',
]);

const EXPECTED_KEEP = new Set([
  'KEEP|method|nuxt3-app/app/router.options.ts|scrollBehavior',
  'KEEP|function|nuxt4-app/app/components/global/global-helper.ts|globalHelper',
  // The planted dead export inside a gated middleware file
  // grades KEEP: the pack keeps the whole module, the accepted
  // trade-off (same as the SvelteKit hooks files, batch 63).
  'KEEP|function|nuxt4-app/app/middleware/auth.ts|deadMiddlewareHelper',
  'KEEP|method|nuxt4-app/app/router.options.ts|scrollBehavior',
  'KEEP|method|nuxt4-app/modules/local-mod/index.ts|setup',
  'KEEP|method|nuxt4-app/modules/top-mod.ts|setup',
  'KEEP|method|nuxt4-app/server/tasks/db/seed.ts|run',
]);

test('batch114: the nuxt gate fixture grades exactly (36 findings)', () => {
  const result = scan(path.join(ROOT, 'fixtures/framework-nuxt-gate'), {});
  const keys = keysOf(result);
  assert.equal(result.findings.length, 36,
    `exactly 36 findings, got: ${JSON.stringify([...keys].sort())}`);
  assert.deepEqual(new Set([...keys].filter((k) => k.startsWith('SAFE|'))), EXPECTED_SAFE);
  assert.deepEqual(new Set([...keys].filter((k) => k.startsWith('REVIEW|'))), EXPECTED_REVIEW);
  assert.deepEqual(new Set([...keys].filter((k) => k.startsWith('KEEP|'))), EXPECTED_KEEP);
});

test('batch114: framework files have no file finding in any Nuxt package', () => {
  const result = scan(path.join(ROOT, 'fixtures/framework-nuxt-gate'), {});
  const fileFindings = new Set(
    result.findings.filter((f) => f.category === 'file').map((f) => f.file),
  );
  for (const file of [
    'nuxt4-app/app/middleware/auth.ts',
    'nuxt4-app/app/middleware/analytics.global.ts',
    'nuxt4-app/app/middleware/group/index.ts',
    'nuxt4-app/app/plugins/analytics.client.ts',
    'nuxt4-app/app/plugins/nested/index.ts',
    'nuxt4-app/app/router.options.ts',
    'nuxt4-app/app/lib/auth-check.ts', // live only through the middleware entry
    'nuxt4-app/app/components/global/global-helper.ts',
    'nuxt4-app/modules/local-mod/index.ts',
    'nuxt4-app/modules/top-mod.ts',
    'nuxt4-app/server/api/hello.ts',
    'nuxt4-app/server/api/nested/deep.ts',
    'nuxt4-app/server/routes/sitemap.ts',
    'nuxt4-app/server/middleware/log.ts',
    'nuxt4-app/server/plugins/nitro-setup.ts',
    'nuxt4-app/server/tasks/db/seed.ts',
    'nuxt4-app/server/utils/db.ts', // live only through the api entry
    'nuxt3-app/middleware/auth.ts',
    'nuxt3-app/plugins/boot.ts',
    'nuxt3-app/app/router.options.ts',
    'nuxt3-app/server/api/hi.ts',
    'config-only-app/middleware/auth.ts',
    'config-only-app/server/api/x.ts',
  ]) {
    assert.equal(fileFindings.has(file), false, `${file} must be a framework entry (no file finding)`);
  }
});

// --- Standalone packages: the gate and the vue credit -------------------

test('batch114: scanned alone, the plain package surfaces every shape SAFE and reports vue', () => {
  const result = scan(path.join(ROOT, 'fixtures/framework-nuxt-gate/plain-app'), {});
  const keys = keysOf(result);
  for (const k of [
    'SAFE|file|middleware/auth.ts|',
    'SAFE|function|middleware/auth.ts|auth',
    // No file finding for modules/mod/index.ts: `index` is an
    // entry basename everywhere; the SAFE symbol is the proof
    // the Nuxt gate did not keep it.
    'SAFE|function|modules/mod/index.ts|mod',
    'SAFE|file|server/api/hello.ts|',
    'SAFE|function|server/api/hello.ts|handler',
    'REVIEW|dependency|package.json|vue',
  ]) {
    assert.ok(keys.has(k), `plain-app alone: ${k} present`);
  }
});

test('batch114: scanned alone, the Nuxt 4 package credits vue and keeps its entries', () => {
  const result = scan(path.join(ROOT, 'fixtures/framework-nuxt-gate/nuxt4-app'), {});
  assert.equal(result.findings.some((f) => f.category === 'dependency'), false,
    'no dependency finding: nuxt is named by the scripts, vue is framework-consumed');
  const keys = keysOf(result);
  assert.ok(keys.has('KEEP|function|app/middleware/auth.ts|deadMiddlewareHelper'));
  assert.ok(keys.has('SAFE|file|app/middleware/nested/deep.ts|'));
});

test('batch114: a config-only Nuxt package (no nuxt dependency) still gates and credits vue', () => {
  const result = scan(path.join(ROOT, 'fixtures/framework-nuxt-gate/config-only-app'), {});
  assert.equal(result.findings.length, 0,
    `config-only app is clean, got: ${JSON.stringify(result.findings.map(key))}`);
});

// --- srcDir detection -----------------------------------------------------

test('batch114: a Nuxt 3 app/ holding only router.options is not a srcDir', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({ name: 'n3', private: true, dependencies: { nuxt: '^3.0.0', vue: '^3.5.0' } }),
    'app/router.options.ts': 'export default { scrollBehavior() { return { top: 0 } } }\n',
    'middleware/auth.ts': 'export default defineNuxtRouteMiddleware(() => undefined)\n',
    'plugins/boot.ts': 'export default defineNuxtPlugin(() => undefined)\n',
    'components/global/g.ts': 'export function globalThing() { return 1 }\n',
  });
  const keys = keysOf(scan(dir, {}));
  assert.equal(keys.has('SAFE|file|middleware/auth.ts|'), false,
    'root middleware is the entry in the Nuxt 3 layout');
  assert.equal(keys.has('SAFE|file|plugins/boot.ts|'), false,
    'root plugins are entries in the Nuxt 3 layout');
  assert.ok(keys.has('KEEP|method|app/router.options.ts|scrollBehavior'),
    'app/router.options is loaded by path in both layouts');
  assert.ok(keys.has('KEEP|function|components/global/g.ts|globalThing'),
    'components/global resolves from the root srcDir');
});

test('batch114: a Nuxt 4 app/ with srcDir markers moves the gate under app/', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({ name: 'n4', private: true, dependencies: { nuxt: '^4.0.0', vue: '^3.5.0' } }),
    'app/pages/index.vue': '<template><p>Home</p></template>\n',
    'app/middleware/auth.ts': 'export default defineNuxtRouteMiddleware(() => undefined)\n',
    'middleware/root.ts': 'export default defineNuxtRouteMiddleware(() => undefined)\n',
    'server/api/hello.py': 'def handler():\n    return {}\n',
  });
  const keys = keysOf(scan(dir, {}));
  assert.equal(keys.has('SAFE|file|app/middleware/auth.ts|'), false,
    'app/middleware is the entry in the Nuxt 4 layout');
  assert.ok(keys.has('SAFE|file|middleware/root.ts|'),
    'a root middleware/ directory is not scanned when srcDir is app/');
  assert.ok(keys.has('SAFE|file|server/api/hello.py|'),
    'Nitro loads only JS/TS from server/ — a .py file there still surfaces');
});
