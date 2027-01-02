'use strict';

/**
 * Plasmo entries: Plasmo generates the extension manifest
 * from file names, so nothing names its entry files — popup /
 * options / newtab / sidepanel / devtools pages (a single
 * file or {name}/index.{ext}), the content script
 * (content.{ext} or every file directly in contents/), the
 * background service worker (background.{ext} or
 * background/index.{ext}), tab pages (tabs/*), sandbox pages
 * (sandbox.{ext} or sandboxes/*), and the messaging handlers
 * (background/messages/*, background/ports/*), in the package
 * root or under src/. Measured first on a 30-package probe:
 * every genuine shape graded false SAFE, identical to a
 * package with no Plasmo signal, and the default export a
 * page mounts plus the content config / CSUI hook exports
 * graded REVIEW even in an index-basename entry file.
 *
 * A package with a plasmo dependency (nested packages
 * included) registers those files as entries, and the exports
 * Plasmo resolves itself — a page / tab / handler default
 * export, a content script's config and CSUI hooks — grade
 * KEEP with callees live. A dead named export or local inside
 * one still flags, and the same names with no Plasmo signal,
 * a file nested deeper inside contents/ or tabs/, and an
 * unimported sibling beside a page index file stay controls.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const { plasmoEntries } = require('../src/discover');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'plasmo-entries');

const PACKAGES = {
  'a-unreferenced': { total: 2, grades: {"SAFE":1,"REVIEW":1}, entries: ["src/index.js"] },
  'b-popup': { total: 1, grades: {"KEEP":1}, entries: ["popup.tsx","src/index.js"] },
  'c-popup-dir': { total: 1, grades: {"KEEP":1}, entries: ["popup/index.tsx","src/index.js"] },
  'd-options': { total: 1, grades: {"KEEP":1}, entries: ["options.tsx","src/index.js"] },
  'e-newtab': { total: 1, grades: {"KEEP":1}, entries: ["newtab.tsx","src/index.js"] },
  'f-sidepanel': { total: 1, grades: {"KEEP":1}, entries: ["sidepanel/index.tsx","src/index.js"] },
  'g-devtools': { total: 1, grades: {"KEEP":1}, entries: ["devtools.tsx","src/index.js"] },
  'h-content': { total: 1, grades: {"KEEP":1}, entries: ["content.ts","src/index.js"] },
  'i-content-ui': { total: 3, grades: {"KEEP":3}, entries: ["content.tsx","src/index.js"] },
  'j-contents': { total: 1, grades: {"KEEP":1}, entries: ["contents/site-one.ts","src/index.js"] },
  'k-contents-ui': { total: 3, grades: {"KEEP":3}, entries: ["contents/overlay.tsx","src/index.js"] },
  'l-background': { total: 0, grades: {}, entries: ["background.ts","src/index.js"] },
  'm-background-dir': { total: 0, grades: {}, entries: ["background/index.ts","src/index.js"] },
  'n-message-handler': { total: 1, grades: {"KEEP":1}, entries: ["background/index.ts","background/messages/ping.ts","src/index.js"] },
  'o-port-handler': { total: 1, grades: {"KEEP":1}, entries: ["background/index.ts","background/ports/chat.ts","src/index.js"] },
  'p-tab-page': { total: 1, grades: {"KEEP":1}, entries: ["src/index.js","tabs/welcome.tsx"] },
  'q-sandbox': { total: 0, grades: {}, entries: ["sandbox.ts","src/index.js"] },
  'r-sandboxes': { total: 0, grades: {}, entries: ["sandboxes/frame.ts","src/index.js"] },
  's-src-popup': { total: 1, grades: {"KEEP":1}, entries: ["src/index.js","src/popup.tsx"] },
  't-src-contents': { total: 2, grades: {"KEEP":2}, entries: ["src/background/messages/ping.ts","src/contents/site.ts","src/index.js"] },
  'u-no-plasmo-control': { total: 4, grades: {"REVIEW":2,"SAFE":2}, entries: ["src/index.js"] },
  'v-nested-package': { total: 1, grades: {"KEEP":1}, entries: ["app/popup.tsx","src/index.js"] },
  'w-contents-deep': { total: 4, grades: {"SAFE":2,"REVIEW":2}, entries: ["src/index.js"] },
  'x-popup-sibling': { total: 3, grades: {"SAFE":1,"REVIEW":1,"KEEP":1}, entries: ["popup/index.tsx","src/index.js"] },
  'y-dead-in-popup': { total: 3, grades: {"KEEP":1,"REVIEW":1,"SAFE":1}, entries: ["popup.tsx","src/index.js"] },
  'z-tab-deep': { total: 4, grades: {"REVIEW":2,"SAFE":2}, entries: ["src/index.js"] },
  'za-vue-popup': { total: 0, grades: {}, entries: ["popup.vue","src/index.js"] },
  'zb-svelte-popup': { total: 0, grades: {}, entries: ["popup.svelte","src/index.js"] },
  'zc-message-no-messaging-dep': { total: 1, grades: {"KEEP":1}, entries: ["background/messages/ping.ts","src/index.js"] },
  'zd-options-js': { total: 1, grades: {"KEEP":1}, entries: ["options.js","src/index.js"] },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`plasmo-entries ${pkg}: Plasmo-loaded files are entries`, () => {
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

test('plasmo-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});

test('plasmo-entries: reader labels what it registers', () => {
  const dir = path.join(FIXTURE, 'b-popup');
  const popup = path.join(dir, 'popup.tsx');
  const found = plasmoEntries(dir, [popup]);
  assert.equal(found.entries.get(popup), 'Plasmo popup page (popup.tsx)');
  assert.equal(found.plasmoFiles.get(popup), 'page');
});
