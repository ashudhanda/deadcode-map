'use strict';

/**
 * WXT entries: WXT generates the extension manifest from
 * files, so nothing names its entrypoints — every file
 * directly inside the entrypoints directory is one
 * (background, content and {name}.content scripts, popup /
 * options / sidepanel / newtab / history / bookmarks /
 * devtools / sandbox pages, unlisted pages and scripts),
 * as a single file or {name}/index.{ext} one level deep.
 * Measured first on a 36-package probe: every genuine shape
 * graded false SAFE, identical to a package with no WXT
 * signal, and the main() method of a defineBackground /
 * defineContentScript / defineUnlistedScript options object
 * graded REVIEW even in an index-basename entry file.
 *
 * A package with a wxt dependency or a wxt.config.* file
 * (nested packages included) registers its entrypoint files
 * as plain entries — a dead named export or local inside
 * one still flags, and an unimported sibling beside an
 * index file still flags — plus the scripts its HTML
 * entrypoints load, and its auto-discovered local modules.
 * Literal srcDir / entrypointsDir / modulesDir config
 * values move those directories; a commented-out value
 * registers nothing. The main() method grades KEEP as a
 * framework-invoked root. An entrypoints/ directory with
 * no WXT signal, a src/entrypoints/ with no config naming
 * the srcDir, and a deeply nested entrypoint WXT does not
 * discover all stay controls.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const { wxtEntries } = require('../src/discover');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'wxt-entries');

const PACKAGES = {
  'a-unreferenced': { total: 2, grades: {"SAFE": 1, "REVIEW": 1}, entries: ["src/index.js", "wxt.config.ts"] },
  'b-background': { total: 0, grades: {}, entries: ["entrypoints/background.ts", "src/index.js", "wxt.config.ts"] },
  'c-content': { total: 1, grades: {"KEEP": 1}, entries: ["entrypoints/content.ts", "src/index.js", "wxt.config.ts"] },
  'd-named-content': { total: 1, grades: {"KEEP": 1}, entries: ["entrypoints/youtube.content.ts", "src/index.js", "wxt.config.ts"] },
  'e-popup-dir': { total: 0, grades: {}, entries: ["entrypoints/popup/main.ts", "src/index.js", "wxt.config.ts"] },
  'f-popup-file': { total: 0, grades: {}, entries: ["entrypoints/main.ts", "src/index.js", "wxt.config.ts"] },
  'g-options-dir': { total: 0, grades: {}, entries: ["entrypoints/options/main.ts", "src/index.js", "wxt.config.ts"] },
  'h-sidepanel': { total: 0, grades: {}, entries: ["entrypoints/main.ts", "src/index.js", "wxt.config.ts"] },
  'i-named-sidepanel': { total: 0, grades: {}, entries: ["entrypoints/chat.sidepanel/main.ts", "src/index.js", "wxt.config.ts"] },
  'j-newtab': { total: 0, grades: {}, entries: ["entrypoints/main.ts", "src/index.js", "wxt.config.ts"] },
  'k-named-sandbox': { total: 0, grades: {}, entries: ["entrypoints/main.ts", "src/index.js", "wxt.config.ts"] },
  'l-devtools': { total: 0, grades: {}, entries: ["entrypoints/main.ts", "src/index.js", "wxt.config.ts"] },
  'm-unlisted-script': { total: 0, grades: {}, entries: ["entrypoints/injected.ts", "src/index.js", "wxt.config.ts"] },
  'n-unlisted-page': { total: 0, grades: {}, entries: ["entrypoints/main.ts", "src/index.js", "wxt.config.ts"] },
  'o-background-dir': { total: 0, grades: {}, entries: ["entrypoints/background/index.ts", "src/index.js", "wxt.config.ts"] },
  'p-srcdir': { total: 0, grades: {}, entries: ["src/entrypoints/background.ts", "src/index.js", "wxt.config.ts"] },
  'q-custom-dir': { total: 0, grades: {}, entries: ["entries/background.ts", "src/index.js", "wxt.config.ts"] },
  'r-no-wxt-control': { total: 3, grades: {"SAFE": 2, "REVIEW": 1}, entries: ["src/index.js"] },
  's-deep-nested': { total: 1, grades: {"REVIEW": 1}, entries: ["entrypoints/youtube/content/index.ts", "src/index.js", "wxt.config.ts"] },
  't-content-dir': { total: 1, grades: {"KEEP": 1}, entries: ["entrypoints/youtube.content/index.ts", "src/index.js", "wxt.config.ts"] },
  'u-dep-only': { total: 0, grades: {}, entries: ["entrypoints/background.ts", "src/index.js"] },
  'v-config-only': { total: 0, grades: {}, entries: ["entrypoints/background.ts", "src/index.js", "wxt.config.ts"] },
  'w-modules': { total: 0, grades: {}, entries: ["modules/local.ts", "src/index.js", "wxt.config.ts"] },
  'x-history-bookmarks': { total: 0, grades: {}, entries: ["entrypoints/main.ts", "src/index.js", "wxt.config.ts"] },
  'y-jsx-content': { total: 1, grades: {"KEEP": 1}, entries: ["entrypoints/overlay.content.tsx", "src/index.js", "wxt.config.ts"] },
  'z-dead-local': { total: 1, grades: {"SAFE": 1}, entries: ["entrypoints/background.ts", "src/index.js", "wxt.config.ts"] },
  'za-popup-app': { total: 0, grades: {}, entries: ["entrypoints/popup/app.tsx", "src/index.js", "wxt.config.ts"] },
  'zb-popup-file-app': { total: 0, grades: {}, entries: ["entrypoints/popup-app.ts", "src/index.js", "wxt.config.ts"] },
  'zc-named-export': { total: 1, grades: {"REVIEW": 1}, entries: ["entrypoints/background.ts", "src/index.js", "wxt.config.ts"] },
  'zd-background-object-main': { total: 1, grades: {"KEEP": 1}, entries: ["entrypoints/background.ts", "src/index.js", "wxt.config.ts"] },
  'ze-unlisted-object-main': { total: 1, grades: {"KEEP": 1}, entries: ["entrypoints/injected.ts", "src/index.js", "wxt.config.ts"] },
  'zf-nested-package': { total: 0, grades: {}, entries: ["app/entrypoints/background.ts", "src/index.js"] },
  'zg-srcdir-no-config': { total: 3, grades: {"SAFE": 2, "REVIEW": 1}, entries: ["src/index.js"] },
  'zh-bookmarks': { total: 0, grades: {}, entries: ["entrypoints/bookmarks/app.ts", "src/index.js", "wxt.config.ts"] },
  'zi-sandbox-dir': { total: 0, grades: {}, entries: ["entrypoints/frame.sandbox/app.ts", "src/index.js", "wxt.config.ts"] },
  'zj-welcome-dir': { total: 0, grades: {}, entries: ["entrypoints/welcome/app.ts", "src/index.js", "wxt.config.ts"] },
  'zk-helper-in-entrypoints-dir': { total: 0, grades: {}, entries: ["entrypoints/popup/app.ts", "src/index.js", "wxt.config.ts"] },
  'zl-sibling-unimported': { total: 2, grades: {"REVIEW": 2}, entries: ["entrypoints/popup/popup-app.ts", "src/index.js", "wxt.config.ts"] },
  'zm-config-comment-control': { total: 0, grades: {}, entries: ["entrypoints/background.ts", "src/index.js", "wxt.config.ts"] },
  'zn-srcdir-and-custom': { total: 0, grades: {}, entries: ["src/entries/background.ts", "src/index.js", "wxt.config.ts"] },
  'zo-modules-dir-custom': { total: 0, grades: {}, entries: ["src/index.js", "wxt-modules/local.ts", "wxt.config.ts"] },
  'zp-external-script-control': { total: 2, grades: {"SAFE": 1, "REVIEW": 1}, entries: ["src/index.js", "wxt.config.ts"] },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`wxt-entries ${pkg}: WXT-loaded files are entries`, () => {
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

test('wxt-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});

test('wxt-entries: reader labels what it registers', () => {
  const dir = path.join(FIXTURE, 'b-background');
  const background = path.join(dir, 'entrypoints/background.ts');
  const found = wxtEntries(dir, '', [background], []);
  assert.equal(found.entries.get(background),
    'WXT entrypoint (entrypoints/background.ts)');
  assert.ok(found.wxtFiles.has(background));
});
