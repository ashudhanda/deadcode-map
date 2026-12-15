'use strict';

/**
 * Svelte single-file-component parsing (batch 64).
 *
 * A `.svelte` file is markup + one or two `<script>` blocks (instance
 * and, in Svelte 5, `<script module>` / `context="module"`). The
 * component's imports live in those blocks: a remote-function module
 * (`*.remote.js`) is usually imported from a component, not from route
 * code, so before this file existed the import was invisible and the
 * remote exports graded SAFE while live (measured 2026-12-07 on a
 * production-shaped probe: `getPosts` / `createPost` / `deletePost`
 * all SAFE, imported only from `+page.svelte`).
 *
 * This is an import-only parse: each script block is parsed with the
 * JS/TS tree-sitter parser and the results are merged into one parse
 * record shaped like parse-js.js, but definitions and exports are
 * dropped — a component file contributes no findings of its own. That
 * keeps the change to one direction: it can only remove false SAFEs
 * elsewhere, never add a finding for a component. (Whether an
 * unimported component is itself dead code is a separate question —
 * `<svelte:component>` can load one dynamically — so the file branch
 * in confidence.js skips `.svelte` files; see isSvelteFile there.)
 *
 * Scope, stated honestly:
 * - Only `<script>` blocks are parsed. Names used in markup
 *   (`{helper(x)}`) are always imported in a script block first —
 *   Svelte requires it — so the import edge covers them. Markup-only
 *   text never counts as a string mention.
 * - A `</script>` sequence inside a script string literal ends the
 *   block early for the regex below; the block then fails to parse
 *   and its imports are dropped (parse-js.js pass 0), while its
 *   string literals are still indexed. Same fail-open as an
 *   unparseable JS file.
 * - Positions from a block are rebased onto the file (byte offset +
 *   line offset), so import ranges and call lines point at the real
 *   file, not at the extracted block.
 */

const { parseJsTs } = require('./parse-js');

// `<script>`, `<script lang="ts">`, `<script context="module">`,
// `<script module>` — attributes in any order, either quote style.
// Non-greedy body: the first `</script>` ends the block.
const SCRIPT_RE = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;

function isTsScript(attrs) {
  return /\blang\s*=\s*["']ts["']/.test(attrs || '');
}

function offsetRange(range, byteOff, lineOff) {
  if (!range) return range;
  return {
    startIndex: range.startIndex + byteOff,
    endIndex: range.endIndex + byteOff,
    startLine: range.startLine + lineOff,
    endLine: range.endLine + lineOff,
  };
}

function parseSvelte(file, src) {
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
    // A component is a module by construction: it is compiled to ESM
    // and never a classic script, even when a block has no imports.
    hasModuleSyntax: true,
    hasErrors: false,
    topLevelUses: [],
    bareReferences: [],
    memberRefs: [],
    // Marker for the confidence file branch: a component file never
    // gets a file finding of its own (see the header comment).
    isSvelteFile: true,
  };
  const bare = new Set();
  const member = new Set();
  const topLevel = new Set();

  let m;
  SCRIPT_RE.lastIndex = 0;
  while ((m = SCRIPT_RE.exec(src)) !== null) {
    const attrs = m[1] || '';
    const block = m[2] || '';
    // Byte offset of the block content: right after the opening tag's `>`.
    const contentStart = m.index + m[0].indexOf('>') + 1;
    const lineOff = src.slice(0, contentStart).split('\n').length - 1;
    let parsed;
    try {
      parsed = parseJsTs(file, block, isTsScript(attrs) ? '.ts' : '.js');
    } catch (_) {
      parsed = null;
    }
    if (!parsed) {
      result.hasErrors = true;
      continue;
    }
    // parse-js.js pass 0 already drops imports/definitions of a block
    // with syntax errors and keeps only its strings — mirror that
    // here by taking whatever the block parse returned, strings
    // included, and flagging the file.
    if (parsed.hasErrors) result.hasErrors = true;
    for (const imp of parsed.imports || []) {
      result.imports.push({ ...imp, range: offsetRange(imp.range, contentStart, lineOff) });
    }
    for (const d of parsed.dynamicImports || []) result.dynamicImports.push(d);
    for (const s of parsed.strings || []) result.strings.push(s);
    for (const r of parsed.references || []) result.references.add(r);
    for (const c of parsed.calls || []) {
      result.calls.push({
        ...c,
        line: typeof c.line === 'number' ? c.line + lineOff : c.line,
        startIndex: typeof c.startIndex === 'number' ? c.startIndex + contentStart : c.startIndex,
      });
    }
    for (const b of parsed.bareReferences || []) bare.add(b);
    for (const m of parsed.memberRefs || []) member.add(m);
    for (const t of parsed.topLevelUses || []) topLevel.add(t);
    if (parsed.dynamic) result.dynamic = true;
    for (const r of parsed.dynamicReasons || []) result.dynamicReasons.push(r);
    if (parsed.hasJsx) result.hasJsx = true;
  }
  result.bareReferences = [...bare].sort();
  result.memberRefs = [...member].sort();
  result.topLevelUses = [...topLevel].sort();
  return result;
}

module.exports = { parseSvelte };
