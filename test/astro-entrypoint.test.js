'use strict';

/**
 * Batch 80: Astro image-service entrypoint — the last false SAFEs
 * from the 2026-12-10 config-directory research entry (step 2).
 *
 * Measured before this batch (probe at
 * hidden_files/config-dir-entries-measure-2026-12-10/, batch-79
 * HEAD): deadcode-map reports 16 findings on the probe, 6 SAFE —
 * the 3 Astro symbols (`getHTMLAttributes`, `validateOptions`,
 * `getURL` in src/my-image-service.ts) are SAFE while their file is
 * REVIEW via the string mention. Knip 6.55.0 on the same probe
 * reports 1 unused file: the planted dead control only. The file
 * is already kept by the string mention; only the symbols are wrong,
 * because nothing marks the service file an entry.
 *
 * The fix is the batch-79 mechanism, file-valued: a config reader
 * in src/discover.js (astroEntrypointValues — the entrypoint values
 * of `image.service`, plus `service.build.entrypoint` and
 * `service.runtime.entrypoint`, out of astro.config.*) + a
 * configEntryFiles list the file-entry rule marks entries from +
 * the matching entryPatterns in the new frameworks/astro.json pack,
 * computed from the discovery and appended at load time
 * (loadFrameworks configEntryFiles) so the symbols are KEEP too.
 * The trigger is config presence, not a dependency — a repo can
 * carry the config without the package installed (same ruling as
 * batch 79). Only relative paths register: a bare package name
 * (e.g. astro/assets/services/sharp) is an external service, not a
 * repo file (Knip's isInternal check).
 *
 * The fixture mirrors the probe plus controls:
 * - root astro.config.mjs with image.service.entrypoint +
 *   src/my-image-service.ts (the probe's 3 functions, KEEP);
 * - packages/app2/ astro.config.ts with entrypoint + build +
 *   runtime entrypoints (3 live services, KEEP) + a planted dead
 *   dead-app2.ts (SAFE);
 * - packages/plain/ with the same service filename but NO astro
 *   config: file + symbol SAFE (the pack does not apply without the
 *   config, and the root-anchored pattern cannot match a file under
 *   packages/ anyway);
 * - packages/broken/ astro.config.mjs naming a missing file:
 *   registers nothing, dead-broken.ts SAFE;
 * - packages/mts/ astro.config.mts: the .mts config is read for
 *   entrypoints (discovery walks allFiles) even though .mts is not
 *   a parsed code extension — its service is KEEP, dead-mts.ts SAFE.
 * Exact set: 17 findings, 10 SAFE / 0 REVIEW / 7 KEEP. The
 * planted dead controls at the root (dead-service.ts) and in every
 * sub-package surface file + symbol SAFE.
 *
 * Known limits, recorded not fixed: an entrypoint that is a
 * variable, a template literal or a glob yields nothing (same rule
 * as the drizzle reader); a .mts / .cts entrypoint TARGET registers
 * nothing because those extensions are not parsed code extensions
 * today (CODE_EXTS) — the file is invisible to the tool either way;
 * a string literal inside the service object containing the text
 * `entrypoint:` would misread (same class as the existing regex
 * config readers). Astro's other production entries
 * (src/pages/**, src/content/**, src/middleware, src/actions,
 * src/live.config) are separate surfaces, not built here.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');
const { astroEntrypointValues } = require('../src/discover');
const { loadFrameworks, configEntryFilePattern } = require('../src/rules/frameworks');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'astro-entrypoint');
const FRAMEWORKS_DIR = path.join(ROOT, 'frameworks');

function bySymbol(findings, file, symbol, grade) {
  // Exact file match on purpose: 'src/my-image-service.ts' is a
  // suffix of 'packages/plain/src/my-image-service.ts', so endsWith
  // would confuse the live root service with the plain control.
  return findings.find((f) => f.file === file && f.symbol === symbol && (!grade || f.grade === grade));
}

function byFile(findings, file, grade) {
  return findings.find((f) => f.file === file && f.category === 'file' && !f.symbol && (!grade || f.grade === grade));
}

const CONFIG = (body) => `import { defineConfig } from "astro/config";\nexport default defineConfig({\n${body}\n});\n`;

// --- astroEntrypointValues: the three keys + shapes ----------------

test('astro-entrypoint: astroEntrypointValues reads service, build and runtime entrypoints (batch 80)', () => {
  assert.deepEqual(
    astroEntrypointValues('astro.config.mjs', CONFIG('  image: { service: { entrypoint: "./src/my-image-service.ts" } },')),
    ['./src/my-image-service.ts'], 'direct entrypoint');
  assert.deepEqual(
    astroEntrypointValues('astro.config.ts', CONFIG(`  image: {
    service: {
      entrypoint: './src/image-service.ts',
      build: { entrypoint: './src/build-service.ts' },
      runtime: { entrypoint: './src/runtime-service.ts' },
    },
  },`)),
    ['./src/image-service.ts', './src/build-service.ts', './src/runtime-service.ts'],
    'entrypoint + build + runtime');
  // A build entrypoint written before the direct one in source
  // order still yields both: the direct value first, then the sub
  // values (registration is order-independent).
  assert.deepEqual(
    astroEntrypointValues('astro.config.mjs', CONFIG("  image: { service: { build: { entrypoint: './src/build.ts' }, entrypoint: './src/service.ts' } },")),
    ['./src/service.ts', './src/build.ts'], 'build-before-direct still yields both');
  assert.deepEqual(
    astroEntrypointValues('astro.config.mjs', CONFIG("  image: { service: { entrypoint: './src/service.ts' } },\n  outDir: './dist',")),
    ['./src/service.ts'], 'sibling keys do not leak');
  assert.deepEqual(
    astroEntrypointValues('astro.config.json', JSON.stringify({ image: { service: { entrypoint: './src/svc.ts', build: { entrypoint: './src/b.ts' } } } })),
    ['./src/svc.ts', './src/b.ts'], 'JSON config reads the same keys');
});

test('astro-entrypoint: astroEntrypointValues yields nothing for non-literal, non-relative, or absent values (batch 80)', () => {
  assert.deepEqual(astroEntrypointValues('astro.config.mjs', CONFIG('  outDir: "./dist",')), [], 'no image key -> no values');
  assert.deepEqual(astroEntrypointValues('astro.config.mjs', CONFIG('  image: { service: {} },')), [], 'service without entrypoint -> no values');
  assert.deepEqual(astroEntrypointValues('astro.config.mjs', CONFIG('  image: {},')), [], 'image without service -> no values');
  assert.deepEqual(
    astroEntrypointValues('astro.config.mjs', CONFIG('  image: { service: { entrypoint: "astro/assets/services/sharp" } },')),
    [], 'bare package name is an external service, not a repo file');
  assert.deepEqual(
    astroEntrypointValues('astro.config.mjs', 'const svc = "./src/service.ts";\n' + CONFIG('  image: { service: { entrypoint: svc } },')),
    [], 'a variable entrypoint yields nothing');
  assert.deepEqual(
    astroEntrypointValues('astro.config.mjs', CONFIG('  image: { service: { entrypoint: `./src/service.ts` } },')),
    [], 'a template literal entrypoint yields nothing');
  assert.deepEqual(
    astroEntrypointValues('astro.config.mjs', CONFIG('  vite: { plugins: [{ entrypoint: "./src/vite-plugin.ts" }] },')),
    [], 'an entrypoint outside image.service does not match');
  assert.deepEqual(
    astroEntrypointValues('astro.config.mjs', CONFIG('  image: { service: {\n    // entrypoint: "./src/old.ts",\n    entrypoint: "./src/service.ts"\n  } },')),
    ['./src/service.ts'], 'a commented-out entrypoint never registers');
  assert.deepEqual(
    astroEntrypointValues('astro.config.mjs', CONFIG('  image: { service: { /* entrypoint: "./src/old.ts", */ entrypoint: "./src/service.ts" } },')),
    ['./src/service.ts'], 'a block-commented entrypoint never registers');
  assert.deepEqual(astroEntrypointValues('astro.config.json', '{not json'), [], 'unreadable JSON -> no values');
  assert.deepEqual(astroEntrypointValues('astro.config.mjs', ''), [], 'empty file -> no values');
  assert.deepEqual(astroEntrypointValues('astro.config.mjs', null), [], 'unreadable file -> no values');
});

// --- configEntryFilePattern: exact file match -----------------------

test('astro-entrypoint: configEntryFilePattern matches exactly one file (batch 80)', () => {
  const re = new RegExp(configEntryFilePattern('src/my-image-service.ts'));
  assert.ok(re.test('src/my-image-service.ts'), 'the named file matches');
  assert.ok(!re.test('src/my-image-service.ts.bak'), 'a sibling file does not match');
  assert.ok(!re.test('packages/plain/src/my-image-service.ts'), 'the same path under another package does not match');
  assert.ok(!re.test('other/my-image-service.ts'), 'another directory does not match');
  assert.ok(!new RegExp(configEntryFilePattern('src/a+b/c.d.ts')).test('src/aXb/cXd.ts'), 'regex metacharacters in the path are escaped');
});

// --- loadFrameworks: dynamic injection ------------------------------

test('astro-entrypoint: loadFrameworks appends configured entrypoint patterns to astro.json only (batch 80)', () => {
  const root = path.join('/tmp', 'astro-entrypoint-test');
  const files = [
    { kind: 'astro', file: path.join(root, 'src', 'my-image-service.ts') },
    { kind: 'astro', file: path.join(root, 'packages', 'app2', 'src', 'image-service.ts') },
    { kind: 'astro', file: path.join(root, '..', 'outside', 'svc.ts') },
    { kind: 'netlify', file: path.join(root, 'src', 'not-astro.ts') },
  ];
  const packs = loadFrameworks(FRAMEWORKS_DIR, [], root, files);
  const astro = packs.find((p) => p._file === 'astro.json');
  assert.deepEqual(astro.entryPatterns,
    ['^src/my-image-service\\.ts$', '^packages/app2/src/image-service\\.ts$'],
    'astro: exactly the two in-root entrypoint files, no static pattern');
  assert.ok(!astro.entryPatterns.some((p) => p.includes('outside')), 'astro: outside-root file never injected');
  assert.ok(!astro.entryPatterns.some((p) => p.includes('not-astro')), 'astro: a file of another kind never injected');
  // A pack loaded without discovery has no patterns at all.
  const plain = loadFrameworks(FRAMEWORKS_DIR);
  assert.deepEqual(plain.find((p) => p._file === 'astro.json').entryPatterns, [],
    'astro: no patterns without discovery (the entrypoint is fully configured)');
  // Loading twice with the same files dedupes.
  const twice = loadFrameworks(FRAMEWORKS_DIR, [], root, [...files, ...files]);
  assert.deepEqual(twice.find((p) => p._file === 'astro.json').entryPatterns,
    ['^src/my-image-service\\.ts$', '^packages/app2/src/image-service\\.ts$'], 'astro: duplicate files do not duplicate patterns');
});

// --- fixture scan: exact set -----------------------------------------

test('astro-entrypoint: fixture grades live services KEEP, surfaces planted dead and plain controls SAFE (batch 80)', () => {
  const { findings } = scan(FIXTURE);
  assert.equal(findings.length, 17, 'fixture: 17 findings');
  const counts = { SAFE: 0, REVIEW: 0, KEEP: 0 };
  for (const f of findings) counts[f.grade] += 1;
  assert.deepEqual(counts, { SAFE: 10, REVIEW: 0, KEEP: 7 }, 'fixture: 10 SAFE / 0 REVIEW / 7 KEEP');
  // Live services: no file finding, symbols KEEP via the pack.
  for (const [file, symbol] of [
    ['src/my-image-service.ts', 'getHTMLAttributes'],
    ['src/my-image-service.ts', 'validateOptions'],
    ['src/my-image-service.ts', 'getURL'],
    ['packages/app2/src/image-service.ts', 'getHTMLAttributes'],
    ['packages/app2/src/build-service.ts', 'getSrcSet'],
    ['packages/app2/src/runtime-service.ts', 'getURL'],
    ['packages/mts/src/mts-service.ts', 'getHTMLAttributes'],
  ]) {
    assert.equal(byFile(findings, file), undefined, `${file}: no file finding (entry)`);
    assert.ok(bySymbol(findings, file, symbol, 'KEEP'), `${file} ${symbol} KEEP`);
  }
  // Planted dead + plain control: file + symbol SAFE.
  for (const [file, symbol] of [
    ['src/dead-service.ts', 'deadService'],
    ['packages/app2/src/dead-app2.ts', 'deadApp2'],
    ['packages/plain/src/my-image-service.ts', 'getHTMLAttributes'],
    ['packages/broken/src/dead-broken.ts', 'deadBroken'],
    ['packages/mts/src/dead-mts.ts', 'deadMts'],
  ]) {
    assert.ok(byFile(findings, file, 'SAFE'), `${file}: file SAFE`);
    assert.ok(bySymbol(findings, file, symbol, 'SAFE'), `${file} ${symbol} SAFE`);
  }
  // No finding names any config file.
  assert.equal(findings.filter((f) => f.file.includes('astro.config')).length, 0, 'no finding names an astro.config file');
});
