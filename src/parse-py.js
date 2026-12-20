'use strict';

/**
 * Python parser built on tree-sitter.
 * Same output shape as the JS parser: imports, exports (public names),
 * definitions, references, calls, dynamic, strings, unreachable, decorators.
 */

const Parser = require('tree-sitter');
const Python = require('tree-sitter-python');
const path = require('path');
const { snapshotTree } = require('./tree-snapshot');
const { innermostByStart } = require('./attribute');

let parser = null;
function getParser() {
  if (!parser) {
    parser = new Parser();
    parser.setLanguage(Python);
  }
  return parser;
}

function rangeOf(node) {
  return {
    startIndex: node.startIndex,
    endIndex: node.endIndex,
    startLine: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
  };
}

// See parse-js.js parseSource/text: the 32 KiB string limit, the
// callback form for every file, UTF-16 offsets throughout, and the
// surrogate-pair-safe chunk end.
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

function text(node, src) {
  return src.slice(node.startIndex, node.endIndex);
}

// Full-tree syntax check for the --fix safety net (fix.js): walks every
// child, not just named ones — a MISSING token is anonymous, so the
// named walk in parsePy's pass 0 misses it. Valid code produces no
// ERROR / MISSING nodes.
function hasSyntaxErrors(src) {
  const tree = parseSource(getParser(), src);
  const stack = [snapshotTree(tree.rootNode, src)];
  while (stack.length) {
    const node = stack.pop();
    if (node.type === 'ERROR' || node.isMissing) return true;
    for (let i = 0; i < node.childCount; i++) stack.push(node.child(i));
  }
  return false;
}

function walk(node, fn) {
  fn(node);
  const kids = node.namedChildren;
  for (let i = 0; i < kids.length; i++) walk(kids[i], fn);
}

function childByField(node, field) {
  try { return node.childForFieldName(field); } catch (_) { return null; }
}

// See parse-js.js: node wrapper identity is not stable across calls in
// this tree-sitter binding, so node sameness is compared by position.
function sameNode(a, b) {
  return Boolean(a && b && a.startIndex === b.startIndex && a.endIndex === b.endIndex);
}

const DUNDER_KEEP = new Set([
  '__init__', '__str__', '__repr__', '__len__', '__iter__', '__next__',
  '__enter__', '__exit__', '__call__', '__eq__', '__hash__', '__bool__',
  '__getitem__', '__setitem__', '__delitem__', '__contains__',
]);

// The identifier bound by a `with ... as x` / `except E as x` clause:
// the as_pattern's last child is an as_pattern_target wrapping it.
function asPatternTarget(node) {
  if (!node) return null;
  for (let i = 0; i < node.namedChildCount; i++) {
    const c = node.namedChild(i);
    if (c.type === 'as_pattern_target') return c.namedChild(0) || null;
  }
  return null;
}

// True when the identifier node is a binding target inside a Python
// assignment pattern (plain name, tuple/list unpacking, as-alias).
function isPatternTarget(node, pattern) {
  if (!pattern) return false;
  if (pattern.type === 'identifier') return sameNode(pattern, node);
  if (pattern.type === 'as_pattern') {
    const target = asPatternTarget(pattern);
    return Boolean(target && sameNode(target, node));
  }
  if (pattern.type === 'pattern_list' || pattern.type === 'tuple' || pattern.type === 'list_pattern') {
    for (let i = 0; i < pattern.namedChildCount; i++) {
      if (isPatternTarget(node, pattern.namedChild(i))) return true;
    }
  }
  return false;
}

// Target identifiers bound by a Python assignment pattern:
// `a, b = ...` (pattern_list), `[a, b] = ...` (list_pattern),
// `(a, b) = ...` (tuple), `with ... as x` (as_pattern). Attribute and
// subscript targets (`a.b = ...`, `a[0] = ...`) bind nothing.
function collectPyPatternTargets(pattern, out) {
  if (!pattern) return;
  if (pattern.type === 'identifier') { out.push(pattern); return; }
  if (pattern.type === 'as_pattern') {
    const t = asPatternTarget(pattern);
    if (t) out.push(t);
    return;
  }
  if (pattern.type === 'pattern_list' || pattern.type === 'tuple' || pattern.type === 'list_pattern') {
    for (let i = 0; i < pattern.namedChildCount; i++) collectPyPatternTargets(pattern.namedChild(i), out);
  }
}

// Target identifiers bound by a `match` case pattern. The shapes differ
// from assignment patterns: a bare name is a `dotted_name` with one
// identifier (`case a:`, `case [a, b]:`), class patterns carry the class
// name as their first child (a reference, never a binding), keyword
// patterns bind their value (`Point(x=px)` binds px, not x), dict
// patterns bind their values, `*rest` / `**rest` are splat_patterns,
// and `as p` carries the alias as a bare identifier child (no
// as_pattern_target wrapper, unlike `with ... as x`). A multi-part
// dotted name is a value pattern (`case Color.RED:`) and binds nothing;
// literals and `_` bind nothing.
function collectPyCasePatternTargets(pattern, out) {
  if (!pattern) return;
  switch (pattern.type) {
    case 'case_pattern':
      for (let i = 0; i < pattern.namedChildCount; i++) collectPyCasePatternTargets(pattern.namedChild(i), out);
      return;
    case 'dotted_name':
      // A single-name dotted pattern is a capture binding; a
      // multi-part one is a value pattern.
      if (pattern.namedChildCount === 1 && pattern.namedChild(0).type === 'identifier') out.push(pattern.namedChild(0));
      return;
    case 'list_pattern':
    case 'tuple_pattern':
    case 'union_pattern':
      for (let i = 0; i < pattern.namedChildCount; i++) collectPyCasePatternTargets(pattern.namedChild(i), out);
      return;
    case 'dict_pattern':
      // Keys are literals; values are case_patterns, and a `**rest`
      // splat is a bare splat_pattern child.
      for (let i = 0; i < pattern.namedChildCount; i++) {
        const c = pattern.namedChild(i);
        if (c.type === 'case_pattern' || c.type === 'splat_pattern') collectPyCasePatternTargets(c, out);
      }
      return;
    case 'class_pattern': {
      // First child is the class name (a reference, never a binding);
      // the rest are positional case_patterns and keyword_patterns.
      for (let i = 1; i < pattern.namedChildCount; i++) collectPyCasePatternTargets(pattern.namedChild(i), out);
      return;
    }
    case 'keyword_pattern': {
      // First child is the keyword name (not a binding); the rest is
      // the value pattern.
      for (let i = 1; i < pattern.namedChildCount; i++) collectPyCasePatternTargets(pattern.namedChild(i), out);
      return;
    }
    case 'splat_pattern':
      for (let i = 0; i < pattern.namedChildCount; i++) {
        const c = pattern.namedChild(i);
        if (c.type === 'identifier') out.push(c);
      }
      return;
    case 'as_pattern':
      // `case Point() as p:` — the bare identifier child is the alias
      // binding; the other child is the pattern itself.
      for (let i = 0; i < pattern.namedChildCount; i++) {
        const c = pattern.namedChild(i);
        if (c.type === 'identifier') out.push(c);
        else collectPyCasePatternTargets(c, out);
      }
      return;
    default:
      // Literals, `_`, and value patterns bind nothing.
      return;
  }
}

function parsePy(filePath, src) {
  const tree = parseSource(getParser(), src);
  // Plain-object snapshot (tree-snapshot.js, batch 137): one cursor
  // pass replaces per-pass native node marshalling.
  const root = snapshotTree(tree.rootNode, src);

  const result = {
    language: 'py',
    imports: [],
    exports: [],
    definitions: [],
    references: new Set(),
    calls: [],
    dynamic: false,
    dynamicReasons: [],
    strings: [],
    unreachable: [],
    decorators: [],
    hasJsx: false,
    // True when the parse contains ERROR / MISSING nodes: the file is
    // treated as unparsed (see pass 0 below).
    hasErrors: false,
    dunder: new Set(),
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
    if (node.type === 'string') errorStrings.push(text(node, src));
  });
  if (hasError) {
    result.hasErrors = true;
    result.strings = errorStrings;
    result.topLevelUses = [];
    result.receiverAssignments = {};
    result.bareReferences = [];
    result.classes = [];
    result.tagNames = [];
    result.attributeRefs = [];
    return result;
  }

  const pendingDecorators = new Map();
  // Framework decorator receivers (batch 47): `api = APIRouter()` /
  // `application = Flask(__name__)` — a variable bound to a framework
  // constructor call, so a decorator `@api.post` / `@application.route`
  // can be resolved to the pack's `router.post` / `app.route` entry
  // (frameworks/*.json receiverConstructors). Only constructor calls
  // count: the callee's last segment must start with an uppercase
  // letter (`APIRouter`, `Typer`), so `x = foo()` factory calls and
  // `plain = object()` never enter the map. A name bound to two
  // different constructors is ambiguous and resolves nothing — the
  // safe direction, since a wrong resolution would KEEP a dead handler.
  const receiverMap = new Map();
  const receiverAmbiguous = new Set();
  const recordReceiver = (name, ctor) => {
    if (!name || !ctor || !/^[A-Z]/.test(ctor)) return;
    if (receiverAmbiguous.has(name)) return;
    const prev = receiverMap.get(name);
    if (prev === undefined) receiverMap.set(name, ctor);
    else if (prev !== ctor) { receiverMap.delete(name); receiverAmbiguous.add(name); }
  };
  // Attribute-lookup names (`obj.name`, `self.name`), recorded
  // separately from bare references: the confidence engine's cross-file
  // attribute rule (FP-6) credits a class attribute when another file
  // reads it as an attribute. Kept as a Set here and converted to a
  // sorted array before the result leaves parsePy, so the cache (plain
  // JSON) round-trips it unchanged.
  const attributeRefSet = new Set();
  // Reference occurrences with positions, for per-definition scopes
  // (same-file cascade) — see parse-js.js pass 4. `references` stays
  // the flat file-level set; occurrences are the positioned twin used
  // to build each definition's `uses` list.
  const occurrences = [];
  const addRef = (name, node, startIndex) => {
    if (!name) return;
    result.references.add(name);
    occurrences.push({ name, startIndex: startIndex !== undefined ? startIndex : (node ? node.startIndex : 0) });
  };
  // Bare-name references: a bare identifier read, never an attribute
  // name (`obj.foo` names the member `foo`, not a variable `foo`) and
  // never the base of a member call. Same role as in parse-js.js: a
  // LOCAL definition can only be read by its bare name, so the old
  // name-keyed same-file flag swallowed a dead local `foo` whenever
  // the file also called a same-named method.
  const bareReferences = new Set();
  const addBareRef = (name, node, startIndex) => {
    if (!name) return;
    addRef(name, node, startIndex);
    bareReferences.add(name);
  };
  // Class-body inventories for the class-attribute rules (FP-6):
  // per class, the names defined directly in its body, whether the body
  // defines any method, and the class node itself (for its bases).
  const classInfos = [];
  // Start indexes of identifiers bound by `match` case patterns
  // (`case [a, b]:`, `case Point(x=px):`). Pass 1 records them so pass
  // 2 can tell a binding site from a reference: the capture identifier
  // is a definition, while the same name in the case's guard or body
  // is a genuine use of it.
  const matchBindingSites = new Set();
  // One split for the whole file: addDef reads the lines above a
  // definition (Sphinx `#:` attribute docs), pass 3 reuses it.
  const srcLines = src.split('\n');

  const addDef = (name, kind, node, extra) => {
    if (!name) return;
    // The enclosing scope: walk past statement wrappers (an assignment
    // sits under an expression_statement, a decorated def under a
    // decorated_definition, a chained-assignment target under its outer
    // assignment) to the real parent — module, block, or class. Grouping
    // statements do not change the scope either: a definition nested
    // inside a module-level `if` / `try` / `with` / `for` block is still
    // a module-level binding — `if is_psycopg3: class GeographyType`
    // and `if PY313: from copy import replace / else: def replace` are
    // conditional definitions of public module names, not locals. The
    // walk stops at the first module / class / function boundary, so a
    // definition inside a function nested in an `if` still reports its
    // function, and a definition in a class body still reports its class.
    let scope = node.parent;
    while (scope && ['expression_statement', 'decorated_definition', 'assignment',
      'block', 'if_statement', 'else_clause', 'try_statement', 'except_clause',
      'with_statement', 'for_statement', 'while_statement',
      // Pattern containers are transparent too: a binding target inside
      // `a, b = ...` (pattern_list), `(a, b)` (tuple), `[a, b]` (list_pattern),
      // `x as y` (as_pattern / as_pattern_target), `b = 1` inside a pattern
      // (assignment_pattern), or `x := ...` (named_expression, possibly
      // parenthesized) is still a module-level binding when its statement
      // is — without these the target reported its container as its
      // scope and lost its exported flag, while a plain for-target kept
      // it. The match-pattern containers are transparent the same way:
      // a capture (`case [a, b]:`, `case Point(x=px):`) sits under
      // dotted_name / case_pattern / list_pattern / class_pattern /
      // keyword_pattern / case_clause / match_statement, and a bare
      // capture is a dotted_name with one identifier — without these
      // the capture reported its pattern as its scope and lost its
      // exported flag at module level. A definition nested in a function
      // still stops at its function boundary, as before.
      'pattern_list', 'tuple', 'list_pattern', 'as_pattern',
      'as_pattern_target', 'assignment_pattern', 'named_expression',
      'parenthesized_expression', 'with_item', 'with_clause',
      'dotted_name', 'case_pattern', 'tuple_pattern', 'dict_pattern',
      'union_pattern', 'class_pattern', 'keyword_pattern',
      'splat_pattern', 'case_clause', 'match_statement'].includes(scope.type)) scope = scope.parent;
    const parentType = scope ? scope.type : 'module';
    // The enclosing class, if any: walk up past statement wrappers and
    // grouping statements (`if` / `try` / `with` / `for` blocks inside a
    // class body — Django's psycopg3-only `adapt_integerfield_value`
    // and `integerfield_type_map` sit under `if is_psycopg3:` in the
    // class body, and are still a method / an attribute of that class).
    // The walk stops at a function boundary (a nested function is not a
    // method of the outer class) or the module, and starts at
    // node.parent so a definition never counts as its own enclosing
    // class. A decorated method (@contextmanager, @property) sits under
    // a decorated_definition, so node.parent is never the class block —
    // the walk handles that too.
    let enclosingClass = null;
    {
      let a = node.parent;
      while (a) {
        if (a.type === 'class_definition') { enclosingClass = a; break; }
        if (a.type === 'function_definition' || a.type === 'module') break;
        a = a.parent;
      }
    }
    // A function defined inside a class body is a method, not a module
    // function.
    let finalKind = kind;
    if (kind === 'function' && enclosingClass) {
      finalKind = 'method';
    }
    // A class attribute: a variable assigned in a class body. The
    // enclosing class node is recorded so the post-pass below can
    // resolve which base class the attribute belongs to.
    const inClassBody = kind === 'variable' && Boolean(enclosingClass);
    const classNode = inClassBody ? enclosingClass : null;
    // A method (or a nested class) also belongs to its enclosing class
    // for the override rules: a @property method overrides a base-class
    // attribute of the same name, so the class context must travel on
    // method definitions too, not just on variables. frameworkField and
    // documentedAttr above stay variable-only: a method is not a model
    // field and carries no attribute doc comment.
    const classContextNode = (kind === 'variable' || kind === 'function' || kind === 'class') ? enclosingClass : null;
    // A Sphinx `#:` comment block directly above a class attribute
    // documents it as part of the class's public API (an
    // extension-facing flag, a mixin default): the comment is the
    // signal, so it travels on the definition; confidence.js grades it.
    let documentedAttr = false;
    if (inClassBody) {
      let row = node.startPosition.row - 1;
      while (row >= 0 && /^\s*#:/.test(srcLines[row] || '')) { documentedAttr = true; row -= 1; }
    }
    // Framework-populated model fields: a class attribute inside a
    // Pydantic BaseModel subclass or a @dataclass is populated by the
    // framework from external data (JSON, constructor kwargs) and is
    // never read by attribute in-repo — so it is KEEP, never SAFE.
    // The flag travels on the definition; confidence.js grades it.
    let frameworkField = false;
    if (inClassBody) {
      const supers = childByField(classNode, 'superclasses');
      const baseText = supers ? text(supers, src) : '';
      const decs = pendingDecorators.get(classNode.startIndex) || [];
      // A base class named BaseModel — or a subclass of one, e.g.
      // BaseModelWithConfig (fastapi's openapi/models.py) — is a model
      // class, and so is a TypedDict (its fields are populated from
      // external data, accessed by key): its attributes are
      // framework-populated fields. The match is a plain substring on
      // purpose: a base whose name merely contains "BaseModel" is a
      // model subclass in practice, and the only cost of a false match
      // is KEEP, never SAFE.
      frameworkField = /BaseModel|TypedDict/.test(baseText) || decs.some((d) => /dataclass/.test(d));
    }
    // A definition inside a function body is a local of that function
    // (a nested function, a variable assigned in a body): it is scoped
    // to its enclosing function, not to the module — see parse-js.js
    // addDef. Walk up to the nearest function or class boundary; a
    // class body is not a function scope (class attributes are
    // module-level findings), and the walk starts at node.parent so a
    // definition never counts as its own enclosing function.
    let isLocal = false;
    {
      let a = node.parent;
      while (a) {
        if (a.type === 'function_definition') { isLocal = true; break; }
        if (a.type === 'class_definition' || a.type === 'module') break;
        a = a.parent;
      }
    }
    result.definitions.push({
      name, kind: finalKind, exported: false, isDefault: false,
      range: rangeOf(node), startLine: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
      decorators: pendingDecorators.get(node.startIndex) || [],
      _parentType: parentType,
      local: isLocal,
      frameworkField,
      documentedAttr,
      // Internal: the enclosing class node, resolved by the post-pass
      // below into externalBase / configClassAttr / chainedAlias.
      // Deleted before the result leaves parsePy.
      _classStart: classContextNode ? classContextNode.startIndex : null,
      ...(extra || {}),
    });
    if (DUNDER_KEEP.has(name) || /^__\w+__$/.test(name)) result.dunder.add(name);
  };
  // In a package __init__.py every import is a re-export: it defines the
  // package's public namespace (pkg.utils, pkg.run), so the confidence
  // engine must never flag it as a dead import.
  const isPackageInit = path.basename(filePath) === '__init__.py';
  // A compatibility shim's imports ARE its public API: requests'
  // compat.py, fastapi's _compat/ — the names are re-exported for
  // downstream code, even when nothing in the repo imports them.
  const normRel = filePath.replace(/\\/g, '/');
  const isCompatShim = /(^|\/)(_?compat)(\.py)?$/.test(normRel) || /(^|\/)_?compat\//.test(normRel);
  // `# noqa` (usually `# noqa: F401`) on an import line marks the
  // import as intentional: a re-export the author knows is unused in
  // this file. The comment may sit on any line of a multi-line import,
  // so check the whole span plus the line above. Line-based, so it
  // does not depend on position units. Linters accept the marker in
  // either case (`# NOQA` in Django), so the match is case-insensitive.
  const hasNoqa = (node) => {
    const lines = srcLines.slice(Math.max(0, node.startPosition.row - 1), node.endPosition.row + 1);
    return lines.some((line) => /#\s*noqa\b/i.test(line));
  };
  // True when an initializer expression may run user code: it contains
  // a call or an await anywhere inside it, except inside a nested
  // lambda (which does not run at assignment). Deleting a variable
  // with such an initializer would remove the call, so the grader caps
  // it at REVIEW (batch 81; the Python analogue of the Java FJ-3
  // initHasEffect rule). A walrus (named_expression) is an effect too:
  // it binds a name, so deleting the initializer would remove that
  // binding.
  const initHasEffect = (node) => {
    if (!node) return false;
    let effect = false;
    const visit = (n) => {
      if (!n || effect) return;
      if (n.type === 'lambda') return;
      if (n.type === 'call' || n.type === 'await' || n.type === 'named_expression') { effect = true; return; }
      for (let i = 0; i < n.namedChildCount; i++) visit(n.namedChild(i));
    };
    visit(node);
    return effect;
  };
  // A re-export / backwards-compatibility comment marks ONE name, not
  // the whole statement: requests' sessions.py imports REDIRECT_STATI
  // and should_bypass_proxies in one statement, but only the latter
  // carries the "# re-export" note — the former is genuinely dead.
  // The note may sit on the name's own line, or on the line above the
  // statement: there it must either name the symbol (utils.py: "#
  // to_native_string is unused here, but imported here for backwards
  // compatibility") or the import must carry a single name, so the note
  // unambiguously refers to it. Candidates are the local name plus the
  // imported name when they differ (an alias may be mentioned by either).
  const KEEP_COMMENT_RES = [/#\s*re-exports?\b/i, /#.*\bbackwards?[- ]compat/i];
  const nameHasKeepComment = (stmtNode, childNode, candidates, singleName) => {
    const ownLine = srcLines[childNode.endPosition.row] || '';
    if (KEEP_COMMENT_RES.some((re) => re.test(ownLine))) return true;
    const above = srcLines[stmtNode.startPosition.row - 1] || '';
    if (!above || !KEEP_COMMENT_RES.some((re) => re.test(above))) return false;
    if (singleName) return true;
    return candidates.some((name) => name !== '*'
      && new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(above));
  };

  // True when the statement sits inside a `try:` block: an import
  // there is often an availability probe (`try: import numpy`,
  // `try: from PIL import Image`) whose purpose is the import itself.
  // The flag travels on the import record; confidence.js grades it.
  const inTryExcept = (node) => {
    let a = node.parent;
    while (a) {
      if (a.type === 'try_statement') return true;
      if (a.type === 'module') return false;
      a = a.parent;
    }
    return false;
  };

  // --- pass 1: structure ---
  walk(root, (node) => {
    switch (node.type) {
      case 'import_statement': {
        const inTry = inTryExcept(node);
        for (let i = 0; i < node.namedChildCount; i++) {
          const c = node.namedChild(i);
          if (c.type === 'dotted_name') {
            const full = text(c, src);
            // `import a.b.c` binds the TOP-level name `a`, not `c` —
            // code uses it as a.b.c.foo(). Recording `c` made the
            // binding unfindable and hid genuinely unused dotted imports.
            const local = full.split('.')[0];
            result.imports.push({ names: [{ imported: full, local, kind: 'named' }], source: full, range: rangeOf(node), sideEffect: false, inTryExcept: inTry, reExport: isPackageInit || isCompatShim || hasNoqa(node) || nameHasKeepComment(node, c, [local, full], true) });
          } else if (c.type === 'aliased_import') {
            const nameNode = childByField(c, 'name');
            const aliasNode = childByField(c, 'alias');
            const full = nameNode ? text(nameNode, src) : '';
            const local = aliasNode ? text(aliasNode, src) : full.split('.')[0];
            // `import X as X` — a redundant alias is the explicit
            // re-export idiom (the name is part of this module's public
            // API). A plain `import X` defaults local to X and is NOT
            // a re-export, so only an explicitly written alias counts.
            const redundantAlias = Boolean(aliasNode) && text(aliasNode, src) === full;
            result.imports.push({ names: [{ imported: full, local, kind: 'named' }], source: full, range: rangeOf(node), sideEffect: false, inTryExcept: inTry, reExport: isPackageInit || isCompatShim || hasNoqa(node) || nameHasKeepComment(node, c, [local, full], true) || redundantAlias });
          }
        }
        break;
      }
      case 'import_from_statement': {
        const moduleNode = childByField(node, 'module_name');
        let source = moduleNode ? text(moduleNode, src) : '';
        // tree-sitter includes the leading relative dots in the module
        // name (".core", "..pkg", ".", ".."): split them into a level
        // (1 = same package, 2 = parent package, ...) and a bare module.
        const dotMatch = source.match(/^(\.+)/);
        const level = dotMatch ? dotMatch[1].length : 0;
        source = source.replace(/^\.+/, '');
        const names = [];
        // A redundant alias (`from x import Y as Y`) is the explicit
        // re-export idiom; see the import_statement case above. Only an
        // explicitly written alias counts — a plain `from x import Y`
        // defaults local to Y and is not a re-export.
        let redundantAlias = false;
        for (let i = 0; i < node.namedChildCount; i++) {
          const c = node.namedChild(i);
          // The module name itself is a dotted_name child too
          // ("from pkg.core import run" has module_name "pkg.core") — it is
          // not an imported name, so skip it by position.
          if (moduleNode && c.startIndex === moduleNode.startIndex && c.endIndex === moduleNode.endIndex) continue;
          if (c.type === 'dotted_name') {
            const n = text(c, src);
            names.push({ imported: n, local: n, kind: 'named', child: c, candidates: [n] });
          } else if (c.type === 'aliased_import') {
            const nameNode = childByField(c, 'name');
            const aliasNode = childByField(c, 'alias');
            const n = nameNode ? text(nameNode, src) : '';
            const alias = aliasNode ? text(aliasNode, src) : n;
            if (aliasNode && alias === n) redundantAlias = true;
            names.push({ imported: n, local: alias, kind: 'named', child: c, candidates: [alias, n] });
          } else if (c.type === 'wildcard_import') {
            names.push({ imported: '*', local: '*', kind: 'namespace', child: c, candidates: ['*'] });
          }
        }
        const rel = node.namedChild(0) && node.namedChild(0).type === 'relative_import';
        // A keep comment marks individual names, so a mixed import is
        // split: the kept names form a re-export record, the rest keep
        // the statement's own verdict (noqa / shim / redundant alias).
        // Without the split, one noted name would whitelist genuinely
        // dead siblings in the same statement (REDIRECT_STATI).
        const stmtReExport = isPackageInit || isCompatShim || hasNoqa(node) || redundantAlias;
        const strip = (n) => ({ imported: n.imported, local: n.local, kind: n.kind });
        const singleName = names.length === 1;
        for (const n of names) n.kept = nameHasKeepComment(node, n.child, n.candidates, singleName);
        const keptNames = names.filter((n) => n.kept).map(strip);
        const restNames = names.filter((n) => !n.kept).map(strip);
        const base = { source, level, range: rangeOf(node), sideEffect: false, relative: Boolean(rel), fromImport: true, inTryExcept: inTryExcept(node) };
        if (keptNames.length > 0 && restNames.length > 0) {
          result.imports.push({ ...base, names: keptNames, reExport: true });
          result.imports.push({ ...base, names: restNames, reExport: stmtReExport });
        } else {
          result.imports.push({ ...base, names: names.map(strip), reExport: stmtReExport || keptNames.length > 0 });
        }
        break;
      }
      case 'decorated_definition': {
        // Python: @decorator immediately above a def/class. Attach the
        // decorator text to the wrapped definition so framework checks are
        // per-symbol, not per-file.
        const decs = [];
        let wrapped = null;
        for (let i = 0; i < node.namedChildCount; i++) {
          const c = node.namedChild(i);
          if (c.type === 'decorator') decs.push(text(c, src));
          else if (c.type === 'function_definition' || c.type === 'class_definition') wrapped = c;
        }
        if (wrapped) pendingDecorators.set(wrapped.startIndex, decs);
        break;
      }
      case 'function_definition': {
        const nameNode = childByField(node, 'name');
        // PEP 695 generic functions (`def f[T](x: T)`) carry a
        // `type_parameter` child: a never-called generic function is
        // often a type test, so the grader caps it at REVIEW
        // (batch 81; see hasTypeParameters in parse-js.js).
        let typeParams = false;
        for (let i = 0; i < node.namedChildCount; i++) {
          if (node.namedChild(i).type === 'type_parameter') { typeParams = true; break; }
        }
        if (nameNode) addDef(text(nameNode, src), 'function', node, typeParams ? { typeParams: true } : undefined);
        break;
      }
      case 'class_definition': {
        const nameNode = childByField(node, 'name');
        if (nameNode) addDef(text(nameNode, src), 'class', node);
        // Member inventory for the class-attribute rules: the names
        // defined directly in the class body (methods, chained aliases,
        // plain attributes) and whether the body defines any method at
        // all. Statements sit under expression_statement wrappers;
        // decorated defs under decorated_definition.
        const body = childByField(node, 'body');
        const members = new Set();
        let hasMethod = false;
        if (body) {
          for (let i = 0; i < body.namedChildCount; i++) {
            let stmt = body.namedChild(i);
            if (stmt.type === 'expression_statement') stmt = stmt.namedChild(0);
            if (!stmt) continue;
            if (stmt.type === 'decorated_definition') {
              for (let j = 0; j < stmt.namedChildCount; j++) {
                const w = stmt.namedChild(j);
                if (w.type === 'function_definition' || w.type === 'class_definition') stmt = w;
              }
            }
            if (stmt.type === 'function_definition') {
              hasMethod = true;
              const n = childByField(stmt, 'name');
              if (n) members.add(text(n, src));
            } else if (stmt.type === 'class_definition') {
              const n = childByField(stmt, 'name');
              if (n) members.add(text(n, src));
            } else if (stmt.type === 'assignment') {
              let a = stmt;
              while (a && a.type === 'assignment') {
                const l = childByField(a, 'left');
                if (l && l.type === 'identifier') members.add(text(l, src));
                a = childByField(a, 'right');
              }
            }
          }
        }
        classInfos.push({ startIndex: node.startIndex, endIndex: node.endIndex, members, hasMethod, node });
        break;
      }
      case 'assignment': {
        const left = childByField(node, 'left');
        const right = childByField(node, 'right');
        // A bare annotation (`x: SomeType` with no `= value`) creates no
        // runtime binding — it is a type declaration, not a value — so
        // it is not a definition and never a finding. That is what
        // fastapi's UploadFile fields are (class annotations re-declaring
        // a parent class's attributes): flagging them SAFE was noise.
        // Annotated assignments WITH a value still define the name.
        if (left && left.type === 'identifier' && right) {
          // Chained assignment (`a = b = c = value`): tree-sitter nests
          // the assignments, so the value is at the end of the right
          // spine of the OUTERMOST assignment node. When that value is
          // a bare name, every name in the chain aliases it — the
          // post-pass below checks whether the name is defined in the
          // same class, which is what makes the alias live.
          let top = node;
          while (top.parent && top.parent.type === 'assignment') top = top.parent;
          let terminal = childByField(top, 'right');
          while (terminal && terminal.type === 'assignment') terminal = childByField(terminal, 'right');
          // Framework receiver (batch 47): `api = APIRouter()` /
          // `cli = typer.Typer()` / `api: APIRouter = APIRouter()` — the
          // terminal value is the constructor call. A chain
          // `a = b = APIRouter()` records both names: the outer node
          // records `a`, the inner node `b`.
          if (terminal && terminal.type === 'call') {
            const fn = childByField(terminal, 'function');
            if (fn) recordReceiver(text(left, src), text(fn, src).split('.').pop());
          }
          const kind = right && (right.type === 'lambda') ? 'function' : 'variable';
          // The right-hand side, when it is a bare name: a class-body
          // assignment `x = method` — or a chain `a = b = method`
          // ending in one — aliases a method of the same class. The
          // post-pass below keeps it only when the name really is one
          // of the enclosing class's own methods, so `x = imported_fn`
          // and `x = module_global` stay ordinary candidates.
          // Chained assignment (`a = b = value`): the assignment node
          // is shared by the whole chain, so using it as the def range
          // makes --fix delete too much — removing b's range (`b =
          // value`) leaves `a = `, and removing a's range (the whole
          // statement) deletes the live b too. Each target's deletable
          // unit is just its name plus the following ` = `, so the def
          // node is the left identifier, with chainAssignment and the
          // outermost statement range for the fix.js siblings check
          // (when every target is slated, the whole statement goes).
          const isChain = (node.parent && node.parent.type === 'assignment') || (right && right.type === 'assignment');
          // A chained assignment (`a = b = f()`) does not get
          // callInit: deleting one target leaves the chain (and the
          // call) intact — fix.js removes one target at a time, and
          // only removes the whole statement when every target is
          // slated, which is the designed chain behaviour (the audit
          // tests pin both). Marking the targets callInit would cap
          // them at REVIEW and the chain would never be fixed.
          const extra = {
            ...((terminal && terminal.type === 'identifier') ? { chainedAliasOf: text(terminal, src) } : {}),
            ...(isChain ? { chainAssignment: true, statementRange: rangeOf(top) } : {}),
            ...(initHasEffect(terminal) && !isChain ? { callInit: true } : {}),
          };
          addDef(text(left, src), kind, isChain ? left : node, Object.keys(extra).length ? extra : undefined);
        } else if (left && (left.type === 'pattern_list' || left.type === 'tuple' || left.type === 'list_pattern') && right) {
          // Tuple/list unpacking (`a, b = 1, 2`): every target name is
          // a definition. Without this the names are invisible to the
          // grader (never flaggable). Unpacking targets are REVIEW at
          // most (bindingForm): removing one target would change what
          // the others receive, so --fix must never delete one alone.
          const targets = [];
          collectPyPatternTargets(left, targets);
          for (const t of targets) addDef(text(t, src), 'variable', t, { bindingForm: 'unpack' });
        }
        break;
      }
      case 'for_statement': {
        // `for k in xs:` / `for k, v in xs:` — the target(s) are
        // definitions, not references to themselves. REVIEW at most
        // (bindingForm): removing a target alone would corrupt the
        // loop header.
        const left = childByField(node, 'left');
        const targets = [];
        collectPyPatternTargets(left, targets);
        for (const t of targets) addDef(text(t, src), 'variable', t, { bindingForm: 'for' });
        break;
      }
      case 'named_expression': {
        // Walrus (`if (x := foo()): ...`): the bound name is a
        // definition. REVIEW at most (bindingForm): the name is bound
        // inside an expression, so it cannot be deleted alone.
        const nameNode = childByField(node, 'name');
        if (nameNode) addDef(text(nameNode, src), 'variable', nameNode, { bindingForm: 'walrus' });
        break;
      }
      case 'as_pattern': {
        // `with open(f) as fh:` / `except E as e:` — the alias is a
        // definition, not a reference to itself. REVIEW at most
        // (bindingForm): the alias is part of the clause.
        const target = asPatternTarget(node);
        if (target) addDef(text(target, src), 'variable', target, { bindingForm: 'alias' });
        break;
      }
      case 'case_clause': {
        // `match x: case [a, b]: ...` — the pattern's capture names are
        // definitions, not references to themselves. REVIEW at most
        // (bindingForm): removing a capture alone would corrupt the
        // pattern; remove the whole case instead. The guard (`case y
        // if y > 0:`) is a sibling if_clause, not part of the pattern,
        // so its identifiers stay references.
        let pattern = null;
        for (let i = 0; i < node.namedChildCount; i++) {
          if (node.namedChild(i).type === 'case_pattern') { pattern = node.namedChild(i); break; }
        }
        const targets = [];
        collectPyCasePatternTargets(pattern, targets);
        for (const t of targets) {
          addDef(text(t, src), 'variable', t, { bindingForm: 'match' });
          matchBindingSites.add(t.startIndex);
        }
        break;
      }
      case 'decorator': {
        result.decorators.push(text(node, src));
        break;
      }
      default:
        break;
    }
  });

  // --- class-attribute rules (FP-6): resolve the class context of
  // each class-body variable definition. ---
  // A base counts as external when its name is imported into this file
  // by a non-relative import: the parent class is defined outside this
  // file (another package, or another module of this repo imported by
  // absolute path), so its attributes may be read by framework code the
  // repo cannot see. A relative import (`from .base import Base`) or a
  // base defined in this file is in-repo: the parent source is here, so
  // an override is provable from the graph instead.
  const externalImportLocals = new Set();
  for (const imp of result.imports) {
    if (imp.fromImport && imp.level) continue; // relative: in-repo
    for (const n of imp.names || []) externalImportLocals.add(n.local);
  }
  // Base names of a class: the leading identifier of each entry in the
  // superclasses list (`CallbackDict[str, t.Any]` -> CallbackDict,
  // `mod.Base` -> mod). Split on top-level commas only, so commas
  // inside generics do not split a base in two.
  const baseNamesOf = (classNode) => {
    const supers = childByField(classNode, 'superclasses');
    if (!supers) return [];
    const raw = text(supers, src).replace(/^\(|\)$/g, '');
    const parts = [];
    let depth = 0;
    let cur = '';
    for (const ch of raw) {
      if (ch === '[' || ch === '(') depth += 1;
      if (ch === ']' || ch === ')') depth -= 1;
      if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
    }
    if (cur.trim()) parts.push(cur);
    return parts.map((p) => (p.trim().match(/^[A-Za-z_][A-Za-z0-9_]*/) || [])[0]).filter(Boolean);
  };
  // Full dotted base text per entry (`unittest.TestCase`,
  // `CallbackDict[str, t.Any]`), same split as baseNamesOf. The bare
  // `bases` above lose the dotted suffix, so they cannot tell
  // `unittest.TestCase` from a plain `unittest` import — the full text
  // is what the TestCase-subclass check (batch 81) reads.
  const fullBaseNamesOf = (classNode) => {
    const supers = childByField(classNode, 'superclasses');
    if (!supers) return [];
    const raw = text(supers, src).replace(/^\(|\)$/g, '');
    const parts = [];
    let depth = 0;
    let cur = '';
    for (const ch of raw) {
      if (ch === '[' || ch === '(') depth += 1;
      if (ch === ']' || ch === ')') depth -= 1;
      if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
    }
    if (cur.trim()) parts.push(cur);
    return parts.map((p) => p.trim()).filter(Boolean);
  };
  for (const info of classInfos) {
    const nameNode = childByField(info.node, 'name');
    info.name = nameNode ? text(nameNode, src) : null;
    info.bases = baseNamesOf(info.node);
    info.fullBases = fullBaseNamesOf(info.node);
    info.externalBase = info.bases.some((b) => externalImportLocals.has(b));
    // Methods of this class, by range containment: a method defined
    // under `if` / `try` in the class body is still a method of the
    // class (the member inventory above only sees direct body
    // statements, so it would miss it). A method belongs to its
    // innermost containing class, so a method of a nested class never
    // counts as a method of the outer class.
    info.methods = new Set();
  }
  for (const d of result.definitions) {
    if (d.kind !== 'method') continue;
    let best = null;
    for (const info of classInfos) {
      if (d.range.startIndex >= info.startIndex && d.range.endIndex <= info.endIndex) {
        if (!best || (info.endIndex - info.startIndex) < (best.endIndex - best.startIndex)) best = info;
      }
    }
    if (best) best.methods.add(d.name);
  }
  for (const info of classInfos) {
    // A class with only `if`-nested methods still has methods: the
    // direct inventory above misses them, the range pass does not.
    if (info.methods.size > 0) info.hasMethod = true;
  }
  for (const d of result.definitions) {
    // NB: a class at offset 0 has _classStart === 0, which is falsy —
    // test for null, not truthiness.
    if (d._classStart == null) { delete d._classStart; continue; }
    const info = classInfos.find((c) => c.startIndex === d._classStart);
    if (!info) { delete d._classStart; continue; }
    // An assignment whose value is a method of the same class (`x =
    // method`, or a chain ending in one: `popitem = _fail`, where _fail
    // is the class's own method) aliases that method: the names are one
    // object, part of the class's interface. An assignment ending in
    // any other name is an ordinary alias and stays a candidate.
    // externalBase / configClassAttr stay variable-only: a method is
    // not a class attribute, and the confidence engine's external-base
    // branch speaks about attributes — a method in an external-base
    // subclass keeps its own (method) grading. Only className travels
    // on every definition: the override rules need to know which
    // methods a class defines, too.
    if (d.kind === 'variable') {
      if (d.chainedAliasOf && info.methods.has(d.chainedAliasOf)) d.chainedAlias = true;
      d.externalBase = info.externalBase;
      // A subclass of an externally-defined base whose body defines only
      // attributes (no methods) is a framework-consumed config class (a
      // Pygments Style subclass): the framework reads the attributes at
      // runtime.
      d.configClassAttr = info.externalBase && !info.hasMethod;
    }
    // The enclosing class name travels on the definition: the
    // confidence engine's override rules (FP-6) resolve the class
    // hierarchy from it.
    d.className = info.name;
    delete d._classStart;
  }
  // Class inventory for the confidence engine's override rules (FP-6):
  // per class, its name, direct bases (bare names as written), the full
  // dotted base text (batch 81: `unittest.TestCase`, for the TestCase
  // check — the bare bases lose the dotted suffix), and range. Plain
  // JSON, so the cache round-trips it unchanged.
  result.classes = classInfos.map((info) => ({
    name: info.name, bases: info.bases || [], fullBases: info.fullBases || [], range: rangeOf(info.node),
  }));

  // __all__ = [...] (or (...) — typer's _typing.py uses a tuple, and
  // either form may span lines) makes names public exports, and a name
  // listed there is USED even when it is only imported for re-export:
  // `from typing import Annotated` + `__all__ = (..., "Annotated", ...)`
  // is a live re-export, not a dead import.
  // __all__ = [...] (or (...) — typer's _typing.py uses a tuple, and
  // either form may span lines) makes names public exports, and a name
  // listed there is USED even when it is only imported for re-export:
  // `from typing import Annotated` + `__all__ = (..., "Annotated", ...)`
  // is a live re-export, not a dead import.
  // Only a top-level assignment counts, read from the AST: the old
  // raw-source regex also matched a docstring or comment containing
  // `__all__ = [...]`, a second assignment later in the file, and a
  // local `__all__` inside a function — none of which is the module's
  // public API.
  for (let i = 0; i < root.namedChildCount; i++) {
    const stmt = root.namedChild(i);
    if (stmt.type !== 'expression_statement') continue;
    const assign = stmt.namedChild(0);
    if (!assign || (assign.type !== 'assignment' && assign.type !== 'augmented_assignment')) continue;
    const left = childByField(assign, 'left');
    if (!left || text(left, src) !== '__all__') continue;
    const right = childByField(assign, 'right');
    if (!right) continue;
    // A name listed here is an EXPORT, not a use — except when it is an
    // imported binding re-exported for downstream code (`from typing
    // import Annotated` + `__all__ = (..., "Annotated", ...)` is a live
    // re-export, not a dead import). The old code addRef'd every name,
    // so a local definition listed in __all__ looked used and never got
    // a finding at all (batch 53's §5 leftover) — it grades REVIEW as an
    // exported-but-unimported public name, like any other top-level
    // public definition. The entry records the string literal's own
    // range (not the file root) and a fromAll marker so --fix can
    // remove the name from the list when it deletes the definition.
    const localDefs = new Set(result.definitions.map((d) => d.name));
    walk(right, (n) => {
      if (n.type !== 'string_content') return;
      const name = text(n, src);
      const strNode = n.parent && n.parent.type === 'string' ? n.parent : n;
      result.exports.push({ name, local: name, kind: 'named', range: rangeOf(strNode), isDefault: false, fromAll: true });
      if (!localDefs.has(name)) addRef(name, null, n.startIndex);
    });
  }
  // In Python every top-level public name is importable, so treat top-level
  // definitions as exports for the graph (confidence engine downgrades them).
  // Methods and nested functions are NOT module exports.
  for (const d of result.definitions) {
    const parent = d._parentType;
    if (parent === 'module' && !d.name.startsWith('_')) {
      d.exported = true;
      result.exports.push({ name: d.name, local: d.name, kind: 'named', range: d.range, isDefault: false });
    }
  }
  for (const d of result.definitions) delete d._parentType;

  // --- pass 2: references, calls, strings, dynamic ---
  // True when the node sits under a `@decorator`. A decorator's
  // attribute name (`@app.callback()` defining `def callback`) names a
  // member of the decorator object, not a local definition of the same
  // name — without this, the decorated function always looked used by
  // its own decorator. The decorator's object (`app`) still counts.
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

  // True when a node sits inside a `match` case pattern (`case Color.RED:`,
  // `case [Color.RED, x]:`, `case mod.Point(x=px):`). A guard's expression
  // is a sibling of the pattern, not inside it, so it never matches.
  const insideCasePattern = (node) => {
    let a = node.parent;
    let steps = 0;
    while (a && steps < 8) {
      if (a.type === 'case_pattern') return true;
      a = a.parent;
      steps++;
    }
    return false;
  };

  // True when a string_content node is a type annotation (`ctx:
  // "Context"`, `-> "list[Buffer]"`, `y: "TypeAdapter[Any]"`) or the
  // first argument of a `cast("Context", ...)` call. Walks up the
  // ancestors: a `type` node means annotation position; a `call` node
  // is only annotation-like when it is `cast` and this string is its
  // first argument.
  const isAnnotationString = (node) => {
    let a = node.parent; // the enclosing `string` node
    let steps = 0;
    while (a && steps < 8) {
      if (a.type === 'type') return true;
      // A TypeAlias value IS a type expression: `HookType: TypeAlias =
      // Callable[["Response"], Any]` — the string "Response" is a forward
      // reference, so the TYPE_CHECKING import of Response is live.
      if (a.type === 'assignment') {
        const typeNode = childByField(a, 'type');
        if (typeNode && /TypeAlias/.test(text(typeNode, src))) return true;
      }
      if (a.type === 'call') {
        const fn = childByField(a, 'function');
        if (fn && text(fn, src) === 'cast') {
          const args = childByField(a, 'arguments');
          const first = args ? args.namedChild(0) : null;
          // The string itself is the first argument (its parent chain
          // passes through the argument_list to this call).
          if (first && node.startIndex >= first.startIndex && node.endIndex <= first.endIndex) return true;
        }
        return false;
      }
      a = a.parent;
      steps++;
    }
    return false;
  };

  // True when the identifier is a read of a name bound by a comprehension
  // it sits inside (`[k for k in xs]` reads the comprehension's `k`, not
  // a module-level `k`). Comprehension targets are comprehension-scoped
  // in Python 3, so neither the target nor reads of it inside the
  // comprehension are references to an enclosing binding. The iterable
  // of a for clause is evaluated in the enclosing scope, so a name read
  // there is a real reference unless an EARLIER clause of the same
  // comprehension binds it: `[x for x in xs for y in x]` — the second
  // iterable's `x` reads the first clause's `x`; `[k for k in k]` — the
  // iterable's `k` reads the outer `k`. Node sameness is by position
  // (sameNode): the tree-sitter binding's wrapper identity is unstable
  // across calls, so a clause found twice is never `===` to itself.
  const isComprehensionLocalRead = (node) => {
    const name = text(node, src);
    let a = node.parent;
    while (a) {
      if (a.type === 'list_comprehension' || a.type === 'dictionary_comprehension'
        || a.type === 'set_comprehension' || a.type === 'generator_expression') {
        const clauses = [];
        for (let i = 0; i < a.namedChildCount; i++) {
          const c = a.namedChild(i);
          if (c.type === 'for_in_clause') clauses.push(c);
        }
        // Which direct child of the comprehension contains the identifier?
        let part = null;
        for (let i = 0; i < a.namedChildCount; i++) {
          const c = a.namedChild(i);
          if (node.startIndex >= c.startIndex && node.startIndex < c.endIndex) { part = c; break; }
        }
        const inScope = [];
        if (part && part.type === 'for_in_clause') {
          // Inside clause k: only clauses before k bind here when the
          // identifier sits in the clause's iterable; the clause's own
          // targets bind everywhere else in the clause (its target is
          // handled by the for_in_clause branch of isDefinitionSite).
          const k = clauses.findIndex((c) => sameNode(c, part));
          const right = childByField(part, 'right');
          const inIterable = Boolean(right)
            && node.startIndex >= right.startIndex && node.startIndex < right.endIndex;
          const upto = inIterable ? k : k + 1;
          for (let j = 0; j < upto; j++) {
            const targets = [];
            collectPyPatternTargets(childByField(clauses[j], 'left'), targets);
            for (const t of targets) inScope.push(text(t, src));
          }
        } else {
          // Element expression, if condition, or any other part: every
          // clause's targets are in scope.
          for (const clause of clauses) {
            const targets = [];
            collectPyPatternTargets(childByField(clause, 'left'), targets);
            for (const t of targets) inScope.push(text(t, src));
          }
        }
        if (inScope.includes(name)) return true;
      }
      a = a.parent;
    }
    return false;
  };

  const isDefinitionSite = (node) => {
    // A match-case capture (`case [a, b]:`, `case Point(x=px):`) binds
    // its name at the pattern: the identifier is the definition site,
    // not a reference to itself. The guard's identifiers are not in
    // the set, so they stay references.
    if (matchBindingSites.has(node.startIndex)) return true;
    // A read of a comprehension-bound name inside its own comprehension
    // is a read of the comprehension variable, not of an enclosing
    // binding of the same name.
    if (isComprehensionLocalRead(node)) return true;
    // Identifiers inside an import statement are module paths and bound
    // names, never references to other values. They sit under a
    // dotted_name / aliased_import, so the immediate parent is not the
    // import statement itself — walk up the ancestors. Without this,
    // every imported name leaked into `references` and no unused Python
    // import was ever flagged (the import always looked "used" by its
    // own statement).
    let ancestor = node.parent;
    while (ancestor) {
      if (ancestor.type === 'import_statement' || ancestor.type === 'import_from_statement') return true;
      ancestor = ancestor.parent;
    }
    const p = node.parent;
    if (!p) return false;
    if ((p.type === 'function_definition' || p.type === 'class_definition') && sameNode(childByField(p, 'name'), node)) return true;
    if (p.type === 'assignment' && sameNode(childByField(p, 'left'), node)) return true;
    if (p.type === 'aliased_import') return true;
    if (p.type === 'import_from_statement' || p.type === 'import_statement') return true;
    // Binding targets are definition sites, not references: tuple/list
    // unpacking (`a, b = ...`), for targets (`for k in ...`),
    // with/except aliases (`with ... as fh`, `except E as e`), walrus
    // (`x := ...`). Without this the bound name reads as a reference
    // to itself and looks used.
    let anc = node.parent;
    while (anc) {
      // A plain assignment target is a definition site, never a read.
      // An augmented assignment (`x += y`) is different: it READS the
      // old value before writing back, so its target is a reference —
      // `from m import lst; lst += [...]` reads (and mutates) the
      // imported list, and treating the target as a definition site hid
      // that read and flagged the import unused (django
      // tests/auth_tests/urls_admin.py `urlpatterns += [...]`,
      // batch 81). A tuple/list target cannot appear under `+=` (a
      // syntax error), so only the plain-assignment branch needs the
      // pattern check. The same read is why `lst.append(1)` already
      // counts as a use: `+=` on a mutable is the same operation.
      if (anc.type === 'assignment') {
        const left = childByField(anc, 'left');
        if (left && (left.type === 'identifier' || left.type === 'pattern_list' || left.type === 'tuple' || left.type === 'list_pattern') && isPatternTarget(node, left)) return true;
      }
      if (anc.type === 'for_statement') {
        const left = childByField(anc, 'left');
        if (left && isPatternTarget(node, left)) return true;
      }
      if (anc.type === 'for_in_clause') {
        // Comprehension target (`[k for k in xs]`, `{m: n for m, n
        // in pairs}`): the target is a definition site of the
        // comprehension, not a reference to an enclosing binding.
        const left = childByField(anc, 'left');
        if (left && isPatternTarget(node, left)) return true;
      }
      if (anc.type === 'as_pattern') {
        const target = asPatternTarget(anc);
        if (target && sameNode(target, node)) return true;
      }
      if (anc.type === 'named_expression') {
        if (sameNode(childByField(anc, 'name'), node)) return true;
      }
      anc = anc.parent;
    }
    return false;
  };

  walk(root, (node) => {
    if (node.type === 'identifier') {
      if (!isDefinitionSite(node)) {
        // A decorator attribute (`@app.callback()`) is a member of the
        // decorator object, not a reference to a same-named definition.
        // Likewise the attribute name of any `obj.foo` lookup: the
        // `foo` identifier is the member, not a bare read of a
        // same-named local — only the object (`obj`) is a bare read.
        const p = node.parent;
        const isDecAttr = p && p.type === 'attribute' && sameNode(childByField(p, 'attribute'), node) && insideDecorator(p);
        const isAttrName = p && p.type === 'attribute' && sameNode(childByField(p, 'attribute'), node);
        // A keyword name in a class pattern (`case Point(x=px):`) names
        // a field of the class, like an attribute name — it is not a
        // read of a same-named variable. Record it as an
        // attribute-style reference (it still counts for the cross-file
        // attribute rule), never as a bare read, so a same-named
        // variable is not kept alive by the pattern's keyword.
        const isKeywordName = p && p.type === 'keyword_pattern' && sameNode(p.namedChild(0), node);
        // A member of a value pattern (`case Color.RED:`, `case
        // mod.Point(x=px):`) names a member of the base object, like an
        // attribute name — it is not a read of a same-named variable.
        // Only the first part of the dotted name is a bare read (the
        // base object); later parts are attribute-style references.
        // Scoped to dotted names inside a case_pattern: a guard's
        // `Color.RED` is a regular attribute node, and import dotted
        // names keep their existing handling.
        const isPatternMemberName = p && p.type === 'dotted_name'
          && !sameNode(p.namedChild(0), node) && insideCasePattern(p);
        if (!isDecAttr) {
          if (isAttrName || isKeywordName || isPatternMemberName) addRef(text(node, src), node);
          else addBareRef(text(node, src), node);
        }
      }
    } else if (node.type === 'attribute') {
      const attr = childByField(node, 'attribute');
      // Attribute-lookup names (`obj.name`, `self.name`) are recorded
      // separately from bare references: the confidence engine's
      // cross-file attribute rule (FP-6) credits a class attribute
      // when another file reads it as an attribute — a bare-name match
      // elsewhere is not the same evidence. A decorator argument IS an
      // attribute read (`@register(Tags.async_support)` evaluates
      // Tags.async_support), so it counts for that rule — but never as
      // a bare reference, because a decorator's own attribute is a
      // member of the decorator object, not a same-named local.
      if (attr) {
        if (!insideDecorator(node)) addRef(text(attr, src), attr);
        attributeRefSet.add(text(attr, src));
      }
    } else if (node.type === 'string' || node.type === 'string_content') {
      // A string literal is two nodes (string + string_content): push
      // the text once, on the string node, or every literal counts twice.
      if (node.type === 'string') result.strings.push(text(node, src));
      // String annotations are uses: `ctx: "Context"`,
      // `-> "Context | None"`, `x: "list[Buffer]"`,
      // `cast("Context", ctx)`. A string that is a type annotation (it
      // sits under a `type` node) or the first argument of `cast(...)`
      // names real types — the identifiers inside it count as references,
      // so a TYPE_CHECKING import used only in annotations is live.
      // Plain strings (docstrings, messages, dict values) do not count.
      if (node.type === 'string_content' && isAnnotationString(node)) {
        const s = text(node, src);
        for (const m of s.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) {
          addBareRef(m[0], node, node.startIndex + m.index);
        }
      }
      // %-format placeholders are uses: `"%(complete_func)s" % vars`
      // looks the name up in a mapping at runtime, so a TypedDict field
      // (or a variable) named in a placeholder is live — even in the
      // same file, where the plain string pass does not count. The
      // lookbehind skips `%%(name)s`, an escaped literal percent.
      // Scan once, on the string node: the old code ran this on both
      // the string and its string_content child and recorded each
      // placeholder twice.
      if (node.type === 'string') {
        const fmt = text(node, src);
        for (const m of fmt.matchAll(/(?<!%)%\(([A-Za-z_][A-Za-z0-9_]*)\)[sdifr%]/g)) {
          addRef(m[1], node, node.startIndex + m.index);
        }
      }
    } else if (node.type === 'call') {
      const fn = childByField(node, 'function');
      if (fn) {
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
        // Dynamic loading calls: the callee must match in full. A bare
        // `getattr` / `eval` / `exec` / `__import__` is dynamic, but a
        // method named `obj.getattr` is an ordinary call; conversely
        // `importlib.import_module` is dynamic only as the full dotted
        // path — the old base-name check missed it and flagged
        // `obj.getattr` instead.
        const isDynamicCall = callee === 'importlib.import_module'
          || (fn.type === 'identifier' && ['getattr', '__import__', 'eval', 'exec'].includes(callee));
        if (isDynamicCall) {
          result.dynamic = true;
          result.dynamicReasons.push(`dynamic ${callee}() at line ${node.startPosition.row + 1}`);
        }
      }
    }
  });

  // --- pass 3: unreachable code (statements after return/raise/break/continue) ---
  // (srcLines is defined at the top of parsePy.)
  walk(root, (node) => {
    if (node.type === 'block') {
      let terminated = false;
      let terminatedLine = -1; // line of the return/raise/break/continue
      for (let i = 0; i < node.namedChildCount; i++) {
        const stmt = node.namedChild(i);
        if (stmt.type === 'comment') continue; // a trailing comment is not code
        if (terminated) {
          const t = text(stmt, src).trim();
          // Intentional unreachable code: `yield` after a raise keeps
          // a function a generator, marked `# pragma: no cover` — the
          // author knows it never runs, so it is not dead code to delete.
          // The marker sits on the terminating statement or the line
          // above it, so both lines are checked.
          const checkPragma = (row) => {
            const a = srcLines[row] || '';
            const b = row > 0 ? (srcLines[row - 1] || '') : '';
            return /pragma:\s*no cover/.test(a) || /pragma:\s*no cover/.test(b);
          };
          if (t && !checkPragma(stmt.startPosition.row) && !checkPragma(terminatedLine)) {
            result.unreachable.push({ range: rangeOf(stmt), line: stmt.startPosition.row + 1, reason: 'code after return/raise/break/continue', snippet: t.slice(0, 120) });
          }
        }
        if (['return_statement', 'raise_statement', 'break_statement', 'continue_statement'].includes(stmt.type)) { terminated = true; terminatedLine = stmt.startPosition.row; }
      }
    }
  });

  // --- pass 4: per-definition reference scopes (same-file cascade) ---
  // Same shape as parse-js.js pass 4: a reference belongs to the
  // innermost definition whose range contains it; references outside
  // every definition are top-level uses. Calls contribute their callee
  // name the same way; a call without a recorded position is treated
  // as top-level (fail-open). See parse-js.js for the full rationale.
  for (const c of result.calls) {
    occurrences.push({ name: c.name, startIndex: c.startIndex !== undefined ? c.startIndex : -1 });
  }
  // Variable definitions are NOT scopes — see parse-js.js pass 4:
  // an initializer runs in the enclosing scope, so references inside
  // a variable's range belong to the enclosing definition (or the top
  // level), never to the variable itself.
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
  result.attributeRefs = [...attributeRefSet].sort();
  // Framework decorator receivers (batch 47): a plain object, so the
  // parse cache (plain JSON) round-trips it unchanged.
  result.receiverAssignments = Object.fromEntries([...receiverMap.entries()].sort());
  // Django template-tag names registered in this file: `@register.tag`
  // decorates the parser function, which builds a template Node with
  // func=<render fn> — the template engine calls the render function
  // at render time, never in-repo code. A same-file function of that
  // name is the tag's render function (django/contrib/admin
  // templatetags: `search_form`, `admin_actions`,
  // `prepopulated_fields_js`). Only a string-literal tag name counts:
  // `@register.tag` with no argument registers the parser itself
  // under its own name, and that function is already kept by its
  // decorator. Collected from the decorators attached to definitions,
  // so a stray decorator-like line elsewhere in the file cannot keep
  // anything. The confidence engine reads this (tagNames) to keep the
  // render function; the web analyzer (docs/analyzer.js parsePy)
  // computes the same list from its raw decorator texts.
  const tagNames = new Set();
  const tagRe = /@register\.tag\(\s*(?:name\s*=\s*)?["']([A-Za-z_][A-Za-z0-9_]*)["']/;
  for (const d of result.definitions) {
    for (const dec of d.decorators || []) {
      const m = tagRe.exec(dec);
      if (m) tagNames.add(m[1]);
    }
  }
  result.tagNames = [...tagNames].sort();

  return result;
}

module.exports = { parsePy, DUNDER_KEEP, hasSyntaxErrors };
