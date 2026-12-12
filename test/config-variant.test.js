'use strict';

/**
 * Batch 92: variant-after config names (`vitest.config.coverage.ts`,
 * `playwright.config.ci.ts`, `mytool.config.prod.ts`) grade like
 * canonical configs.
 *
 * Measured before this batch (probe at
 * hidden_files/config-variant-measure-2026-12-12/, clean batch-90
 * HEAD): 24 findings, 14 SAFE / 4 REVIEW / 6 KEEP. The identical file
 * graded all-KEEP as `vitest.config.ts` or `vitest.unit.config.ts`
 * (variant before `.config`) but, renamed `vitest.config.coverage.ts`,
 * its exported helper graded SAFE and its plugin `resolveId` REVIEW
 * even when a package.json script named it via `--config`; with no
 * script reference (invoked from CI only) the file itself graded SAFE
 * and its imported util cascaded file+symbol SAFE. A `--fix` would
 * delete a live CI-invoked config and its util. Vitest documents both
 * name shapes as valid project configs; Knip treats plugin config
 * files as entry files and finds non-default locations via script
 * references.
 *
 * The fix is one generic pattern in both places that must agree:
 * ENTRY_PATTERNS in src/discover.js (keeps the file) and CONFIG_FILE
 * in src/confidence.js (keeps its symbols) gain
 * `\.config\.[A-Za-z0-9_-]+\.(?:[jt]sx?|mts|cts|mjs|cjs)$`. Generic on
 * purpose, like `*.config.ts` itself — a known-tool prefix list would
 * leave `mytool.config.prod.ts` and every future tool false-SAFE.
 * Accepted trade-off, same as canonical configs today: a dead
 * local/export inside a variant config is hidden, a genuinely
 * orphaned variant config no longer surfaces, and
 * `src/foo.config.helper.ts` matches too (pinned in the fixture).
 *
 * Fixture `fixtures/config-variant/`: script-referenced variant-after
 * pair, canonical + variant-before controls, a no-script `.mts`
 * variant (CI-only shape), a generic-tool variant, the
 * `foo.config.helper.ts` trade-off pin, and near-miss controls with
 * no `.config.` segment (`config-helper.ts`, `myconfig.prod.ts`) plus
 * a planted dead module. Exact set: 25 findings, 6 SAFE / 0 REVIEW /
 * 19 KEEP. Probe after: 24 -> 21 findings, SAFE 14 -> 3 (only the
 * genuinely dead controls), REVIEW 4 -> 0.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');

function bySymbol(findings, file, symbol, grade) {
  return findings.find((f) => f.file === file && f.symbol === symbol && (!grade || f.grade === grade));
}

function byFile(findings, file, grade) {
  return findings.find((f) => f.file === file && f.category === 'file' && !f.symbol && (!grade || f.grade === grade));
}

test('config-variant: variant-after config names grade like canonical configs (batch 92)', () => {
  const { findings } = scan(path.join(ROOT, 'fixtures', 'config-variant'));
  assert.equal(findings.length, 25, `exactly 25 findings, got: ${JSON.stringify(findings.map((f) => `${f.grade} ${f.file}::${f.symbol || '(file)'}`))}`);
  const byGrade = {};
  for (const f of findings) byGrade[f.grade] = (byGrade[f.grade] || 0) + 1;
  assert.deepEqual(byGrade, { SAFE: 6, KEEP: 19 }, '6 SAFE / 0 REVIEW / 19 KEEP');

  // Every config shape — canonical, variant-before, variant-after
  // (script-referenced, CI-only, generic tool, .mts) — keeps all
  // three symbols and has no file finding.
  const configs = [
    'canonical/vitest.config.ts',
    'canonical/vitest.unit.config.ts',
    'script-variant/vitest.config.coverage.ts',
    'script-variant/playwright.config.ci.ts',
    'noscript/vitest.config.coverage.mts',
    'generic/mytool.config.prod.ts',
  ];
  for (const file of configs) {
    assert.equal(byFile(findings, file), undefined, `${file}: no file finding`);
    for (const symbol of ['localHelper', 'exportedHelper', 'resolveId']) {
      assert.ok(bySymbol(findings, file, symbol, 'KEEP'), `${file}: ${symbol} KEEP`);
    }
  }

  // The utils only the configs import are live — in particular the
  // CI-only config's util no longer cascades SAFE.
  for (const file of [
    'canonical/canonUtil.ts', 'canonical/unitUtil.ts',
    'script-variant/covUtil.ts', 'script-variant/pwUtil.ts',
    'noscript/orphanUtil.ts', 'generic/prodUtil.ts',
  ]) {
    assert.equal(findings.find((f) => f.file === file), undefined, `${file}: no finding (live)`);
  }

  // Accepted trade-off pin: the generic pattern covers
  // foo.config.helper.ts exactly like foo.config.ts today.
  assert.ok(bySymbol(findings, 'generic/src/foo.config.helper.ts', 'configHelper', 'KEEP'),
    'foo.config.helper.ts: KEEP (generic pattern, recorded trade-off)');
  assert.equal(byFile(findings, 'generic/src/foo.config.helper.ts'), undefined,
    'foo.config.helper.ts: no file finding');

  // Precision controls: no `.config.` segment, no protection.
  for (const [file, symbol] of [
    ['generic/src/plain-dead.ts', 'plainDead'],
    ['generic/src/config-helper.ts', 'configHelperNearMiss'],
    ['generic/src/myconfig.prod.ts', 'myconfigProd'],
  ]) {
    assert.ok(byFile(findings, file, 'SAFE'), `${file}: file SAFE`);
    assert.ok(bySymbol(findings, file, symbol, 'SAFE'), `${file}: ${symbol} SAFE`);
  }
});
