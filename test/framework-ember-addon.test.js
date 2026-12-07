'use strict';

/**
 * Batch 65: Ember addon modules — addon/ and addon-test-support/ are
 * an addon's public API, imported by host apps and their tests
 * through the addon namespace, never by in-repo callers.
 *
 * Measured before gating (research 2026-12-07, probe at
 * hidden_files/ember-addon-measure-2026-12-07/, production-shaped
 * addon + plain control + Ember-app control): in the addon every
 * live addon/ module graded file SAFE with its symbols SAFE (12
 * false SAFEs, including the test-support helper and a util imported
 * only by a component); the plain control and the Ember-app control
 * (ember-source dep, stray addon/ dir, no keyword) surfaced SAFE as
 * they should. Knip treats the same surface as production entries
 * (all of addon/ and addon-test-support/,
 * packages/knip/src/plugins/ember/index.ts, `production`), and its
 * addon test is the `ember-addon` keyword in package.json
 * (`isAddon`).
 *
 * The fix is keyword-gated, per package, in two halves that must
 * agree: the file entry rule in src/discover.js
 * (EMBER_ADDON_DIR_PATTERN / EMBER_ADDON_TEST_SUPPORT_PATTERN,
 * emberAddonDirs — the nearest package.json with the keyword) and
 * the symbol keeps in the new frameworks/ember-addon.json pack,
 * gated on a new `requires.packageKeyword` condition
 * (src/rules/frameworks.js packApplies + keyword signal collection
 * in detectFrameworkSignals / buildPackageSignalIndex). The keyword
 * — not the dependency — is what tells an addon from an app: an
 * Ember app declares ember-source too, and a stray addon/ directory
 * inside an app is ordinary code. A dep-only pack was measured and
 * rejected mid-batch: with addon/ in ember.json (dep-gated), the
 * Ember-app control's addon files graded KEEP (the pack keeps the
 * file as well as the symbols), so the keyword distinction existed
 * nowhere in the grades. ember.json keeps only app/ (dep-gated).
 *
 * The fixture `fixtures/framework-ember-addon/` holds the probe's
 * three apps verbatim: an addon package (ember-addon keyword,
 * ember-cli + ember-source devDeps), a plain package with the same
 * layout (no keyword, no deps), and an Ember app with a stray
 * addon/ dir (ember-source dep, no keyword). The genuinely dead
 * addon modules (dead-widget.js, dead-util.js, the dead helper
 * inside the live format-date.js) grade KEEP: the gate cannot tell
 * a live addon module from a dead one, and that hiding cost is the
 * accepted trade-off, recorded in the batch log. The web analyzer
 * has no ember-addon pack — the CLI/web divergence on this fixture
 * is pinned in test/web-batch15.test.js, not ported (web work
 * deprioritized 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scan } = require('../src/index');
const { loadFrameworks, packApplies, detectFrameworkSignals, buildPackageSignalIndex, packageSignalsForFile, activePacksForFile } = require('../src/rules/frameworks');

const ROOT = path.join(__dirname, '..');
const PACKS = loadFrameworks(path.join(ROOT, 'frameworks'));
const EMBER_PACK = PACKS.find((p) => p._file === 'ember.json');
const EMBER_ADDON_PACK = PACKS.find((p) => p._file === 'ember-addon.json');
assert.ok(EMBER_PACK, 'ember.json pack must load');
assert.ok(EMBER_ADDON_PACK, 'ember-addon.json pack must load');

function mkRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-b65-'));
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

// --- Unit: the new packageKeyword requires condition --------------------

test('batch65: ember-addon.json applies only with the ember-addon keyword, never on a dependency alone', () => {
  const noSignal = { deps: new Set(), keywords: new Set(), configFiles: new Set() };
  assert.equal(packApplies(EMBER_ADDON_PACK, noSignal), false);
  assert.equal(packApplies(EMBER_ADDON_PACK, { deps: new Set(['ember-source']), keywords: new Set(), configFiles: new Set() }), false,
    'an ember-source dependency alone is an app, not an addon');
  assert.equal(packApplies(EMBER_ADDON_PACK, { deps: new Set(['ember-cli']), keywords: new Set(), configFiles: new Set() }), false,
    'ember-cli alone is not an addon either — the keyword is the declaration');
  assert.equal(packApplies(EMBER_ADDON_PACK, { deps: new Set(), keywords: new Set(['ember-addon']), configFiles: new Set() }), true,
    'the keyword alone is enough — the pack is keyword-gated, not dep-gated');
  assert.equal(packApplies(EMBER_ADDON_PACK, { deps: new Set(['ember-cli']), keywords: new Set(['ember-addon']), configFiles: new Set() }), true);
  // Signals built before batch 65 carry no keywords set — a missing
  // set is an empty set, never a match.
  assert.equal(packApplies(EMBER_ADDON_PACK, { deps: new Set(['ember-addon']), configFiles: new Set() }), false);
});

test('batch65: packageKeyword accepts a list — any entry matches, a non-string never does', () => {
  const list = { _file: 'list.json', requires: { packageKeyword: ['a', 'b'] } };
  assert.equal(packApplies(list, { deps: new Set(), keywords: new Set(['b']), configFiles: new Set() }), true);
  assert.equal(packApplies(list, { deps: new Set(), keywords: new Set(['c']), configFiles: new Set() }), false);
  const junk = { _file: 'junk.json', requires: { packageKeyword: [42, null] } };
  assert.equal(packApplies(junk, { deps: new Set(), keywords: new Set(['42']), configFiles: new Set() }), true,
    'a list with no string entry is no gate at all, so a typo cannot silently disable a pack');
  // OR semantics with the other conditions: a pack declaring both a
  // dependency and a keyword applies when either one holds.
  const both = { _file: 'both.json', requires: { packageDependency: 'x', packageKeyword: 'y' } };
  assert.equal(packApplies(both, { deps: new Set(['x']), keywords: new Set(), configFiles: new Set() }), true);
  assert.equal(packApplies(both, { deps: new Set(), keywords: new Set(['y']), configFiles: new Set() }), true);
  assert.equal(packApplies(both, { deps: new Set(), keywords: new Set(), configFiles: new Set() }), false);
});

test('batch65: keyword signals are collected repo-wide and per package', () => {
  const dir = mkRepo({
    'apps/addon/package.json': JSON.stringify({ name: 'my-addon', keywords: ['ember-addon'], devDependencies: { 'ember-cli': '^5.0.0' } }),
    'apps/addon/addon/components/widget.js': 'export default class Widget {}\n',
    'apps/plain/package.json': JSON.stringify({ name: 'plain-lib', private: true }),
    'apps/plain/addon/components/widget.js': 'export default class Widget {}\n',
  });
  const discovery = { root: dir, pkg: null, allFiles: [] };
  for (const f of ['apps/addon/package.json', 'apps/plain/package.json']) {
    discovery.allFiles.push(path.join(dir, f));
  }
  const signals = detectFrameworkSignals(discovery);
  assert.ok(signals.keywords.has('ember-addon'), 'repo-wide signals carry the keyword');
  const index = buildPackageSignalIndex(PACKS, discovery);
  const addonSignals = packageSignalsForFile(index, path.join(dir, 'apps/addon/addon/components/widget.js'));
  assert.ok(addonSignals.keywords.has('ember-addon'), 'the addon package carries its own keyword');
  assert.ok(addonSignals.deps.has('ember-cli'), 'the addon package carries its own deps');
  const plainSignals = packageSignalsForFile(index, path.join(dir, 'apps/plain/addon/components/widget.js'));
  assert.equal(plainSignals.keywords.has('ember-addon'), false, 'the sibling plain package must not inherit the keyword');
  assert.ok(activePacksForFile(PACKS, discovery, path.join(dir, 'apps/addon/addon/components/widget.js'), index)
    .some((p) => p._file === 'ember-addon.json'), 'the addon pack applies to the addon file');
  assert.equal(activePacksForFile(PACKS, discovery, path.join(dir, 'apps/plain/addon/components/widget.js'), index)
    .some((p) => p._file === 'ember-addon.json'), false, 'the addon pack must not apply to the plain file');
});

// --- Unit: ember-addon.json entryPatterns --------------------------------

test('batch65: ember-addon.json entryPatterns cover addon/ and addon-test-support/ only', () => {
  const patterns = (EMBER_ADDON_PACK.entryPatterns || []).map((p) => new RegExp(p));
  const matches = (rel) => patterns.some((re) => re.test(rel));
  for (const rel of [
    'addon/components/my-widget.js', 'addon/services/cart.js', 'addon/helpers/format-date.js',
    'addon/utils/live-util.js', 'addon-test-support/helpers/wait-for.js',
    'addon-test-support/helpers/setup.js', 'apps/web/addon/components/widget.js',
  ]) {
    assert.ok(matches(rel), `${rel} must match an ember-addon.json entryPattern`);
  }
  for (const rel of [
    // app/ is ember.json's surface, not this pack's.
    'app/components/my-widget.js', 'app/routes/index.js',
    // A file merely NAMED addon is not the addon surface.
    'addon.js', 'addon-test-support.js',
  ]) {
    assert.ok(!matches(rel), `${rel} must not match any ember-addon.json entryPattern`);
  }
  // The patterns use the (^|/) segment form shared with routes/ (so a
  // monorepo addon at apps/web/addon/components/widget.js matches); a
  // nested src/addon/ path matches the same way, which is the accepted
  // over-match of that form, not a separate case (batch 59 notes the
  // same for src/app/). It only fires inside keyword packages, where
  // addon/ is the surface by declaration.
  assert.ok(matches('src/addon/widget.js'), 'a nested src/addon/ path matches via the shared segment form');
  assert.ok(matches('lib/addon-test-support/helper.js'), 'a nested addon-test-support/ path matches the same way');
  // ember.json itself must NOT match addon/ — that was the rejected
  // dep-only shape (an Ember app's stray addon/ dir would hide).
  const emberPatterns = (EMBER_PACK.entryPatterns || []).map((p) => new RegExp(p));
  assert.equal(emberPatterns.some((re) => re.test('addon/components/my-widget.js')), false,
    'ember.json must not match addon/ — the addon surface lives in ember-addon.json');
  assert.equal(emberPatterns.some((re) => re.test('addon-test-support/helpers/wait-for.js')), false,
    'ember.json must not match addon-test-support/ either');
});

// --- End to end: the addon fixture ---------------------------------------

const ADDON_EXPECTED_SAFE = new Set([
  'SAFE|file|ember-app-with-addon/addon/components/my-widget.js|',
  'SAFE|class|ember-app-with-addon/addon/components/my-widget.js|MyWidget',
  'SAFE|function|ember-app-with-addon/addon/components/my-widget.js|widgetHelper',
  'SAFE|file|plain-addon/addon/components/my-widget.js|',
  'SAFE|class|plain-addon/addon/components/my-widget.js|MyWidget',
  'SAFE|function|plain-addon/addon/components/my-widget.js|widgetHelper',
  'SAFE|file|plain-addon/addon/utils/dead-util.js|',
  'SAFE|function|plain-addon/addon/utils/dead-util.js|deadUtil',
  'SAFE|file|plain-addon/app/components/my-widget.js|',
]);

const ADDON_EXPECTED_REVIEW = new Set([
  'REVIEW|method|ember-app-with-addon/addon/components/my-widget.js|render',
  'REVIEW|method|plain-addon/addon/components/my-widget.js|render',
]);

const ADDON_EXPECTED_KEEP = new Set([
  // Live addon modules and the planted dead ones inside the gated
  // files all grade KEEP — the gate cannot tell a live addon module
  // from a dead one (the accepted trade-off, recorded in the batch log).
  'KEEP|class|ember-addon/addon/components/dead-widget.js|DeadWidget',
  'KEEP|method|ember-addon/addon/components/dead-widget.js|render',
  'KEEP|function|ember-addon/addon/components/dead-widget.js|deadWidgetHelper',
  'KEEP|class|ember-addon/addon/components/my-widget.js|MyWidget',
  'KEEP|method|ember-addon/addon/components/my-widget.js|constructor',
  'KEEP|method|ember-addon/addon/components/my-widget.js|render',
  'KEEP|function|ember-addon/addon/components/my-widget.js|widgetHelper',
  'KEEP|function|ember-addon/addon/helpers/format-date.js|formatDate',
  'KEEP|function|ember-addon/addon/helpers/format-date.js|deadHelperInLiveFile',
  'KEEP|class|ember-addon/addon/services/cart.js|Cart',
  'KEEP|method|ember-addon/addon/services/cart.js|constructor',
  'KEEP|method|ember-addon/addon/services/cart.js|add',
  'KEEP|variable|ember-addon/addon/services/cart.js|CART_KEY',
  'KEEP|function|ember-addon/addon/utils/dead-util.js|deadUtil',
  'KEEP|function|ember-addon/addon-test-support/helpers/wait-for.js|waitFor',
  // The Ember app's app/ component stays KEEP via ember.json (batch 63).
  'KEEP|class|ember-app-with-addon/app/components/my-widget.js|MyWidget',
  'KEEP|method|ember-app-with-addon/app/components/my-widget.js|render',
]);

test('batch65: an addon keeps its addon/ modules, a plain package and an Ember app surface theirs', () => {
  const findings = scan(path.join(ROOT, 'fixtures', 'framework-ember-addon')).findings;
  const keys = new Set(findings.map(key));
  const expected = new Set([...ADDON_EXPECTED_SAFE, ...ADDON_EXPECTED_REVIEW, ...ADDON_EXPECTED_KEEP]);
  assert.deepEqual(keys, expected, 'no other findings may appear on the addon fixture');
  assert.equal(findings.length, 28, 'the addon fixture carries exactly 28 findings');
  // Every addon KEEP names ember-addon.json and its entry pattern;
  // the app/ KEEP names ember.json instead. (The package directory
  // `ember-app-with-addon` contains the substring 'addon/', so the
  // filter uses the '/addon/' segment, not a bare includes.)
  for (const f of findings.filter((x) => x.grade === 'KEEP' && (x.file.includes('/addon/') || x.file.includes('/addon-test-support/')))) {
    assert.ok(/framework pack ember-addon\.json: matches \(\^|\/\)(addon|addon-test-support)\//.test(f.reason),
      `addon KEEP reason must name ember-addon.json and the entry pattern, got: ${f.reason}`);
  }
  for (const f of findings.filter((x) => x.grade === 'KEEP' && x.file.includes('ember-app-with-addon/app/'))) {
    assert.ok(/framework pack ember\.json: matches/.test(f.reason),
      `app/ KEEP reason must name ember.json, got: ${f.reason}`);
  }
  // No addon file in the addon package gets a file finding — the
  // keyword gate makes it an entry. The plain and Ember-app addon
  // files do get one (SAFE).
  for (const f of findings.filter((x) => x.category === 'file')) {
    assert.ok(!f.file.startsWith('ember-addon/addon'),
      `an addon file in the addon package must never get a file finding, got: ${f.file}`);
    assert.ok(!f.file.startsWith('ember-addon/addon-test-support'),
      `an addon-test-support file must never get a file finding, got: ${f.file}`);
  }
  // live-util.js is live: it is imported by my-widget.js, which is
  // an entry, so it seeds reachability — no finding at all.
  assert.equal(findings.find((f) => f.symbol === 'liveUtil'), undefined, 'liveUtil imported by the entry component stays live');
  // The app/ re-export files define no local symbol and are entries
  // (batch 63) — no finding at all.
  assert.equal(findings.find((f) => f.file.endsWith('ember-addon/app/components/my-widget.js')), undefined,
    'the addon app/ re-export has no finding');
  assert.equal(findings.find((f) => f.file.endsWith('ember-addon/app/services/cart.js')), undefined,
    'the addon app/ service re-export has no finding');
});

test('batch65: an addon next to a plain lib gates addon/ per package, a stray addon/ dir in an app stays ordinary', () => {
  const dir = mkRepo({
    'apps/addon/package.json': JSON.stringify({ name: 'my-addon', keywords: ['ember-addon'], devDependencies: { 'ember-cli': '^5.0.0' } }),
    'apps/addon/addon/components/widget.js': 'export default class Widget {}\nexport function widgetHelper() { return 1; }\n',
    'apps/addon/addon-test-support/helpers/wait-for.js': 'export async function waitFor(fn) { return fn(); }\n',
    'apps/addon/addon/utils/dead-util.js': 'export function deadUtil() { return 2; }\n',
    'apps/app/package.json': JSON.stringify({ name: 'my-app', private: true, dependencies: { 'ember-source': '^5.0.0' } }),
    'apps/app/addon/components/widget.js': 'export default class Widget {}\nexport function widgetHelper() { return 3; }\n',
    'apps/lib/package.json': JSON.stringify({ name: 'plain-lib', private: true }),
    'apps/lib/addon/components/widget.js': 'export default class Widget {}\n',
  });
  const findings = scan(dir).findings;
  // The addon's own modules stay KEEP (the planted dead util too —
  // the accepted hiding cost).
  for (const symbol of ['Widget', 'widgetHelper', 'waitFor', 'deadUtil']) {
    const f = findings.find((x) => x.symbol === symbol && x.file.includes('apps/addon/'));
    assert.ok(f, `the addon's ${symbol} must have a finding`);
    assert.equal(f.grade, 'KEEP', `the addon's ${symbol} must stay KEEP, got ${f.grade}`);
  }
  assert.equal(findings.find((f) => f.category === 'file' && f.file.includes('apps/addon/addon/')), undefined,
    'no addon file in the addon package may get a file finding');
  assert.equal(findings.find((f) => f.category === 'file' && f.file.includes('apps/addon/addon-test-support/')), undefined,
    'no addon-test-support file in the addon package may get a file finding');
  // The Ember app's stray addon/ dir is ordinary code: the ember-source
  // dep alone must NOT gate it (this is what the dep-only pack shape
  // got wrong, measured mid-batch).
  for (const symbol of ['Widget', 'widgetHelper']) {
    const f = findings.find((x) => x.symbol === symbol && x.file.includes('apps/app/'));
    assert.ok(f, `the Ember app's ${symbol} must have a finding`);
    assert.equal(f.grade, 'SAFE', `the Ember app's stray addon ${symbol} must surface as SAFE, got ${f.grade}`);
  }
  const appFile = findings.find((x) => x.category === 'file' && x.file.endsWith('apps/app/addon/components/widget.js'));
  assert.ok(appFile, 'the Ember app addon file must get a file finding');
  assert.equal(appFile.grade, 'SAFE', 'the sibling addon must not gate the Ember app');
  // The plain lib's addon/ dir is ordinary code too.
  const libWidget = findings.find((x) => x.symbol === 'Widget' && x.file.includes('apps/lib/'));
  assert.ok(libWidget, 'the plain lib Widget must have a finding');
  assert.equal(libWidget.grade, 'SAFE', `the plain lib's Widget must surface as SAFE, got ${libWidget.grade}`);
});
