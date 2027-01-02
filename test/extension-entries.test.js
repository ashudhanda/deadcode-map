'use strict';

/**
 * Browser-extension entries: manifest.json is an extension's
 * only entry declaration — the browser loads the service
 * worker, background and content scripts it names, and the
 * popup / options / side-panel / devtools / sandbox pages it
 * names load their scripts through <script src>, so nothing
 * imports them. Measured first on a 23-package probe: every
 * genuine shape graded REVIEW only through the generic string
 * mention, identical to a description, an icons value and a
 * PWA web-app manifest naming the same path, and an extension
 * with no package.json got an empty entries list.
 *
 * A manifest.json gated on manifest_version 2 or 3 registers
 * its JS files and the scripts its HTML pages load as plain
 * entries, relative to the manifest directory, nested
 * manifests included: those files run top-level, so a dead
 * export or local inside one still flags, and a helper only
 * a dead export uses still cascades. A page script also
 * keeps its string mention from the page, so it grades one
 * REVIEW; a manifest-named script has no mention (graph.js
 * suppresses an extension manifest, content-gated on
 * manifest_version, in the string-mention index), so its
 * export and the helper cascade grade two. A PWA manifest
 * carries no manifest_version: it registers nothing and is
 * not suppressed, so its mention stays REVIEW. Description
 * and icons strings in an extension manifest load nothing
 * and grade like the unreferenced control, as does a
 * web_accessible_resources glob.
 *
 * Programmatic injection is the same family:
 * chrome.scripting.executeScript({ files: [...] }) and
 * chrome.tabs.executeScript(tab, { file: '...' }), and their
 * browser.* spellings, inject the named files; a
 * chrome.runtime.getURL(...) alone only builds a URL and
 * stays a mention, and a commented-out call registers
 * nothing.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const {
  extensionManifestEntries, extensionScriptEntries,
} = require('../src/discover');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'extension-entries');

const CONTROL = { total: 4, grades: { REVIEW: 2, SAFE: 2 } };
const MENTION = { total: 2, grades: { REVIEW: 2 } };
// A manifest-named script: export REVIEW + helper cascade.
const SCRIPT = { total: 2, grades: { REVIEW: 2 } };
// A page-loaded or injected script: its name is also a string
// mention, so only the export grades.
const PAGE = { total: 1, grades: { REVIEW: 1 } };
const ENT = ['src/index.js', 'src/plugin.js'];

const PACKAGES = {
  'a-unreferenced': { ...CONTROL, entries: ['src/index.js'] },
  'b-service-worker': { ...SCRIPT, entries: ENT },
  'c-background-scripts': { ...SCRIPT, entries: ENT },
  'd-background-page': { ...PAGE, entries: ENT },
  'e-content-scripts': { ...SCRIPT, entries: ENT },
  'f-action-popup': { ...PAGE, entries: ENT },
  'g-options-page': { ...PAGE, entries: ENT },
  'h-side-panel': { ...PAGE, entries: ENT },
  'i-sidebar-action': { ...PAGE, entries: ENT },
  'j-devtools-page': { ...PAGE, entries: ENT },
  'k-sandbox-pages': { ...PAGE, entries: ENT },
  'l-chrome-url-overrides': { ...PAGE, entries: ENT },
  'm-browser-action-mv2': { ...PAGE, entries: ENT },
  'n-web-accessible-mv3': { ...SCRIPT, entries: ENT },
  'o-web-accessible-mv2': { ...SCRIPT, entries: ENT },
  'p-nested-manifest': {
    ...SCRIPT, entries: ['app/src/plugin.js', 'src/index.js'],
  },
  'q-description-control': { ...CONTROL, entries: ['src/index.js'] },
  'r-pwa-manifest-control': { ...MENTION, entries: ['src/index.js'] },
  's-icons-control': { ...CONTROL, entries: ['src/index.js'] },
  't-service-worker-ts': {
    ...SCRIPT, entries: ['src/index.js', 'src/plugin.ts'],
  },
  'u-execute-script-files': { ...PAGE, entries: ENT },
  'v-geturl-control': { ...MENTION, entries: ['src/index.js'] },
  'w-no-package-json': {
    total: 3, grades: { REVIEW: 3 },
    entries: ['src/content.js', 'src/plugin.js'],
  },
  'x-page-action-mv2': { ...PAGE, entries: ENT },
  'y-options-ui': { ...PAGE, entries: ENT },
  'z-leading-slash-extensionless': { ...SCRIPT, entries: ENT },
  'za-web-accessible-glob-control': {
    ...CONTROL, entries: ['src/index.js'],
  },
  'zb-dead-local-in-service-worker': {
    total: 3, grades: { REVIEW: 2, SAFE: 1 }, entries: ENT,
  },
  'zc-tabs-execute-script': { ...PAGE, entries: ENT },
  'zd-execute-script-comment-control': {
    ...CONTROL, entries: ['src/index.js'],
  },
  'ze-popup-subdir-scripts': { ...PAGE, entries: ENT },
  'zf-manifest-version-4-control': {
    ...MENTION, entries: ['src/index.js'],
  },
  'zg-browser-execute-script-constant': { ...PAGE, entries: ENT },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`extension-entries ${pkg}: manifest-loaded files are entries`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const entries = [...result.discovery.entries.keys()]
      .map((f) => path.relative(dir, f).split(path.sep).join('/'))
      .sort();
    assert.deepEqual(entries, [...spec.entries].sort(), `${pkg} entries`);
  });
}

test('extension-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});

test('extension-entries: readers label what they register', () => {
  const dir = path.join(FIXTURE, 'b-service-worker');
  const plugin = path.join(dir, 'src/plugin.js');
  const found = extensionManifestEntries(dir, {
    manifest_version: 3,
    background: { service_worker: 'src/plugin.js' },
    description: 'src/plugin.js',
    icons: { 16: 'src/plugin.js' },
  }, [plugin], []);
  assert.deepEqual(
    [...found.values()],
    ['Browser extension service worker (background.service_worker)'],
    'a service worker registers with its label');
  const pwa = extensionManifestEntries(dir, {
    name: 'PWA',
    background: { service_worker: 'src/plugin.js' },
  }, [plugin], []);
  assert.deepEqual(
    [...pwa.keys()], [],
    'a manifest without manifest_version registers nothing');
  const popupDir = path.join(FIXTURE, 'f-action-popup');
  const popupPlugin = path.join(popupDir, 'src/plugin.js');
  const page = extensionManifestEntries(popupDir, {
    manifest_version: 3,
    action: { default_popup: 'popup.html' },
  }, [popupPlugin], [path.join(popupDir, 'popup.html')]);
  assert.deepEqual(
    [...page.values()],
    ['Browser extension page script (action.default_popup)'],
    'a popup page script registers with its label');
  const injected = extensionScriptEntries([dir],
    "chrome.scripting.executeScript({ files: ['src/plugin.js'] });",
    [plugin]);
  assert.deepEqual(
    [...injected.values()],
    ['Browser extension injected script (scripting.executeScript)'],
    'an executeScript file registers with its label');
  const getUrl = extensionScriptEntries([dir],
    "const u = chrome.runtime.getURL('src/plugin.js');",
    [plugin]);
  assert.deepEqual(
    [...getUrl.keys()], [],
    'a getURL alone registers nothing');
});
