'use strict';

/**
 * Batch 118: Angular workspace entries. An Angular app's entry
 * files are named by workspace config, never imported: a build
 * target's browser/main entry, the SSR server entries (server,
 * ssr.entry), polyfills, global scripts, fileReplacements targets
 * (environment.prod.ts is swapped in at build time and imported
 * by nobody), unit-test setupFiles and providersFile, the Karma
 * test main and karmaConfig, and the assets folders whose files
 * are copied and served as-is. An ng-packagr library's public
 * API (ng-package.json lib.entryFile, default src/public_api.ts)
 * is the same shape one level up: consumers import it through
 * the package name, nothing inside the library imports it.
 *
 * The reader (src/discover.js angularWorkspaceEntries /
 * nxProjectEntries / ngPackageEntries) follows Knip's angular
 * plugin shape: targets whose builder/executor package is an
 * Angular builder package (@angular-devkit/build-angular,
 * @angular/build, @nx/angular, @nrwl/angular), options plus
 * every configuration, paths resolved from the workspace root
 * (the angular.json directory; for Nx the nearest nx.json
 * ancestor, {workspaceRoot} / {projectRoot} tokens expanded).
 * The application builder defaults its browser entry to
 * <sourceRoot>/main.ts when no browser/main option is given
 * (@angular/build normalizeEntryPoints), so that file registers
 * too; the legacy browser builder requires main and gets no
 * default. Registrations go through configEntryFiles /
 * configEntryDirs under the 'angular' kind, and
 * frameworks/angular.json receives the same registrations as
 * computed entry patterns, so a file and its symbols never
 * split. The pack is gated per package on an @angular/core or
 * @angular/cli dependency, or an angular.json / ng-package.json
 * / project.json file — the same shapes in a plain package are
 * ordinary code.
 *
 * Measured before gating (probe at
 * hidden_files/angular-measure-2026-12-17/, 7 packages scanned
 * as separate roots): 84 findings, 39 SAFE — a served asset
 * script, the SSR server exports, the test setup/providers
 * exports, global-script exports and a default-entryFile
 * library's public_api.ts (cascading to its component) graded
 * SAFE, while environment replacements, polyfills and
 * karma.conf.js survived only through the string net. After:
 * 57 findings, 21 SAFE, every remaining SAFE a control — the
 * dead component/service (decorators earn no blanket keep: an
 * unreferenced @Component is genuinely dead), plain dead files,
 * dead exports in live entry files, the custom-builder main
 * and the non-Angular Nx executor main (the builder-package
 * gate), and every plain-package shape. A planted dead file
 * inside a copied assets directory grades KEEP — the accepted
 * trade-off of the directory form, same as Wrangler assets
 * (batch 98); the glob form stays precise. The web analyzer
 * reads no Angular config — the CLI/web divergence on this
 * fixture is pinned in test/web-batch15.test.js, not ported.
 *
 * The fixture `fixtures/framework-angular-gate/` holds an
 * application-builder app with SSR and a unit-test target, a
 * legacy browser+Karma app, an ng-packagr library with an
 * explicit entryFile, a library on the default entryFile, an
 * Nx workspace (web app, ui library, a non-Angular executor
 * control), a plain package with the same file shapes, and a
 * config-only app whose build options omit the browser entry,
 * sharing one scan root: the Angular packages' config-named
 * files must have no file finding and their symbols must be
 * KEEP; dead code, the gated controls and the plain shapes
 * must surface. The plain package is also scanned on its own,
 * where its shapes grade SAFE without the other packages'
 * string mentions demoting them.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scan } = require('../src/index');
const { parseAngularJson, angularWorkspaceEntries, ngPackageEntries } = require('../src/discover');
const { loadFrameworks, packApplies } = require('../src/rules/frameworks');

const ROOT = path.join(__dirname, '..');
const PACKS = loadFrameworks(path.join(ROOT, 'frameworks'));
const ANGULAR_PACK = PACKS.find((p) => p._file === 'angular.json');
assert.ok(ANGULAR_PACK, 'angular.json pack must load');

function mkRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-b118-'));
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

// --- Unit: packApplies for angular.json -------------------------------

test('batch118: angular.json applies on an Angular dependency or a workspace config file', () => {
  const noSignal = { deps: new Set(), keywords: new Set(), configFiles: new Set() };
  assert.equal(packApplies(ANGULAR_PACK, noSignal), false);
  assert.equal(packApplies(ANGULAR_PACK, { deps: new Set(['@angular/core']), keywords: new Set(), configFiles: new Set() }), true);
  assert.equal(packApplies(ANGULAR_PACK, { deps: new Set(['@angular/cli']), keywords: new Set(), configFiles: new Set() }), true,
    'the CLI dependency identifies a workspace even before its config is read');
  assert.equal(packApplies(ANGULAR_PACK, { deps: new Set(), keywords: new Set(), configFiles: new Set(['angular.json']) }), true,
    'an angular.json file alone identifies the workspace (the config-only control)');
  assert.equal(packApplies(ANGULAR_PACK, { deps: new Set(), keywords: new Set(), configFiles: new Set(['ng-package.json']) }), true,
    'an ng-packagr library need not declare @angular/core');
  assert.equal(packApplies(ANGULAR_PACK, { deps: new Set(['zone.js']), keywords: new Set(), configFiles: new Set() }), false,
    'zone.js alone is not Angular — a plain package must not inherit the gate');
});

// --- Unit: the config readers ------------------------------------------

test('batch118: parseAngularJson tolerates comments and trailing commas, rejects garbage', () => {
  assert.deepEqual(parseAngularJson('{"a": 1}'), { a: 1 });
  assert.deepEqual(parseAngularJson('{\n  // a comment\n  "a": [1, 2,],\n}'), { a: [1, 2] },
    'real angular.json files carry comments and trailing commas');
  assert.equal(parseAngularJson('not json'), null);
  assert.equal(parseAngularJson(''), null);
});

test('batch118: angularWorkspaceEntries gates on the builder package and reads configurations', () => {
  const dir = mkRepo({
    'src/main.ts': 'export const main = 1;\n',
    'src/custom.ts': 'export const custom = 1;\n',
    'src/env.prod.ts': 'export const environment = {};\n',
    'src/poly.ts': 'export const poly = 1;\n',
  });
  const codeFiles = ['src/main.ts', 'src/custom.ts', 'src/env.prod.ts', 'src/poly.ts']
    .map((rel) => path.join(dir, rel));
  const config = {
    projects: {
      app: {
        root: '', sourceRoot: 'src',
        architect: {
          build: {
            builder: '@angular/build:application',
            options: { browser: 'src/main.ts', polyfills: ['zone.js', 'src/poly.ts'] },
            configurations: {
              production: { fileReplacements: [{ replace: 'src/env.ts', replaceWith: 'src/env.prod.ts' }] },
            },
          },
          custom: { builder: 'custom-builder:build', options: { main: 'src/custom.ts' } },
        },
      },
    },
  };
  const out = angularWorkspaceEntries(dir, config, 'angular.json', codeFiles);
  const files = out.files.map((e) => path.relative(dir, e.file)).sort();
  assert.deepEqual(files, ['src/env.prod.ts', 'src/main.ts', 'src/poly.ts'],
    'browser entry, the production replaceWith target and the polyfills file register; '
    + 'the custom builder main and the zone.js specifier register nothing');
});

test('batch118: the application builder default entry registers, the legacy builder gets none', () => {
  const dir = mkRepo({
    'src/main.ts': 'export const main = 1;\n',
    'lib/src/main.ts': 'export const libMain = 1;\n',
  });
  const codeFiles = [path.join(dir, 'src/main.ts'), path.join(dir, 'lib/src/main.ts')];
  const config = {
    projects: {
      app: {
        root: '', sourceRoot: 'src',
        architect: { build: { builder: '@angular/build:application', options: { tsConfig: 'tsconfig.app.json' } } },
      },
      legacy: {
        root: 'lib', sourceRoot: 'lib/src',
        architect: { build: { builder: '@angular-devkit/build-angular:browser', options: { tsConfig: 'lib/tsconfig.json' } } },
      },
    },
  };
  const out = angularWorkspaceEntries(dir, config, 'angular.json', codeFiles);
  assert.deepEqual(out.files.map((e) => path.relative(dir, e.file)), ['src/main.ts'],
    '@angular/build loads <sourceRoot>/main.ts with no browser option; the legacy browser builder requires main');
});

test('batch118: ngPackageEntries defaults the entryFile and reads assets globs', () => {
  const dir = mkRepo({
    'src/public_api.ts': "export * from './lib/a';\n",
    'src/lib/a.ts': 'export const a = 1;\n',
    'src/assets/one.js': 'export const one = 1;\n',
    'src/assets/two.txt': 'text\n',
  });
  const codeFiles = ['src/public_api.ts', 'src/lib/a.ts', 'src/assets/one.js']
    .map((rel) => path.join(dir, rel));
  const out = ngPackageEntries(dir, { assets: ['src/assets/*.js'] }, 'ng-package.json', codeFiles);
  assert.deepEqual(out.files.map((e) => path.relative(dir, e.file)).sort(),
    ['src/assets/one.js', 'src/public_api.ts'],
    'the default src/public_api.ts entry and the glob-matched asset register; the .txt asset is not code');
});

// --- End to end: the gate fixture ---------------------------------------

const EXPECTED_SAFE = new Set([
  // The builder-package gate: a custom builder's main option is
  // that builder's vocabulary, not Angular's.
  'SAFE|function|app/src/custom-main.ts|customMain',
  // Decorators earn no blanket keep: an unreferenced component
  // and service are genuinely dead.
  'SAFE|file|app/src/app/dead.component.ts|',
  'SAFE|class|app/src/app/dead.component.ts|DeadComponent',
  'SAFE|file|app/src/app/dead.service.ts|',
  'SAFE|class|app/src/app/dead.service.ts|DeadService',
  'SAFE|file|app/src/dead.ts|',
  'SAFE|function|app/src/dead.ts|plainDead',
  // A dead export inside a live entry file still surfaces.
  'SAFE|function|app/src/polyfill-impl.ts|deadPolyfillHelper',
  'SAFE|file|config-only/src/dead.ts|',
  'SAFE|file|legacy/src/dead.ts|',
  'SAFE|function|legacy/src/dead.ts|legacyDead',
  'SAFE|function|legacy/src/test-helper.ts|deadTestHelper',
  'SAFE|file|lib/src/lib/dead-lib-file.ts|',
  'SAFE|file|lib-default/src/lib/dead-default-file.ts|',
  // The executor gate: a non-Angular Nx executor's main option
  // registers nothing.
  'SAFE|function|nx/apps/plain/src/main.ts|plainMain',
  'SAFE|file|nx/apps/web/src/dead.ts|',
  'SAFE|function|nx/apps/web/src/dead.ts|nxDead',
]);

const EXPECTED_KEEP = new Set([
  // Assets copied to the output are served by path; the planted
  // dead asset grades KEEP too — the directory form's accepted
  // trade-off (batch 98's Wrangler ruling).
  'KEEP|function|app/public/dead-asset.js|deadAssetInit',
  'KEEP|function|app/public/widget.js|widgetInit',
  // fileReplacements targets, both spellings (with / replaceWith).
  'KEEP|variable|app/src/environments/environment.prod.ts|environment',
  'KEEP|variable|app/src/environments/environment.staging.ts|environment',
  // Global scripts, base and configuration-only.
  'KEEP|function|app/src/globals/global-lib.js|globalLibVersion',
  'KEEP|function|app/src/globals/staging-only.js|stagingOnlyVersion',
  // The SSR server entry's exports.
  'KEEP|variable|app/src/server.ts|reqHandler',
  'KEEP|function|app/src/server.ts|serverMarker',
  // Unit-test setupFiles / providersFile.
  'KEEP|variable|app/src/test-providers.ts|testProviders',
  'KEEP|variable|app/src/test-setup.ts|testSetupMarker',
  // The application builder's default browser entry.
  'KEEP|variable|config-only/src/main.ts|configOnlyMain',
  'KEEP|function|legacy/src/assets/legacy-widget.js|legacyWidgetInit',
  'KEEP|variable|legacy/src/environments/environment.prod.ts|environment',
  'KEEP|function|legacy/src/legacy-global.js|legacyGlobalVersion',
  'KEEP|variable|legacy/src/test.ts|testEntryMarker',
  // The ng-packagr asset file.
  'KEEP|function|lib/src/assets/lib-widget.js|libWidgetInit',
  'KEEP|function|nx/apps/web/src/assets/nx-widget.js|nxWidgetInit',
  'KEEP|variable|nx/apps/web/src/environments/environment.prod.ts|environment',
  'KEEP|function|nx/apps/web/src/nx-global.js|nxGlobalVersion',
]);

test('batch118: the Angular gate fixture grades exactly', () => {
  const result = scan(path.join(ROOT, 'fixtures', 'framework-angular-gate'), {});
  const keys = keysOf(result);
  // Batch 132: 52 — plainWidget (plain/src/widget.ts) surfaces
  // REVIEW through the def-level cascade: star re-exported by
  // the plain package's public-api.ts, but no consumer imports
  // it, so the per-symbol re-export credit does not apply.
  assert.equal(result.findings.length, 52, 'exactly 52 findings');
  const plainWidget = result.findings.find((f) => f.symbol === 'plainWidget');
  assert.equal(plainWidget.grade, 'REVIEW', 'plainWidget grades REVIEW through the cascade');
  assert.deepEqual(plainWidget.evidence.cascade.via, ['plain/src/public-api.ts'],
    'the cascade names the consumer-less re-export chain');
  assert.deepEqual(new Set([...keys].filter((k) => k.startsWith('SAFE|'))), EXPECTED_SAFE,
    'the SAFE set is exactly the planted dead code and the gated controls');
  assert.deepEqual(new Set([...keys].filter((k) => k.startsWith('KEEP|'))), EXPECTED_KEEP,
    'every config-named entry symbol grades KEEP');
  // Live files with no finding at all: entry files themselves,
  // and the code only they reach.
  for (const absent of [
    'app/src/main.ts', 'app/src/main.server.ts', 'app/src/polyfills.ts',
    'app/src/polyfill-impl.ts', 'app/src/app/app.component.ts',
    'app/src/app/app.config.ts', 'app/src/app/app.config.server.ts',
    'app/src/app/app.routes.ts', 'app/src/app/lazy.component.ts',
    'app/src/app/live.service.ts', 'app/src/environments/environment.ts',
    'app/src/test-setup-helper.ts', 'app/src/test-providers.ts',
    'legacy/karma.conf.js', 'legacy/src/test.ts', 'legacy/src/test-helper.ts',
    'legacy/src/app/app.module.ts', 'legacy/src/app/app.component.ts',
    'lib/src/public-api.ts', 'lib/src/lib/widget.component.ts',
    'lib/src/lib/widget.service.ts', 'lib/src/lib/internal-util.ts',
    'lib-default/src/public_api.ts', 'lib-default/src/lib/badge.component.ts',
    'nx/apps/web/karma.conf.js', 'nx/apps/web/src/test.ts',
    'nx/apps/web/src/test-helper.ts', 'nx/libs/ui/src/public-api.ts',
    'nx/libs/ui/src/lib/card.component.ts', 'config-only/src/boot.ts',
  ]) {
    assert.equal(result.findings.find((f) => f.file === absent && f.category === 'file'), undefined,
      `${absent}: live entry or entry-reached file, no file finding`);
  }
  for (const [file, symbol] of [
    ['app/src/app/app.component.ts', 'AppComponent'],
    ['app/src/app/live.service.ts', 'LiveService'],
    ['app/src/app/lazy.component.ts', 'LazyComponent'],
    ['lib/src/lib/widget.component.ts', 'WidgetComponent'],
    ['lib/src/lib/widget.service.ts', 'WidgetService'],
    ['lib/src/lib/internal-util.ts', 'widgetUtil'],
    ['lib-default/src/lib/badge.component.ts', 'BadgeComponent'],
    ['nx/libs/ui/src/lib/card.component.ts', 'CardComponent'],
    ['legacy/src/app/app.module.ts', 'AppModule'],
    ['legacy/src/test-helper.ts', 'initTestEnv'],
  ]) {
    assert.equal(result.findings.find((f) => f.file === file && f.symbol === symbol), undefined,
      `${file} ${symbol}: live through the entry graph, no finding`);
  }
});

test('batch118: the plain package shapes surface SAFE when scanned alone', () => {
  const result = scan(path.join(ROOT, 'fixtures', 'framework-angular-gate', 'plain'), {});
  const keys = keysOf(result);
  assert.deepEqual(new Set([...keys].filter((k) => k.startsWith('SAFE|'))), new Set([
    'SAFE|file|src/environments/environment.prod.ts|',
    'SAFE|file|src/polyfills.ts|',
    'SAFE|file|src/public-api.ts|',
    'SAFE|file|src/widget.ts|',
  ]), 'without an Angular signal the same shapes are ordinary dead code, cascade included');
  assert.equal([...keys].filter((k) => k.startsWith('KEEP|')).length, 0,
    'no Angular keep leaks into the plain package');
});
