'use strict';

/**
 * Vue single-file-component parsing (batch 116).
 *
 * A `.vue` file is a template plus one or two `<script>` blocks
 * (`<script setup>` and/or a plain `<script>`). Before this file
 * existed a `.vue` file was unparsed text: its explicit imports
 * created no graph edge (a helper imported only from a page
 * survived as REVIEW through the raw-text string net, never live),
 * and a dead component produced no finding at all (measured
 * 2026-12-16 on the Nuxt probe at
 * hidden_files/nuxt-measure-2026-12-16/: `pageHelper`, imported
 * only from `pages/index.vue`, graded REVIEW; the planted
 * `DeadWidget.vue` was invisible).
 *
 * The parse mirrors parse-svelte.js in shape: each script block is
 * parsed with the JS/TS tree-sitter parser and merged into one
 * record shaped like parse-js.js, with positions rebased onto the
 * file. Definitions and exports are dropped — a component's
 * script-setup bindings are component-internal (the template uses
 * them in ways a per-definition scope cannot grade safely), so a
 * `.vue` file contributes no symbol findings of its own. What it
 * does contribute:
 *
 * - its script imports, dynamic imports, calls and string
 *   literals, so explicit imports edge like any JS file's;
 * - `vueBoundNames`: the names the script blocks bind at top
 *   level (import locals and top-level definitions). The Nuxt
 *   auto-import credit in graph.js subtracts them, so a local
 *   `const slugify = ...` shadows the auto-import exactly as it
 *   does in a parsed `.ts` file;
 * - template evidence: `vueTags` (component tags, PascalCase —
 *   `<my-button>` and `<MyButton>` are the same component) and
 *   the identifiers of template expressions (`{{ }}`, `:bind`,
 *   `@event`, `v-*` directive values), parsed as JS expressions
 *   so a member access (`counter.count`) and an object key
 *   (`{ active: isActive }`) are not bare references. Template
 *   identifiers join `references` / `bareReferences` /
 *   `memberRefs` / `calls`, so an import used only in markup
 *   counts as used, and an auto-imported name used only in
 *   markup earns its credit. `v-for` loop variables and slot
 *   props join `vueBoundNames` — they are template locals.
 *
 * File grading: unlike `.svelte`, a `.vue` file CAN be a dead
 * file. Vue/Nuxt load components through static edges this parse
 * now records — explicit imports, Nuxt's component registry
 * (template tags, credited in graph.js), and framework-loaded
 * paths (pages, layouts, app.vue — entries in discover.js) — so
 * an unimported, untagged, non-entry component is dead code the
 * graph can prove. Dynamic loading (`<component :is>`, a string
 * component name) leaves a string mention, which holds the file
 * at REVIEW, never SAFE. confidence.js therefore does not exempt
 * `.vue` files from the file branch or from dead-cycle seeding.
 *
 * Scope, stated honestly:
 * - A `</script>` sequence inside a script string literal ends
 *   the block early for the regex below; the block then fails to
 *   parse and its imports are dropped (parse-js.js pass 0), while
 *   its string literals are still indexed. Same fail-open as an
 *   unparseable JS file and as parse-svelte.js.
 * - Template expressions are parsed per expression; one that
 *   parses neither as a parenthesised expression nor as
 *   statements falls back to an identifier scan that skips
 *   member names. A template expression naming a component
 *   through a string (`:is="'MyButton'"`) is a string mention,
 *   not a tag edge.
 * - `<style>` blocks and HTML comments contribute nothing.
 * - A `.vue` file with no script block (template only) still
 *   parses: its tags and expressions are its evidence.
 */

const { parseJsTs } = require('./parse-js');

// `<script>`, `<script setup>`, `<script lang="ts">` — attributes
// in any order, either quote style. Non-greedy body: the first
// `</script>` ends the block.
const SCRIPT_RE = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const STYLE_RE = /<style\b[^>]*>[\s\S]*?<\/style\s*>/gi;
const COMMENT_RE = /<!--[\s\S]*?-->/g;

// Tags that are never component references: native HTML elements
// are excluded by shape (a component tag is PascalCase or
// hyphenated), and these Vue/Nuxt built-ins are excluded by name.
const BUILTIN_TAGS = new Set([
  'template', 'slot', 'component', 'transition', 'transition-group',
  'keep-alive', 'teleport', 'suspense',
]);

function scriptExt(attrs) {
  const m = /\blang\s*=\s*["']([^"']+)["']/.exec(attrs || '');
  const lang = m ? m[1].toLowerCase() : '';
  if (lang === 'ts' || lang === 'typescript') return '.ts';
  if (lang === 'tsx') return '.tsx';
  if (lang === 'jsx') return '.jsx';
  return '.js';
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

// `my-button` -> `MyButton`; `MyButton` stays `MyButton`.
function pascalCaseTag(tag) {
  return tag.split('-').filter(Boolean)
    .map((p) => p[0].toUpperCase() + p.slice(1)).join('');
}

function isComponentTag(rawTag) {
  if (BUILTIN_TAGS.has(rawTag.toLowerCase())) return false;
  if (/^[A-Z]/.test(rawTag)) return true; // PascalCase
  return rawTag.includes('-'); // kebab-case custom element
}

// Identifiers of an expression that parses as neither form: every
// identifier not immediately preceded by a dot (a member name is
// not a bare reference). Object keys may slip through — this is
// the fallback, not the main path.
function fallbackIdentifiers(expr) {
  const out = new Set();
  for (const m of String(expr).matchAll(/[A-Za-z_$][\w$]*/g)) {
    let i = m.index - 1;
    while (i >= 0 && /\s/.test(expr[i])) i--;
    if (i >= 0 && expr[i] === '.') continue;
    out.add(m[0]);
  }
  return out;
}

// The identifiers bound by a `v-for` left side: `item in items`,
// `(item, index) of items`, `{ id } in items` — the loop variables
// are template locals, so they shadow auto-imports inside the
// loop body.
function vForBoundNames(value) {
  const m = String(value).match(/^\s*(?:\(([^)]*)\)|([A-Za-z_$][\w$]*)|(\{[^}]*\}|\[[^\]]*\]))\s+(?:in|of)\s+/);
  if (!m) return [];
  const left = m[1] || m[2] || m[3] || '';
  return [...left.matchAll(/[A-Za-z_$][\w$]*/g)].map((x) => x[0]);
}

function parseVue(file, src) {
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
    // A component is a module by construction: it is compiled to
    // ESM and never a classic script, even when it has no imports.
    hasModuleSyntax: true,
    hasErrors: false,
    topLevelUses: [],
    bareReferences: [],
    memberRefs: [],
    // Marker for confidence.js / graph.js: a parsed Vue SFC.
    isVueFile: true,
    vueBoundNames: [],
    vueTags: [],
  };
  const bare = new Set();
  const member = new Set();
  const topLevel = new Set();
  const bound = new Set();
  const tags = new Set();

  const mergeParsed = (parsed, byteOff, lineOff, collectBound) => {
    if (!parsed) return;
    if (parsed.hasErrors) result.hasErrors = true;
    for (const imp of parsed.imports || []) {
      result.imports.push({ ...imp, range: offsetRange(imp.range, byteOff, lineOff) });
      for (const n of imp.names || []) bound.add(n.local);
    }
    for (const d of parsed.dynamicImports || []) result.dynamicImports.push(d);
    for (const s of parsed.strings || []) result.strings.push(s);
    for (const r of parsed.references || []) result.references.add(r);
    for (const c of parsed.calls || []) {
      result.calls.push({
        ...c,
        line: typeof c.line === 'number' ? c.line + lineOff : c.line,
        startIndex: typeof c.startIndex === 'number' ? c.startIndex + byteOff : c.startIndex,
      });
    }
    for (const b of parsed.bareReferences || []) bare.add(b);
    for (const m of parsed.memberRefs || []) member.add(m);
    for (const t of parsed.topLevelUses || []) topLevel.add(t);
    if (parsed.dynamic) result.dynamic = true;
    for (const r of parsed.dynamicReasons || []) result.dynamicReasons.push(r);
    if (parsed.hasJsx) result.hasJsx = true;
    if (collectBound) {
      // Top-level bindings shadow auto-imports (the batch-115
      // rule for parsed JS/TS): a method or class member binds
      // nothing at module scope, so it never shadows.
      for (const d of parsed.definitions || []) {
        if (!d.local && d.kind !== 'method' && !d.className) bound.add(d.name);
      }
    }
  };

  // --- script blocks ---
  let m;
  SCRIPT_RE.lastIndex = 0;
  while ((m = SCRIPT_RE.exec(src)) !== null) {
    const attrs = m[1] || '';
    const block = m[2] || '';
    const contentStart = m.index + m[0].indexOf('>') + 1;
    const lineOff = src.slice(0, contentStart).split('\n').length - 1;
    let parsed = null;
    try {
      parsed = parseJsTs(file, block, scriptExt(attrs));
    } catch (_) {
      parsed = null;
    }
    if (!parsed) {
      result.hasErrors = true;
      continue;
    }
    mergeParsed(parsed, contentStart, lineOff, true);
  }

  // --- template ---
  // Everything that is not a script or style block: the template
  // markup, including nested <template> tags (a non-greedy
  // <template>...</template> match would end at the first nested
  // close). HTML comments name nothing.
  const templateText = src
    .replace(SCRIPT_RE, ' ')
    .replace(STYLE_RE, ' ')
    .replace(COMMENT_RE, ' ');

  for (const t of templateText.matchAll(/<\/?([A-Za-z][\w.-]*)/g)) {
    if (isComponentTag(t[1])) tags.add(pascalCaseTag(t[1]));
  }
  // A tag is also a reference to an imported component binding
  // (`<MyButton>` uses the `MyButton` import local), so tags join
  // the reference set the dead-import check reads.
  for (const tag of tags) result.references.add(tag);

  const expressions = [];
  for (const e of templateText.matchAll(/\{\{([\s\S]*?)\}\}/g)) expressions.push(e[1]);
  for (const e of templateText.matchAll(/\s([:@#][\w.-]+|v-[\w.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const attr = e[1];
    const value = e[2] ?? e[3] ?? '';
    if (attr === 'v-for') {
      for (const name of vForBoundNames(value)) bound.add(name);
      const rhs = value.replace(/^\s*(?:\([^)]*\)|[A-Za-z_$][\w$]*|\{[^}]*\}|\[[^\]]*\])\s+(?:in|of)\s+/, '');
      expressions.push(rhs);
    } else if (attr.startsWith('#') || attr === 'v-slot') {
      // Slot props bind template locals (`#default="{ row }"`).
      for (const name of fallbackIdentifiers(value)) bound.add(name);
    } else {
      expressions.push(value);
    }
  }

  for (const expr of expressions) {
    const trimmed = String(expr).trim();
    if (!trimmed) continue;
    // A template expression is a JS expression; an event handler
    // may hold statements. Try the parenthesised form first (an
    // object literal parses as an object, not a block), then the
    // statement form; merge whichever parses clean. Positions
    // inside a template expression point nowhere a --fix range
    // needs, so they merge unrebased.
    let parsed = null;
    try { parsed = parseJsTs(file, `(${trimmed})`, '.ts'); } catch (_) { parsed = null; }
    if (!parsed || parsed.hasErrors) {
      try { parsed = parseJsTs(file, trimmed, '.ts'); } catch (_) { parsed = null; }
    }
    if (parsed && !parsed.hasErrors) {
      const before = {
        imports: result.imports.length,
        dynamicImports: result.dynamicImports.length,
      };
      mergeParsed(parsed, 0, 0, false);
      // An expression holds no import statement; if the statement
      // form produced one the text was not a template expression
      // at all — drop it rather than invent an edge.
      result.imports.length = before.imports;
      result.dynamicImports.length = before.dynamicImports;
    } else {
      for (const id of fallbackIdentifiers(trimmed)) {
        result.references.add(id);
        bare.add(id);
      }
      for (const s of trimmed.matchAll(/'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"/g)) {
        result.strings.push(s[1] ?? s[2] ?? '');
      }
    }
  }

  result.bareReferences = [...bare].sort();
  result.memberRefs = [...member].sort();
  result.topLevelUses = [...topLevel].sort();
  result.vueBoundNames = [...bound].sort();
  result.vueTags = [...tags].sort();
  return result;
}

module.exports = { parseVue };
