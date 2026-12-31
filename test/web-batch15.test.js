'use strict';

/**
 * Batch 15: grade parity for NestJS + Flask + Typer (worker B) and
 * Django (research follow-up) — the web analyzer's framework keeps
 * now match the CLI's, so the 139 batch-14 grade diffs close.
 *
 * (1) Route directories keep FILES, never symbols (NestJS + Django
 * opposite-direction diffs). The CLI's entry patterns make a file
 * under pages/ / app/ / routes/ an entry FILE, but only
 * test / config / manual / framework files keep their SYMBOLS
 * (src/confidence.js: keepFile includes isEntry, keepSymbols does
 * not). The web used to put isRouteFile in keepSymbols too, so a
 * NestJS controller under src/views/ kept all its @Get methods, and
 * Django methods under django/views/ kept theirs — while the CLI
 * graded them REVIEW. Removing isRouteFile from keepSymbols closes
 * the 4 nestjs diffs and 2 of the 9 django opposite-direction
 * diffs; Next.js pages/ and app/ files still keep their symbols
 * through frameworks/next.json entryPatterns (fwKeepReason).
 * (Batch 56 moved the NestJS controller fixture out of src/views/
 * into src/controllers/: views/ is no longer an entry pattern at
 * all, so the file itself now grades SAFE in both analyzers and the
 * methods still grade REVIEW.)
 *
 * (2) Raw decorator text (Flask + Typer). The CLI's tree-sitter
 * decorator node is the whole text including arguments, and its
 * frameworkKeepSymbol matches keepDecorators by substring over it.
 * The web recorded only the stripped first line — strings blanked,
 * continuation lines dropped — so two shapes were missed:
 * `@bp.route("/register", ...)` (the "register" that keeps it sits
 * in the route-path string) and a multi-line `@app.command(`
 * (the decorator was dropped at the continuation line by the
 * stale-decorator reset). parsePy now records decoratorsRaw — the
 * full raw text, strings intact, multi-line decorators joined
 * until their brackets balance — and the framework-decorator check
 * tests both texts. That closes the 3 flask-sqlalchemy diffs and
 * the 1 typer diff, without over-keeping the plain @bp.route
 * views (login / logout stay REVIEW on the web).
 *
 * Batch 47 breaks that last agreement on purpose, CLI-only:
 * `bp = Blueprint(...)` now resolves `@bp.route` to the pack's
 * `blueprint.route` entry in the CLI, so login / logout are KEEP
 * there while the web still grades them REVIEW. The divergence is
 * pinned in the batch47 gap test below, not ported — web work is
 * deprioritized (1 Dec 2026).
 *
 * (3) Django keepDecorators port. The web's FRAMEWORK_KEEP_DECORATORS
 * had Flask / pytest / Typer / Pydantic entries only — no Django
 * entries at all — while the CLI keeps 122 django symbols through
 * frameworks/django.json keepDecorators (116 "register", 6
 * "receiver"). Porting the list closes those 122.
 *
 * (4) keepNames port for JS/Python. The CLI's frameworkKeepSymbol
 * also keeps definitions by exact NAME (django.json: __init__,
 * __str__, save, clean, get_absolute_url — plus "ready", added to
 * the pack in this batch because Django calls AppConfig.ready()
 * at app load; and admin.action / admin.display, added to the
 * pack's keepDecorators because the admin invokes them). The web
 * had that check only for Java (javaFrameworkKeepSymbol), so a
 * Python ready() graded REVIEW while the CLI kept it. The web now
 * consults the same pack-derived JAVA_PACK_KEEP_NAMES map for
 * JS/Python, in the grading loop and in the same-file-liveness
 * conduit predicate. The pack change moves the CLI too — the fresh
 * CLI run over the django clone flips exactly the 9 ready()
 * methods to KEEP and nothing else — so django closes to 0 diffs
 * against a CLI run with the same pack.
 *
 * (5) Dynamic getattr() downgrade. The remaining 7 django
 * opposite-direction diffs are methods in files that call
 * getattr() — the CLI demotes them to REVIEW ("cannot prove safe")
 * and the web already had that check (parsed.dynamic); the
 * route-file KEEP was masking it. No new rule was needed: removing
 * isRouteFile from keepSymbols unblocks the existing check.
 *
 * These tests use the fixture directories
 * fixtures/py-batch15-framework-keeps and
 * fixtures/js-batch15-route-files (hand-written, not copied from
 * any repo) and assert web/CLI agreement on them: the two analyzers
 * must produce the same findings (grade, category, file, symbol,
 * line) for every planted item.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const os = require('os');
const { analyzeFiles, parsePy } = require('../docs/analyzer');

const ROOT = path.join(__dirname, '..');

function loadFixture(dir) {
  const base = path.join(ROOT, 'fixtures', dir);
  const files = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) files.push({ path: path.relative(base, full).split(path.sep).join('/'), content: fs.readFileSync(full, 'utf8') });
    }
  })(base);
  return analyzeFiles(files);
}

function webFindings(dir) {
  return loadFixture(dir).findings;
}

function cliFindings(dir) {
  return scan(path.join(ROOT, 'fixtures', dir)).findings;
}

function bySymbol(findings, file, symbol, grade) {
  return findings.find((f) => f.file.endsWith(file) && f.symbol === symbol && (!grade || f.grade === grade));
}

function agreeExactly(web, cli, label) {
  const key = (f) => `${f.grade}|${f.category}|${f.file}|${f.symbol || ''}|${f.startLine}`;
  const webKeys = web.map(key).sort();
  const cliKeys = cli.map(key).sort();
  assert.deepEqual(webKeys, cliKeys, `${label}: web/CLI finding sets must match exactly.\nweb-only: ${JSON.stringify(webKeys.filter((k) => !cliKeys.includes(k)))}\ncli-only: ${JSON.stringify(cliKeys.filter((k) => !webKeys.includes(k)))}`);
}

// --- Django decorator keeps ------------------------------------------

test('batch15 (py): Django @register / @receiver / @admin.register items are KEEP', () => {
  const f = webFindings('py-batch15-framework-keeps');
  for (const symbol of ['ordinal', 'pagination_tag', 'result_tag', 'clear_tasks_handlers']) {
    assert.ok(bySymbol(f, 'django_tags.py', symbol, 'KEEP'), `@register/@receiver function ${symbol} must be KEEP`);
  }
  assert.ok(bySymbol(f, 'django_tags.py', 'FlatPageAdmin', 'KEEP'), '@admin.register class must be KEEP');
  assert.ok(bySymbol(f, 'django_tags.py', 'OverlapsLookup', 'KEEP'), '@Field.register_lookup class must be KEEP');
  const cli = cliFindings('py-batch15-framework-keeps');
  assert.equal(bySymbol(cli, 'django_tags.py', 'ordinal').reason, 'framework pack django.json: decorator "register"');
  assert.equal(bySymbol(cli, 'django_tags.py', 'clear_tasks_handlers').reason, 'framework pack django.json: decorator "receiver"');
});

test('batch15 (py): Django @admin.action / @admin.display items are KEEP', () => {
  const f = webFindings('py-batch15-framework-keeps');
  assert.ok(bySymbol(f, 'django_tags.py', 'make_published', 'KEEP'), '@admin.action must be KEEP');
  assert.ok(bySymbol(f, 'django_tags.py', 'status_display', 'KEEP'), '@admin.display must be KEEP');
  const cli = cliFindings('py-batch15-framework-keeps');
  assert.equal(bySymbol(cli, 'django_tags.py', 'make_published').reason, 'framework pack django.json: decorator "admin.action"');
  assert.equal(bySymbol(cli, 'django_tags.py', 'status_display').reason, 'framework pack django.json: decorator "admin.display"');
});

// --- Flask blueprint routes -------------------------------------------

test('batch15 (py): Flask @bp.route("/register") and @login_required views are KEEP, plain route views stay REVIEW', () => {
  // Web findings only: the CLI now keeps login / logout too (batch 47
  // receiver resolution — `bp = Blueprint(...)` resolves `@bp.route`
  // to the pack's `blueprint.route` entry). See the batch47 gap test.
  // Batch 130: decorator matching is boundary-aware, so the web no
  // longer keeps register by the substring accident ("/register" in
  // the route path matching django.json "register"); register joins
  // login/logout in the receiver-resolution gap — the CLI keeps it
  // via `bp = Blueprint(...)`, the web grades it REVIEW.
  const f = webFindings('py-batch15-framework-keeps');
  assert.ok(bySymbol(f, 'flask_views.py', 'register', 'REVIEW'), 'register is REVIEW in the web — boundary-aware matching ends the "/register" substring accident');
  assert.ok(bySymbol(f, 'flask_views.py', 'create', 'KEEP'), 'create is KEEP — @login_required matches django.json "login_required"');
  assert.ok(bySymbol(f, 'flask_views.py', 'dashboard', 'KEEP'), 'dashboard is KEEP — bare @login_required matches');
  assert.ok(bySymbol(f, 'flask_views.py', 'login', 'REVIEW'), 'login stays REVIEW — its route text matches no pack rule');
  assert.ok(bySymbol(f, 'flask_views.py', 'logout', 'REVIEW'), 'logout stays REVIEW — its route text matches no pack rule');
});

// --- Typer multi-line decorator ----------------------------------------

test('batch15 (py): a multi-line @app.command(...) keeps its function like the single-line form', () => {
  const f = webFindings('py-batch15-framework-keeps');
  assert.ok(bySymbol(f, 'typer_cmds.py', 'main', 'KEEP'), 'main is KEEP — the multi-line decorator must survive its continuation lines');
  assert.ok(bySymbol(f, 'typer_cmds.py', 'create', 'KEEP'), 'create is KEEP — single-line @app.command()');
  assert.ok(bySymbol(f, 'typer_cmds.py', 'helper', 'REVIEW'), 'helper stays REVIEW — no decorator, exported but never imported');
});

test('batch15 (py): parsePy records the raw multi-line decorator text', () => {
  const p = parsePy('cmds.py', 'import typer\n\napp = typer.Typer()\n\n\n@app.command(\n    context_settings={"allow_extra_args": True, "ignore_unknown_options": True}\n)\ndef main(ctx: typer.Context):\n    pass\n');
  const main = p.definitions.find((d) => d.name === 'main');
  assert.ok(main, 'main must be recorded');
  assert.ok((main.decoratorsRaw || []).length === 1, 'the multi-line decorator must accumulate into one raw entry');
  assert.ok(main.decoratorsRaw[0].indexOf('app.command') >= 0, 'the raw text keeps the decorator name');
  assert.ok(main.decoratorsRaw[0].indexOf('allow_extra_args') >= 0, 'the raw text keeps the continuation-line arguments');
  const q = parsePy('views.py', '@bp.route("/register", methods=("GET", "POST"))\ndef register():\n    pass\n');
  const reg = q.definitions.find((d) => d.name === 'register');
  assert.ok(reg.decoratorsRaw[0].indexOf('/register') >= 0, 'the raw text keeps the route-path string the stripper blanks');
});

// --- Framework-resolved names -------------------------------------------

test('batch15 (py): Django framework-resolved names are KEEP, an unlisted name stays REVIEW', () => {
  const f = webFindings('py-batch15-framework-keeps');
  for (const symbol of ['ready', 'clean', 'save', 'get_absolute_url']) {
    assert.ok(bySymbol(f, 'app_config.py', symbol, 'KEEP'), `${symbol} must be KEEP — framework-resolved name`);
  }
  assert.ok(bySymbol(f, 'app_config.py', 'scrub', 'REVIEW'), 'scrub stays REVIEW — no framework rule names it');
  assert.ok(bySymbol(f, 'app_config.py', 'AppConfig', 'REVIEW'), 'the AppConfig class itself is an ordinary exported class, REVIEW');
});

// --- Dynamic getattr() under a route directory ---------------------------

test('batch15 (py): methods in a getattr() file under views/ are REVIEW, not route-file KEEP', () => {
  const f = webFindings('py-batch15-framework-keeps');
  for (const symbol of ['_get_current_year', '_get_current_month']) {
    const found = bySymbol(f, 'views/dates.py', symbol, 'REVIEW');
    assert.ok(found, `${symbol} must be REVIEW`);
    assert.ok(found.reason.indexOf('dynamic getattr()') >= 0, `${symbol} must carry the dynamic-getattr reason, got: ${found.reason}`);
  }
  const getter = bySymbol(f, 'views/dates.py', '_get_attr', 'REVIEW');
  assert.ok(getter && getter.reason.indexOf('dynamic getattr()') >= 0, '_get_attr itself is REVIEW via the dynamic check, never SAFE');
});

// --- Dead controls / false-positive rate ----------------------------------

test('batch15 (py): SAFE false-positive rate is 0% on the fixture', () => {
  const f = webFindings('py-batch15-framework-keeps');
  const safe = f.filter((x) => x.grade === 'SAFE');
  const expectedSafe = new Set([
    'function:dead_controls.py:_dead_private',
    'function:dead_controls.py:_also_dead',
    'variable:dead_controls.py:_dead_value',
  ]);
  assert.equal(safe.length, expectedSafe.size, `expected ${expectedSafe.size} SAFE findings, got ${safe.length}: ${JSON.stringify(safe.map((s) => `${s.category}:${s.file}:${s.symbol || ''}`))}`);
  for (const s of safe) {
    const key = `${s.category}:${s.file}:${s.symbol || ''}`;
    assert.ok(expectedSafe.has(key), `unexpected SAFE finding (false positive): ${key}`);
  }
});

test('batch47 (py): known web gap — the CLI resolves framework decorator receivers, the web does not', () => {
  // Batch 47 (CLI-only): `bp = Blueprint(...)` + `@bp.route("/login")`
  // is KEEP in the CLI (flask.json receiverConstructors: Blueprint ->
  // blueprint), while the web still matches decorator text only and
  // grades the plain route views REVIEW. Web work deprioritized
  // 1 Dec 2026; port when web focus resumes (record receiver
  // assignments in the web parsePy and resolve them in the
  // framework-decorator check, as the CLI does in
  // src/rules/frameworks.js). This replaces the old agreeExactly test
  // for this fixture: everything else still agrees exactly.
  const web = webFindings('py-batch15-framework-keeps');
  const cli = cliFindings('py-batch15-framework-keeps');
  // Batch 130 adds register: boundary-aware decorator matching ends
  // the web's "/register" substring accident, so register is kept
  // only by the CLI's receiver resolution now, like login/logout.
  for (const symbol of ['login', 'logout', 'register']) {
    assert.ok(bySymbol(web, 'flask_views.py', symbol, 'REVIEW'), `web: ${symbol} still REVIEW`);
    const kept = bySymbol(cli, 'flask_views.py', symbol, 'KEEP');
    assert.ok(kept, `CLI: ${symbol} KEEP via receiver resolution`);
    assert.ok(kept.reason.indexOf('via bp = Blueprint(...)') >= 0, `CLI reason must name the resolution, got: ${kept.reason}`);
  }
  const key = (f) => `${f.grade}|${f.category}|${f.file}|${f.symbol || ''}|${f.startLine}`;
  // Batch 56 adds a second gap on this fixture: views/ is no longer
  // an entry pattern, so the CLI surfaces views/dates.py (nothing
  // imports it) as a SAFE dead file while the web still hides it.
  // The file is genuinely unimported — the SAFE is correct, not a
  // false positive — and its methods stay REVIEW via the getattr
  // demotion in both analyzers.
  assert.ok(cli.find((f) => f.file.endsWith('views/dates.py') && f.category === 'file' && f.grade === 'SAFE'),
    'CLI: views/dates.py surfaces as a SAFE dead file once views/ stops being an entry pattern');
  assert.equal(web.find((f) => f.file.endsWith('views/dates.py') && f.category === 'file'), undefined,
    'web: views/dates.py still has no file finding (ungated entry pattern)');
  const isKnownGap = (f) => (f.file.endsWith('flask_views.py') && (f.symbol === 'login' || f.symbol === 'logout' || f.symbol === 'register'))
    || (f.file.endsWith('views/dates.py') && f.category === 'file');
  agreeExactly(web.filter((f) => !isKnownGap(f)), cli.filter((f) => !isKnownGap(f)), 'py-batch15-framework-keeps (excluding the batch-47 receiver gap and the batch-56 views/ gap)');
});

// --- NestJS route file / Next.js pages --------------------------------------

test('batch15 (ts): NestJS controller methods under src/controllers/ are REVIEW, not KEEP', () => {
  const f = webFindings('js-batch15-route-files');
  for (const symbol of ['page', 'section', 'decode', 'named']) {
    assert.ok(bySymbol(f, 'src/controllers/views.module.ts', symbol, 'REVIEW'), `${symbol} must be REVIEW — the CLI has no NestJS pack, so the controller methods are not framework-kept`);
  }
  assert.ok(bySymbol(f, 'src/controllers/views.module.ts', 'deadHelper', 'SAFE'), 'the unexported helper in the same file is still provably dead');
});

test('batch15 (ts): Next.js pages/ exports stay KEEP after the route-file fix', () => {
  const f = webFindings('js-batch15-route-files');
  assert.ok(bySymbol(f, 'src/pages/index.js', 'HomePage', 'KEEP'), 'a pages/ default export stays KEEP via next.json entryPatterns');
  assert.ok(bySymbol(f, 'src/pages/index.js', 'getServerSideProps', 'KEEP'), 'getServerSideProps stays KEEP as a framework-resolved export');
  assert.ok(bySymbol(f, 'src/pages/index.js', 'unusedPageExport', 'KEEP'), 'an unused pages/ export stays KEEP via next.json entryPatterns');
});

test('batch15 (ts): web and CLI agree exactly on the fixture', () => {
  agreeExactly(webFindings('js-batch15-route-files'), cliFindings('js-batch15-route-files'), 'js-batch15-route-files');
});

// --- Batch 54: known web gap — the CLI gates next.json on Next.js detection, the web does not ---

test('batch54: known web gap — the CLI gates next.json on Next.js detection, the web does not', () => {
  // Batch 54 (CLI-only): frameworks/next.json and the pages/ + app/
  // entry pattern in src/discover.js apply only when the repo shows
  // Next.js (a `next` dependency or a next.config.* file). The web
  // analyzer applies its next.json keeps and its route-directory
  // entry pattern unconditionally, so on a repo with no Next.js
  // signal it still KEEPs every planted item in
  // fixtures/framework-next-gate/ while the CLI surfaces them. Web
  // work is deprioritized (1 Dec 2026); port when web focus resumes
  // (gate docs/analyzer.js FRAMEWORK_KEEP_PATTERNS + ENTRY_PATTERNS
  // on the same detection, as the CLI does in src/rules/frameworks.js
  // and src/discover.js). This replaces the agreeExactly test for
  // this fixture: everything else still agrees exactly.
  const web = webFindings('framework-next-gate');
  const cli = cliFindings('framework-next-gate');
  // The web still KEEPs the gated symbols; the CLI surfaces them.
  const gated = [
    ['app/main.py', 'main'],
    ['app/orphan.py', 'orphan_fn'],
    ['app/util.py', 'dead_fn'],
    ['app/util.py', 'dead_var'],
    ['instrumentation.ts', 'register'],
    ['lib-gssp.js', 'getServerSideProps'],
    ['middleware.ts', 'middleware'],
    ['middleware.ts', 'config'],
    ['pages/about.js', 'AboutPage'],
    ['pages/about.js', 'aboutHelper'],
    ['pages/index.js', 'HomePage'],
    ['pages/index.js', 'getServerSideProps'],
    ['pages/index.js', 'unusedPageExport'],
    ['proxy.ts', 'proxy'],
    ['src/app/helper.ts', 'appHelper'],
  ];
  for (const [file, symbol] of gated) {
    const w = bySymbol(web, file, symbol, 'KEEP');
    assert.ok(w, `web: ${file} ${symbol} still KEEP (ungated next.json)`);
    // The web's three keep reasons for these shapes: the entry-pattern
    // reason names next.json, the keepExports reason does not
    // ('framework-resolved export "getServerSideProps"'), and the
    // middleware/proxy rule has its own text — all three are the
    // ungated next.json behaviour.
    assert.ok(w.reason.indexOf('next.json') >= 0
      || w.reason.indexOf('framework-resolved export') >= 0
      || w.reason.indexOf('Next.js middleware/proxy export') >= 0,
      `web KEEP reason must be a next.json keep, got: ${w.reason}`);
    const c = bySymbol(cli, file, symbol, 'REVIEW');
    assert.ok(c, `CLI: ${file} ${symbol} surfaces as REVIEW`);
    assert.equal(c.reason.indexOf('next.json'), -1, `CLI reason must not name next.json, got: ${c.reason}`);
  }
  // The web has no file finding for these (its route-directory entry
  // pattern still marks them entries); the CLI surfaces them as SAFE
  // dead files.
  for (const file of ['app/orphan.py', 'pages/about.js', 'middleware.ts', 'proxy.ts', 'src/app/helper.ts']) {
    assert.equal(web.find((f) => f.file.endsWith(file) && f.category === 'file'), undefined,
      `web: ${file} still has no file finding (ungated entry pattern)`);
    assert.ok(cli.find((f) => f.file.endsWith(file) && f.category === 'file' && f.grade === 'SAFE'),
      `CLI: ${file} surfaces as a SAFE dead file`);
  }
  // instrumentation.ts is the one gated file the web DOES report: as a
  // KEEP file (next.json keepFiles), while the CLI surfaces it SAFE.
  assert.ok(bySymbol(web, 'instrumentation.ts', null, 'KEEP')
    || web.find((f) => f.file.endsWith('instrumentation.ts') && f.category === 'file' && f.grade === 'KEEP'),
    'web: instrumentation.ts still KEEP as a file');
  assert.ok(cli.find((f) => f.file.endsWith('instrumentation.ts') && f.category === 'file' && f.grade === 'SAFE'),
    'CLI: instrumentation.ts surfaces as a SAFE dead file');
  // The web does not record a bare-identifier default export's local
  // (batch 32 is CLI-only): lib-anon.js anonDefault is CLI-only.
  assert.equal(web.find((f) => f.symbol === 'anonDefault'), undefined, 'web: anonDefault still has no finding');
  assert.ok(bySymbol(cli, 'lib-anon.js', 'anonDefault', 'REVIEW'), 'CLI: anonDefault surfaces as REVIEW');
  const key = (f) => `${f.grade}|${f.category}|${f.file}|${f.symbol || ''}|${f.startLine}`;
  const gatedKey = (f) => gated.some(([file, symbol]) => f.file.endsWith(file) && f.symbol === symbol);
  // Batch 132: the CLI's def-level cascade surfaces app/util.py
  // live_fn REVIEW (only caller main() is unimported); the web
  // analyzer has no cascade, so that finding is CLI-only too.
  const isKnownGap = (f) => gatedKey(f)
    || (f.category === 'file' && ['app/orphan.py', 'pages/about.js', 'middleware.ts', 'proxy.ts', 'src/app/helper.ts', 'instrumentation.ts'].some((file) => f.file.endsWith(file)))
    || f.symbol === 'anonDefault'
    || (f.file.endsWith('app/util.py') && f.symbol === 'live_fn');
  agreeExactly(web.filter((f) => !isKnownGap(f)), cli.filter((f) => !isKnownGap(f)), 'framework-next-gate (excluding the batch-54 next.json gate gap)');
});

// --- Batch 56: known web gap — the CLI gates routes/ / views/ on framework detection, the web does not ---

test('batch56: known web gap — the CLI gates routes/ and drops views/, the web still applies both unconditionally', () => {
  // Batch 56 (CLI-only): the routes/ entry pattern in src/discover.js
  // and the sveltekit.json / remix.json / ember.json packs apply only
  // when the file's nearest package shows the framework, and views/
  // is not an entry pattern at all. The web analyzer still applies
  // its routes/ / views/ entry pattern unconditionally and has no
  // sveltekit / remix / ember pack, so on fixtures/framework-routes-gate/
  // it disagrees with the CLI in three measured ways. Web work is
  // deprioritized (1 Dec 2026); port when web focus resumes (gate
  // docs/analyzer.js ENTRY_PATTERNS / ROUTE_DIR and FRAMEWORK_KEEP_PATTERNS
  // on the same detection, as the CLI does in src/discover.js and
  // src/rules/frameworks.js).
  const web = webFindings('framework-routes-gate');
  const cli = cliFindings('framework-routes-gate');
  // (1) Plain orphans: the web has no file finding for them (its
  // routes/ / views/ entry pattern still marks them entries); the
  // CLI surfaces them as SAFE dead files.
  for (const file of ['plain-app/src/routes/orphan.js', 'plain-app/src/views/orphan.py', 'plain-lib/src/routes/orphan.js']) {
    assert.equal(web.find((f) => f.file.endsWith(file) && f.category === 'file'), undefined,
      `web: ${file} still has no file finding (ungated entry pattern)`);
    assert.ok(cli.find((f) => f.file.endsWith(file) && f.category === 'file' && f.grade === 'SAFE'),
      `CLI: ${file} surfaces as a SAFE dead file`);
  }
  // (2) SvelteKit route exports: the web grades load / GET SAFE (a
  // false SAFE — it has no sveltekit pack); the CLI KEEPs them.
  // Batch 60 adds the nested blog route to the same list.
  for (const [file, symbol] of [
    ['sveltekit-app/src/routes/+layout.js', 'load'],
    ['sveltekit-app/src/routes/+page.js', 'load'],
    ['sveltekit-app/src/routes/+server.js', 'GET'],
    ['sveltekit-app/src/routes/about/+page.js', 'load'],
    ['sveltekit-app/src/routes/blog/+page.js', 'load'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'SAFE'), `web: ${file} ${symbol} still SAFE (no sveltekit pack)`);
    assert.ok(bySymbol(cli, file, symbol, 'KEEP'), `CLI: ${file} ${symbol} KEEP via sveltekit.json`);
  }
  // (3) Ember / Remix route symbols: the web keeps them, but for the
  // wrong reason — next.json's (^|/)app/ pattern matches the `app/`
  // segment of ember-app/app/routes/ and remix-app/app/routes/,
  // not any ember / remix pack. The CLI keeps them via ember.json /
  // remix.json.
  for (const [file, symbol, pack] of [
    ['ember-app/app/routes/about.js', 'AboutRoute', 'ember.json'],
    ['ember-app/app/routes/index.js', 'IndexRoute', 'ember.json'],
    ['remix-app/app/routes/_index.tsx', 'Index', 'remix.json'],
    ['remix-app/app/routes/home.tsx', 'Home', 'remix.json'],
    ['remix-app/app/routes/home.tsx', 'loader', 'remix.json'],
  ]) {
    const w = bySymbol(web, file, symbol, 'KEEP');
    assert.ok(w, `web: ${file} ${symbol} still KEEP`);
    assert.ok(w.reason.indexOf('next.json') >= 0, `web KEEP reason must be the accidental next.json app/ match, got: ${w.reason}`);
    const c = bySymbol(cli, file, symbol, 'KEEP');
    assert.ok(c, `CLI: ${file} ${symbol} KEEP`);
    assert.ok(c.reason.indexOf(pack) >= 0, `CLI KEEP reason must name ${pack}, got: ${c.reason}`);
  }
  // (4) Batch 60: the plain helpers agree on symbols — both analyzers
  // grade deadHelper / deadConst / deadBlogHelper SAFE — but the web
  // still hides the dead helper FILES (its ungated routes/ entry
  // pattern marks them entries); the CLI surfaces them as SAFE dead
  // files now that the SvelteKit rule is +-prefixed.
  for (const [file, symbol] of [
    ['sveltekit-app/src/routes/helpers.js', 'deadHelper'],
    ['sveltekit-app/src/routes/helpers.js', 'deadConst'],
    ['sveltekit-app/src/routes/blog/helpers.js', 'deadBlogHelper'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'SAFE'), `web: ${file} ${symbol} SAFE`);
    assert.ok(bySymbol(cli, file, symbol, 'SAFE'), `CLI: ${file} ${symbol} SAFE`);
  }
  for (const file of ['sveltekit-app/src/routes/helpers.js', 'sveltekit-app/src/routes/blog/helpers.js']) {
    assert.equal(web.find((f) => f.file.endsWith(file) && f.category === 'file'), undefined,
      `web: ${file} still has no file finding (ungated routes/ entry pattern)`);
    assert.ok(cli.find((f) => f.file.endsWith(file) && f.category === 'file' && f.grade === 'SAFE'),
      `CLI: ${file} surfaces as a SAFE dead file`);
  }
  // The live helper imported by +page.js has no finding on either side.
  assert.equal(web.find((f) => f.symbol === 'liveHelper'), undefined, 'web: liveHelper has no finding');
  assert.equal(cli.find((f) => f.symbol === 'liveHelper'), undefined, 'CLI: liveHelper has no finding');
});

// --- Batch 57: known web gap — the CLI resolves nested-package Python absolute imports, the web does not ---

test('batch57: known web gap — the CLI resolves nested-package absolute imports from the package root, the web does not', () => {
  // Batch 57 (CLI-only): src/graph.js resolvePyModule tries each
  // ancestor package-boundary directory (package.json, named
  // pyproject.toml / setup.py / setup.cfg, Django manage.py) as a
  // Python import root, so `from app.util import live_fn` inside
  // packages/plain-lib/ resolves from packages/plain-lib/. The web
  // analyzer's resolvePyModule tries only the importing file's
  // directory and the scan root, so it never resolves the import —
  // and its Python model keeps every module-level function anyway,
  // so it cannot distinguish the imported util.py from the dead
  // dead.py at all. Web work is deprioritized (1 Dec 2026); port
  // when web focus resumes (teach docs/analyzer.js resolvePyModule
  // the same ancestor-manifest walk, as the CLI does in src/graph.js
  // with discover.js manifestDirs).
  const web = webFindings('py-nested-imports');
  const cli = cliFindings('py-nested-imports');
  // The web still KEEPs live_fn exactly like the dead dead_fn control
  // (both unimported exports in its model). Batch 132: the CLI
  // reports nothing for plain-lib's live_fn (library package —
  // run() is a public-surface conduit) but surfaces plain-js's
  // live_fn REVIEW through the def-level cascade (its only caller
  // run() is itself unimported) — still proof the import resolved,
  // since an unresolved import would name no caller.
  for (const pkg of ['plain-lib', 'plain-js']) {
    const w = bySymbol(web, `packages/${pkg}/app/util.py`, 'live_fn', 'KEEP');
    assert.ok(w, `web: ${pkg} live_fn still KEEP (nested absolute import unresolved)`);
  }
  assert.equal(bySymbol(cli, 'packages/plain-lib/app/util.py', 'live_fn'), undefined,
    'CLI: plain-lib live_fn has no finding (library conduit)');
  const plainJsLive = bySymbol(cli, 'packages/plain-js/app/util.py', 'live_fn', 'REVIEW');
  assert.ok(plainJsLive, 'CLI: plain-js live_fn REVIEW through the cascade');
  assert.deepEqual(plainJsLive.evidence.cascade.via, ['packages/plain-js/app/main.py:run'],
    'CLI: plain-js live_fn cascade names run() as the only caller');
  // The web cannot distinguish the imported file from the dead one:
  // neither gets a file finding, while the CLI flags dead.py and
  // clears util.py.
  for (const pkg of ['plain-lib', 'plain-js']) {
    assert.equal(web.find((f) => f.file.endsWith(`packages/${pkg}/app/util.py`) && f.category === 'file'), undefined,
      `web: ${pkg} util.py still has no file finding`);
    assert.equal(web.find((f) => f.file.endsWith(`packages/${pkg}/app/dead.py`) && f.category === 'file'), undefined,
      `web: ${pkg} dead.py still has no file finding`);
    assert.ok(cli.find((f) => f.file.endsWith(`packages/${pkg}/app/dead.py`) && f.category === 'file'),
      `CLI: ${pkg} dead.py surfaces as a dead file`);
  }
});

// --- Batch 58: known web gap — the CLI resolves src-layout Python absolute imports, the web does not ---

test('batch58: known web gap — the CLI resolves src-layout Python absolute imports from the manifest dir, the web does not', () => {
  // Batch 58 (CLI-only): src/graph.js resolvePyModule tries <manifestDir>/src/<parts>
  // after the flat <manifestDir>/<parts> candidate, so `from mypkg.core import live_fn`
  // inside packages/srclib/ resolves to packages/srclib/src/mypkg/core.py. The web
  // analyzer's resolvePyModule tries only the importing file's directory and the
  // scan root, so it never resolves the import — and its Python model grades an
  // unimported export REVIEW either way, so it cannot distinguish the imported
  // core.py from the dead dead.py at all. (Unlike batch 57's fixture, this one
  // lives under src/, not app/ — the web applies next.json's app/ entryPattern
  // ungated, which is why the batch-57 web findings read KEEP instead of REVIEW.)
  // Web work is deprioritized (1 Dec 2026); port when web focus resumes (teach
  // docs/analyzer.js resolvePyModule the same manifest-dir + src/ walk the CLI
  // does in src/graph.js with discover.js manifestDirs).
  const web = webFindings('py-src-layout');
  const cli = cliFindings('py-src-layout');
  // The web grades live_fn exactly like the dead dead_fn control (both
  // unimported exports in its model); the CLI reports nothing for live_fn.
  const w = bySymbol(web, 'packages/srclib/src/mypkg/core.py', 'live_fn', 'REVIEW');
  assert.ok(w, 'web: srclib live_fn still REVIEW (src-layout import unresolved)');
  assert.equal(bySymbol(cli, 'packages/srclib/src/mypkg/core.py', 'live_fn'), undefined, 'CLI: srclib live_fn has no finding');
  // The web cannot distinguish the imported file from the dead one:
  // both get a library-kind file REVIEW, while the CLI clears core.py
  // and flags dead.py.
  assert.ok(web.find((f) => f.file.endsWith('packages/srclib/src/mypkg/core.py') && f.category === 'file'),
    'web: srclib core.py still has a file finding');
  assert.ok(web.find((f) => f.file.endsWith('packages/srclib/src/mypkg/dead.py') && f.category === 'file'),
    'web: srclib dead.py still has a file finding');
  assert.equal(cli.find((f) => f.file.endsWith('packages/srclib/src/mypkg/core.py') && f.category === 'file'), undefined,
    'CLI: srclib core.py has no file finding');
  assert.ok(cli.find((f) => f.file.endsWith('packages/srclib/src/mypkg/dead.py') && f.category === 'file'),
    'CLI: srclib dead.py surfaces as a dead file');
});

// --- Batch 59: known web gap — the CLI gates Remix app-shell entry files on Remix detection, the web does not ---

test('batch59: known web gap — the CLI keeps Remix root.tsx / entry files and surfaces plain-app copies, the web keeps both', () => {
  // Batch 59 (CLI-only): src/discover.js gates app/root.tsx and
  // app/entry.client.tsx / app/entry.server.tsx on a Remix dependency
  // in the file's nearest package (REMIX_ENTRY_FILE_PATTERN,
  // remixDirs), and frameworks/remix.json keeps their symbols the
  // same way. The web analyzer applies next.json's (^|/)app/
  // entryPattern ungated, so every file under any app/ directory
  // reads KEEP on the web — the right grade for the Remix shell for
  // the wrong reason (accidental next.json match, not remix.json),
  // and the wrong grade for the plain app's copies and for DeadNav
  // (a dead component under app/, hidden by the same match). Web work
  // is deprioritized (1 Dec 2026); port when web focus resumes (gate
  // docs/analyzer.js ENTRY_PATTERNS / FRAMEWORK_KEEP_PATTERNS on the
  // same per-package framework detection the CLI does, as batch 56
  // already notes for routes/).
  const web = webFindings('framework-routes-gate');
  const cli = cliFindings('framework-routes-gate');
  // (1) Plain-app copies: the web KEEPs them via the accidental
  // next.json app/ match; the CLI surfaces them as SAFE dead files.
  for (const [file, symbol] of [
    ['plain-app/app/root.tsx', 'App'],
    ['plain-app/app/root.tsx', 'loader'],
    ['plain-app/app/entry.client.tsx', 'hydrate'],
    ['plain-app/app/entry.server.tsx', 'handleRequest'],
  ]) {
    const w = bySymbol(web, file, symbol, 'KEEP');
    assert.ok(w, `web: ${file} ${symbol} still KEEP`);
    assert.ok(w.reason.indexOf('next.json') >= 0, `web KEEP reason must be the accidental next.json app/ match, got: ${w.reason}`);
    assert.ok(bySymbol(cli, file, symbol, 'SAFE'), `CLI: ${file} ${symbol} SAFE`);
    assert.ok(cli.find((f) => f.file.endsWith(file) && f.category === 'file' && f.grade === 'SAFE'),
      `CLI: ${file} surfaces as a SAFE dead file`);
    assert.equal(web.find((f) => f.file.endsWith(file) && f.category === 'file'), undefined,
      `web: ${file} still has no file finding (ungated app/ entry pattern)`);
  }
  // (2) DeadNav: the web KEEPs it (it sits under app/); the CLI
  // flags it SAFE — the web hides a genuinely dead component.
  const wDead = bySymbol(web, 'remix-app/app/components/DeadNav.tsx', 'DeadNav', 'KEEP');
  assert.ok(wDead, 'web: DeadNav still KEEP (accidental next.json app/ match)');
  assert.ok(bySymbol(cli, 'remix-app/app/components/DeadNav.tsx', 'DeadNav', 'SAFE'), 'CLI: DeadNav SAFE');
  // (3) Remix shell symbols: the web KEEPs them, but via next.json,
  // not remix.json. The CLI keeps them via remix.json.
  for (const [file, symbol] of [
    ['remix-app/app/root.tsx', 'App'],
    ['remix-app/app/root.tsx', 'loader'],
    ['remix-app/app/root.tsx', 'links'],
    ['remix-app/app/root.tsx', 'ErrorBoundary'],
    ['remix-app/app/entry.client.tsx', 'hydrate'],
    ['remix-app/app/entry.server.tsx', 'handleRequest'],
  ]) {
    const w = bySymbol(web, file, symbol, 'KEEP');
    assert.ok(w, `web: ${file} ${symbol} still KEEP`);
    assert.ok(w.reason.indexOf('next.json') >= 0, `web KEEP reason must be the accidental next.json app/ match, got: ${w.reason}`);
    const c = bySymbol(cli, file, symbol, 'KEEP');
    assert.ok(c, `CLI: ${file} ${symbol} KEEP`);
    assert.ok(c.reason.indexOf('remix.json') >= 0, `CLI KEEP reason must name remix.json, got: ${c.reason}`);
  }
});

// --- Batch 63: known web gap — the CLI gates SvelteKit hooks / params / instrumentation and Ember resolver modules, the web does not ---

test('batch63: known web gap — the CLI keeps SvelteKit hooks and Ember resolver modules, the web false-SAFEs the first and accident-keeps the second', () => {
  // Batch 63 (CLI-only): src/discover.js gates SvelteKit
  // src/hooks.server.js / hooks.client.js / hooks.js, src/params/*
  // and src/params.js, and src/instrumentation.server.js on an
  // @sveltejs/kit dependency in the file's nearest package, and
  // Ember app/adapters|components|controllers|helpers|initializers|
  // instance-initializers|locations|models|modifiers|serializers|
  // services|transforms plus app/app.js / router.js / resolver.js on
  // an ember-source / ember-cli dependency; frameworks/sveltekit.json
  // and frameworks/ember.json keep their symbols. The web analyzer
  // has no sveltekit / ember pack and still applies next.json's
  // (^|/)app/ entryPattern ungated, so on
  // fixtures/framework-routes-gate/ it disagrees with the CLI in
  // three measured ways. Web work is deprioritized (1 Dec 2026);
  // port when web focus resumes (gate docs/analyzer.js
  // ENTRY_PATTERNS / FRAMEWORK_KEEP_PATTERNS on the same per-package
  // framework detection the CLI does, as batches 56/59 already
  // note for routes/ and the Remix shell).
  const web = webFindings('framework-routes-gate');
  const cli = cliFindings('framework-routes-gate');
  // (1) SvelteKit hooks / params / instrumentation live exports: the
  // web grades them SAFE (false SAFEs — it has no sveltekit pack);
  // the CLI KEEPs them. The planted dead helpers follow the same
  // pattern (web SAFE, CLI KEEP — the accepted trade-off).
  for (const [file, symbol] of [
    ['sveltekit-app/src/hooks.server.js', 'handle'],
    ['sveltekit-app/src/hooks.server.js', 'handleFetch'],
    ['sveltekit-app/src/hooks.server.js', 'handleError'],
    ['sveltekit-app/src/hooks.server.js', 'deadHelper'],
    ['sveltekit-app/src/hooks.client.js', 'handleError'],
    ['sveltekit-app/src/hooks.client.js', 'deadClientHelper'],
    ['sveltekit-app/src/hooks.js', 'reroute'],
    ['sveltekit-app/src/hooks.js', 'transport'],
    ['sveltekit-app/src/hooks.js', 'deadUniversal'],
    ['sveltekit-app/src/params.js', 'params'],
    ['sveltekit-app/src/params.js', 'deadParamsHelper'],
    ['sveltekit-app/src/params/slug.js', 'match'],
    ['sveltekit-app/src/params/slug.js', 'deadParamHelper'],
    ['sveltekit-app/src/instrumentation.server.js', 'deadInstrHelper'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'SAFE'), `web: ${file} ${symbol} still SAFE (no sveltekit pack)`);
    assert.ok(bySymbol(cli, file, symbol, 'KEEP'), `CLI: ${file} ${symbol} KEEP via sveltekit.json`);
  }
  // The web also flags the hooks files themselves SAFE; the CLI has
  // no file finding for them.
  for (const file of ['sveltekit-app/src/hooks.server.js', 'sveltekit-app/src/hooks.js', 'sveltekit-app/src/params.js', 'sveltekit-app/src/params/slug.js']) {
    assert.ok(web.find((f) => f.file.endsWith(file) && f.category === 'file' && f.grade === 'SAFE'),
      `web: ${file} still surfaces as a SAFE dead file`);
    assert.equal(cli.find((f) => f.file.endsWith(file) && f.category === 'file'), undefined,
      `CLI: ${file} has no file finding`);
  }
  // (2) Ember resolver modules: the web keeps them, but for the wrong
  // reason — next.json's (^|/)app/ pattern matches the `app/`
  // segment, not any ember pack. The CLI keeps them via ember.json.
  // The web's accident also hides the genuinely dead util and the
  // plain-app controls, which the CLI surfaces as SAFE.
  for (const [file, symbol] of [
    ['ember-app/app/app.js', 'App'],
    ['ember-app/app/app.js', 'deadAppExport'],
    ['ember-app/app/router.js', 'Router'],
    ['ember-app/app/adapters/application.js', 'ApplicationAdapter'],
    ['ember-app/app/components/my-widget.js', 'MyWidgetComponent'],
    ['ember-app/app/components/my-widget.js', 'deadComponentExport'],
    ['ember-app/app/controllers/application.js', 'ApplicationController'],
    ['ember-app/app/services/session.js', 'SessionService'],
    ['ember-app/app/models/user.js', 'UserModel'],
    ['ember-app/app/helpers/format-date.js', 'formatDate'],
  ]) {
    const w = bySymbol(web, file, symbol, 'KEEP');
    assert.ok(w, `web: ${file} ${symbol} still KEEP`);
    assert.ok(w.reason.indexOf('next.json') >= 0, `web KEEP reason must be the accidental next.json app/ match, got: ${w.reason}`);
    const c = bySymbol(cli, file, symbol, 'KEEP');
    assert.ok(c, `CLI: ${file} ${symbol} KEEP`);
    assert.ok(c.reason.indexOf('ember.json') >= 0, `CLI KEEP reason must name ember.json, got: ${c.reason}`);
  }
  for (const [file, symbol] of [
    ['ember-app/app/utils/dead-util.js', 'deadUtilFn'],
    ['plain-app/app/components/widget.js', 'WidgetComponent'],
    ['plain-app/app/services/session.js', 'SessionService'],
  ]) {
    const w = bySymbol(web, file, symbol, 'KEEP');
    assert.ok(w, `web: ${file} ${symbol} still KEEP (accidental next.json app/ match)`);
    assert.ok(bySymbol(cli, file, symbol, 'SAFE'), `CLI: ${file} ${symbol} SAFE`);
  }
  // (3) Plain-app hooks files agree on both sides — the gate is
  // per package, so the same filenames without the framework dep
  // surface as SAFE (and init / register grade REVIEW on both via
  // the string net — console.log('init') / console.log('register')
  // in the SvelteKit app's own files).
  for (const [file, symbol] of [
    ['plain-app/src/hooks.server.js', 'handle'],
    ['plain-app/src/hooks.server.js', 'handleFetch'],
    ['plain-app/src/hooks.server.js', 'handleError'],
    ['plain-app/src/hooks.client.js', 'handleError'],
    ['plain-app/src/hooks.js', 'reroute'],
    ['plain-app/src/params/slug.js', 'match'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'SAFE'), `web: ${file} ${symbol} SAFE`);
    assert.ok(bySymbol(cli, file, symbol, 'SAFE'), `CLI: ${file} ${symbol} SAFE`);
  }
  for (const [file, symbol] of [
    ['plain-app/src/hooks.client.js', 'init'],
    ['plain-app/src/instrumentation.server.js', 'register'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'REVIEW'), `web: ${file} ${symbol} REVIEW`);
    assert.ok(bySymbol(cli, file, symbol, 'REVIEW'), `CLI: ${file} ${symbol} REVIEW`);
  }
});

// --- Drift guards: the web list must track the Django pack ------------------

test('batch15 (py): every django.json keepDecorator keeps a definition in the web', () => {
  const pack = JSON.parse(fs.readFileSync(path.join(ROOT, 'frameworks', 'django.json'), 'utf8'));
  const example = {
    receiver: '@receiver(post_save, sender=User)',
    register: '@register.filter',
    'admin.register': '@admin.register(Page)',
    login_required: '@login_required',
    permission_required: '@permission_required("app.view")',
    'admin.action': '@admin.action(description="Do it")',
    'admin.display': '@admin.display(description="Status")',
    register_lookup: '@Field.register_lookup',
  };
  for (const d of pack.keepDecorators) {
    const deco = example[d];
    assert.ok(deco, `drift-guard example missing for keepDecorator ${d} — add one`);
    const r = analyzeFiles([{ path: 'x.py', content: `${deco}\ndef guarded():\n    return 1\n` }]);
    const found = r.findings.find((x) => x.symbol === 'guarded');
    assert.ok(found && found.grade === 'KEEP', `keepDecorator "${d}" must keep a definition (got ${found ? found.grade : 'no finding'})`);
  }
});

test('batch15 (py): every django.json keepName keeps a definition in the web', () => {
  const pack = JSON.parse(fs.readFileSync(path.join(ROOT, 'frameworks', 'django.json'), 'utf8'));
  for (const name of pack.keepNames) {
    const r = analyzeFiles([{ path: 'x.py', content: `class Holder:\n    def ${name}(self):\n        pass\n` }]);
    const found = r.findings.find((x) => x.symbol === name);
    assert.ok(found && found.grade === 'KEEP', `keepName "${name}" must keep a definition (got ${found ? found.grade : 'no finding'})`);
  }
});

// --- Batch 64: known web gap — the CLI follows .svelte <script> imports, the web does not ---

test('batch64: known web gap — the CLI keeps modules imported only from .svelte components, the web false-SAFEs them', () => {
  // Batch 64 (CLI-only): src/parse-svelte.js parses a .svelte file's
  // <script> blocks with the JS/TS parser and records their imports,
  // so a remote-function module imported only from a component goes
  // live. The web analyzer does not parse .svelte files at all, so on
  // fixtures/svelte-remote/ it false-SAFEs every export whose only
  // importer is a component, and the route loads it has no sveltekit
  // pack for. Web work is deprioritized (1 Dec 2026); port when web
  // focus resumes (teach docs/analyzer.js the same script-block
  // import extraction, or at least the .svelte file shape).
  const web = webFindings('svelte-remote');
  const cli = cliFindings('svelte-remote');
  // (1) Live exports imported only from a component: web SAFE (false
  // SAFEs — a --fix on the web's report would delete live remote
  // functions); the CLI has no finding for them at all.
  for (const [file, symbol] of [
    ['src/routes/data.remote.js', 'getPosts'],
    ['src/routes/data.remote.js', 'createPost'],
    ['src/routes/data.remote.js', 'deletePost'],
    ['src/routes/ns.remote.js', 'getX'],
    ['src/routes/typed.remote.js', 'getTyped'],
    ['src/lib/moduleHelper.js', 'moduleHelper'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'SAFE'), `web: ${file} ${symbol} still SAFE (no .svelte parsing)`);
    assert.equal(cli.find((f) => f.file.endsWith(file) && f.symbol === symbol), undefined,
      `CLI: ${file} ${symbol} is live and must have no finding`);
  }
  // The module helper's file is SAFE on the web too (its only importer
  // is a module script); the CLI has no file finding for it.
  assert.ok(web.find((f) => f.file.endsWith('src/lib/moduleHelper.js') && f.category === 'file' && f.grade === 'SAFE'),
    'web: src/lib/moduleHelper.js still surfaces as a SAFE dead file');
  assert.equal(cli.find((f) => f.file.endsWith('src/lib/moduleHelper.js') && f.category === 'file'), undefined,
    'CLI: src/lib/moduleHelper.js has a live importer, so it gets no file finding');
  // (2) The route loads: web SAFE (no sveltekit pack), CLI KEEP.
  for (const file of ['src/routes/+page.js', 'src/routes/+page.server.js']) {
    assert.ok(bySymbol(web, file, 'load', 'SAFE'), `web: ${file} load still SAFE (no sveltekit pack)`);
    assert.ok(bySymbol(cli, file, 'load', 'KEEP'), `CLI: ${file} load KEEP via sveltekit.json`);
  }
  // (3) Agreement on the planted dead items: SAFE on both sides.
  for (const [file, symbol] of [
    ['src/routes/data.remote.js', 'deadRemote'],
    ['src/routes/users.remote.js', 'deadUserFn'],
    ['src/routes/stats.remote.js', 'deadStats'],
    ['src/routes/typed.remote.js', 'deadTyped'],
    ['src/lib/moduleHelper.js', 'deadModuleHelper'],
    ['src/lib/deadLib.js', 'deadLib'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'SAFE'), `web: ${file} ${symbol} SAFE`);
    assert.ok(bySymbol(cli, file, symbol, 'SAFE'), `CLI: ${file} ${symbol} SAFE`);
  }
  assert.ok(web.find((f) => f.file.endsWith('src/lib/deadLib.js') && f.category === 'file' && f.grade === 'SAFE'),
    'web: src/lib/deadLib.js still surfaces as a SAFE dead file');
  assert.ok(cli.find((f) => f.file.endsWith('src/lib/deadLib.js') && f.category === 'file' && f.grade === 'SAFE'),
    'CLI: src/lib/deadLib.js surfaces as a SAFE dead file');
});

// --- Batch 65: known web gap — the CLI gates Ember addon/ on the ember-addon keyword, the web does not ---

test('batch65: known web gap — the CLI keeps Ember addon modules, the web false-SAFEs them', () => {
  // Batch 65 (CLI-only): src/discover.js gates addon/ and
  // addon-test-support/ on the ember-addon keyword in the file's
  // nearest package.json, and frameworks/ember-addon.json keeps
  // their symbols (requires.packageKeyword). The web analyzer has
  // no ember-addon pack and applies next.json's (^|/)app/ pattern
  // ungated, so on fixtures/framework-ember-addon/ it disagrees
  // with the CLI in the measured ways below. Web work is
  // deprioritized (1 Dec 2026); port when web focus resumes (gate
  // docs/analyzer.js on the same per-package keyword detection and
  // add the ember-addon entryPatterns, as the CLI does in
  // src/discover.js and frameworks/ember-addon.json).
  const web = webFindings('framework-ember-addon');
  const cli = cliFindings('framework-ember-addon');
  // (1) Live addon symbols: the web grades them SAFE (false SAFEs —
  // it has no ember-addon pack); the CLI KEEPs them.
  for (const [file, symbol] of [
    ['ember-addon/addon/components/my-widget.js', 'MyWidget'],
    ['ember-addon/addon/components/my-widget.js', 'widgetHelper'],
    ['ember-addon/addon/helpers/format-date.js', 'formatDate'],
    ['ember-addon/addon/services/cart.js', 'Cart'],
    ['ember-addon/addon/services/cart.js', 'CART_KEY'],
    ['ember-addon/addon-test-support/helpers/wait-for.js', 'waitFor'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'SAFE'), `web: ${file} ${symbol} still SAFE (no ember-addon pack)`);
    assert.ok(bySymbol(cli, file, symbol, 'KEEP'), `CLI: ${file} ${symbol} KEEP via ember-addon.json`);
  }
  // (2) The addon files themselves: the web flags them (SAFE for the
  // planted-dead files, REVIEW for the live ones — its file branch
  // counts the live importers); the CLI has no file finding for any
  // of them (the keyword gate makes them entries).
  for (const [file, grade] of [
    ['ember-addon/addon/components/dead-widget.js', 'SAFE'],
    ['ember-addon/addon/components/my-widget.js', 'REVIEW'],
    ['ember-addon/addon/helpers/format-date.js', 'REVIEW'],
    ['ember-addon/addon/services/cart.js', 'REVIEW'],
    ['ember-addon/addon/utils/dead-util.js', 'SAFE'],
    ['ember-addon/addon-test-support/helpers/wait-for.js', 'SAFE'],
  ]) {
    assert.ok(web.find((f) => f.file.endsWith(file) && f.category === 'file' && f.grade === grade),
      `web: ${file} still surfaces as a ${grade} file`);
    assert.equal(cli.find((f) => f.file.endsWith(file) && f.category === 'file'), undefined,
      `CLI: ${file} has no file finding`);
  }
  // (3) The planted dead addon items are the one place the web is
  // more accurate than the CLI: it surfaces them SAFE while the CLI
  // KEEPs them (the gate's hiding cost, recorded in the batch log).
  for (const [file, symbol] of [
    ['ember-addon/addon/components/dead-widget.js', 'DeadWidget'],
    ['ember-addon/addon/components/dead-widget.js', 'deadWidgetHelper'],
    ['ember-addon/addon/utils/dead-util.js', 'deadUtil'],
    ['ember-addon/addon/helpers/format-date.js', 'deadHelperInLiveFile'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'SAFE'), `web: ${file} ${symbol} SAFE`);
    assert.ok(bySymbol(cli, file, symbol, 'KEEP'), `CLI: ${file} ${symbol} KEEP (gate hides it)`);
  }
  // (4) The Ember-app control's stray addon/ dir: the web grades its
  // file REVIEW (its file branch counts the app/ component's
  // same-named class); the CLI surfaces it as a SAFE dead file.
  assert.ok(web.find((f) => f.file.endsWith('ember-app-with-addon/addon/components/my-widget.js') && f.category === 'file' && f.grade === 'REVIEW'),
    'web: the Ember-app addon file still surfaces as a REVIEW file');
  assert.ok(cli.find((f) => f.file.endsWith('ember-app-with-addon/addon/components/my-widget.js') && f.category === 'file' && f.grade === 'SAFE'),
    'CLI: the Ember-app addon file surfaces as a SAFE dead file');
  // The plain addon's app/ re-export file: the web has no file
  // finding for it (its ungated app/ pattern marks it an entry —
  // the known batch-56 gap); the CLI surfaces it as a SAFE dead file.
  assert.equal(web.find((f) => f.file.endsWith('plain-addon/app/components/my-widget.js') && f.category === 'file'), undefined,
    'web: the plain app/ re-export still has no file finding (ungated app/ pattern)');
  assert.ok(cli.find((f) => f.file.endsWith('plain-addon/app/components/my-widget.js') && f.category === 'file' && f.grade === 'SAFE'),
    'CLI: the plain app/ re-export surfaces as a SAFE dead file');
  // Agreement: the util imported by the entry component stays live on
  // both sides, and the addon's own app/ re-exports have no finding
  // on either side.
  assert.equal(web.find((f) => f.symbol === 'liveUtil'), undefined, 'web: liveUtil has no finding');
  assert.equal(cli.find((f) => f.symbol === 'liveUtil'), undefined, 'CLI: liveUtil has no finding');
  assert.equal(web.find((f) => f.file.endsWith('ember-addon/app/components/my-widget.js')), undefined,
    'web: the addon app/ re-export has no finding');
  assert.equal(cli.find((f) => f.file.endsWith('ember-addon/app/components/my-widget.js')), undefined,
    'CLI: the addon app/ re-export has no finding');
});

// --- Batch 66: known web gap — the CLI records exports.X assignments and __all__ exports, the web does not ---

test('batch66: known web gap — the CLI grades exports.X / __all__ exports REVIEW, the web leaves them invisible', () => {
  // Batch 66 (CLI-only): src/parse-js.js records `exports.NAME = ...`
  // / `module.exports.NAME = ...` as export entries and no longer
  // counts the RHS (or the left member name) as a use, and
  // src/parse-py.js no longer addRefs a local definition listed in
  // `__all__` — so the definitions grade REVIEW as exported-but-
  // unimported. The web analyzer records no export entry for either
  // shape and counts the assignment RHS / __all__ string as a use,
  // so the same definitions get no finding at all there. Web work is
  // deprioritized (1 Dec 2026); port when web focus resumes (record
  // exports.X assignments in the web JS parser and stop counting
  // __all__ strings as uses of local definitions in parsePy).
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-web66-'));
  const write = (rel, content) => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  };
  write('package.json', '{"name": "probe", "version": "1.0.0", "type": "commonjs", "main": "index.js"}\n');
  write('mixed.js',
    'function deadFn() { return 1; }\n'
    + 'exports.deadFn = deadFn;\n'
    + 'function liveFn() { return 2; }\n'
    + 'module.exports.liveFn = liveFn;\n'
    + 'function aliasedLive() { return 3; }\n'
    + 'exports.aliased = aliasedLive;\n');
  write('index.js', "const mod = require('./mixed.js');\nconsole.log(mod.liveFn(), mod.aliased());\n");
  write('py/mod.py',
    'def dead_fn():\n'
    + '    return 1\n'
    + '\n'
    + 'def live_fn():\n'
    + '    return 2\n'
    + '\n'
    + 'def aliased_fn():\n'
    + '    return 3\n'
    + '\n'
    + '__all__ = ["dead_fn", "live_fn", "aliased_fn"]\n');
  write('py/__main__.py', 'from mod import live_fn\nprint(live_fn())\n');
  write('py/reexport.py', 'from typing import Annotated\n\n__all__ = ["Annotated"]\n');
  const files = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else files.push({ path: path.relative(dir, full).split(path.sep).join('/'), content: fs.readFileSync(full, 'utf8') });
    }
  })(dir);
  const web = analyzeFiles(files).findings;
  const cli = scan(dir).findings;
  // (1) The batch-66 shapes: CLI REVIEW, web invisible.
  assert.ok(bySymbol(cli, 'mixed.js', 'deadFn', 'REVIEW'), 'CLI: deadFn REVIEW via the exports.X entry');
  assert.equal(bySymbol(web, 'mixed.js', 'deadFn'), undefined, 'web: deadFn still invisible (no exports.X entry)');
  for (const symbol of ['dead_fn', 'aliased_fn']) {
    assert.ok(bySymbol(cli, 'py/mod.py', symbol, 'REVIEW'), `CLI: ${symbol} REVIEW via the __all__ entry`);
    assert.equal(bySymbol(web, 'py/mod.py', symbol), undefined, `web: ${symbol} still invisible (__all__ string counts as a use)`);
  }
  // (2) Agreement: the live exports stay live on both sides.
  for (const [file, symbol] of [['mixed.js', 'liveFn'], ['mixed.js', 'aliasedLive'], ['py/mod.py', 'live_fn']]) {
    assert.equal(bySymbol(web, file, symbol), undefined, `web: ${symbol} has no finding`);
    assert.equal(bySymbol(cli, file, symbol), undefined, `CLI: ${symbol} has no finding`);
  }
  assert.equal(bySymbol(web, 'py/reexport.py', 'Annotated'), undefined, 'web: the __all__ re-export import stays live');
  assert.equal(bySymbol(cli, 'py/reexport.py', 'Annotated'), undefined, 'CLI: the __all__ re-export import stays live');
  // (3) Agreement: the re-export module's file finding and the __all__ KEEP.
  assert.ok(web.find((f) => f.file.endsWith('py/reexport.py') && f.category === 'file' && f.grade === 'SAFE'),
    'web: reexport.py still surfaces as a SAFE file');
  assert.ok(cli.find((f) => f.file.endsWith('py/reexport.py') && f.category === 'file' && f.grade === 'SAFE'),
    'CLI: reexport.py still surfaces as a SAFE file');
  assert.ok(bySymbol(web, 'py/mod.py', '__all__', 'KEEP'), 'web: __all__ KEEP');
  assert.ok(bySymbol(cli, 'py/mod.py', '__all__', 'KEEP'), 'CLI: __all__ KEEP');
});

// --- Batch 67: known web gap — the CLI resolves Python absolute imports from config-declared package dirs, the web does not ---

test('batch67: known web gap — the CLI resolves config-declared Python package dirs (maturin python-source etc.), the web does not', () => {
  // Batch 67 (CLI-only): src/graph.js resolvePyModule tries each
  // package dir the package's own config declares (maturin
  // python-source, setuptools packages.find where / package-dir,
  // hatch packages, poetry packages ... from, setup.cfg package_dir)
  // as an import root, so `from mypkg.core import live_fn` inside
  // maturin-app/ resolves to maturin-app/python/mypkg/core.py. The
  // web analyzer's resolvePyModule tries only the importing file's
  // directory and the scan root, so it never resolves the import —
  // and its Python model grades an unimported export REVIEW either
  // way, so it cannot distinguish the imported core.py from the dead
  // dead.py at all. Web work is deprioritized (1 Dec 2026); port when
  // web focus resumes (teach docs/analyzer.js resolvePyModule the
  // same config-declared package dirs the CLI reads in
  // src/discover.js pyPackageRootsFromPyproject /
  // pyPackageRootsFromSetupCfg).
  const web = webFindings('py-package-dirs');
  const cli = cliFindings('py-package-dirs');
  // The web grades live_fn exactly like the dead dead_fn control (both
  // unimported exports in its model); the CLI reports nothing for live_fn.
  const w = bySymbol(web, 'maturin-app/python/mypkg/core.py', 'live_fn', 'REVIEW');
  assert.ok(w, 'web: maturin live_fn still REVIEW (python/ import unresolved)');
  assert.equal(bySymbol(cli, 'maturin-app/python/mypkg/core.py', 'live_fn'), undefined, 'CLI: maturin live_fn has no finding');
  // The web cannot distinguish the imported file from the dead one:
  // both get a library-kind file REVIEW, while the CLI clears core.py
  // and flags dead.py.
  assert.ok(web.find((f) => f.file.endsWith('maturin-app/python/mypkg/core.py') && f.category === 'file'),
    'web: maturin core.py still has a file finding');
  assert.ok(web.find((f) => f.file.endsWith('maturin-app/python/mypkg/dead.py') && f.category === 'file'),
    'web: maturin dead.py still has a file finding');
  assert.equal(cli.find((f) => f.file.endsWith('maturin-app/python/mypkg/core.py') && f.category === 'file'), undefined,
    'CLI: maturin core.py has no file finding');
  assert.ok(cli.find((f) => f.file.endsWith('maturin-app/python/mypkg/dead.py') && f.category === 'file'),
    'CLI: maturin dead.py surfaces as a dead file');
});

// --- Batch 68: known web gap — the CLI resolves cross-package Python imports through the workspace-package index, the web does not ---

test('batch68: known web gap — the CLI resolves cross-package Python imports (sibling package), the web does not', () => {
  // Batch 68 (CLI-only): src/discover.js builds a workspace-package
  // index (top-level package name -> package dir, from every
  // manifest's import roots) and src/graph.js resolvePyModule tries
  // it after the ancestor-manifest walk fails, so `from corelib
  // import live_fn` in app/main.py resolves to
  // core-lib/python/corelib/__init__.py. The web analyzer's
  // resolvePyModule tries only the importing file's directory and
  // the scan root, so it never resolves the import — and its Python
  // model grades an unimported export REVIEW either way, so it
  // cannot distinguish the imported core.py from the dead dead.py at
  // all. Web work is deprioritized (1 Dec 2026); port when web focus
  // resumes (teach docs/analyzer.js resolvePyModule the same
  // workspace-package index the CLI builds in src/discover.js
  // buildPyWorkspacePackages).
  const web = webFindings('py-workspace-imports');
  const cli = cliFindings('py-workspace-imports');
  // The web grades the cross-package live functions exactly like the
  // dead controls (both unimported exports in its model); the CLI
  // reports nothing for them.
  for (const [file, symbol] of [
    ['core-lib/python/corelib/core.py', 'core_fn'],
    ['dup-a/shared/__init__.py', 'a_fn'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'REVIEW'), `web: ${symbol} still REVIEW (cross-package import unresolved)`);
    assert.equal(bySymbol(cli, file, symbol), undefined, `CLI: ${symbol} has no finding`);
  }
  // The web cannot distinguish the imported file from the dead one:
  // core.py gets a file finding on the web and none on the CLI, while
  // the dead controls agree (b_fn and ghost_helper REVIEW on both).
  assert.ok(web.find((f) => f.file.endsWith('core-lib/python/corelib/core.py') && f.category === 'file'),
    'web: corelib core.py still has a file finding');
  assert.equal(cli.find((f) => f.file.endsWith('core-lib/python/corelib/core.py') && f.category === 'file'), undefined,
    'CLI: corelib core.py has no file finding');
  assert.ok(bySymbol(web, 'dup-b/shared/__init__.py', 'b_fn', 'REVIEW'), 'web: dup-b b_fn still REVIEW');
  assert.ok(bySymbol(cli, 'dup-b/shared/__init__.py', 'b_fn', 'REVIEW'), 'CLI: dup-b b_fn still REVIEW');
  assert.ok(bySymbol(web, 'plain/python/ghostpkg/__init__.py', 'ghost_helper', 'REVIEW'), 'web: ghost_helper still REVIEW');
  assert.ok(bySymbol(cli, 'plain/python/ghostpkg/__init__.py', 'ghost_helper', 'REVIEW'), 'CLI: ghost_helper still REVIEW');
});

// --- Batch 69: known web gap — the CLI resolves workspace subpath imports through the package.json exports map, the web does not ---

test('batch69: known web gap — the CLI resolves workspace subpath imports through exports to src/, the web does not', () => {
  // Batch 69 (CLI-only): src/graph.js resolveWorkspaceSelfRef consults
  // a workspace package's `exports` map when `<name>/<subpath>` misses
  // at `<pkg>/<subpath>` and tries the authoring source
  // `<pkg>/src/<subpath>` — so `import Badge from
  // 'my-addon-v2/components/badge'` in test-app resolves to
  // my-addon/src/components/badge.js. The web analyzer has no
  // workspace-package model at all (its bare-specifier imports are
  // external), so it cannot distinguish the live subpath modules
  // from the planted dead ones: both get a file REVIEW and the
  // imported symbol grades REVIEW there. Web work is deprioritized
  // (1 Dec 2026); port when web focus resumes (teach
  // docs/analyzer.js the same exports-map-to-src/ fallback the CLI
  // reads in src/graph.js exportsMapCoversSubpath).
  const web = webFindings('workspace-exports-subpath');
  const cli = cliFindings('workspace-exports-subpath');
  // The web grades every live subpath module exactly like the planted
  // dead modules (file REVIEW + imported symbol REVIEW); the CLI
  // reports nothing for the imported file or symbol.
  for (const [pkg, file, symbol] of [
    ['my-addon-v2', 'my-addon/src/components/badge.js', 'Badge'],
    ['my-addon-v2', 'my-addon/src/utils/format-date.js', 'formatDate'],
    ['my-addon-v2', 'my-addon/src/services/cart.js', 'CartService'],
    ['plain-addon', 'plain-addon/src/components/badge.js', 'Badge'],
    ['plain-addon', 'plain-addon/src/utils/format-date.js', 'formatDate'],
    ['plain-addon', 'plain-addon/src/services/cart.js', 'CartService'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'REVIEW'), `web: ${pkg} ${symbol} still REVIEW (subpath import unresolved)`);
    assert.equal(bySymbol(cli, file, symbol), undefined, `CLI: ${pkg} ${symbol} has no finding`);
    assert.ok(web.find((f) => f.file.endsWith(file) && f.category === 'file'), `web: ${pkg} ${file} still has a file finding`);
    assert.equal(cli.find((f) => f.file.endsWith(file) && f.category === 'file'), undefined, `CLI: ${pkg} ${file} has no file finding`);
  }
  // The planted dead controls agree on both analyzers.
  for (const [file, symbol] of [
    ['my-addon/src/components/dead-widget.js', 'DeadWidget'],
    ['my-addon/src/utils/dead-util.js', 'deadUtil'],
    ['plain-addon/src/components/dead-widget.js', 'DeadWidget'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'REVIEW'), `web: ${symbol} still REVIEW`);
    assert.ok(bySymbol(cli, file, symbol, 'REVIEW'), `CLI: ${symbol} still REVIEW`);
  }
  // Same gap, second shape: the web has no package.json `main` entry
  // model either, so addon-main.cjs (the v2 addon's published main)
  // gets a file REVIEW there and none on the CLI.
  assert.ok(web.find((f) => f.file.endsWith('my-addon/addon-main.cjs') && f.category === 'file'),
    'web: my-addon-v2 addon-main.cjs still has a file finding');
  assert.equal(cli.find((f) => f.file.endsWith('my-addon/addon-main.cjs') && f.category === 'file'), undefined,
    'CLI: my-addon-v2 addon-main.cjs has no file finding');
});

// --- Batch 70: known web gap — the CLI credits constructors through barrel re-exports, the web does not ---

test('batch70: known web gap — the CLI credits constructors called through a barrel re-export, the web still REVIEWs them', () => {
  // Batch 70 (CLI-only): src/graph.js creditCtorThrough follows a
  // barrel's re-export edges to the file that defines the class, so
  // `new Cart2()` / `new Plain2()` / `new CjsOnly()` through a barrel
  // credit the constructor. The web analyzer has no barrel
  // follow-through for constructor calls (and no barrel import credit
  // for the classes themselves), so on fixtures/ctor-barrel/ it still
  // REVIEWs the constructors the CLI now clears — and the classes
  // whose only importer is the barrel. Web work is deprioritized
  // (1 Dec 2026); port when web focus resumes (teach docs/analyzer.js
  // the same re-export follow-through the CLI does in src/graph.js).
  const web = webFindings('ctor-barrel');
  const cli = cliFindings('ctor-barrel');
  // (1) Constructors the web still REVIEWs; the CLI has no finding.
  for (const [file, symbol] of [
    ['lib/cart.js', 'constructor'],
    ['lib/plain.js', 'constructor'],
    ['lib/cjsonly.js', 'constructor'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'REVIEW'), `web: ${file} ${symbol} still REVIEW (no barrel follow-through)`);
    assert.equal(bySymbol(cli, file, symbol), undefined, `CLI: ${file} ${symbol} is called via the barrel — no finding`);
  }
  // The classes themselves: the web still REVIEWs them as unimported
  // (its general missing-barrel-import-credit gap, same shape as the
  // batch-69 web gap); the CLI clears them via the barrel edge.
  for (const [file, symbol] of [
    ['lib/plain.js', 'Plain'],
    ['lib/cjsonly.js', 'CjsOnly'],
    ['lib/dead.js', 'Dead'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'REVIEW'), `web: ${file} ${symbol} still REVIEW (barrel import unresolved)`);
  }
  assert.equal(bySymbol(cli, 'lib/plain.js', 'Plain'), undefined, 'CLI: Plain is imported via the barrel — no finding');
  assert.equal(bySymbol(cli, 'lib/cjsonly.js', 'CjsOnly'), undefined, 'CLI: CjsOnly is imported via the barrel — no finding');
  assert.equal(bySymbol(cli, 'lib/dead.js', 'Dead'), undefined, 'CLI: Dead is re-exported by the barrel — no finding');
  // (2) Agreement: the planted dead constructor and the precision
  // negative stay REVIEW on both sides.
  for (const [file, symbol] of [
    ['lib/dead.js', 'constructor'],
    ['lib/mixed2.js', 'constructor'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'REVIEW'), `web: ${file} ${symbol} REVIEW`);
    assert.ok(bySymbol(cli, file, symbol, 'REVIEW'), `CLI: ${file} ${symbol} REVIEW`);
  }
  assert.ok(bySymbol(web, 'lib/mixed2.js', 'Other2', 'REVIEW'), 'web: Other2 REVIEW');
  assert.ok(bySymbol(cli, 'lib/mixed2.js', 'Other2', 'REVIEW'), 'CLI: Other2 REVIEW');
  // (3) Agreement: the constructors both analyzers already credit
  // (namespace / star blanket credits) have no finding either side.
  for (const [file, symbol] of [
    ['lib/badge.js', 'constructor'],
    ['lib/star.js', 'constructor'],
    ['lib/mixed.js', 'constructor'],
  ]) {
    assert.equal(bySymbol(web, file, symbol), undefined, `web: ${file} ${symbol} has no finding`);
    assert.equal(bySymbol(cli, file, symbol), undefined, `CLI: ${file} ${symbol} has no finding`);
  }
});

// --- Batch 71: known web gap — the CLI parses .gjs/.gts template-tag files, the web does not ---

test('batch71: known web gap — the CLI follows imports out of .gjs/.gts components, the web does not parse them', () => {
  // Batch 71 (CLI-only): src/parse-gjs.js salvages the imports of a
  // template-bearing .gjs/.gts file from the raw tree-sitter parse, so
  // a module imported only from a component goes live (and a
  // template-less .gts file is fully parsed with normal grading). The
  // web analyzer does not parse .gjs/.gts files at all, so on
  // fixtures/gjs-template-tag/ it false-SAFEs a live module imported
  // only from a component and sees none of the template-less .gts
  // symbols. Web work is deprioritized (1 Dec 2026); port when web
  // focus resumes (teach docs/analyzer.js the same template-tag
  // import salvage, or at least the .gjs/.gts file shape).
  //
  // Batch 72 update: the CLI now fully parses template-bearing files
  // (the transform in parse-gjs.js), so dead components surface on
  // the CLI and the plain-package cascade applies — widget.gjs is
  // itself dead (unimported in a plain package), so its only
  // importee helper.js loses its only live importer and the CLI
  // grades it file SAFE too. The web's helper.js file SAFE is still
  // a false positive (no .gjs parsing at all: the web never sees
  // the import edge); the CLI's is the honest cascade (the edge
  // exists — asserted in test/gjs-template-tag.test.js). The live
  // proof on the CLI is now the addon/app modules below.
  const web = webFindings('gjs-template-tag');
  const cli = cliFindings('gjs-template-tag');
  // (1) Live module imported only from a component: the web false-SAFEs
  // its file (a --fix on the web's report would delete live code).
  // The CLI grades it file SAFE only through the cascade: its only
  // importer, widget.gjs, is itself dead in this plain package.
  assert.ok(web.find((f) => f.file.endsWith('gjs-plain/src/helper.js') && f.category === 'file' && f.grade === 'SAFE'),
    'web: gjs-plain/src/helper.js still surfaces as a SAFE dead file (no .gjs parsing)');
  assert.ok(cli.find((f) => f.file.endsWith('gjs-plain/src/widget.gjs') && f.category === 'file' && f.grade === 'SAFE'),
    'CLI: gjs-plain/src/widget.gjs is dead (unimported plain-package component), so helper.js cascades dead with it');
  // (2) Live symbols imported only from a component: the web grades
  // them REVIEW (wrong evidence, safe direction); the CLI has no
  // finding for them at all.
  for (const [file, symbol] of [
    ['gjs-addon/src/utils/live-only-from-gjs.js', 'liveOnlyFromGjs'],
    ['gjs-addon/src/utils/gallery-only.js', 'liveOnlyFromGallery'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'REVIEW'), `web: ${file} ${symbol} still REVIEW (import from .gjs invisible)`);
    assert.equal(bySymbol(cli, file, symbol), undefined, `CLI: ${file} ${symbol} is live and must have no finding`);
  }
  // (3) The web sees no .gjs/.gts file at all — not even the
  // template-less .gts modules the CLI fully parses, and not the dead
  // components the CLI now surfaces (batch 72). The CLI REVIEWs the
  // dead exports inside the .gts modules and the dead components; the
  // web has no finding for any of them.
  assert.equal(web.filter((f) => f.file.includes('.gjs') || f.file.includes('.gts')).length, 0,
    'web: no finding names a .gjs/.gts file');
  for (const [file, symbol] of [
    ['gjs-addon/src/utils/format-date.gts', 'deadFormatInLiveFile'],
    ['gjs-addon/src/utils/typed-helper.gts', 'deadTypedInLiveFile'],
    ['gjs-addon/src/utils/dead-util.gts', 'deadFormat'],
  ]) {
    assert.ok(bySymbol(cli, file, symbol, 'REVIEW'), `CLI: ${file} ${symbol} REVIEW (template-less .gts fully parsed)`);
    assert.equal(bySymbol(web, file, symbol), undefined, `web: ${file} ${symbol} has no finding (.gts invisible)`);
  }
  assert.ok(cli.find((f) => f.file.endsWith('gjs-addon/src/components/dead-widget.gjs') && f.category === 'file' && f.grade === 'REVIEW'),
    'CLI: dead addon component surfaces as file REVIEW (batch 72 transform)');
  assert.equal(web.find((f) => f.file.endsWith('gjs-addon/src/components/dead-widget.gjs')), undefined,
    'web: dead addon component invisible (.gjs not parsed)');
  // (4) Agreement on the planted dead .js controls and the route file.
  assert.ok(web.find((f) => f.file.endsWith('gjs-plain/src/dead-plain2.js') && f.category === 'file' && f.grade === 'SAFE'),
    'web: gjs-plain/src/dead-plain2.js file SAFE');
  assert.ok(cli.find((f) => f.file.endsWith('gjs-plain/src/dead-plain2.js') && f.category === 'file' && f.grade === 'SAFE'),
    'CLI: gjs-plain/src/dead-plain2.js file SAFE');
  assert.ok(bySymbol(web, 'gjs-plain/src/dead-plain2.js', 'deadPlain2', 'REVIEW'), 'web: deadPlain2 REVIEW');
  assert.ok(bySymbol(cli, 'gjs-plain/src/dead-plain2.js', 'deadPlain2', 'REVIEW'), 'CLI: deadPlain2 REVIEW');
  assert.ok(bySymbol(web, 'gjs-app/app/routes/index.js', 'IndexRoute', 'KEEP'), 'web: IndexRoute KEEP');
  assert.ok(bySymbol(cli, 'gjs-app/app/routes/index.js', 'IndexRoute', 'KEEP'), 'CLI: IndexRoute KEEP');
});

test('batch75: known web gap — the CLI parses .pyi type stubs, the web does not see them at all', () => {
  // Batch 75 (CLI-only): `.pyi` joins CODE_EXTS and the Python
  // resolvers try the stub candidates after the `.py` ones, so a
  // compiled extension's stub contributes its import edges and its
  // definitions (floored at REVIEW). The web analyzer does not parse
  // `.pyi` files at all, so on fixtures/py-stubs/ it sees none of the
  // 7 CLI stub findings — the stub symbols are invisible there, and
  // the imports into the stub stay unresolved (safe direction: the
  // web grades the affected .py names REVIEW, it false-SAFEs nothing
  // on this fixture). Web work is deprioritized (1 Dec 2026); port
  // when web focus resumes (teach docs/analyzer.js the `.pyi`
  // extension and the stub candidates in its Python resolver).
  const web = webFindings('py-stubs');
  const cli = cliFindings('py-stubs');
  // (1) The web sees no .pyi file at all — none of the 7 CLI stub
  // findings (5 symbols + 2 dunder/method REVIEWs, plus the __all__
  // KEEP) has a web counterpart.
  assert.equal(web.filter((f) => f.file.includes('.pyi')).length, 0,
    'web: no finding names a .pyi file');
  assert.equal(cli.filter((f) => f.file.includes('.pyi')).length, 7,
    'CLI: 7 findings name a .pyi file');
  for (const [file, symbol] of [
    ['mylib/_ext/__init__.pyi', 'dead_stub_fn'],
    ['mylib/_ext/__init__.pyi', '_private_stub_fn'],
    ['mylib/_ext/__init__.pyi', 'greet'],
    ['mylib/_ext/__init__.pyi', 'value'],
    ['mylib/both.pyi', 'both_stub_fn'],
    ['mylib/unused.pyi', 'unused_stub_fn'],
  ]) {
    assert.ok(bySymbol(cli, file, symbol, 'REVIEW'), `CLI: ${file} ${symbol} REVIEW`);
    assert.equal(bySymbol(web, file, symbol), undefined, `web: ${file} ${symbol} has no finding (.pyi invisible)`);
  }
  assert.ok(bySymbol(cli, 'mylib/_ext/__init__.pyi', '__all__', 'KEEP'), 'CLI: stub __all__ KEEP');
  assert.equal(bySymbol(web, 'mylib/_ext/__init__.pyi', '__all__'), undefined, 'web: stub __all__ invisible');
  // (2) Agreement on the shared .py findings: the web grades the
  // same 5 findings (same grade, category, file, symbol, line) — the
  // stub gap costs evidence, not a grade, on this fixture.
  assert.equal(web.length, 5, 'web: exactly the 5 shared .py findings');
  assert.equal(cli.length, 12, 'CLI: 12 findings (5 shared + 7 stub)');
  for (const [file, symbol, grade] of [
    ['app2.py', null, 'REVIEW'],
    ['app2.py', 'x', 'REVIEW'],
    ['mylib/__init__.py', '__all__', 'KEEP'],
    ['mylib/dead.py', null, 'REVIEW'],
    ['mylib/dead.py', 'never_called', 'REVIEW'],
  ]) {
    const wf = symbol === null
      ? web.find((f) => f.file.endsWith(file) && f.category === 'file' && f.grade === grade)
      : bySymbol(web, file, symbol, grade);
    assert.ok(wf, `web: ${file} ${symbol || '(file)'} ${grade}`);
  }
});

// --- Batch 77: the CLI recovers import-type generic calls; the web already did ---

test('batch77: web/CLI agreement on import-type generic calls — the CLI recovers, the web never choked (batch 77)', () => {
  // Batch 77 (CLI-only): the tree-sitter-typescript grammar fails on
  // a generic call whose first type argument is an import type
  // (`importOriginal<typeof import('flags/next')>()`), so the CLI
  // dropped the whole file pre-fix. The web analyzer is regex-based
  // and never choked on that syntax, so it already recovered the
  // same files — this batch closes the gap from the CLI side, and the
  // two analyzers now agree on 20 of 21 fixture findings. The one
  // remaining diff is a web-only miss, not the import-type gap: the
  // web does not record `annotated`, a `const` whose type annotation
  // is a union containing `typeof import(...)`
  // (`const annotated: typeof import('./flags') | null = null`).
  // Web work is deprioritized (1 Dec 2026); port when web focus
  // resumes (teach the web's JS declaration regex the union-annotation
  // shape).
  const web = webFindings('ts-import-type-arg');
  const cli = cliFindings('ts-import-type-arg');
  assert.equal(web.length, 20, 'web: 20 findings on the fixture');
  assert.equal(cli.length, 21, 'CLI: 21 findings on the fixture');
  // Agreement on every finding except `annotated`.
  for (const f of web) {
    assert.ok(cli.find((c) => c.grade === f.grade && c.category === f.category && c.file === f.file && (c.symbol || '') === (f.symbol || '') && c.startLine === f.startLine),
      `CLI must agree with web on ${f.grade} ${f.file}::${f.symbol || '(file)'}`);
  }
  assert.ok(bySymbol(cli, 'src/generic.ts', 'annotated', 'REVIEW'), 'CLI: annotated REVIEW (annotation control surfaces)');
  assert.equal(bySymbol(web, 'src/generic.ts', 'annotated'), undefined, 'web: annotated has no finding (union-annotation miss)');
  // The recovered files agree exactly on both sides — the sharp
  // proof that the CLI fix and the web's regex see the same code.
  for (const [file, symbol, grade] of [
    ['src/mocks.ts', null, 'SAFE'],
    ['src/mocks.ts', 'mockHelper', 'REVIEW'],
    ['src/mocks.ts', 'deadMockHelper', 'REVIEW'],
    ['src/mock-component.tsx', null, 'SAFE'],
    ['src/generic.ts', null, 'SAFE'],
    ['src/generic.ts', 'chained', 'REVIEW'],
    ['src/generic.ts', 'multi', 'REVIEW'],
    ['src/generic.ts', 'runGeneric', 'REVIEW'],
    ['src/mocks.test.ts', 'testMockHelper', 'KEEP'],
    ['src/typeof-only.ts', null, 'SAFE'],
  ]) {
    const wf = symbol === null
      ? web.find((f) => f.file.endsWith(file) && f.category === 'file' && f.grade === grade)
      : bySymbol(web, file, symbol, grade);
    const cf = symbol === null
      ? cli.find((f) => f.file.endsWith(file) && f.category === 'file' && f.grade === grade)
      : bySymbol(cli, file, symbol, grade);
    assert.ok(wf, `web: ${file} ${symbol || '(file)'} ${grade}`);
    assert.ok(cf, `CLI: ${file} ${symbol || '(file)'} ${grade}`);
  }
});

// --- Batch 79: config-directory entries are CLI-only ---

test('batch79: known web gap — the CLI keeps config-directory entries, the web false-SAFEs them', () => {
  // Batch 79 (CLI-only): netlify.toml / wrangler.toml /
  // drizzle.config.* name a directory whose files the framework
  // loads by path, so the CLI marks them entries (file rule in
  // src/discover.js) and keeps their symbols (frameworks/netlify.json,
  // wrangler.json, drizzle.json, patterns computed from the config).
  // The web analyzer reads no config directory, so on
  // fixtures/config-dir-entries/ it false-SAFEs every gated file
  // (file + symbol SAFE, 18 web-only findings) — including the live
  // functions and schema files the CLI keeps. The two analyzers agree
  // on the 8 findings outside the gated dirs (the file-valued
  // drizzle schema, kept by the string mention on both sides, and the
  // plain-package controls + dead-plain, SAFE on both). Web work is
  // deprioritized (1 Dec 2026); port when web focus resumes (teach
  // docs/analyzer.js the three config shapes + the entryPatterns).
  // Batch 85 extends the fixture with the Netlify nested shapes
  // (greet/greet.js, users/index.js, custom-fns/nested2) and the
  // edge-functions dir (auth.js, dead-edge.js), plus the two precision
  // controls (users/dead-util.js, deep/a/b.js) and the plain nested
  // control: web 45, CLI 31. The web false-SAFEs the nested live
  // functions too; the precision controls agree SAFE on both sides.
  // Batch 86 adds the Netlify Server shapes (root server + dead
  // sibling helper, dep-only package, plain server control):
  // web 50, CLI 36. The web has no server-entry handling, so the
  // live config exports read REVIEW there (its library floor)
  // while the CLI keeps them; the dead helper agrees SAFE.
  // Batch 87 adds the Netlify included-files shapes (glob, exact,
  // per-function, and server included files, plus the negated and
  // plain controls): web 61, CLI 44. The web reads no included_files
  // globs, so the live included files false-SAFE there; the negated
  // and plain controls agree SAFE on both sides.
  // Batch 88 adds the entry-file config.includedFiles shapes
  // (entry-config package, dep-only seed, plain entry-data control):
  // web 72, CLI 53. The web reads no entry config either, so the
  // live entry-included files false-SAFE there and the replaced
  // toml-only file reads as kept; the negated and plain controls
  // agree SAFE on both sides.
  // Batch 89 adds the function inline-config shapes (fn-config
  // package + plain with-config control): web 93, CLI 68. The web
  // reads no function config either, so the live fn-included files
  // false-SAFE there and the overridden per-function toml file
  // reads as kept; the negated and plain controls agree SAFE.
  // Batch 91 adds the Drizzle config-variant + glob-schema shapes
  // (drizzle-mjs/, drizzle-dev/, drizzle-glob/): web 103, CLI 74.
  // The web reads no drizzle config at all, so the live schema
  // files false-SAFE there; the non-matching helper agrees SAFE.
  // Batch 94 adds the wrangler.json / wrangler.jsonc / Worker main /
  // drizzle variant-after shapes: web 119, CLI 91. The web reads no
  // wrangler config in any format, so the live Pages functions,
  // Worker entrypoint exports and variant schema false-SAFE there;
  // the commented-main and [vars]-main controls agree SAFE.
  // Batch 98 adds the wrangler build.command / assets.directory
  // shapes: web 142, CLI 110. The web reads neither value, so the
  // live build scripts read file REVIEW and the served asset files
  // false-SAFE there; the echo / commented / [vars] / same-named /
  // plain-public controls agree SAFE.
  // Batch 99 adds the Netlify build/context/ignore command shapes:
  // web 169, CLI 129. The web reads no netlify.toml command, so the
  // live build scripts false-SAFE / read REVIEW there; the echo /
  // commented / environment / same-named controls agree SAFE.
  const web = webFindings('config-dir-entries');
  const cli = cliFindings('config-dir-entries');
  assert.equal(web.length, 169, 'web: 169 findings on the fixture');
  assert.equal(cli.length, 129, 'CLI: 129 findings on the fixture');
  // (1) Agreement outside the gated dirs: 14 findings, same grade.
  for (const [file, symbol, grade] of [
    ['drizzle-file/single.ts', null, 'REVIEW'],
    ['drizzle-file/single.ts', 'single', 'REVIEW'],
    ['plain/functions/orphan.js', null, 'SAFE'],
    ['plain/functions/orphan.js', 'onRequest', 'SAFE'],
    ['plain/netlify/functions/orphan2.js', null, 'SAFE'],
    ['plain/netlify/functions/orphan2.js', 'handler', 'SAFE'],
    ['plain/netlify/functions/nested/nested.js', null, 'SAFE'],
    ['plain/netlify/functions/nested/nested.js', 'handler', 'SAFE'],
    ['netlify/functions/users/dead-util.js', null, 'SAFE'],
    ['netlify/functions/users/dead-util.js', 'deadFormat', 'SAFE'],
    ['netlify/functions/deep/a/b.js', null, 'SAFE'],
    ['netlify/functions/deep/a/b.js', 'handler', 'SAFE'],
    ['src/dead-plain.js', null, 'SAFE'],
    ['src/dead-plain.js', 'deadPlain', 'SAFE'],
  ]) {
    const wf = symbol === null
      ? web.find((f) => f.file.endsWith(file) && f.category === 'file' && f.grade === grade)
      : bySymbol(web, file, symbol, grade);
    const cf = symbol === null
      ? cli.find((f) => f.file.endsWith(file) && f.category === 'file' && f.grade === grade)
      : bySymbol(cli, file, symbol, grade);
    assert.ok(wf, `web: ${file} ${symbol || '(file)'} ${grade}`);
    assert.ok(cf, `CLI: ${file} ${symbol || '(file)'} ${grade}`);
  }
  // (2) The web false-SAFEs every gated file (live and planted-dead
  // alike); the CLI has no file finding there and keeps the symbols.
  for (const [file, symbol] of [
    ['netlify/functions/hello.js', 'handler'],
    ['netlify/functions/dead-netlify.js', 'handler'],
    ['functions/api-hello.js', 'onRequest'],
    ['functions/dead-pages.js', 'onRequest'],
    ['functions/nested/deep-hello.js', 'onRequestGet'],
    ['src/db/schema/users.ts', 'users'],
    ['src/db/schema/dead-table.ts', 'deadTable'],
    ['custom-netlify/custom-fns/live-fn.js', 'handler'],
    ['custom-netlify/custom-fns/dead-fn.js', 'handler'],
    ['netlify/functions/greet/greet.js', 'handler'],
    ['netlify/functions/dead-nested/dead-nested.js', 'handler'],
    ['custom-netlify/custom-fns/nested2/nested2.js', 'handler'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'SAFE'), `web: ${file} ${symbol} SAFE (false positive)`);
    assert.ok(web.find((f) => f.file.endsWith(file) && f.category === 'file' && f.grade === 'SAFE'),
      `web: ${file} file SAFE (false positive)`);
    assert.ok(bySymbol(cli, file, symbol, 'KEEP'), `CLI: ${file} ${symbol} KEEP`);
    assert.equal(cli.find((f) => f.file.endsWith(file) && f.category === 'file'), undefined,
      `CLI: ${file} has no file finding (entry)`);
  }
  // (3) users/index.js: neither analyzer gives the file a finding
  // (`index` is an entry basename on both sides); the web false-SAFEs
  // the handler, the CLI keeps it via the nested index pattern.
  assert.ok(bySymbol(web, 'netlify/functions/users/index.js', 'handler', 'SAFE'), 'web: users/index.js handler SAFE (false positive)');
  assert.equal(web.find((f) => f.file.endsWith('netlify/functions/users/index.js') && f.category === 'file'), undefined, 'web: users/index.js has no file finding');
  assert.ok(bySymbol(cli, 'netlify/functions/users/index.js', 'handler', 'KEEP'), 'CLI: users/index.js handler KEEP');
  assert.equal(cli.find((f) => f.file.endsWith('netlify/functions/users/index.js') && f.category === 'file'), undefined, 'CLI: users/index.js has no file finding (entry)');
  // (4) Edge functions: the web grades the file REVIEW and the
  // `config` export REVIEW (a named export in a package with no
  // manifest signal — the web's library floor, same rule as the CLI's)
  // and the file REVIEW with it, while the default-exported `handler`
  // false-SAFEs (the web parser does not count a default export as
  // exported here); the CLI keeps both symbols and has no file finding.
  for (const [file] of [['netlify/edge-functions/auth.js'], ['netlify/edge-functions/dead-edge.js']]) {
    assert.ok(web.find((f) => f.file.endsWith(file) && f.category === 'file' && f.grade === 'REVIEW'),
      `web: ${file} file REVIEW`);
    assert.ok(bySymbol(web, file, 'handler', 'SAFE'), `web: ${file} handler SAFE (false positive)`);
    assert.ok(bySymbol(web, file, 'config', 'REVIEW'), `web: ${file} config REVIEW`);
    assert.ok(bySymbol(cli, file, 'handler', 'KEEP'), `CLI: ${file} handler KEEP`);
    assert.ok(bySymbol(cli, file, 'config', 'KEEP'), `CLI: ${file} config KEEP`);
    assert.equal(cli.find((f) => f.file.endsWith(file) && f.category === 'file'), undefined,
      `CLI: ${file} has no file finding (entry)`);
  }
  // (5) Netlify Server entry (batch 86): the web reads no netlify
  // signal, so the live config exports grade REVIEW there (library
  // floor) while the CLI keeps them KEEP; the dead sibling helper
  // and the plain-package server agree on both sides.
  for (const file of ['netlify/server/index.js', 'server-dep/netlify/server/index.ts']) {
    assert.ok(bySymbol(web, file, 'config', 'REVIEW'), `web: ${file} config REVIEW (no server-entry handling)`);
    assert.ok(bySymbol(cli, file, 'config', 'KEEP'), `CLI: ${file} config KEEP`);
    assert.equal(cli.find((f) => f.file === file && f.category === 'file'), undefined, `CLI: ${file} has no file finding (entry)`);
  }
  assert.ok(web.find((f) => f.file.endsWith('netlify/server/dead-helper.js') && f.category === 'file' && f.grade === 'SAFE'), 'web: dead server helper file SAFE');
  assert.ok(cli.find((f) => f.file.endsWith('netlify/server/dead-helper.js') && f.category === 'file' && f.grade === 'SAFE'), 'CLI: dead server helper file SAFE');
  assert.ok(bySymbol(web, 'plain/netlify/server/index.js', 'config', 'REVIEW'), 'web: plain server config REVIEW');
  assert.ok(bySymbol(cli, 'plain/netlify/server/index.js', 'config', 'REVIEW'), 'CLI: plain server config REVIEW (not kept)');
});

// --- Batch 80: Astro image-service entrypoint is CLI-only ---

test('batch80: known web gap — the CLI keeps Astro image-service entrypoints, the web false-SAFEs them', () => {
  // Batch 80 (CLI-only): astro.config names the image-service file
  // (image.service.entrypoint, plus build / runtime), so the CLI
  // marks it an entry (file rule in src/discover.js,
  // configEntryFiles) and keeps its symbols (frameworks/astro.json,
  // patterns computed from the config). The web analyzer reads no
  // astro config, so on fixtures/astro-entrypoint/ it false-SAFEs
  // all 7 live service symbols. Web work is deprioritized (1 Dec
  // 2026); port when web focus resumes (teach docs/analyzer.js the
  // astro entrypoint values + the entryPatterns).
  //
  // Exact file matching here on purpose: the shared helpers match
  // by endsWith, and 'src/my-image-service.ts' is a suffix of
  // 'packages/plain/src/my-image-service.ts'.
  const exactSymbol = (findings, file, symbol, grade) =>
    findings.find((f) => f.file === file && f.symbol === symbol && (!grade || f.grade === grade));
  const exactFile = (findings, file, grade) =>
    findings.find((f) => f.file === file && f.category === 'file' && !f.symbol && (!grade || f.grade === grade));
  const web = webFindings('astro-entrypoint');
  const cli = cliFindings('astro-entrypoint');
  assert.equal(web.length, 22, 'web: 22 findings on the fixture');
  assert.equal(cli.length, 17, 'CLI: 17 findings on the fixture');
  // (1) Agreement on the planted dead files: 9 findings, same grade.
  for (const [file, symbol, grade] of [
    ['src/dead-service.ts', null, 'SAFE'],
    ['src/dead-service.ts', 'deadService', 'SAFE'],
    ['packages/app2/src/dead-app2.ts', null, 'SAFE'],
    ['packages/app2/src/dead-app2.ts', 'deadApp2', 'SAFE'],
    ['packages/plain/src/my-image-service.ts', 'getHTMLAttributes', 'SAFE'],
    ['packages/broken/src/dead-broken.ts', null, 'SAFE'],
    ['packages/broken/src/dead-broken.ts', 'deadBroken', 'SAFE'],
    ['packages/mts/src/dead-mts.ts', null, 'SAFE'],
    ['packages/mts/src/dead-mts.ts', 'deadMts', 'SAFE'],
  ]) {
    const wf = symbol === null ? exactFile(web, file, grade) : exactSymbol(web, file, symbol, grade);
    const cf = symbol === null ? exactFile(cli, file, grade) : exactSymbol(cli, file, symbol, grade);
    assert.ok(wf, `web: ${file} ${symbol || '(file)'} ${grade}`);
    assert.ok(cf, `CLI: ${file} ${symbol || '(file)'} ${grade}`);
  }
  // (2) The web false-SAFEs every live service symbol; the CLI has
  // no file finding there and keeps the symbols. The root and app2
  // service files read REVIEW on the web (the config string-mentions
  // their path); the .mts service file reads file SAFE on the web —
  // the web never reads the .mts config, so it has no string mention
  // at all.
  for (const [file, symbol, fileGrade] of [
    ['src/my-image-service.ts', 'getHTMLAttributes', 'REVIEW'],
    ['src/my-image-service.ts', 'validateOptions', 'REVIEW'],
    ['src/my-image-service.ts', 'getURL', 'REVIEW'],
    ['packages/app2/src/image-service.ts', 'getHTMLAttributes', 'REVIEW'],
    ['packages/app2/src/build-service.ts', 'getSrcSet', 'REVIEW'],
    ['packages/app2/src/runtime-service.ts', 'getURL', 'REVIEW'],
    ['packages/mts/src/mts-service.ts', 'getHTMLAttributes', 'SAFE'],
  ]) {
    assert.ok(exactSymbol(web, file, symbol, 'SAFE'), `web: ${file} ${symbol} SAFE (false positive)`);
    assert.ok(exactFile(web, file, fileGrade), `web: ${file} file ${fileGrade}`);
    assert.ok(exactSymbol(cli, file, symbol, 'KEEP'), `CLI: ${file} ${symbol} KEEP`);
    assert.equal(exactFile(cli, file), undefined, `CLI: ${file} has no file finding (entry)`);
  }
  // (3) One web-side over-match, not a CLI gap: the plain control's
  // file reads REVIEW on the web (its path suffix matches the root
  // config's './src/my-image-service.ts' string) but SAFE on the
  // CLI, whose file mentions are path-based (batch 31).
  assert.ok(exactFile(web, 'packages/plain/src/my-image-service.ts', 'REVIEW'),
    'web: plain control file REVIEW (suffix path match)');
  assert.ok(exactFile(cli, 'packages/plain/src/my-image-service.ts', 'SAFE'),
    'CLI: plain control file SAFE');
});

// --- Batch 81: Skylos test-namespace imports / locals are CLI-only ---

test('batch81: known web gap — the CLI grades dead test imports and locals SAFE, the web keeps them', () => {
  // Batch 81 (CLI-only): unused imports and function locals in
  // Python test files grade SAFE on the CLI (Skylos 5.11.0 folder
  // roles), with a namespace guard keeping the names pytest/unittest
  // read from the test module. The web analyzer keeps the blanket
  // test-file KEEP for imports and symbols, so on
  // fixtures/py-test-namespace/ it false-KEEPS the 6 findings the
  // CLI surfaces as SAFE — and it also false-KEEPS the 4 guard
  // controls, which the CLI grades REVIEW (noqa / call-init /
  // string-forward-ref). Web work is deprioritized (1 Dec 2026);
  // port when web focus resumes (teach docs/analyzer.js the
  // namespace guard + the locals rule + the guards).
  const web = webFindings('py-test-namespace');
  const cli = cliFindings('py-test-namespace');
  assert.equal(web.length, 34, 'web: 34 findings on the fixture');
  assert.equal(cli.length, 30, 'CLI: 30 findings on the fixture');
  // (1) The 6 flips: SAFE on the CLI, KEEP on the web.
  for (const [file, symbol] of [
    ['tests/test_imports.py', 'json'],
    ['tests/test_imports.py', 'os'],
    ['tests/conftest.py', 'json'],
    ['tests/helpers.py', 'os'],
    ['tests/test_imports.py', 'unused_local'],
    ['tests/test_imports.py', 'never_called'],
  ]) {
    assert.ok(bySymbol(cli, file, symbol, 'SAFE'), `CLI: ${file} ${symbol} SAFE`);
    assert.ok(bySymbol(web, file, symbol, 'KEEP'), `web: ${file} ${symbol} KEEP (false negative)`);
  }
  // (1b) The 4 guard controls: REVIEW on the CLI, KEEP on the web
  // (the web has no guard, so it blanket-KEEPS them too).
  for (const [file, symbol] of [
    ['tests/test_imports.py', 'marked_unused'],
    ['tests/test_imports.py', 'started'],
    ['tests/test_imports.py', 'JSONObj'],
    ['tests/test_imports.py', 'JSONSeq'],
  ]) {
    assert.ok(bySymbol(cli, file, symbol, 'REVIEW'), `CLI: ${file} ${symbol} REVIEW`);
    assert.ok(bySymbol(web, file, symbol, 'KEEP'), `web: ${file} ${symbol} KEEP (false negative)`);
  }
  // (2) Agreement: the non-test-file SAFEs, the REVIEWs, and the
  // namespace / decorator KEEPs read the same grade on both.
  for (const [file, symbol, grade] of [
    ['examples/demo.py', 'json', 'SAFE'],
    ['examples/demo.py', 'sys', 'SAFE'],
    ['examples/demo.py', 'unused_local', 'SAFE'],
    ['examples/demo.py', 'run', 'REVIEW'],
    ['src/mylib/fixtures.py', 'plain_helper', 'REVIEW'],
    ['src/mylib/fixtures.py', 'never_requested', 'KEEP'],
    ['tests/test_imports.py', 'SharedCase', 'KEEP'],
    ['tests/test_imports.py', 'test_helper', 'KEEP'],
    ['tests/conftest.py', 'pytest_collection_modifyitems', 'KEEP'],
    ['tests/test_imports.py', 'registered', 'KEEP'],
  ]) {
    assert.ok(bySymbol(cli, file, symbol, grade), `CLI: ${file} ${symbol} ${grade}`);
    assert.ok(bySymbol(web, file, symbol, grade), `web: ${file} ${symbol} ${grade}`);
  }
  // (3) Pre-existing web divergences, not CLI gaps: the web does
  // not resolve the src-layout package import (`from mylib.live
  // import ...`), so live.py reads file SAFE + its symbols REVIEW
  // there while the CLI has no finding at all; fixtures.py reads
  // file REVIEW on the web (string mention) while the CLI sees its
  // importers; and `db` reads KEEP on the web (fixture decorator)
  // while the CLI sees the parameter-name reference.
  assert.ok(bySymbol(web, 'src/mylib/live.py', 'live_fn', 'REVIEW'), 'web: live_fn REVIEW (unresolved src import)');
  assert.ok(bySymbol(web, 'src/mylib/live.py', 'live_list', 'REVIEW'), 'web: live_list REVIEW (unresolved src import)');
  assert.equal(bySymbol(cli, 'src/mylib/live.py', 'live_fn'), undefined, 'CLI: live_fn no finding');
  assert.equal(bySymbol(cli, 'src/mylib/live.py', 'live_list'), undefined, 'CLI: live_list no finding');
  assert.ok(bySymbol(web, 'src/mylib/fixtures.py', 'db', 'KEEP'), 'web: db KEEP (decorator)');
  assert.equal(bySymbol(cli, 'src/mylib/fixtures.py', 'db'), undefined, 'CLI: db no finding');
});

test('batch90 gap (web): .mts/.cts invisible on the web, live modules false-SAFE there', () => {
  // Batch 90 is CLI-only: the web analyzer does not parse .mts/.cts,
  // so on fixtures/mts-cts/ it false-SAFEs the two live modules only
  // they import (live-util.ts, only-from-cts.ts) and sees neither
  // planted dead file. Pinned, not ported — web work is
  // deprioritized (1 Dec 2026).
  const web = webFindings('mts-cts');
  const cli = cliFindings('mts-cts');
  assert.equal(web.length, 4, 'web: exactly the 4 false findings');
  assert.equal(cli.length, 5, 'CLI: 5 findings');
  assert.equal(web.filter((f) => /\.(mts|cts)$/.test(f.file)).length, 0, 'web: no finding names a .mts/.cts file');
  for (const [file, symbol] of [['src/live-util.ts', null], ['src/only-from-cts.ts', null]]) {
    assert.ok(bySymbol(web, file, symbol, 'SAFE'), `web: ${file} file false-SAFE`);
    assert.equal(cli.find((f) => f.file === file), undefined, `CLI: ${file} live, no finding`);
  }
  for (const [file, symbol] of [['src/dead.mts', 'deadMts'], ['src/dead.cts', 'deadCts']]) {
    assert.ok(bySymbol(cli, file, symbol, 'REVIEW'), `CLI: ${file} ${symbol} REVIEW`);
    assert.equal(bySymbol(web, file, symbol), undefined, `web: ${file} ${symbol} invisible`);
  }
});

test('batch92 gap (web): variant-after config names false-SAFE on the web', () => {
  // Batch 92 is CLI-only: the web analyzer's CONFIG_FILE and entry
  // patterns still require the extension right after `.config`, so on
  // fixtures/config-variant/ the variant-after configs' symbols grade
  // SAFE there (and the `.mts` variant is invisible, cascading its
  // util SAFE) while the CLI keeps them all. Pinned, not ported —
  // web work is deprioritized (1 Dec 2026).
  const web = webFindings('config-variant');
  const cli = cliFindings('config-variant');
  assert.equal(web.length, 23, 'web: exactly 23 findings');
  assert.equal(cli.length, 25, 'CLI: 25 findings');
  for (const file of [
    'script-variant/vitest.config.coverage.ts',
    'script-variant/playwright.config.ci.ts',
    'generic/mytool.config.prod.ts',
  ]) {
    for (const symbol of ['localHelper', 'exportedHelper']) {
      assert.ok(bySymbol(web, file, symbol, 'SAFE'), `web: ${file} ${symbol} false-SAFE`);
      assert.ok(bySymbol(cli, file, symbol, 'KEEP'), `CLI: ${file} ${symbol} KEEP`);
    }
  }
  assert.ok(bySymbol(web, 'noscript/orphanUtil.ts', 'orphanUtil', 'SAFE'),
    'web: orphanUtil false-SAFE (.mts config invisible)');
  assert.equal(cli.find((f) => f.file === 'noscript/orphanUtil.ts'), undefined,
    'CLI: orphanUtil live, no finding');
  // The precision controls agree in both analyzers.
  for (const [file, symbol] of [
    ['generic/src/plain-dead.ts', 'plainDead'],
    ['generic/src/config-helper.ts', 'configHelperNearMiss'],
    ['generic/src/myconfig.prod.ts', 'myconfigProd'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'SAFE'), `web: ${file} ${symbol} SAFE`);
    assert.ok(bySymbol(cli, file, symbol, 'SAFE'), `CLI: ${file} ${symbol} SAFE`);
  }
});

test('batch93 gap (web): workflow run-step entries are CLI-only', () => {
  // Batch 93 is CLI-only: the web analyzer does not parse GitHub
  // Actions workflows, so on fixtures/workflow-entries/ every live
  // CI-executed file still reads file REVIEW there (the workflow
  // names it as a string) while the CLI registers it as an entry
  // and reports nothing. Pinned, not ported — web work is
  // deprioritized (1 Dec 2026).
  const web = webFindings('workflow-entries');
  const cli = cliFindings('workflow-entries');
  assert.equal(web.length, 35, 'web: exactly 35 findings');
  assert.equal(cli.length, 21, 'CLI: 21 findings');
  for (const file of [
    'plain-live.ts', 'ci/check.py',
    'defaults-app/wf-tool.ts', 'job-app/job-tool.ts', 'sub/inner.js',
  ]) {
    assert.ok(web.find((f) => f.file === file && !f.symbol && f.grade === 'REVIEW'), `web: ${file} file REVIEW (no workflow reader)`);
    assert.equal(cli.find((f) => f.file === file && f.category === 'file'), undefined,
      `CLI: ${file} live entry, no file finding`);
  }
  // The precision controls agree in both analyzers (symbol grade;
  // the web's string net reads their files REVIEW).
  for (const [file, symbol] of [
    ['comment-only.ts', 'commentonly'],
    ['other/tool.ts', 'otherTool'],
    ['dead.ts', 'dead'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'SAFE'), `web: ${file} ${symbol} SAFE`);
    assert.ok(bySymbol(cli, file, symbol, 'SAFE'), `CLI: ${file} ${symbol} SAFE`);
  }
});

test('batch95 gap (web): Makefile recipe entries are CLI-only', () => {
  // Batch 95 is CLI-only: the web analyzer does not parse
  // Makefiles, so on fixtures/makefile-entries/ every live
  // recipe-executed file still reads file SAFE there (a Makefile
  // is not even in its string index) while the CLI registers it
  // as an entry and reports no file finding. Pinned, not ported —
  // web work is deprioritized (1 Dec 2026).
  const web = webFindings('makefile-entries');
  const cli = cliFindings('makefile-entries');
  assert.equal(web.length, 67, 'web: exactly 67 findings');
  assert.equal(cli.length, 45, 'CLI: 45 findings'); // batch 132: +1 cascade SAFE (plain-util util)
  for (const file of [
    'plain-live.js', 'ci/check.py', 'semi.js', 'sub2/tool.js',
  ]) {
    assert.ok(web.find((f) => f.file === file && !f.symbol && f.grade === 'SAFE'), `web: ${file} file SAFE (no Makefile reader)`);
    assert.equal(cli.find((f) => f.file === file && f.category === 'file'), undefined,
      `CLI: ${file} live entry, no file finding`);
  }
  // The precision controls agree in both analyzers.
  for (const [file, symbol] of [
    ['comment-only.js', 'commentonly'],
    ['other/tool.js', 'otherTool'],
    ['dead.js', 'dead'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'SAFE'), `web: ${file} ${symbol} SAFE`);
    assert.ok(bySymbol(cli, file, symbol, 'SAFE'), `CLI: ${file} ${symbol} SAFE`);
  }
});

test('batch96 gap (web): GitLab CI script entries are CLI-only', () => {
  // Batch 96 is CLI-only: the web analyzer does not parse
  // .gitlab-ci.yml, so on fixtures/gitlab-ci-entries/ every live
  // CI-executed file still reads file REVIEW there (the config
  // names it as a string) while the CLI registers it as an entry
  // and reports no file finding. Pinned, not ported — web work is
  // deprioritized (1 Dec 2026).
  const web = webFindings('gitlab-ci-entries');
  const cli = cliFindings('gitlab-ci-entries');
  assert.equal(web.length, 80, 'web: exactly 80 findings');
  assert.equal(cli.length, 52, 'CLI: 52 findings');
  for (const file of [
    'plain-live.js', 'ci/check.py', 'ci/included.js', 'sub/carried.js',
  ]) {
    assert.ok(web.find((f) => f.file === file && !f.symbol && f.grade === 'REVIEW'), `web: ${file} file REVIEW (no GitLab CI reader)`);
    assert.equal(cli.find((f) => f.file === file && f.category === 'file'), undefined,
      `CLI: ${file} live entry, no file finding`);
  }
  // The precision controls agree in both analyzers (symbol grade;
  // the web's string net reads their files REVIEW).
  for (const [file, symbol] of [
    ['comment-only.js', 'commentonly'],
    ['other/inner.js', 'otherInner'],
    ['dead.js', 'dead'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'SAFE'), `web: ${file} ${symbol} SAFE`);
    assert.ok(bySymbol(cli, file, symbol, 'SAFE'), `CLI: ${file} ${symbol} SAFE`);
  }
});

test('batch97 gap (web): action.yml entries are CLI-only', () => {
  // Batch 97 is CLI-only: the web analyzer does not parse
  // action.yml, so on fixtures/action-entries/ every live
  // action-executed file still reads file REVIEW there (the
  // action file names it as a string) while the CLI registers
  // it as an entry and reports no file finding. Pinned, not
  // ported — web work is deprioritized (1 Dec 2026).
  const web = webFindings('action-entries');
  const cli = cliFindings('action-entries');
  assert.equal(web.length, 35, 'web: exactly 35 findings');
  assert.equal(cli.length, 22, 'CLI: 22 findings');
  for (const file of [
    'plain-live.js', 'bundled/composite-live.js', 'bundled/check.py',
    '.github/actions/local/bundled/local-live.js',
    '.github/actions/js-action/lib/run.js',
  ]) {
    assert.ok(web.find((f) => f.file === file && !f.symbol && f.grade === 'REVIEW'), `web: ${file} file REVIEW (no action reader)`);
    assert.equal(cli.find((f) => f.file === file && f.category === 'file'), undefined,
      `CLI: ${file} live entry, no file finding`);
  }
  // The precision controls agree in both analyzers (symbol grade;
  // the web's string net reads their files REVIEW).
  for (const [file, symbol] of [
    ['.github/actions/local/helper.js', 'helperBesideAction'],
    ['docker/entrypoint.js', 'dockerEntry'],
    ['dead.js', 'dead'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'SAFE'), `web: ${file} ${symbol} SAFE`);
    assert.ok(bySymbol(cli, file, symbol, 'SAFE'), `CLI: ${file} ${symbol} SAFE`);
  }
});

test('batch100/101/102/103/104/105/110 gap (web): command-file entries are CLI-only', () => {
  // Batches 100/101/102/103/104/105/110/113 are CLI-only: the web
  // analyzer reads no vercel.json / vercel.toml / vercel.ts
  // command (composed config and Services included), Procfile, justfile,
  // netlify [dev] command / local plugin, Taskfile, Deno task,
  // Dockerfile / Earthfile, Docker Compose, Render Blueprint or
  // Fly.io command, so on
  // fixtures/command-entries/ the live command
  // scripts false-SAFE or read file REVIEW there (the string net)
  // while the CLI registers them as entries and reports no file
  // finding; the local plugin lifecycle exports grade SAFE there
  // and KEEP in the CLI. Pinned, not ported — web work is
  // deprioritized (1 Dec 2026).
  const web = webFindings('command-entries');
  const cli = cliFindings('command-entries');
  assert.equal(web.length, 765, 'web: exactly 765 findings');
  assert.equal(cli.length, 601, 'CLI: 601 findings'); // batch 132: +1 cascade SAFE (workerUtil)
  for (const file of [
    'vercel/build-root.mjs', 'vercel/dev-server.js',
    'procfile/worker.py', 'procfile/ci/release.js',
    'just/build-root.js', 'just/var-tool.js', 'just-wd/sub/tool.js',
    'netlify/dev-server.js',
    'task/build-root.js', 'task/var-tool.js', 'task/sub/tool.js',
    'deno/dev-server.js', 'deno/obj-tool.js',
    'vercel-ts/build-root.mjs', 'vercel-mjs/var-tool.js',
    'just-attr/sub/tool.js', 'docker/build-root.js', 'earth/local-tool.js',
    'compose-app/entry-string.js', 'compose-vol/vol-server.js',
    'compose-anchor/override-tool.js', 'compose-ctx/backend/ctx-tool.js',
    'render/cron-job.js', 'render/docker-server.js',
    'fly/console-tool.js', 'procfile-variants/local-tool.js',
    'vercel-toml/toml-build.js', 'vercel-services/apps/web/ci/build-web.js',
    'vercel-spread/spread-build.js', 'vercel-import/imported-build.js',
    'vercel-member/member-build.js', 'vercel-services-ts/apps/api/ci/build-api.js',
    'vercel-services-command/apps/worker/worker.js',
  ]) {
    assert.ok(web.find((f) => f.file === file && !f.symbol), `web: ${file} file finding (no command reader)`);
    assert.equal(cli.find((f) => f.file === file && f.category === 'file'), undefined,
      `CLI: ${file} live entry, no file finding`);
  }
  assert.ok(bySymbol(web, 'netlify/plugins/local-plugin/index.js', 'onPreBuild', 'SAFE'),
    'web: plugin onPreBuild SAFE (no plugin reader)');
  assert.ok(bySymbol(cli, 'netlify/plugins/local-plugin/index.js', 'onPreBuild', 'KEEP'),
    'CLI: plugin onPreBuild KEEP');
  // The precision controls agree in both analyzers (symbol grade;
  // the web's string net reads some of their files REVIEW).
  for (const [file, symbol] of [
    ['vercel/plain-dead.js', 'plainDead'],
    ['procfile/commentctl.js', 'commentCtl'],
    ['just/varctl.js', 'varCtl'],
    ['just-wd/tool.js', 'rootTool'],
    ['netlify/plain-dead.js', 'plainDead'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'SAFE'), `web: ${file} ${symbol} SAFE`);
    assert.ok(bySymbol(cli, file, symbol, 'SAFE'), `CLI: ${file} ${symbol} SAFE`);
  }
});

test('batch106+108 gap (web): other-CI entries are CLI-only', () => {
  // Batches 106+108 are CLI-only: the web analyzer reads no
  // CircleCI, Azure Pipelines, Bitbucket Pipelines, Travis,
  // AppVeyor, Jenkins, Buildkite, Drone or Woodpecker config, so
  // on fixtures/ci-entries/ the live CI scripts read
  // file REVIEW there (the string net). In the CLI whole-fixture
  // scan only the Azure scripts register (azure-pipelines.yml
  // counts anywhere); the other four configs are root-anchored,
  // so their scripts grade file SAFE here and register only when
  // each package is scanned as its own root (test/ci-entries.
  // test.js). Pinned, not ported — web work is deprioritized
  // (1 Dec 2026).
  const web = webFindings('ci-entries');
  const cli = cliFindings('ci-entries');
  assert.equal(web.length, 221, 'web: exactly 221 findings');
  assert.equal(cli.length, 297, 'CLI: 297 findings'); // the dead root sub-tool.js no longer holds its util file back
  for (const file of [
    'circle/plain-tool.js', 'azure/plain-tool.js',
    'bitbucket/plain-tool.js', 'travis/plain-tool.js',
    'appveyor/plain-tool.js', 'jenkins/plain-tool.js',
    'buildkite/plain-tool.js', 'drone/plain-tool.js',
    'woodpecker/plain-tool.js',
  ]) {
    assert.ok(web.find((f) => f.file === file && !f.symbol && f.grade === 'REVIEW'),
      `web: ${file} file REVIEW (no CI reader)`);
  }
  assert.equal(cli.find((f) => f.file === 'azure/plain-tool.js' && f.category === 'file'),
    undefined, 'CLI: azure/plain-tool.js live entry, no file finding');
  for (const file of [
    'circle/plain-tool.js', 'bitbucket/plain-tool.js',
    'travis/plain-tool.js', 'appveyor/plain-tool.js',
    'jenkins/plain-tool.js', 'buildkite/plain-tool.js',
    'drone/plain-tool.js', 'woodpecker/plain-tool.js',
  ]) {
    assert.ok(cli.find((f) => f.file === file && f.category === 'file' && f.grade === 'SAFE'),
      `CLI: ${file} file SAFE in whole-fixture scan (root-anchored config)`);
  }
});

test('batch107+109+111 gap (web): function-handler entries are CLI-only', () => {
  // Batches 107+109+111 are CLI-only: the web analyzer reads no
  // Serverless Framework, SAM, Azure Functions, Firebase,
  // Terraform, CDK, SST or Pulumi config, so on
  // fixtures/function-entries/ the live handler files read file
  // SAFE or REVIEW there. In the CLI whole-fixture scan every
  // config counts anywhere (a monorepo service carries its own),
  // so the handlers register and only the controls surface.
  // Pinned, not ported — web work is deprioritized (1 Dec 2026).
  const web = webFindings('function-entries');
  const cli = cliFindings('function-entries');
  assert.equal(web.length, 146, 'web: exactly 146 findings');
  // Batch 112: the SST infra export is member-read (`extra.extra`),
  // so the CLI whole-fixture count drops 108 -> 107.
  assert.equal(cli.length, 107, 'CLI: 107 findings');
  for (const file of [
    'serverless/src/hello.js', 'sam/hello/hello.js',
    'serverless-ts/src/hello.ts', 'firebase/check.js',
    'terraform/lambda/hello.js', 'terraform/beside.js',
    'cdk/lambda/hello.js', 'cdk/src/api.ts',
    'sst/src/api.ts', 'pulumi/lambda/worker.js',
    'pulumi-py/function/handler.py', 'pulumi-yaml/function/handler.py',
  ]) {
    assert.ok(web.find((f) => f.file === file && !f.symbol
      && (f.grade === 'SAFE' || f.grade === 'REVIEW')),
    `web: ${file} file finding (no handler reader)`);
    assert.equal(cli.find((f) => f.file === file && f.category === 'file'),
      undefined, `CLI: ${file} live handler entry, no file finding`);
  }
});

test('batch114 gap (web): Nuxt framework-resolved entries are CLI-only', () => {
  // Batches 114-116 are CLI-only: the web analyzer has no Nuxt
  // pack, no per-package gate, no nuxt.config reader, no .vue
  // parser and no auto-import name credit, so on
  // fixtures/framework-nuxt-gate/ the live Nitro server files
  // grade file SAFE there (a false SAFE; hello.ts reads REVIEW
  // through a string mention, which also saves its imported
  // util by accident), the auto-imported server util grades
  // SAFE (batch 115 credits it in the CLI), and the
  // vue dependency is saved only by the plain Vue package's
  // import. In the other direction the
  // web's ungated app/ pattern keeps the Nuxt 4 app's planted
  // dead code KEEP, and keeps the auto-imported composables for
  // the wrong reason (the pattern, not a name reference).
  // Pinned, not ported — web work is deprioritized (1 Dec 2026).
  const web = webFindings('framework-nuxt-gate');
  const cli = cliFindings('framework-nuxt-gate');
  assert.equal(web.length, 156, 'web: exactly 156 findings');
  assert.equal(cli.length, 118, 'CLI: 118 findings'); // batch 132: +2 cascade SAFEs (dead .vue import targets)
  for (const file of [
    'nuxt4-app/server/middleware/log.ts',
    'nuxt4-app/server/plugins/nitro-setup.ts', 'nuxt4-app/server/tasks/db/seed.ts',
    'nuxt3-app/plugins/boot.ts',
    'nuxt3-app/server/api/hi.ts', 'config-only-app/server/api/x.ts',
  ]) {
    assert.ok(web.find((f) => f.file === file && !f.symbol && f.grade === 'SAFE'),
      `web: ${file} file SAFE (no Nuxt pack)`);
    assert.equal(cli.find((f) => f.file === file && f.category === 'file'),
      undefined, `CLI: ${file} live Nuxt entry, no file finding`);
  }
  // hello.ts and deep.ts read REVIEW in the web scan (a string
  // mention holds each up), and hello's imported db util is
  // saved by that accident — the CLI keeps all three as
  // framework entries and a live import, for the real reason.
  for (const file of ['nuxt4-app/server/api/hello.ts', 'nuxt4-app/server/api/nested/deep.ts']) {
    assert.ok(web.find((f) => f.file === file && !f.symbol && f.grade === 'REVIEW'),
      `web: ${file} file REVIEW (string net, no Nuxt pack)`);
    assert.equal(cli.find((f) => f.file === file && f.category === 'file'),
      undefined, `CLI: ${file} live Nuxt entry, no file finding`);
  }
  // server/routes/sitemap.ts has no web finding at all: the
  // web's ungated routes/ pattern saves it, for the wrong reason
  // (any routes/ directory, Nuxt or not).
  assert.equal(web.find((f) => f.file === 'nuxt4-app/server/routes/sitemap.ts'), undefined,
    'web: sitemap saved by the ungated routes/ pattern');
  assert.equal(bySymbol(web, 'nuxt4-app/server/utils/db.ts', 'dbPing'), undefined,
    'web: dbPing saved only because the string net holds hello.ts up');
  assert.equal(bySymbol(cli, 'nuxt4-app/server/utils/db.ts', 'dbPing'), undefined,
    'CLI: dbPing live through the api entry');
  assert.equal(web.find((f) => f.category === 'dependency' && f.symbol === 'vue'), undefined,
    'web: vue saved only by the plain Vue package importing it');
  assert.equal(cli.find((f) => f.category === 'dependency' && f.symbol === 'vue'), undefined,
    'CLI: vue framework-consumed, no dependency finding');
  assert.ok(bySymbol(web, 'nuxt4-app/app/lib/plain-dead.ts', 'plainDead', 'KEEP'),
    'web: planted dead code under app/ kept by the ungated app/ pattern');
  assert.ok(bySymbol(cli, 'nuxt4-app/app/lib/plain-dead.ts', 'plainDead', 'SAFE'),
    'CLI: the same dead code surfaces SAFE');
  // Batch 115: auto-import name credit is CLI-only.
  assert.ok(bySymbol(web, 'nuxt4-app/server/utils/format.ts', 'formatServer', 'SAFE'),
    'web: the auto-imported server util grades SAFE (no name credit)');
  assert.equal(bySymbol(cli, 'nuxt4-app/server/utils/format.ts', 'formatServer'), undefined,
    'CLI: formatServer credited by its bare call in the api entry');
  assert.ok(bySymbol(web, 'nuxt4-app/app/composables/useCounter.ts', 'useCounter', 'KEEP'),
    'web: useCounter kept by the ungated app/ pattern, not by its app.vue reference');
  assert.equal(bySymbol(cli, 'nuxt4-app/app/composables/useCounter.ts', 'useCounter'), undefined,
    'CLI: useCounter credited by name from app.vue');
  // Batch 116: nuxt.config reading + .vue parsing are CLI-only.
  assert.ok(bySymbol(web, 'config-app/src/composables/nested/useDeep.ts', 'useDeep', 'REVIEW'),
    'web: the imports.dirs composable reads REVIEW (no config reader)');
  assert.equal(bySymbol(cli, 'config-app/src/composables/nested/useDeep.ts', 'useDeep'), undefined,
    'CLI: useDeep credited through imports.dirs');
  assert.ok(bySymbol(web, 'nuxt4-app/shared/utils/shared-format.ts', 'sharedFormat', 'SAFE'),
    'web: the shared auto-import grades SAFE (no name credit)');
  assert.equal(bySymbol(cli, 'nuxt4-app/shared/utils/shared-format.ts', 'sharedFormat'), undefined,
    'CLI: sharedFormat credited in server code');
  for (const file of [
    'nuxt4-app/modules/nested/config-mod.ts', 'nuxt4-app/server/custom-handler.ts',
    'config-app/src/plugins/only-config.ts',
  ]) {
    assert.ok(web.find((f) => f.file === file && !f.symbol && f.grade === 'REVIEW'),
      `web: ${file} file REVIEW (no config reader)`);
    assert.equal(cli.find((f) => f.file === file && f.category === 'file'),
      undefined, `CLI: ${file} config-named entry, no file finding`);
  }
  assert.equal(web.find((f) => f.file === 'nuxt4-app/app/components/DeadWidget.vue'), undefined,
    'web: a dead .vue component produces no finding (no SFC parsing)');
  assert.ok(cli.find((f) => f.file === 'nuxt4-app/app/components/DeadWidget.vue' && f.category === 'file' && f.grade === 'SAFE'),
    'CLI: the unrendered component surfaces SAFE');
  // Batch 117: layers + module runtime are CLI-only.
  assert.ok(bySymbol(web, 'layers-app/layers/theme/server/utils/server-theme.ts', 'serverTheme', 'SAFE'),
    'web: the layer server util grades SAFE (no merged-stack credit)');
  assert.equal(bySymbol(cli, 'layers-app/layers/theme/server/utils/server-theme.ts', 'serverTheme'), undefined,
    'CLI: serverTheme credited from the app server entry across the stack');
  assert.ok(bySymbol(web, 'layers-app/layers/theme/app/composables/use-theme.ts', 'useTheme', 'KEEP'),
    'web: the layer composable kept by the ungated app/ pattern, not by its app reference');
  assert.equal(bySymbol(cli, 'layers-app/layers/theme/app/composables/use-theme.ts', 'useTheme'), undefined,
    'CLI: useTheme credited by name from app.vue');
  assert.ok(bySymbol(web, 'shared-layer/composables/use-shared.ts', 'useShared', 'REVIEW'),
    'web: the extends-layer composable reads REVIEW (raw-text mention, no stack)');
  assert.equal(bySymbol(cli, 'shared-layer/composables/use-shared.ts', 'useShared'), undefined,
    'CLI: useShared credited through the extends stack');
  assert.ok(bySymbol(web, 'layers-app/modules/runtime/composables/useModThing.ts', 'useModThing', 'SAFE'),
    'web: the addImports alias target grades SAFE (no kit reader)');
  assert.equal(bySymbol(cli, 'layers-app/modules/runtime/composables/useModThing.ts', 'useModThing'), undefined,
    'CLI: useModThing credited under its registered alias useModAlias');
  assert.ok(bySymbol(web, 'layers-app/modules/runtime/server/utils/mod-server-util.ts', 'modServerUtil', 'SAFE'),
    'web: the addServerImportsDir util grades SAFE');
  assert.equal(bySymbol(cli, 'layers-app/modules/runtime/server/utils/mod-server-util.ts', 'modServerUtil'), undefined,
    'CLI: modServerUtil credited in server scope');
  for (const file of [
    'layers-app/modules/runtime/server/api/mod-hello.ts',
  ]) {
    assert.ok(web.find((f) => f.file === file && !f.symbol && f.grade === 'SAFE'),
      `web: ${file} file SAFE (no kit reader)`);
    assert.equal(cli.find((f) => f.file === file && f.category === 'file'),
      undefined, `CLI: ${file} module-registered entry, no file finding`);
  }
  for (const file of [
    'layers-app/modules/runtime/plugin.ts', 'modpkg/src/runtime/plugin.ts',
  ]) {
    assert.ok(web.find((f) => f.file === file && !f.symbol && f.grade === 'REVIEW'),
      `web: ${file} file REVIEW (string net, no kit reader)`);
    assert.equal(cli.find((f) => f.file === file && f.category === 'file'),
      undefined, `CLI: ${file} module-registered entry, no file finding`);
  }
});

test('batch118 gap (web): Angular workspace entries are CLI-only', () => {
  // Batch 118 is CLI-only: the web analyzer reads no angular.json,
  // project.json or ng-package.json, so on
  // fixtures/framework-angular-gate/ the live asset scripts and
  // the default-entryFile library's public_api.ts (cascading to
  // its component) grade file SAFE there, and the global-script
  // exports grade SAFE. In the other direction the web's ungated
  // app/ pattern keeps the app package's planted dead code KEEP —
  // the dead component and service, the custom-builder main, the
  // dead polyfill helper and the unused environment file. Pinned,
  // not ported — web work is deprioritized (1 Dec 2026).
  const web = webFindings('framework-angular-gate');
  const cli = cliFindings('framework-angular-gate');
  assert.equal(web.length, 64, 'web: exactly 64 findings');
  assert.equal(cli.length, 52, 'CLI: 52 findings'); // batch 132: +1 cascade REVIEW (plainWidget)
  for (const file of [
    'legacy/src/assets/legacy-widget.js',
    'nx/apps/web/src/assets/nx-widget.js',
    'lib-default/src/public_api.ts',
    'lib-default/src/lib/badge.component.ts',
  ]) {
    assert.ok(web.find((f) => f.file === file && !f.symbol && f.grade === 'SAFE'),
      `web: ${file} file SAFE (no Angular config reader)`);
    assert.equal(cli.find((f) => f.file === file && f.category === 'file'),
      undefined, `CLI: ${file} live Angular entry, no file finding`);
  }
  for (const [file, symbol] of [
    ['legacy/src/legacy-global.js', 'legacyGlobalVersion'],
    ['nx/apps/web/src/nx-global.js', 'nxGlobalVersion'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'SAFE'),
      `web: ${symbol} grades SAFE (global scripts unread)`);
    assert.ok(bySymbol(cli, file, symbol, 'KEEP'),
      `CLI: ${symbol} KEEP (scripts entry)`);
  }
  for (const [file, symbol] of [
    ['app/src/app/dead.component.ts', 'DeadComponent'],
    ['app/src/custom-main.ts', 'customMain'],
    ['app/src/polyfill-impl.ts', 'deadPolyfillHelper'],
    ['app/src/environments/environment.unused.ts', 'environment'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'KEEP'),
      `web: ${symbol} kept by the ungated app/ pattern`);
  }
  assert.ok(bySymbol(cli, 'app/src/app/dead.component.ts', 'DeadComponent', 'SAFE'),
    'CLI: the unreferenced component surfaces SAFE (decorators earn no blanket keep)');
  assert.ok(bySymbol(cli, 'app/src/custom-main.ts', 'customMain', 'SAFE'),
    'CLI: the custom-builder main surfaces SAFE (builder-package gate)');
  assert.ok(bySymbol(cli, 'app/src/polyfill-impl.ts', 'deadPolyfillHelper', 'SAFE'),
    'CLI: the dead export in a live entry file surfaces SAFE');
  assert.ok(bySymbol(cli, 'app/src/environments/environment.unused.ts', 'environment', 'REVIEW'),
    'CLI: the unreplaced environment file reads REVIEW through the string net, never KEEP');
});

test('batch119 gap (web): Gatsby entries and MDX parsing are CLI-only', () => {
  // Batch 119 is CLI-only: the web analyzer reads no
  // gatsby-config, resolves no createPage components, and
  // parses no .mdx, so on fixtures/framework-gatsby-gate/ the
  // live root gatsby-* files, Functions, templates, plugin
  // files, theme shadows and MDX-imported components grade
  // file SAFE there. In the other direction the web's ungated
  // pages pattern keeps dead exports in page files KEEP, and
  // keeps the plain package's page symbols KEEP. Pinned, not
  // ported — web work is deprioritized (1 Dec 2026).
  const web = webFindings('framework-gatsby-gate');
  const cli = cliFindings('framework-gatsby-gate');
  assert.equal(web.length, 151, 'web: exactly 151 findings');
  assert.equal(cli.length, 104, 'CLI: 104 findings');
  for (const file of [
    'site/gatsby-browser.js',
    'site/gatsby-node.js',
    'site/gatsby-ssr.js',
    'site/src/api/users/[id].js',
    'site/src/templates/tag-page.js',
    'site/src/templates/join-page.js',
    'site/src/components/slice-header.js',
    'site/src/gatsby-theme-blog/components/bio.js',
    'site/src/components/mdx-only.js',
    'site/plugins/gatsby-plugin-local/gatsby-node.js',
    'site/src/admin-pages/dashboard.js',
    'mdx-site/src/components/widget.js',
    'mdx-site/src/components/note-only.js',
  ]) {
    assert.ok(web.find((f) => f.file === file && !f.symbol && f.grade === 'SAFE'),
      `web: ${file} file SAFE (no Gatsby reader, no MDX parse)`);
    assert.equal(cli.find((f) => f.file === file && f.category === 'file'),
      undefined, `CLI: ${file} live Gatsby entry or MDX-reached file, no file finding`);
  }
  for (const [file, symbol] of [
    ['site/gatsby-browser.js', 'wrapRootElement'],
    ['site/src/api/hello.js', 'handler'],
    ['site/src/templates/blog-post.js', 'BlogPost'],
    ['mdx-site/src/components/widget.js', 'Widget'],
  ]) {
    assert.ok(bySymbol(web, file, symbol, 'SAFE'),
      `web: ${symbol} grades SAFE (framework resolution unread)`);
    assert.ok(bySymbol(cli, file, symbol, 'KEEP') || !bySymbol(cli, file, symbol),
      `CLI: ${symbol} KEEP or live through the graph`);
  }
  assert.ok(bySymbol(web, 'site/src/pages/index.js', 'deadPageExport', 'KEEP'),
    'web: the dead page export is kept by the ungated pages pattern');
  assert.ok(bySymbol(cli, 'site/src/pages/index.js', 'deadPageExport', 'SAFE'),
    'CLI: the dead export in a live page surfaces SAFE (entry-kind-scoped keeps)');
  assert.ok(bySymbol(web, 'plain/src/pages/index.js', 'PlainIndex', 'KEEP'),
    'web: the plain package page symbol is kept by the ungated pages pattern');
  assert.ok(bySymbol(cli, 'plain/src/pages/index.js', 'PlainIndex', 'SAFE'),
    'CLI: without a Gatsby signal the plain page is ordinary dead code');
  assert.ok(bySymbol(cli, 'site/src/templates/unused-template.js', 'UnusedTemplate', 'SAFE'),
    'CLI: the unreferenced template surfaces SAFE (no blanket templates pattern)');
  assert.ok(bySymbol(cli, 'site/plugins/unused-plugin/gatsby-node.js', undefined, 'SAFE') || cli.find((f) => f.file === 'site/plugins/unused-plugin/gatsby-node.js' && f.grade === 'SAFE'),
    'CLI: the unregistered plugin surfaces SAFE (no blanket plugin pattern)');
});

test('batch121 gap (web): Maven/Gradle build entries are CLI-only', () => {
  // Batch 121 is CLI-only: the web analyzer reads no pom.xml or
  // build.gradle, so on fixtures/maven-gradle-entries/ the
  // build-executed scripts grade file SAFE or REVIEW through
  // its string net there, while the CLI registers them as
  // entries from each build file (dispatch is by base name, so
  // the whole-fixture scan registers them too). Pinned, not
  // ported — web work is deprioritized (1 Dec 2026).
  const web = webFindings('maven-gradle-entries');
  const cli = cliFindings('maven-gradle-entries');
  assert.equal(web.length, 108, 'web: exactly 108 findings');
  assert.equal(cli.length, 144, 'CLI: 144 findings (142 before batch 144: a-maven\'s build-helper execution declares no goals, so src-gen is never added as a source root and its Generated.java now grades not-compiled SAFE with a file finding; 139 before batch 143: the three packages\' declared src/it test roots now KEEP their helpers instead of grading them REVIEW/SAFE; 171 before batch 130: Java entry mains, their args and main-holding classes are no longer findings; 141 before batch 138: the two JavaExec-registered Worker classes are no longer findings either)');
  for (const file of [
    'f-gradle-extra/automation/nodetask.js',
    'f-gradle-extra/automation/ant.js',
    'f-gradle-extra/automation/append.js',
    'f-gradle-extra/automation/setargs.js',
    'f-gradle-extra/automation/created.js',
    'f-gradle-extra/automation/toplevel.js',
    'f-gradle-extra/automation/withtype.js',
  ]) {
    assert.ok(web.find((f) => f.file === file && !f.symbol && f.grade === 'SAFE'),
      `web: ${file} file SAFE (no build-file reader)`);
    assert.equal(cli.find((f) => f.file === file && f.category === 'file'),
      undefined, `CLI: ${file} is a Gradle build entry, no file finding`);
  }
  for (const file of [
    'a-maven/automation/gen-assets.js',
    'a-maven/automation/seed_db.py',
    'a-maven/automation/sub/check.js',
    'b-gradle/automation/legacy.js',
    'e-maven-extra/automation/profile.js',
  ]) {
    assert.equal(cli.find((f) => f.file === file && f.category === 'file'),
      undefined, `CLI: ${file} is a build entry, no file finding`);
    assert.ok(web.find((f) => f.file === file && !f.symbol),
      `web: ${file} still carries a file finding (string net at best)`);
  }
  assert.ok(cli.find((f) => f.file === 'e-maven-extra/automation/skipped.js' && f.category === 'file' && f.grade === 'SAFE'),
    'CLI: the <skip>true</skip> execution registers nothing');
  assert.ok(cli.find((f) => f.file === 'f-gradle-extra/automation/onlyif.js' && f.category === 'file' && f.grade === 'SAFE'),
    'CLI: the onlyIf { false } task registers nothing');
  assert.ok(bySymbol(cli, 'a-maven/automation/gen-assets.js', 'genAssetsDead', 'REVIEW'),
    'CLI: the dead export in a live build script still surfaces');
});

test('batch124 gap (web): Gradle settings / project-scoped entries are CLI-only', () => {
  // Batch 124 is CLI-only: the web analyzer reads no
  // settings.gradle, so on fixtures/gradle-settings-entries/ the
  // subproject scripts a root build file executes through
  // project(':x') / subprojects / allprojects blocks grade file
  // REVIEW through its string net there (file SAFE where no
  // string names them, as in the buildFileName package), while
  // the CLI registers each under its owning project. Pinned, not
  // ported — web work is deprioritized (1 Dec 2026). Batch 146
  // adds the computed-settings packages (j-v) to the fixture:
  // the CLI evaluates their helpers/loops/templates and reads
  // the renamed build files, the web analyzer still reads no
  // settings file at all.
  const web = webFindings('gradle-settings-entries');
  const cli = cliFindings('gradle-settings-entries');
  assert.equal(web.length, 87, 'web: exactly 87 findings (53 before batch 146)');
  assert.equal(cli.length, 174, 'CLI: 174 findings (50 before batch 146; 65 before batch 130)');
  for (const file of [
    'e-buildfilename/automation/root.js',
  ]) {
    assert.ok(web.find((f) => f.file === file && !f.symbol && f.grade === 'SAFE'),
      `web: ${file} file SAFE (no settings reader)`);
    assert.equal(cli.find((f) => f.file === file && f.category === 'file'),
      undefined, `CLI: ${file} is a buildFileName build entry, no file finding`);
  }
  // Batch 146: the computed-settings packages' build files name
  // automation/run.js as a string, so the web string net now
  // demotes e-buildfilename's run.js from file SAFE to REVIEW;
  // the CLI registers it as a build entry either way.
  assert.ok(web.find((f) => f.file === 'e-buildfilename/runner/automation/run.js' && !f.symbol && f.grade === 'REVIEW'),
    'web: e-buildfilename run.js file REVIEW (string net, batch 146)');
  assert.equal(cli.find((f) => f.file === 'e-buildfilename/runner/automation/run.js' && f.category === 'file'),
    undefined, 'CLI: e-buildfilename run.js is a buildFileName build entry, no file finding');
  for (const file of [
    'b-subprojects/one/automation/gen.js',
    'b-subprojects/two/automation/web.js',
    'c-allprojects/sub/automation/gen.js',
    'd-custom-dir/modules/core/automation/seed.js',
    'f-nested/libs/util/gen.js',
    'f-nested/libs/mid.js',
    'j-kotlin-helper/lib/automation/run.js',
  ]) {
    assert.equal(cli.find((f) => f.file === file && f.category === 'file'),
      undefined, `CLI: ${file} is a subproject build entry, no file finding`);
    assert.ok(web.find((f) => f.file === file && !f.symbol),
      `web: ${file} still carries a file finding (string net at best)`);
  }
  for (const file of [
    'a-project-block/automation/seed.js',
    'a-project-block/app/automation/disabled.js',
    'b-subprojects/automation/gen.js',
    'f-nested/gen.js',
  ]) {
    assert.ok(cli.find((f) => f.file === file && f.category === 'file' && f.grade === 'SAFE'),
      `CLI: control ${file} stays SAFE (same-named file outside the project)`);
  }
  assert.ok(bySymbol(cli, 'a-project-block/app/automation/seed.js', 'seedDead', 'REVIEW'),
    'CLI: the dead export in a live subproject script still surfaces');
});

test('batch125 gap (web): Maven .mvn directory entries are CLI-only', () => {
  // Batch 125 is CLI-only: the web analyzer reads no .mvn
  // directory, so on fixtures/maven-config-entries/ the scripts
  // a maven.config -D override, an alternate POM, a settings
  // profile or a jvm.config system property executes grade file
  // SAFE there (REVIEW where its string net names them), while
  // the CLI registers each under its invocation mode's property
  // layers. Pinned, not ported — web work is deprioritized
  // (1 Dec 2026).
  const web = webFindings('maven-config-entries');
  const cli = cliFindings('maven-config-entries');
  assert.equal(web.length, 41, 'web: exactly 41 findings');
  assert.equal(cli.length, 37, 'CLI: 37 findings (54 before batch 130: Java entry mains, their args and main-holding classes are no longer findings)');
  for (const file of [
    'a-config-override/automation/live-seed.js',
    'g-project-settings/automation/proj-live.js',
    'i-jvmconfig/automation/jvm-live.js',
    'l-forms/ci/automation/forms-live.js',
    'm-alt-dir/backend/automation/dir-live.js',
  ]) {
    assert.ok(web.find((f) => f.file === file && !f.symbol && f.grade === 'SAFE'),
      `web: ${file} file SAFE (no .mvn reader)`);
    assert.equal(cli.find((f) => f.file === file && f.category === 'file'),
      undefined, `CLI: ${file} is a .mvn-configured build entry, no file finding`);
  }
  for (const file of [
    'a-config-override/automation/default-seed.js',
    'b-alt-pom/automation/run.js',
    'f-settings/automation/inactive.js',
    'h-settings-maven3/automation/proj-live.js',
    'k-controls/automation/commented.js',
  ]) {
    assert.ok(cli.find((f) => f.file === file && f.category === 'file' && f.grade === 'SAFE'),
      `CLI: control ${file} stays SAFE (overridden, inactive, inert or commented out)`);
  }
  assert.ok(bySymbol(cli, 'a-config-override/automation/live-seed.js', 'liveSeedDead', 'REVIEW'),
    'CLI: the dead export in a live build script still surfaces');
});

test('batch136 gap (web): CI Maven invocation entries are CLI-only', () => {
  // Batch 136 is CLI-only: the web analyzer reads no CI Maven
  // invocation, so on fixtures/maven-ci-entries/a-ci-alt-pom
  // the script the workflow's `mvn -f ci/pom-ci.xml` executes
  // grades file REVIEW there (its string net names the path),
  // while the CLI registers it as an entry under the
  // invocation's mode. On e-ci-alt-override the web also keeps
  // the alternate pom's overridden default at REVIEW, where
  // the CLI — reading that pom under the invocation alone —
  // grades it SAFE. Pinned, not ported — web work is
  // deprioritized (1 Dec 2026).
  const web = webFindings('maven-ci-entries/a-ci-alt-pom');
  const cli = scan(path.join(ROOT, 'fixtures', 'maven-ci-entries', 'a-ci-alt-pom')).findings;
  assert.equal(web.length, 5, 'web: exactly 5 findings');
  assert.equal(cli.length, 3, 'CLI: 3 findings');
  assert.ok(web.find((f) => f.file === 'automation/ci-live.js' && !f.symbol && f.grade === 'REVIEW'),
    'web: ci-live.js file REVIEW (no CI mvn reader)');
  assert.equal(cli.find((f) => f.file === 'automation/ci-live.js' && f.category === 'file'),
    undefined, 'CLI: ci-live.js is a CI Maven build entry, no file finding');
  const webE = webFindings('maven-ci-entries/e-ci-alt-override');
  const cliE = scan(path.join(ROOT, 'fixtures', 'maven-ci-entries', 'e-ci-alt-override')).findings;
  assert.ok(webE.find((f) => f.file === 'ci/automation/alt-default.js' && !f.symbol && f.grade === 'REVIEW'),
    'web: alt-default.js file REVIEW (string net only)');
  assert.ok(cliE.find((f) => f.file === 'ci/automation/alt-default.js' && f.category === 'file' && f.grade === 'SAFE'),
    'CLI: alt-default.js stays SAFE (the invocation -D overrides it, no other mode reads that pom)');
});

test('batch139 gap (web): CI Gradle invocation entries are CLI-only', () => {
  // Batch 139 is CLI-only: the web analyzer reads no build
  // files, so on fixtures/gradle-ci-entries/a-alt-build the
  // script the workflow's `gradlew -b ci/build-ci.gradle`
  // executes grades file REVIEW there (its string net names
  // the path) and the bare build's script grades file SAFE,
  // while the CLI registers both as entries. On
  // d-prop-override the web agrees the overridden fallback
  // stays SAFE but keeps the -P override's target at file
  // REVIEW, where the CLI registers it under the
  // invocation's layers. Pinned, not ported — web work is
  // deprioritized (1 Dec 2026).
  const web = webFindings('gradle-ci-entries/a-alt-build');
  const cli = scan(path.join(ROOT, 'fixtures', 'gradle-ci-entries', 'a-alt-build'), { javaSafe: true }).findings;
  assert.equal(web.length, 6, 'web: exactly 6 findings');
  assert.equal(cli.length, 6, 'CLI: 6 findings');
  assert.ok(web.find((f) => f.file === 'ci/automation/ci.js' && !f.symbol && f.grade === 'REVIEW'),
    'web: ci.js file REVIEW (no CI gradle reader)');
  assert.ok(web.find((f) => f.file === 'automation/default.js' && !f.symbol && f.grade === 'SAFE'),
    'web: default.js file SAFE (no build-file reader at all)');
  assert.equal(cli.find((f) => f.file === 'ci/automation/ci.js' && f.category === 'file'),
    undefined, 'CLI: ci.js is a CI Gradle build entry, no file finding');
  assert.equal(cli.find((f) => f.file === 'automation/default.js' && f.category === 'file'),
    undefined, 'CLI: default.js is a Gradle build entry, no file finding');
  const webD = webFindings('gradle-ci-entries/d-prop-override');
  const cliD = scan(path.join(ROOT, 'fixtures', 'gradle-ci-entries', 'd-prop-override'), { javaSafe: true }).findings;
  assert.ok(webD.find((f) => f.file === 'automation/ci.js' && !f.symbol && f.grade === 'REVIEW'),
    'web: ci.js file REVIEW (string net only)');
  assert.equal(cliD.find((f) => f.file === 'automation/ci.js' && f.category === 'file'),
    undefined, 'CLI: ci.js is registered under the invocation -P layer');
  assert.ok(cliD.find((f) => f.file === 'automation/fallback.js' && f.category === 'file' && f.grade === 'SAFE'),
    'CLI: fallback.js stays SAFE (gradle.properties and -P both override it)');
});

test('batch140 gap (web): manifest launch entries are CLI-only', () => {
  // Batch 140 is CLI-only: the web analyzer reads no manifests
  // or build files, so on fixtures/manifest-entries/
  // a-maven-resources the Boot class the checked-in
  // src/main/resources/META-INF/MANIFEST.MF names is invisible
  // there (the web reports no findings on these Java-only
  // packages at all), while the CLI registers Boot as a
  // manifest main-class entry and suppresses its class finding.
  // The same holds for the OSGi Bundle-Activator on g-osgi-root.
  // Pinned, not ported — web work is deprioritized (1 Dec 2026).
  const web = webFindings('manifest-entries/a-maven-resources');
  const cli = scan(path.join(ROOT, 'fixtures', 'manifest-entries', 'a-maven-resources'), { javaSafe: true }).findings;
  assert.equal(web.length, 0, 'web: no findings (no manifest or build-file reader)');
  assert.equal(cli.length, 8, 'CLI: 8 findings');
  assert.equal(cli.find((f) => f.file === 'src/main/java/com/example/Boot.java' && f.symbol === 'Boot'),
    undefined, 'CLI: the manifest-registered Boot class is never a class finding');
  const webG = webFindings('manifest-entries/g-osgi-root');
  const cliG = scan(path.join(ROOT, 'fixtures', 'manifest-entries', 'g-osgi-root'), { javaSafe: true }).findings;
  assert.equal(webG.length, 0, 'web: no findings on the OSGi package either');
  assert.equal(cliG.length, 14, 'CLI: 14 findings');
  assert.equal(cliG.find((f) => f.file === 'src/main/java/com/example/Activator.java' && f.symbol === 'Activator'),
    undefined, 'CLI: the Bundle-Activator class is never a class finding');
});

test('batch141 gap (web): assembly descriptor entries are CLI-only', () => {
  // Batch 141 is CLI-only: the web analyzer reads no build
  // files, so on fixtures/assembly-entries/a-file-js the
  // script the descriptor's <file> ships grades file REVIEW
  // there (its string net names the path), while the CLI
  // registers it as an assembly entry. On
  // d-fileset-noincludes the web grades both shipped bundle
  // files file SAFE — a web --fix would delete files the
  // distribution ships — where the CLI registers them through
  // the fileSet. On j-manifest-meta-inf the web reports
  // nothing (no Java findings on that package) while the CLI
  // registers Boot from the shipped META-INF/MANIFEST.MF.
  // Pinned, not ported — web work is deprioritized
  // (1 Dec 2026).
  const web = webFindings('assembly-entries/a-file-js');
  const cli = scan(path.join(ROOT, 'fixtures', 'assembly-entries', 'a-file-js'), { javaSafe: true }).findings;
  assert.equal(web.length, 6, 'web: exactly 6 findings');
  assert.equal(cli.length, 13, 'CLI: 13 findings');
  assert.ok(web.find((f) => f.file === 'payload/run.js' && !f.symbol && f.grade === 'REVIEW'),
    'web: run.js file REVIEW (no assembly reader)');
  assert.equal(cli.find((f) => f.file === 'payload/run.js' && f.category === 'file'),
    undefined, 'CLI: run.js is an assembly <file> entry, no file finding');
  const webD = webFindings('assembly-entries/d-fileset-noincludes');
  const cliD = scan(path.join(ROOT, 'fixtures', 'assembly-entries', 'd-fileset-noincludes'), { javaSafe: true }).findings;
  assert.ok(webD.find((f) => f.file === 'bundle/widget.js' && !f.symbol && f.grade === 'SAFE'),
    'web: widget.js file SAFE (no fileSet reader)');
  assert.ok(webD.find((f) => f.file === 'bundle/sub/deep.js' && !f.symbol && f.grade === 'SAFE'),
    'web: deep.js file SAFE (no fileSet reader)');
  assert.equal(cliD.find((f) => f.file === 'bundle/widget.js' && f.category === 'file'),
    undefined, 'CLI: widget.js is shipped by the fileSet');
  assert.equal(cliD.find((f) => f.file === 'bundle/sub/deep.js' && f.category === 'file'),
    undefined, 'CLI: deep.js is shipped by the fileSet');
  const webJ = webFindings('assembly-entries/j-manifest-meta-inf');
  const cliJ = scan(path.join(ROOT, 'fixtures', 'assembly-entries', 'j-manifest-meta-inf'), { javaSafe: true }).findings;
  assert.equal(webJ.length, 0, 'web: no findings on the manifest package');
  assert.equal(cliJ.length, 8, 'CLI: 8 findings');
  assert.equal(cliJ.find((f) => f.file === 'src/main/java/com/example/Boot.java' && f.symbol === 'Boot'),
    undefined, 'CLI: the assembly-shipped manifest registers Boot');
});

test('batch142 gap (web): custom resource roots are CLI-only', () => {
  // Batch 142 is CLI-only: the web analyzer reads no build
  // files, so on fixtures/resources-entries/
  // u-maven-code-resource the script the pom's <resources>
  // ships grades file SAFE there — a web --fix would delete a
  // file the build ships — while the CLI registers it as a
  // resources entry. On a-maven-custom and t-maven-services-
  // custom the web reports nothing (no findings on those
  // Java-only packages) while the CLI registers Boot from
  // the conf-root manifest and Provider from the conf-root
  // services file. Pinned, not ported — web work is
  // deprioritized (1 Dec 2026).
  const web = webFindings('resources-entries/u-maven-code-resource');
  const cli = scan(path.join(ROOT, 'fixtures', 'resources-entries', 'u-maven-code-resource'), { javaSafe: true }).findings;
  assert.equal(web.length, 2, 'web: exactly 2 findings');
  assert.equal(cli.length, 10, 'CLI: 10 findings');
  assert.ok(web.find((f) => f.file === 'payload/run.js' && !f.symbol && f.grade === 'SAFE'),
    'web: run.js file SAFE (no resources reader)');
  assert.equal(cli.find((f) => f.file === 'payload/run.js' && f.category === 'file'),
    undefined, 'CLI: run.js is shipped by <resources>, no file finding');
  const webA = webFindings('resources-entries/a-maven-custom');
  const cliA = scan(path.join(ROOT, 'fixtures', 'resources-entries', 'a-maven-custom'), { javaSafe: true }).findings;
  assert.equal(webA.length, 0, 'web: no findings on the custom-root package');
  assert.equal(cliA.length, 8, 'CLI: 8 findings');
  assert.equal(cliA.find((f) => f.file === 'src/main/java/com/example/Boot.java' && f.symbol === 'Boot'),
    undefined, 'CLI: the conf-root manifest registers Boot');
  const webT = webFindings('resources-entries/t-maven-services-custom');
  const cliT = scan(path.join(ROOT, 'fixtures', 'resources-entries', 't-maven-services-custom'), { javaSafe: true }).findings;
  assert.equal(webT.length, 0, 'web: no findings on the services package');
  assert.equal(cliT.length, 12, 'CLI: 12 findings');
  assert.equal(cliT.find((f) => f.file === 'src/main/java/com/example/Provider.java' && f.symbol === 'Provider'),
    undefined, 'CLI: the shipped services file registers Provider');
});

test('batch143 gap (web): declared source roots are CLI-only', () => {
  // Batch 143 is CLI-only: the web analyzer reads no build
  // files, so it cannot see a declared test root or a moved
  // main root. On the Java-only source-dirs packages it
  // reports nothing, while the CLI KEEPs the moved test
  // root's FixtureData (b-maven-testdir, d-gradle-testdir)
  // and registers the declared main root's Boot over the
  // stale src/main copy (u-maven-mainclass-pref). Pinned,
  // not ported — web work is deprioritized (1 Dec 2026).
  for (const pkg of ['b-maven-testdir', 'd-gradle-testdir']) {
    const web = webFindings(`source-dirs-entries/${pkg}`);
    const cli = scan(path.join(ROOT, 'fixtures', 'source-dirs-entries', pkg), { javaSafe: true, kotlinSafe: true }).findings;
    assert.equal(web.length, 0, `web: no findings on ${pkg}`);
    assert.equal(cli.length, 9, `CLI: 9 findings on ${pkg}`);
    assert.ok(cli.find((f) => f.symbol === 'deadFixture' && f.grade === 'KEEP'),
      `CLI: the moved test root's private helper is KEEP on ${pkg}`);
  }
  const webU = webFindings('source-dirs-entries/u-maven-mainclass-pref');
  const cliU = scan(path.join(ROOT, 'fixtures', 'source-dirs-entries', 'u-maven-mainclass-pref'), { javaSafe: true }).findings;
  assert.equal(webU.length, 0, 'web: no findings on the main-class preference package');
  assert.equal(cliU.length, 6, 'CLI: 6 findings (batch 144 adds the stale copy\'s not-compiled file finding)');
  assert.equal(cliU.find((f) => f.file === 'code/com/example/Boot.java' && f.symbol === 'Boot'),
    undefined, 'CLI: the declared main root\'s Boot registers over the stale copy');
});

test('batch144 gap (web): not-compiled grading is CLI-only', () => {
  // Batch 144 is CLI-only: the web analyzer reads no build
  // files, so it cannot prove a file not compiled. On the
  // replaced-root and exclude packages it reports nothing,
  // while the CLI grades the stale Old.java / excluded
  // Excluded.java SAFE on the build proof (file finding
  // included). Pinned, not ported — web work is
  // deprioritized (1 Dec 2026).
  for (const [pkg, stale] of [
    ['i-maven-maindir-replace', 'src/main/java/com/example/Old.java'],
    ['n-maven-exclude', 'src/main/java/com/example/Excluded.java'],
  ]) {
    const web = webFindings(`source-dirs-entries/${pkg}`);
    const cli = scan(path.join(ROOT, 'fixtures', 'source-dirs-entries', pkg), { javaSafe: true, kotlinSafe: true }).findings;
    assert.equal(web.length, 0, `web: no findings on ${pkg}`);
    assert.equal(cli.length, 13, `CLI: 13 findings on ${pkg}`);
    const fileF = cli.find((f) => f.file === stale && f.category === 'file');
    assert.ok(fileF && fileF.grade === 'SAFE' && /not compiled/.test(fileF.reason),
      `CLI: the not-compiled file grades SAFE on ${pkg}`);
  }
});

test('batch145 gap (web): bare custom source-set roles are CLI-only', () => {
  // Batch 145 is CLI-only: the web analyzer reads no build
  // files, so it cannot see a Test task's wiring or a bare
  // custom set. On the Java-only packages it reports
  // nothing, while the CLI KEEPs the Test-wired set's
  // FixtureData (bk-gradle-test-wired) and cascades what
  // only the bare custom set's public member calls
  // (bi-gradle-custom-library). Pinned, not ported — web
  // work is deprioritized (1 Dec 2026).
  const webBk = webFindings('source-dirs-entries/bk-gradle-test-wired');
  const cliBk = scan(path.join(ROOT, 'fixtures', 'source-dirs-entries', 'bk-gradle-test-wired'), { javaSafe: true, kotlinSafe: true }).findings;
  assert.equal(webBk.length, 0, 'web: no findings on the Test-wired package');
  assert.equal(cliBk.length, 9, 'CLI: 9 findings on the Test-wired package');
  assert.ok(cliBk.find((f) => f.symbol === 'deadFixture' && f.grade === 'KEEP'),
    'CLI: the Test-wired set\'s private helper is KEEP');
  const webBi = webFindings('source-dirs-entries/bi-gradle-custom-library');
  const cliBi = scan(path.join(ROOT, 'fixtures', 'source-dirs-entries', 'bi-gradle-custom-library'), { javaSafe: true, kotlinSafe: true }).findings;
  assert.equal(webBi.length, 0, 'web: no findings on the bare custom set package');
  assert.equal(cliBi.length, 10, 'CLI: 10 findings on the bare custom set package');
  const toolOnly = cliBi.find((f) => f.symbol === 'toolOnly');
  assert.ok(toolOnly && toolOnly.grade === 'REVIEW' && toolOnly.evidence.cascade,
    'CLI: no library conduit for a bare custom set — toolOnly cascades');
});

test('batch149 gap (web): servlet annotation + web-fragment entries are CLI-only', () => {
  // Batch 149 is CLI-only: the web analyzer reads no build
  // files and does not register servlet components, so on
  // the Java-only servlet packages it reports nothing,
  // while the CLI registers the @WebServlet class
  // (b-webservlet-war) and the shipped fragment's class
  // (o-webfragment-declares) as container-instantiated
  // entries. Pinned, not ported — web work is
  // deprioritized (1 Dec 2026).
  for (const pkg of ['b-webservlet-war', 'o-webfragment-declares']) {
    const web = webFindings(`servlet-entries/${pkg}`);
    const cli = scan(path.join(ROOT, 'fixtures', 'servlet-entries', pkg), { javaSafe: true }).findings;
    assert.equal(web.length, 0, `web: no findings on ${pkg}`);
    assert.equal(cli.length, 9, `CLI: 9 findings on ${pkg}`);
    assert.equal(cli.find((f) => f.file === 'src/main/java/com/example/Boot.java' && f.symbol === 'Boot'),
      undefined, `CLI: Boot registers as a servlet component on ${pkg}`);
    assert.equal(cli.find((f) => f.symbol === 'help'),
      undefined, `CLI: what the lifecycle method calls stays live on ${pkg}`);
  }
});

test('batch150 gap (web): provider annotation + JPMS provides entries are CLI-only', () => {
  // Batch 150 is CLI-only: the web analyzer does not
  // register ServiceLoader providers named by @AutoService
  // or a module-info provides directive, so on the
  // Java-only provider packages it reports nothing, while
  // the CLI registers the provider as a platform-instantiated
  // entry. Pinned, not ported — web work is deprioritized
  // (1 Dec 2026).
  for (const pkg of ['b-autoservice', 'k-jpms-provides']) {
    const web = webFindings(`provider-entries/${pkg}`);
    const cli = scan(path.join(ROOT, 'fixtures', 'provider-entries', pkg), { javaSafe: true }).findings;
    assert.equal(web.length, 0, `web: no findings on ${pkg}`);
    assert.equal(cli.length, 7, `CLI: 7 findings on ${pkg}`);
    assert.equal(cli.find((f) => f.file === 'src/main/java/com/example/Provider.java' && f.symbol === 'Provider'),
      undefined, `CLI: Provider registers as a service provider on ${pkg}`);
    assert.equal(cli.find((f) => f.symbol === 'help'),
      undefined, `CLI: what the service method calls stays live on ${pkg}`);
  }
});

test('plugin extension gap (web): plugin extension entries are CLI-only', () => {
  // Plugin extension registration is CLI-only: the web analyzer does not
  // register PF4J/Jenkins @Extension or NetBeans
  // @ServiceProvider classes, so on the Java-only plugin
  // packages it reports nothing, while the CLI registers
  // the extension as a framework-instantiated entry.
  // Pinned, not ported — web work is deprioritized
  // (1 Dec 2026).
  for (const pkg of ['b-pf4j', 'l-netbeans', 'q-jenkins']) {
    const web = webFindings(`plugin-entries/${pkg}`);
    const cli = scan(path.join(ROOT, 'fixtures', 'plugin-entries', pkg), { javaSafe: true }).findings;
    assert.equal(web.length, 0, `web: no findings on ${pkg}`);
    assert.equal(cli.length, 7, `CLI: 7 findings on ${pkg}`);
    assert.equal(cli.find((f) => f.file === 'src/main/java/com/example/Provider.java' && f.symbol === 'Provider'),
      undefined, `CLI: Provider registers as a plugin extension on ${pkg}`);
    assert.equal(cli.find((f) => f.symbol === 'help'),
      undefined, `CLI: what the extension method calls stays live on ${pkg}`);
  }
});

test('osgi component gap (web): DS component entries are CLI-only', () => {
  // OSGi Declarative Services registration is CLI-only: the
  // web analyzer does not register @Component classes, so
  // on the Java-only OSGi packages it reports nothing,
  // while the CLI registers the component as a
  // runtime-instantiated entry. Pinned, not ported — web
  // work is deprioritized (1 Dec 2026).
  for (const pkg of ['b-osgi', 'm-felix-service', 'o-bnd']) {
    const web = webFindings(`osgi-entries/${pkg}`);
    const cli = scan(path.join(ROOT, 'fixtures', 'osgi-entries', pkg), { javaSafe: true }).findings;
    assert.equal(web.length, 0, `web: no findings on ${pkg}`);
    assert.equal(cli.length, 7, `CLI: 7 findings on ${pkg}`);
    assert.equal(cli.find((f) => f.file === 'src/main/java/com/example/Provider.java' && f.symbol === 'Provider'),
      undefined, `CLI: Provider registers as a DS component on ${pkg}`);
    assert.equal(cli.find((f) => f.symbol === 'help'),
      undefined, `CLI: what the component method calls stays live on ${pkg}`);
  }
});

test('osgi descriptor gap (web): DS descriptor entries are CLI-only', () => {
  // Checked-in OSGi DS descriptor registration is
  // CLI-only: the web analyzer reads no build files or
  // manifests, so on the Java-only descriptor packages it
  // reports nothing, while the CLI registers the
  // component the Service-Component header names.
  // Pinned, not ported — web work is deprioritized
  // (1 Dec 2026).
  for (const pkg of ['b-maven-header', 'f-eclipse-root', 'm-bnd-classname']) {
    const web = webFindings(`osgi-descriptor-entries/${pkg}`);
    const cli = scan(path.join(ROOT, 'fixtures', 'osgi-descriptor-entries', pkg), { javaSafe: true }).findings;
    assert.equal(web.length, 0, `web: no findings on ${pkg}`);
    assert.equal(cli.length, 7, `CLI: 7 findings on ${pkg}`);
    assert.equal(cli.find((f) => f.file === 'src/main/java/com/example/Provider.java' && f.symbol === 'Provider'),
      undefined, `CLI: Provider registers as a DS component on ${pkg}`);
    assert.equal(cli.find((f) => f.symbol === 'help'),
      undefined, `CLI: what the component method calls stays live on ${pkg}`);
  }
});

test('jenkins index gap (web): SezPoz method indexes are CLI-only', () => {
  // Jenkins' @Initializer / @CLIMethod / @CLIResolver /
  // @OptionHandlerExtension registration is CLI-only: the
  // web analyzer does not register them, so on the
  // Java-only packages it reports nothing, while the CLI
  // registers the indexed method's owner as an entry.
  // Pinned, not ported — web work is deprioritized
  // (1 Dec 2026).
  for (const pkg of ['b-initializer', 'l-climethod-static', 'p-cliresolver', 's-option-handler']) {
    const web = webFindings(`jenkins-index-entries/${pkg}`);
    const cli = scan(path.join(ROOT, 'fixtures', 'jenkins-index-entries', pkg), { javaSafe: true }).findings;
    assert.equal(web.length, 0, `web: no findings on ${pkg}`);
    assert.equal(cli.find((f) => f.file === 'src/main/java/com/example/Provider.java' && f.symbol === 'Provider'),
      undefined, `CLI: Provider registers through the SezPoz index on ${pkg}`);
    assert.equal(cli.find((f) => f.symbol === 'help'),
      undefined, `CLI: what the indexed method calls stays live on ${pkg}`);
  }
});

test('stapler gap (web): databinding and web methods are CLI-only', () => {
  // Stapler databinding / @WebMethod registration is
  // CLI-only: the web analyzer does not register them, so
  // on the Java-only packages it reports nothing, while
  // the CLI registers the databound class and the web
  // method's owner as entries. Pinned, not ported — web
  // work is deprioritized (1 Dec 2026).
  for (const pkg of ['b-databound', 'o-webmethod', 'q-javascript-method']) {
    const web = webFindings(`stapler-entries/${pkg}`);
    const cli = scan(path.join(ROOT, 'fixtures', 'stapler-entries', pkg), { javaSafe: true }).findings;
    assert.equal(web.length, 0, `web: no findings on ${pkg}`);
    assert.equal(cli.length, 6, `CLI: 6 findings on ${pkg}`);
    assert.equal(cli.find((f) => f.file === 'src/main/java/com/example/Provider.java' && f.symbol === 'Provider'),
      undefined, `CLI: Provider registers through Stapler on ${pkg}`);
    assert.equal(cli.find((f) => f.symbol === 'help'),
      undefined, `CLI: what the registered members call stays live on ${pkg}`);
  }
});

test('ds reference gap (web): DS reference companions are CLI-only', () => {
  // Felix class-level @Reference bind=/unbind= names and
  // the OSGi/bnd derived companions are CLI-only: the web
  // analyzer does not register DS components, so on the
  // Java-only packages it reports nothing, while the CLI
  // marks the companions framework-invoked. Pinned, not
  // ported — web work is deprioritized (1 Dec 2026).
  for (const pkg of ['b-felix-class-explicit', 'd-felix-class-default', 'h-osgi-method-derived']) {
    const web = webFindings(`ds-reference-entries/${pkg}`);
    const cli = scan(path.join(ROOT, 'fixtures', 'ds-reference-entries', pkg), { javaSafe: true }).findings;
    assert.equal(web.length, 0, `web: no findings on ${pkg}`);
    assert.equal(cli.length, 7, `CLI: 7 findings on ${pkg}`);
    assert.equal(cli.find((f) => f.symbol === 'help'),
      undefined, `CLI: what the companions call stays live on ${pkg}`);
  }
});

test('ds inherited gap (web): inherited DS members are CLI-only', () => {
  // Hierarchy-resolved DS companion/lifecycle members are
  // CLI-only like the rest of DS registration: the web
  // analyzer does not register DS components, so on the
  // Java-only packages it reports nothing, while the CLI
  // marks the inherited members framework-invoked.
  // Pinned, not ported — web work is deprioritized
  // (1 Dec 2026).
  for (const pkg of ['b-osgi-protected-base', 'h-felix-explicit-base', 'i-descriptor-base']) {
    const web = webFindings(`ds-inherited-entries/${pkg}`);
    const cli = scan(path.join(ROOT, 'fixtures', 'ds-inherited-entries', pkg), { javaSafe: true }).findings;
    assert.equal(web.length, 0, `web: no findings on ${pkg}`);
    assert.equal(cli.length, 7, `CLI: 7 findings on ${pkg}`);
    assert.equal(cli.find((f) => f.symbol === 'help'),
      undefined, `CLI: what the inherited members call stays live on ${pkg}`);
  }
});

test('ds inherit opt-in gap (web): superclass DS annotations are CLI-only', () => {
  // The bnd -dsannotations-options: inherit and Felix
  // @Component inheritance readings are CLI-only like
  // the rest of DS registration: the web analyzer does
  // not register DS components, so on the Java-only
  // packages it reports nothing, while the CLI marks the
  // inherited members framework-invoked. Pinned, not
  // ported — web work is deprioritized (1 Dec 2026).
  for (const pkg of ['a-bnd-activate', 'b-bnd-reference', 'e-felix-inherit']) {
    const web = webFindings(`ds-inherit-optin-entries/${pkg}`);
    const cli = scan(path.join(ROOT, 'fixtures', 'ds-inherit-optin-entries', pkg), { javaSafe: true }).findings;
    assert.equal(web.length, 0, `web: no findings on ${pkg}`);
    assert.equal(cli.length, 7, `CLI: 7 findings on ${pkg}`);
    assert.equal(cli.find((f) => f.symbol === 'help'),
      undefined, `CLI: what the inherited members call stays live on ${pkg}`);
  }
});

test('felix inherit gap (web): Felix inheritance defaults are CLI-only', () => {
  // The Felix inherit-default and inherited-@Service
  // readings are CLI-only like the rest of DS
  // registration: the web analyzer does not register DS
  // components, so on the Java-only packages it reports
  // nothing, while the CLI inherits the base reference
  // (a-plain-inherit, 8 findings) and unregisters the
  // component whose inherited @Service names an
  // unprovided type (d-inherited-service-unprovided,
  // 15 findings, no Provider entry). Pinned, not
  // ported — web work is deprioritized (1 Dec 2026).
  for (const [pkg, total] of [['a-plain-inherit', 8], ['d-inherited-service-unprovided', 15]]) {
    const web = webFindings(`felix-inherit-entries/${pkg}`);
    const cli = scan(path.join(ROOT, 'fixtures', 'felix-inherit-entries', pkg), { javaSafe: true }).findings;
    assert.equal(web.length, 0, `web: no findings on ${pkg}`);
    assert.equal(cli.length, total, `CLI: ${total} findings on ${pkg}`);
  }
});

test('felix validity gap (web): Felix validity attributes are CLI-only', () => {
  // The ds / componentAbstract validity gate and the
  // activate / deactivate / modified lifecycle names
  // are CLI-only like the rest of DS registration: the
  // web analyzer does not register DS components, so
  // on the Java-only packages it reports nothing,
  // while the CLI unregisters the ds = false component
  // (c-ds-false, 15 findings, no Provider entry) and
  // treats the named lifecycle methods as
  // framework-invoked (e-lifecycle-names, 7 findings).
  // Pinned, not ported — web work is deprioritized
  // (1 Dec 2026).
  for (const [pkg, total] of [['c-ds-false', 15], ['e-lifecycle-names', 7]]) {
    const web = webFindings(`felix-validity-entries/${pkg}`);
    const cli = scan(path.join(ROOT, 'fixtures', 'felix-validity-entries', pkg), { javaSafe: true }).findings;
    assert.equal(web.length, 0, `web: no findings on ${pkg}`);
    assert.equal(cli.length, total, `CLI: ${total} findings on ${pkg}`);
  }
});

test('spring autoconfig gap (web): AutoConfiguration.imports registration is CLI-only', () => {
  // The shipped-imports registration is CLI-only like the
  // rest of build-file reading: the web analyzer does not
  // register auto-configurations, so on the Java-only
  // packages it reports nothing, while the CLI registers
  // the named class (b-imports-no-build, 6 findings) and
  // keeps the annotation-only class a stereotype KEEP
  // (a-autoconfig-no-file, 7 findings, no entry). Pinned,
  // not ported — web work is deprioritized (1 Dec 2026).
  for (const [pkg, total] of [['b-imports-no-build', 6], ['a-autoconfig-no-file', 7]]) {
    const web = webFindings(`spring-autoconfig-entries/${pkg}`);
    const cli = scan(path.join(ROOT, 'fixtures', 'spring-autoconfig-entries', pkg), { javaSafe: true }).findings;
    assert.equal(web.length, 0, `web: no findings on ${pkg}`);
    assert.equal(cli.length, total, `CLI: ${total} findings on ${pkg}`);
  }
});

test('spring factories gap (web): spring.factories registration is CLI-only', () => {
  // The shipped-factories registration is CLI-only like
  // the rest of build-file reading: the web analyzer does
  // not register factories classes, so on the Java-only
  // packages it reports nothing, while the CLI registers
  // the named class (b-no-build, 4 findings) and keeps
  // the legacy-key class unregistered (o-legacy-key, 9
  // findings, no entry). Pinned, not ported — web work
  // is deprioritized (1 Dec 2026).
  for (const [pkg, total] of [['b-no-build', 4], ['o-legacy-key', 9]]) {
    const web = webFindings(`spring-factories-entries/${pkg}`);
    const cli = scan(path.join(ROOT, 'fixtures', 'spring-factories-entries', pkg), { javaSafe: true }).findings;
    assert.equal(web.length, 0, `web: no findings on ${pkg}`);
    assert.equal(cli.length, total, `CLI: ${total} findings on ${pkg}`);
  }
});

test('spring replacements gap (web): AutoConfiguration.replacements registration is CLI-only', () => {
  // The shipped-replacements registration is CLI-only
  // like the rest of build-file reading: the web analyzer
  // does not register replacement classes, so on the
  // Java-only packages it reports nothing, while the CLI
  // registers the replacement class (b-no-build, 6
  // findings) and keeps the no-file class a stereotype
  // KEEP (a-no-file, 7 findings, no entry). Pinned, not
  // ported — web work is deprioritized (1 Dec 2026).
  for (const [pkg, total] of [['b-no-build', 6], ['a-no-file', 7]]) {
    const web = webFindings(`spring-replacements-entries/${pkg}`);
    const cli = scan(path.join(ROOT, 'fixtures', 'spring-replacements-entries', pkg), { javaSafe: true }).findings;
    assert.equal(web.length, 0, `web: no findings on ${pkg}`);
    assert.equal(cli.length, total, `CLI: ${total} findings on ${pkg}`);
  }
});

test('spring imports gap (web): generic META-INF/spring/*.imports registration is CLI-only', () => {
  // The generic ImportCandidates registration is CLI-only
  // like the rest of build-file reading: the web analyzer
  // does not register import candidates, so on the
  // Java-only packages it reports nothing, while the CLI
  // registers the class named by a custom-annotation
  // imports file (b-custom-no-build, 6 findings) and keeps
  // the dead EnableAutoConfiguration name unregistered
  // (x-enable-autoconfig-name, 7 findings, no entry).
  // Pinned, not ported — web work is deprioritized
  // (1 Dec 2026).
  for (const [pkg, total] of [['b-custom-no-build', 6], ['x-enable-autoconfig-name', 7]]) {
    const web = webFindings(`spring-imports-entries/${pkg}`);
    const cli = scan(path.join(ROOT, 'fixtures', 'spring-imports-entries', pkg), { javaSafe: true }).findings;
    assert.equal(web.length, 0, `web: no findings on ${pkg}`);
    assert.equal(cli.length, total, `CLI: ${total} findings on ${pkg}`);
  }
});

test('spring aot/handlers gap (web): aot.factories and spring.handlers registration is CLI-only', () => {
  // The shipped-registry registration is CLI-only like
  // the rest of build-file reading: the web analyzer does
  // not register AOT factories or namespace handler
  // classes, so on the Java-only packages it reports
  // nothing, while the CLI registers the named class
  // (b-aot-no-build, 4 findings; x-handlers-no-build, 5)
  // and keeps the unescaped-colon handlers line
  // unregistered (am-handlers-unescaped-colon, 10
  // findings, no entry). Pinned, not ported — web work
  // is deprioritized (1 Dec 2026).
  for (const [pkg, total] of [['b-aot-no-build', 4], ['x-handlers-no-build', 5], ['am-handlers-unescaped-colon', 10]]) {
    const web = webFindings(`spring-aot-handlers-entries/${pkg}`);
    const cli = scan(path.join(ROOT, 'fixtures', 'spring-aot-handlers-entries', pkg), { javaSafe: true }).findings;
    assert.equal(web.length, 0, `web: no findings on ${pkg}`);
    assert.equal(cli.length, total, `CLI: ${total} findings on ${pkg}`);
  }
});

test('native-image gap (web): reflect/proxy/jni/serialization/resource/reachability/properties/preserve/argfile/command-line registration is CLI-only', () => {
  // The shipped-metadata registration is CLI-only like
  // the rest of build-file reading: the web analyzer does
  // not register native-image classes, so on the Java-only
  // packages it reports nothing, while the CLI registers
  // the named class (b-reflect-no-build, 4 findings;
  // y-proxy-object, 3; ae-reachability-no-build, the
  // unified reachability-metadata.json, 4; az-jni-no-build,
  // the legacy jni-config.json, 4; bm-serialization-no-build,
  // the legacy serialization-config.json, 6;
  // bw-resource-no-build, the legacy
  // resource-config.json bundle classNames, 6;
  // cp-properties-init-build-time, the
  // native-image.properties Args registration, 6;
  // dp-maven-preserve-package, the -H:Preserve buildArgs
  // registration, 9; ei-maven-buildarg-bare, the bare
  // main-class buildArgs registration, 6;
  // fb-maven-argfile-init, the @argument-file expansion,
  // 6; gc-workflow-bare, the bare native-image command
  // line in a workflow step, 6) and keeps the
  // malformed config unregistered (w-reflect-malformed,
  // 9 findings, no entry). Pinned, not ported — web work
  // is deprioritized (1 Dec 2026).
  for (const [pkg, total] of [['b-reflect-no-build', 4], ['y-proxy-object', 3], ['w-reflect-malformed', 9], ['ae-reachability-no-build', 4], ['az-jni-no-build', 4], ['bm-serialization-no-build', 6], ['bw-resource-no-build', 6], ['cp-properties-init-build-time', 6], ['dp-maven-preserve-package', 9], ['ei-maven-buildarg-bare', 6], ['fb-maven-argfile-init', 6], ['gc-workflow-bare', 6]]) {
    const web = webFindings(`native-image-entries/${pkg}`);
    const cli = scan(path.join(ROOT, 'fixtures', 'native-image-entries', pkg), { javaSafe: true }).findings;
    assert.equal(web.length, 0, `web: no findings on ${pkg}`);
    assert.equal(cli.length, total, `CLI: ${total} findings on ${pkg}`);
  }
});

// --- Batch 126: Kotlin is CLI-only (pinned, not ported) --------------
//
// The CLI parses Kotlin with a vendored tree-sitter grammar; the web
// analyzer has no Kotlin parser and treats .kt files as opaque, so
// it reports nothing on them (fail-open, never a false SAFE). The
// divergence is pinned here, not ported — web work is deprioritized
// (1 Dec 2026). The CLI numbers are the batch-126 fixture totals.

test('batch126: web analyzer does not parse Kotlin (pinned divergence)', () => {
  const web = webFindings('kotlin-basic/a-kotlin-app');
  assert.equal(web.length, 0, 'web: no findings on Kotlin sources (no Kotlin parser)');
  const cli = scan(path.join(ROOT, 'fixtures', 'kotlin-basic', 'a-kotlin-app'), { kotlinSafe: true, javaSafe: true }).findings;
  assert.equal(cli.length, 63, 'CLI: 63 findings on the Kotlin fixture package (batch 133: utilUsed cascades behind the dead callUtil)');
  assert.equal(cli.filter((f) => f.grade === 'SAFE').length, 27, 'CLI: 27 SAFE with --kotlin-safe');
});
