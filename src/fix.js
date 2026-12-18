'use strict';

/**
 * --fix: delete SAFE findings only (or SAFE + REVIEW when opts.includeReview
 * is explicitly true), one file at a time.
 *
 * Deletions use parse-time byte ranges, merged safely to prevent partial
 * overlap corruption, preserving the file's original line endings (LF/CRLF).
 * Dead files are unlinked. Dead imports remove either the whole statement
 * (when all bound specifiers are dead) or only the unused specifiers.
 */

const fs = require('fs');
const path = require('path');

const { hasSyntaxErrors: hasJsSyntaxErrors } = require('./parse-js');
const { hasSyntaxErrors: hasPySyntaxErrors } = require('./parse-py');
const { hasSyntaxErrors: hasJavaSyntaxErrors } = require('./parse-java');
const { hasSyntaxErrors: hasKotlinSyntaxErrors } = require('./parse-kotlin');

const ID_CHAR = 'A-Za-z0-9_$';

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Separator-aware root-containment check (defence in depth against the
 * workspace-traversal class behind Knip CVE-2026-120325, where a finding
 * path escaping the scanned root could make --fix delete or overwrite
 * files outside the repo).
 *
 * Findings' paths are built from walked files only, so they should never
 * escape the root by construction — but --fix must never delete on trust
 * alone. A bare `startsWith(root)` is NOT enough: it would admit the
 * sibling `/data/project-evil` for root `/data/project`. The check uses
 * `path.relative` and refuses when the target is `..` or starts with
 * `..` + separator. A file literally named `..evil` inside the root has
 * relative path `..evil` (no separator after `..`), so it still fixes.
 */
function isWithinRoot(root, abs) {
  const rel = path.relative(root, abs);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`);
}

/**
 * Safety net for --fix: does the edited content still parse?
 *
 * Re-parses `newSrc` with the file's own language parser (full tree
 * walk — ERROR or MISSING nodes, anonymous children included). Returns
 * true when the result parses, OR when the check cannot judge the file:
 * unknown extension, or the ORIGINAL already fails the check (a file
 * the tool cannot judge must not block a fix — it just loses the net).
 * Only a file that parsed before and fails after is refused, and the
 * caller rolls it back instead of writing it.
 *
 * `node --check` is deliberately NOT used here: it rejects valid ESM
 * `.js` files under a CommonJS package.json (`export` is unexpected
 * there) and valid `.ts` files (type syntax), so it would roll back
 * good fixes. The tree-sitter check judges syntax only, which is
 * exactly what a deletion can break.
 */
function resultParses(abs, origSrc, newSrc) {
  let check = null;
  const ext = path.extname(abs);
  if (ext === '.ts' || ext === '.tsx' || ext === '.mts' || ext === '.cts') check = (s) => !hasJsSyntaxErrors(s, ext);
  else if (ext === '.js' || ext === '.mjs' || ext === '.cjs' || ext === '.jsx') check = (s) => !hasJsSyntaxErrors(s, '.js');
  else if (ext === '.py') check = (s) => !hasPySyntaxErrors(s);
  else if (ext === '.java') check = (s) => !hasJavaSyntaxErrors(s);
  else if (ext === '.kt' || ext === '.kts') check = (s) => !hasKotlinSyntaxErrors(s);
  else return true;
  if (!check(origSrc)) return true;
  return check(newSrc);
}

// --- Export-aware deletion (JS/TS only) ---
//
// Deleting an exported definition must remove the `export` with it.
// The definition's own range never includes the `export` keyword
// (tree-sitter's export_statement wraps the declaration), so the old
// code deleted `function deadA(){...}` and left a stray `export`
// behind, which then attached to the next statement
// (`export console.log(...)`) and broke the file. The same applies to
// `export { dead }` lists and `module.exports = { dead }` objects:
// removing the definition must also remove its name from the list, or
// the file breaks with a ReferenceError at runtime.

// Index just past the string literal starting at `i` (src[i] is the
// opening quote), or -1 when it never closes. Template literals follow
// ${ } interpolation as code (braces inside it are counted), and nested
// strings inside an interpolation are skipped the same way.
function skipStringLiteral(src, i, end) {
  const quote = src[i];
  i += 1;
  while (i < end) {
    if (src[i] === '\\') { i += 2; continue; }
    if (quote === '`' && src[i] === '$' && src[i + 1] === '{') {
      let d = 1;
      i += 2;
      while (i < end && d > 0) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === "'" || src[i] === '"' || src[i] === '`') {
          const after = skipStringLiteral(src, i, end);
          if (after === -1) return -1;
          i = after;
          continue;
        }
        if (src[i] === '{') d += 1;
        else if (src[i] === '}') d -= 1;
        i += 1;
      }
      if (d > 0) return -1;
      continue;
    }
    if (src[i] === quote) return i + 1;
    i += 1;
  }
  return -1;
}

// Split the top level of the `{ ... }` span starting at `open` (the
// index of `{`) into comma-separated chunks. Returns an array of
// [startIndex, endIndex] chunk ranges (without the commas, without the
// surrounding braces), or null when the braces cannot be scanned
// safely. Strings (including template literals with ${}
// interpolation), comments, and nested (), [], {} are skipped /
// counted, so commas inside them never split a chunk.
function splitTopLevelChunks(src, open, end) {
  const chunks = [];
  let depth = 0;
  let chunkStart = open + 1;
  let i = open + 1;
  while (i < end) {
    const c = src[i];
    if (c === "'" || c === '"' || c === '`') {
      const after = skipStringLiteral(src, i, end);
      if (after === -1) return null;
      i = after;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < end && src[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const close = src.indexOf('*/', i + 2);
      if (close === -1) return null;
      i = close + 2;
      continue;
    }
    if (c === '{' || c === '[' || c === '(') { depth += 1; i += 1; continue; }
    if (c === '}' || c === ']' || c === ')') {
      if (depth === 0) {
        if (c !== '}') return null;
        chunks.push([chunkStart, i]);
        return chunks;
      }
      depth -= 1;
      i += 1;
      continue;
    }
    if (c === ',' && depth === 0) {
      chunks.push([chunkStart, i]);
      i += 1;
      chunkStart = i;
      continue;
    }
    i += 1;
  }
  return null;
}

// The local name a top-level chunk of an `export { ... }` clause binds:
// `foo` -> foo, `foo as bar` -> foo, `type Foo` -> Foo. Returns null
// when the chunk is not a plain specifier.
function exportSpecifierLocal(chunkText) {
  const t = chunkText.trim().replace(/^type\s+/, '');
  const m = t.match(/^([A-Za-z_$][\w$]*)\s*(?:as\s+[A-Za-z_$][\w$]*)?$/);
  return m ? m[1] : null;
}

// The names a top-level chunk of a `module.exports = { ... }` object
// binds: `{ dead }` -> ['dead'], `{ dead: deadFn }` -> ['dead',
// 'deadFn'] (the key AND the value when the value is a bare
// identifier — deleting the definition behind the value must remove
// the property, or the value dangles), `{ 'dead': fn }` -> ['dead'].
// Methods (`dead() {}`) and spreads (`...other`) bind nothing here —
// methods are deleted by their own definition range, spreads are not
// definitions.
function objectPropertyNames(chunkText) {
  const t = chunkText.trim();
  let m = t.match(/^([A-Za-z_$][\w$]*)\s*$/);
  if (m) return [m[1]];
  m = t.match(/^([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*)\s*$/);
  if (m) return [m[1], m[2]];
  m = t.match(/^([A-Za-z_$][\w$]*)\s*:/);
  if (m) return [m[1]];
  m = t.match(/^'([^']*)'\s*:/) || t.match(/^"([^"]*)"\s*:/);
  return m ? [m[1]] : [];
}

// What else must be deleted alongside an exported definition `def`.
// Returns { statement, extra, skip, subsumesDef }:
// - statement: a [start, end] range deleting an entire export
//   statement (inline declaration export, `export default foo;`, or a
//   clause whose only specifier is this definition).
// - extra: raw [start, end] ranges to delete in addition to the
//   definition (one export-list specifier, or one module.exports
//   property). The caller wraps them in commaRange.
// - subsumesDef: true only when the definition lives INSIDE the
//   statement range (inline declaration export) — then deleting the
//   statement deletes the definition too, and the caller must NOT
//   delete the definition separately. A clause or `export default
//   foo;` statement does NOT contain the definition, so the caller
//   still deletes it by the normal path.
// - skip: a human-readable reason when the export cannot be removed
//   safely — the caller must skip the finding instead of deleting.
function exportDeletionFor(def, info, src, slated) {
  const entries = (info.parsed.exports || []).filter((e) => !e.reExport && e.local === def.name);
  if (!entries.length) return { statement: null, extra: [], skip: null, subsumesDef: false };
  const extra = [];
  for (const e of entries) {
    const text = src.slice(e.range.startIndex, e.range.endIndex);
    if (/^module\.exports\s*=\s*\{/.test(text)) {
      // `module.exports = { dead, live }`: remove just the property.
      const open = text.indexOf('{');
      if (open === -1) return { statement: null, extra: [], skip: `could not locate ${def.name} in the module.exports object — remove it by hand`, subsumesDef: false };
      const chunks = splitTopLevelChunks(src, e.range.startIndex + open, e.range.endIndex);
      if (!chunks) return { statement: null, extra: [], skip: `could not scan the module.exports object safely — remove ${def.name} by hand`, subsumesDef: false };
      const hit = chunks.find(([s, en]) => objectPropertyNames(src.slice(s, en)).includes(def.name));
      if (!hit) return { statement: null, extra: [], skip: `could not locate ${def.name} in the module.exports object — remove it by hand`, subsumesDef: false };
      extra.push(hit);
      continue;
    }
    if (/^(?:module\.exports|exports)\.[A-Za-z_$][\w$]*\s*=/.test(text)) {
      // `exports.dead = deadFn` / `module.exports.dead = deadFn`: the
      // whole statement exports only this definition — delete it with
      // the definition. Refuse when the assignment shares its line
      // with other code (a comma sequence, a one-line `if`), where
      // deleting to end-of-line would eat live code.
      const lineStart = src.lastIndexOf('\n', e.range.startIndex - 1) + 1;
      const prefix = src.slice(lineStart, e.range.startIndex);
      const lineEnd = src.indexOf('\n', e.range.endIndex);
      const rest = src.slice(e.range.endIndex, lineEnd === -1 ? src.length : lineEnd).replace(/^;/, '');
      if (!/^\s*$/.test(prefix) || !/^\s*$/.test(rest)) {
        return { statement: null, extra: [], skip: `could not remove the ${def.name} export assignment safely — it shares its line with other code; remove it by hand`, subsumesDef: false };
      }
      return { statement: [e.range.startIndex, expandToLineEnd(src, e.range.endIndex)], extra, skip: null, subsumesDef: false };
    }
    if (/^\s*export\s*\{/.test(text)) {
      // `export { dead, live }`: remove just the specifier.
      const open = text.indexOf('{');
      const chunks = splitTopLevelChunks(src, e.range.startIndex + open, e.range.endIndex);
      if (!chunks) return { statement: null, extra: [], skip: `could not scan the export list safely — remove ${def.name} by hand`, subsumesDef: false };
      const named = chunks.filter(([s, en]) => exportSpecifierLocal(src.slice(s, en)) !== null);
      const hit = chunks.find(([s, en]) => exportSpecifierLocal(src.slice(s, en)) === def.name);
      if (!hit) return { statement: null, extra: [], skip: `could not locate ${def.name} in the export list — remove it by hand`, subsumesDef: false };
      if (named.length === 1) {
        // Last specifier: the whole statement exports nothing else —
        // but the definition lives elsewhere, so it still needs its
        // own deletion below.
        return { statement: [e.range.startIndex, expandToLineEnd(src, e.range.endIndex)], extra, skip: null, subsumesDef: false };
      }
      extra.push(hit);
      continue;
    }
    if (/^\s*export\s+default\s+[A-Za-z_$][\w$]*\s*;?\s*$/.test(text)) {
      // `export default foo;`: the statement only names the definition,
      // which lives elsewhere — it still needs its own deletion below.
      return { statement: [e.range.startIndex, expandToLineEnd(src, e.range.endIndex)], extra, skip: null, subsumesDef: false };
    }
    // Inline declaration export (`export function foo`, `export const
    // foo`, `export default function foo`, ...): the definition lives
    // inside the export statement, so deleting the whole statement
    // deletes the definition too — unless only some declarators of a
    // multi-declarator statement are slated, in which case the
    // `export` keyword must stay and the normal path removes just the
    // declarator.
    if (def.range.startIndex >= e.range.startIndex && def.range.endIndex <= e.range.endIndex) {
      if (def.multiDeclarator && def.statementRange) {
        const siblings = info.parsed.definitions.filter((d) => d.statementRange
          && d.statementRange.startIndex === def.statementRange.startIndex
          && d.statementRange.endIndex === def.statementRange.endIndex);
        const allSlated = siblings.length > 1 && siblings.every((s) => slated.has(`${s.name}:${s.startLine}`));
        if (!allSlated) continue;
      }
      return { statement: [e.range.startIndex, expandToLineEnd(src, e.range.endIndex)], extra, skip: null, subsumesDef: true };
    }
    // An export entry that names the definition but is none of the
    // shapes above (e.g. `export default <expression>` naming it):
    // the statement is a use, not the definition — leave it alone.
  }
  return { statement: null, extra, skip: null, subsumesDef: false };
}

// Why a file with a `file` finding must NOT be unlinked. Returns a
// human-readable reason, or null when unlinking is safe.
//
// A file finding only says "nothing imports this file" — it does not
// say the file holds no live code. Three shapes of live code survive
// in such files, and deleting the file would delete them:
// 1. KEEP findings in the file (when the caller passed full findings).
// 2. A live export: an exported symbol imported by a file that is NOT
//    itself being unlinked in this run, or re-exported by a surviving
//    barrel file.
// 3. Top-level code that uses a local definition which is NOT being
//    deleted (`console.log(usedA())` in a file whose only finding is
//    its dead sibling): the file runs that code on import.
// When the guard triggers, the caller deletes only the file's dead
// items and reports why the file itself was kept.
function unlinkGuard(rel, abs, info, allFindings, unlinkCandidates, graph, root, candidateNames) {
  if (allFindings.some((f) => f.file === rel && f.grade === 'KEEP')) {
    return `kept ${rel}: it still contains KEEP findings — only its dead items were removed`;
  }
  if (!info || !info.parsed) return null;
  const parsed = info.parsed;
  const toRel = (p) => path.relative(root, p);
  const usage = graph && graph.symbolUsage ? graph.symbolUsage.get(abs) : null;
  if (usage) {
    for (const e of parsed.exports || []) {
      if (e.reExport) continue;
      // Look the usage up by the LOCAL name: usage is keyed by
      // definition name, while an aliased export (`exports.live =
      // liveFn`, `export { liveFn as live }`) is named differently.
      // The old key (the export name) missed live aliased exports, so
      // the guard could let --fix unlink a file whose aliased export
      // is still imported.
      const key = e.local || e.name;
      const u = usage.get(key);
      if (!u || !u.importedBy) continue;
      for (const importer of u.importedBy) {
        if (!unlinkCandidates.has(toRel(importer))) {
          return `kept ${rel}: its export ${e.name} is still imported by ${toRel(importer)} — only its dead items were removed`;
        }
      }
    }
  }
  const reExporters = graph && graph.reExporters ? graph.reExporters.get(abs) : null;
  if (reExporters) {
    for (const exporter of reExporters) {
      if (!unlinkCandidates.has(toRel(exporter))) {
        return `kept ${rel}: it is still re-exported by ${toRel(exporter)} — only its dead items were removed`;
      }
    }
  }
  const localDefs = new Set();
  for (const d of parsed.definitions || []) {
    if (d.local === true) continue;
    localDefs.add(d.name);
  }
  const liveTopLevel = [];
  for (const name of parsed.topLevelUses || []) {
    if (localDefs.has(name) && !candidateNames.has(name)) liveTopLevel.push(name);
  }
  if (liveTopLevel.length) {
    const names = [...new Set(liveTopLevel)].join(', ');
    return `kept ${rel}: its top-level code still uses ${names} — only its dead items were removed`;
  }
  return null;
}

/** Expand an AST node end offset to include an optional trailing semicolon and newline. */
function expandToLineEnd(src, end) {
  let e = end;
  if (src[e] === ';') e += 1;
  if (src[e] === '\r' && src[e + 1] === '\n') e += 2;
  else if (src[e] === '\n') e += 1;
  return e;
}

/**
 * Merge overlapping or nested byte ranges and clamp them to [0, maxLen].
 * Returns non-overlapping ranges sorted ascending by start offset.
 */
function mergeRanges(rawRanges, maxLen) {
  const valid = [];
  for (const [rawStart, rawEnd] of rawRanges) {
    const s = Math.max(0, Math.min(maxLen, rawStart));
    const e = Math.max(0, Math.min(maxLen, rawEnd));
    if (e > s) valid.push([s, e]);
  }
  if (!valid.length) return [];
  valid.sort((a, b) => (a[0] - b[0]) || (b[1] - a[1]));

  const merged = [valid[0]];
  for (let i = 1; i < valid.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = valid[i];
    if (curr[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], curr[1]);
    } else {
      merged.push(curr);
    }
  }
  return merged;
}

/**
 * Build a regex that matches an import specifier cleanly even when it starts
 * or ends with `$` (where plain `\b` fails).
 */
function specifierMatch(lineText, spec) {
  const esc = escapeRegExp(spec);
  const lb = `(?<![${ID_CHAR}])`;
  const la = `(?![${ID_CHAR}])`;
  return lineText.match(new RegExp(`${lb}${esc}${la}\\s*,\\s*`))
    || lineText.match(new RegExp(`,\\s*${lb}${esc}${la}`))
    || lineText.match(new RegExp(`${lb}${esc}${la}`));
}

function applyFix(root, graph, findings, opts) {
  const includeReview = Boolean(opts && opts.includeReview);
  const dryRun = Boolean(opts && opts.dryRun);
  const allowedGrades = includeReview ? new Set(['SAFE', 'REVIEW']) : new Set(['SAFE']);
  const candidates = findings.filter((f) => allowedGrades.has(f.grade));

  const byFile = new Map();
  for (const f of candidates) {
    if (!byFile.has(f.file)) byFile.set(f.file, []);
    byFile.get(f.file).push(f);
  }

  const changed = [];
  const deletedFiles = [];
  let appliedCount = 0;

  // Files whose `file` finding makes them unlink candidates in this run.
  // The unlink guard needs the set: an export imported only by a file
  // that is itself being unlinked is not a live export.
  const unlinkCandidates = new Set();
  for (const [rel, items] of byFile) {
    if (items.some((f) => f.category === 'file')) unlinkCandidates.add(rel);
  }

  for (const [rel, items] of byFile) {
    const abs = path.resolve(root, rel);
    // Refuse any write outside the scanned root, before touching the
    // filesystem (covers both the unlink branch and in-place edits, and
    // the MCP fix_safe tool, which shares applyFix). The refusal is
    // reported as an error entry so the CLI prints it instead of
    // silently skipping.
    if (!isWithinRoot(root, abs)) {
      changed.push({ file: rel, removed: 0, error: `refused: ${rel} resolves outside the scanned root` });
      continue;
    }
    // A `.pyi` stub describes a compiled module (batch 75): deleting
    // stub text does not delete the compiled symbol, it breaks type
    // checking — so --fix never touches a stub file, even with
    // --include-review (the grader floors stub findings at REVIEW, so
    // plain --fix never selects them; this is the backstop, and it
    // covers serve-mode deletes too — they share applyFix).
    if (path.extname(rel) === '.pyi') {
      changed.push({ file: rel, removed: 0, error: `skipped ${rel}: type stub (.pyi) — definitions describe compiled code and are never auto-deleted` });
      continue;
    }
    const fileFindings = items.filter((f) => f.category !== 'file' && f.category !== 'dependency');
    const fileFinding = items.find((f) => f.category === 'file');
    const info = graph.files ? graph.files.get(abs) : undefined;

    if (fileFinding) {
      const guardError = unlinkGuard(rel, abs, info, findings, unlinkCandidates, graph, root,
        new Set(fileFindings.map((f) => f.symbol)));
      if (!guardError) {
        if (dryRun) {
          deletedFiles.push(rel);
          appliedCount += 1;
        } else {
          try {
            fs.unlinkSync(abs);
            deletedFiles.push(rel);
            appliedCount += 1;
          } catch (e) {
            changed.push({ file: rel, removed: 0, error: e.message });
          }
        }
        continue;
      }
      // Guarded: the file still holds live code, so it is NOT unlinked.
      // Fall through to item-level deletion below (the file finding
      // itself is already excluded from fileFindings) and report why
      // the file itself was kept.
      changed.push({ file: rel, removed: 0, error: guardError });
    }

    if (!fs.existsSync(abs)) continue;
    const origSrc = fs.readFileSync(abs, 'utf8');
    let src = origSrc;

    const lineStarts = [0];
    for (let i = 0; i < src.length; i++) {
      if (src[i] === '\n') lineStarts.push(i + 1);
    }
    const srcLines = src.split('\n');

    const javadocStart = (defStartLine) => {
      const row = defStartLine - 2;
      if (row < 0 || !(srcLines[row] || '').replace(/\r$/, '').trim().endsWith('*/')) return null;
      if (/^\s*\/\*\*/.test(srcLines[row])) return lineStarts[row];
      let r = row;
      while (r >= 0) {
        const t = (srcLines[r] || '').replace(/\r$/, '').trim();
        if (t.startsWith('/**')) return lineStarts[r];
        if (t.startsWith('*') || t === '') { r -= 1; continue; }
        return null;
      }
      return null;
    };

    // Skip whitespace and comments forward from index i (a line
    // comment runs to its newline; a block comment to its */).
    const skipWsCommentsForward = (i) => {
      for (;;) {
        const c = src[i];
        if (c === ' ' || c === '\t' || c === '\r' || c === '\n') { i += 1; continue; }
        if (c === '/' && src[i + 1] === '/') {
          while (i < src.length && src[i] !== '\n') i += 1;
          continue;
        }
        if (c === '/' && src[i + 1] === '*') {
          const end = src.indexOf('*/', i + 2);
          if (end === -1) return src.length;
          i = end + 2;
          continue;
        }
        return i;
      }
    };
    // Skip whitespace and comments backward from index i. A block
    // comment is skipped to its /*; a line comment is skipped by
    // finding the last // on the current line (a // inside a string
    // earlier on the line can fool this, so the scan only ever falls
    // back to "no comma found", never to a wrong comma).
    const skipWsCommentsBackward = (i) => {
      for (;;) {
        const c = src[i];
        if (c === ' ' || c === '\t' || c === '\r' || c === '\n') { i -= 1; continue; }
        if (c === '/' && src[i - 1] === '*') {
          const start = src.lastIndexOf('/*', i - 2);
          if (start === -1) return i;
          i = start - 1;
          continue;
        }
        if (i >= 0) {
          const lineStart = src.lastIndexOf('\n', i - 1) + 1;
          const lineText = src.slice(lineStart, i + 1);
          const commentAt = lineText.lastIndexOf('//');
          if (commentAt !== -1) { i = lineStart + commentAt - 1; continue; }
        }
        return i;
      }
    };

    const commaRange = (start, end) => {
      let s = start;
      let e = end;
      let after = skipWsCommentsForward(e);
      if (src[after] === ',') {
        e = skipWsCommentsForward(after + 1);
      } else {
        const before = skipWsCommentsBackward(s - 1);
        if (src[before] === ',') s = before;
      }
      return [s, e];
    };

    // Remove `name = ` for a Python chained-assignment target
    // (`a = b = f()`: deleting b leaves `a = f()`). The deletable
    // unit is the name plus the following equals sign; when no `=`
    // follows, the range is null and the caller must skip the finding
    // rather than delete the wrong text.
    const chainRange = (start, end) => {
      let i = skipWsCommentsForward(end);
      if (src[i] !== '=') return null;
      return [start, skipWsCommentsForward(i + 1)];
    };

    if (!info || !info.parsed) continue;

    const ranges = [];
    let fileApplied = 0;
    const slated = new Set(fileFindings.map((x) => `${x.symbol}:${x.startLine}`));

    // Group import findings by their statement range so we can detect when
    // every bound specifier in a multi-specifier import is being deleted.
    const importGroups = new Map();
    for (const f of fileFindings) {
      if (f.category !== 'import') continue;
      const imp = info.parsed.imports.find((i) => i.range.startLine === f.startLine
        && (i.names || []).some((n) => n.local === f.symbol));
      if (!imp) continue;
      const key = `${imp.range.startIndex}:${imp.range.endIndex}`;
      if (!importGroups.has(key)) {
        importGroups.set(key, {
          range: imp.range,
          records: info.parsed.imports.filter(
            (i) => i.range.startIndex === imp.range.startIndex && i.range.endIndex === imp.range.endIndex,
          ),
          findings: [],
        });
      }
      importGroups.get(key).findings.push({ finding: f, imp });
    }

    for (const group of importGroups.values()) {
      const allBoundLocals = new Set();
      for (const rec of group.records) {
        for (const n of rec.names || []) {
          if (n.local) allBoundLocals.add(n.local);
        }
      }
      const slatedLocals = new Set(group.findings.map((x) => x.finding.symbol));
      const deleteWholeStatement = allBoundLocals.size > 0
        && [...allBoundLocals].every((name) => slatedLocals.has(name));

      if (deleteWholeStatement) {
        // A require() record covers only its declarator
        // (`unused = require('./dead')`), not the `const` keyword, so
        // deleting from the record start would leave a bare `const `
        // behind. Expand to the statement start when this declarator
        // is alone on its line; when declarators share the line,
        // remove only this one (with a neighbouring comma).
        const lineStart = src.lastIndexOf('\n', group.range.startIndex - 1) + 1;
        const prefix = src.slice(lineStart, group.range.startIndex);
        const nlAfter = src.indexOf('\n', group.range.endIndex);
        const suffix = src.slice(group.range.endIndex, nlAfter === -1 ? src.length : nlAfter);
        const soleDecl = /^\s*(const|let|var)\s+$/.test(prefix);
        if (soleDecl && /^\s*;?\s*(?:\/\/.*)?$/.test(suffix)) {
          ranges.push([lineStart, expandToLineEnd(src, group.range.endIndex)]);
        } else if (/^\s*(const|let|var)\s/.test(prefix) || suffix.trimStart().startsWith(',')) {
          ranges.push(commaRange(group.range.startIndex, group.range.endIndex));
        } else {
          ranges.push([group.range.startIndex, expandToLineEnd(src, group.range.endIndex)]);
        }
        fileApplied += group.findings.length;
        continue;
      }

      // Mixed default + named import where every named specifier is
      // slated but the default survives (`import def, { a } from 'x'`):
      // removing the specifiers alone leaves `import def, { } from
      // 'x'`, so also remove the `, { ... }` (the specifier ranges
      // overlap it and mergeRanges collapses them into one deletion).
      const isDefaultLocal = (name) => group.records.some((rec) => (rec.names || [])
        .some((n) => n.local === name && n.kind === 'default'));
      const namedLocals = [...allBoundLocals].filter((name) => !isDefaultLocal(name));
      const defaultAlive = [...allBoundLocals].some((name) => !slatedLocals.has(name) && isDefaultLocal(name));
      if (namedLocals.length > 0 && namedLocals.every((name) => slatedLocals.has(name)) && defaultAlive) {
        const stmtText = src.slice(group.range.startIndex, group.range.endIndex);
        const open = stmtText.indexOf('{');
        const close = open === -1 ? -1 : stmtText.indexOf('}', open + 1);
        if (open !== -1 && close !== -1) {
          const commaAt = skipWsCommentsBackward(group.range.startIndex + open - 1);
          if (src[commaAt] === ',') {
            ranges.push([commaAt, group.range.startIndex + close + 1]);
          }
        }
      }

      const lineText = src.slice(group.range.startIndex, group.range.endIndex);
      for (const { finding: f, imp } of group.findings) {
        const entry = (imp.names || []).find((n) => n.local === f.symbol);
        let spec = entry ? entry.imported : f.symbol;
        if (entry && entry.local !== entry.imported) {
          const aliasForm = `${entry.imported} as ${entry.local}`;
          spec = lineText.includes(aliasForm)
            ? aliasForm
            : (entry.kind === 'default' ? entry.local : entry.imported);
        }
        const m = specifierMatch(lineText, spec);
        if (m) {
          ranges.push([group.range.startIndex + m.index, group.range.startIndex + m.index + m[0].length]);
          fileApplied += 1;
        }
      }
    }

    // Non-import findings: unreachable code and unused definitions.
    for (const f of fileFindings) {
      if (f.category === 'import') continue;
      if (f.category === 'unreachable') {
        const u = info.parsed.unreachable.find((x) => x.line === f.startLine);
        if (u) {
          ranges.push([u.range.startIndex, expandToLineEnd(src, u.range.endIndex)]);
          fileApplied += 1;
        }
        continue;
      }

      const def = info.parsed.definitions.find((d) => d.name === f.symbol && d.startLine === f.startLine);
      if (!def) continue;

      // A binding --fix cannot delete alone (Python unpacking / walrus
      // / for / with / except alias, JS array destructuring): removing
      // the name would corrupt the statement. The grader caps these at
      // REVIEW, but --fix --include-review can still select them, so
      // refuse here and say why instead of deleting.
      if (def.bindingForm) {
        changed.push({ file: rel, removed: 0, error: `skipped ${f.symbol} (line ${f.startLine}): ${def.bindingForm} binding cannot be deleted alone — remove the whole statement instead` });
        continue;
      }

      // Exported definition (JS/TS): the `export` keyword, the export
      // list entry, or the module.exports property must go with the
      // definition — deleting the definition alone leaves a stray
      // `export` (which breaks the next statement) or a dangling name
      // in an export list (ReferenceError at runtime).
      if (info.language === 'js' && def.exported) {
        const ex = exportDeletionFor(def, info, src, slated);
        if (ex.skip) {
          changed.push({ file: rel, removed: 0, error: `skipped ${f.symbol} (line ${f.startLine}): ${ex.skip}` });
          continue;
        }
        if (ex.statement) ranges.push(ex.statement);
        for (const r of ex.extra) ranges.push(commaRange(r[0], r[1]));
        if (ex.subsumesDef) {
          // The definition lives inside the deleted statement — do
          // not delete it separately.
          fileApplied += 1;
          continue;
        }
        // Fall through: the definition itself is deleted by the normal
        // path below (the export statement / list entry / property is
        // already slated for removal above).
      }

      // Python __all__: a deleted definition listed in the module's
      // __all__ must leave the list too, or the module exports a name
      // that no longer exists. Remove just the string chunk; when it
      // is the last entry, leave an empty `__all__ = []` — deleting
      // the statement would change `import *` to import every public
      // name instead of none.
      if (info.language === 'py') {
        for (const e of info.parsed.exports || []) {
          if (e.fromAll && e.local === def.name) ranges.push(commaRange(e.range.startIndex, e.range.endIndex));
        }
      }

      // A Kotlin primary-constructor property (`class Foo(private val
      // x: Int)`) sits in a parameter list: deleting it must take a
      // neighbouring comma with it, exactly like a parameter.
      if (def.isParameter || def.multiDeclarator || def.chainAssignment || def.inParameterList) {
        if (def.chainAssignment) {
          // Chained assignment (`a = b = f()`): when every target in
          // the chain is slated, delete the whole statement; otherwise
          // remove just `name = `, leaving the rest of the chain
          // intact. Never commaRange: a chain has no commas, and the
          // fallback would leave `a =  = f()`.
          let done = false;
          if (def.statementRange) {
            const siblings = info.parsed.definitions.filter((d) => d.statementRange
              && d.statementRange.startIndex === def.statementRange.startIndex
              && d.statementRange.endIndex === def.statementRange.endIndex);
            if (siblings.length > 1 && siblings.every((s) => slated.has(`${s.name}:${s.startLine}`))) {
              ranges.push([def.statementRange.startIndex, expandToLineEnd(src, def.statementRange.endIndex)]);
              done = true;
            }
          }
          if (!done) {
            const cr = chainRange(def.range.startIndex, def.range.endIndex);
            if (cr) ranges.push(cr);
            else {
              changed.push({ file: rel, removed: 0, error: `skipped ${f.symbol} (line ${f.startLine}): chained-assignment target has no following '=' — re-scan and retry` });
              continue;
            }
          }
        } else if (def.multiDeclarator && def.statementRange) {
          const siblings = info.parsed.definitions.filter((d) => d.statementRange
            && d.statementRange.startIndex === def.statementRange.startIndex
            && d.statementRange.endIndex === def.statementRange.endIndex);
          if (siblings.length > 1 && siblings.every((s) => slated.has(`${s.name}:${s.startLine}`))) {
            ranges.push([def.statementRange.startIndex, expandToLineEnd(src, def.statementRange.endIndex)]);
          } else {
            ranges.push(commaRange(def.range.startIndex, def.range.endIndex));
          }
        } else {
          ranges.push(commaRange(def.range.startIndex, def.range.endIndex));
        }
        fileApplied += 1;
      } else {
        let start = def.range.startIndex;
        const end = expandToLineEnd(src, def.range.endIndex);
        if ((info.language === 'java' || info.language === 'kotlin') && (def.kind === 'method' || (def.kind === 'variable' && !def.local))) {
          // A Javadoc / KDoc block directly above the declaration
          // documents it: deleting the declaration takes its doc
          // comment with it, or the orphaned doc attaches to the
          // next declaration.
          const js = javadocStart(def.startLine);
          if (js !== null) start = js;
        }
        ranges.push([start, end]);
        fileApplied += 1;
      }
    }

    const merged = mergeRanges(ranges, src.length);
    if (!merged.length) continue;

    // Apply edits from end of file to start so earlier offsets remain exact.
    for (let i = merged.length - 1; i >= 0; i--) {
      const [s, e] = merged[i];
      src = src.slice(0, s) + src.slice(e);
    }

    // No global text cleanup here: the old blank-line collapse rewrote
    // string and template literals anywhere in the file (a literal
    // containing 3+ blank lines came out changed), and the old
    // empty-brace regex ran over the whole file too. The empty-brace
    // case is handled above, in the import loop, where the statement
    // being edited is known; a leftover extra blank line where a
    // statement was removed is valid and harmless.
    if (src !== origSrc) {
      // Safety net: a file that parsed before the edit must still parse
      // after it. If it does not, the edit is rolled back (nothing is
      // written) and the finding is reported as skipped — never leave a
      // broken file on disk. This covers --fix, --fix --cascade, MCP
      // fix_safe and serve deletions: they all share applyFix.
      if (!dryRun && !resultParses(abs, origSrc, src)) {
        changed.push({ file: rel, removed: 0, error: `skipped: the edit would leave ${rel} unparseable — rolled back, nothing was changed` });
        continue;
      }
      if (!dryRun) fs.writeFileSync(abs, src, 'utf8');
      changed.push({ file: rel, removed: fileApplied });
      appliedCount += fileApplied;
    }
  }

  return {
    changed,
    deletedFiles,
    safeCount: candidates.length,
    appliedCount,
  };
}

/**
 * Iteratively apply SAFE deletions and re-scan until convergence (or maxPasses)
 * so helpers / imports orphaned by earlier deletions are cleaned up too.
 */
function applyFixCascade(root, scanFn, opts) {
  const options = opts || {};
  const maxPasses = Math.max(1, options.maxPasses || 5);
  const passes = [];
  const allDeletedFiles = [];
  const changedByFile = new Map();
  let totalRemoved = 0;

  for (let pass = 1; pass <= maxPasses; pass++) {
    const { graph, findings } = scanFn();
    const candidates = options.includeReview
      ? findings.filter((f) => f.grade === 'SAFE' || f.grade === 'REVIEW')
      : findings.filter((f) => f.grade === 'SAFE');

    if (!candidates.length) break;

    const res = applyFix(root, graph, candidates, {
      includeReview: Boolean(options.includeReview),
      dryRun: Boolean(options.dryRun),
    });

    const madeProgress = res.appliedCount > 0 || res.deletedFiles.length > 0;
    passes.push({
      pass,
      removed: res.appliedCount,
      deletedFiles: res.deletedFiles.length,
      changedFiles: res.changed.length,
    });

    totalRemoved += res.appliedCount;
    for (const df of res.deletedFiles) allDeletedFiles.push(df);
    for (const c of res.changed) {
      const prev = changedByFile.get(c.file) || { file: c.file, removed: 0 };
      prev.removed += c.removed || 0;
      if (c.error) prev.error = c.error;
      changedByFile.set(c.file, prev);
    }

    if (!madeProgress) break;
  }

  return {
    passes,
    changed: [...changedByFile.values()],
    deletedFiles: allDeletedFiles,
    safeCount: totalRemoved,
    appliedCount: totalRemoved,
  };
}

module.exports = { applyFix, applyFixCascade, mergeRanges, isWithinRoot, resultParses };
