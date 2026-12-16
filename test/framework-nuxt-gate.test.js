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
 * Batch 115: auto-import name credit (src/graph.js). Nuxt
 * registers composables/, utils/ and server/utils/ exports and
 * components/ files by name, so app/server code uses them with
 * no import statement. The graph registers each candidate's
 * exported names (top-level and *​/index files only; a default
 * export under the camelCase filename; index re-exports against
 * the defining file; components under their path-prefixed
 * PascalCase name with duplicate segments removed, `Lazy`
 * resolving to the same component) and adds an import-shaped
 * edge from every referrer that bare-references a registered
 * name — parsed JS/TS in the same package and scope (app names
 * for app code, server names for server code only; a local
 * binding or import shadows the auto-import; a member access
 * earns nothing), and live .vue files (script identifiers,
 * template expressions and tags; a .vue file is live when Nuxt
 * loads it by path, or a parsed/live-.vue referrer imports or
 * tags it). Unreferenced candidates, dead exports in live
 * files, nested non-index candidates, cross-scope names and
 * names referenced only by dead files or unrendered components
 * still surface — the credit is an edge, not an entry
 * directory, so the dead-file cascade decides.
 *
 * Batch 116: nuxt.config reading + .vue SFC parsing (step 3).
 * discover.js reads the exported config object (srcDir /
 * serverDir / dir.* overrides, imports.dirs and
 * nitro.imports.dirs scan directories, imports.autoImport and
 * imports.scan switches, components.dirs, local modules,
 * plugins, serverHandlers, custom aliases,
 * future.compatibilityVersion) and registers the .vue files
 * Nuxt loads by path (app.vue, error.vue, pages, layouts,
 * global components) as entries. graph.js resolves the Nuxt
 * aliases (~/, @/, ~~/, @@/, #shared, #server, config aliases)
 * in import specifiers, registers shared/utils + shared/types
 * and the types/ directories into the name maps, and credits
 * explicit '#imports' / '#imports/server' / '#components'
 * imports through the same registry. src/parse-vue.js parses
 * .vue files (script blocks + template tags and expressions),
 * so explicit .vue imports edge like JS imports, a rendered
 * component is reachable through its renderer's tag edge, and
 * an unrendered component surfaces as a dead file whose imports
 * cascade with it. The .vue raw-text string net is gone: a
 * parsed SFC is searched inside its string literals only.
 *
 * Measured before gating (research 2026-12-16, probe at
 * hidden_files/nuxt-measure-2026-12-16/): 75 findings, 52 SAFE —
 * 15 live files false-SAFE at file level across a Nuxt 4 and a
 * Nuxt 3 package, 2 import cascades from dead-graded entry
 * files, the `vue` dependency REVIEW in every Nuxt package,
 * the auto-imported server util SAFE from parsed code, and app
 * auto-imports REVIEW through the .vue string net. After batch
 * 114: 55 findings, 36 SAFE. After batch 115: 45 findings,
 * 34 SAFE — `formatServer`, `useCounter`, `formatPrice`,
 * `slugify` and `useRoot` credited with no finding, every
 * control unchanged, the plain package byte-identical. After
 * batch 116: 38 findings, 33 SAFE — the config-named plugin,
 * server handler and nested composable live without the string
 * net, the explicit .vue import edges, the shared util is
 * credited, and the planted DeadWidget.vue surfaces SAFE; the
 * plain package stays byte-identical. The web analyzer has no
 * Nuxt pack — the CLI/web divergence on this fixture is pinned
 * in test/web-batch15.test.js, not ported.
 *
 * The fixture `fixtures/framework-nuxt-gate/` holds a Nuxt 4 app
 * (app/ srcDir), a Nuxt 3 app (root srcDir, app/router.options),
 * a config-only app (nuxt.config.ts, no nuxt dependency) and a
 * plain app with the same directory shapes sharing one scan
 * root: the Nuxt apps' framework files must have no file finding
 * and their symbols must be KEEP; nested non-index middleware /
 * plugin / module files, dead code and every plain-app file must
 * surface as SAFE; auto-imported names referenced from live
 * code must have no finding, while unused candidates, shadowed
 * and cross-scope names, member-only names and names referenced
 * only by dead files or unrendered components must surface.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scan } = require('../src/index');
const { nuxtConfigValues } = require('../src/discover');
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

const NUXT_PKG = JSON.stringify({
  name: 'nuxt-app', private: true, type: 'module',
  scripts: { dev: 'nuxt dev' },
  dependencies: { nuxt: '^4.0.0', vue: '^3.5.0' },
});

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
  'SAFE|file|config-app/src/lib/plain-dead.ts|',
  'SAFE|function|config-app/src/lib/plain-dead.ts|plainDead',
  // Batch 116: imports.autoImport: false — a bare useThing()
  // call in app.vue credits nothing.
  'SAFE|file|noauto-app/app/composables/useThing.ts|',
  'SAFE|function|noauto-app/app/composables/useThing.ts|useThing',
  'SAFE|file|nuxt3-app/lib/plain-dead.ts|',
  'SAFE|function|nuxt3-app/lib/plain-dead.ts|plainDead',
  // Batch 116: an unrendered .vue component is a dead file, and
  // the util only it uses cascades with it (both read REVIEW
  // through the raw-text net before .vue parsing).
  'SAFE|file|nuxt4-app/app/components/DeadWidget.vue|',
  'SAFE|file|nuxt4-app/app/utils/dead-widget-util.ts|',
  'SAFE|function|nuxt4-app/app/utils/dead-widget-util.ts|deadWidgetUtil',
  // A nested non-index composable is never registered, even
  // when app.vue calls it (REVIEW through the raw-text net
  // before batch 116; the parsed SFC names it in code, not in a
  // string, so SAFE is the sharper proof).
  'SAFE|file|nuxt4-app/app/composables/nested/useNested.ts|',
  'SAFE|function|nuxt4-app/app/composables/nested/useNested.ts|useNested',
  // Dead imports inside .vue script blocks surface like JS ones.
  'SAFE|import|nuxt4-app/app/pages/index.vue|unusedPageImport',
  'SAFE|function|nuxt4-app/app/composables/useCounter.ts|deadComposableHelper',
  'SAFE|file|nuxt4-app/app/lib/plain-dead.ts|',
  'SAFE|function|nuxt4-app/app/lib/plain-dead.ts|plainDead',
  // Nested non-index files are never registered by Nuxt.
  'SAFE|file|nuxt4-app/app/middleware/nested/deep.ts|',
  'SAFE|file|nuxt4-app/app/plugins/nested/unregistered.ts|',
  'SAFE|file|nuxt4-app/modules/nested/deep.ts|',
  'SAFE|file|nuxt4-app/server/lib/dead.ts|',
  'SAFE|function|nuxt4-app/server/lib/dead.ts|serverDead',
  'SAFE|function|nuxt4-app/server/utils/format.ts|deadServerUtil',
  // Batch 115 controls: unused auto-import candidates surface.
  'SAFE|file|nuxt4-app/app/composables/useUnused.ts|',
  'SAFE|function|nuxt4-app/app/composables/useUnused.ts|useUnused',
  'SAFE|file|nuxt4-app/app/utils/unused-util.ts|',
  'SAFE|function|nuxt4-app/app/utils/unused-util.ts|unusedUtil',
  'SAFE|file|nuxt4-app/server/utils/unused-server.ts|',
  'SAFE|function|nuxt4-app/server/utils/unused-server.ts|unusedServer',
  // A JS component nobody renders surfaces.
  'SAFE|file|nuxt4-app/app/components/UnusedBadge.ts|',
  'SAFE|function|nuxt4-app/app/components/UnusedBadge.ts|UnusedBadge',
  // Referenced only by a dead file: the cascade surfaces both.
  'SAFE|file|nuxt4-app/app/lib/dead-referrer.ts|',
  'SAFE|function|nuxt4-app/app/lib/dead-referrer.ts|deadReferrer',
  'SAFE|file|nuxt4-app/app/utils/dead-ref.ts|',
  'SAFE|function|nuxt4-app/app/utils/dead-ref.ts|deadRefUtil',
  // A local binding shadows the auto-import: utils/shout is not
  // credited by the same-named local in local-shout.ts.
  'SAFE|file|nuxt4-app/app/lib/local-shout.ts|',
  'SAFE|function|nuxt4-app/app/lib/local-shout.ts|localShout',
  'SAFE|function|nuxt4-app/app/lib/local-shout.ts|shout',
  'SAFE|file|nuxt4-app/app/utils/shout.ts|',
  'SAFE|function|nuxt4-app/app/utils/shout.ts|shout',
  // Cross-scope names earn no credit in either direction.
  'SAFE|file|nuxt4-app/app/lib/cross-scope.ts|',
  'SAFE|function|nuxt4-app/app/lib/cross-scope.ts|crossScope',
  'SAFE|file|nuxt4-app/server/utils/server-only.ts|',
  'SAFE|function|nuxt4-app/server/utils/server-only.ts|serverOnlyUtil',
  'SAFE|file|nuxt4-app/app/utils/app-only.ts|',
  'SAFE|function|nuxt4-app/app/utils/app-only.ts|appOnlyUtil',
  // A member access is not a bare reference.
  'SAFE|file|nuxt4-app/server/utils/member-only.ts|',
  'SAFE|function|nuxt4-app/server/utils/member-only.ts|memberOnly',
  // The plain package: same shapes, no Nuxt signal. The bare
  // useThing() call in lib/use-thing-user.ts earns no credit
  // without the gate.
  'SAFE|file|plain-app/components/global/g.ts|',
  'SAFE|function|plain-app/components/global/g.ts|globalThing',
  'SAFE|file|plain-app/composables/useThing.ts|',
  'SAFE|function|plain-app/composables/useThing.ts|useThing',
  'SAFE|file|plain-app/lib/plain-dead.ts|',
  'SAFE|function|plain-app/lib/plain-dead.ts|plainDead',
  'SAFE|file|plain-app/lib/use-thing-user.ts|',
  'SAFE|function|plain-app/lib/use-thing-user.ts|useThingUser',
  'SAFE|file|plain-app/plugins/p.ts|',
  'SAFE|function|plain-app/plugins/p.ts|plugin',
  'SAFE|file|plain-app/router.options.ts|',
  // Batch 116 plain Vue package (vue dependency, no Nuxt): an
  // unimported component is a dead file and its util cascades;
  // a dead import in App.vue surfaces.
  'SAFE|file|plain-vue-app/src/components/DeadComp.vue|',
  'SAFE|file|plain-vue-app/src/lib/dead-only.ts|',
  'SAFE|function|plain-vue-app/src/lib/dead-only.ts|deadOnlyHelper',
  'SAFE|import|plain-vue-app/src/App.vue|deadImport',
]);

const EXPECTED_REVIEW = new Set([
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
  // The plain app's handler symbol is named by the
  // './server/custom-handler.ts' string in the Nuxt 4 config
  // (the name-based string net cannot tell the two handlers
  // apart); scanned as its own root below it is SAFE.
  'REVIEW|file|plain-app/server/api/hello.ts|',
  'REVIEW|function|plain-app/server/api/hello.ts|handler',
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
  // Batch 116: a nested module named only by the config's
  // modules list is an entry (its unlisted nested sibling
  // modules/nested/deep.ts stays SAFE above).
  'KEEP|method|nuxt4-app/modules/nested/config-mod.ts|setup',
  'KEEP|method|nuxt4-app/modules/top-mod.ts|setup',
  'KEEP|method|nuxt4-app/server/tasks/db/seed.ts|run',
]);

test('batch116: the nuxt gate fixture grades exactly (76 findings)', () => {
  const result = scan(path.join(ROOT, 'fixtures/framework-nuxt-gate'), {});
  const keys = keysOf(result);
  assert.equal(result.findings.length, 76,
    `exactly 76 findings, got: ${JSON.stringify([...keys].sort())}`);
  assert.deepEqual(new Set([...keys].filter((k) => k.startsWith('SAFE|'))), EXPECTED_SAFE);
  assert.deepEqual(new Set([...keys].filter((k) => k.startsWith('REVIEW|'))), EXPECTED_REVIEW);
  assert.deepEqual(new Set([...keys].filter((k) => k.startsWith('KEEP|'))), EXPECTED_KEEP);
});

test('batch115: auto-imported names referenced from live code have no finding', () => {
  const result = scan(path.join(ROOT, 'fixtures/framework-nuxt-gate'), {});
  const credited = {
    'nuxt4-app/app/composables/useCounter.ts': 'useCounter', // called from app.vue script
    'nuxt4-app/app/composables/nested/use-flag.ts': 'useFlag', // live only through the composables/index.ts re-export
    'nuxt4-app/app/composables/use-theme/index.ts': 'useTheme', // */index candidate, called from app.vue
    'nuxt4-app/app/utils/format-price.ts': 'formatPrice', // default export, used in a template expression
    'nuxt4-app/app/utils/slugify.ts': 'slugify', // used only inside MyButton.vue, tagged <my-button> in app.vue
    'nuxt4-app/app/utils/base-card-label.ts': 'baseCardLabel', // used only inside base/BaseCard.vue, tagged <LazyBaseCard>
    'nuxt4-app/app/components/StatBadge.ts': 'StatBadge', // JS component credited by its template tag
    'nuxt4-app/server/utils/format.ts': 'formatServer', // called from parsed server code
    'nuxt3-app/composables/useRoot.ts': 'useRoot', // root-layout srcDir, called from app.vue
    // Batch 116: config-named and .vue-edge credits.
    'nuxt4-app/app/extra/useExtra.ts': 'useExtra', // imports.dirs '~/extra/**'
    'nuxt4-app/shared/utils/shared-format.ts': 'sharedFormat', // shared auto-import, called from server code
    'nuxt4-app/shared/types/api-types.ts': 'ApiResult', // shared type, used as an annotation in server code
    'nuxt4-app/app/lib/page-helper.ts': 'pageHelper', // explicit import from a .vue page (a real edge now)
    'nuxt4-app/app/lib/alias-util.ts': 'aliasUtil', // '~/' alias import from a .vue page
    'nuxt4-app/app/utils/explicit-only.ts': 'explicitOnly', // explicit '#imports' import in middleware
    'config-app/src/composables/nested/useDeep.ts': 'useDeep', // custom srcDir + imports.dirs '~/composables/**'
    'config-app/src/lib/alias-helper.ts': 'aliasHelper', // custom `lib` alias from nuxt.config
    'noauto-app/app/utils/use-explicit.ts': 'useExplicit', // '#imports' with autoImport: false
  };
  for (const [file, symbol] of Object.entries(credited)) {
    assert.equal(result.findings.some((f) => f.file === file && f.category === 'file'), false,
      `${file} must have no file finding`);
    assert.equal(result.findings.some((f) => f.file === file && f.symbol === symbol), false,
      `${symbol} in ${file} must be credited (no symbol finding)`);
  }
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
    // Batch 116: config-named entries and .vue entries.
    'nuxt4-app/app/plugins/nested/only-config.ts',
    'nuxt4-app/modules/nested/config-mod.ts',
    'nuxt4-app/server/custom-handler.ts',
    'nuxt4-app/app/app.vue',
    'nuxt4-app/app/pages/index.vue',
    'nuxt4-app/app/components/MyButton.vue', // rendered by app.vue's tag edge
    'nuxt4-app/app/components/base/BaseCard.vue',
    'config-app/src/app.vue',
    'config-app/src/views/home.vue', // dir.pages override
    'config-app/src/plugins/only-config.ts', // { src } plugin form
    'noauto-app/app/components/TagBadge.vue', // component registration survives autoImport: false
    'plain-vue-app/src/App.vue', // imported by the main.ts entry
    'plain-vue-app/src/components/LiveComp.vue',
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
    'SAFE|file|composables/useThing.ts|',
    'SAFE|function|composables/useThing.ts|useThing',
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
  assert.equal(keys.has('SAFE|function|server/utils/format.ts|formatServer'), false,
    'batch 115: the auto-imported server util is credited when scanned alone too');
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

// --- Batch 115: auto-import name credit shapes ----------------------------

test('batch115: a composable calling another composable credits it (parsed to parsed)', () => {
  const dir = mkRepo({
    'package.json': NUXT_PKG,
    'app/app.vue': '<script setup lang="ts">\nconst a = useA()\n</script>\n<template><div>{{ a }}</div></template>\n',
    'app/composables/useA.ts': 'export function useA() { return useB() }\n',
    'app/composables/useB.ts': 'export function useB() { return 1 }\n\nexport function deadB() { return 2 }\n',
  });
  const keys = keysOf(scan(dir, {}));
  assert.equal(keys.has('SAFE|function|app/composables/useB.ts|useB'), false,
    'useB is credited through useA, itself credited from app.vue');
  assert.equal(keys.has('SAFE|file|app/composables/useB.ts|'), false);
  assert.ok(keys.has('SAFE|function|app/composables/useB.ts|deadB'),
    'the dead export in the credited file still surfaces');
});

test('batch115: a default export registers under the camelCase filename, not its local name', () => {
  const dir = mkRepo({
    'package.json': NUXT_PKG,
    'app/app.vue': '<script setup lang="ts">\nconst p = formatPrice(5)\nconst q = internalName(5)\n</script>\n<template><div>{{ p }} {{ q }}</div></template>\n',
    'app/utils/format-price.ts': 'export default function internalName(value: number) { return String(value) }\n',
  });
  const keys = keysOf(scan(dir, {}));
  assert.equal([...keys].some((k) => k.includes('format-price')), false,
    'formatPrice (the filename name) credits the default export; the local name is not a second registration');
});

test('batch115: an import of the same name shadows the auto-import', () => {
  const dir = mkRepo({
    'package.json': NUXT_PKG,
    'app/pages/index.vue': '<script setup lang="ts">\nimport { slugify } from \'../lib/slugify-impl\'\nconst s = slugify(\'x\')\n</script>\n<template><div>{{ s }}</div></template>\n',
    'app/lib/slugify-impl.ts': 'export function slugify(t: string) { return t }\n',
    'app/utils/slugify.ts': 'export function slugify(t: string) { return t.toLowerCase() }\n',
  });
  const keys = keysOf(scan(dir, {}));
  // SAFE is the proof the shadowed candidate earned no credit:
  // the parsed page names slugify in code (its import local),
  // not in a string, so no string net holds the candidate up.
  assert.ok(keys.has('SAFE|function|app/utils/slugify.ts|slugify'),
    'the page imports its own slugify, so the auto-import candidate earns no credit');
  assert.equal([...keys].some((k) => k.includes('slugify-impl')), false,
    'batch 116: the explicitly imported implementation is live through the real .vue import edge');
});

test('batch115: a component imported explicitly by alias lends its references', () => {
  const dir = mkRepo({
    'package.json': NUXT_PKG,
    'app/pages/index.vue': '<script setup lang="ts">\nimport Panel from \'~/components/Panel.vue\'\n</script>\n<template><Panel /></template>\n',
    'app/components/Panel.vue': '<script setup lang="ts">\nconst label = panelLabel()\n</script>\n<template><section>{{ label }}</section></template>\n',
    'app/utils/panel-label.ts': 'export function panelLabel() { return \'panel\' }\n',
  });
  const keys = keysOf(scan(dir, {}));
  assert.equal([...keys].some((k) => k.includes('panel-label')), false,
    'Panel.vue is live through the explicit alias import, so its auto-import reference credits panelLabel');
});

test('batch115: component names dedupe path segments and skip grouping directories', () => {
  const dir = mkRepo({
    'package.json': NUXT_PKG,
    'app/app.vue': '<template><div><BaseCard /><FormInput /><GroupedWidget /></div></template>\n',
    'app/components/base/BaseCard.vue': '<script setup lang="ts">\nconst a = cardLabel()\n</script>\n<template><div>{{ a }}</div></template>\n',
    'app/components/form/FormInput.vue': '<script setup lang="ts">\nconst b = inputLabel()\n</script>\n<template><div>{{ b }}</div></template>\n',
    'app/components/(group)/GroupedWidget.vue': '<script setup lang="ts">\nconst c = widgetLabel()\n</script>\n<template><div>{{ c }}</div></template>\n',
    'app/utils/card-label.ts': 'export function cardLabel() { return 1 }\n',
    'app/utils/input-label.ts': 'export function inputLabel() { return 1 }\n',
    'app/utils/widget-label.ts': 'export function widgetLabel() { return 1 }\n',
  });
  const keys = keysOf(scan(dir, {}));
  for (const util of ['card-label', 'input-label', 'widget-label']) {
    assert.equal([...keys].some((k) => k.includes(util)), false,
      `${util} credited: its component is live under the deduplicated/grouped name`);
  }
});

test('batch115: a same-named method does not shadow the auto-import', () => {
  const dir = mkRepo({
    'package.json': NUXT_PKG,
    'app/middleware/auth.ts': 'import { callIt } from \'../lib/holder\'\nexport default defineNuxtRouteMiddleware(() => callIt())\n',
    'app/composables/useThing.ts': 'export function useThing() { return 1 }\n',
    'app/lib/holder.ts': 'export class Holder { useThing() { return 2 } }\nexport function callIt() { return useThing() }\n',
  });
  const keys = keysOf(scan(dir, {}));
  assert.equal(keys.has('SAFE|function|app/composables/useThing.ts|useThing'), false,
    'a bare useThing() call resolves to the auto-import, never to Holder.useThing');
});

test('batch115: nuxt.config is not an auto-import referrer', () => {
  const dir = mkRepo({
    'package.json': NUXT_PKG,
    'nuxt.config.ts': 'export default defineNuxtConfig({})\nconst x = configOnlyUtil()\n',
    'app/app.vue': '<template><div>Home</div></template>\n',
    'app/utils/config-only.ts': 'export function configOnlyUtil() { return 1 }\n',
  });
  const keys = keysOf(scan(dir, {}));
  assert.ok(keys.has('SAFE|function|app/utils/config-only.ts|configOnlyUtil'),
    'the config loads before the auto-import transform exists, so its bare call credits nothing');
});

// --- Batch 116: nuxt.config reading + .vue parsing ------------------------

test('batch116: nuxtConfigValues reads the exported config object only', () => {
  const values = nuxtConfigValues(`
    const decoy = { plugins: ['./decoy.ts'], srcDir: 'decoy/' }
    // plugins: ['./commented.ts']
    export default defineNuxtConfig({
      srcDir: 'src/',
      serverDir: 'api-server/',
      dir: { pages: 'views' },
      imports: { dirs: ['~/composables/**'], autoImport: false },
      nitro: { imports: { dirs: ['#server/extra/**'] } },
      components: { dirs: [{ path: '~/widgets', prefix: 'W', pathPrefix: false }] },
      modules: ['./modules/local', ['@nuxtjs/tailwindcss', {}], '~~/modules/nested/mod'],
      plugins: ['~/plugins/a.ts', { src: '~/plugins/b.ts', mode: 'client' }],
      serverHandlers: [{ route: '/x', handler: './server/x.ts' }],
      alias: { lib: './src/lib', img: fileURLToPath(new URL('./assets/img', import.meta.url)) },
      future: { compatibilityVersion: 4 },
      env: { plugins: ['./env-decoy.ts'] },
    })
  `, '/repo');
  assert.equal(values.srcDir, 'src/');
  assert.equal(values.serverDir, 'api-server/');
  assert.equal(values.dir.pages, 'views');
  assert.deepEqual(values.importsDirs, ['~/composables/**']);
  assert.equal(values.autoImport, false);
  assert.deepEqual(values.nitroImportsDirs, ['#server/extra/**']);
  assert.deepEqual(values.componentsDirs, [{ path: '~/widgets', prefix: 'W', pathPrefix: false, global: false }]);
  assert.deepEqual(values.modules, ['./modules/local', '@nuxtjs/tailwindcss', '~~/modules/nested/mod']);
  assert.deepEqual(values.plugins, ['~/plugins/a.ts', '~/plugins/b.ts']);
  assert.deepEqual(values.serverHandlers, ['./server/x.ts']);
  assert.equal(values.aliases.get('lib'), './src/lib');
  assert.equal(values.aliases.get('img'), './assets/img');
  assert.equal(values.compatVersion, 4);
});

test('batch116: nuxtConfigValues reads plain and identifier config shapes', () => {
  const plain = nuxtConfigValues(`export default { plugins: ['./p.ts'] }\n`, '/repo');
  assert.deepEqual(plain.plugins, ['./p.ts']);
  const ident = nuxtConfigValues(`
    const config = { serverHandlers: [{ handler: './h.ts' }] }
    export default defineNuxtConfig(config)
  `, '/repo');
  assert.deepEqual(ident.serverHandlers, ['./h.ts']);
  const empty = nuxtConfigValues(`export default defineNuxtConfig({})\n`, '/repo');
  assert.equal(empty.componentsDirs, null, 'no components key keeps the default components dir');
  assert.equal(empty.autoImport, true);
});

test('batch116: a custom srcDir and serverDir move the gate', () => {
  const dir = mkRepo({
    'package.json': NUXT_PKG,
    'nuxt.config.ts': `export default defineNuxtConfig({ srcDir: 'src/', serverDir: 'backend/' })\n`,
    'src/app.vue': '<template><div>Home</div></template>\n',
    'src/middleware/auth.ts': 'export default defineNuxtRouteMiddleware(() => undefined)\n',
    'app/middleware/root.ts': 'export default defineNuxtRouteMiddleware(() => undefined)\n',
    'backend/api/hello.ts': 'export default defineEventHandler(() => ({}))\n',
    'server/api/old.ts': 'export default defineEventHandler(() => ({}))\n',
  });
  const keys = keysOf(scan(dir, {}));
  assert.equal(keys.has('SAFE|file|src/middleware/auth.ts|'), false,
    'middleware resolves under the configured srcDir');
  assert.ok(keys.has('SAFE|file|app/middleware/root.ts|'),
    'the conventional app/ directory is not scanned once srcDir moves');
  assert.equal(keys.has('SAFE|file|backend/api/hello.ts|'), false,
    'server routes resolve under the configured serverDir');
  assert.ok(keys.has('SAFE|file|server/api/old.ts|'),
    'the conventional server/ directory is not scanned once serverDir moves');
});

test('batch116: components.dirs [] disables component registration; a custom dir registers with its prefix', () => {
  const dir = mkRepo({
    'package.json': NUXT_PKG,
    'nuxt.config.ts': `export default defineNuxtConfig({
      components: { dirs: [{ path: '~/widgets', prefix: 'W' }] },
    })\n`,
    'app/app.vue': '<template><div><WPanel /><PlainBadge /></div></template>\n',
    'app/widgets/Panel.vue': '<script setup lang="ts">\nconst a = panelLabel()\n</script>\n<template><div>{{ a }}</div></template>\n',
    'app/components/PlainBadge.vue': '<script setup lang="ts">\nconst b = badgeLabel()\n</script>\n<template><div>{{ b }}</div></template>\n',
    'app/utils/panel-label.ts': 'export function panelLabel() { return 1 }\n',
    'app/utils/badge-label.ts': 'export function badgeLabel() { return 1 }\n',
  });
  const keys = keysOf(scan(dir, {}));
  assert.equal([...keys].some((k) => k.includes('panel-label')), false,
    'the prefixed custom-dir component is live under its WPanel tag');
  assert.ok(keys.has('SAFE|file|app/components/PlainBadge.vue|'),
    'a provided components.dirs list replaces the default ~/components dir');
  assert.ok(keys.has('SAFE|function|app/utils/badge-label.ts|badgeLabel'),
    'the unregistered component cascades to its util');
});

test('batch116: imports.scan false registers nothing, not even for #imports', () => {
  const dir = mkRepo({
    'package.json': NUXT_PKG,
    'nuxt.config.ts': `export default defineNuxtConfig({ imports: { scan: false } })\n`,
    'app/pages/index.vue': `<script setup lang="ts">\nimport { useThing } from '#imports'\nconst t = useThing()\n</script>\n<template><div>{{ t }}</div></template>\n`,
    'app/composables/useThing.ts': 'export function useThing() { return 1 }\n',
  });
  const keys = keysOf(scan(dir, {}));
  assert.ok(keys.has('SAFE|function|app/composables/useThing.ts|useThing'),
    'with the project scan off, #imports does not export the project composable');
});

test('batch116: Nuxt 3 shared auto-imports need compatibilityVersion 4', () => {
  const files = {
    'package.json': JSON.stringify({
      name: 'n3', private: true, type: 'module',
      dependencies: { nuxt: '^3.17.0', vue: '^3.5.0' },
    }),
    'server/api/hello.ts': 'export default defineEventHandler(() => sharedFormat())\n',
    'shared/utils/shared-format.ts': 'export function sharedFormat() { return 1 }\n',
  };
  const noCompat = keysOf(scan(mkRepo({
    ...files,
    'nuxt.config.ts': 'export default defineNuxtConfig({})\n',
  }), {}));
  assert.ok(noCompat.has('SAFE|function|shared/utils/shared-format.ts|sharedFormat'),
    'Nuxt 3 without the compat flag does not auto-import shared utils');
  const compat = keysOf(scan(mkRepo({
    ...files,
    'nuxt.config.ts': 'export default defineNuxtConfig({ future: { compatibilityVersion: 4 } })\n',
  }), {}));
  assert.equal(compat.has('SAFE|function|shared/utils/shared-format.ts|sharedFormat'), false,
    'compatibilityVersion 4 turns the shared auto-imports on');
});

test('batch116: a plain Vue app grades .vue files through real import edges', () => {
  const result = scan(path.join(ROOT, 'fixtures/framework-nuxt-gate/plain-vue-app'), {});
  const keys = keysOf(result);
  assert.ok(keys.has('SAFE|file|src/components/DeadComp.vue|'),
    'an unimported component in a plain Vue app is a dead file');
  assert.ok(keys.has('SAFE|function|src/lib/dead-only.ts|deadOnlyHelper'),
    'its util cascades with it');
  assert.ok(keys.has('SAFE|import|src/App.vue|deadImport'),
    'a dead import inside a .vue script block surfaces');
  assert.equal([...keys].some((k) => k.includes('LiveComp')), false,
    'the imported component is live');
  assert.equal(result.findings.some((f) => f.category === 'dependency'), false,
    'vue is imported by main.ts, so no dependency finding');
});

test('batch116: a .vue template expression is parsed, not identifier-scanned', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({
      name: 'vue-app', private: true, type: 'module',
      dependencies: { vue: '^3.5.0' },
    }),
    'src/main.ts': `import { createApp } from 'vue'\nimport App from './App.vue'\ncreateApp(App).mount('#app')\n`,
    'src/App.vue': `<script setup lang="ts">\nconst counter = { count: 1 }\n</script>\n<template><div :class="{ count: isOn }">{{ counter.count }}</div></template>\n`,
    'src/lib/count.ts': 'export function count() { return 1 }\n',
    'src/lib/is-on.ts': 'export function isOn() { return true }\n',
  });
  const keys = keysOf(scan(dir, {}));
  // `count` appears only as an object key and a member name in
  // the template: no bare reference, no string mention (the
  // parsed SFC is searched inside string literals only), so the
  // dead util grades SAFE — an identifier scan would have held
  // it at REVIEW.
  assert.ok(keys.has('SAFE|function|src/lib/count.ts|count'),
    'a member/object-key name in a template expression is not a reference');
});

test('batch116: --fix removes a dead import from a .vue script block and deletes the dead component', () => {
  const { applyFix } = require('../src/fix');
  const dir = mkRepo({
    'package.json': JSON.stringify({
      name: 'vue-app', private: true, type: 'module',
      dependencies: { vue: '^3.5.0' },
    }),
    'src/main.ts': `import { createApp } from 'vue'\nimport App from './App.vue'\ncreateApp(App).mount('#app')\n`,
    'src/App.vue': `<script setup lang="ts">\nimport { liveHelper, deadImport } from './lib/helpers'\nconst label = liveHelper()\n</script>\n<template><main>{{ label }}</main></template>\n`,
    'src/lib/helpers.ts': 'export function liveHelper() { return 1 }\nexport function deadImport() { return 2 }\n',
    'src/components/DeadComp.vue': '<template><aside>dead</aside></template>\n',
  });
  const result = scan(dir, {});
  const fixed = applyFix(dir, result.graph, result.findings.filter((f) => f.grade === 'SAFE'));
  assert.ok(fixed.appliedCount >= 2, `fix removes the dead import and file, got ${JSON.stringify(fixed)}`);
  const appVue = fs.readFileSync(path.join(dir, 'src/App.vue'), 'utf8');
  assert.ok(appVue.includes(`import { liveHelper } from './lib/helpers'`),
    'the live specifier survives; the rebased range removed only the dead one');
  assert.equal(fs.existsSync(path.join(dir, 'src/components/DeadComp.vue')), false,
    'the dead component file is deleted');
});
