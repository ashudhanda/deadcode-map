'use strict';

/**
 * Batch 69: workspace self-ref subpath imports resolve through the
 * package.json `exports` map to the authoring source under src/
 * (graph.js resolveWorkspaceSelfRef + exportsMapCoversSubpath). A v2
 * Ember addon (RFC 507: src/ authoring, exports map pointing at
 * dist/ build output) and a plain library share the shape: consumers
 * import `my-addon-v2/components/badge`, dist/ is skipped from scans
 * and absent in a fresh checkout, so the resolvable target is
 * src/components/badge.js. Flat `<pkg>/<subpath>` still wins over
 * src/; a package with no `exports` map gets no src/ fallback at
 * all — the map is the authority that the subpath is public, never
 * a directory-name guess.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');
const { exportsMapCoversSubpath } = require('../src/graph');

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

test('workspace-exports-subpath: exportsMapCoversSubpath matches exact and wildcard subpath keys only (batch 69)', () => {
  // The v2 addon blueprint shape: a catch-all wildcard covers every subpath.
  const blueprint = { '.': './dist/index.js', './*': './dist/*.js', './addon-main.js': './addon-main.cjs' };
  assert.equal(exportsMapCoversSubpath(blueprint, 'components/badge'), true, './* covers any subpath');
  assert.equal(exportsMapCoversSubpath(blueprint, 'utils/format-date'), true, './* covers nested subpaths');
  assert.equal(exportsMapCoversSubpath(blueprint, 'addon-main.js'), true, 'exact key matches');
  // An exact key covers only that subpath — nothing else.
  const exact = { '.': './dist/index.js', './utils/format-date': './dist/utils/format-date.js' };
  assert.equal(exportsMapCoversSubpath(exact, 'utils/format-date'), true, 'exact key matches its subpath');
  assert.equal(exportsMapCoversSubpath(exact, 'utils/other'), false, 'exact key does not cover siblings');
  assert.equal(exportsMapCoversSubpath(exact, 'components/badge'), false, 'exact key does not cover other dirs');
  // A scoped wildcard covers its own prefix only.
  const scoped = { './features/*': './dist/features/*.js' };
  assert.equal(exportsMapCoversSubpath(scoped, 'features/foo'), true, 'scoped wildcard covers its prefix');
  assert.equal(exportsMapCoversSubpath(scoped, 'other/foo'), false, 'scoped wildcard does not cover other prefixes');
  assert.equal(exportsMapCoversSubpath(scoped, 'features'), false, 'scoped wildcard needs the remainder');
  // A wildcard with a suffix matches Node-exactly: the import must end with it.
  const suffixed = { './features/*.js': './dist/features/*.js' };
  assert.equal(exportsMapCoversSubpath(suffixed, 'features/foo.js'), true, 'suffixed wildcard matches the extension');
  assert.equal(exportsMapCoversSubpath(suffixed, 'features/foo'), false, 'suffixed wildcard does not match an extensionless import');
  // Condition names are not subpaths — a conditional-only map covers nothing.
  assert.equal(exportsMapCoversSubpath({ import: './dist/index.mjs', require: './dist/index.cjs' }, 'components/badge'), false,
    'condition keys are not subpath keys');
  // But a subpath map nested under a condition object still counts.
  assert.equal(exportsMapCoversSubpath({ node: { '.': './dist/index.js', './utils/*': './dist/utils/*.js' } }, 'utils/x'), true,
    'subpath keys nested under a condition object count');
  assert.equal(exportsMapCoversSubpath({ node: { '.': './dist/index.js', './utils/*': './dist/utils/*.js' } }, 'other/x'), false,
    'nested map still scopes to its own prefix');
  // A string or array exports value names no subpath.
  assert.equal(exportsMapCoversSubpath('./dist/index.js', 'components/badge'), false, 'string exports covers nothing');
  assert.equal(exportsMapCoversSubpath(['./dist/index.js'], 'components/badge'), false, 'array exports covers nothing');
  assert.equal(exportsMapCoversSubpath(null, 'components/badge'), false, 'no exports map covers nothing');
  assert.equal(exportsMapCoversSubpath(undefined, 'components/badge'), false, 'undefined exports covers nothing');
  // Node-exact: a key naming the extension does not cover the extensionless import.
  assert.equal(exportsMapCoversSubpath({ './components/badge.js': './dist/components/badge.js' }, 'components/badge'), false,
    'a .js key does not cover the extensionless import (Node would reject it)');
  assert.equal(exportsMapCoversSubpath({ './components/badge.js': './dist/components/badge.js' }, 'components/badge.js'), true,
    'a .js key covers the matching .js import');
});

test('workspace-exports-subpath: subpath imports resolve to src/, dead code still surfaces (batch 69)', () => {
  const f = findingsFor('workspace-exports-subpath');
  assert.equal(f.length, 45, 'fixture reports 45 findings (47 at batch 69; batch 70 credits the 2 barrel constructors)');
  assert.equal(f.filter((x) => x.grade === 'SAFE').length, 1, '1 SAFE finding (the no-exports control file)');
  assert.equal(f.filter((x) => x.grade === 'REVIEW').length, 41, '41 REVIEW findings (43 at batch 69; batch 70 credits the 2 barrel constructors)');
  assert.equal(f.filter((x) => x.grade === 'KEEP').length, 3, '3 KEEP findings (the test-app Ember files)');
  // The subpath imports resolve: the live modules gain an importer
  // from the test-app route and lose their "no importers" file
  // finding and the imported symbol's finding. Before the fix all six
  // read as unimported (file REVIEW + symbol REVIEW), exactly like
  // the planted dead modules.
  // (The loop pairs each package's directory name — what finding
  // paths use — with its package name — what the import specifier
  // uses. The directories stayed my-addon/ and plain-addon/; only
  // the package.json `name` fields carry the -v2 suffix, so the two
  // fixtures' `my-addon` packages no longer collide in the
  // workspace-package index.)
  for (const [dir, pkg] of [['my-addon', 'my-addon-v2'], ['plain-addon', 'plain-addon']]) {
    assert.equal(byCategory(f, `${dir}/src/components/badge.js`, 'file'), undefined, `${pkg} badge.js is imported — no file finding`);
    assert.equal(bySymbol(f, `${dir}/src/components/badge.js`, 'Badge'), undefined, `${pkg} Badge is imported — no finding`);
    assert.equal(byCategory(f, `${dir}/src/utils/format-date.js`, 'file'), undefined, `${pkg} format-date.js is imported — no file finding`);
    assert.equal(bySymbol(f, `${dir}/src/utils/format-date.js`, 'formatDate'), undefined, `${pkg} formatDate is imported — no finding`);
    assert.equal(byCategory(f, `${dir}/src/services/cart.js`, 'file'), undefined, `${pkg} cart.js is imported — no file finding`);
    assert.equal(bySymbol(f, `${dir}/src/services/cart.js`, 'CartService'), undefined, `${pkg} CartService is imported — no finding`);
    // The constructor call through the now-resolved import is credited
    // too: `new Badge(3)` / `new CartService()` in the route count.
    assert.equal(bySymbol(f, `${dir}/src/components/badge.js`, 'constructor'), undefined, `${pkg} Badge constructor is called — no finding`);
    assert.equal(bySymbol(f, `${dir}/src/services/cart.js`, 'constructor'), undefined, `${pkg} CartService constructor is called — no finding`);
    // Unimported helpers inside the live files still surface (REVIEW —
    // the library floor keeps exported public API out of SAFE).
    assert.equal(bySymbol(f, `${dir}/src/components/badge.js`, 'liveBadgeHelper').grade, 'REVIEW', `${pkg} liveBadgeHelper is exported but never imported — REVIEW`);
    assert.equal(bySymbol(f, `${dir}/src/utils/format-date.js`, 'deadFormatHelper').grade, 'REVIEW', `${pkg} deadFormatHelper stays REVIEW`);
    assert.equal(bySymbol(f, `${dir}/src/services/cart.js`, 'deadCartHelper').grade, 'REVIEW', `${pkg} deadCartHelper stays REVIEW`);
    // Planted dead modules are unchanged by the fix (library floor).
    assert.equal(byCategory(f, `${dir}/src/components/dead-widget.js`, 'file').grade, 'REVIEW', `${pkg} dead-widget.js stays REVIEW`);
    assert.equal(bySymbol(f, `${dir}/src/components/dead-widget.js`, 'DeadWidget').grade, 'REVIEW', `${pkg} DeadWidget stays REVIEW`);
    assert.equal(byCategory(f, `${dir}/src/utils/dead-util.js`, 'file').grade, 'REVIEW', `${pkg} dead-util.js stays REVIEW`);
    assert.equal(bySymbol(f, `${dir}/src/utils/dead-util.js`, 'deadUtil').grade, 'REVIEW', `${pkg} deadUtil stays REVIEW`);
  }
  // The bare-name re-export variant is untouched by this batch: its
  // src/index.js still resolves the bare import, and its modules grade
  // exactly as they did at batch-67 HEAD (13 findings).
  assert.equal(byCategory(f, 'my-addon2/src/index.js', 'file'), undefined, 'my-addon2-v2 src/index.js is imported by bare name — no file finding');
  assert.equal(bySymbol(f, 'my-addon2/src/components/badge.js', 'Badge'), undefined, 'my-addon2-v2 Badge is imported via the barrel — no finding');
  // Batch 70 closes the pinned gap below: the constructor call
  // through the barrel re-export (`new Badge2(1)`) now credits the
  // constructor (graph.js creditCtorThrough), so it has no finding.
  // The old pinned assertion (constructor REVIEW) is replaced, not
  // deleted — the gap it pinned is the batch-70 fix.
  assert.equal(bySymbol(f, 'my-addon2/src/components/badge.js', 'constructor'), undefined, 'my-addon2-v2 Badge constructor is called via the barrel — no finding (batch 70)');
  assert.equal(bySymbol(f, 'my-addon2/src/services/cart.js', 'constructor'), undefined, 'my-addon2-v2 CartService constructor is called via the barrel — no finding (batch 70)');
  assert.equal(bySymbol(f, 'my-addon2/src/utils/format-date.js', 'deadFormatHelper').grade, 'REVIEW', 'my-addon2-v2 deadFormatHelper stays REVIEW');
  // Flat-wins control: the flat file takes the import, the src/ file
  // with the same module path stays unimported.
  assert.equal(byCategory(f, 'flat-pkg/components/badge.js', 'file'), undefined, 'flat badge.js is imported — no file finding');
  assert.equal(bySymbol(f, 'flat-pkg/components/badge.js', 'FlatBadge'), undefined, 'flat FlatBadge is imported — no finding');
  assert.equal(byCategory(f, 'flat-pkg/src/components/badge.js', 'file').grade, 'REVIEW', 'src badge.js stays unimported — flat wins over the src/ fallback');
  assert.equal(bySymbol(f, 'flat-pkg/src/components/badge.js', 'SrcBadge').grade, 'REVIEW', 'src SrcBadge stays REVIEW');
  // No-exports control: the import cannot resolve without an exports
  // map, so the file grades SAFE — the sharpest proof the fallback
  // did not fire. (Its exported symbol grades REVIEW by the standard
  // exported-but-never-imported rule, not by any resolution.)
  assert.equal(byCategory(f, 'noexports-pkg/src/utils/helper.js', 'file').grade, 'SAFE', 'no-exports helper.js stays unimported — file SAFE');
  assert.equal(bySymbol(f, 'noexports-pkg/src/utils/helper.js', 'helper').grade, 'REVIEW', 'no-exports helper symbol is exported but never imported — REVIEW');
  // The consuming app's own files are KEEP via the Ember pack, as before.
  assert.equal(bySymbol(f, 'test-app/app/router.js', 'Router').grade, 'KEEP', 'test-app router stays KEEP (Ember pack)');
  assert.equal(bySymbol(f, 'test-app/app/routes/index.js', 'IndexRoute').grade, 'KEEP', 'test-app route stays KEEP (Ember pack)');
});
