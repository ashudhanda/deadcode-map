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
 * Batch 117: layers + module runtime (measured in
 * hidden_files/nuxt-layers-modules-measure-2026-12-17/: 75
 * findings, 55 SAFE at batch-116 HEAD — 15 live files
 * false-SAFE: layer composables/components/server utils used
 * by the app, a #layers import, the app util a layer imports
 * through ~/, module imports-dir/components-dir/server-import
 * registrations; 8 more live files REVIEW through the string
 * net only). discover.js resolves layer stacks (layers/*
 * auto-registration with a config, extends local paths and
 * workspace package names, transitive and cycle-guarded;
 * config-less extends targets are layer roots) and reads
 * @nuxt/kit registrations in module files (kit-import gate,
 * createResolver paths): entry forms register exact files,
 * name forms register into consuming packages — a local
 * module credits by name, a separate module package's
 * registered files are its public runtime surface. graph.js
 * credits names over the merged stack in both directions,
 * resolves ~/ in layer files to the top consumer and
 * #layers/<name> to the layer srcDir, and runs server scope
 * over the stack's registered server directories. After:
 * 40 findings, 30 SAFE, every remaining SAFE a control.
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
const { nuxtConfigValues, nuxtModuleRegistrations } = require('../src/discover');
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
  assert.equal(packApplies(NUXT_PACK, { deps: new Set(['@nuxt/kit']), keywords: new Set(), configFiles: new Set() }), true,
    'batch 117: a module package (@nuxt/kit) is a Nuxt package — its registered runtime files keep their symbols');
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
  // Batch 132: the dead import's target now surfaces in the same
  // run through the def-level cascade (imported but never used).
  'SAFE|function|nuxt4-app/app/lib/page-helper.ts|unusedPageImport',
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
  'SAFE|file|plain-app/router.options.ts|',
  // Batch 116 plain Vue package (vue dependency, no Nuxt): an
  // unimported component is a dead file and its util cascades;
  // a dead import in App.vue surfaces.
  'SAFE|file|plain-vue-app/src/components/DeadComp.vue|',
  'SAFE|file|plain-vue-app/src/lib/dead-only.ts|',
  'SAFE|function|plain-vue-app/src/lib/dead-only.ts|deadOnlyHelper',
  'SAFE|import|plain-vue-app/src/App.vue|deadImport',
  // Batch 132: deadImport's target surfaces through the cascade.
  'SAFE|function|plain-vue-app/src/lib/helpers.ts|deadImport',
  // Batch 117 layers-app controls: the app's own dead util,
  // the config-less layers/noconfig pair (no nuxt.config, so
  // not a layer — the bare useNoconfig() call in app.vue
  // credits nothing), and the theme layer's unused candidates
  // (unrendered component, nested composable, dead export in
  // a credited file, unused composable and server util).
  'SAFE|file|layers-app/app/utils/plain-dead.ts|',
  'SAFE|function|layers-app/app/utils/plain-dead.ts|plainDead',
  'SAFE|file|layers-app/layers/noconfig/app/composables/use-noconfig.ts|',
  'SAFE|function|layers-app/layers/noconfig/app/composables/use-noconfig.ts|useNoconfig',
  'SAFE|file|layers-app/layers/noconfig/app/middleware/noconfig-auth.ts|',
  'SAFE|file|layers-app/layers/theme/app/components/UnusedCard.vue|',
  'SAFE|file|layers-app/layers/theme/app/composables/nested/use-nested.ts|',
  'SAFE|function|layers-app/layers/theme/app/composables/nested/use-nested.ts|useNested',
  'SAFE|function|layers-app/layers/theme/app/composables/use-theme.ts|deadThemeHelper',
  'SAFE|file|layers-app/layers/theme/app/composables/use-unused-theme.ts|',
  'SAFE|function|layers-app/layers/theme/app/composables/use-unused-theme.ts|useUnusedTheme',
  'SAFE|file|layers-app/layers/theme/server/utils/unused-server.ts|',
  'SAFE|function|layers-app/layers/theme/server/utils/unused-server.ts|unusedServer',
  // Batch 117 module controls: a commented-out addPlugin, an
  // unused imports-dir candidate, an unregistered runtime
  // file, and an unrendered components-dir component.
  'SAFE|file|layers-app/modules/runtime/comment-only.ts|',
  'SAFE|function|layers-app/modules/runtime/comment-only.ts|commentOnly',
  'SAFE|file|layers-app/modules/runtime/composables/useModUnused.ts|',
  'SAFE|function|layers-app/modules/runtime/composables/useModUnused.ts|useModUnused',
  'SAFE|file|layers-app/modules/runtime/unregistered.ts|',
  'SAFE|function|layers-app/modules/runtime/unregistered.ts|unregistered',
  'SAFE|file|layers-app/modules/runtime/widgets/UnusedModCard.vue|',
  // Batch 117 module package: the unregistered runtime file.
  'SAFE|file|modpkg/src/runtime/dead-runtime.ts|',
  // Batch 117 plain control: layer and module shapes with no
  // Nuxt signal anywhere surface whole.
  'SAFE|file|plain-layers/layers/base/composables/use-plain.ts|',
  'SAFE|function|plain-layers/layers/base/composables/use-plain.ts|usePlain',
  'SAFE|file|plain-layers/layers/base/middleware/plain-auth.ts|',
  'SAFE|function|plain-layers/layers/base/middleware/plain-auth.ts|plainAuth',
  'SAFE|file|plain-layers/modules/plain-mod.ts|',
  'SAFE|function|plain-layers/modules/plain-mod.ts|addPlugin',
  'SAFE|function|plain-layers/modules/plain-mod.ts|plainMod',
  'SAFE|file|plain-layers/modules/runtime/plain-fake.ts|',
  'SAFE|function|plain-layers/modules/runtime/plain-fake.ts|plainFake',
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
  // Batch 117: the plain app's plugin symbol is named by the
  // './runtime/plugin' strings in the layers-app modules (the
  // same whole-fixture string-net effect); scanned as its own
  // root below it is SAFE.
  'REVIEW|file|plain-app/plugins/p.ts|',
  'REVIEW|function|plain-app/plugins/p.ts|plugin',
  // Batch 117 module controls: the fake module's runtime file
  // is named only by a string in a module with no @nuxt/kit
  // import, so it reads REVIEW through the net, unregistered;
  // the module package's dead runtime symbol is named by the
  // registered symbols' strings the same way, its file SAFE.
  'REVIEW|file|layers-app/modules/runtime/fake.ts|',
  'REVIEW|function|layers-app/modules/runtime/fake.ts|fake',
  'REVIEW|function|modpkg/src/runtime/dead-runtime.ts|deadRuntime',
  'REVIEW|method|modpkg/src/module.ts|setup',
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
  // Batch 117: module entry files keep their symbols through
  // the pack — the fake module is a modules/ entry like any
  // local module (its addPlugin call registers nothing, the
  // kit gate is what the fake.ts REVIEW above proves), and
  // the module package's name-registered runtime files are
  // its public surface.
  'KEEP|function|layers-app/modules/fake-mod.ts|addPlugin',
  'KEEP|function|layers-app/modules/fake-mod.ts|fakeMod',
  'KEEP|method|layers-app/modules/my-mod.ts|setup',
  'KEEP|function|modpkg/src/runtime/composables/usePkgThing.ts|usePkgThing',
  'KEEP|function|modpkg/src/runtime/composables/usePkgUnused.ts|usePkgUnused',
  'KEEP|function|modpkg/src/runtime/server/utils/pkg-server-util.ts|pkgServerUtil',
]);

test('batch117: the nuxt gate fixture grades exactly (118 findings)', () => {
  const result = scan(path.join(ROOT, 'fixtures/framework-nuxt-gate'), {});
  const keys = keysOf(result);
  // Batch 132: 116 -> 118 (the two dead .vue imports' targets
  // surface through the def-level cascade).
  assert.equal(result.findings.length, 118,
    `exactly 118 findings, got: ${JSON.stringify([...keys].sort())}`);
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

// --- Batch 117: layers + module runtime --------------------------------

test('batch117: layer names credit across the merged stack, both directions', () => {
  const result = scan(path.join(ROOT, 'fixtures/framework-nuxt-gate'), {});
  const credited = {
    // App code credits layer registrations (auto layers/ layer,
    // extends layer, and the layer the extends target extends).
    'layers-app/layers/theme/app/composables/use-theme.ts': 'useTheme',
    'layers-app/layers/theme/app/utils/format-theme.ts': 'formatTheme',
    'layers-app/layers/theme/server/utils/server-theme.ts': 'serverTheme',
    'shared-layer/composables/use-shared.ts': 'useShared',
    'shared-layer/nested-layer/composables/use-nested-layer.ts': 'useNestedLayer',
    // Layer code credits app registrations (the merged registry
    // runs both ways) and the app util its ~/ import names
    // (global aliases resolve to the consumer project).
    'layers-app/app/composables/use-app-thing.ts': 'useAppThing',
    'layers-app/app/utils/app-util.ts': 'appUtil',
    // Explicit imports: #layers/theme/... and a relative import
    // into the extends layer.
    'layers-app/layers/theme/app/utils/theme-util.ts': 'themeUtil',
    'shared-layer/utils/shared-util.ts': 'sharedUtil',
    // Module registrations credited by name in the app.
    'layers-app/modules/runtime/composables/useModThing.ts': 'useModThing', // addImports `as: useModAlias`
    'layers-app/modules/runtime/composables/useModDir.ts': 'useModDir', // addImportsDir
    'layers-app/modules/runtime/server/utils/mod-server-util.ts': 'modServerUtil', // addServerImportsDir
    'layers-app/modules/runtime/lib/plugin-util.ts': 'pluginUtil', // imported by the addPlugin entry
  };
  for (const [file, symbol] of Object.entries(credited)) {
    assert.equal(result.findings.some((f) => f.file === file && f.symbol === symbol), false,
      `${symbol} in ${file} is credited across the stack — no finding`);
    assert.equal(result.findings.some((f) => f.file === file && f.category === 'file'), false,
      `${file} is live through the merged registry — no file finding`);
  }
  const entryFiles = [
    // Layer framework files (auto layer + extends layer).
    'layers-app/layers/theme/app/middleware/theme-auth.ts',
    'layers-app/layers/theme/app/plugins/theme-plugin.ts',
    'layers-app/layers/theme/app/pages/theme-page.vue',
    'layers-app/layers/theme/app/layouts/theme-layout.vue',
    'layers-app/layers/theme/server/api/theme-api.ts',
    'layers-app/layers/theme/app/components/ThemeCard.vue', // tagged by the app
    'shared-layer/middleware/shared-auth.ts',
    'shared-layer/server/api/shared-api.ts',
    'shared-layer/components/SharedBadge.vue', // tagged by the app
    // Module entry forms.
    'layers-app/modules/runtime/plugin.ts',
    'layers-app/modules/runtime/server/api/mod-hello.ts',
    'layers-app/modules/runtime/middleware/mod-auth.ts',
    'layers-app/modules/runtime/components/ModWidget.vue', // addComponent, tagged by the app
    'layers-app/modules/runtime/widgets/ModCard.vue', // addComponentsDir, tagged by the app
    // Module package runtime (public surface).
    'modpkg/src/runtime/plugin.ts',
    'modpkg/src/runtime/components/PkgCard.vue',
    'modpkg/src/runtime/components/PkgDirCard.vue',
  ];
  const fileFindings = new Set(result.findings.filter((f) => f.category === 'file').map((f) => f.file));
  for (const file of entryFiles) {
    assert.equal(fileFindings.has(file), false, `${file} must be an entry (no file finding)`);
  }
});

test('batch117: nuxtConfigValues reads extends and $meta.name', () => {
  const values = nuxtConfigValues(`export default defineNuxtConfig({
    extends: [['../base', {}], '@scope/layer', 'github:team/layer#v1'],
    $meta: { name: 'base' },
  })`, '/repo');
  assert.deepEqual(values.extends, ['../base', '@scope/layer', 'github:team/layer#v1']);
  assert.equal(values.metaName, 'base');
  const single = nuxtConfigValues(`export default defineNuxtConfig({ extends: './base' })`, '/repo');
  assert.deepEqual(single.extends, ['./base']);
});

test('batch117: nuxtModuleRegistrations reads kit calls through the resolver', () => {
  const regs = nuxtModuleRegistrations(`
    import { addImports, addPlugin, addServerHandler, createResolver, defineNuxtModule } from '@nuxt/kit'
    export default defineNuxtModule({
      setup() {
        const resolver = createResolver(import.meta.url)
        addPlugin(resolver.resolve('./runtime/plugin'))
        addServerHandler({ route: '/api/x', handler: resolver.resolve('./runtime/server/x') })
        addImports([{ name: 'useThing', as: 'useAlias', from: resolver.resolve('./runtime/useThing') }])
        // addPlugin(resolver.resolve('./runtime/commented'))
      },
    })`, '/repo/modules/mod.ts');
  assert.deepEqual(regs.entries.map((e) => e.resolved.abs), ['/repo/modules/runtime/plugin', '/repo/modules/runtime/server/x']);
  assert.deepEqual(regs.imports, [{ name: 'useAlias', local: 'useThing', resolved: { abs: '/repo/modules/runtime/useThing' } }]);
  // No kit import: a same-named local function is not a module.
  assert.equal(nuxtModuleRegistrations(`
    function addPlugin(p) {}
    addPlugin('./runtime/fake')
  `, '/repo/modules/fake.ts'), null);
  // Destructured resolve + fileURLToPath forms.
  const regs2 = nuxtModuleRegistrations(`
    import { addPlugin, createResolver } from 'nuxt/kit'
    import { fileURLToPath } from 'node:url'
    const { resolve } = createResolver(import.meta.url)
    addPlugin(resolve('./runtime/a'))
    addPlugin(fileURLToPath(new URL('./runtime/b', import.meta.url)))
  `, '/repo/src/module.ts');
  assert.deepEqual(regs2.entries.map((e) => e.resolved.abs), ['/repo/src/runtime/a', '/repo/src/runtime/b']);
});

test('batch117: an extends target with no config still registers its framework files', () => {
  const dir = mkRepo({
    'package.json': NUXT_PKG,
    'nuxt.config.ts': `export default defineNuxtConfig({ extends: ['./base'] })\n`,
    'app/app.vue': '<script setup>const x = useBase()</script><template><main>app</main></template>\n',
    // No nuxt.config in base/: c12 loads it with an empty
    // config, so its middleware is still framework-loaded.
    'base/middleware/base-auth.ts': 'export default defineNuxtRouteMiddleware(() => {})\n',
    'base/composables/use-base.ts': 'export function useBase() { return 1 }\n',
  });
  const keys = keysOf(scan(dir, {}));
  assert.equal(keys.has('SAFE|file|base/middleware/base-auth.ts|'), false,
    'a config-less extends target is a layer root');
  assert.equal([...keys].some((k) => k.includes('use-base')), false,
    'its composable credits from app code');
});

test('batch117: a scoped workspace package name in extends resolves as a layer', () => {
  const dir = mkRepo({
    'app/package.json': NUXT_PKG,
    'app/nuxt.config.ts': `export default defineNuxtConfig({ extends: ['@scope/base-layer'] })\n`,
    'app/app/app.vue': '<script setup>const x = useScoped()</script><template><main>x</main></template>\n',
    'packages/base-layer/package.json': JSON.stringify({ name: '@scope/base-layer', private: true }),
    'packages/base-layer/nuxt.config.ts': 'export default defineNuxtConfig({})\n',
    'packages/base-layer/composables/use-scoped.ts': 'export function useScoped() { return 1 }\n',
    'packages/base-layer/middleware/scoped-auth.ts': 'export default defineNuxtRouteMiddleware(() => {})\n',
  });
  const keys = keysOf(scan(dir, {}));
  assert.equal([...keys].some((k) => k.includes('use-scoped')), false,
    'the scoped-name layer composable credits from app code');
  assert.equal(keys.has('SAFE|file|packages/base-layer/middleware/scoped-auth.ts|'), false,
    'its middleware is a framework entry');
});

test('batch117: cyclic extends terminate and still credit', () => {
  const dir = mkRepo({
    'package.json': NUXT_PKG,
    'nuxt.config.ts': `export default defineNuxtConfig({ extends: ['./a'] })\n`,
    'app/app.vue': '<script setup>const x = useB()</script><template><main>x</main></template>\n',
    'a/nuxt.config.ts': `export default defineNuxtConfig({ extends: ['./b'] })\n`,
    'a/b/nuxt.config.ts': `export default defineNuxtConfig({ extends: ['..'] })\n`,
    'a/b/composables/use-b.ts': 'export function useB() { return 1 }\n',
  });
  const keys = keysOf(scan(dir, {}));
  assert.equal([...keys].some((k) => k.includes('use-b')), false,
    'the cycle a -> b -> a resolves once and credits');
});

test('batch117: addServerScanDir registers server entries and utils', () => {
  const dir = mkRepo({
    'package.json': NUXT_PKG,
    'nuxt.config.ts': 'export default defineNuxtConfig({})\n',
    'app/app.vue': '<template><main>app</main></template>\n',
    'server/api/ping.ts': 'export default defineEventHandler(() => scanUtil())\n',
    'modules/scan-mod.ts': `
      import { addServerScanDir, createResolver, defineNuxtModule } from '@nuxt/kit'
      export default defineNuxtModule({
        setup() {
          const resolver = createResolver(import.meta.url)
          addServerScanDir(resolver.resolve('./runtime/server'))
        },
      })
    `,
    'modules/runtime/server/api/mod-ping.ts': 'export default defineEventHandler(() => scanUtil())\n',
    'modules/runtime/server/utils/scan-util.ts': 'export function scanUtil() { return 1 }\n',
    'modules/runtime/server/utils/scan-unused.ts': 'export function scanUnused() { return 2 }\n',
  });
  const keys = keysOf(scan(dir, {}));
  assert.equal(keys.has('SAFE|file|modules/runtime/server/api/mod-ping.ts|'), false,
    'a scanned server api file is an entry');
  assert.equal([...keys].some((k) => k.includes('scan-util')), false,
    'a scanned server util credits from server code');
  assert.ok(keys.has('SAFE|function|modules/runtime/server/utils/scan-unused.ts|scanUnused'),
    'an unused scanned server util still surfaces (same-package module: name credit, not entry)');
});

test('batch117: a module package with no consuming app keeps its registered runtime', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({
      name: 'solo-mod', main: './src/module.ts',
      devDependencies: { '@nuxt/kit': '^4.0.0' },
    }),
    'src/module.ts': `
      import { addImports, addPlugin, createResolver, defineNuxtModule } from '@nuxt/kit'
      export default defineNuxtModule({
        setup() {
          const resolver = createResolver(import.meta.url)
          addPlugin(resolver.resolve('./runtime/plugin'))
          addImports({ name: 'useSolo', from: resolver.resolve('./runtime/useSolo') })
        },
      })
    `,
    'src/runtime/plugin.ts': 'export default defineNuxtPlugin(() => {})\n',
    'src/runtime/useSolo.ts': 'export function useSolo() { return 1 }\n',
    'src/runtime/dead.ts': 'export function dead() { return 2 }\n',
  });
  const keys = keysOf(scan(dir, {}));
  assert.equal(keys.has('SAFE|file|src/runtime/plugin.ts|'), false,
    'the registered plugin is an entry even with no app in the scan');
  assert.equal(keys.has('SAFE|function|src/runtime/useSolo.ts|useSolo'), false,
    'the registered composable is public runtime surface');
  assert.ok(keys.has('SAFE|file|src/runtime/dead.ts|'),
    'an unregistered runtime file still surfaces');
});
