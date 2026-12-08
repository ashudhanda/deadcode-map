'use strict';

/**
 * Batch 71 + 72: `.gjs` / `.gts` template-tag components are parsed.
 *
 * Measured before batch 71 (research 2026-12-08, production-shaped
 * probe at hidden_files/gjs-gts-measure-2026-12-08/): in a v2 Ember
 * addon + test-app + plain package, a live `.js` util imported only
 * from a `.gjs` component graded file SAFE (`plain-lib/src/helper.js`)
 * or file + symbol SAFE (`test-app/app/utils/only-from-gjs.js`),
 * indistinguishable from the planted dead controls — and every
 * `.gjs` / `.gts` file was invisible (0 discovered, 0 findings), so
 * the subpath imports to them sat unresolved in `externalDeps`.
 *
 * Batch 71 built the import-only parser (src/parse-gjs.js, the
 * batch-64 `.svelte` pattern): a template-bearing file contributed
 * its import edges — salvaged from the raw tree-sitter parse by
 * taking only `import_statement` / re-export `export_statement` /
 * dynamic `import()` / call nodes whose subtree has no error node
 * (tree-sitter recovers after the `<template>` error, so imports
 * before, inside and after templates all survive) — plus its calls
 * and string literals, while definitions and exports were dropped.
 * A component file therefore contributed no finding of its own.
 *
 * Batch 72 grades the components themselves, through a
 * position-aware, length- and newline-preserving transform
 * (measured first in hidden_files/gjs-transform-measure-2026-12-09/):
 * each `<template>...</template>` span is replaced in place by a
 * placeholder valid in exactly that position — `static {}` in a
 * class body (no phantom definition), `0` in an expression, `export
 * default 0` at the top level (a top-level template IS the file's
 * implicit default export) — so the normal JS/TS parser reads the
 * file's imports, definitions and exports with every byte offset
 * and line number unchanged. A genuinely dead component now
 * surfaces: REVIEW in a published addon (the library floor), KEEP
 * in an Ember app (the batch-63 resolver gate), SAFE in a plain
 * package. The batch-71 salvage stays as the fallback for files the
 * transform cannot handle (marked `gjsImportOnly`, still exempt
 * from file findings). The template markup is never parsed, so an
 * import used only in markup is never a dead import (confidence.js
 * skips that check for `isGjsFile` files, same as `.svelte`), and a
 * method used only in markup (a `{{this.label}}` getter) grades
 * REVIEW, never SAFE. A `.gjs` / `.gts` file with NO real
 * `<template>` tag is plain JS/TS and is fully parsed with normal
 * grading — the tag test is span-based now, so a file that merely
 * mentions the literal string `"<template>"` gets the full parse,
 * not the import-only path (batch 71 pinned the regex behaviour;
 * batch 72 fixes it). The web analyzer does not parse `.gjs` /
 * `.gts` at all — the CLI/web divergence on the fixture is pinned
 * in test/web-batch15.test.js, not ported (web work deprioritized
 * 1 Dec 2026).
 *
 * One honest cascade in the fixture, pinned in the exact-set test
 * below: `gjs-plain/src/widget.gjs` is itself dead (unimported in
 * a plain package, file SAFE), so its only importee
 * `gjs-plain/src/helper.js` loses its only live importer and grades
 * file SAFE too — the batch-27 rule that dead code cannot keep
 * other dead code alive. The import edge itself still exists
 * (importersOf helper.js is [widget.gjs], asserted below); the
 * live-through-`.gjs` proof in a plain package is the edge, and the
 * live grades are proved in the addon and the app, where the
 * importers are live.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');
const { parseGjs } = require('../src/parse-gjs');

const ROOT = path.join(__dirname, '..', 'fixtures', 'gjs-template-tag');

// --- Unit: parseGjs (batch 72 transform) ----------------------------------

test('batch72: parseGjs fully parses a class-body template component', () => {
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
  assert.equal(p.gjsImportOnly, undefined, 'the transform path is not the import-only salvage');
  assert.equal(p.hasModuleSyntax, true);
  assert.equal(p.hasErrors, false, 'the transformed source parses clean');
  // The transform records the real definitions and exports now —
  // batch 71 dropped them all.
  assert.deepEqual(p.definitions.map((d) => `${d.name}:${d.kind}`),
    ['Badge:class', 'label:method', 'liveBadgeHelper:function']);
  assert.deepEqual(p.exports.map((e) => `${e.name}(${e.kind})`),
    ['Badge(default)', 'liveBadgeHelper(named)']);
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
  // The transform preserves line numbers: liveBadgeHelper is on
  // line 19 of the original source, and the parse says so too.
  const helper = p.definitions.find((d) => d.name === 'liveBadgeHelper');
  assert.equal(helper.startLine, 19, 'a definition after the template keeps its line');
});

test('batch72: parseGjs fully parses an expression-form template and a template-only file', () => {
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
  assert.equal(p1.gjsImportOnly, undefined);
  assert.deepEqual(p1.imports.map((i) => i.source), ['./helper.js']);
  assert.deepEqual(p1.definitions.map((d) => d.name), ['Widget']);
  assert.deepEqual(p1.exports.map((e) => e.name), ['Widget']);

  const only = [
    '<template>',
    '  <span class="avatar">{{@initial}}</span>',
    '</template>',
    '',
  ].join('\n');
  const p2 = parseGjs('avatar.gjs', only);
  assert.equal(p2.isGjsFile, true);
  assert.deepEqual(p2.imports, []);
  assert.deepEqual(p2.definitions, [], 'a template-only component has no named definition');
  assert.deepEqual(p2.exports.map((e) => e.name), ['default'],
    'a top-level template IS the file\'s implicit default export');
});

test('batch72: parseGjs handles the remaining template positions', () => {
  // Two named-export templates in one file.
  const named = [
    'export const A = <template><span>a</span></template>;',
    'export const B = <template><span>b</span></template>;',
    '',
  ].join('\n');
  const pNamed = parseGjs('named.gjs', named);
  assert.deepEqual(pNamed.definitions.map((d) => d.name), ['A', 'B']);
  assert.deepEqual(pNamed.exports.map((e) => e.name), ['A', 'B']);

  // An explicit default export of a template.
  const def = [
    "import { x } from './x.js';",
    'export default <template><span>{{x}}</span></template>;',
    '',
  ].join('\n');
  const pDef = parseGjs('def.gjs', def);
  assert.deepEqual(pDef.exports.map((e) => e.name), ['default']);
  assert.deepEqual(pDef.imports.map((i) => i.source), ['./x.js']);

  // A template as a class field initializer is an expression, not a
  // class-body member: the placeholder is `0`, so no phantom field.
  const field = [
    "import Component from '@glimmer/component';",
    'export default class X extends Component {',
    '  tpl = <template><span>hi</span></template>;',
    '}',
    '',
  ].join('\n');
  const pField = parseGjs('field.gjs', field);
  assert.equal(pField.hasErrors, false);
  assert.deepEqual(pField.definitions.map((d) => d.name), ['X']);

  // A template as a return value.
  const ret = [
    'export function make() {',
    '  return <template><span>hi</span></template>;',
    '}',
    '',
  ].join('\n');
  const pRet = parseGjs('ret.gjs', ret);
  assert.equal(pRet.hasErrors, false);
  assert.deepEqual(pRet.definitions.map((d) => d.name), ['make']);

  // A template-only component plus a named export: both exports land.
  const mixed = [
    'export function helper() { return 1; }',
    '<template><span>hi</span></template>',
    '',
  ].join('\n');
  const pMixed = parseGjs('mixed.gjs', mixed);
  assert.deepEqual(pMixed.exports.map((e) => e.name), ['helper', 'default']);
});

test('batch72: parseGjs parses an import placed after a class-body template', () => {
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
  assert.deepEqual(p.definitions.map((d) => d.name), ['Badge', 'afterTemplate']);
});

test('batch72: parseGjs parses a .gts class component with the TypeScript grammar', () => {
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
  assert.deepEqual(p.definitions.map((d) => d.name), ['TypedArgs', 'Typed', 'label']);
  assert.deepEqual(p.exports.map((e) => e.name), ['Typed']);
});

test('batch72: parseGjs fully parses a template-less .gts file with normal grading', () => {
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

test('batch72: parseGjs records a re-export and a dynamic import through a template-bearing barrel', () => {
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
  assert.deepEqual(p.definitions.map((d) => d.name), ['Gallery']);
  assert.deepEqual(p.exports.map((e) => e.name), ['liveOnlyFromGallery', 'Gallery'],
    'the re-export is recorded as an import edge AND as a local export entry (the file does export that name); the component export is recorded too');

  const dyn = [
    "import Component from '@glimmer/component';",
    '',
    'export default class HelperUser extends Component {',
    '  get label() {',
    "    return 'x';",
    '  }',
    '',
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
  assert.deepEqual(p2.definitions.map((d) => d.name), ['HelperUser', 'label', 'loadDynamic', 'mod'],
    'mod is the local holding the dynamic import — a real local definition, never a finding');
});

test('batch72: parseGjs records constructor calls from a component file', () => {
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
  assert.deepEqual(p.definitions.map((d) => d.name), ['Shop', 'cart']);
});

test('batch72: parseGjs fully parses a file that merely mentions "<template>" in a string or comment', () => {
  // Batch 71 pinned the regex tag test firing on the string literal
  // (import-only, definitions dropped — a missed finding). Batch 72
  // fixes it: the tag test is span-based and skips strings and
  // comments, so the file gets the full parse.
  const src = [
    'export const snippet = "<template>not a component</template>";',
    'export function liveFn() { return snippet; }',
    '',
  ].join('\n');
  const p = parseGjs('snippet.gjs', src);
  assert.equal(p.isGjsFile, undefined, 'no real template tag, so a normal module');
  assert.deepEqual(p.definitions.map((d) => d.name), ['snippet', 'liveFn']);
  assert.deepEqual(p.exports.map((e) => e.name), ['snippet', 'liveFn']);

  const commented = [
    '// <template> in a comment',
    'export function f() { return 1; }',
    '',
  ].join('\n');
  const p2 = parseGjs('commented.gjs', commented);
  assert.equal(p2.isGjsFile, undefined);
  assert.deepEqual(p2.definitions.map((d) => d.name), ['f']);
});

test('batch72: parseGjs falls back to the import-only salvage on a malformed template', () => {
  // No closing tag: the transform cannot run, so the batch-71
  // salvage applies — imports counted, no definitions, no finding
  // of its own (gjsImportOnly), instead of breaking the run.
  const src = [
    "import Component from '@glimmer/component';",
    "import { helper } from './helper.js';",
    'export default class Broken extends Component {',
    '  <template><span>never closed',
    '}',
    '',
  ].join('\n');
  const p = parseGjs('broken.gjs', src);
  assert.equal(p.isGjsFile, true);
  assert.equal(p.gjsImportOnly, true, 'the salvage fallback is marked');
  assert.deepEqual(p.imports.map((i) => i.source), ['@glimmer/component', './helper.js']);
  assert.deepEqual(p.definitions, []);
  assert.deepEqual(p.exports, []);
});

// --- Fixture: exact finding set -------------------------------------------

function cliFindings() {
  const result = scan(ROOT, {});
  return (result.findings || []).map((f) => `${f.file}|${f.category}|${f.symbol || ''}|${f.grade}`).sort();
}

test('batch72: gjs-template-tag fixture reports the exact finding set', () => {
  assert.deepEqual(cliFindings(), [
    'gjs-addon/src/components/badge.gjs|function|liveBadgeHelper|REVIEW',
    'gjs-addon/src/components/badge.gjs|method|label|REVIEW',
    'gjs-addon/src/components/dead-only.gjs|file||REVIEW',
    'gjs-addon/src/components/dead-widget.gjs|class|DeadWidget|REVIEW',
    'gjs-addon/src/components/dead-widget.gjs|file||REVIEW',
    'gjs-addon/src/components/dead-widget.gjs|function|deadWidgetHelper|REVIEW',
    'gjs-addon/src/components/gallery.gjs|variable|Gallery|REVIEW',
    'gjs-addon/src/components/typed.gts|method|label|REVIEW',
    'gjs-addon/src/utils/dead-plain.js|file||REVIEW',
    'gjs-addon/src/utils/dead-plain.js|function|deadPlain|REVIEW',
    'gjs-addon/src/utils/dead-util.gts|file||REVIEW',
    'gjs-addon/src/utils/dead-util.gts|function|deadFormat|REVIEW',
    'gjs-addon/src/utils/format-date.gts|function|deadFormatInLiveFile|REVIEW',
    'gjs-addon/src/utils/typed-helper.gts|function|deadTypedInLiveFile|REVIEW',
    'gjs-app/app/components/dead-local.gjs|class|DeadLocal|KEEP',
    'gjs-app/app/components/helper-user.gjs|class|HelperUser|KEEP',
    'gjs-app/app/components/helper-user.gjs|method|label|KEEP',
    'gjs-app/app/components/helper-user.gjs|method|loadDynamic|KEEP',
    'gjs-app/app/components/local-widget.gjs|class|LocalWidget|KEEP',
    'gjs-app/app/routes/index.js|class|IndexRoute|KEEP',
    'gjs-app/app/routes/index.js|method|model|KEEP',
    'gjs-app/app/utils/dead-local-util.js|file||SAFE',
    'gjs-app/app/utils/dead-local-util.js|function|deadLocalUtil|SAFE',
    'gjs-plain/src/dead-plain2.js|file||SAFE',
    'gjs-plain/src/dead-plain2.js|function|deadPlain2|REVIEW',
    'gjs-plain/src/helper.js|file||SAFE',
    'gjs-plain/src/helper.js|function|plainHelper|REVIEW',
    'gjs-plain/src/widget.gjs|file||SAFE',
    'gjs-plain/src/widget.gjs|variable|Widget|REVIEW',
  ]);
});

test('batch72: dead components surface per package, live modules stay live', () => {
  const findings = cliFindings();
  // The planted dead components surface with the grade their
  // package gives them: REVIEW in the addon (library floor), KEEP
  // in the app (the batch-63 resolver gate), SAFE in a plain package.
  assert.ok(findings.includes('gjs-addon/src/components/dead-widget.gjs|file||REVIEW'),
    'dead addon component: file REVIEW via the library floor');
  assert.ok(findings.includes('gjs-addon/src/components/dead-widget.gjs|class|DeadWidget|REVIEW'));
  assert.ok(findings.includes('gjs-addon/src/components/dead-only.gjs|file||REVIEW'),
    'dead template-only addon component: file REVIEW (the synthetic default export has no definition, so no symbol finding)');
  assert.ok(findings.includes('gjs-app/app/components/dead-local.gjs|class|DeadLocal|KEEP'),
    'dead app component: KEEP via the resolver gate (the accepted hiding cost, same as deadRouteExport)');
  assert.ok(findings.includes('gjs-plain/src/widget.gjs|file||SAFE'),
    'unimported plain-package component: file SAFE');
  // Live components have no finding: imported by the route, or kept
  // by the resolver gate. (typed.gts keeps exactly one REVIEW: its
  // `label` getter is used only in the template markup, which is not
  // parsed — a method grades REVIEW, never SAFE. The class itself is
  // live, imported by the route.)
  assert.equal(findings.filter((f) => f.startsWith('gjs-addon/src/components/avatar.gjs|')).length, 0,
    'avatar.gjs is live and must have no finding');
  assert.deepEqual(findings.filter((f) => f.startsWith('gjs-addon/src/components/typed.gts|')),
    ['gjs-addon/src/components/typed.gts|method|label|REVIEW'],
    'typed.gts: the class is live; only its markup-only getter grades REVIEW');
  assert.equal(findings.filter((f) => f.startsWith('gjs-addon/src/components/badge.gjs|')).length, 2,
    'badge.gjs has only its two REVIEWs (the unimported helper and the markup-only getter); the class itself is live');
  // Live utils imported only from a .gjs file stay live in the addon
  // and the app, where their importers are live.
  for (const rel of [
    'gjs-addon/src/utils/live-only-from-gjs.js',
    'gjs-addon/src/utils/gallery-only.js',
    'gjs-app/app/utils/only-from-gjs.js',
    'gjs-app/app/utils/dynamic-target.js',
  ]) {
    assert.equal(findings.filter((f) => f.startsWith(rel + '|')).length, 0, `${rel} is live through a .gjs import`);
  }
  // The plain package is the cascade case (see the header): the only
  // importer of helper.js is widget.gjs, which is itself dead, so
  // helper.js grades dead too — but the import EDGE still exists.
  const result = scan(ROOT, {});
  const graph = result.graph;
  const importersOf = (rel) => [...(graph.importers.get(path.join(ROOT, rel)) || new Set())]
    .map((x) => path.relative(ROOT, x));
  assert.deepEqual(importersOf('gjs-plain/src/helper.js'), ['gjs-plain/src/widget.gjs']);
  assert.deepEqual(importersOf('gjs-addon/src/utils/live-only-from-gjs.js'),
    ['gjs-addon/src/components/badge.gjs']);
  assert.deepEqual(importersOf('gjs-app/app/utils/only-from-gjs.js'),
    ['gjs-app/app/components/helper-user.gjs']);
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
