'use strict';

/**
 * Batch 77: the bundled tree-sitter-typescript grammar fails on a
 * generic CALL whose FIRST type argument is an import type.
 *
 * Measured before this batch (probe at
 * hidden_files/import-typeof-measure-2026-12-09/): the vitest shape
 * `importOriginal<typeof import('flags/next')>()` (umami's tests),
 * `foo<import('y')>()`, `a.b<typeof import('y')>()` and
 * `await g<typeof import('y')>()` all fail pass 0 — the `<` is misread
 * as less-than and the closing `>()` becomes an ERROR node, so the
 * whole file is dropped (0 imports, 0 definitions, 0 exports). The
 * same import type parses fine as a later type argument, in `new`,
 * and in type annotations: only the first type argument of a generic
 * call fails. tree-sitter-typescript 0.23.2 is the latest published,
 * so no grammar upgrade fixes it. The cost on umami: 10 test files
 * invisible, and their only importees (flags, mock-factory) graded
 * REVIEW "exported but never imported" for having no importers.
 *
 * The fix is a length-preserving pre-parse rewrite in parseJsTs
 * (src/parse-js.js `rewriteImportTypeArgs`): the first type argument
 * is replaced by the module specifier as a string-literal type
 * (`foo<'./y'>()` — type arguments are erased at runtime, and the
 * specifier string stays for the string net), padded with spaces to
 * the EXACT length of the removed span so every finding range still
 * indexes the original file. It runs only when the first parse
 * already failed, and its result is used only when the re-parse is
 * error-free; otherwise the file keeps its hasErrors result. A
 * candidate is accepted only when the `<` follows a call callee, is
 * not inside a string literal on its line, and the type-argument
 * list provably closes with `>` followed by the call paren — so a
 * dynamic import (`await import('x')`) and comparisons with one
 * (`x < import('y')`, `x < import('y'), z`, `x < import('y') > z`)
 * are never rewritten. Known limit, pinned below: the one shape the
 * guard cannot distinguish is a comparison of a dynamic import
 * against a parenthesized value (`a < import('y') > (b)`); that
 * shape does not occur in real code (dynamic imports are awaited,
 * not compared), and the specifier string is preserved even there.
 *
 * The fixture mirrors the measurement probe (the umami shape + the
 * chained / awaited / multi-arg variants + second-position and
 * annotation controls + a .tsx copy + a typeof-only module with a
 * plain-dead control):
 * - `src/mocks.ts` is the umami shape (mockFactory stand-in for
 *   vi.mock, two failing calls): it surfaces again (file SAFE +
 *   mockHelper / deadMockHelper REVIEW), and its static imports make
 *   `flags.ts` live again (only deadFlag REVIEW) and `mock-factory.ts`
 *   live (no finding);
 * - `src/generic.ts` proves the other failing shapes recover
 *   (chained / multi / awaited) while the controls already parsed
 *   (second-position, annotation);
 * - `src/typeof-only.ts` grades IDENTICALLY to the plain-dead
 *   control (file SAFE + symbol REVIEW): the typeof import adds no
 *   false edge and no false keep — the module is genuinely dead,
 *   only ever named at type level by a dead file;
 * - `src/mocks.test.ts` is the faithful umami shape in a test file:
 *   both helpers KEEP (test file), proving the file parses.
 * Exact set: 21 findings, 5 SAFE / 14 REVIEW / 2 KEEP. Pre-fix the
 * same fixture reported 9 (the 4 failing files invisible, flags.ts +
 * mock-factory.ts false-REVIEW for having no importers).
 *
 * The rewrite had a real bug during verification, caught by the
 * fixture (not by the unit probes, whose first `<` was the failing
 * call): a rejected `<` advanced the emission cursor, dropping the
 * text before it — `generic.ts` came back garbled and the re-parse
 * failed, so the file stayed hasErrors. The safety net (re-parse
 * must be clean) held — no wrong grade, only a missed recovery —
 * and the loop now keeps separate search/emission cursors.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');
const { parseJsTs, rewriteImportTypeArgs } = require('../src/parse-js');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'ts-import-type-arg');

function bySymbol(findings, file, symbol, grade) {
  return findings.find((f) => f.file.endsWith(file) && f.symbol === symbol && (!grade || f.grade === grade));
}

function byFile(findings, file, grade) {
  return findings.find((f) => f.file.endsWith(file) && f.category === 'file' && !f.symbol && (!grade || f.grade === grade));
}

// --- rewriteImportTypeArgs: the failing shapes -----------------------

test('ts-import-type-arg: rewrite recovers the umami shape, length-preserving (batch 77)', () => {
  const src = `import { vi } from 'vitest';\nvi.mock('flags/next', async (importOriginal) => ({ ...(await importOriginal<typeof import('flags/next')>()), }));\nexport function liveHelper() { return 1; }\n`;
  const rewritten = rewriteImportTypeArgs(src);
  assert.ok(rewritten, 'the umami shape must rewrite');
  assert.equal(rewritten.length, src.length, 'the rewrite must not move a single byte offset');
  assert.ok(rewritten.includes(`importOriginal<'flags/next'`), 'the specifier survives as a string-literal type');
  assert.ok(!rewritten.includes('typeof import'), 'the import type is gone');
});

test('ts-import-type-arg: rewrite recovers the chained / awaited / multi-arg shapes (batch 77)', () => {
  for (const [label, src] of [
    ['no-typeof', `const x = foo<import('./y')>();\n`],
    ['chained', `const x = a.b<typeof import('./y')>();\n`],
    ['awaited', `async function f(g) { return await g<typeof import('./y')>(); }\n`],
    ['multi-arg', `const x = foo<typeof import('./y'), Bar>();\n`],
    ['two-import-types', `const x = foo<typeof import('./y'), typeof import('./z')>();\n`],
    ['nested-generic', `const x = foo<Bar<typeof import('./y')>>();\n`],
  ]) {
    const rewritten = rewriteImportTypeArgs(src);
    assert.ok(rewritten, `${label} must rewrite`);
    assert.equal(rewritten.length, src.length, `${label}: length must be preserved`);
  }
});

test('ts-import-type-arg: rewrite never touches dynamic imports, comparisons or plain generics (batch 77)', () => {
  for (const [label, src] of [
    ['dynamic import', `const m = await import('./z');\n`],
    ['comparison with comma', `const y = a < import('./z'), b;\n`],
    ['comparison with greater-than', `const y = a < import('./z') > b;\n`],
    ['plain generic call', `const x = foo<string>();\n`],
    ['string mentioning the shape', `const s = "call foo<typeof import('./z')>() here";\n`],
    ['single-quoted string mentioning the shape', `const s = 'call foo<typeof import("./z")>() here';\n`],
  ]) {
    assert.equal(rewriteImportTypeArgs(src), null, `${label} must not rewrite`);
  }
});

test('ts-import-type-arg: rewrite bails on a template-literal type in the same list (batch 77)', () => {
  // A `${...}` inside the list could hide a `>` the depth count
  // cannot see, so the candidate is refused rather than guessed.
  assert.equal(rewriteImportTypeArgs('const x = foo<typeof import(\'./y\'), `t${1}`>();\n'), null,
    'a template literal type in the list aborts the candidate');
});

test('ts-import-type-arg: the parenthesized-comparison corner is the documented limit (batch 77)', () => {
  // `a < import('y') > (b)` is a comparison of a dynamic import
  // against a parenthesized value — the one shape the guard cannot
  // distinguish from a generic call. It does not occur in real code
  // (dynamic imports are awaited, not compared); the specifier
  // string is preserved even here, so no finding can go false-SAFE
  // from it. Pinned so a future guard change notices.
  assert.ok(rewriteImportTypeArgs('const y = a < import(\'./z\') > (b);\n'),
    'the documented corner still rewrites');
});

// --- parseJsTs: recovery + ranges ------------------------------------

test('ts-import-type-arg: parseJsTs recovers the umami file with ranges indexing the original (batch 77)', () => {
  const src = `import { vi } from 'vitest';\n\nvi.mock('flags/next', async (importOriginal) => ({\n  ...(await importOriginal<typeof import('flags/next')>()),\n}));\n\nexport function liveHelper() { return 1; }\nexport const deadHelper = () => 2;\n`;
  const r = parseJsTs('probe1.ts', src, '.ts');
  assert.equal(r.hasErrors, false, 'the recovered file must parse clean');
  assert.equal(r.importTypeArgsRewritten, true, 'the recovery must be flagged');
  assert.deepEqual(r.imports.map((i) => i.source), ['vitest'], 'the static import survives');
  assert.deepEqual(r.definitions.map((d) => d.name), ['liveHelper', 'deadHelper'], 'both definitions surface');
  // Every range indexes the ORIGINAL source: the rewrite is padded,
  // so --fix deletions land on the right bytes.
  for (const d of r.definitions) {
    assert.ok(src.slice(d.range.startIndex, d.range.endIndex).includes(d.name),
      `definition ${d.name} range must slice its own name from the original source`);
  }
  assert.ok(src.slice(r.imports[0].range.startIndex, r.imports[0].range.endIndex).includes('vitest'),
    'the import range must slice its own source from the original');
});

test('ts-import-type-arg: parseJsTs recovers .tsx the same way, and a real syntax error still fails (batch 77)', () => {
  const tsx = `import { vi } from 'vitest';\nvi.mock('flags/next', async (importOriginal) => ({ ...(await importOriginal<typeof import('flags/next')>()), }));\nexport function liveHelper() { return 1; }\n`;
  const r = parseJsTs('probe1.tsx', tsx, '.tsx');
  assert.equal(r.hasErrors, false, '.tsx recovers like .ts');
  assert.equal(r.importTypeArgsRewritten, true, '.tsx recovery is flagged');
  // The rewrite fixes the import-type gap only: a file with a real
  // syntax error on top still fails, and keeps its hasErrors result.
  const broken = `import { vi } from 'vitest';\nvi.mock('flags/next', async (importOriginal) => ({ ...(await importOriginal<typeof import('flags/next')>()), }));\nexport const broken = ;\n`;
  const rb = parseJsTs('broken.ts', broken, '.ts');
  assert.equal(rb.hasErrors, true, 'a real syntax error must still fail the file');
  assert.equal(rb.importTypeArgsRewritten, false, 'a failed retry must not claim a rewrite');
  assert.deepEqual(rb.definitions, [], 'a failed file keeps no definitions');
});

// --- fixture: exact set ---------------------------------------------

test('ts-import-type-arg: fixture exact set — 21 findings, 5 SAFE / 14 REVIEW / 2 KEEP (batch 77)', () => {
  const { findings, graph } = scan(FIXTURE);
  assert.equal(findings.length, 21, `the fixture carries exactly 21 findings, got: ${JSON.stringify(findings.map((f) => `${f.grade} ${f.file}::${f.symbol || '(file)'}`))}`);
  const byGrade = {};
  for (const f of findings) byGrade[f.grade] = (byGrade[f.grade] || 0) + 1;
  assert.deepEqual(byGrade, { SAFE: 5, REVIEW: 14, KEEP: 2 }, '5 SAFE / 14 REVIEW / 2 KEEP');

  // The four files that were invisible pre-fix all surface now.
  assert.ok(byFile(findings, 'src/mocks.ts', 'SAFE'), 'mocks.ts file SAFE (plain package, unimported)');
  assert.ok(byFile(findings, 'src/mock-component.tsx', 'SAFE'), 'mock-component.tsx file SAFE (.tsx recovers)');
  assert.ok(byFile(findings, 'src/generic.ts', 'SAFE'), 'generic.ts file SAFE (all shapes recover)');
  assert.ok(bySymbol(findings, 'src/mocks.ts', 'mockHelper', 'REVIEW'), 'mockHelper surfaces as REVIEW');
  assert.ok(bySymbol(findings, 'src/mocks.ts', 'deadMockHelper', 'REVIEW'), 'deadMockHelper surfaces as REVIEW');
  assert.ok(bySymbol(findings, 'src/generic.ts', 'genericHelper', 'REVIEW'), 'genericHelper surfaces as REVIEW');
  assert.ok(bySymbol(findings, 'src/generic.ts', 'deadGenericHelper', 'REVIEW'), 'deadGenericHelper surfaces as REVIEW');
  assert.ok(bySymbol(findings, 'src/generic.ts', 'chained', 'REVIEW'), 'chained call target surfaces');
  assert.ok(bySymbol(findings, 'src/generic.ts', 'multi', 'REVIEW'), 'multi-arg call target surfaces');
  assert.ok(bySymbol(findings, 'src/generic.ts', 'runGeneric', 'REVIEW'), 'awaited call target surfaces');
  // The controls: second-position and annotation shapes already
  // parsed pre-fix, and still surface the same way.
  assert.ok(bySymbol(findings, 'src/generic.ts', 'second', 'REVIEW'), 'second-position control surfaces');
  assert.ok(bySymbol(findings, 'src/generic.ts', 'annotated', 'REVIEW'), 'annotation control surfaces');

  // The faithful umami shape in a test file: both helpers KEEP,
  // proving the file parses (pre-fix it had no finding at all).
  assert.ok(bySymbol(findings, 'src/mocks.test.ts', 'testMockHelper', 'KEEP'), 'testMockHelper KEEP (test file)');
  assert.ok(bySymbol(findings, 'src/mocks.test.ts', 'deadTestMockHelper', 'KEEP'), 'deadTestMockHelper KEEP (test file)');

  // The recovered files' static imports register: flags.ts is live
  // again (only deadFlag REVIEW) and mock-factory.ts has no finding.
  assert.equal(bySymbol(findings, 'src/flags.ts', 'liveFlag'), undefined, 'liveFlag is live and must have no finding');
  assert.ok(bySymbol(findings, 'src/flags.ts', 'deadFlag', 'REVIEW'), 'deadFlag still REVIEW');
  assert.equal(byFile(findings, 'src/flags.ts'), undefined, 'flags.ts has no file finding (live)');
  assert.equal(findings.filter((f) => f.file.endsWith('src/mock-factory.ts')).length, 0,
    'mock-factory.ts has no finding (imported and called from three files)');

  // The typeof-only module grades IDENTICALLY to the plain-dead
  // control: the typeof import adds no false edge and no false keep.
  assert.ok(byFile(findings, 'src/typeof-only.ts', 'SAFE'), 'typeof-only.ts file SAFE');
  assert.ok(bySymbol(findings, 'src/typeof-only.ts', 'typeofOnlyHelper', 'REVIEW'), 'typeofOnlyHelper REVIEW');
  assert.ok(byFile(findings, 'src/plain-dead.ts', 'SAFE'), 'plain-dead.ts file SAFE');
  assert.ok(bySymbol(findings, 'src/plain-dead.ts', 'plainDeadHelper', 'REVIEW'), 'plainDeadHelper REVIEW');
  const importersOf = (rel) => [...(graph.importers.get(path.join(FIXTURE, rel)) || new Set())]
    .map((p) => path.relative(FIXTURE, p)).sort();
  assert.deepEqual(importersOf('src/flags.ts'), ['src/generic.ts', 'src/mock-component.tsx', 'src/mocks.test.ts', 'src/mocks.ts'],
    'flags.ts gains real importers from all four recovered files');
  assert.deepEqual(importersOf('src/mock-factory.ts'), ['src/mock-component.tsx', 'src/mocks.test.ts', 'src/mocks.ts'],
    'mock-factory.ts gains real importers from the three mock files');
  assert.deepEqual(importersOf('src/typeof-only.ts'), [],
    'the typeof import creates no importer edge (type-only reference)');
});
