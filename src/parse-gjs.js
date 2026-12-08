'use strict';

/**
 * Glimmer template-tag parsing (batch 71): `.gjs` / `.gts` files.
 *
 * A `.gjs` / `.gts` file is JavaScript / TypeScript plus one extra
 * syntax feature, the `<template>` tag (guides.emberjs.com/components/
 * template-tag-format; the default Ember component format since Ember
 * 6.8): `<template>` as an expression (a template-only component; a
 * top-level one is an implicit `export default`) or inside a class
 * body. Invokables used in a template must be imported, so the
 * file's imports are the whole fix: before this file existed a live
 * `.js` util imported only from a `.gjs` component false-SAFEd
 * (measured 2026-12-08 on a production-shaped probe:
 * `plain-lib/src/helper.js` file SAFE, `test-app/app/utils/
 * only-from-gjs.js` file + symbol SAFE).
 *
 * This is an import-only parse, the batch-64 `.svelte` pattern: a
 * template-bearing file contributes its import edges (so what it
 * imports goes live) and its string literals (so the string net
 * still sees them), but no definitions, no exports, and no finding
 * of its own. A component can be loaded by the Ember resolver or
 * invoked dynamically with no static edge, so flagging an unimported
 * component SAFE would be a false positive the graph cannot rule
 * out (see `isGjsFile` in confidence.js).
 *
 * How the imports are extracted: raw tree-sitter parsing cannot be
 * used as-is — whether a `.gjs` file parses depends on its template
 * content (`<template>{{@initial}}</template>` fails, `<template>
 * {{plainHelper}}</template>` parses as JSX by luck — measured in
 * the probe's `parse-experiment.js`). Instead, the raw tree is
 * walked and only `import_statement` / re-export `export_statement`
 * / dynamic `import()` nodes whose subtree has NO error node are
 * taken. tree-sitter recovers after the template error, so imports
 * before, inside and after templates all survive (verified in the
 * probe's `salvage-experiment.js`, including an import placed after
 * a class-body template). This needs no template stripping and no
 * position heuristic: deleting the template block would leave
 * `export const X = ;` for expression-form templates, and a
 * placeholder valid in both expression and class-body position does
 * not exist.
 *
 * Scope, stated honestly:
 * - A `.gjs` / `.gts` file with NO `<template>` tag is plain JS/TS
 *   and is fully parsed by parse-js.js with normal grading — its
 *   definitions and exports are recorded, so a dead helper in a
 *   template-less `.gts` file still surfaces.
 * - The `<template>` test is a regex (`/<template\b[^>]*>/`): a
 *   file that merely mentions the literal string `"<template>"`
 *   inside a string or comment takes the import-only path instead
 *   of the full parse — a missed finding, never a false SAFE.
 * - References / calls inside templates are not collected: the
 *   template markup is not parsed, so an import used only in
 *   markup is never a dead import (confidence.js skips the check
 *   for `isGjsFile` files, same as `.svelte`). Calls in the
 *   file's real JS/TS code ARE collected (error-free subtrees
 *   only), so the member-use channel (`mod.foo()` crediting an
 *   export `foo`) and the constructor channel (`new Foo()`)
 *   work through a component file; bare references are not
 *   collected, so a member use is proven by a call only.
 * - A template-bearing file's own exports are not recorded, so a
 *   `.gjs` barrel re-exporting another module is followed only
 *   through its `export ... from` import edge — the barrel file
 *   itself gets no finding. Full component grading (a dead
 *   `.gjs` component surfacing as a finding) needs a
 *   position-aware template transform and is a separate batch.
 */

const path = require('path');
const { parseJsTs, parserFor, parseSource } = require('./parse-js');

// The `<template>` tag: bare per the spec, but tolerate attributes.
const TEMPLATE_RE = /<template\b[^>]*>/;

function rangeOf(node) {
  return {
    startIndex: node.startIndex,
    endIndex: node.endIndex,
    startLine: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
  };
}

function textOf(node, src) {
  return src.slice(node.startIndex, node.endIndex);
}

function firstNamed(node, type) {
  for (let i = 0; i < node.namedChildCount; i++) {
    const c = node.namedChild(i);
    if (c.type === type) return c;
  }
  return null;
}

function childByField(node, field) {
  try { return node.childForFieldName(field); } catch (_) { return null; }
}

// True when the node's subtree contains an ERROR / MISSING node:
// a template tag (or any other syntax the JS/TS grammar cannot
// parse) fails the subtree open, so it is never salvaged.
function subtreeHasError(node) {
  if (node.type === 'ERROR' || node.isMissing) return true;
  for (let i = 0; i < node.childCount; i++) {
    if (subtreeHasError(node.child(i))) return true;
  }
  return false;
}

// The import-clause walk from parse-js.js pass 1, factored for one
// salvaged import_statement node: default / namespace / named
// specifiers, with aliasing (`import { a as b }` binds `b`).
function importNamesFromClause(node, src) {
  const names = [];
  let sideEffect = true;
  const stack = [node];
  while (stack.length) {
    const n = stack.pop();
    if (n.type === 'import_clause') {
      sideEffect = false;
      for (let i = 0; i < n.namedChildCount; i++) {
        const c = n.namedChild(i);
        if (c.type === 'identifier') {
          names.push({ imported: 'default', local: textOf(c, src), kind: 'default' });
        } else if (c.type === 'namespace_import') {
          const id = firstNamed(c, 'identifier');
          if (id) names.push({ imported: '*', local: textOf(id, src), kind: 'namespace' });
        } else if (c.type === 'named_imports') {
          for (let j = 0; j < c.namedChildCount; j++) {
            const s = c.namedChild(j);
            if (s.type !== 'import_specifier') continue;
            const nameNode = childByField(s, 'name');
            const aliasNode = childByField(s, 'alias');
            const imported = nameNode ? textOf(nameNode, src) : '';
            const local = aliasNode ? textOf(aliasNode, src) : imported;
            names.push({ imported, local, kind: 'named' });
          }
        }
      }
    }
    for (let i = 0; i < n.childCount; i++) stack.push(n.child(i));
  }
  return { names, sideEffect };
}

// A re-export `export ... from './x'`: the target's names are live
// through this file, so it is recorded as an import edge with
// reExport (same shape as parse-js.js pass 1). `export * from`
// is a namespace re-export; a named clause lists its specifiers.
function reExportImport(node, src) {
  const sourceNode = firstNamed(node, 'string');
  if (!sourceNode) return null;
  const source = textOf(sourceNode, src).replace(/^['"`]|['"`]$/g, '');
  const statementText = textOf(node, src);
  const starMatch = statementText.match(/^\s*export\s+\*\s*(?:as\s+([A-Za-z_$][\w$]*)\s*)?from\s*['"]([^'"]+)['"]/);
  if (starMatch) {
    const alias = starMatch[1];
    return {
      names: [{ imported: '*', local: alias || '*', kind: 'namespace' }],
      source, range: rangeOf(node), sideEffect: false, reExport: true,
    };
  }
  const clause = firstNamed(node, 'export_clause');
  if (!clause) return null;
  const names = [];
  for (let i = 0; i < clause.namedChildCount; i++) {
    const s = clause.namedChild(i);
    if (s.type !== 'export_specifier') continue;
    const nameNode = childByField(s, 'name');
    const aliasNode = childByField(s, 'alias');
    const local = nameNode ? textOf(nameNode, src) : '';
    const exported = aliasNode ? textOf(aliasNode, src) : local;
    names.push({ imported: local, local: exported, kind: 'named' });
  }
  return {
    names, source, range: rangeOf(node),
    sideEffect: names.length === 0, reExport: true,
  };
}

// True when the node sits inside a decorator (`@action foo()` is a
// decorator call, not a call to a local function of the same name —
// the same rule as parse-js.js).
function insideDecorator(node) {
  let a = node.parent;
  while (a) {
    if (a.type === 'decorator') return true;
    if (a.type === 'program' || a.type === 'class_declaration' || a.type === 'export_statement') return false;
    a = a.parent;
  }
  return false;
}

function parseGjs(file, src) {
  const ext = path.extname(file).toLowerCase();
  // No template tag: plain JS/TS — full parse, normal grading.
  if (!TEMPLATE_RE.test(src)) {
    return parseJsTs(file, src, ext === '.gts' ? '.ts' : '.js');
  }

  const result = {
    language: 'js',
    imports: [],
    exports: [],
    definitions: [],
    references: new Set(),
    calls: [],
    dynamic: false,
    dynamicReasons: [],
    dynamicImports: [],
    strings: [],
    unreachable: [],
    decorators: [],
    hasJsx: false,
    // A template-bearing file is a module by construction: it is
    // compiled to ESM and never a classic script, even when it has
    // no imports (a template-only component, for example).
    hasModuleSyntax: true,
    // The raw parse contains ERROR nodes for the templates by
    // design; the salvage below takes only error-free subtrees, so
    // the file is not a failed parse.
    hasErrors: false,
    topLevelUses: [],
    bareReferences: [],
    // Marker for the confidence file branch: a template-bearing
    // component file never gets a file finding of its own (see the
    // header comment).
    isGjsFile: true,
  };

  let tree;
  try {
    tree = parseSource(parserFor(ext === '.gts' ? '.ts' : '.js'), src);
  } catch (_) {
    // A parse failure must never kill the whole run; the file is
    // skipped and treated as live (never flagged), like parse-js.js.
    return result;
  }

  // Walk the whole tree once. String literals are collected from
  // every node (the pass-0 fail-open policy in parse-js.js): a
  // string inside a template still protects the same name
  // elsewhere. Imports, re-exports, dynamic imports and calls are
  // taken only from error-free subtrees — a template tag, or any
  // other syntax error, never yields a phantom edge or a phantom
  // call.
  const stack = [tree.rootNode];
  while (stack.length) {
    const node = stack.pop();
    if (node.type === 'string' || node.type === 'template_string') {
      result.strings.push(textOf(node, src));
    }
    if (node.type === 'import_statement' && !subtreeHasError(node)) {
      const sourceNode = firstNamed(node, 'string');
      const source = sourceNode ? textOf(sourceNode, src).replace(/^['"`]|['"`]$/g, '') : '';
      const { names, sideEffect } = importNamesFromClause(node, src);
      result.imports.push({ names, source, range: rangeOf(node), sideEffect });
      continue; // taken whole — do not descend into it
    }
    if (node.type === 'export_statement' && !subtreeHasError(node)) {
      const reExport = reExportImport(node, src);
      if (reExport) {
        result.imports.push(reExport);
        continue; // taken whole — do not descend into it
      }
    }
    if (node.type === 'call_expression' && !subtreeHasError(node)) {
      const fn = childByField(node, 'function');
      if (fn && fn.type === 'import') {
        result.dynamic = true;
        result.dynamicReasons.push(`dynamic import() at line ${node.startPosition.row + 1}`);
        const args = firstNamed(node, 'arguments');
        const firstArg = args ? args.namedChild(0) : null;
        if (firstArg && firstArg.type === 'string') {
          result.dynamicImports.push({ source: textOf(firstArg, src).replace(/^['"`]|['"`]$/g, ''), startIndex: node.startIndex });
        }
      } else if (fn && !insideDecorator(node)) {
        // A call in the file's real code: the member-use channel in
        // graph.js credits an export `foo` from a `mod.foo()` call,
        // so a helper used only through a dynamic import's namespace
        // still goes live. (Bare references are not collected — see
        // the header — so a member use is proven by a call only.)
        const callee = textOf(fn, src);
        const base = callee.split('.').pop();
        result.calls.push({ name: base, full: callee, line: node.startPosition.row + 1, startIndex: node.startIndex });
      }
    }
    if (node.type === 'new_expression' && !subtreeHasError(node)) {
      // `new Foo()` / `new ns.Foo()`: the constructor channel in
      // graph.js credits the class's constructor from the forClass
      // name, so a class constructed only from a component file
      // still counts as used.
      const ctor = node.namedChild(0);
      const forClass = ctor ? textOf(ctor, src).split('.').pop() : null;
      result.calls.push({ name: 'constructor', full: 'constructor', line: node.startPosition.row + 1, startIndex: node.startIndex, forClass });
    }
    for (let i = 0; i < node.childCount; i++) stack.push(node.child(i));
  }
  // The walk above is stack-based (LIFO), so sibling records come
  // back in reverse document order; restore source order, the same
  // order parse-js.js produces, so callers can rely on it.
  result.imports.sort((a, b) => a.range.startIndex - b.range.startIndex);
  result.calls.sort((a, b) => a.startIndex - b.startIndex);
  result.dynamicImports = result.dynamicImports
    .sort((a, b) => a.startIndex - b.startIndex)
    .map((d) => d.source);
  return result;
}

module.exports = { parseGjs };
