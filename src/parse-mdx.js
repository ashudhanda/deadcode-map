'use strict';

/**
 * MDX parsing (batch 119).
 *
 * An `.mdx` file is Markdown plus ESM `import` / `export`
 * statements and JSX. Before this file existed a `.mdx` file was
 * not a code file at all: a component imported only from an MDX
 * page graded file + symbol SAFE — a `--fix` deletes a live
 * component (measured 2026-12-17 on the Gatsby probe at
 * hidden_files/gatsby-measure-2026-12-17/: `MdxOnly`, imported
 * only from `src/pages/mdx-page.mdx`, graded SAFE).
 *
 * The parse mirrors parse-vue.js in shape: the ESM statements are
 * extracted and parsed with the JS/TS tree-sitter parser (as
 * `.tsx`, so a `Head` export returning JSX parses), merged into
 * one record shaped like parse-js.js with positions rebased onto
 * the file, so dead-import findings and `--fix` work inside MDX.
 * Definitions are dropped — MDX top-level bindings are module
 * scope for the body expressions, which this parse records as
 * references, so a per-definition scope cannot grade them
 * safely; a `.mdx` file contributes no symbol findings of its
 * own. What it does contribute:
 *
 * - its ESM imports, dynamic imports, calls and string
 *   literals, so explicit imports edge like any JS file's;
 * - body evidence: JSX component tags (`<Widget />`, member
 *   tags credit their root) and the identifiers of `{...}`
 *   expressions, parsed as JS expressions so a member access
 *   and an object key are not bare references. A tag or
 *   expression identifier joins `references`, so an import used
 *   only in markup counts as used.
 * - every imported local name joins `references` too: MDX
 *   compiles the file to a component whose module scope is the
 *   JSX runtime's scope, and `MDXProvider` `components` maps
 *   resolve element names against it at render time, so an
 *   import the prose never names can still be the component a
 *   mapped element renders. Usage detection over prose is
 *   incomplete, so the import itself is the credit — the
 *   documented over-keep (an MDX import nothing renders still
 *   credits its target; the alternative deletes live
 *   components, measured on the probe above).
 *
 * File grading: a `.mdx` file never gets a file finding of its
 * own (confidence.js, the `.svelte` ruling). MDX content files
 * are rendered through GraphQL by templates that never import
 * them, and MDX components load dynamically, so an unimported
 * `.mdx` file cannot be proven dead from the import graph. Its
 * imports still edge. An MDX page under `src/pages/` is a
 * Gatsby entry when gatsby-plugin-mdx is in the composition
 * (discover.js), so it is reachable like any page.
 *
 * Scope, stated honestly:
 * - ESM extraction is line-based: a statement starts at a line
 *   beginning `import` / `export` (outside fenced code and
 *   frontmatter) and runs until its brackets balance. An
 *   `import` inside a JSX expression or a template literal in
 *   prose is not extracted.
 * - Fenced code blocks, inline code, HTML comments and YAML
 *   frontmatter contribute nothing — code in a fence is
 *   documentation, not a reference.
 * - Prose mentions never count: the body evidence is tags and
 *   expressions only, so the word Widget in a sentence credits
 *   nothing.
 */

const { parseJsTs } = require('./parse-js');

function offsetRange(range, byteOff, lineOff) {
  if (!range) return range;
  return {
    startIndex: range.startIndex + byteOff,
    endIndex: range.endIndex + byteOff,
    startLine: range.startLine + lineOff,
    endLine: range.endLine + lineOff,
  };
}

// Identifiers of an expression that parses as neither form: every
// identifier not immediately preceded by a dot (a member name is
// not a bare reference). Object keys may slip through — this is
// the fallback, not the main path (same as parse-vue.js).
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

// Blank YAML frontmatter, fenced code blocks, inline code and
// HTML comments, preserving offsets and line breaks so positions
// stay true. Returns the blanked text; ESM extraction and body
// evidence both read it, so a fenced `import` line is invisible
// to both.
function blankNonCode(src) {
  const out = src.split('');
  const blankRange = (start, end) => {
    for (let i = start; i < end && i < out.length; i++) {
      if (out[i] !== '\n') out[i] = ' ';
    }
  };
  let text = src;
  // Frontmatter: a leading --- block.
  const fm = text.match(/^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n/);
  if (fm) blankRange(0, fm[0].length);
  text = out.join('');
  // Fenced code: ``` or ~~~ fences, line-anchored.
  const fenceRe = /^[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]{0,3}\1[ \t]*$/gm;
  for (const m of text.matchAll(fenceRe)) blankRange(m.index, m.index + m[0].length);
  text = out.join('');
  // HTML comments.
  for (const m of text.matchAll(/<!--[\s\S]*?-->/g)) blankRange(m.index, m.index + m[0].length);
  text = out.join('');
  // Inline code spans (single backtick runs not part of a fence;
  // fences are already blank).
  for (const m of text.matchAll(/`[^`\n]*`/g)) blankRange(m.index, m.index + m[0].length);
  return out.join('');
}

// Extract ESM statements: { text, startIndex, startLine } per
// statement. A statement starts at a line whose first token is
// `import` or `export` and runs until brackets balance at a
// line end (a trailing semicolon is not required — MDX ESM
// follows JS ASI closely enough for statement shapes here).
function extractEsm(blanked) {
  const statements = [];
  const lines = blanked.split('\n');
  let lineStart = 0;
  let current = null;
  const flush = (endIndex) => {
    if (current) {
      statements.push({ text: blanked.slice(current.startIndex, endIndex), startIndex: current.startIndex, startLine: current.startLine });
      current = null;
    }
  };
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const lineEnd = lineStart + line.length;
    if (!current) {
      if (/^[ \t]*(?:import|export)\b/.test(line) && !/^[ \t]*export\s+default\s+function\s*\(/.test(line)) {
        current = { startIndex: lineStart + (line.length - line.trimStart().length), startLine: li + 1, depth: 0, inTemplate: false };
      } else {
        lineStart = lineEnd + 1;
        continue;
      }
    }
    // Track bracket depth and template literals across the line.
    let i = current.startIndex === lineStart + (line.length - line.trimStart().length) && li + 1 === current.startLine
      ? current.startIndex - lineStart
      : 0;
    for (; i < line.length; i++) {
      const c = line[i];
      if (current.inTemplate) {
        if (c === '\\') i++;
        else if (c === '`') current.inTemplate = false;
        continue;
      }
      if (c === "'" || c === '"') {
        i++;
        while (i < line.length && line[i] !== c) {
          if (line[i] === '\\') i++;
          i++;
        }
        continue;
      }
      if (c === '`') { current.inTemplate = true; continue; }
      if (c === '{' || c === '(' || c === '[') current.depth++;
      else if (c === '}' || c === ')' || c === ']') current.depth--;
    }
    if (current.depth <= 0 && !current.inTemplate) flush(lineEnd);
    lineStart = lineEnd + 1;
  }
  flush(blanked.length);
  return statements;
}

// The `{...}` expressions of the MDX body, brace-matched with
// string/template awareness. JSX attribute expressions and
// expression containers both surface here; a `{` inside an ESM
// statement is skipped by blanking ESM ranges first.
function bodyExpressions(text) {
  const exprs = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c !== '{') continue;
    let depth = 0;
    let j = i;
    for (; j < text.length; j++) {
      const d = text[j];
      if (d === "'" || d === '"' || d === '`') {
        j++;
        while (j < text.length && text[j] !== d) {
          if (text[j] === '\\') j++;
          j++;
        }
        continue;
      }
      if (d === '{') depth++;
      else if (d === '}') {
        depth--;
        if (depth === 0) break;
      }
    }
    if (j >= text.length) break;
    exprs.push(text.slice(i + 1, j));
    i = j;
  }
  return exprs;
}

function parseMdx(file, src) {
  const result = {
    language: 'js',
    isMdxFile: true,
    definitions: [],
    imports: [],
    dynamicImports: [],
    references: new Set(),
    bareReferences: [],
    memberRefs: [],
    topLevelUses: [],
    calls: [],
    strings: [],
    dynamic: false,
    dynamicReasons: [],
    hasJsx: true,
    hasErrors: false,
    receiverAssignments: {},
  };
  const bare = new Set();
  const member = new Set();
  const topLevel = new Set();

  const mergeParsed = (parsed, byteOff, lineOff) => {
    for (const imp of parsed.imports || []) {
      result.imports.push({ ...imp, range: offsetRange(imp.range, byteOff, lineOff) });
    }
    for (const dyn of parsed.dynamicImports || []) result.dynamicImports.push(dyn);
    for (const r of parsed.references || []) result.references.add(r);
    for (const s of parsed.strings || []) result.strings.push(s);
    for (const c of parsed.calls || []) {
      result.calls.push({
        ...c,
        range: offsetRange(c.range, byteOff, lineOff),
        startIndex: typeof c.startIndex === 'number' ? c.startIndex + byteOff : c.startIndex,
      });
    }
    for (const b of parsed.bareReferences || []) bare.add(b);
    for (const m of parsed.memberRefs || []) member.add(m);
    for (const t of parsed.topLevelUses || []) topLevel.add(t);
    if (parsed.dynamic) result.dynamic = true;
    for (const r of parsed.dynamicReasons || []) result.dynamicReasons.push(r);
  };

  const blanked = blankNonCode(src);
  const statements = extractEsm(blanked);

  // Imported local names credit their targets (see the header:
  // the MDX module scope is the JSX runtime's scope, and
  // MDXProvider component maps resolve against it at render
  // time, so the import itself is the credit).
  const creditImports = () => {
    for (const imp of result.imports) {
      for (const n of imp.names || []) {
        if (n.local && n.local !== '*') {
          result.references.add(n.local);
          bare.add(n.local);
        }
      }
    }
  };

  // --- ESM statements ---
  const esmRanges = [];
  for (const stmt of statements) {
    esmRanges.push([stmt.startIndex, stmt.startIndex + stmt.text.length]);
    let parsed = null;
    try {
      parsed = parseJsTs(file, stmt.text, '.tsx');
    } catch (_) {
      parsed = null;
    }
    if (!parsed) {
      result.hasErrors = true;
      continue;
    }
    mergeParsed(parsed, stmt.startIndex, stmt.startLine - 1);
  }
  creditImports();

  // --- body evidence ---
  // Blank the ESM ranges so statement braces are not read as
  // body expressions.
  const bodyChars = blanked.split('');
  for (const [start, end] of esmRanges) {
    for (let i = start; i < end && i < bodyChars.length; i++) {
      if (bodyChars[i] !== '\n') bodyChars[i] = ' ';
    }
  }
  const body = bodyChars.join('');

  // JSX component tags: PascalCase roots (`<Widget>`, `<Foo.Bar>`
  // credits Foo). Lowercase tags are HTML elements, not bindings.
  for (const t of body.matchAll(/<\/?([A-Z][\w$]*)/g)) {
    result.references.add(t[1]);
    bare.add(t[1]);
  }

  for (const expr of bodyExpressions(body)) {
    const trimmed = String(expr).trim();
    if (!trimmed) continue;
    let parsed = null;
    try { parsed = parseJsTs(file, `(${trimmed})`, '.tsx'); } catch (_) { parsed = null; }
    if (!parsed || parsed.hasErrors) {
      try { parsed = parseJsTs(file, trimmed, '.tsx'); } catch (_) { parsed = null; }
    }
    if (parsed && !parsed.hasErrors) {
      const before = {
        imports: result.imports.length,
        dynamicImports: result.dynamicImports.length,
      };
      mergeParsed(parsed, 0, 0);
      // A body expression holds no import statement; if the
      // statement form produced one the text was not an
      // expression at all — drop it rather than invent an edge.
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
  return result;
}

module.exports = { parseMdx };
