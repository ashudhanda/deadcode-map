'use strict';

/**
 * Batch 70: constructor calls through barrel re-exports credit the
 * constructor (graph.js creditCtorThrough). `new Badge2()` where
 * Badge2 is imported from a barrel that re-exports the class
 * (`export { default as Badge } from './badge.js'`) used to leave the
 * constructor REVIEW ("0 in-repo callers") while the direct default
 * import (`new Badge(3)`) credited it — the constructor-call channel
 * only followed the consumer's own import edges, never the barrel's
 * re-export edge. The class itself was already credited (the barrel's
 * default-import edge credits isDefault definitions), so only the
 * constructor finding was wrong.
 *
 * Measured first on hidden_files/ctor-barrel-measure-2026-12-08/:
 * at batch-69 HEAD the aliased, named and default re-export shapes
 * all left the constructor REVIEW; the star re-export shape was
 * already credited (the namespace re-export edge credits every
 * symbol of the target); the planted dead class stayed REVIEW; and
 * namespace-member construction (`new lib.Badge()`) missed too,
 * including without a barrel (`new badgeNs.Badge()` on a direct
 * namespace import). The fix follows the barrel's re-export edges
 * (one hop per edge, chained barrels recurse) and checks the
 * re-exported name is actually a class in the target file, so
 * constructing a re-exported plain function never credits a
 * co-located class's constructor.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');

function findingsFor(dir) {
  return scan(path.join(ROOT, 'fixtures', dir)).findings;
}

function bySymbol(findings, file, symbol) {
  return findings.find((f) => f.file.endsWith(file) && f.symbol === symbol);
}

function byCategory(findings, file, category) {
  return findings.find((f) => f.file.endsWith(file) && f.category === category && !f.symbol);
}

test('ctor-barrel: constructor calls through every barrel shape are credited, dead code still surfaces (batch 70)', () => {
  const f = findingsFor('ctor-barrel');
  assert.equal(f.length, 7, 'fixture reports 7 findings');
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 0, '0 SAFE findings');
  assert.equal(f.filter((x) => x.grade === 'REVIEW').length, 7, '7 REVIEW findings');
  assert.equal(f.filter((x) => x.grade === 'KEEP').length, 0, '0 KEEP findings');

  // Aliased default re-export: `export { default as Badge }`,
  // consumer `import { Badge as Badge2 }`, `new Badge2(1)`.
  // Pinned as a non-regression: in this fixture the constructor is
  // also credited by the pre-existing namespace blanket (ns-direct.js
  // imports badge.js as a namespace), so the sharp proof of the
  // barrel channel is cart / plain / cjsonly below — the probe
  // (hidden_files/ctor-barrel-measure-2026-12-08, consumers dead
  // there so the blanket does not apply) shows badge.js REVIEW
  // before the fix and credited after.
  assert.equal(bySymbol(f, 'lib/badge.js', 'Badge'), undefined, 'Badge is imported via the barrel — no finding');
  assert.equal(bySymbol(f, 'lib/badge.js', 'constructor'), undefined, 'Badge constructor is called via the barrel — no finding');
  // The namespace import in ns-direct.js credits every export of
  // badge.js (the pre-existing namespace blanket credit), so label
  // goes live too — that is the namespace rule, not this batch.
  assert.equal(bySymbol(f, 'lib/badge.js', 'label'), undefined, 'label is live via the namespace import — no finding');
  assert.equal(byCategory(f, 'lib/badge.js', 'file'), undefined, 'badge.js is imported — no file finding');

  // Named re-export: `export { CartService }`, `new Cart2()`.
  // Sharp proof: this constructor is REVIEW without the fix.
  assert.equal(bySymbol(f, 'lib/cart.js', 'CartService'), undefined, 'CartService is imported via the barrel — no finding');
  assert.equal(bySymbol(f, 'lib/cart.js', 'constructor'), undefined, 'CartService constructor is called via the barrel — no finding');
  // The never-called method still surfaces: the fix credits the
  // constructor only, not the class's other methods.
  assert.equal(bySymbol(f, 'lib/cart.js', 'add').grade, 'REVIEW', 'add is never called — still REVIEW');

  // Default re-export: `export { default }`, consumer default
  // import, `new Plain2()`. Sharp proof: REVIEW without the fix.
  assert.equal(bySymbol(f, 'lib/plain.js', 'Plain'), undefined, 'Plain is imported via the barrel default — no finding');
  assert.equal(bySymbol(f, 'lib/plain.js', 'constructor'), undefined, 'Plain constructor is called via the barrel default — no finding');

  // Star re-export: `export * from './star.js'`, `new Star2()`.
  // Already credited before this batch (namespace re-export edge);
  // pinned here so the shape never regresses.
  assert.equal(bySymbol(f, 'lib/star.js', 'Star'), undefined, 'Star is imported via the star re-export — no finding');
  assert.equal(bySymbol(f, 'lib/star.js', 'constructor'), undefined, 'Star constructor is called via the star re-export — no finding');

  // Named class re-export alongside a function re-export in the same
  // barrel: `export { Other }`, `new Other2()` credits the class.
  // Pinned as a non-regression (the namespace blanket in ns-direct.js
  // also credits it in this fixture; the probe isolates the barrel
  // channel for this shape).
  assert.equal(bySymbol(f, 'lib/mixed.js', 'Other'), undefined, 'Other is imported via the barrel — no finding');
  assert.equal(bySymbol(f, 'lib/mixed.js', 'constructor'), undefined, 'Other constructor is called via the barrel — no finding');

  // Namespace-member construction through the barrel:
  // `import * as lib`, `new lib.Badge(5)` / `new lib.Star()`.
  // (The same shape without a barrel — `new badgeNs.Badge(7)` in
  // ns-direct.js — is covered by the same branch.)
  assert.equal(bySymbol(f, 'lib/badge.js', 'constructor'), undefined, 'Badge constructor is called as a namespace member too — no finding');

  // CommonJS through the barrel: `const { CjsOnly } = require(...)`,
  // `new CjsOnly()` in cjs-only.js. The require edge carries the
  // same named-import shape, so the same follow-through applies —
  // and this class is constructed ONLY this way, so it is sharp
  // proof: its constructor is REVIEW without the fix.
  assert.equal(bySymbol(f, 'lib/cjsonly.js', 'CjsOnly'), undefined, 'CjsOnly is imported via the CJS require — no finding');
  assert.equal(bySymbol(f, 'lib/cjsonly.js', 'constructor'), undefined, 'CjsOnly constructor is called via the CJS require — no finding');

  // Planted dead class: re-exported by the barrel but never
  // constructed. Its constructor must stay REVIEW — the fix must
  // not hide genuinely dead constructors. (The class itself has no
  // finding: the barrel's re-export edge credits the default
  // export, as it does for every live class here.)
  assert.equal(bySymbol(f, 'lib/dead.js', 'Dead'), undefined, 'Dead is re-exported by the barrel — no class finding');
  assert.equal(bySymbol(f, 'lib/dead.js', 'constructor').grade, 'REVIEW', 'Dead constructor is never called — still REVIEW');

  // Precision negative: mixed2.js exports a function AND a class;
  // the barrel re-exports ONLY the function as Widget2 and the
  // consumer constructs ONLY Widget2. The class's constructor must
  // stay REVIEW — constructing the function must not credit the
  // co-located class (the class check in creditCtorThrough).
  assert.equal(bySymbol(f, 'lib/mixed2.js', 'Other2').grade, 'REVIEW', 'Other2 is exported but never imported — REVIEW, not hidden');
  assert.equal(bySymbol(f, 'lib/mixed2.js', 'constructor').grade, 'REVIEW',
    'Other2 constructor is never called — still REVIEW even though the co-located function is constructed through the barrel');
  assert.equal(bySymbol(f, 'lib/mixed2.js', 'constructor').evidence.callers, 0,
    'Other2 constructor has 0 callers in its evidence — the function construction added none');
});
