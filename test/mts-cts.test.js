'use strict';

/**
 * Batch 90: `.mts` / `.cts` (TypeScript's explicit ESM / CJS
 * extensions) are parsed as code.
 *
 * Measured before this batch (probe at
 * hidden_files/mts-cts-measure-2026-12-12/): 4 findings, 2 of them
 * false — `src/live-util.ts` file SAFE (imported only from
 * `main.mts` and `vite.config.mts`) and `src/only-from-cts.ts` file
 * SAFE (imported only from `tool.cts`) — while the planted dead
 * `dead.mts` / `dead.cts` produced no finding at all. A `--fix`
 * would delete two live modules. This was the pre-existing CODE_EXTS
 * gap batches 80/85/86/88/89 kept recording (an `index.mts` Netlify
 * server, a `.mts` Astro entrypoint target, a `.mts` function file
 * were all invisible).
 *
 * The fix wires the extensions through every channel `.ts` uses:
 * CODE_EXTS (discovery + string index), JS_EXTS in graph.js and
 * parse-worker.js (import resolution candidates + parse dispatch),
 * the TypeScript grammar in parse-js.js, the --fix syntax check,
 * entry patterns (`*.config.mts`, `*.test.mts`, `*.worker.cts`, …),
 * package-script / config-file path tokens, the Netlify Server entry
 * list (`index.mts`, the documented shape) and the Astro entrypoint
 * candidates. The fixture also caught a resolver gap: `./tool.cjs`
 * must resolve to `tool.cts` on disk (and `./x.mjs` to `x.mts`) —
 * the TypeScript extension rewrite only covered `.js` -> `.ts`.
 *
 * Fixture `fixtures/mts-cts/`: live `main.mts` (entry basename),
 * `vite.config.mts` (config entry), `widget.test.mts` (test entry),
 * `helper.mts` (extensionless import), `tool.cts` (via `./tool.cjs`)
 * and the modules only they import produce no SAFE; the planted
 * dead pair surfaces. Exact set: 5 findings, 2 SAFE / 2 REVIEW /
 * 1 KEEP.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');
const { isCodeFile } = require('../src/discover');

const ROOT = path.join(__dirname, '..');

function bySymbol(findings, file, symbol, grade) {
  return findings.find((f) => f.file === file && f.symbol === symbol && (!grade || f.grade === grade));
}

function byFile(findings, file, grade) {
  return findings.find((f) => f.file === file && f.category === 'file' && !f.symbol && (!grade || f.grade === grade));
}

test('mts-cts: .mts/.cts files are parsed, resolved and graded (batch 90)', () => {
  assert.ok(isCodeFile('src/main.mts'), '.mts is a code file');
  assert.ok(isCodeFile('src/tool.cts'), '.cts is a code file');
  const { findings } = scan(path.join(ROOT, 'fixtures', 'mts-cts'));
  assert.equal(findings.length, 5, `exactly 5 findings, got: ${JSON.stringify(findings.map((f) => `${f.grade} ${f.file}::${f.symbol || '(file)'}`))}`);
  const byGrade = {};
  for (const f of findings) byGrade[f.grade] = (byGrade[f.grade] || 0) + 1;
  assert.deepEqual(byGrade, { SAFE: 2, REVIEW: 2, KEEP: 1 }, '2 SAFE / 2 REVIEW / 1 KEEP');
  // Planted dead pair surfaces.
  assert.ok(byFile(findings, 'src/dead.mts', 'SAFE'), 'dead.mts: file SAFE');
  assert.ok(bySymbol(findings, 'src/dead.mts', 'deadMts', 'REVIEW'), 'dead.mts: symbol REVIEW');
  assert.ok(byFile(findings, 'src/dead.cts', 'SAFE'), 'dead.cts: file SAFE');
  assert.ok(bySymbol(findings, 'src/dead.cts', 'deadCts', 'REVIEW'), 'dead.cts: symbol REVIEW');
  // Test entry keeps its symbol.
  assert.ok(bySymbol(findings, 'src/widget.test.mts', 'widgetTest', 'KEEP'), 'widget.test.mts: symbol KEEP');
  // Live chain: no finding at all on any of these files.
  for (const file of ['src/main.mts', 'vite.config.mts', 'src/helper.mts', 'src/tool.cts', 'src/live-util.ts', 'src/only-from-cts.ts']) {
    assert.equal(findings.find((f) => f.file === file), undefined, `${file}: no finding (live)`);
  }
});
