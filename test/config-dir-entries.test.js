'use strict';

/**
 * Batch 79: config-directory entries — files loaded by convention
 * from a directory named in a config false-SAFE today.
 *
 * Measured before this batch (research 2026-12-10, probe at
 * hidden_files/config-dir-entries-measure-2026-12-10/): deadcode-map
 * at batch-78 HEAD reports 22 findings on the probe, 18 SAFE, 9 of
 * them false — a live Netlify function (`netlify/functions/hello.js`,
 * file + `handler`), a live Pages function (`functions/api-hello.js`,
 * file + `onRequest`), a live Drizzle schema file
 * (`src/db/schema/users.ts`, file + `users` variable) and the Astro
 * image service's 3 exported functions. Knip 6.55.0 on the same
 * probe reports 1 unused file: the planted dead control only. The
 * file-path channel that already works (Nuxt serverHandlers, SVGR
 * templates, pm2 script) saves the file-path shapes — only the
 * directory-valued config values fail.
 *
 * The fix is one mechanism, three shapes (ranked step 1 of the
 * research entry): a config-presence-triggered file-entry rule in
 * src/discover.js (configEntryDirs, read off netlify.toml /
 * wrangler.toml / drizzle.config.* during the walk) + matching
 * entryPatterns in new framework packs (frameworks/netlify.json,
 * wrangler.json, drizzle.json), so the symbols are KEEP too — the
 * batch-56 lesson: the file rule alone never keeps symbols. The
 * directory is a config value, not a fixed path, so the patterns for
 * configured dirs are computed from the discovery and appended to
 * the matching pack at load time (loadFrameworks configEntryDirs);
 * the packs' static patterns cover only the conventional defaults
 * (netlify/functions/, root functions/). The trigger is config
 * presence, not a dependency — a repo can carry the config without
 * the package installed. A bare `functions/` directory with no
 * wrangler.toml is deliberately NOT an entry.
 *
 * The fixture mirrors the probe plus controls:
 * - root netlify.toml `[build] functions` + live hello.js + planted
 *   dead dead-netlify.js (hidden by the gate — the accepted
 *   trade-off, same as Ember components / routes);
 * - root wrangler.toml + live api-hello.js + planted dead
 *   dead-pages.js + a nested live deep-hello.js (recursive rule);
 * - drizzle.config.ts `schema: './src/db/schema'` + live users.ts +
 *   planted dead dead-table.ts;
 * - custom-netlify/ netlify.toml `[functions] directory =
 *   "custom-fns"` + live live-fn.js (dynamic pattern) + planted dead
 *   dead-fn.js;
 * - drizzle-file/ drizzle.config.ts with a FILE-valued schema
 *   ('./single.ts'): registers nothing — the file is kept by the
 *   string mention instead (file + symbol REVIEW, verified here,
 *   not assumed);
 * - plain/ package with the same directory names but NO config
 *   files: orphan.js + orphan2.js surface SAFE (the bare-directory
 *   ruling, and the per-package pack gate: the static netlify
 *   pattern would match orphan2.js's path, but the pack does not
 *   apply without netlify.toml in plain/).
 * Exact set: 17 findings, 6 SAFE / 2 REVIEW / 9 KEEP. Pre-fix the
 * same fixture reported the live files + symbols SAFE (the 6
 * non-Astro false SAFEs on the probe shape) and the planted dead as
 * file + symbol SAFE; post-fix the planted dead keep their symbols
 * as KEEP with no file finding (the gate hides the file, not the
 * symbol finding).
 *
 * Step 2 of the research entry (Astro image-service entrypoint) is
 * NOT built here: it needs the config value read out of a TS/JS
 * config, and the entry says to measure the channel first. The
 * probe's 3 Astro SAFE symbols remain after this batch.
 *
 * Batch 85: Netlify directory-per-function entries + edge functions.
 * Measured first (hidden_files/netlify-nested-measure-2026-12-11/):
 * at batch-81 HEAD the nested shapes false-SAFE — greet/greet.js
 * file + handler, users/index.js handler (no file finding: `index`
 * is an ENTRY_BASENAME, the batch-56 file-vs-symbol split), and
 * edge-functions/auth.js file + handler + config — while a helper
 * inside a function folder (users/dead-util.js) and a file two
 * levels down (deep/a/b.js) correctly grade SAFE. The fix is a third
 * configEntryDirs mode (`nested: true`): direct child, or a
 * first-level subdirectory's `index` file, or its same-named file
 * (docs.netlify.com/build/functions/get-started/; Knip's
 * toFunctionPatterns is the same three shapes for both dirs). A
 * blanket recursive rule would be wrong — it would hide the two
 * precision controls. Edge functions ride the same mechanism
 * ([build] edge_functions reader, default netlify/edge-functions).
 * The fixture gains the nested + edge shapes and the two precision
 * controls; exact set 31 findings, 12 SAFE / 2 REVIEW / 17 KEEP.
 *
 * Batch 86: Netlify Server entry file. Measured first
 * (hidden_files/netlify-server-measure-2026-12-11/): at batch-85
 * HEAD the live `config` export of netlify/server/index.* graded
 * SAFE in a netlify.toml package AND in an @netlify/server-only
 * package (the docs' install-for-types shape, no toml), while a
 * plain package and a sibling helper correctly stayed SAFE; no
 * file finding either way (`index` is an ENTRY_BASENAME — the
 * batch-56 split again). The fix is a separate pack
 * (frameworks/netlify-server.json, requires = netlify.toml OR
 * @netlify/server, so the dependency signal does not widen the
 * functions gate) + exact-file registration in discover.js
 * (registerNetlifyServer on either signal). The fixture gains the
 * root server + dead sibling helper, a dep-only package, and a
 * plain server control; exact set 36 findings, 14 SAFE /
 * 3 REVIEW / 19 KEEP (the plain control's config reads REVIEW
 * via a string mention in this fixture, not SAFE as on the probe
 * — the discrimination pinned here is KEEP vs not-KEEP).
 *
 * Batch 87: Netlify included files. Measured first
 * (hidden_files/netlify-included-measure-2026-12-11/): at batch-86
 * HEAD the glob-matched live files false-SAFE — `[functions]
 * included_files = ["data/**"]`, a per-function `[functions."api"]`
 * glob, and `[server] includedFiles` each left a live file + symbol
 * SAFE (6 false SAFEs), while an exact-path value read REVIEW via
 * the string mention and a `!`-negated file correctly stayed SAFE.
 * The fix registers each glob-matched code file as an exact-file
 * entry (netlifyIncludedGroups + netlifyGlobMatch in discover.js,
 * frameworks/netlify-included.json keeps the symbols; a negation
 * cancels only its own table's matches, where Knip drops negations
 * outright). The fixture gains the four included shapes, the
 * negated control, and a plain-package included control; exact set
 * 44 findings, 18 SAFE / 3 REVIEW / 23 KEEP.
 *
 * Batch 88: Netlify Server entry-file config.includedFiles.
 * Measured first (hidden_files/netlify-server-config-measure-
 * 2026-12-11/): at batch-87 HEAD the entry-file list was unread —
 * 5 false SAFEs (live data file + symbol, a ../shared file +
 * symbol, a dep-only Fetchable seed symbol) and a toml-only file
 * over-kept even though the entry list replaces the toml [server]
 * list (docs.netlify.com/build/server/configuration/: entry-file
 * patterns are relative to the entry file and replace the toml
 * ones; Knip reads only the toml). The fix reads the exported
 * config object (or the Fetchable default export's config
 * property) in discover.js, registers matched code files as
 * exact-file entries, and drops the toml [server] list only when
 * the entry list is a complete literal array. The fixture gains
 * an entry-config package (Fetchable shape, negation, ../shared,
 * replaced toml-only control), a dep-only seed file, and a plain
 * entry-data control; exact set 53 findings, 24 SAFE / 3 REVIEW /
 * 26 KEEP.
 *
 * Batch 89: Netlify Function inline config.includedFiles. Measured
 * first (hidden_files/netlify-function-config-measure-2026-12-12/):
 * at batch-88 HEAD the function-file list was unread — 6 false
 * SAFEs (live content, Fetchable data, nested-function data; file
 * + symbol each) and a per-function toml file over-kept even
 * though the inline list overrides it (@netlify/functions Config
 * type: patterns are relative to the declaring file, `!` excludes,
 * and the list "overrides any included_files set for the function
 * in netlify.toml"). The fix reuses the batch-88 reader for every
 * function entry file, registers matched code files as exact-file
 * entries, and drops a function's [functions."name"] toml table
 * when its inline list is complete; the global [functions] list
 * drops only when every function overrides it. The fixture gains
 * an fn-config package (exported-config + Fetchable shapes,
 * negation, overridden per-function toml control, global list
 * still shipping with a config-less function) and a plain
 * with-config control; exact set 68 findings, 31 SAFE / 5 REVIEW
 * / 32 KEEP.
 *
 * Batch 91: Drizzle config variants + glob schema. Measured first
 * (hidden_files/drizzle-config-measure-2026-12-12/): at batch-90
 * HEAD, 16 findings, 8 SAFE, 6 of them false — the live schema
 * file graded SAFE under drizzle.config.mjs / .mts / .cjs, under
 * the docs' multiple-config shape drizzle-dev.config.ts, and
 * under glob-valued schemas (a schema-dir star glob and a
 * recursive star-star schema glob); the plain package and the non-matching
 * helper correctly stayed SAFE. The fix widens the config name
 * set in discover.js and the drizzle.json gate to the same set,
 * and registers every code file a glob schema matches as an
 * exact-file entry (the docs call `schema` a glob based path).
 * The fixture gains drizzle-mjs/, drizzle-dev/ and drizzle-glob/
 * packages (the glob package's plain-helper.ts is the precision
 * control: it matches neither glob and stays SAFE); exact set
 * 74 findings, 33 SAFE / 5 REVIEW / 36 KEEP.
 *
 * Batch 94: wrangler.json / wrangler.jsonc + Worker main +
 * drizzle variant-after schema. Measured first
 * (hidden_files/wrangler-drizzle-measure-2026-12-12/): at batch-93
 * HEAD, 24 findings, 19 SAFE — live Pages functions under
 * wrangler.json and wrangler.jsonc graded file + symbol SAFE (the
 * functions/ gate only knew wrangler.toml), the Worker main
 * entrypoints' named exports (Durable Object / queue classes)
 * graded SAFE in both toml and json configs, and the live schema
 * under drizzle.config.dev.ts graded file + symbol SAFE (batch 92
 * kept the config file itself, its schema value was unread). The
 * fix widens the wrangler trigger to all three config formats,
 * registers main (top-level + per-environment) as an exact-file
 * entry, and reads the schema of drizzle.config.<variant>.*. The
 * fixture gains wrangler-json/, wrangler-jsonc/ (commented-out main
 * control), wrangler-main/ ([env.staging] main live, [vars] main
 * control) and drizzle-variant/ packages; exact set 91 findings,
 * 36 SAFE / 6 REVIEW / 49 KEEP.
 *
 * Batch 98: wrangler build.command + assets.directory. Measured
 * first (hidden_files/wrangler-build-assets-measure-2026-12-13/):
 * at batch-96 HEAD, 22 findings, 13 SAFE, 6 of them live files —
 * build scripts at the package root, under a build cwd, and in a
 * per-environment build, plus served asset files no HTML names,
 * graded file SAFE. The fix runs build.command (top-level +
 * per-environment, all three formats) through the shared shell
 * scan rooted at the config directory plus build.cwd, and
 * registers assets.directory as a recursive entry directory.
 * The fixture gains wrangler-build/ (toml build + assets),
 * wrangler-build-json/ (json build cwd + assets, same-named root
 * control), wrangler-build-controls/ (echo / commented / [vars]
 * controls outside scripts/, so their SAFE grade proves the
 * reader, not the manual-script path), wrangler-env/
 * (per-environment build + assets) and a plain/public control;
 * exact set 110 findings, 49 SAFE / 6 REVIEW / 55 KEEP.
 *
 * Batch 99: Netlify build commands. Measured first (probe at
 * hidden_files/netlify-build-measure-2026-12-13/): 23 findings,
 * 11 SAFE — the [build] command root script, the ignore script
 * and the base-directory script graded file + symbol SAFE, while
 * path-shaped and [context.*] references reached only REVIEW
 * through the string-mention net. The fix reads [build] /
 * [context.<name>] command + ignore (plus base as the working
 * directory, dotted keys included) through the shared shell scan.
 * The fixture gains netlify-build/, netlify-base/,
 * netlify-context/, netlify-dotted/ and netlify-build-controls/
 * (echo / commented / [build.environment] controls); exact set
 * 129 findings, 68 SAFE / 6 REVIEW / 55 KEEP.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');
const { netlifyFunctionsDir, netlifyEdgeFunctionsDir, netlifyBuildCommands, netlifyServerEntryFile, netlifyIncludedGroups, netlifyGlobMatch, netlifyServerConfigIncludedFiles, drizzleSchemaValues, wranglerMainValues, wranglerBuildValues, wranglerAssetsValues } = require('../src/discover');
const { loadFrameworks, configEntryPattern, configEntryNestedPatterns } = require('../src/rules/frameworks');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'config-dir-entries');
const FRAMEWORKS_DIR = path.join(ROOT, 'frameworks');

function bySymbol(findings, file, symbol, grade) {
  return findings.find((f) => f.file.endsWith(file) && f.symbol === symbol && (!grade || f.grade === grade));
}

function byFile(findings, file, grade) {
  return findings.find((f) => f.file.endsWith(file) && f.category === 'file' && !f.symbol && (!grade || f.grade === grade));
}

// --- netlifyFunctionsDir: the three spellings + default -------------

test('config-dir-entries: netlifyFunctionsDir reads [build] functions, [functions] directory, dotted key, default (batch 79)', () => {
  assert.equal(netlifyFunctionsDir('[build]\n  functions = "api/fns"\n'), 'api/fns', '[build] functions wins');
  assert.equal(netlifyFunctionsDir('[functions]\n  directory = "custom-fns"\n'), 'custom-fns', '[functions] directory wins');
  assert.equal(netlifyFunctionsDir('functions.directory = "dotted/fns"\n'), 'dotted/fns', 'dotted key counts');
  assert.equal(
    netlifyFunctionsDir('[functions]\n  directory = "fns-dir"\n[build]\n  functions = "build-fns"\n'),
    'fns-dir', '[functions] directory beats [build] functions (Knip precedence)');
  assert.equal(netlifyFunctionsDir('[build]\n  command = "npm run build"\n'), 'netlify/functions', 'no value -> default');
  assert.equal(netlifyFunctionsDir(''), 'netlify/functions', 'empty file -> default');
  assert.equal(netlifyFunctionsDir(null), 'netlify/functions', 'unreadable file -> default');
  assert.equal(
    netlifyFunctionsDir('# functions = "commented"\n[build]\n  # functions = "also-commented"\n  command = "x"\n'),
    'netlify/functions', 'commented-out keys never match');
  assert.equal(netlifyFunctionsDir("[build]\n  functions = 'single/quoted'\n"), 'single/quoted', 'single quotes work');
});

// --- netlifyEdgeFunctionsDir: [build] edge_functions + default ------

test('config-dir-entries: netlifyEdgeFunctionsDir reads [build] edge_functions, default otherwise (batch 85)', () => {
  assert.equal(
    netlifyEdgeFunctionsDir('[build]\n  edge_functions = "api/edge"\n'),
    'api/edge', '[build] edge_functions wins');
  assert.equal(
    netlifyEdgeFunctionsDir('[build]\n  functions = "netlify/functions"\n'),
    'netlify/edge-functions', 'no edge_functions key -> default');
  assert.equal(netlifyEdgeFunctionsDir(''), 'netlify/edge-functions', 'empty file -> default');
  assert.equal(netlifyEdgeFunctionsDir(null), 'netlify/edge-functions', 'unreadable file -> default');
  assert.equal(
    netlifyEdgeFunctionsDir('# edge_functions = "commented"\n[build]\n  # edge_functions = "also-commented"\n  command = "x"\n'),
    'netlify/edge-functions', 'commented-out keys never match');
  assert.equal(
    netlifyEdgeFunctionsDir("[build]\n  edge_functions = 'single/quoted-edge'\n"),
    'single/quoted-edge', 'single quotes work');
});

// --- drizzleSchemaValues: string / list / JSON / file --------------

test('config-dir-entries: drizzleSchemaValues reads string, list, JSON, and nothing else (batch 79)', () => {
  assert.deepEqual(
    drizzleSchemaValues('drizzle.config.ts', "export default defineConfig({ schema: './src/db/schema', out: './drizzle' });\n"),
    ['./src/db/schema'], 'TS string value');
  assert.deepEqual(
    drizzleSchemaValues('drizzle.config.ts', "export default defineConfig({ schema: ['./src/db/schema', './src/db/other'], });\n"),
    ['./src/db/schema', './src/db/other'], 'TS list value');
  assert.deepEqual(
    drizzleSchemaValues('drizzle.config.json', JSON.stringify({ schema: './src/db/schema', out: './drizzle' })),
    ['./src/db/schema'], 'JSON string value');
  assert.deepEqual(
    drizzleSchemaValues('drizzle.config.json', JSON.stringify({ schema: ['./a', './b'] })),
    ['./a', './b'], 'JSON list value');
  assert.deepEqual(drizzleSchemaValues('drizzle.config.json', '{not json'), [], 'unreadable JSON -> no values');
  assert.deepEqual(drizzleSchemaValues('drizzle.config.ts', "export default defineConfig({ out: './drizzle' });\n"), [], 'no schema key -> no values');
  assert.deepEqual(
    drizzleSchemaValues('drizzle.config.ts', "import { schema } from './somewhere';\nexport default defineConfig({ out: './drizzle' });\n"),
    [], 'a schema import is not a schema value');
});

// --- wranglerMainValues: toml / json / jsonc / env / controls -------

test('config-dir-entries: wranglerMainValues reads main in all three formats, env overrides only (batch 94)', () => {
  assert.deepEqual(
    wranglerMainValues('wrangler.toml', 'name = "w"\nmain = "src/worker.ts"\n[env.staging]\nmain = "src/staging.ts"\n[vars]\nmain = "src/vars.ts"\n'),
    ['src/worker.ts', 'src/staging.ts'], 'toml: top-level + env main, [vars] main is a variable');
  assert.deepEqual(
    wranglerMainValues('wrangler.toml', '# main = "src/commented.ts"\nname = "w"\n'),
    [], 'toml: commented-out main never counts');
  assert.deepEqual(
    wranglerMainValues('wrangler.toml', 'env.prod.main = "src/prod.ts"\n'),
    ['src/prod.ts'], 'toml: dotted env main counts');
  assert.deepEqual(
    wranglerMainValues('wrangler.json', JSON.stringify({ main: 'src/index.js', env: { staging: { main: 'src/staging.js' } }, vars: { main: 'src/vars.js' } })),
    ['src/index.js', 'src/staging.js'], 'json: top-level + env main, vars main ignored');
  assert.deepEqual(
    wranglerMainValues('wrangler.jsonc', '{\n  // "main": "src/commented.ts",\n  "main": "src/worker.ts",\n  "vars": { "docs": "https://example.com//x" },\n}\n'),
    ['src/worker.ts'], 'jsonc: comments + trailing commas stripped, // inside a string survives');
  assert.deepEqual(wranglerMainValues('wrangler.jsonc', '{not json'), [], 'unreadable jsonc -> no values');
  assert.deepEqual(wranglerMainValues('wrangler.toml', ''), [], 'empty file -> no values');
  assert.deepEqual(wranglerMainValues('wrangler.toml', null), [], 'unreadable file -> no values');
});

// --- wranglerBuildValues / wranglerAssetsValues (batch 98) ----------

test('config-dir-entries: wrangler build/assets values read all three formats, env overrides only (batch 98)', () => {
  const toml = [
    '[build]',
    '  command = "node build-root.mjs"',
    '  cwd = "sub"',
    '[assets]',
    '  directory = "./public"',
    '[env.staging.build]',
    '  command = "node staging.mjs"',
    '[env.staging.assets]',
    '  directory = "./staging-public"',
    '[vars]',
    '  command = "node not-run.js"',
    '  directory = "./vars-assets"',
    '# [build]',
    '# command = "node commented.js"',
  ].join('\n');
  assert.deepEqual(wranglerBuildValues('wrangler.toml', toml), [
    { command: 'node build-root.mjs', cwd: 'sub' },
    { command: 'node staging.mjs', cwd: '' },
  ], 'toml: top-level + env build, [vars] command is a variable');
  assert.deepEqual(wranglerAssetsValues('wrangler.toml', toml),
    ['./public', './staging-public'], 'toml: top-level + env assets, [vars] directory ignored');
  assert.deepEqual(
    wranglerBuildValues('wrangler.toml', 'build.command = "node dotted.js"\nenv.prod.build.cwd = "app"\nenv.prod.build.command = "node prod.js"\n'),
    [{ command: 'node dotted.js', cwd: '' }, { command: 'node prod.js', cwd: 'app' }],
    'toml: dotted keys count, cwd pairs with its own scope');
  assert.deepEqual(
    wranglerAssetsValues('wrangler.toml', '[env.staging]\nassets.directory = "./dotted-public"\n'),
    ['./dotted-public'], 'toml: dotted key inside an env table belongs to that env');
  const json = JSON.stringify({
    build: { command: 'node run.js', cwd: 'sub' },
    assets: { directory: './static' },
    env: { staging: { build: { command: 'node stage.js' }, assets: { directory: './stage-static' } } },
    vars: { command: 'node not-run.js', directory: './vars-assets' },
  });
  assert.deepEqual(wranglerBuildValues('wrangler.json', json), [
    { command: 'node run.js', cwd: 'sub' },
    { command: 'node stage.js', cwd: '' },
  ], 'json: top-level + env build, vars ignored');
  assert.deepEqual(wranglerAssetsValues('wrangler.json', json),
    ['./static', './stage-static'], 'json: top-level + env assets');
  assert.deepEqual(
    wranglerBuildValues('wrangler.jsonc', '{\n  // "build": {"command": "node commented.js"},\n  "build": {"command": "node live.js"},\n}\n'),
    [{ command: 'node live.js', cwd: '' }], 'jsonc: commented-out build never counts');
  assert.deepEqual(wranglerBuildValues('wrangler.jsonc', '{not json'), [], 'unreadable jsonc -> no values');
  assert.deepEqual(wranglerAssetsValues('wrangler.toml', ''), [], 'empty file -> no values');
  assert.deepEqual(wranglerBuildValues('wrangler.toml', null), [], 'unreadable file -> no values');
});


// --- netlifyBuildCommands (batch 99) --------------------------------

test('config-dir-entries: netlify build/context/ignore commands, base pairing, controls (batch 99)', () => {
  const toml = [
    '[build]',
    '  base = "sub"',
    '  command = "node build.js"',
    '  ignore = "node ignore.js"',
    '[context.production]',
    '  command = "node prod.js"',
    '[context.staging]',
    '  base = "stage"',
    '  command = "node staging.js"',
    '[build.environment]',
    '  command = "node envctl.js"',
    '# [context.dev]',
    '# command = "node commented.js"',
  ].join('\n');
  assert.deepEqual(netlifyBuildCommands(toml), [
    { command: 'node build.js', base: 'sub', source: '[build] command' },
    { command: 'node ignore.js', base: 'sub', source: '[build] ignore' },
    { command: 'node prod.js', base: 'sub', source: '[context.production] command' },
    { command: 'node staging.js', base: 'stage', source: '[context.staging] command' },
  ], 'build + context commands inherit the build base; a context base wins; environment/commented register nothing');
  assert.deepEqual(
    netlifyBuildCommands('build.command = "node dotted.js"\ncontext.production.command = "node prod.js"\n'),
    [
      { command: 'node dotted.js', base: '', source: 'build.command' },
      { command: 'node prod.js', base: '', source: 'context.production.command' },
    ], 'dotted keys count');
  assert.deepEqual(netlifyBuildCommands(''), [], 'empty file -> no commands');
  assert.deepEqual(netlifyBuildCommands(null), [], 'unreadable file -> no commands');
});

// --- configEntryPattern: the two shapes -----------------------------

test('config-dir-entries: configEntryPattern matches direct children, or any depth when recursive (batch 79)', () => {
  const direct = new RegExp(configEntryPattern('netlify/functions', false));
  assert.ok(direct.test('netlify/functions/hello.js'), 'direct child matches');
  assert.ok(!direct.test('netlify/functions/nested/hello.js'), 'nested child does not match a direct-only pattern');
  assert.ok(!direct.test('other/functions/hello.js'), 'another functions dir does not match');
  assert.ok(!direct.test('deep/netlify/functions/hello.js'), 'root-anchored: a deeper netlify/functions does not match');
  const recursive = new RegExp(configEntryPattern('functions', true));
  assert.ok(recursive.test('functions/api-hello.js'), 'top-level functions file matches');
  assert.ok(recursive.test('functions/nested/deep-hello.js'), 'nested functions file matches');
  assert.ok(!recursive.test('src/functions/helper.js'), 'a src/functions file does not match the root pattern');
  assert.ok(!new RegExp(configEntryPattern('a+b/c.d', false)).test('aXb/cXd/x.js'), 'regex metacharacters in the dir are escaped');
});

// --- configEntryNestedPatterns: the three Netlify shapes -------------

test('config-dir-entries: configEntryNestedPatterns matches direct, index, and same-named files only (batch 85)', () => {
  const pats = configEntryNestedPatterns('netlify/functions').map((p) => new RegExp(p));
  assert.equal(pats.length, 3, 'three patterns: direct + index + same-named');
  const matches = (rel) => pats.some((re) => re.test(rel));
  assert.ok(matches('netlify/functions/hello.js'), 'direct child matches');
  assert.ok(matches('netlify/functions/greet/greet.js'), 'subdir same-named file matches');
  assert.ok(matches('netlify/functions/users/index.js'), 'subdir index file matches');
  assert.ok(matches('netlify/functions/users/index.ts'), 'index form is extension-agnostic');
  assert.ok(!matches('netlify/functions/users/util.js'), 'helper inside a subdirectory does not match');
  assert.ok(!matches('netlify/functions/deep/a/b.js'), 'two levels down does not match');
  assert.ok(!matches('netlify/functions/greet/other.js'), 'other file in a subdirectory does not match');
  assert.ok(!matches('other/functions/hello.js'), 'another functions dir does not match');
  assert.ok(!matches('deep/netlify/functions/hello.js'), 'root-anchored: a deeper netlify/functions does not match');
  assert.ok(!matches('netlify/functions/greet/index.js.bak'), 'index with a trailing suffix does not match');
  assert.ok(!matches('netlify/functions/greet/index.d.ts'), 'index.d.ts is not the index entry (base is index.d, same as the file rule)');
  assert.ok(!matches('netlify/functions/greet/greet.d.ts'), 'same-named .d.ts is not the entry either');
  assert.ok(!new RegExp(configEntryNestedPatterns('a+b/c.d')[2]).test('aXb/cXd/cXd/x.js'), 'regex metacharacters in the dir are escaped');
});

// --- loadFrameworks: dynamic injection ------------------------------

test('config-dir-entries: loadFrameworks appends configured-dir patterns, dedupes, skips outside dirs (batch 79)', () => {
  const root = path.join('/tmp', 'config-dir-test');
  const dirs = [
    { kind: 'netlify', dir: path.join(root, 'custom-fns'), recursive: false },
    { kind: 'netlify', dir: path.join(root, 'custom-fns'), recursive: false, nested: true },
    { kind: 'drizzle', dir: path.join(root, 'src', 'db', 'schema'), recursive: false },
    { kind: 'wrangler', dir: path.join(root, 'functions'), recursive: true },
    { kind: 'netlify', dir: path.join(root, '..', 'outside'), recursive: false },
  ];
  const packs = loadFrameworks(FRAMEWORKS_DIR, dirs, root);
  const byFile = (name) => packs.find((p) => p._file === name);
  const netlify = byFile('netlify.json');
  assert.ok(netlify.entryPatterns.includes('^custom-fns/[^/]+$'), 'netlify: custom dir pattern appended');
  assert.ok(netlify.entryPatterns.includes('^custom-fns/[^/]+/index\\.[^/.]+$'), 'netlify: nested custom dir index pattern appended');
  assert.ok(netlify.entryPatterns.includes('^custom-fns/([^/]+)/\\1\\.[^/.]+$'), 'netlify: nested custom dir same-named pattern appended');
  assert.equal(netlify.entryPatterns.filter((p) => p === '^custom-fns/[^/]+$').length, 1, 'netlify: nested direct pattern dedupes against the plain one');
  assert.ok(netlify.entryPatterns.includes('^netlify/functions/[^/]+$'), 'netlify: static default pattern kept');
  assert.equal(netlify.entryPatterns.filter((p) => p === '^netlify/functions/[^/]+$').length, 1, 'netlify: no duplicate default pattern');
  assert.ok(!netlify.entryPatterns.some((p) => p.includes('outside')), 'netlify: outside-root dir never injected');
  const drizzle = byFile('drizzle.json');
  assert.deepEqual(drizzle.entryPatterns, ['^src/db/schema/[^/]+$'], 'drizzle: only the configured dir (no static pattern)');
  const wrangler = byFile('wrangler.json');
  assert.ok(wrangler.entryPatterns.includes('^functions/'), 'wrangler: static root pattern kept');
  assert.equal(wrangler.entryPatterns.filter((p) => p === '^functions/').length, 1, 'wrangler: dynamic pattern dedupes against the static one');
  // A pack loaded without discovery keeps its static patterns only.
  const plain = loadFrameworks(FRAMEWORKS_DIR);
  assert.deepEqual(plain.find((p) => p._file === 'drizzle.json').entryPatterns, [],
    'drizzle: no patterns without discovery (directory is fully configured)');
  assert.ok(plain.find((p) => p._file === 'netlify.json').entryPatterns.includes('^netlify/functions/[^/]+$'),
    'netlify: static default pattern without discovery');
});

// --- fixture scan: exact set -----------------------------------------

test('config-dir-entries: fixture grades live files KEEP, hides planted dead in gated dirs, surfaces plain controls SAFE (batch 79; nested + edge shapes batch 85)', () => {
  const { findings } = scan(FIXTURE);
  assert.equal(findings.length, 129, 'fixture: 129 findings');
  const counts = { SAFE: 0, REVIEW: 0, KEEP: 0 };
  for (const f of findings) counts[f.grade] += 1;
  assert.deepEqual(counts, { SAFE: 68, REVIEW: 6, KEEP: 55 }, 'fixture: 68 SAFE / 6 REVIEW / 55 KEEP');
  // Live files: no file finding, symbols KEEP via the packs.
  for (const [file, symbol] of [
    ['netlify/functions/hello.js', 'handler'],
    ['functions/api-hello.js', 'onRequest'],
    ['functions/nested/deep-hello.js', 'onRequestGet'],
    ['src/db/schema/users.ts', 'users'],
    ['custom-netlify/custom-fns/live-fn.js', 'handler'],
    ['netlify/functions/greet/greet.js', 'handler'],
    ['netlify/functions/users/index.js', 'handler'],
    ['custom-netlify/custom-fns/nested2/nested2.js', 'handler'],
    ['netlify/edge-functions/auth.js', 'handler'],
    ['netlify/edge-functions/auth.js', 'config'],
    ['netlify/server/index.js', 'config'],
    ['server-dep/netlify/server/index.ts', 'config'],
    ['included/live-included.js', 'liveIncluded'],
    ['exact/exact-included.js', 'exactIncluded'],
    ['workers/included-worker.js', 'includedWorker'],
    ['server-data/server-included.js', 'serverIncluded'],
    ['entry-config/netlify/server/data/live-entry.js', 'liveEntryData'],
    ['entry-config/netlify/shared/shared-entry.js', 'sharedEntryData'],
    ['server-dep/netlify/server/seed/seed-entry.ts', 'seedEntryData'],
    ['fn-config/netlify/functions/api.js', 'handler'],
    ['fn-config/netlify/functions/api.js', 'config'],
    ['fn-config/netlify/functions/plain.js', 'handler'],
    ['fn-config/fn-content/live.js', 'fnLiveData'],
    ['fn-config/fetch-data/fetch.js', 'fnFetchData'],
    ['fn-config/toml-global/global.js', 'fnGlobalData'],
    ['drizzle-mjs/src/schema/mjs-users.ts', 'mjsUsers'],
    ['drizzle-dev/src/schema/dev-users.ts', 'devUsers'],
    ['drizzle-glob/src/schema/glob-users.ts', 'globUsers'],
    ['drizzle-glob/src/db/orders.schema.ts', 'globOrders'],
    ['wrangler-json/functions/api/json-hello.js', 'onRequest'],
    ['wrangler-jsonc/functions/jsonc-hello.ts', 'onRequestGet'],
    ['wrangler-jsonc/src/jsonc-worker.ts', 'JsoncCounter'],
    ['wrangler-main/src/toml-worker.ts', 'TomlCounter'],
    ['wrangler-main/src/staging-worker.ts', 'StagingQueue'],
    ['drizzle-variant/src/schema/variant-users.ts', 'variantUsers'],
  ]) {
    assert.equal(byFile(findings, file), undefined, `${file}: no file finding (entry)`);
    assert.ok(bySymbol(findings, file, symbol, 'KEEP'), `${file} ${symbol} KEEP`);
  }
  // The live helper inside a function folder is live via the import
  // from the entry file, not via the entry rule.
  assert.equal(findings.find((f) => f.file.endsWith('netlify/functions/users/util.js')), undefined, 'users/util.js: no finding (imported by index.js)');
  // Precision controls (batch 85): a helper inside a function folder
  // and a file two levels down are NOT functions — they stay SAFE.
  assert.ok(byFile(findings, 'netlify/functions/users/dead-util.js', 'SAFE'), 'dead helper in a function folder: file SAFE');
  assert.ok(bySymbol(findings, 'netlify/functions/users/dead-util.js', 'deadFormat', 'SAFE'), 'dead helper in a function folder: symbol SAFE');
  assert.ok(byFile(findings, 'netlify/functions/deep/a/b.js', 'SAFE'), 'two levels down: file SAFE');
  assert.ok(bySymbol(findings, 'netlify/functions/deep/a/b.js', 'handler', 'SAFE'), 'two levels down: symbol SAFE');
  // Planted dead in the gated dirs: no file finding (the gate hides
  // the file), and their symbols grade KEEP — visible but never
  // auto-deletable. That is the accepted gate trade-off, the same as
  // the Ember component gate: the gate cannot tell a live function
  // from a dead one in the same directory.
  for (const [file, symbol] of [
    ['netlify/functions/dead-netlify.js', 'handler'],
    ['functions/dead-pages.js', 'onRequest'],
    ['netlify/functions/dead-nested/dead-nested.js', 'handler'],
    ['netlify/edge-functions/dead-edge.js', 'handler'],
    ['netlify/edge-functions/dead-edge.js', 'config'],
    ['src/db/schema/dead-table.ts', 'deadTable'],
    ['custom-netlify/custom-fns/dead-fn.js', 'handler'],
    ['drizzle-variant/src/schema/variant-dead-table.ts', 'variantDeadTable'],
  ]) {
    assert.equal(byFile(findings, file), undefined, `${file}: no file finding (gated)`);
    assert.ok(bySymbol(findings, file, symbol, 'KEEP'), `${file} ${symbol}: KEEP (gated, never auto-deleted)`);
  }
  // File-valued drizzle schema: kept by the string mention, not the
  // gate — file + symbol REVIEW, never SAFE.
  assert.ok(byFile(findings, 'drizzle-file/single.ts', 'REVIEW'), 'file-valued schema: file REVIEW via string mention');
  assert.ok(bySymbol(findings, 'drizzle-file/single.ts', 'single', 'REVIEW'), 'file-valued schema: symbol REVIEW');
  // Plain-package controls: the same directory names with NO config
  // files surface SAFE — the bare-directory ruling.
  assert.ok(byFile(findings, 'plain/functions/orphan.js', 'SAFE'), 'plain functions/: file SAFE');
  assert.ok(bySymbol(findings, 'plain/functions/orphan.js', 'onRequest', 'SAFE'), 'plain functions/: symbol SAFE');
  assert.ok(byFile(findings, 'plain/netlify/functions/orphan2.js', 'SAFE'), 'plain netlify/functions/: file SAFE');
  assert.ok(bySymbol(findings, 'plain/netlify/functions/orphan2.js', 'handler', 'SAFE'), 'plain netlify/functions/: symbol SAFE');
  assert.ok(byFile(findings, 'plain/netlify/functions/nested/nested.js', 'SAFE'), 'plain nested netlify/functions/: file SAFE (no config, pack does not apply)');
  assert.ok(bySymbol(findings, 'plain/netlify/functions/nested/nested.js', 'handler', 'SAFE'), 'plain nested netlify/functions/: symbol SAFE');
  // Netlify Server precision controls (batch 86): only the index
  // file is loaded by path — a dead sibling helper surfaces SAFE,
  // and the same server shape in the plain package (no netlify.toml,
  // no @netlify/server) is not kept.
  assert.ok(byFile(findings, 'netlify/server/dead-helper.js', 'SAFE'), 'dead server sibling helper: file SAFE');
  assert.ok(bySymbol(findings, 'netlify/server/dead-helper.js', 'deadServerHelper', 'SAFE'), 'dead server sibling helper: symbol SAFE');
  assert.ok(bySymbol(findings, 'plain/netlify/server/index.js', 'config', 'REVIEW'), 'plain server: config not KEEP (REVIEW via string mention in this fixture)');
  // Netlify included-files precision controls (batch 87): the
  // `!`-negated file is excluded from the bundle, so it surfaces
  // SAFE even though the table's glob covers it; the same layout in
  // the plain package (no netlify.toml) surfaces SAFE too.
  assert.ok(byFile(findings, 'included/excluded-included.js', 'SAFE'), 'negated included file: file SAFE');
  assert.ok(bySymbol(findings, 'included/excluded-included.js', 'excludedIncluded', 'SAFE'), 'negated included file: symbol SAFE');
  assert.ok(byFile(findings, 'plain/included/plain-included.js', 'SAFE'), 'plain included layout: file SAFE');
  assert.ok(bySymbol(findings, 'plain/included/plain-included.js', 'plainIncluded', 'SAFE'), 'plain included layout: symbol SAFE');
  // Entry-file config precision controls (batch 88): the negated
  // entry file surfaces SAFE; the toml-only file surfaces SAFE
  // because the complete entry list replaces the toml [server]
  // list; the same entry-config shape in the plain package (no
  // netlify.toml, no @netlify/server) surfaces SAFE.
  assert.ok(byFile(findings, 'entry-config/netlify/server/data/excluded-entry.js', 'SAFE'), 'negated entry-config file: file SAFE');
  assert.ok(bySymbol(findings, 'entry-config/netlify/server/data/excluded-entry.js', 'excludedEntryData', 'SAFE'), 'negated entry-config file: symbol SAFE');
  assert.ok(byFile(findings, 'entry-config/toml-data/toml-only.js', 'SAFE'), 'replaced toml-only file: file SAFE');
  assert.ok(bySymbol(findings, 'entry-config/toml-data/toml-only.js', 'tomlOnlyData', 'SAFE'), 'replaced toml-only file: symbol SAFE');
  assert.ok(byFile(findings, 'plain/netlify/server/data/plain-entry.js', 'SAFE'), 'plain entry-config layout: file SAFE');
  assert.ok(bySymbol(findings, 'plain/netlify/server/data/plain-entry.js', 'plainEntryData', 'SAFE'), 'plain entry-config layout: symbol SAFE');
  // Function inline-config precision controls (batch 89): the
  // negated draft surfaces SAFE; the per-function toml file
  // surfaces SAFE because api's complete inline list overrides
  // its [functions."api"] table; the global toml file above stays
  // KEEP because plain.js declares no inline list; the same
  // with-config shape in the plain package (no netlify.toml)
  // keeps nothing.
  assert.ok(byFile(findings, 'fn-config/fn-content/drafts/draft.js', 'SAFE'), 'negated fn-config file: file SAFE');
  assert.ok(bySymbol(findings, 'fn-config/fn-content/drafts/draft.js', 'fnDraftData', 'SAFE'), 'negated fn-config file: symbol SAFE');
  assert.ok(byFile(findings, 'fn-config/toml-api/api-only.js', 'SAFE'), 'overridden per-function toml file: file SAFE');
  assert.ok(bySymbol(findings, 'fn-config/toml-api/api-only.js', 'fnApiOnlyData', 'SAFE'), 'overridden per-function toml file: symbol SAFE');
  assert.ok(byFile(findings, 'plain/fn-content/plain-content.js', 'SAFE'), 'plain fn-config layout: file SAFE');
  assert.ok(bySymbol(findings, 'plain/fn-content/plain-content.js', 'plainFnData', 'SAFE'), 'plain fn-config layout: symbol SAFE');
  // Drizzle glob precision control (batch 91): a file matching
  // neither schema glob is ordinary code and surfaces SAFE.
  assert.ok(byFile(findings, 'drizzle-glob/src/db/plain-helper.ts', 'SAFE'), 'non-matching drizzle-glob helper: file SAFE');
  assert.ok(bySymbol(findings, 'drizzle-glob/src/db/plain-helper.ts', 'globHelper', 'SAFE'), 'non-matching drizzle-glob helper: symbol SAFE');
  assert.ok(bySymbol(findings, 'plain/netlify/functions/with-config.js', 'handler', 'SAFE'), 'plain with-config function: handler SAFE (no netlify.toml)');
  // Wrangler precision controls (batch 94): a commented-out main
  // registers nothing, and a [vars] main is a variable — its file
  // reads REVIEW via the string mention, its symbol stays SAFE.
  assert.ok(byFile(findings, 'wrangler-jsonc/src/commented-main.ts', 'SAFE'), 'commented-out main: file SAFE');
  assert.ok(bySymbol(findings, 'wrangler-jsonc/src/commented-main.ts', 'commentedMain', 'SAFE'), 'commented-out main: symbol SAFE');
  assert.ok(byFile(findings, 'wrangler-main/src/vars-main.ts', 'REVIEW'), '[vars] main: file REVIEW via string mention');
  assert.ok(bySymbol(findings, 'wrangler-main/src/vars-main.ts', 'varsMain', 'SAFE'), '[vars] main: symbol SAFE');
  // Wrangler build + assets (batch 98): the build-command scripts
  // (root, ci/, json cwd, per-environment) and the util only one
  // imports produce no finding; a dead export inside a live build
  // entry still surfaces SAFE (entry semantics, not a gate). The
  // served asset files are entries at any depth — the planted dead
  // asset and the dead widget export grade KEEP (the gate hides
  // them, the accepted trade-off).
  for (const file of [
    'wrangler-build/build-root.mjs',
    'wrangler-build/ci/gen.js',
    'wrangler-build/ci/gen-util.js',
    'wrangler-build/public/nested/widget.js',
    'wrangler-build/public/dead-asset.js',
    'wrangler-build-json/sub/run.js',
    'wrangler-build-json/static/site.js',
    'wrangler-env/staging-build.mjs',
    'wrangler-env/staging-public/stage.js',
  ]) {
    assert.equal(byFile(findings, file), undefined, `${file}: no file finding (wrangler build/assets entry)`);
  }
  assert.equal(findings.find((f) => f.file.endsWith('wrangler-build/ci/gen-util.js')), undefined,
    'gen-util.js: no finding (imported by the build entry)');
  assert.ok(bySymbol(findings, 'wrangler-build/build-root.mjs', 'deadBuildExport', 'SAFE'),
    'dead export in a live build entry: SAFE');
  assert.ok(bySymbol(findings, 'wrangler-build/public/dead-asset.js', 'deadAsset', 'KEEP'),
    'planted dead asset: KEEP (served-directory gate)');
  assert.ok(bySymbol(findings, 'wrangler-build/public/nested/widget.js', 'deadWidgetExport', 'KEEP'),
    'dead export in a served asset: KEEP (gate, any depth)');
  // Wrangler build/assets precision controls (batch 98): the
  // same-named file outside the build cwd, and the echo /
  // commented / [vars] shapes outside scripts/, all stay SAFE;
  // a bare public/ with no wrangler config registers nothing.
  for (const [file, symbol] of [
    ['wrangler-build-json/run.js', 'rootRunDead'],
    ['wrangler-build-controls/echoed.js', 'echoControlFn'],
    ['wrangler-build-controls/commented.js', 'commentControlFn'],
    ['wrangler-build-controls/not-run.js', 'notRun'],
    ['wrangler-build-controls/vars-assets/thing.js', 'varsThing'],
    ['plain/public/plain-app.js', 'plainApp'],
  ]) {
    assert.ok(byFile(findings, file, 'SAFE'), `${file}: file SAFE (control)`);
    assert.ok(bySymbol(findings, file, symbol, 'SAFE'), `${file} ${symbol}: SAFE (control)`);
  }
  // Netlify build commands (batch 99): the build / ignore /
  // context / dotted scripts and the util only one imports produce
  // no file finding; dead exports inside live entries still
  // surface SAFE (entry semantics, not a gate).
  for (const file of [
    'netlify-build/nb-build-root.mjs',
    'netlify-build/ci/nb-gen.js',
    'netlify-build/ci/nb-gen-util.js',
    'netlify-build/nb-ignore-check.js',
    'netlify-base/sub/nb-run.js',
    'netlify-context/nb-prod.js',
    'netlify-context/nb-staging.js',
    'netlify-dotted/nb-dotted.js',
    'netlify-dotted/nb-dotted-prod.js',
  ]) {
    assert.equal(byFile(findings, file), undefined, `${file}: no file finding (netlify build entry)`);
  }
  assert.equal(findings.find((f) => f.file.endsWith('netlify-build/ci/nb-gen-util.js')), undefined,
    'nb-gen-util.js: no finding (imported by the build entry)');
  assert.ok(bySymbol(findings, 'netlify-build/nb-build-root.mjs', 'nbDeadBuildExport', 'SAFE'),
    'dead export in a live netlify build entry: SAFE');
  // Netlify build precision controls (batch 99): the same-named
  // file outside the base, the echo / commented /
  // [build.environment] shapes, and the plain dead file all stay
  // SAFE.
  for (const [file, symbol] of [
    ['netlify-base/nb-run.js', 'nbRootRunDead'],
    ['netlify-build-controls/nb-echoed.js', 'nbEchoControlFn'],
    ['netlify-build-controls/nb-commented.js', 'nbCommentControlFn'],
    ['netlify-build-controls/nb-envctl.js', 'nbEnvControlFn'],
    ['netlify-build/nb-plain-dead.js', 'nbPlainDead'],
  ]) {
    assert.ok(byFile(findings, file, 'SAFE'), `${file}: file SAFE (control)`);
    assert.ok(bySymbol(findings, file, symbol, 'SAFE'), `${file} ${symbol}: SAFE (control)`);
  }
  // Plain-dead control at the root.
  assert.ok(byFile(findings, 'src/dead-plain.js', 'SAFE'), 'dead-plain: file SAFE');
  assert.ok(bySymbol(findings, 'src/dead-plain.js', 'deadPlain', 'SAFE'), 'dead-plain: symbol SAFE');
});

test('config-dir-entries: netlifyServerEntryFile finds index.ts/mts/js/mjs (batch 86, .mts batch 90)', () => {
  const fs = require('fs');
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-server-'));
  try {
    assert.equal(netlifyServerEntryFile(dir), null, 'no server dir: null');
    fs.mkdirSync(path.join(dir, 'netlify', 'server'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'netlify', 'server', 'helper.js'), 'export const x = 1;\n');
    assert.equal(netlifyServerEntryFile(dir), null, 'sibling helper only: null');
    fs.writeFileSync(path.join(dir, 'netlify', 'server', 'index.mts'), 'export const config = {};\n');
    assert.equal(netlifyServerEntryFile(dir), path.join(dir, 'netlify', 'server', 'index.mts'), 'index.mts found (batch 90)');
    fs.writeFileSync(path.join(dir, 'netlify', 'server', 'index.js'), 'export const config = {};\n');
    assert.equal(netlifyServerEntryFile(dir), path.join(dir, 'netlify', 'server', 'index.mts'), 'index.mts wins over index.js (docs order)');
    fs.writeFileSync(path.join(dir, 'netlify', 'server', 'index.ts'), 'export const config = {};\n');
    assert.equal(netlifyServerEntryFile(dir), path.join(dir, 'netlify', 'server', 'index.ts'), 'index.ts wins over index.js (docs order)');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('config-dir-entries: netlifyIncludedGroups reads functions, per-function, and server tables (batch 87)', () => {
  const groups = netlifyIncludedGroups([
    '[functions]',
    '  included_files = [',
    '    "data/**", # content files',
    '    "!data/excluded.js",',
    '  ]',
    '',
    '[functions."api"]',
    '  included_files = ["workers/*.js"]',
    '',
    '[server]',
    '  includedFiles = ["/server-data/**", "./exact/loader.js"]',
    '',
    '[build]',
    '  command = "npm run build"',
    '  # included_files = ["commented/**"]',
  ].join('\n'));
  assert.equal(groups.length, 3, 'three tables carry included patterns');
  assert.deepEqual(groups[0].include, ['data/**'], 'functions glob, multiline array, comment stripped');
  assert.deepEqual(groups[0].exclude, ['data/excluded.js'], 'negation split into exclude');
  assert.deepEqual(groups[1].include, ['workers/*.js'], 'per-function table');
  assert.equal(groups[0].fn, null, 'global [functions] table: no function name (batch 89)');
  assert.equal(groups[1].fn, 'api', 'per-function table: function name kept, quotes stripped (batch 89)');
  assert.equal(groups[2].fn, null, '[server] table: no function name');
  assert.deepEqual(
    netlifyIncludedGroups('functions."api".included_files = ["a/**"]\n').map((g) => g.fn),
    ['api'], 'dotted per-function key: function name kept (batch 89)');
  assert.deepEqual(groups[2].include, ['server-data/**', 'exact/loader.js'], 'server includedFiles, leading / and ./ stripped');
  assert.deepEqual(
    netlifyIncludedGroups('functions.included_files = ["a/**"]\nserver.includedFiles = ["b/**"]\n').map((g) => g.include),
    [['a/**'], ['b/**']], 'dotted top-level keys count');
  assert.deepEqual(netlifyIncludedGroups('[build]\n  command = "x"\n'), [], 'no included keys -> no groups');
  assert.deepEqual(netlifyIncludedGroups(''), [], 'empty file -> no groups');
  assert.deepEqual(netlifyIncludedGroups(null), [], 'unreadable file -> no groups');
});

test('config-dir-entries: netlifyGlobMatch covers the documented glob shapes only (batch 87)', () => {
  assert.ok(netlifyGlobMatch('data/**', 'data/live.js'), '** under a dir: direct child');
  assert.ok(netlifyGlobMatch('data/**', 'data/deep/nested.js'), '** under a dir: nested');
  assert.ok(!netlifyGlobMatch('data/**', 'other/live.js'), '** under a dir: sibling dir does not match');
  assert.ok(!netlifyGlobMatch('data/**', 'data'), '** under a dir: the dir itself does not match');
  assert.ok(netlifyGlobMatch('workers/*.js', 'workers/job.js'), '* within a segment');
  assert.ok(!netlifyGlobMatch('workers/*.js', 'workers/deep/job.js'), '* does not cross segments');
  assert.ok(netlifyGlobMatch('**/*.js', 'top.js'), '**/ matches zero directories');
  assert.ok(netlifyGlobMatch('**/*.js', 'a/b/top.js'), '**/ matches many directories');
  assert.ok(netlifyGlobMatch('exact/loader.js', 'exact/loader.js'), 'literal path matches itself');
  assert.ok(!netlifyGlobMatch('exact/loader.js', 'exact/loader.js.bak'), 'literal path does not match a suffix');
  assert.ok(netlifyGlobMatch('data/*.{js,ts}', 'data/x.ts'), 'brace alternatives');
  assert.ok(!netlifyGlobMatch('data/*.{js,ts}', 'data/x.py'), 'brace alternatives reject others');
  assert.ok(netlifyGlobMatch('node_modules/.geo/**', 'node_modules/.geo/data.js'), 'umami shape: dot-dir glob');
  assert.ok(!netlifyGlobMatch('a+b/*.js', 'aXb/x.js'), 'regex metacharacters are literal');
});

test('config-dir-entries: netlifyServerConfigIncludedFiles reads the exported config shapes only (batch 88)', () => {
  assert.deepEqual(
    netlifyServerConfigIncludedFiles('export const config = { includedFiles: ["data/**", "!data/x.js", "../shared/**"] };\n'),
    { include: ['data/**', '../shared/**'], exclude: ['data/x.js'], complete: true },
    'exported config, negation split, ../ kept');
  assert.deepEqual(
    netlifyServerConfigIncludedFiles('import type { Config } from "@netlify/server";\nexport const config: Config = {\n  path: "/api/*",\n  includedFiles: ["seed/**"],\n};\n'),
    { include: ['seed/**'], exclude: [], complete: true },
    'typed exported config (the docs shape)');
  assert.deepEqual(
    netlifyServerConfigIncludedFiles('export default {\n  config: { includedFiles: ["seed/**"] },\n  fetch: async (req) => new Response("ok"),\n};\n'),
    { include: ['seed/**'], exclude: [], complete: true },
    'Fetchable default export config property');
  assert.deepEqual(
    netlifyServerConfigIncludedFiles('const config = { includedFiles: ["a/**"] };\nexport { config };\n'),
    { include: ['a/**'], exclude: [], complete: true },
    'declaration re-exported by name');
  assert.deepEqual(
    netlifyServerConfigIncludedFiles('export const config = { includedFiles: [] };\n'),
    { include: [], exclude: [], complete: true },
    'empty list is complete (it still replaces the toml list)');
  assert.deepEqual(
    netlifyServerConfigIncludedFiles('export const config = { includedFiles: ["a/**", ...extra] };\n'),
    { include: ['a/**'], exclude: [], complete: false },
    'spread element: literals kept, list incomplete (toml not replaced)');
  assert.deepEqual(
    netlifyServerConfigIncludedFiles('export const config = { includedFiles: patterns };\n'),
    { include: [], exclude: [], complete: false },
    'variable value: nothing literal, incomplete');
  assert.equal(
    netlifyServerConfigIncludedFiles('const config = { includedFiles: ["a/**"] };\nexport default async (req) => new Response("ok");\n'),
    null, 'a config that is never exported registers nothing');
  assert.equal(
    netlifyServerConfigIncludedFiles('// export const config = { includedFiles: ["a/**"] };\nexport default async (req) => new Response("ok");\n'),
    null, 'commented-out config registers nothing');
  assert.equal(
    netlifyServerConfigIncludedFiles('export const config = { path: "/api/*", nested: { includedFiles: ["a/**"] } };\n'),
    null, 'a nested includedFiles key is not the config key');
  assert.equal(
    netlifyServerConfigIncludedFiles('export const config = { path: "includedFiles: [\\"a/**\\"]" };\n'),
    null, 'the key name inside a string registers nothing');
  assert.equal(netlifyServerConfigIncludedFiles('export const config = { path: "/api/*" };\n'), null, 'no includedFiles -> null');
  assert.equal(netlifyServerConfigIncludedFiles(''), null, 'empty file -> null');
  assert.equal(netlifyServerConfigIncludedFiles(null), null, 'unreadable file -> null');
});
