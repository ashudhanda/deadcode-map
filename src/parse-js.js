'use strict';

/**
 * JS / TS parser built on tree-sitter.
 *
 * Produces, per file:
 *   imports     [{ names: [{imported, local, kind}], source, range, sideEffect }]
 *   exports     [{ name, local, kind, range }]
 *   definitions [{ name, kind, exported, range, startLine, endLine, isDefault }]
 *   references  Set<string>  — identifier / member / JSX names used in the file
 *   memberRefs  string[] — names read through a member (`obj.foo`,
 *               `obj['foo']`, destructuring keys, `ns.Type`)
 *   calls       [{ name, line }] — callee names (identifier or member property)
 *   dynamic     boolean — dynamic import() / require(variable) / lazy loading
 *   strings     string[] — string literal contents (for the string-reference pass)
 *   unreachable [{ range, line, reason }]
 *   decorators  string[] — decorator names (Angular / Nest / etc.)
 */

const Parser = require('tree-sitter');
const JavaScript = require('tree-sitter-javascript');
const TypeScript = require('tree-sitter-typescript');
const { snapshotTree } = require('./tree-snapshot');
const { innermostByStart } = require('./attribute');

const parsers = new Map();

function parserFor(ext) {
  if (!parsers.has(ext)) {
    const p = new Parser();
    if (ext === '.ts' || ext === '.mts' || ext === '.cts') p.setLanguage(TypeScript.typescript);
    else if (ext === '.tsx') p.setLanguage(TypeScript.tsx);
    else p.setLanguage(JavaScript);
    parsers.set(ext, p);
  }
  return parsers.get(ext);
}

function rangeOf(node) {
  return {
    startIndex: node.startIndex,
    endIndex: node.endIndex,
    startLine: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
  };
}

// tree-sitter 0.21's node binding rejects string inputs of 32 KiB or
// more (parse() throws "Invalid argument" at exactly 32768 bytes), so
// a large file failed to parse at all and was silently treated as live:
// fastapi's 271 KiB routing.py was invisible, none of its imports
// existed, and everything it alone used looked dead. Parse through the
// callback form instead, which has no size limit: tree-sitter asks for
// slices by offset. The callback receives UTF-16 code-unit offsets
// (the binding works in JS string units throughout — node positions
// are UTF-16 offsets too), so slices come from the JS string, NOT from
// a UTF-8 buffer: slicing the buffer by those offsets misaligns the
// stream after any multi-byte character and corrupts the parse. The
// callback must return chunks under 32 KiB (the same limit applies to
// returned strings), hence 8 KiB slices; a chunk end that would split
// a surrogate pair is pulled back by one unit. The callback form is
// used for every file, small or large, so the behaviour is uniform.
const PARSE_CHUNK = 8192;
function parseSource(parser, src) {
  return parser.parse((index) => {
    let end = Math.min(index + PARSE_CHUNK, src.length);
    if (end > index && end < src.length) {
      const prev = src.charCodeAt(end - 1);
      if (prev >= 0xD800 && prev <= 0xDBFF) end -= 1;
    }
    return src.slice(index, end);
  });
}

// Full-tree syntax check for the --fix safety net (fix.js): unlike the
// pass-0 check inside parseJsTs, which walks NAMED children only, this
// walks every child — a MISSING `;` is anonymous, so the named walk
// misses it, and tree-sitter recovers from a stray `export` left behind
// by a bad deletion (`export console.log(...)`) as an expression
// statement plus a MISSING `;` instead of an ERROR node. Valid code,
// including ASI style, produces no ERROR / MISSING nodes.
function hasSyntaxErrors(src, ext) {
  const tree = parseSource(parserFor(ext), src);
  const stack = [snapshotTree(tree.rootNode, src)];
  while (stack.length) {
    const node = stack.pop();
    if (node.type === 'ERROR' || node.isMissing) return true;
    for (let i = 0; i < node.childCount; i++) stack.push(node.child(i));
  }
  return false;
}

function text(node, src) {
  return src.slice(node.startIndex, node.endIndex);
}

function walk(node, fn) {
  fn(node);
  const kids = node.namedChildren;
  for (let i = 0; i < kids.length; i++) walk(kids[i], fn);
}

// True when the tree contains an ERROR or MISSING node (the same
// check pass 0 makes, factored out so a retry can test a rewritten
// parse without duplicating the walk).
function hasErrorNodes(root) {
  let found = false;
  walk(root, (node) => {
    if (node.type === 'ERROR' || node.isMissing) found = true;
  });
  return found;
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

// A statically-known module specifier: a plain string, or a template
// literal with no substitution (`require(`./plugin.js`)` names the
// same file as the quoted spelling — reading only the string form
// left the target with no import edge at all, grading it and its
// helper false SAFE). A template with a substitution is computed and
// returns null, like any other non-literal specifier.
function staticSpecifier(node, src) {
  if (!node) return null;
  if (node.type === 'string') {
    return text(node, src).replace(/^['"`]|['"`]$/g, '');
  }
  if (node.type === 'template_string') {
    for (let i = 0; i < node.namedChildCount; i++) {
      if (node.namedChild(i).type === 'template_substitution') return null;
    }
    return text(node, src).slice(1, -1);
  }
  return null;
}

// True when a function node carries generic type parameters
// (`function _test<T>(...)`, `const f = <T>(x: T) => ...` — a
// `type_parameters` child). A never-called generic function is often
// a type test: its body must type-check even though it never runs, so
// the grader caps it at REVIEW (batch 81).
function hasTypeParameters(node) {
  if (!node) return false;
  for (let i = 0; i < node.namedChildCount; i++) {
    if (node.namedChild(i).type === 'type_parameters') return true;
  }
  return false;
}

// True when an initializer expression may run user code: it contains
// a call / new / await / tagged template / assignment / update
// anywhere inside it, except inside a nested function body (which
// does not run at initialization). Deleting a variable with such an
// initializer would remove the call, so the grader caps it at REVIEW
// (batch 81; the JS/TS analogue of the Java FJ-3 initHasEffect rule).
function initHasEffect(node) {
  if (!node) return false;
  let effect = false;
  const visit = (n) => {
    if (!n || effect) return;
    if (n.type === 'arrow_function' || n.type === 'function_expression' || n.type === 'function_declaration' || n.type === 'method_definition') return;
    if (['call_expression', 'new_expression', 'await_expression', 'tagged_template_expression', 'assignment_expression', 'update_expression'].includes(n.type)) { effect = true; return; }
    for (let i = 0; i < n.namedChildCount; i++) visit(n.namedChild(i));
  };
  visit(node);
  return effect;
}

// Bound identifiers in a destructuring pattern:
// `const { a, b: c, ...rest } = obj`, `const [a, , b = 1, ...t] = arr`.
// Each entry is { name, node, positional, restSibling }: `node` is the
// smallest deletable unit (the pair `a: b`, the default `b = 1`, the rest
// `...rest` — never just the bare identifier, or --fix would leave
// `a: ` behind), `positional` is true when the binding is a direct
// element of an array pattern — removing it would shift the positions
// of later elements, so it is REVIEW at most (see `bindingForm` in
// confidence.js) — and `restSibling` is true when the binding is a
// named binding in an object pattern that also has a rest element:
// removing it would put the property back into the rest object, so it
// is REVIEW at most too (batch 81: `const { accessCode:
// _accessCode, ...rest } = team` strips the access code from the
// response — deleting `_accessCode` would leak it). The rest binding
// itself is safely removable, so it never carries the flag. Bindings
// nested inside an object are name-keyed and safely removable, unless
// their own pattern has a rest sibling.
function collectPatternBindings(pattern, src, out, parentIsArray, restSibling) {
  if (!pattern) return;
  if (pattern.type === 'identifier') {
    out.push({ name: text(pattern, src), node: pattern, positional: Boolean(parentIsArray), restSibling: Boolean(restSibling) });
    return;
  }
  if (pattern.type === 'shorthand_property_identifier_pattern') {
    out.push({ name: text(pattern, src), node: pattern, positional: false, restSibling: Boolean(restSibling) });
    return;
  }
  if (pattern.type === 'rest_pattern') {
    const arg = childByField(pattern, 'argument') || pattern.namedChild(0);
    if (!arg) return;
    if (arg.type === 'identifier') {
      out.push({ name: text(arg, src), node: pattern, positional: Boolean(parentIsArray), restSibling: false });
    } else {
      collectPatternBindings(arg, src, out, parentIsArray, false);
    }
    return;
  }
  if (pattern.type === 'assignment_pattern') {
    const left = childByField(pattern, 'left') || pattern.namedChild(0);
    if (!left) return;
    if (left.type === 'identifier') {
      out.push({ name: text(left, src), node: pattern, positional: Boolean(parentIsArray), restSibling: Boolean(restSibling) });
    } else {
      collectPatternBindings(left, src, out, parentIsArray, restSibling);
    }
    return;
  }
  if (pattern.type === 'pair_pattern') {
    const value = childByField(pattern, 'value') || pattern.namedChild(1);
    if (!value) return;
    if (value.type === 'identifier') {
      out.push({ name: text(value, src), node: pattern, positional: false, restSibling: Boolean(restSibling) });
    } else {
      collectPatternBindings(value, src, out, false, restSibling);
    }
    return;
  }
  if (pattern.type === 'object_pattern') {
    let hasRest = false;
    for (let i = 0; i < pattern.namedChildCount; i++) {
      if (pattern.namedChild(i).type === 'rest_pattern') { hasRest = true; break; }
    }
    for (let i = 0; i < pattern.namedChildCount; i++) collectPatternBindings(pattern.namedChild(i), src, out, false, hasRest);
    return;
  }
  if (pattern.type === 'array_pattern') {
    for (let i = 0; i < pattern.namedChildCount; i++) collectPatternBindings(pattern.namedChild(i), src, out, true, false);
  }
}

// Node wrapper identity is NOT stable across calls in this tree-sitter
// binding: childForFieldName('name') can return a different object for
// the same underlying node on different parses, so `===` on nodes is
// non-deterministic. Compare positions instead — two nodes are the same
// node only when they start and end at the same byte offsets.
function sameNode(a, b) {
  return Boolean(a && b && a.startIndex === b.startIndex && a.endIndex === b.endIndex);
}

// --- `import<typeof import('x')>()` rewrite (tree-sitter-typescript gap) ---
//
// The bundled tree-sitter-typescript grammar (0.23.2, the latest
// published) fails on a generic CALL whose FIRST type argument is an
// import type: `importOriginal<typeof import('flags/next')>()`
// (vitest's `vi.mock` importOriginal pattern, used in umami's tests),
// `foo<import('y')>()`, `a.b<typeof import('y')>()`,
// `await g<typeof import('y')>()`. The `<` is misread as less-than
// and the closing `>()` becomes an ERROR node, so pass 0 drops the
// whole file — its imports, definitions and exports all vanish. The
// same import type parses fine as a later type argument, in `new`,
// and in type annotations: only the first type argument of a generic
// call fails (measured 2026-12-09, probe at
// hidden_files/import-typeof-measure-2026-12-09/).
//
// The rewrite replaces that first type argument with the module
// specifier as a string-literal type (`foo<'./y'>()`): type arguments
// are erased at runtime, so the runtime meaning is unchanged, and the
// specifier string stays in the source for the string net. The
// replacement is padded with spaces to the EXACT length of the
// removed span, so every byte offset — and therefore every finding
// range `--fix` relies on — is unchanged.
//
// Safety: the rewrite runs only when the first parse already failed,
// and its result is used only when the re-parse is error-free;
// otherwise the file keeps its original hasErrors result. A candidate
// is accepted only when the `<` follows a call callee, is not inside
// a string literal on its line, and the type-argument list provably
// closes with `>` followed by the call paren, so a comparison with a
// dynamic import (`x < import('y')`) is never rewritten. Known limits:
// the one shape the guard cannot distinguish is a comparison of a
// dynamic import against a parenthesized value
// (`a < import('y') > (b)`); that shape does not occur in real code
// (dynamic imports are awaited, not compared), and the specifier
// string is preserved even there. A template-literal type with
// `${...}` inside the same list, or an `=>` function type after the
// import type, aborts that candidate — the file then stays hasErrors
// rather than being rewritten wrongly.
function rewriteImportTypeArgs(src) {
  const isIdentChar = (c) => Boolean(c) && /[A-Za-z0-9_$]/.test(c);
  const isSpace = (c) => Boolean(c) && /\s/.test(c);
  const skipSpace = (p) => { while (p < src.length && isSpace(src[p])) p++; return p; };
  // Skip one string literal starting at p (quote ' or "); returns the
  // index just past the closing quote, or -1 when unterminated.
  const skipString = (p) => {
    const q = src[p];
    let k = p + 1;
    while (k < src.length) {
      if (src[k] === '\\') { k += 2; continue; }
      if (src[k] === q) return k + 1;
      if (src[k] === '\n') return -1;
      k++;
    }
    return -1;
  };
  // From just past an import-type candidate, confirm the enclosing
  // type-argument list closes with `>` followed by the call paren.
  // Returns true only for a genuine generic call; a comparison with
  // a dynamic import bails out (it hits `;` / `{` / `}` / EOF, or a
  // `>` not followed by `(`).
  const closesAsGenericCall = (p) => {
    let depth = 1;
    while (p < src.length) {
      const c = src[p];
      if (c === "'" || c === '"') {
        const end = skipString(p);
        if (end === -1) return false;
        p = end;
        continue;
      }
      if (c === '`') return false;
      if (c === '/' && src[p + 1] === '/') {
        while (p < src.length && src[p] !== '\n') p++;
        continue;
      }
      if (c === '/' && src[p + 1] === '*') {
        const end = src.indexOf('*/', p + 2);
        if (end === -1) return false;
        p = end + 2;
        continue;
      }
      if (c === '=' && src[p + 1] === '>') { p += 2; continue; }
      if (c === '<') { depth++; p++; continue; }
      if (c === '>') {
        depth--;
        if (depth === 0) {
          // The list the import type sits in just closed. It may be
          // nested (`foo<Bar<typeof import('y')>>()`): a `>` here
          // closes one more enclosing list, a `,` continues the
          // enclosing list's arguments — keep scanning for the
          // outermost close. Only `(` right after it proves the
          // generic call.
          const after = skipSpace(p + 1);
          if (src[after] === '(') return true;
          if (src[after] === '>') { depth = 1; p = after; continue; }
          if (src[after] === ',') { depth = 1; p = after + 1; continue; }
          return false;
        }
        p++;
        continue;
      }
      if (c === ';' || c === '{' || c === '}') return false;
      p++;
    }
    return false;
  };

  // True when pos sits inside a '...' or "..." string literal on its
  // own line: a candidate there is string content, not code, and must
  // not be rewritten (the specifier string is preserved either way,
  // but the literal's text would change). Line-scoped because those
  // strings cannot span lines; block comments are ignored — rewriting
  // comment text is harmless, comments are invisible to the parser.
  const insideLineString = (pos) => {
    let lineStart = src.lastIndexOf('\n', pos - 1) + 1;
    let state = null;
    for (let p = lineStart; p < pos; p++) {
      const c = src[p];
      if (state) {
        if (c === '\\') { p++; continue; }
        if (c === state) state = null;
        continue;
      }
      if (c === '/' && src[p + 1] === '/') return false;
      if (c === "'" || c === '"') state = c;
    }
    return state !== null;
  };

  let out = '';
  // Two cursors: `emitted` marks how much of src is already copied
  // into out, `search` where the next `<` hunt starts. A rejected
  // candidate advances only `search` — advancing `emitted` past it
  // would drop the text between the two (found by the generic.ts
  // fixture: its `run<T>` method definition sits before the first
  // failing call, and the first version of this loop lost it).
  let emitted = 0;
  let search = 0;
  let changed = false;
  while (search < src.length) {
    const lt = src.indexOf('<', search);
    if (lt === -1) break;
    if (insideLineString(lt)) { search = lt + 1; continue; }
    // The `<` must follow a call callee: the previous non-space
    // character is an identifier character (`foo<`, `a.b<`).
    let prev = lt - 1;
    while (prev >= 0 && isSpace(src[prev])) prev--;
    if (prev < 0 || !isIdentChar(src[prev])) { search = lt + 1; continue; }
    let j = skipSpace(lt + 1);
    const spanStart = j;
    if (src.startsWith('typeof', j) && isSpace(src[j + 6] || '')) {
      j = skipSpace(j + 6);
    }
    if (!src.startsWith('import', j) || !/[\s(]/.test(src[j + 6] || '')) { search = lt + 1; continue; }
    j = skipSpace(j + 6);
    if (src[j] !== '(') { search = lt + 1; continue; }
    j = skipSpace(j + 1);
    if (src[j] !== "'" && src[j] !== '"') { search = lt + 1; continue; }
    const literalEnd = skipString(j);
    if (literalEnd === -1) { search = lt + 1; continue; }
    const literal = src.slice(j, literalEnd);
    const spanEnd = skipSpace(literalEnd);
    if (src[spanEnd] !== ')') { search = lt + 1; continue; }
    const afterSpan = spanEnd + 1;
    if (!closesAsGenericCall(afterSpan)) { search = lt + 1; continue; }
    // Length-preserving replacement: the literal type plus spaces.
    const replacement = literal + ' '.repeat(afterSpan - spanStart - literal.length);
    out += src.slice(emitted, spanStart) + replacement;
    emitted = afterSpan;
    search = afterSpan;
    changed = true;
  }
  if (!changed) return null;
  out += src.slice(emitted);
  return out;
}

// --- `export type * from './x'` rewrite (tree-sitter-typescript gap) ---
//
// The bundled grammar parses `export type {Foo} from './x'` but not
// the star spellings `export type * from './x'` /
// `export type * as ns from './x'`: the `type` becomes an ERROR node,
// so pass 0 dropped the whole barrel file — every other import and
// export in it vanished too (nestjs ships 132 such lines in its
// interface barrels). Blanking the `type` keyword (same length, so
// offsets hold) leaves a plain star re-export, which is how the
// grader treats it anyway. Like the import-type rewrite above this
// runs only on a failed parse and is kept only when the re-parse is
// error-free, so a match inside a string or comment can never change
// a file that already parsed, and a genuinely broken file stays
// hasErrors.
function rewriteExportTypeStar(src) {
  let changed = false;
  const out = src.replace(
    /(^|[;\n}])(\s*export\s+)(type)(\s+\*(?:\s+as\s+[A-Za-z_$][\w$]*)?\s+from\s*['"])/g,
    (m, pre, head, kw, tail) => {
      changed = true;
      return pre + head + ' '.repeat(kw.length) + tail;
    },
  );
  return changed ? out : null;
}

function parseJsTs(filePath, src, ext) {
  const parser = parserFor(ext);
  let tree = parseSource(parser, src);
  let importTypeArgsRewritten = false;
  // A failed .ts / .tsx parse may be the import-type gap above, not a
  // real syntax error: retry with the rewrite, and keep it only when
  // the re-parse is error-free. Files that parse clean the first time
  // never reach the rewrite, so their results are byte-identical.
  // One cursor pass converts the native tree to plain objects
  // (tree-snapshot.js): every pass below then runs without native
  // node marshalling, which dominated parse time (batch 137).
  let root = snapshotTree(tree.rootNode, src);
  if ((ext === '.ts' || ext === '.tsx' || ext === '.mts' || ext === '.cts') && hasErrorNodes(root)) {
    // Either grammar-gap rewrite may be the fix; a file can need both.
    let rewritten = rewriteImportTypeArgs(src) || src;
    rewritten = rewriteExportTypeStar(rewritten) || rewritten;
    if (rewritten !== src) {
      const retry = parseSource(parser, rewritten);
      const retryRoot = snapshotTree(retry.rootNode, rewritten);
      if (!hasErrorNodes(retryRoot)) {
        tree = retry;
        root = retryRoot;
        src = rewritten;
        importTypeArgsRewritten = true;
      }
    }
  }

  // --- JSX-pragma decision (kept identical in src/parse-js.js and
  // docs/analyzer.js — the CLI tree-sitter parser and the web regex
  // parser must agree, or the web checker and the CLI disagree about
  // the same file).
  //
  // Rule: in a file that contains JSX, an imported name that is a
  // known JSX-pragma binding counts as used, even though its name
  // never appears in the source text. In a file with no JSX, the same
  // import is flaggable as usual.
  //
  // Why: the classic JSX transform calls the pragma factory for every
  // element — React.createElement, preact's h / createElement, the
  // fragment factory Fragment — and the automatic runtime calls
  // jsx / jsxs / jsxDEV. The factory is chosen at build level
  // (tsconfig "jsx" / "jsxFactory" / "jsxFragmentFactory", a babel
  // preset, or a per-file @jsx comment), which a per-file parser
  // cannot see: nothing in one file says whether its JSX compiles to
  // h() calls (pragma import required in scope) or to jsx-runtime
  // calls (no pragma import needed). Treating a pragma binding as
  // transform-used whenever the file has JSX is the only
  // false-positive-safe rule — deleting a pragma import the classic
  // transform needs breaks the build, while keeping a genuinely dead
  // one in an automatic-runtime project only misses a finding, never
  // a wrong delete. That matches this project's rule that SAFE false
  // positives must stay at 0%.
  //
  // What counts as a pragma name: React (React.createElement),
  // createElement (preact / jsxFactory), h (preact classic pragma),
  // Fragment (jsxFragmentFactory, <>...</> fragments), jsx, jsxs,
  // jsxDEV (automatic runtimes). What does NOT count: memo,
  // Component, Suspense, lazy — a higher-order component, a base
  // class and lazy-loading helpers are never called by the transform,
  // so an unused memo import is still flaggable in a JSX file.
  //
  // Only imported bindings get the credit: the name is added to the
  // file's references only when it is actually an import local. A
  // top-level local definition cannot share the name (an import
  // binding and a top-level definition of the same name is a
  // redeclaration), but a nested local of the same name shares the
  // file-level reference set and would look used — a missed finding,
  // never a false SAFE.
  const JSX_PRAGMA_NAMES = new Set([
    'React', 'createElement', 'h', 'Fragment', 'jsx', 'jsxs', 'jsxDEV',
  ]);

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
    // True when the file uses module syntax (import / export / require /
    // module.exports / dynamic import). A file without it is a classic
    // script: its top-level declarations are page globals, callable by
    // bare name from other classic scripts (Django admin JS). `export {}`
    // and `module.exports = {}` count even though they bind no names.
    hasModuleSyntax: false,
    // True when the parse contains ERROR / MISSING nodes: the file is
    // treated as unparsed (see pass 0 below).
    hasErrors: false,
    // True when the import-type rewrite above recovered this file:
    // its ranges refer to the rewritten source, which is padded to
    // the same length, so byte offsets match the original file.
    importTypeArgsRewritten,
  };

  // --- pass 0: ERROR / MISSING nodes fail the file open. ---
  // A file with a syntax error parses partially: tree-sitter recovers
  // after the error, so definitions/imports after it may be missing
  // and a live symbol can look dead. Like parse-java.js, return the
  // file with no definitions/imports and hasErrors set — the graph
  // treats it as unparsed (its own findings are skipped) while its
  // string literals still protect the same names elsewhere.
  const errorStrings = [];
  let hasError = false;
  walk(root, (node) => {
    if (node.type === 'ERROR' || node.isMissing) hasError = true;
    if (node.type === 'string' || node.type === 'template_string') errorStrings.push(text(node, src));
  });
  if (hasError) {
    result.hasErrors = true;
    result.strings = errorStrings;
    result.topLevelUses = [];
    result.bareReferences = [];
    result.memberRefs = [];
    return result;
  }

  const definedNames = new Set();
  // Decorators attached to a declaration. The JavaScript grammar
  // puts them inside the declaration node (a JS method's @Get is a
  // child of method_definition, a plain TS class's @Injectable a
  // child of class_declaration), but the TypeScript grammar puts
  // them beside it: an exported class's decorators are preceding
  // siblings in the export_statement, and a TS method's are
  // preceding siblings in the class_body. Reading only children
  // left every exported TS class and every TS method with no
  // decorators at all, so no keepDecorators pack could ever keep
  // a NestJS @Get handler or a Micronaut-style @Get method written
  // in TypeScript. Walk the preceding siblings too, stopping at
  // the first named non-decorator (the previous declaration);
  // anonymous keywords between the decorators and the declaration
  // (`export`, `default`, `declare`) are skipped.
  const decoratorsOf = (node) => {
    const decs = [];
    const parent = node.parent;
    if (parent) {
      const siblings = parent.children || [];
      const at = siblings.indexOf(node);
      const before = [];
      for (let i = at - 1; i >= 0; i--) {
        const c = siblings[i];
        if (c.type === 'decorator') before.unshift(text(c, src));
        else if (c.isNamed) break;
      }
      decs.push(...before);
    }
    for (let i = 0; i < node.namedChildCount; i++) {
      const c = node.namedChild(i);
      if (c.type === 'decorator') decs.push(text(c, src));
    }
    return decs;
  };

  const addDef = (name, kind, node, extra) => {
    if (!name) return;
    definedNames.add(name);
    const decs = decoratorsOf(node);
    // `declare module '../x' { interface StoreMutators ... }` is
    // declaration merging: the interface augments another module's type,
    // so the declaration IS the use — it is KEEP, never SAFE.
    let ambient = false;
    let a = node.parent;
    let steps = 0;
    while (a && steps < 8) {
      if (a.type === 'ambient_declaration') { ambient = true; break; }
      a = a.parent;
      steps++;
    }
    // A definition nested inside a function body is a local of that
    // function (a nested function, a variable assigned in a body): it
    // is scoped to its enclosing function, not to the module. The
    // cascade must not flag it merely because its enclosing function
    // is dead — the local is part of that function's implementation,
    // and deleting the function deletes the local with it. Walk up
    // past statement wrappers to the nearest function-like ancestor;
    // a class boundary or the program ends the walk (a method's
    // locals are still locals — the method itself is found first).
    let enclosing = node.parent;
    let isLocal = false;
    while (enclosing) {
      if (['function_declaration', 'function_expression', 'arrow_function', 'method_definition'].includes(enclosing.type)) { isLocal = true; break; }
      if (['program', 'class_declaration', 'abstract_class_declaration', 'export_statement'].includes(enclosing.type)) break;
      enclosing = enclosing.parent;
    }
    result.definitions.push({
      name, kind, exported: false, isDefault: false,
      range: rangeOf(node), startLine: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1, decorators: decs, ambient, local: isLocal, ...(extra || {}),
    });
  };

  // --- pass 1: structure (imports / exports / definitions / decorators) ---
  walk(root, (node) => {
    switch (node.type) {
      case 'import_statement': {
        result.hasModuleSyntax = true;
        // The specifier is a direct child, except in the import-equals
        // form where it nests inside the import_require_clause.
        let sourceNode = firstNamed(node, 'string');
        if (!sourceNode) {
          const clause = firstNamed(node, 'import_require_clause');
          if (clause) sourceNode = firstNamed(clause, 'string');
        }
        const source = sourceNode ? text(sourceNode, src).replace(/^['"`]|['"`]$/g, '') : '';
        const names = [];
        let sideEffect = true;
        // `import x = require('./x')` binds the whole module (the
        // TypeScript import-equals form, paired with `export =`):
        // x.foo reads x's exports like a namespace import. Without
        // this the clause bound no names and the target graded as
        // unreferenced even while x.foo was called.
        const requireClause = firstNamed(node, 'import_require_clause');
        if (requireClause) {
          const id = firstNamed(requireClause, 'identifier');
          if (id) {
            names.push({ imported: '*', local: text(id, src), kind: 'namespace' });
            sideEffect = false;
          }
        }
        walk(node, (n) => {
          if (n.type === 'import_clause') {
            sideEffect = false;
            for (let i = 0; i < n.namedChildCount; i++) {
              const c = n.namedChild(i);
              if (c.type === 'identifier') names.push({ imported: 'default', local: text(c, src), kind: 'default' });
              else if (c.type === 'namespace_import') {
                const id = firstNamed(c, 'identifier');
                if (id) names.push({ imported: '*', local: text(id, src), kind: 'namespace' });
              } else if (c.type === 'named_imports') {
                for (let j = 0; j < c.namedChildCount; j++) {
                  const s = c.namedChild(j);
                  if (s.type !== 'import_specifier') continue;
                  const nameNode = childByField(s, 'name');
                  const aliasNode = childByField(s, 'alias');
                  const imported = nameNode ? text(nameNode, src) : '';
                  const local = aliasNode ? text(aliasNode, src) : imported;
                  names.push({ imported, local, kind: 'named' });
                }
              }
            }
          }
        });
        result.imports.push({ names, source, range: rangeOf(node), sideEffect });
        break;
      }
      case 'export_statement': {
        result.hasModuleSyntax = true;
        const decl = firstNamed(node, 'lexical_declaration')
          || firstNamed(node, 'function_declaration')
          || firstNamed(node, 'class_declaration')
          || firstNamed(node, 'variable_declaration')
          || firstNamed(node, 'type_alias_declaration')
          || firstNamed(node, 'interface_declaration')
          || firstNamed(node, 'abstract_class_declaration')
          || firstNamed(node, 'enum_declaration');
        const clause = firstNamed(node, 'export_clause');
        const isDefault = /\bdefault\b/.test(text(node, src).slice(0, 20));
        // `export * from './x'` / `export * as ns from './x'` — a barrel
        // re-export: the target's exports are live through this file, so
        // record it as a (namespace) import edge. Without this the whole
        // barrel subtree looked dead. The type-only spellings
        // (`export type * from './x'`, `export type * as ns from './x'`,
        // 132 of them in nestjs's interface barrels) re-export the
        // target's types the same way; a value export beside them is
        // pinned REVIEW like any re-exported name, never SAFE.
        const starMatch = text(node, src).match(/^\s*export\s+(?:type\s+)?\*\s*(?:as\s+([A-Za-z_$][\w$]*)\s*)?from\s*['"]([^'"]+)['"]/);
        if (starMatch) {
          const alias = starMatch[1];
          result.imports.push({
            names: [{ imported: '*', local: alias || '*', kind: 'namespace' }],
            source: starMatch[2], range: rangeOf(node), sideEffect: false, reExport: true,
          });
          if (alias) result.exports.push({ name: alias, local: alias, kind: 'namespace', range: rangeOf(node), isDefault: false, reExport: true });
          break;
        }
        // `export = foo` — the TypeScript export assignment: the whole
        // module is foo, imported as the default (or via import-equals).
        // Record it as the default export of that binding, like
        // `export default foo;` below; any other value exports no local.
        if (/^\s*export\s*=/.test(text(node, src))) {
          const valueNode = node.namedChild(0);
          const local = valueNode && valueNode.type === 'identifier'
            ? text(valueNode, src) : 'default';
          result.exports.push({
            name: 'default', local, kind: 'default',
            range: rangeOf(node), isDefault: true,
          });
          break;
        }
        if (clause) {
          // Names exported by this clause only. A local array, not a
          // slice of result.exports: `export {} from './x'` has an
          // empty clause, and slice(-0) is slice(0) in JS — it would
          // inherit every export recorded so far as a phantom import.
          // A clause with a `from` string is a RE-EXPORT: it exports
          // the other module's names, not local definitions of the
          // same name — so its entries carry reExport (batch 27) and
          // the "Mark exported definitions" pass below ignores them.
          const srcNode = firstNamed(node, 'string');
          const isReExport = Boolean(srcNode);
          const clauseNames = [];
          for (let i = 0; i < clause.namedChildCount; i++) {
            const s = clause.namedChild(i);
            if (s.type !== 'export_specifier') continue;
            const nameNode = childByField(s, 'name');
            const aliasNode = childByField(s, 'alias');
            const local = nameNode ? text(nameNode, src) : '';
            const exported = aliasNode ? text(aliasNode, src) : local;
            result.exports.push({ name: exported, local, kind: 'named', range: rangeOf(node), isDefault: false, ...(isReExport ? { reExport: true } : {}) });
            clauseNames.push({ imported: local, local: exported, kind: 'named' });
          }
          if (srcNode) {
            // export ... from './x' — a re-export, not a local definition.
            // An empty clause is a side-effect-only re-export: it binds
            // no names, but the module is still evaluated.
            result.imports.push({
              names: clauseNames,
              source: text(srcNode, src).replace(/^['"`]|['"`]$/g, ''),
              range: rangeOf(node), sideEffect: clauseNames.length === 0, reExport: true,
            });
          }
        } else if (decl) {
          // export function foo / export const foo / export class Foo
          if (decl.type === 'lexical_declaration' || decl.type === 'variable_declaration') {
            // export const a = 1, b = 2 — every declarator is a separate
            // export; a destructured declarator exports every bound name.
            // (Taking only the first declarator left `b` unexported and
            // flaggable SAFE even though it is a public export.)
            for (let i = 0; i < decl.namedChildCount; i++) {
              const d = decl.namedChild(i);
              if (d.type !== 'variable_declarator') continue;
              const nameNode = childByField(d, 'name');
              if (!nameNode) continue;
              if (nameNode.type === 'identifier') {
                const name = text(nameNode, src);
                result.exports.push({ name, local: name, kind: 'named', range: rangeOf(node), isDefault: false });
              } else if (nameNode.type === 'object_pattern' || nameNode.type === 'array_pattern') {
                const bound = [];
                collectPatternBindings(nameNode, src, bound, false);
                for (const b of bound) {
                  result.exports.push({ name: b.name, local: b.name, kind: 'named', range: rangeOf(node), isDefault: false });
                }
              }
            }
          } else {
            const nameNode = childByField(decl, 'name');
            const name = nameNode ? text(nameNode, src) : (isDefault ? 'default' : '');
            if (name) {
              result.exports.push({ name, local: name, kind: isDefault ? 'default' : 'named', range: rangeOf(node), isDefault });
            }
          }
        } else if (isDefault) {
          // `export default foo;` — the exported value is a bare
          // identifier naming a local definition (or an import). Record
          // it as the default export of THAT binding, not of a phantom
          // name 'default': the "Mark exported definitions" pass below
          // then marks the definition exported + isDefault, and pass 2
          // does not count the statement as a use of it. Without this
          // the definition was neither exported nor used anywhere else,
          // so it got no finding at all (umami's svg/Link.tsx SvgLink,
          // batch 31 fixture). Any other default value (a call, a
          // member access, a literal) keeps the old shape: its
          // identifiers are genuine uses, handled in pass 2.
          const valueNode = childByField(node, 'value');
          if (valueNode && valueNode.type === 'identifier') {
            const name = text(valueNode, src);
            result.exports.push({ name: 'default', local: name, kind: 'default', range: rangeOf(node), isDefault: true });
          } else {
            result.exports.push({ name: 'default', local: 'default', kind: 'default', range: rangeOf(node), isDefault: true });
          }
        }
        break;
      }
      case 'function_declaration': {
        const nameNode = childByField(node, 'name');
        if (nameNode) addDef(text(nameNode, src), 'function', node, hasTypeParameters(node) ? { typeParams: true } : undefined);
        break;
      }
      case 'class_declaration':
      case 'abstract_class_declaration': {
        const nameNode = childByField(node, 'name');
        if (nameNode) addDef(text(nameNode, src), 'class', node);
        break;
      }
      case 'type_alias_declaration':
      case 'interface_declaration':
      case 'enum_declaration': {
        const nameNode = childByField(node, 'name');
        if (nameNode) addDef(text(nameNode, src), 'type', node);
        break;
      }
      case 'variable_declarator': {
        const nameNode = childByField(node, 'name');
        const valueNode = childByField(node, 'value');
        const parentDecl = node.parent && (node.parent.type === 'lexical_declaration' || node.parent.type === 'variable_declaration') ? node.parent : null;
        let declaratorCount = 1;
        if (parentDecl) {
          declaratorCount = 0;
          for (let i = 0; i < parentDecl.namedChildCount; i++) {
            if (parentDecl.namedChild(i).type === 'variable_declarator') declaratorCount += 1;
          }
        }
        if (nameNode && nameNode.type === 'identifier') {
          const vtype = valueNode ? valueNode.type : '';
          const isFnValue = vtype === 'arrow_function' || vtype === 'function_expression';
          let kind = 'variable';
          if (isFnValue) kind = 'function';
          else if (vtype === 'class_expression') kind = 'class';
          // A call / new / await / tagged-template initializer may run
          // user code (a constructor, a factory, a timer install): an
          // unused variable with such an initializer is REVIEW, never
          // SAFE — deleting the declaration would remove the call
          // (batch 81; the JS/TS analogue of the Java FJ-3 rule). The
          // walk covers calls nested inside the initializer (an object
          // literal containing a call still runs it); calls inside a
          // nested function body do not run at initialization, so they
          // do not count. A pure initializer (a literal, an
          // object/array literal with no calls, a name) stays
          // flaggable. A generic function value is a type test
          // candidate (see hasTypeParameters).
          const extra = {};
          if (initHasEffect(valueNode)) extra.callInit = true;
          // A `graphql`-tagged template initializer (batch 119): in
          // a Gatsby page or template the export name is arbitrary
          // — Gatsby extracts every exported graphql tag as the
          // page query — so the grader keeps such a definition by
          // its initializer, not its name. Recorded here; only
          // the Gatsby entry-kind keep reads it.
          // The bundled grammars parse a tagged template as a
          // call_expression whose second child is the
          // template_string; newer grammars use
          // tagged_template_expression. Accept both shapes.
          if (((vtype === 'tagged_template_expression')
            || (vtype === 'call_expression' && valueNode.namedChildCount > 1 && valueNode.namedChild(1).type === 'template_string'))
            && valueNode.namedChildCount > 0
            && valueNode.namedChild(0).type === 'identifier'
            && text(valueNode.namedChild(0), src) === 'graphql') extra.graphqlTag = true;
          if (isFnValue && hasTypeParameters(valueNode)) extra.typeParams = true;
          // An explicit type annotation (`const x: boolean = expr`,
          // batch 81) is a type assertion: deleting the declaration
          // removes the check that expr is assignable to the
          // annotation (the date-fns `_assign` shape). Recorded so
          // the grader can cap annotated variables at REVIEW.
          for (let i = 0; i < node.namedChildCount; i++) {
            if (node.namedChild(i).type === 'type_annotation') { extra.typeAnnotation = true; break; }
          }
          // `const a = 1, b = 2` — the definitions share one statement,
          // so --fix must delete one declarator (commaRange), never the
          // whole line. The declarator node is the definition's range;
          // the statement range lets fix.js delete the whole statement
          // only when every sibling is slated. (Mirrors parse-java.js.)
          if (declaratorCount > 1 && parentDecl) {
            addDef(text(nameNode, src), kind, node, { multiDeclarator: true, statementRange: rangeOf(parentDecl), ...extra });
          } else {
            addDef(text(nameNode, src), kind, node.parent && node.parent.type === 'lexical_declaration' ? node.parent : node, Object.keys(extra).length ? extra : undefined);
          }
        } else if (nameNode && (nameNode.type === 'object_pattern' || nameNode.type === 'array_pattern')) {
          // Destructured bindings (`const { dead } = obj`,
          // `const [unused] = arr`) are definitions too: without this
          // they are invisible to the grader and never flaggable. A
          // bound name is never the whole statement, so it is always a
          // multi-declarator definition — --fix removes just the
          // deletable unit (commaRange), never the line. A direct
          // array element is REVIEW at most (bindingForm): removing it
          // would shift the positions of later elements.
          const bound = [];
          collectPatternBindings(nameNode, src, bound, false);
          for (const b of bound) {
            const extra = { multiDeclarator: true, statementRange: parentDecl ? rangeOf(parentDecl) : rangeOf(node) };
            if (b.positional) extra.bindingForm = 'array-destructure';
            else if (b.restSibling) extra.bindingForm = 'rest-destructure';
            addDef(b.name, 'variable', b.node, extra);
          }
        }
        break;
      }
      case 'method_definition':
      case 'method_signature': {
        const nameNode = childByField(node, 'name');
        if (nameNode) {
          // A getter/setter is invoked by property access, not by a
          // call: `get slots()` runs when code reads `ctx.slots`. The
          // first child of a getter/setter definition is the anonymous
          // `get`/`set` keyword; a plain method has none. The flag
          // lets the grader credit a same-file property access as a
          // use (a plain method needs a bare read or a bare call).
          const first = node.child(0);
          const accessor = first && (first.type === 'get' || first.type === 'set') ? first.type : null;
          // A method_signature has no body: an interface or
          // object-type method is type contract, a class overload
          // signature is a declaration of the implementation below
          // it, and a declare-class method is ambient API. None is
          // code that can be dead, so the grader gives it no
          // finding of its own (the interface/type or the overload
          // implementation still reports) — the same rule a Java
          // abstract/interface method and a TypeScript abstract
          // method already follow. The definition stays, so the
          // types its signature names keep their credit.
          const extra = {};
          if (accessor === 'get') extra.isGetter = true;
          if (accessor === 'set') extra.isSetter = true;
          if (node.type === 'method_signature') extra.signatureOnly = true;
          // Enclosing-class context for framework packs: a method's
          // own decorators say it is a handler (@Get), but a pipe's
          // transform, an interceptor's intercept and a DI class's
          // constructor are invoked because of the CLASS — its
          // stereotype decorator (@Injectable, @Controller) or the
          // interface it implements (PipeTransform, NestInterceptor).
          // Record both so the grader can tell a framework-invoked
          // method from a same-named helper in an ordinary class.
          // Only the nearest class counts; an object-literal method
          // has no class context and records nothing.
          let cls = node.parent;
          while (cls && !['class_declaration', 'abstract_class_declaration', 'class'].includes(cls.type)) cls = cls.parent;
          if (cls) {
            const classDecs = decoratorsOf(cls);
            if (classDecs.length) extra.classDecorators = classDecs;
            const heritage = firstNamed(cls, 'class_heritage');
            const implClause = heritage ? firstNamed(heritage, 'implements_clause') : null;
            if (implClause) {
              const impls = [];
              for (let i = 0; i < implClause.namedChildCount; i++) {
                const c = implClause.namedChild(i);
                if (c.type === 'type_identifier') impls.push(text(c, src));
                else if (c.type === 'generic_type') {
                  const id = firstNamed(c, 'type_identifier') || firstNamed(c, 'nested_type_identifier');
                  if (id) impls.push(text(id, src).split('.').pop());
                } else if (c.type === 'nested_type_identifier') impls.push(text(c, src).split('.').pop());
              }
              if (impls.length) extra.classImplements = impls;
            }
          }
          addDef(text(nameNode, src), 'method', node, Object.keys(extra).length ? extra : undefined);
        }
        break;
      }
      case 'decorator': {
        result.decorators.push(text(node, src));
        break;
      }
      case 'jsx_element':
      case 'jsx_self_closing_element':
        result.hasJsx = true;
        break;
      default:
        break;
    }
  });

  // --- CommonJS require() + dynamic import() value flow ---
  // What a require() credits depends on where its value goes, the
  // same question an ESM import binding answers by name:
  // `const plugin = require('./plugin')` binds the default export
  // to `plugin`, and the plugin is live exactly when `plugin` is
  // used. The inline spellings bind nothing, so they used to credit
  // only the file: `plugins: [require('./plugin')]` in a
  // postcss.config.js left the default export REVIEW ("never
  // imported") with its helper cascading, unlike the ESM default
  // import of the same plugin. A value that escapes — an array or
  // object literal, a call argument or callee, a return, an
  // assignment to a property (`module.exports = require(...)`) —
  // now credits the default export through a synthetic local whose
  // recorded use sits at the require() itself, so the conduit
  // attribution (top-level vs inside a dead definition) works like
  // a named binding's. A member read credits that member
  // (`require('./x').plugin`, `require('./x').default` — the
  // `.default` form credited the export but not its callees,
  // because no local carried the use), a spread credits every
  // export, and an assignment or destructuring assignment binds
  // its target like a declarator does. A discarded value credits
  // nothing beyond the file edge: a bare `require('./x');`
  // statement, `void`/`typeof`/`!` operands and if/while/ternary
  // tests load the module without using its exports. Ternary
  // branches and logical operands flow through to whatever
  // consumes the result, so `const p = cond ? require('./x') :
  // null` binds `p` and an unused `p` still leaves the plugin
  // REVIEW.
  //
  // A dynamic import() is the same question with two more states:
  // its value is a promise of the module namespace, so the walker
  // below tracks a phase — promise, namespace (after `await` or
  // inside a `.then` callback), or one member's value. A member
  // read on the namespace credits that member
  // (`(await import('./x')).default`, `import('./x').then((m) =>
  // m.default())`, `const ns = await import('./x'); ns.default()`),
  // where before only the export itself was credited by the graph's
  // member channel and its callees cascaded REVIEW. The namespace
  // or the promise escaping as a value (returned, passed to a
  // loader like React's `lazy(() => import('./x'))`, spread)
  // credits every export, because the consumer may read any of
  // them. A discarded promise/namespace, a `.catch`-only chain, a
  // `.then` callback that never reads its parameter and a member
  // read on the promise itself (`import('./x').default`, which is
  // undefined) credit nothing beyond the file edge. A static
  // namespace import (`import * as ns`) gets the same member-read
  // scan as an awaited one, so `ns.default()` reaches the default
  // export's callees. The namespace/promise maps are name-based: a
  // same-named unrelated object in the same file can only hide a
  // finding, never create a false SAFE.
  const syntheticUses = [];
  let syntheticSeq = 0;
  const syntheticLocal = (node) => {
    const name = `require#${syntheticSeq++}`;
    syntheticUses.push({ name, startIndex: node.startIndex });
    return name;
  };
  const patternNames = (pattern, node) => {
    const names = [];
    for (let i = 0; i < pattern.namedChildCount; i++) {
      const p = pattern.namedChild(i);
      if (p.type === 'shorthand_property_identifier_pattern') {
        names.push({ imported: text(p, src), local: text(p, src), kind: 'named' });
      } else if (p.type === 'pair_pattern') {
        const key = childByField(p, 'key');
        const val = childByField(p, 'value');
        if (!key || !val) continue;
        const imported = key.type === 'string' || key.type === 'template_string'
          ? staticSpecifier(key, src) : text(key, src);
        if (imported === null) continue;
        const kind = imported === 'default' ? 'default' : 'named';
        if (val.type === 'identifier') {
          names.push({ imported, local: text(val, src), kind });
        } else if (val.type === 'assignment_pattern') {
          const left = childByField(val, 'left');
          if (left && left.type === 'identifier') {
            names.push({ imported, local: text(left, src), kind });
          }
        } else {
          // A nested pattern reads the member object itself.
          names.push({ imported, local: syntheticLocal(node), kind });
        }
      } else if (p.type === 'rest_pattern') {
        names.push({ imported: '*', local: syntheticLocal(node), kind: 'namespace' });
      }
    }
    return names;
  };
  // Namespace locals (`const ns = await import('./x')`, a static
  // `import * as ns`, a `.then` callback parameter) and promise
  // locals (`const p = import('./x')`), by name -> source. The
  // value-flow walker registers bindings; the scans below read
  // what each binding is used for.
  const dynNamespaces = new Map();
  const dynPromises = new Map();
  // Promise.all bindings: name -> { source, index } — the import
  // sits at a known index of the awaited namespace array, so a
  // destructure of that index credits only the names it reads.
  const dynPromiseAlls = new Map();
  const dynNamespaceArrays = new Map();
  const starName = (node) => ({
    imported: '*', local: syntheticLocal(node), kind: 'namespace',
  });
  const memberName = (key, node) => ({
    imported: key,
    local: syntheticLocal(node),
    kind: key === 'default' ? 'default' : 'named',
  });
  // What a namespace binding is used for inside `scope`: a member
  // read credits that member, a destructure binds its names, and
  // the namespace escaping as a value (returned, passed, spread,
  // computed read) credits every export. A discarded namespace
  // (bare statement, `void`/`typeof`/`!`, a test) credits nothing.
  function namespaceUseNames(name, source, scope) {
    const names = [];
    walk(scope, (node) => {
      if (node.type === 'member_expression' || node.type === 'subscript_expression') {
        const obj = childByField(node, 'object');
        if (!obj || obj.type !== 'identifier' || text(obj, src) !== name) return;
        let key = null;
        if (node.type === 'member_expression') {
          const prop = childByField(node, 'property');
          if (prop) key = text(prop, src);
        } else {
          const idx = childByField(node, 'index');
          if (idx) key = staticSpecifier(idx, src);
        }
        names.push(key === null ? starName(obj) : memberName(key, obj));
        return;
      }
      if (node.type === 'spread_element') {
        const arg = node.namedChild(0);
        if (arg && arg.type === 'identifier' && text(arg, src) === name) names.push(starName(arg));
        return;
      }
      if (node.type === 'shorthand_property_identifier' && text(node, src) === name) {
        // `{ ns }` passes the namespace as a value; `export { ns }`
        // re-exports it. Both escape.
        names.push(starName(node));
        return;
      }
      if (node.type !== 'identifier' || text(node, src) !== name) return;
      const parent = node.parent;
      if (!parent) return;
      if ((parent.type === 'member_expression' || parent.type === 'subscript_expression')
        && sameNode(childByField(parent, 'object'), node)) return; // member read, above
      if (parent.type === 'spread_element') return; // spread, above
      const keyNode = childByField(parent, 'key');
      if (keyNode && sameNode(keyNode, node)) return; // a key names, not reads
      switch (parent.type) {
        case 'variable_declarator': {
          if (sameNode(childByField(parent, 'name'), node)) return;
          const pattern = childByField(parent, 'name');
          if (pattern && pattern.type === 'object_pattern') {
            names.push(...patternNames(pattern, parent));
          }
          return; // an identifier pattern is an alias, collected separately
        }
        case 'assignment_expression': {
          if (sameNode(childByField(parent, 'left'), node)) return;
          const left = childByField(parent, 'left');
          if (left && left.type === 'object_pattern') {
            names.push(...patternNames(left, parent));
            return;
          }
          if (left && left.type === 'identifier') return; // alias
          names.push(starName(node));
          return;
        }
        case 'assignment_pattern':
          if (sameNode(childByField(parent, 'left'), node)) return;
          names.push(starName(node));
          return;
        case 'array_pattern':
        case 'object_pattern':
        case 'pair_pattern':
        case 'rest_pattern':
        case 'formal_parameters':
        case 'required_parameter':
        case 'optional_parameter':
        case 'arrow_function':
        case 'function_declaration':
        case 'function_expression':
        case 'generator_function_declaration':
        case 'import_specifier':
        case 'namespace_import':
        case 'labeled_statement':
        case 'break_statement':
        case 'continue_statement':
        case 'type_query':
        case 'expression_statement':
        case 'if_statement':
        case 'while_statement':
        case 'do_statement':
        case 'for_statement':
        case 'switch_statement':
        case 'update_expression':
          return;
        case 'unary_expression':
          if (/^(void|typeof|delete|!)/.test(text(parent, src).trimStart())) return;
          names.push(starName(node));
          return;
        case 'ternary_expression': {
          const cond = childByField(parent, 'condition');
          if (cond && sameNode(cond, node)) return;
          names.push(starName(node));
          return;
        }
        case 'binary_expression': {
          const left = childByField(parent, 'left');
          const right = childByField(parent, 'right');
          const operator = left && right
            ? src.slice(left.endIndex, right.startIndex).trim() : '';
          // The left of `&&` is only tested (`m && m.default()`);
          // every other logical operand may be the result value.
          if (operator === '||' || operator === '??'
            || (operator === '&&' && right && sameNode(right, node))) {
            names.push(starName(node));
          }
          return;
        }
        case 'sequence_expression': {
          const kids = parent.namedChildren;
          if (kids.length && sameNode(kids[kids.length - 1], node)) names.push(starName(node));
          return;
        }
        default:
          names.push(starName(node));
      }
    });
    return names;
  }
  // The namespace a `.then` callback receives: a destructured
  // parameter binds its names, an identifier parameter is scanned
  // like any namespace binding, and a callback that is not a
  // function literal here (a handler passed by name) may read any
  // export. `.then(null, onError)` reads nothing.
  function thenCallbackNames(cb, source, origin) {
    if (!cb) return [];
    if (['null', 'undefined', 'number', 'string', 'true', 'false'].includes(cb.type)) return [];
    if (!['arrow_function', 'function_expression', 'generator_function_expression'].includes(cb.type)) {
      return [starName(origin)];
    }
    let param = childByField(cb, 'parameter');
    if (!param) {
      const params = firstNamed(cb, 'formal_parameters');
      param = params ? params.namedChild(0) : null;
    }
    if (!param) return [];
    if (param.type === 'required_parameter' || param.type === 'optional_parameter') {
      param = param.namedChild(0);
    }
    if (!param) return [];
    if (param.type === 'assignment_pattern') param = childByField(param, 'left') || param;
    if (param.type === 'object_pattern') return patternNames(param, cb);
    if (param.type === 'identifier') return namespaceUseNames(text(param, src), source, cb);
    return [];
  }
  // What a namespace-array binding is used for: the element at
  // the import's index is the namespace, so a member read or
  // destructure of that element credits like a namespace binding,
  // and the array escaping credits every export.
  function namespaceArrayUseNames(name, source, index, scope) {
    const names = [];
    walk(scope || root, (node) => {
      if (node.type === 'subscript_expression') {
        const obj = childByField(node, 'object');
        if (!obj || obj.type !== 'identifier' || text(obj, src) !== name) return;
        const idx = childByField(node, 'index');
        if (!idx || idx.type !== 'number' || Number(text(idx, src)) !== index) return;
        const parent = node.parent;
        if (parent && parent.type === 'member_expression'
          && sameNode(childByField(parent, 'object'), node)) {
          const prop = childByField(parent, 'property');
          names.push(prop ? memberName(text(prop, src), obj) : starName(obj));
          return;
        }
        if (parent && parent.type === 'subscript_expression'
          && sameNode(childByField(parent, 'object'), node)) {
          const key = childByField(parent, 'index');
          const keyText = key ? staticSpecifier(key, src) : null;
          names.push(keyText === null ? starName(obj) : memberName(keyText, obj));
          return;
        }
        if (parent && parent.type === 'variable_declarator'
          && sameNode(childByField(parent, 'value'), node)) {
          const pattern = childByField(parent, 'name');
          if (pattern && pattern.type === 'identifier') {
            dynNamespaces.set(text(pattern, src), source);
            return;
          }
          if (pattern && pattern.type === 'object_pattern') {
            names.push(...patternNames(pattern, parent));
            return;
          }
        }
        if (parent && parent.type === 'expression_statement') return;
        names.push(starName(obj));
        return;
      }
      if (node.type === 'shorthand_property_identifier' && text(node, src) === name) {
        names.push(starName(node));
        return;
      }
      if (node.type !== 'identifier' || text(node, src) !== name) return;
      const parent = node.parent;
      if (!parent) return;
      if (parent.type === 'subscript_expression'
        && sameNode(childByField(parent, 'object'), node)) return; // element read, above
      if (parent.type === 'spread_element') {
        names.push(starName(node));
        return;
      }
      const keyNode = childByField(parent, 'key');
      if (keyNode && sameNode(keyNode, node)) return;
      if (parent.type === 'variable_declarator' || parent.type === 'assignment_expression') {
        const target = parent.type === 'variable_declarator'
          ? childByField(parent, 'name') : childByField(parent, 'left');
        if (target && sameNode(target, node)) return;
        if (target && target.type === 'identifier') return; // alias
        if (target && target.type === 'array_pattern') {
          const element = target.namedChild(index);
          if (element && element.type === 'object_pattern') {
            names.push(...patternNames(element, parent));
          } else if (element && element.type === 'identifier') {
            dynNamespaces.set(text(element, src), source);
          } else if (element && element.type === 'rest_pattern') {
            names.push(starName(node));
          }
          return;
        }
        names.push(starName(node));
        return;
      }
      if (['array_pattern', 'object_pattern', 'pair_pattern', 'rest_pattern',
        'formal_parameters', 'required_parameter', 'optional_parameter',
        'arrow_function', 'function_declaration', 'function_expression',
        'generator_function_declaration', 'import_specifier', 'namespace_import',
        'labeled_statement', 'break_statement', 'continue_statement', 'type_query',
        'expression_statement', 'if_statement', 'while_statement', 'do_statement',
        'for_statement', 'switch_statement', 'update_expression'].includes(parent.type)) return;
      if (parent.type === 'assignment_pattern'
        && sameNode(childByField(parent, 'left'), node)) return;
      if (parent.type === 'unary_expression'
        && /^(void|typeof|delete|!)/.test(text(parent, src).trimStart())) return;
      if (parent.type === 'ternary_expression') {
        const cond = childByField(parent, 'condition');
        if (cond && sameNode(cond, node)) return;
      }
      if (parent.type === 'binary_expression') {
        const left = childByField(parent, 'left');
        const right = childByField(parent, 'right');
        const operator = left && right
          ? src.slice(left.endIndex, right.startIndex).trim() : '';
        if (operator !== '||' && operator !== '??'
          && !(operator === '&&' && right && sameNode(right, node))) return;
      }
      if (parent.type === 'sequence_expression') {
        const kids = parent.namedChildren;
        if (!kids.length || !sameNode(kids[kids.length - 1], node)) return;
      }
      names.push(starName(node));
    });
    return names;
  }
  // The namespace array a Promise.all `.then` callback receives:
  // an array-pattern parameter destructures the import's index, an
  // identifier parameter is scanned like a namespace-array
  // binding, and a handler passed by name may read any export.
  function allCallbackNames(cb, source, origin, index) {
    if (!cb) return [];
    if (['null', 'undefined', 'number', 'string', 'true', 'false'].includes(cb.type)) return [];
    if (!['arrow_function', 'function_expression', 'generator_function_expression'].includes(cb.type)) {
      return [starName(origin)];
    }
    let param = childByField(cb, 'parameter');
    if (!param) {
      const params = firstNamed(cb, 'formal_parameters');
      param = params ? params.namedChild(0) : null;
    }
    if (!param) return [];
    if (param.type === 'required_parameter' || param.type === 'optional_parameter') {
      param = param.namedChild(0);
    }
    if (!param) return [];
    if (param.type === 'assignment_pattern') param = childByField(param, 'left') || param;
    if (param.type === 'identifier') {
      return namespaceArrayUseNames(text(param, src), source, index, cb);
    }
    if (param.type === 'array_pattern') {
      const element = param.namedChild(index);
      if (!element) return [];
      if (element.type === 'object_pattern') return patternNames(element, cb);
      if (element.type === 'identifier') {
        return namespaceUseNames(text(element, src), source, cb);
      }
      if (element.type === 'rest_pattern') return [starName(origin)];
    }
    return [];
  }
  // What a promise binding is used for: `.then` hands the
  // namespace to its callback, `.catch`/`.finally` keep the
  // promise flowing, `await p` is the namespace value, and the
  // promise escaping as a value credits every export. A member
  // read on the promise itself reads no export.
  function promiseUseNames(name, source, allIndex = null) {
    const names = [];
    walk(root, (node) => {
      if (node.type === 'shorthand_property_identifier' && text(node, src) === name) {
        names.push(starName(node));
        return;
      }
      if (node.type !== 'identifier' || text(node, src) !== name) return;
      const parent = node.parent;
      if (!parent) return;
      if (parent.type === 'member_expression' || parent.type === 'subscript_expression') {
        if (!sameNode(childByField(parent, 'object'), node)) return;
        let cur = parent;
        for (;;) {
          const prop = cur.type === 'member_expression' ? childByField(cur, 'property') : null;
          const key = prop ? text(prop, src) : null;
          if (!['then', 'catch', 'finally'].includes(key)) return;
          const call = cur.parent;
          if (!call || call.type !== 'call_expression'
            || !sameNode(childByField(call, 'function'), cur)) return;
          if (key === 'then') {
            const args = firstNamed(call, 'arguments');
            const cb = args ? args.namedChild(0) : null;
            names.push(...(allIndex === null
              ? thenCallbackNames(cb, source, node)
              : allCallbackNames(cb, source, node, allIndex)));
            return;
          }
          const next = call.parent;
          if (next && next.type === 'member_expression'
            && sameNode(childByField(next, 'object'), call)) {
            cur = next;
            continue;
          }
          // The caught promise flows on: awaited, returned, bound.
          names.push(...valueFlowNames(call, source,
            allIndex === null ? 'promise' : 'promise-all', allIndex));
          return;
        }
      }
      if (parent.type === 'spread_element') return; // spreading a promise reads no export
      const keyNode = childByField(parent, 'key');
      if (keyNode && sameNode(keyNode, node)) return;
      switch (parent.type) {
        case 'await_expression':
          names.push(...valueFlowNames(parent, source,
            allIndex === null ? 'namespace' : 'namespace-array', allIndex));
          return;
        case 'variable_declarator':
        case 'assignment_expression': {
          const target = parent.type === 'variable_declarator'
            ? childByField(parent, 'name') : childByField(parent, 'left');
          if (target && sameNode(target, node)) return;
          if (target && target.type === 'identifier') return; // alias
          names.push(starName(node));
          return;
        }
        case 'assignment_pattern':
          if (sameNode(childByField(parent, 'left'), node)) return;
          names.push(starName(node));
          return;
        case 'array_pattern':
        case 'object_pattern':
        case 'pair_pattern':
        case 'rest_pattern':
        case 'formal_parameters':
        case 'required_parameter':
        case 'optional_parameter':
        case 'arrow_function':
        case 'function_declaration':
        case 'function_expression':
        case 'generator_function_declaration':
        case 'import_specifier':
        case 'namespace_import':
        case 'labeled_statement':
        case 'break_statement':
        case 'continue_statement':
        case 'type_query':
        case 'expression_statement':
        case 'if_statement':
        case 'while_statement':
        case 'do_statement':
        case 'for_statement':
        case 'switch_statement':
        case 'update_expression':
          return;
        case 'unary_expression':
          if (/^(void|typeof|delete|!)/.test(text(parent, src).trimStart())) return;
          names.push(starName(node));
          return;
        case 'ternary_expression': {
          const cond = childByField(parent, 'condition');
          if (cond && sameNode(cond, node)) return;
          names.push(starName(node));
          return;
        }
        case 'binary_expression': {
          const left = childByField(parent, 'left');
          const right = childByField(parent, 'right');
          const operator = left && right
            ? src.slice(left.endIndex, right.startIndex).trim() : '';
          // The left of `&&` is only tested (`m && m.default()`);
          // every other logical operand may be the result value.
          if (operator === '||' || operator === '??'
            || (operator === '&&' && right && sameNode(right, node))) {
            names.push(starName(node));
          }
          return;
        }
        case 'sequence_expression': {
          const kids = parent.namedChildren;
          if (kids.length && sameNode(kids[kids.length - 1], node)) names.push(starName(node));
          return;
        }
        default:
          names.push(starName(node));
      }
    });
    return names;
  }
  // `const x = ns` / `x = p`: the alias is the same namespace or
  // promise under another name.
  const collectAliases = () => {
    let changed = true;
    while (changed) {
      changed = false;
      walk(root, (node) => {
        let target = null;
        let value = null;
        if (node.type === 'variable_declarator') {
          target = childByField(node, 'name');
          value = childByField(node, 'value');
        } else if (node.type === 'assignment_expression') {
          target = childByField(node, 'left');
          value = childByField(node, 'right');
        } else return;
        if (!target || target.type !== 'identifier' || !value) return;
        let cur = value;
        while (['parenthesized_expression', 'as_expression', 'satisfies_expression',
          'non_null_expression'].includes(cur.type)) {
          cur = cur.namedChild(0);
          if (!cur) return;
        }
        if (cur.type !== 'identifier') return;
        const from = text(cur, src);
        const to = text(target, src);
        if (dynNamespaces.has(from) && !dynNamespaces.has(to)) {
          dynNamespaces.set(to, dynNamespaces.get(from));
          changed = true;
        }
        if (dynPromises.has(from) && !dynPromises.has(to)) {
          dynPromises.set(to, dynPromises.get(from));
          changed = true;
        }
        if (dynPromiseAlls.has(from) && !dynPromiseAlls.has(to)) {
          dynPromiseAlls.set(to, dynPromiseAlls.get(from));
          changed = true;
        }
        if (dynNamespaceArrays.has(from) && !dynNamespaceArrays.has(to)) {
          dynNamespaceArrays.set(to, dynNamespaceArrays.get(from));
          changed = true;
        }
      });
    }
  };
  function valueFlowNames(node, source, phase, allIndex = null) {
    // phase: 'value' (a require() result, or one member's value),
    // 'promise' (a dynamic import() result), 'namespace' (the
    // awaited module object), 'promise-all' / 'namespace-array'
    // (the import sits at allIndex of a Promise.all result).
    let imported = 'default';
    let memberSeen = false;
    const pendingBound = [];
    const valueName = () => (phase === 'value'
      ? {
        imported,
        local: syntheticLocal(node),
        kind: imported === 'default' ? 'default' : 'named',
      }
      : starName(node));
    const boundOrValue = (pattern) => {
      if (!pattern) return null;
      if (pattern.type === 'identifier') {
        if (phase === 'namespace') {
          dynNamespaces.set(text(pattern, src), source);
          return [];
        }
        if (phase === 'promise') {
          dynPromises.set(text(pattern, src), source);
          return [];
        }
        if (phase === 'promise-all') {
          dynPromiseAlls.set(text(pattern, src), { source, index: allIndex });
          return [];
        }
        if (phase === 'namespace-array') {
          dynNamespaceArrays.set(text(pattern, src), { source, index: allIndex });
          return [];
        }
        return [{
          imported,
          local: text(pattern, src),
          kind: imported === 'default' ? 'default' : 'named',
        }];
      }
      if (pattern.type === 'object_pattern' && !memberSeen
        && (phase === 'namespace' || phase === 'value')) {
        return patternNames(pattern, node);
      }
      if (pattern.type === 'array_pattern' && phase === 'namespace-array') {
        const element = pattern.namedChild(allIndex);
        if (!element) return [];
        if (element.type === 'object_pattern') return patternNames(element, node);
        if (element.type === 'identifier') {
          dynNamespaces.set(text(element, src), source);
          return [];
        }
        if (element.type === 'rest_pattern') return [starName(node)];
        return [];
      }
      if (pattern.type === 'array_pattern' && phase !== 'value') return [];
      return null;
    };
    let cur = node;
    for (;;) {
      const parent = cur.parent;
      if (!parent) return [...pendingBound, valueName()];
      switch (parent.type) {
        case 'parenthesized_expression':
        case 'as_expression':
        case 'satisfies_expression':
        case 'non_null_expression':
          cur = parent;
          break;
        case 'await_expression':
          if (phase === 'promise') phase = 'namespace';
          else if (phase === 'promise-all') phase = 'namespace-array';
          cur = parent;
          break;
        case 'array': {
          // An import in a Promise.all/race/any argument array
          // flows to that call's result; any other array literal
          // is a value escape.
          if (phase !== 'promise') return [...pendingBound, valueName()];
          const args = parent.parent;
          const call = args && args.type === 'arguments' ? args.parent : null;
          const callee = call && call.type === 'call_expression'
            ? childByField(call, 'function') : null;
          const calleeText = callee ? text(callee, src) : '';
          if (calleeText === 'Promise.race' || calleeText === 'Promise.any') {
            cur = call;
            break;
          }
          if (calleeText === 'Promise.all') {
            const kids = parent.namedChildren;
            const at = kids.findIndex((k) => sameNode(k, cur));
            if (at < 0) return [...pendingBound, valueName()];
            allIndex = at;
            phase = 'promise-all';
            cur = call;
            break;
          }
          return [...pendingBound, valueName()];
        }
        case 'binary_expression': {
          // A logical operand's value flows through (`require() ||
          // fallback` is whichever side wins); any other operator
          // consumes the value where it sits.
          const left = childByField(parent, 'left');
          const right = childByField(parent, 'right');
          const operator = left && right
            ? src.slice(left.endIndex, right.startIndex).trim() : '';
          if (operator === '||' || operator === '&&' || operator === '??') {
            cur = parent;
            break;
          }
          // Comparing or coercing a namespace/promise reads no
          // export; a member value is consumed where it sits.
          if (phase !== 'value') return pendingBound;
          return [...pendingBound, valueName()];
        }
        case 'ternary_expression': {
          const cond = childByField(parent, 'condition');
          if (cond && sameNode(cond, cur)) return pendingBound;
          cur = parent;
          break;
        }
        case 'sequence_expression': {
          const kids = parent.namedChildren;
          if (kids.length && sameNode(kids[kids.length - 1], cur)) {
            cur = parent;
            break;
          }
          return pendingBound;
        }
        case 'member_expression':
        case 'subscript_expression': {
          const obj = childByField(parent, 'object');
          if (!obj || !sameNode(obj, cur)) {
            if (phase !== 'value') return pendingBound;
            return [...pendingBound, valueName()];
          }
          let key = null;
          if (parent.type === 'member_expression') {
            const prop = childByField(parent, 'property');
            if (prop) key = text(prop, src);
          } else {
            const idx = childByField(parent, 'index');
            if (idx) key = staticSpecifier(idx, src);
          }
          if (phase === 'promise' || phase === 'promise-all') {
            // Only the promise methods reach the namespace; any
            // other member of a promise is not an export.
            if (!['then', 'catch', 'finally'].includes(key)) return pendingBound;
            const call = parent.parent;
            if (!call || call.type !== 'call_expression'
              || !sameNode(childByField(call, 'function'), parent)) return pendingBound;
            if (key === 'then') {
              const args = firstNamed(call, 'arguments');
              const cb = args ? args.namedChild(0) : null;
              return [...pendingBound, ...(phase === 'promise'
                ? thenCallbackNames(cb, source, node)
                : allCallbackNames(cb, source, node, allIndex))];
            }
            cur = call; // a caught promise is still a promise
            break;
          }
          if (phase === 'namespace-array') {
            // Only the import's own index is the namespace.
            const idx = parent.type === 'subscript_expression'
              ? childByField(parent, 'index') : null;
            if (idx && idx.type === 'number' && Number(text(idx, src)) === allIndex) {
              phase = 'namespace';
              cur = parent;
              break;
            }
            if (idx && idx.type === 'number') return pendingBound;
            return [...pendingBound, starName(node)];
          }
          if (!memberSeen) {
            memberSeen = true;
            if (key === null) {
              // A computed key can read any export.
              return [...pendingBound, starName(node)];
            }
            imported = key;
            phase = 'value';
          }
          cur = parent;
          break;
        }
        case 'spread_element':
          if (phase === 'promise' || phase === 'promise-all') return pendingBound;
          if (memberSeen) return [...pendingBound, valueName()];
          return [...pendingBound, starName(node)];
        case 'call_expression':
        case 'new_expression': {
          const callee = childByField(parent, 'function')
            || childByField(parent, 'constructor');
          if (callee && sameNode(callee, cur) && phase !== 'value') {
            return pendingBound; // a namespace/promise is not callable
          }
          return [...pendingBound, valueName()];
        }
        case 'variable_declarator': {
          const value = childByField(parent, 'value');
          if (!value || !sameNode(value, cur)) return [...pendingBound, valueName()];
          const bound = boundOrValue(childByField(parent, 'name'));
          if (!bound) return [...pendingBound, valueName()];
          const decl = parent.parent;
          if (decl && decl.parent && decl.parent.type === 'export_statement') {
            return [...pendingBound, ...bound, valueName()];
          }
          return [...pendingBound, ...bound];
        }
        case 'assignment_expression': {
          const right = childByField(parent, 'right');
          if (!right || !sameNode(right, cur)) return [...pendingBound, valueName()];
          const bound = boundOrValue(childByField(parent, 'left'));
          if (!bound) return [...pendingBound, valueName()];
          // The assigned value also flows upward (`[p = require()]`
          // escapes even when `p` is never read); a discarded
          // assignment keeps only the binding.
          pendingBound.push(...bound);
          cur = parent;
          break;
        }
        case 'assignment_pattern': {
          const right = childByField(parent, 'right');
          const left = childByField(parent, 'left');
          if (right && sameNode(right, cur) && left) {
            const bound = boundOrValue(left);
            if (bound) return [...pendingBound, ...bound];
          }
          if (phase !== 'value') return pendingBound;
          return [...pendingBound, valueName()];
        }
        case 'expression_statement':
        case 'if_statement':
        case 'while_statement':
        case 'do_statement':
        case 'for_statement':
        case 'switch_statement':
          return pendingBound;
        case 'unary_expression': {
          if (/^(void|typeof|delete|!)/.test(text(parent, src).trimStart())) {
            return pendingBound;
          }
          if (phase !== 'value') return pendingBound;
          return [...pendingBound, valueName()];
        }
        default:
          return [...pendingBound, valueName()];
      }
    }
  }
  walk(root, (node) => {
    if (node.type === 'call_expression') {
      const fn = childByField(node, 'function');
      if (fn && text(fn, src) === 'require') {
        result.hasModuleSyntax = true;
        const args = firstNamed(node, 'arguments');
        const firstArg = args ? args.namedChild(0) : null;
        const source = staticSpecifier(firstArg, src);
        if (source !== null) {
          const names = valueFlowNames(node, source, 'value');
          result.imports.push({ names, source, range: rangeOf(node.parent || node), sideEffect: names.length === 0 });
        }
      }
    }
    if (node.type === 'assignment_expression') {
      const left = childByField(node, 'left');
      const right = childByField(node, 'right');
      if (left && /^module\.exports|^exports\./.test(text(left, src))) result.hasModuleSyntax = true;
      if (left && right && text(left, src) === 'module.exports' && right.type === 'object') {
        for (let i = 0; i < right.namedChildCount; i++) {
          const p = right.namedChild(i);
          if (p.type === 'shorthand_property_identifier') {
            result.exports.push({ name: text(p, src), local: text(p, src), kind: 'named', range: rangeOf(node), isDefault: false });
          } else if (p.type === 'pair') {
            const key = childByField(p, 'key');
            const val = childByField(p, 'value');
            if (key) result.exports.push({ name: text(key, src), local: val ? text(val, src) : text(key, src), kind: 'named', range: rangeOf(node), isDefault: false });
          }
        }
      }
      // `exports.NAME = <rhs>` / `module.exports.NAME = <rhs>` is an
      // export assignment, not a use of the right-hand side: without an
      // export entry the definition never got a finding at all (the RHS
      // bare identifier counted as a use, batch 53's §5 leftover). The
      // local is the RHS bare identifier when there is one (an anonymous
      // function / arrow / literal exports no local definition — the
      // file finding covers it). The "Mark exported definitions" pass
      // below picks these entries up like any other export.
      const assignMatch = left && /^exports\.([A-Za-z_$][\w$]*)$/.test(text(left, src))
        ? text(left, src).match(/^exports\.([A-Za-z_$][\w$]*)$/)
        : left && /^module\.exports\.([A-Za-z_$][\w$]*)$/.test(text(left, src))
          ? text(left, src).match(/^module\.exports\.([A-Za-z_$][\w$]*)$/)
          : null;
      if (assignMatch && right) {
        const local = right.type === 'identifier' ? text(right, src) : null;
        result.exports.push({ name: assignMatch[1], local, kind: 'named', range: rangeOf(node), isDefault: false });
      }
    }
  });

  // --- Dynamic import(): credit by value flow, like require() ---
  // The import() value is a promise of the namespace; the walker
  // above follows it through `await`, `.then`, member reads,
  // destructures and escapes, registering namespace/promise
  // bindings for the scans that follow. A destructured await
  // (`const { a } = await import('./x')`) imports a, exactly like
  // require (Knip 6.51.0 #2480 shape).
  walk(root, (node) => {
    let source = null;
    if (node.type === 'call_expression') {
      const fn = childByField(node, 'function');
      if (!fn || fn.type !== 'import') return;
      const args = firstNamed(node, 'arguments');
      const firstArg = args ? args.namedChild(0) : null;
      source = staticSpecifier(firstArg, src);
      if (source === null) return;
    } else if (node.type === 'import_expression') {
      const args = firstNamed(node, 'arguments');
      const firstArg = args ? args.namedChild(0) : null;
      source = staticSpecifier(firstArg, src);
      if (source === null) return;
    } else {
      return;
    }
    const names = valueFlowNames(node, source, 'promise');
    if (names.length > 0) {
      // Range over the binding the import feeds, when there is one,
      // so an unused destructured local reports once as an unused
      // import, not again as an unused variable.
      let rangeNode = node;
      let up = node.parent;
      while (up && ['await_expression', 'parenthesized_expression', 'as_expression',
        'satisfies_expression', 'non_null_expression', 'member_expression',
        'subscript_expression'].includes(up.type)) {
        rangeNode = up;
        up = up.parent;
      }
      if (up && (up.type === 'variable_declarator' || up.type === 'assignment_expression')) {
        rangeNode = up;
      }
      result.imports.push({ names, source, range: rangeOf(rangeNode), sideEffect: false });
    }
  });
  // A static namespace import is scanned like an awaited one, so
  // `ns.default()` reaches the default export's callees instead of
  // leaving them cascading. A re-export (`export * as ns from`)
  // binds no local and is skipped.
  for (const imp of result.imports) {
    if (imp.reExport) continue;
    for (const n of imp.names || []) {
      if (n.kind === 'namespace' && n.local && !n.local.includes('#')
        && !dynNamespaces.has(n.local)) {
        dynNamespaces.set(n.local, imp.source);
      }
    }
  }
  collectAliases();
  // Scan entries carry an empty range: the uses are attributed by
  // the synthetic locals' positions, and a whole-file range would
  // blank the source text other module-local checks read.
  // Promise bindings first: awaiting one registers a namespace
  // binding, and a caught promise bound to a new name is a promise
  // binding of its own, so scan until no new binding appears.
  const scannedPromises = new Set();
  for (;;) {
    const pending = [
      ...[...dynPromises].map(([name, source]) => [name, source, null]),
      ...[...dynPromiseAlls].map(([name, v]) => [name, v.source, v.index]),
    ].filter(([name, , index]) => !scannedPromises.has(`${name}\0${index}`));
    if (pending.length === 0) break;
    for (const [name, source, index] of pending) {
      scannedPromises.add(`${name}\0${index}`);
      const names = promiseUseNames(name, source, index);
      if (names.length > 0) {
        result.imports.push({
          names, source, range: { startIndex: 0, endIndex: 0, startLine: 1, endLine: 1 }, sideEffect: false,
        });
      }
    }
    collectAliases();
  }
  collectAliases();
  for (const [name, source] of dynNamespaces) {
    const names = namespaceUseNames(name, source, root);
    if (names.length > 0) {
      result.imports.push({
        names, source, range: { startIndex: 0, endIndex: 0, startLine: 1, endLine: 1 }, sideEffect: false,
      });
    }
  }
  for (const [name, v] of dynNamespaceArrays) {
    const names = namespaceArrayUseNames(name, v.source, v.index, root);
    if (names.length > 0) {
      result.imports.push({
        names, source: v.source, range: { startIndex: 0, endIndex: 0, startLine: 1, endLine: 1 }, sideEffect: false,
      });
    }
  }

  // Mark exported definitions.
  // A re-export (`export { foo } from './x'`) exports the OTHER
  // module's foo, not a local definition of that name — a local
  // `function foo()` in the same file is a separate, dead binding
  // (batch 27). Only local export entries mark definitions exported.
  const exportNames = new Map(); // local name -> export entry
  for (const e of result.exports) if (!e.reExport) exportNames.set(e.local, e);
  for (const d of result.definitions) {
    if (exportNames.has(d.name)) {
      d.exported = true;
      d.isDefault = Boolean(exportNames.get(d.name).isDefault);
    }
  }
  // `export default function foo()` — the function_declaration is a child of
  // export_statement, so it was already collected; the default flag above covers it.

  // --- pass 2: references, calls, strings, dynamic imports ---
  // Reference occurrences with positions, for per-definition scopes
  // (same-file cascade): which definition body each reference sits in.
  // `references` stays the flat file-level set; occurrences are the
  // positioned twin used to build each definition's `uses` list.
  const occurrences = [];
  // Synthetic require() locals (above): their use is the require()
  // call itself, positioned so the per-definition scopes attribute
  // it to the enclosing definition or the top level.
  for (const u of syntheticUses) {
    result.references.add(u.name);
    occurrences.push({ name: u.name, startIndex: u.startIndex });
  }
  // Bare-name references: identifiers read as values, type names, JSX
  // component names and shorthand properties — never a member/property
  // name (`obj.foo` names the member `foo`, not a variable `foo`) and
  // never the base of a member call. The flat `references` set keeps
  // every name (methods must stay live through `obj.method()`), but a
  // LOCAL definition can only be read by its bare name: the old
  // name-keyed same-file flag swallowed a dead local `foo` whenever
  // the file also called a same-named method. Serialised as a sorted
  // array, like topLevelUses, so the parse cache round-trips it.
  const bareReferences = new Set();
  // Member reads, recorded explicitly (batch 112): `obj.foo`,
  // `obj['foo']`, a destructuring key (`const { foo } = obj`,
  // `({ foo: bar }) => ...`) and a qualified type (`ns.Foo`) each
  // read the member `foo` off some object. The graph credits an
  // export of an imported module when the importer member-reads its
  // name (the require()/dynamic-import namespace channel). It used
  // to infer member reads as `references - bareReferences`, which
  // loses the read whenever the same name is ALSO used bare in the
  // importer (`const extra = await import('./infra/extra');
  // extra.extra`, or a local `readVal` beside `ns.readVal`) — only
  // member CALLS had a rescue, so a live non-call member read
  // graded SAFE. The inference also over-kept: an object-literal
  // key (`{ controlVal: 1 }`) is a property_identifier reference
  // with no bare use, so it read as a member access it never was.
  // An explicit set fixes both directions. Object-literal keys,
  // method/field declarations and `exports.NAME =` names are NOT
  // member reads and stay out. Serialised sorted, like
  // bareReferences, so the parse cache round-trips it.
  const memberRefs = new Set();
  const addRef = (name, node, startIndex) => {
    if (!name) return;
    result.references.add(name);
    occurrences.push({ name, startIndex: startIndex !== undefined ? startIndex : (node ? node.startIndex : 0) });
  };
  const addBareRef = (name, node, startIndex) => {
    if (!name) return;
    addRef(name, node, startIndex);
    bareReferences.add(name);
  };
  // Names bound by imports, for the export_specifier rule below.
  const importLocals = new Set();
  for (const imp of result.imports) {
    for (const n of imp.names || []) importLocals.add(n.local);
  }
  // True when the node sits under a `@decorator`. A decorator's member
  // name (`@app.command()` in TS, `@Component({...})` in Angular) names
  // a member of the decorator object, not a local definition of the same
  // name — without this, a decorated definition always looked used by
  // its own decorator. The decorator's object itself still counts.
  const insideDecorator = (node) => {
    let a = node.parent;
    let steps = 0;
    while (a && steps < 6) {
      if (a.type === 'decorator') return true;
      a = a.parent;
      steps++;
    }
    return false;
  };

  const isPropertyDefinitionSite = (node) => {
    const p = node.parent;
    if (!p) return false;
    if (['method_definition', 'method_signature', 'abstract_method_signature', 'field_definition', 'property_signature'].includes(p.type)) {
      return sameNode(childByField(p, 'name'), node);
    }
    return false;
  };

  // True when the identifier is the value of a `key: value` pair inside
  // a `module.exports = { ... }` object literal: `module.exports =
  // { dead: deadFn }` exports deadFn, it does not use it — the
  // shorthand `{ dead }` form is already excluded in the
  // shorthand_property_identifier branch below, but the pair form
  // counted the value as a use, so the definition never got a finding.
  // (A nested object value is not excluded: it is not a direct export.)
  const isModuleExportsPairValue = (node) => {
    const pair = node.parent;
    if (!pair || pair.type !== 'pair') return false;
    if (!sameNode(childByField(pair, 'value'), node)) return false;
    const obj = pair.parent;
    if (!obj || obj.type !== 'object') return false;
    const assign = obj.parent;
    if (!assign || assign.type !== 'assignment_expression') return false;
    const left = childByField(assign, 'left');
    return Boolean(left && text(left, src) === 'module.exports');
  };

  // True when the property name is the left side of an
  // `exports.NAME = ...` / `module.exports.NAME = ...` export
  // assignment: the member name IS the export name, not a use of a
  // local of that name — without this, a same-name export
  // (`exports.deadFn = deadFn`) made the definition look used by its
  // own file and it never got a finding.
  const isExportsAssignmentName = (node) => {
    const member = node.parent;
    if (!member || member.type !== 'member_expression') return false;
    if (!sameNode(childByField(member, 'property'), node)) return false;
    const assign = member.parent;
    if (!assign || assign.type !== 'assignment_expression') return false;
    if (!sameNode(childByField(assign, 'left'), member)) return false;
    const t = text(childByField(assign, 'left'), src);
    return /^exports\.[A-Za-z_$][\w$]*$/.test(t) || /^module\.exports\.[A-Za-z_$][\w$]*$/.test(t);
  };

  // True when the identifier is the right-hand side of an
  // `exports.NAME = <rhs>` / `module.exports.NAME = <rhs>` export
  // assignment: the RHS is the exported value, not a use of the local
  // binding — same rule as isModuleExportsPairValue above, and as the
  // `export default foo;` branch below (re-exporting an IMPORTED
  // binding still counts as a use of the import, so the caller checks
  // importLocals before skipping).
  const isExportsAssignmentValue = (node) => {
    const assign = node.parent;
    if (!assign || assign.type !== 'assignment_expression') return false;
    if (!sameNode(childByField(assign, 'right'), node)) return false;
    const left = childByField(assign, 'left');
    if (!left) return false;
    const t = text(left, src);
    return /^exports\.[A-Za-z_$][\w$]*$/.test(t) || /^module\.exports\.[A-Za-z_$][\w$]*$/.test(t);
  };

  const isDefinitionSite = (node) => {
    const p = node.parent;
    if (!p) return false;
    if (p.type === 'variable_declarator' && sameNode(childByField(p, 'name'), node)) return true;
    if ((p.type === 'function_declaration' || p.type === 'class_declaration' || p.type === 'abstract_class_declaration' || p.type === 'type_alias_declaration' || p.type === 'interface_declaration' || p.type === 'enum_declaration') && sameNode(childByField(p, 'name'), node)) return true;
    if (p.type === 'import_specifier' || p.type === 'export_specifier') return true;
    if (p.type === 'import_clause') return true;
    if (p.type === 'namespace_import') return true;
    if (p.type === 'property_signature' && sameNode(childByField(p, 'name'), node)) return true;
    // Destructuring bindings (`const { a: b } = obj`, `const [c] = arr`):
    // the bound identifier's parent is the pattern node, not the
    // declarator — without this the binding reads as a reference to itself.
    if (p.type === 'pair_pattern' || p.type === 'rest_pattern' || p.type === 'array_pattern') return true;
    if (p.type === 'assignment_pattern' && sameNode(childByField(p, 'left'), node)) return true;
    // A plain assignment target is a write, not a read:
    // `plugin = require('./plugin')` binds the import, and counting
    // the target as a use made an assigned-but-never-read binding
    // look live. An augmented assignment (`x += 1`) reads first, so
    // only the bare `=` operator is excluded. A for-in/of target is
    // the same write-only shape.
    if (p.type === 'assignment_expression' && sameNode(childByField(p, 'left'), node)) {
      const right = childByField(p, 'right');
      const between = right ? src.slice(node.endIndex, right.startIndex) : '';
      if (/^\s*=\s*$/.test(between)) return true;
    }
    if (p.type === 'for_in_statement' && sameNode(childByField(p, 'left'), node)) return true;
    return false;
  };

  walk(root, (node) => {
    if (node.type === 'identifier') {
      if (node.parent && node.parent.type === 'export_statement'
        && sameNode(childByField(node.parent, 'value'), node)) {
        // `export default foo;` — the identifier IS the exported
        // binding, not a use of it. A local definition is marked
        // exported by pass 1 and grades on its importers, like
        // `export { foo }` (which the export_specifier rule below
        // already skips). But re-exporting an import
        // (`import foo from './x'; export default foo;`) IS a use of
        // the imported binding, so imported names still count.
        if (importLocals.has(text(node, src))) addRef(text(node, src), node);
      } else if (isModuleExportsPairValue(node)) {
        // `module.exports = { dead: deadFn }` — the value is the export,
        // not a use of the local binding. (The shorthand `{ dead }`
        // form is handled in the shorthand_property_identifier branch.)
      } else if (isExportsAssignmentValue(node)) {
        // `exports.dead = deadFn` — the RHS is the exported value, not
        // a use of the local binding. Re-exporting an IMPORTED binding
        // still counts as a use of the import, like `export default foo`
        // above, so the re-export keeps the import live.
        if (importLocals.has(text(node, src))) addRef(text(node, src), node);
      } else if (!isDefinitionSite(node)) addBareRef(text(node, src), node);
      else if (node.parent && node.parent.type === 'export_specifier'
        && sameNode(childByField(node.parent, 'name'), node)
        && importLocals.has(text(node, src))) {
        // `export { RequestOptions }` re-exports an import: the name is
        // a use of the imported binding, not a definition. (A plain
        // `export { localFn }` is NOT added — the local definition stays
        // REVIEW as a public export instead of going invisible.)
        // But `export { foo } from './x'` re-exports the OTHER
        // module's foo: the name is not a use of anything in this file,
        // so a local `function foo()` in the same file must not look
        // used by it (batch 27). The re-export's own import record
        // still puts `foo` in importLocals, so the `from` string on the
        // export statement is the discriminator.
        let stmt = node.parent;
        while (stmt && stmt.type !== 'export_statement') stmt = stmt.parent;
        if (!stmt || !firstNamed(stmt, 'string')) addRef(text(node, src), node);
      }
    } else if (node.type === 'type_identifier') {
      // Type positions are uses, not declarations: `declare const client:
      // AxiosInstance`, `expectType<Promise<AxiosResponse<User>>>`,
      // `request<User, CustomResponse>()`, `interface P { x: Foo }`.
      // The declaration's own name (`type A = ...`, `interface I {}`)
      // is a type_identifier too — isDefinitionSite excludes it.
      if (!isDefinitionSite(node)) addBareRef(text(node, src), node);
    } else if (node.type === 'property_identifier') {
      // A method/field/property declaration's own name is a definition,
      // not a use: without this, every method looked used by its own
      // declaration line and methods never got findings at all (e.g. a
      // class's neverCalled() was invisible). Object-literal keys and
      // member-access names still count as references. The member name
      // on the left of an `exports.NAME = ...` assignment is an export
      // name, not a use either (isExportsAssignmentName above).
      if (!isPropertyDefinitionSite(node) && !isExportsAssignmentName(node)) addRef(text(node, src), node);
      // Member reads (see memberRefs above): the property of a member
      // expression (`ns.foo`, `ns?.foo`, `<ns.Widget />`, a decorator
      // `@ns.foo`) or the key of a destructuring pair
      // (`const { foo: bar } = obj` reads obj.foo). An object-literal
      // pair key is neither — it writes a key, it reads nothing.
      const p = node.parent;
      if (p && !isExportsAssignmentName(node)
        && ((p.type === 'member_expression' && sameNode(childByField(p, 'property'), node))
          || (p.type === 'pair_pattern' && sameNode(childByField(p, 'key'), node)))) {
        memberRefs.add(text(node, src));
      }
    } else if (node.type === 'shorthand_property_identifier_pattern') {
      // `const { foo } = obj` / `import('./x').then(({ foo }) => ...)`
      // reads obj.foo; the binding itself is a definition, not a
      // reference to a same-named local, so only memberRefs records it.
      memberRefs.add(text(node, src));
    } else if (node.type === 'subscript_expression') {
      // `ns['foo']` / ns[`foo`] read the same member as `ns.foo`. A
      // computed key (`ns[key]`, ns[`x${y}`]) names no static member.
      const index = childByField(node, 'index');
      if (index && (index.type === 'string' || index.type === 'template_string')) {
        const raw = text(index, src);
        if (!raw.includes('${')) {
          const name = raw.replace(/^['"`]|['"`]$/g, '');
          if (name) memberRefs.add(name);
        }
      }
    } else if (node.type === 'nested_type_identifier') {
      // `type T = ns.Foo` reads the type member Foo off the namespace.
      const right = childByField(node, 'right') || node.namedChild(node.namedChildCount - 1);
      if (right) memberRefs.add(text(right, src));
    } else if (node.type === 'jsx_identifier' || node.type === 'jsx_namespace_name') {
      addBareRef(text(node, src), node);
    } else if (node.type === 'comment') {
      // JSDoc {@link X} / {@linkcode X} / {@linkplain X} is a real
      // reference to X: TypeScript resolves the link target, so an
      // import used only in a doc link is used, not dead (vuejs/vue
      // types/options.d.ts imports ObjectDirective / FunctionDirective
      // only for `@deprecated use {@link FunctionDirective} instead`).
      // Only imported bindings get the credit (same rule as the
      // JSX-pragma credit below): a doc mention of a local name must
      // not resurrect a dead local definition, and a {@link} to a
      // name this file never imports changes nothing. A bare word in
      // prose is not a link — only the {@link...} form counts, so a
      // type merely mentioned in a comment sentence stays flaggable.
      for (const m of text(node, src).matchAll(/\{@link(?:code|plain)?\s+([A-Za-z_$][\w$]*)/g)) {
        if (importLocals.has(m[1])) addRef(m[1], node);
      }
    } else if (node.type === 'shorthand_property_identifier') {
      // { graph, findings } in an object literal IS a use of those variables.
      // Except in `module.exports = { foo }`, where it is an export, not a use.
      // The left side must be exactly `module.exports` (the exports object
      // itself): `exports.foo = { bar }` / `module.exports.foo = { bar }`
      // export an OBJECT whose shorthand property IS a use of the local
      // bar — the old `/^exports\./` prefix match wrongly excluded it.
      const obj = node.parent;
      const assign = obj && obj.parent;
      const isModuleExports = assign && assign.type === 'assignment_expression'
        && (() => { const left = childByField(assign, 'left'); return left && text(left, src) === 'module.exports'; })();
      if (!isModuleExports) addBareRef(text(node, src), node);
    } else if (node.type === 'string' || node.type === 'template_string') {
      result.strings.push(text(node, src));
    } else if (node.type === 'new_expression') {
      // `new Client()` invokes the class constructor: without this, a
      // constructor method was flagged REVIEW ("0 callers") even though
      // the class is constructed in-repo. Record it as a call to
      // `constructor`, keeping the constructed class name so the graph
      // can resolve it across files (importer constructs Client from
      // another file -> that file's constructor method is called).
      // Methods are REVIEW at most, so this only removes REVIEW noise —
      // it can never create a SAFE finding.
      const ctor = node.namedChild(0);
      const forClass = ctor ? text(ctor, src).split('.').pop() : null;
      result.calls.push({ name: 'constructor', full: 'constructor', line: node.startPosition.row + 1, startIndex: node.startIndex, forClass });
    } else if (node.type === 'call_expression') {
      const fn = childByField(node, 'function');
      if (fn && fn.type === 'import') {
        // Dynamic import(): in this tree-sitter grammar it parses as a
        // call_expression whose function is an `import` node, not as an
        // import_expression. A static-string target is a real import edge
        // (graph.js), so record it — without this, a file loaded only via
        // import() was kept alive only by the string-reference pass.
        result.hasModuleSyntax = true;
        result.dynamic = true;
        result.dynamicReasons.push(`dynamic import() at line ${node.startPosition.row + 1}`);
        const args = firstNamed(node, 'arguments');
        const firstArg = args ? args.namedChild(0) : null;
        const specifier = staticSpecifier(firstArg, src);
        if (specifier !== null) result.dynamicImports.push(specifier);
      } else if (fn) {
        const callee = text(fn, src);
        const base = callee.split('.').pop();
        // A decorator call (`@app.command()`) is not a call to a local
        // function of the same name — see insideDecorator above.
        // A bare call `foo()` reads the local `foo`; a member call
        // `obj.foo()` names the member, never the local.
        if (!insideDecorator(node)) {
          result.calls.push({ name: base, full: callee, line: node.startPosition.row + 1, startIndex: node.startIndex });
          if (fn.type === 'identifier') addBareRef(base, fn);
          else addRef(base, fn);
        }
        if (base === 'require') {
          const args = firstNamed(node, 'arguments');
          const firstArg = args ? args.namedChild(0) : null;
          if (staticSpecifier(firstArg, src) === null) {
            result.dynamic = true;
            result.dynamicReasons.push(`dynamic require() at line ${node.startPosition.row + 1}`);
          }
        }
      }
    } else if (node.type === 'import_expression') {
      result.hasModuleSyntax = true;
      result.dynamic = true;
      result.dynamicReasons.push(`dynamic import() at line ${node.startPosition.row + 1}`);
      const args = firstNamed(node, 'arguments');
      const firstArg = args ? args.namedChild(0) : null;
      if (firstArg && firstArg.type === 'string') {
        result.dynamicImports.push(text(firstArg, src).replace(/^['"`]|['"`]$/g, ''));
      }
    }
  });

  // --- pass 3: unreachable code ---
  const srcLinesJs = src.split('\n');
  walk(root, (node) => {
    if (node.type === 'statement_block' || node.type === 'program') {
      let terminated = false;
      let terminatedLine = -1; // line of the return/throw/break/continue
      for (let i = 0; i < node.namedChildCount; i++) {
        const stmt = node.namedChild(i);
        if (stmt.type === 'comment') continue; // a trailing comment is not code
        if (terminated) {
          const t = text(stmt, src).trim();
          // Function declarations hoist to the top of their enclosing
          // function (or block), so a helper declared textually after
          // a `return` is still callable before it — SvelteKit's
          // `get_data_type` / `apply_handle` / `create_*_loader`
          // helpers are declared this way and called above the return.
          // Async functions share the `function_declaration` node;
          // generators are `generator_function_declaration`. Other
          // declarations do not hoist into usable code (a class sits
          // in the temporal dead zone, a const initializer never runs),
          // so they stay unreachable.
          const isHoistedFn = stmt.type === 'function_declaration' || stmt.type === 'generator_function_declaration';
          // Intentional unreachable code, marked `/* istanbul ignore
          // next */` (or a `# pragma: no cover` in embedded code): the
          // author knows it never runs, so it is not dead code to delete.
          // The marker sits on the terminating statement or the line
          // above it (`/* istanbul ignore next */` above a `throw`), so
          // both the statement's and the terminator's lines are checked.
          const checkIgnored = (row) => {
            const a = srcLinesJs[row] || '';
            const b = row > 0 ? (srcLinesJs[row - 1] || '') : '';
            return /istanbul ignore/.test(a) || /istanbul ignore/.test(b)
              || /pragma:\s*no cover/.test(a) || /pragma:\s*no cover/.test(b);
          };
          if (!isHoistedFn && t && t !== '}' && t.length > 0 && !checkIgnored(stmt.startPosition.row) && !checkIgnored(terminatedLine)) {
            result.unreachable.push({ range: rangeOf(stmt), line: stmt.startPosition.row + 1, reason: 'code after return/throw/break/continue', snippet: t.slice(0, 120) });
          }
        }
        if (['return_statement', 'throw_statement', 'break_statement', 'continue_statement'].includes(stmt.type)) { terminated = true; terminatedLine = stmt.startPosition.row; }
      }
    }
    if (node.type === 'if_statement') {
      const cond = childByField(node, 'condition');
      if (cond) {
        const parenthesized = firstNamed(cond, 'parenthesized_expression');
        const inner = parenthesized ? parenthesized.namedChild(0) : cond.namedChild(0);
        if (inner && inner.type === 'false') {
          result.unreachable.push({ range: rangeOf(node), line: node.startPosition.row + 1, reason: 'if (false) branch is never taken', snippet: text(node, src).slice(0, 120) });
        }
      }
    }
  });

  // De-duplicate definitions (a node visited twice via export + declaration).
  const seen = new Set();
  result.definitions = result.definitions.filter((d) => {
    const k = `${d.name}:${d.range.startIndex}:${d.range.endIndex}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  // --- pass 4: per-definition reference scopes (same-file cascade) ---
  // A reference belongs to the innermost definition whose range
  // contains it (a method body beats its class, a nested function beats
  // its outer function); references outside every definition are
  // top-level uses — module code that runs on import. Calls contribute
  // their callee name the same way (a `new Foo()` inside a function is
  // a use of Foo and of `constructor` by that function, not by the
  // file). A call without a recorded position is treated as top-level
  // (fail-open: it keeps the name alive). The confidence engine uses
  // these scopes to decide whether a same-file use comes from live
  // code: a name used only inside a dead definition is dead too, and a
  // name used only by itself (pure recursion) has no live user at all.
  // `uses` and `topLevelUses` are plain sorted arrays, so the parse
  // cache serialises them unchanged.
  for (const c of result.calls) {
    occurrences.push({ name: c.name, startIndex: c.startIndex !== undefined ? c.startIndex : -1 });
  }
  // Variable definitions are NOT scopes: an initializer runs in the
  // enclosing scope, not when the variable is read (`const x =
  // helper()` at module level calls helper() on import, and
  // `_first = _second = _helper` aliases _helper at import). So
  // references inside a variable's range belong to the enclosing
  // definition (or the top level), never to the variable itself — a
  // dead variable must not take its initializer's references down with
  // it. Function-valued variables are kind 'function', not 'variable',
  // so their bodies still scope to them.
  const scopeDefs = result.definitions.filter((d) => d.kind !== 'variable');
  const defsByStart = [...scopeDefs].sort((a, b) => a.range.startIndex - b.range.startIndex);
  // Sweep attribution (attribute.js, batch 137): amortized O(1)
  // per occurrence when definition ranges nest; the linear scan
  // below remains the fallback when they do not.
  const bestByStart = innermostByStart(
    scopeDefs.map((d) => ({ startIndex: d.range.startIndex, endIndex: d.range.endIndex, ref: d })),
    occurrences.map((o) => o.startIndex),
  );
  const usesByDef = new Map();
  const topLevelUses = new Set();
  for (const occ of occurrences) {
    if (occ.startIndex < 0) { topLevelUses.add(occ.name); continue; }
    let best = null;
    if (bestByStart) {
      best = bestByStart.get(occ.startIndex) || null;
    } else {
      for (const d of defsByStart) {
        if (d.range.startIndex > occ.startIndex) break; // sorted: no later def can contain it
        if (occ.startIndex < d.range.endIndex) {
          if (!best || (d.range.endIndex - d.range.startIndex) < (best.range.endIndex - best.range.startIndex)) best = d;
        }
      }
    }
    if (best) {
      if (!usesByDef.has(best)) usesByDef.set(best, new Set());
      usesByDef.get(best).add(occ.name);
    } else topLevelUses.add(occ.name);
  }
  for (const d of result.definitions) d.uses = [...(usesByDef.get(d) || [])].sort();
  result.topLevelUses = [...topLevelUses].sort();
  result.bareReferences = [...bareReferences].sort();
  result.memberRefs = [...memberRefs].sort();

  // JSX-pragma imports count as uses when the file contains JSX (see
  // the decision block above): the transform calls the pragma factory
  // for every element, so the import is used even though its name
  // never appears in the source text. Applied here, after the
  // reference passes, so it only affects the file-level reference set
  // the dead-import check reads — never the per-definition scopes.
  if (result.hasJsx) {
    const importLocals = new Set();
    for (const imp of result.imports) {
      for (const n of imp.names || []) importLocals.add(n.local);
    }
    for (const name of JSX_PRAGMA_NAMES) {
      if (importLocals.has(name)) result.references.add(name);
    }
  }

  return result;
}

module.exports = { parseJsTs, hasSyntaxErrors, parserFor, parseSource, rewriteImportTypeArgs, rewriteExportTypeStar };
