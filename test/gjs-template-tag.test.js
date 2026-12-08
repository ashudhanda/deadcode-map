'use strict';

/**
 * Batch 71: `.gjs` / `.gts` template-tag components are parsed, so a
 * module imported only from a component stops false-SAFEing.
 *
 * Measured before the fix (research 2026-12-08, production-shaped
 * probe at hidden_files/gjs-gts-measure-2026-12-08/): in a v2 Ember
 * addon + test-app + plain package, a live `.js` util imported only
 * from a `.gjs` component graded file SAFE (`plain-lib/src/helper.js`)
 * or file + symbol SAFE (`test-app/app/utils/only-from-gjs.js`),
 * indistinguishable from the planted dead controls — and every
 * `.gjs` / `.gts` file was invisible (0 discovered, 0 findings), so
 * the subpath imports to them sat unresolved in `externalDeps`.
 *
 * The fix is a new import-only parser (src/parse-gjs.js), the
 * batch-64 `.svelte` pattern: a template-bearing file contributes
 * its import edges — salvaged from the raw tree-sitter parse by
 * taking only `import_statement` / re-export `export_statement` /
 * dynamic `import()` / call nodes whose subtree has no error node
 * (tree-sitter recovers after the `<template>` error, so imports
 * before, inside and after templates all survive) — plus its calls
 * and string literals, while definitions and exports are dropped.
 * A component file therefore contributes no finding of its own: no
 * file finding (a component can be resolver-loaded or dynamically
 * invoked, which the graph cannot rule out) and no dead-import
 * finding (an import may be used in the `<template>` markup, which
 * is not parsed). A `.gjs` / `.gts` file with NO `<template>` tag
 * is plain JS/TS and is fully parsed with normal grading. The web
 * analyzer does not parse `.gjs` / `.gts` at all — the CLI/web
 * divergence on the fixture is pinned in test/web-batch15.test.js,
 * not ported (web work deprioritized 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');
const { parseGjs } = require('../src/parse-gjs');

const ROOT = path.join(__dirname, '..', 'fixtures', 'gjs-template-tag');

// --- Unit: parseGjs -------------------------------------------------------

test('batch71: parseGjs salvages every import of a class-body template component', () => {
  const src = [
    "import Component from '@glimmer/component';",
    "import { formatDate } from '../utils/format-date.gts';",
    "import Avatar from './avatar.gjs';",
    "import { liveOnlyFromGjs } from '../utils/live-only-from-gjs.js';",
    '',
    'export default class Badge extends Component {',
    '  get label() {',
    '    return `${liveOnlyFromGjs(this.args.count)} — ${formatDate(this.args.date)}`;',
    '  }',
    '',
    '  <template>',
    '    <span class="badge">',
    '      <Avatar @initial={{@initial}} />',
    '      {{this.label}}',
    '    </span>',
    '  </template>',
    '}',
    '',
    'export function liveBadgeHelper(count) {',
    '  return count > 0;',
    '}',
    '',
  ].join('\n');
  const p = parseGjs('badge.gjs', src);
  assert.equal(p.language, 'js');
  assert.equal(p.isGjsFile, true, 'a template-bearing file is marked');
  assert.equal(p.hasModuleSyntax, true);
  assert.equal(p.hasErrors, false, 'the template error is expected, not a failed parse');
  assert.deepEqual(p.definitions, [], 'a component contributes no definitions');
  assert.deepEqual(p.exports, [], 'a component contributes no exports');
  assert.deepEqual(p.imports.map((i) => i.source), [
    '@glimmer/component', '../utils/format-date.gts', './avatar.gjs', '../utils/live-only-from-gjs.js',
  ]);
  assert.deepEqual(p.imports.map((i) => i.names.map((n) => n.local)), [
    ['Component'], ['formatDate'], ['Avatar'], ['liveOnlyFromGjs'],
  ]);
  // The getter's calls are recorded, so the member-use channel works
  // through a component file; the template's {{this.label}} is not.
  assert.ok(p.calls.some((c) => c.full === 'liveOnlyFromGjs'), 'getter call recorded');
  assert.ok(p.calls.some((c) => c.full === 'formatDate'), 'getter call recorded');
});

test('batch71: parseGjs salvages imports of an expression-form template and a template-only file', () => {
  const expr = [
    "import { plainHelper } from './helper.js';",
    '',
    'export const Widget = <template>',
    '  <span>{{plainHelper}}</span>',
    '</template>;',
    '',
  ].join('\n');
  const p1 = parseGjs('widget.gjs', expr);
  assert.equal(p1.isGjsFile, true);
  assert.deepEqual(p1.imports.map((i) => i.source), ['./helper.js']);
  assert.deepEqual(p1.definitions, []);
  assert.deepEqual(p1.exports, [], 'the template-assigned export is not recorded');

  const only = [
    '<template>',
    '  <span class="avatar">{{@initial}}</span>',
    '</template>',
    '',
  ].join('\n');
  const p2 = parseGjs('avatar.gjs', only);
  assert.equal(p2.isGjsFile, true);
  assert.deepEqual(p2.imports, []);
  assert.deepEqual(p2.definitions, []);
});

test('batch71: parseGjs salvages an import placed after a class-body template', () => {
  const src = [
    "import Component from '@glimmer/component';",
    'export default class Badge extends Component {',
    '  <template><span>{{this.label}}</span></template>',
    '}',
    "import { later } from './later.js';",
    'export function afterTemplate() { return later; }',
    '',
  ].join('\n');
  const p = parseGjs('badge.gjs', src);
  assert.deepEqual(p.imports.map((i) => i.source), ['@glimmer/component', './later.js']);
});

test('batch71: parseGjs parses a .gts class component with the TypeScript grammar', () => {
  const src = [
    "import Component from '@glimmer/component';",
    "import { typedHelper } from '../utils/typed-helper.gts';",
    '',
    'interface TypedArgs {',
    '  count: number;',
    '}',
    '',
    'export default class Typed extends Component<TypedArgs> {',
    '  get label(): string {',
    '    return typedHelper(this.args.count);',
    '  }',
    '',
    '  <template>',
    '    <span>{{this.label}}</span>',
    '  </template>',
    '}',
    '',
  ].join('\n');
  const p = parseGjs('typed.gts', src);
  assert.equal(p.isGjsFile, true);
  assert.deepEqual(p.imports.map((i) => i.source), ['@glimmer/component', '../utils/typed-helper.gts']);
  assert.deepEqual(p.definitions, []);
});

test('batch71: parseGjs fully parses a template-less .gts file with normal grading', () => {
  const src = [
    'export function formatDate(date: Date): string {',
    '  return date.toISOString().slice(0, 10);',
    '}',
    '',
    'export function deadFormatInLiveFile(date: Date): string {',
    '  return date.toISOString();',
    '}',
    '',
  ].join('\n');
  const p = parseGjs('format-date.gts', src);
  assert.equal(p.isGjsFile, undefined, 'no template means a normal module, not a component');
  assert.deepEqual(p.definitions.map((d) => d.name), ['formatDate', 'deadFormatInLiveFile']);
  assert.deepEqual(p.exports.map((e) => e.name), ['formatDate', 'deadFormatInLiveFile']);
});

test('batch71: parseGjs salvages a re-export and a dynamic import through a template-bearing barrel', () => {
  const src = [
    "export { liveOnlyFromGallery } from '../utils/gallery-only.js';",
    '',
    'export const Gallery = <template>',
    '  <span>gallery</span>',
    '</template>;',
    '',
  ].join('\n');
  const p = parseGjs('gallery.gjs', src);
  assert.equal(p.isGjsFile, true);
  assert.equal(p.imports.length, 1, 'only the re-export is an import edge');
  assert.equal(p.imports[0].source, '../utils/gallery-only.js');
  assert.equal(p.imports[0].reExport, true);
  assert.deepEqual(p.imports[0].names, [{ imported: 'liveOnlyFromGallery', local: 'liveOnlyFromGallery', kind: 'named' }]);

  const dyn = [
    "import Component from '@glimmer/component';",
    '',
    'export default class HelperUser extends Component {',
    '  async loadDynamic() {',
    "    const mod = await import('../utils/dynamic-target.js');",
    '    return mod.dynamicTarget();',
    '  }',
    '',
    '  <template>',
    '    <span>hi</span>',
    '  </template>',
    '}',
    '',
  ].join('\n');
  const p2 = parseGjs('helper-user.gjs', dyn);
  assert.deepEqual(p2.dynamicImports, ['../utils/dynamic-target.js']);
  assert.equal(p2.dynamic, true);
  assert.ok(p2.calls.some((c) => c.full === 'mod.dynamicTarget'),
    'the namespace member call is recorded, so the export goes live');
});

test('batch71: parseGjs records constructor calls from a component file', () => {
  const src = [
    "import Component from '@glimmer/component';",
    "import { CartService } from '../services/cart.js';",
    '',
    'export default class Shop extends Component {',
    '  get cart() {',
    '    return new CartService();',
    '  }',
    '',
    '  <template>',
    '    <span>shop</span>',
    '  </template>',
    '}',
    '',
  ].join('\n');
  const p = parseGjs('shop.gjs', src);
  assert.ok(p.calls.some((c) => c.name === 'constructor' && c.forClass === 'CartService'),
    'new CartService() credits the constructor through the barrel channel');
});

test('batch71: parseGjs treats a "<template>" string literal as a template tag (documented limit)', () => {
  // The tag test is a regex: a file that merely mentions the literal
  // string "<template>" takes the import-only path instead of the full
  // parse — a missed finding, never a false SAFE. Pinned here so the
  // behaviour is a decision, not an accident.
  const src = [
    'export const snippet = "<template>not a component</template>";',
    'export function liveFn() { return snippet; }',
    '',
  ].join('\n');
  const p = parseGjs('snippet.gjs', src);
  assert.equal(p.isGjsFile, true, 'regex tag test fires on the string literal');
  assert.deepEqual(p.definitions, [], 'definitions are dropped on the import-only path');
});

// --- Fixture: exact finding set -------------------------------------------

function cliFindings() {
  const result = scan(ROOT, {});
  return (result.findings || []).map((f) => `${f.file}|${f.category}|${f.symbol || ''}|${f.grade}`).sort();
}

test('batch71: gjs-template-tag fixture reports the exact finding set', () => {
  assert.deepEqual(cliFindings(), [
    'gjs-addon/src/utils/dead-plain.js|file||REVIEW',
    'gjs-addon/src/utils/dead-plain.js|function|deadPlain|REVIEW',
    'gjs-addon/src/utils/dead-util.gts|file||REVIEW',
    'gjs-addon/src/utils/dead-util.gts|function|deadFormat|REVIEW',
    'gjs-addon/src/utils/format-date.gts|function|deadFormatInLiveFile|REVIEW',
    'gjs-addon/src/utils/typed-helper.gts|function|deadTypedInLiveFile|REVIEW',
    'gjs-app/app/routes/index.js|class|IndexRoute|KEEP',
    'gjs-app/app/routes/index.js|method|model|KEEP',
    'gjs-app/app/utils/dead-local-util.js|file||SAFE',
    'gjs-app/app/utils/dead-local-util.js|function|deadLocalUtil|SAFE',
    'gjs-plain/src/dead-plain2.js|file||SAFE',
    'gjs-plain/src/dead-plain2.js|function|deadPlain2|REVIEW',
  ]);
});

test('batch71: no finding names a .gjs file, and every live import through one resolves', () => {
  const findings = cliFindings();
  assert.equal(findings.filter((f) => f.includes('.gjs')).length, 0,
    'a template-bearing component never gets a finding of its own');
  const result = scan(ROOT, {});
  const graph = result.graph;
  const importersOf = (rel) => [...(graph.importers.get(path.join(ROOT, rel)) || new Set())]
    .map((x) => path.relative(ROOT, x));
  // Live utils imported only from a .gjs file gain a real importer.
  assert.deepEqual(importersOf('gjs-addon/src/utils/live-only-from-gjs.js'),
    ['gjs-addon/src/components/badge.gjs']);
  assert.deepEqual(importersOf('gjs-app/app/utils/only-from-gjs.js'),
    ['gjs-app/app/components/helper-user.gjs']);
  assert.deepEqual(importersOf('gjs-plain/src/helper.js'),
    ['gjs-plain/src/widget.gjs']);
  // The barrel re-export and the dynamic import are real edges too.
  assert.deepEqual(importersOf('gjs-addon/src/utils/gallery-only.js'),
    ['gjs-addon/src/components/gallery.gjs']);
  assert.deepEqual(importersOf('gjs-app/app/utils/dynamic-target.js'),
    ['gjs-app/app/components/helper-user.gjs']);
  // Subpath imports resolve to the .gjs/.gts targets (no externalDeps).
  assert.deepEqual(importersOf('gjs-addon/src/components/badge.gjs'),
    ['gjs-app/app/routes/index.js']);
  assert.deepEqual(importersOf('gjs-addon/src/components/typed.gts'),
    ['gjs-app/app/routes/index.js']);
  assert.deepEqual(importersOf('gjs-addon/src/utils/format-date.gts').sort(), [
    'gjs-addon/src/components/badge.gjs', 'gjs-app/app/routes/index.js',
  ]);
  assert.deepEqual([...graph.externalDeps.keys()].filter((k) => k.includes('gjs-addon')), [],
    'no subpath import to the addon is left unresolved');
});
