'use strict';

/**
 * Glimmer template-tag parsing (batch 71 import-only, batch 72 full
 * grading): `.gjs` / `.gts` files.
 *
 * A `.gjs` / `.gts` file is JavaScript / TypeScript plus one extra
 * syntax feature, the `<template>` tag (guides.emberjs.com/components/
 * template-tag-format; the default Ember component format since Ember
 * 6.8): `<template>` as an expression (a template-only component; a
 * top-level one is an implicit `export default`) or inside a class
 * body. Invokables used in a template must be imported, so the
 * file's imports are the whole fix: before batch 71 a live `.js`
 * util imported only from a `.gjs` component false-SAFEd (measured
 * 2026-12-08 on a production-shaped probe:
 * `plain-lib/src/helper.js` file SAFE, `test-app/app/utils/
 * only-from-gjs.js` file + symbol SAFE).
 *
 * Batch 72: a template-bearing file is FULLY parsed through a
 * position-aware, length- and newline-preserving transform. Each
 * `<template>...</template>` span is replaced in place by a
 * placeholder that is valid JavaScript in exactly that position, so
 * the rest of the file — imports, definitions, exports, calls —
 * parses with the normal JS/TS parser and every byte offset and
 * line number stays identical (a `--fix` range from the transformed
 * parse deletes the right text in the original file):
 * - class body  -> `static {}` (a static block: no definition, no
 *   reference — a field or method placeholder would invent one);
 * - expression  -> `0` (an assignment, call argument, return value,
 *   field initializer — any expression position);
 * - top level  -> `export default 0` (a top-level template IS the
 *   file's implicit default export, so the placeholder keeps it).
 * The template markup itself is never parsed, so an import used
 * only in markup is never a dead import (confidence.js skips that
 * check for `isGjsFile` files, same as `.svelte`). A genuinely dead
 * component now surfaces: REVIEW in a published addon (the library
 * floor), KEEP in an Ember app (the batch-63 resolver gate), SAFE
 * in a plain package — measured on the probe in
 * `hidden_files/gjs-transform-measure-2026-12-09/`.
 *
 * How a span's position is found: the raw tree-sitter parse gives
 * the opaque ranges (strings, template strings, comments, regexes),
 * so a `<template>` inside a string or comment is never a tag; the
 * opener scan respects quotes, so a `>` inside an attribute value
 * does not end the tag early. The position is then decided from the
 * previous significant token (an expression-continuation token means
 * expression position) and, for statement position, the lexically
 * enclosing `{` (found by an opaque-aware backward brace scan):
 * a `{` preceded by a class header means class body, no enclosing
 * `{` means top level. Any doubt — no matching `</template>`, a
 * span shorter than its placeholder, an ambiguous position, or a
 * transformed parse that still has errors — falls back to the
 * batch-71 import-only salvage below, so a file the transform
 * cannot handle grades exactly as it did in batch 71 (no finding
 * of its own, imports still counted) instead of breaking the run.
 *
 * Scope, stated honestly:
 * - A `.gjs` / `.gts` file with NO real `<template>` tag is plain
 *   JS/TS and is fully parsed by parse-js.js with normal grading.
 *   The tag test is span-based now, not the batch-71 regex: a file
 *   that merely mentions the literal string `"<template>"` gets the
 *   full parse, not the import-only path.
 * - References / calls inside templates are not collected: the
 *   template markup is replaced by whitespace, so an import used
 *   only in markup is never a dead import (see above). Calls in
 *   the file's real JS/TS code ARE collected by the normal parser.
 * - String literals inside templates are preserved in the string
 *   net (collected from the raw parse before the transform), so
 *   the batch-71 string evidence is unchanged.
 * - The fallback salvage keeps the batch-71 shape: error-free
 *   `import_statement` / re-export `export_statement` / dynamic
 *   `import()` / call / `new` nodes + all strings; definitions
 *   and exports dropped; `gjsImportOnly` marker, so confidence.js
 *   still exempts it from file findings and dead-cycle seeding.
 */

const path = require('path');
const { parseJsTs, parserFor, parseSource } = require('./parse-js');
const { snapshotTree } = require('./tree-snapshot');

// --- template spans -------------------------------------------------------

// Opaque ranges from the raw parse: strings, template strings,
// comments and regexes. A `<template>` inside one is not a tag, and
// a brace inside one is not a code brace — both scans below skip
// these ranges whole (braces inside a template literal's `${...}`
// are balanced within the node, and braces in literal text are not
// code braces, so skipping the whole node cannot disturb the outer
// balance).
function opaqueRanges(root) {
  const out = [];
  const stack = [root];
  while (stack.length) {
    const n = stack.pop();
    if (n.type === 'string' || n.type === 'template_string' || n.type === 'comment' || n.type === 'regex') {
      out.push([n.startIndex, n.endIndex]);
      continue; // no nested code token inside one we need
    }
    for (let i = 0; i < n.childCount; i++) stack.push(n.child(i));
  }
  out.sort((a, b) => a[0] - b[0]);
  return out;
}

// The opaque range containing index i, or null (binary search).
function inOpaque(ranges, i) {
  let lo = 0, hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (i < ranges[mid][0]) hi = mid - 1;
    else if (i >= ranges[mid][1]) lo = mid + 1;
    else return ranges[mid];
  }
  return null;
}

// `<template ...> ... </template>` spans, in document order. Returns
// null when a tag cannot be closed (malformed file — the caller
// falls back to the salvage). A match inside an opaque range, or
// immediately after an identifier character (`a<template` is a
// less-than comparison, not a tag), is skipped.
function findTemplateSpans(src, opaque) {
  const spans = [];
  let i = 0;
  while (i < src.length) {
    const open = src.indexOf('<template', i);
    if (open === -1) break;
    if (inOpaque(opaque, open) || (open > 0 && /[A-Za-z0-9_$]/.test(src[open - 1]))) { i = open + 9; continue; }
    // End of the opening tag: the first `>` outside quotes, so a `>`
    // inside an attribute value does not end the tag early.
    let j = open + 9, quote = null;
    while (j < src.length) {
      const c = src[j];
      if (quote) { if (c === quote) quote = null; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
      j++;
    }
    if (j >= src.length) return null; // unterminated opener
    const close = src.indexOf('</template>', j + 1);
    if (close === -1) return null; // no matching close tag
    const end = close + '</template>'.length;
    spans.push([open, end]);
    i = end;
  }
  return spans;
}

// --- position classification (opaque-aware backward scans) ---------------

// Index of the previous non-whitespace character at or before i,
// skipping opaque ranges whole.
function prevNonSpace(src, i, opaque) {
  while (i >= 0) {
    const o = inOpaque(opaque, i);
    if (o) { i = o[0] - 1; continue; }
    if (!/\s/.test(src[i])) return i;
    i--;
  }
  return -1;
}

// Index of the `{` lexically enclosing position pos, or -1 when the
// position is at the top level. Braces inside opaque ranges are
// skipped, so a `{` in a string or a template literal never counts.
function enclosingBrace(src, pos, opaque) {
  let depth = 0;
  let i = pos - 1;
  while (i >= 0) {
    const o = inOpaque(opaque, i);
    if (o) { i = o[0] - 1; continue; }
    const c = src[i];
    if (c === '}') depth++;
    else if (c === '{') {
      if (depth === 0) return i;
      depth--;
    }
    i--;
  }
  return -1;
}

// Keywords after which a `<template>` is an expression, not a
// statement (`return <template>`, `await <template>`, ...).
const EXPR_WORDS = new Set(['return', 'typeof', 'void', 'delete', 'await', 'yield', 'new', 'in', 'of', 'instanceof', 'case', 'throw']);

// 'class-body' | 'expression' | 'top-level', or null when the
// position cannot be decided (the caller falls back to the salvage).
function classifySpan(src, span, opaque) {
  const [start] = span;
  const p = prevNonSpace(src, start - 1, opaque);
  if (p === -1) return 'top-level'; // the template is the first token
  // Expression position: the previous significant token continues
  // an expression (`=`, `(`, `,`, `:`, `?`, an operator, `=>`,
  // `export default`, or an expression keyword).
  const before = src.slice(Math.max(0, p - 24), p + 1);
  if (/export\s+default$/.test(before)) return 'expression';
  const c = src[p];
  if ('=([{,:?<>+-*/%&|^!~'.includes(c)) return 'expression';
  if (/[A-Za-z_$]/.test(c)) {
    let w = p;
    while (w >= 0 && /[A-Za-z0-9_$]/.test(src[w])) w--;
    const word = src.slice(w + 1, p + 1);
    if (EXPR_WORDS.has(word)) return 'expression';
    return null; // e.g. `foo <template>` — not a valid template position
  }
  if (c === ';' || c === '}' || c === '{') {
    // Statement position: class body or top level? The enclosing
    // `{` decides — a `{` preceded by a class header is a class
    // body; no enclosing `{` at all is the top level. A block `{`
    // is neither: not a valid template position, fall back.
    const brace = enclosingBrace(src, start, opaque);
    if (brace === -1) return 'top-level';
    const head = src.slice(Math.max(0, brace - 200), brace).replace(/\s+$/, '');
    if (/\bclass\s*(?:[A-Za-z_$][\w$]*)?\s*(?:extends\s+[^;{]*)?(?:\s+implements\s+[^;{]*)?$/.test(head)) return 'class-body';
    return null;
  }
  return null;
}

// The placeholder, then spaces to the end of the span — newlines and
// carriage returns kept, so every line number and byte offset after
// the span is unchanged. Null when the span is shorter than the
// placeholder (a degenerate `<template></template>` is 21 chars, so
// this only fires on a malformed file).
function padSpan(src, span, placeholder) {
  const [start, end] = span;
  if (end - start < placeholder.length) return null;
  let out = placeholder;
  for (let i = start + placeholder.length; i < end; i++) {
    const c = src[i];
    out += (c === '\n' || c === '\r') ? c : ' ';
  }
  return out;
}

// The transformed source, or null when the file cannot be
// transformed (the caller falls back to the salvage). `spans` are
// the template spans found by the caller.
function transformGjs(src, spans, opaque) {
  if (spans.length === 0) return '';
  let out = src;
  for (const span of spans) {
    const kind = classifySpan(src, span, opaque);
    if (!kind) return null;
    const placeholder = kind === 'class-body' ? 'static {}' : kind === 'expression' ? '0' : 'export default 0';
    const replacement = padSpan(src, span, placeholder);
    if (replacement === null) return null;
    out = out.slice(0, span[0]) + replacement + out.slice(span[1]);
  }
  return out;
}

// --- batch-71 salvage (fallback) ------------------------------------------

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

// The import-only salvage: walk the raw tree and take only
// error-free `import_statement` / re-export / dynamic `import()` /
// call / `new` nodes, plus every string literal (the pass-0
// fail-open policy in parse-js.js). Definitions and exports are
// dropped, so the file contributes no finding of its own.
function salvageParse(file, src, root) {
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
    // Marker for the confidence file branch: an import-only file
    // never gets a file finding of its own (see the header comment).
    isGjsFile: true,
    gjsImportOnly: true,
  };

  // Walk the whole tree once. String literals are collected from
  // every node (the pass-0 fail-open policy in parse-js.js): a
  // string inside a template still protects the same name
  // elsewhere. Imports, re-exports, dynamic imports and calls are
  // taken only from error-free subtrees — a template tag, or any
  // other syntax error, never yields a phantom edge or a phantom
  // call.
  const stack = [root];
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

// String literals from the raw parse (code + template markup): the
// transform drops the markup, so these keep the string net exactly
// as the batch-71 salvage saw it.
function collectRawStrings(root, src) {
  const out = [];
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (node.type === 'string' || node.type === 'template_string') out.push(textOf(node, src));
    for (let i = 0; i < node.childCount; i++) stack.push(node.child(i));
  }
  return out;
}

function parseGjs(file, src) {
  const ext = path.extname(file).toLowerCase();
  const jsExt = ext === '.gts' ? '.ts' : '.js';

  let tree;
  try {
    tree = parseSource(parserFor(jsExt), src);
  } catch (_) {
    // A parse failure must never kill the whole run; fall through
    // to the plain full parse, which handles its own failures the
    // way parse-js.js does (the file is skipped, treated as live).
    return parseJsTs(file, src, jsExt);
  }
  // Plain-object snapshot (tree-snapshot.js, batch 137): the raw
  // tree is walked up to three times below (opaque ranges, raw
  // strings, salvage), so convert it once.
  const root = snapshotTree(tree.rootNode, src);
  const opaque = opaqueRanges(root);
  const spans = findTemplateSpans(src, opaque);
  // No real `<template>` tag: plain JS/TS — full parse, normal
  // grading. (A file that merely mentions the literal string
  // `"<template>"` lands here, not on the import-only path.)
  if (spans !== null && spans.length === 0) {
    return parseJsTs(file, src, jsExt);
  }

  // Template-bearing: try the transform first.
  const transformed = spans === null ? null : transformGjs(src, spans, opaque);
  if (transformed) {
    const parsed = parseJsTs(file, transformed, jsExt);
    if (!parsed.hasErrors) {
      // The markup is gone, so merge the raw strings back in (the
      // string net is unchanged from batch 71) and mark the file
      // as template-bearing — the dead-import skip in confidence.js
      // still applies, since imports used only in markup are
      // invisible — but it is NOT import-only: definitions and
      // exports are real, so file findings and dead-cycle seeding
      // apply to it like any JS/TS file.
      parsed.isGjsFile = true;
      parsed.strings = [...new Set([...collectRawStrings(root, src), ...(parsed.strings || [])])];
      return parsed;
    }
  }
  // The transform could not handle this file: the batch-71 salvage.
  return salvageParse(file, src, root);
}

module.exports = { parseGjs, transformGjs, findTemplateSpans, classifySpan };
