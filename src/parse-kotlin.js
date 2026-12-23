'use strict';

/**
 * Kotlin parser built on tree-sitter (vendored tree-sitter-kotlin
 * 0.4.0, fwcd HEAD d6af96d2 — see vendor/tree-sitter-kotlin/README.md).
 * The grammar carries almost no fields (only `receiver` and the
 * if_expression trio), so navigation is positional / by child type;
 * the measured shapes live in
 * hidden_files/kotlin-ast-shapes-2026-12-18.md.
 *
 * Same output shape as the Java parser: imports, exports,
 * definitions, references, calls, dynamic, strings, unreachable,
 * decorators — plus the JVM fields the confidence engine needs:
 * visibility (private / internal / protected / public), annotations,
 * arity + minArity (default arguments), varargs, isConstructor,
 * className, classAnnotations, writeCount, stringMention,
 * javadocMention (KDoc links), implicitMethodSource,
 * observesParameter, reflectiveLookup, override, expectActual,
 * dataClassProperty, inParameterList, bindingForm, and the arity
 * channel (usesArity / topLevelUsesArity) that lets overloads be
 * told apart by (name, arity) without a type resolver. Coverage
 * identity fields (batch 129): suspend + inline on functions,
 * jvmClassName ($-joined enclosing class or file facade),
 * typeName on properties, hostName on local functions.
 *
 * ERROR-node policy (mirrors parse-java.js): a file whose parse
 * contains ERROR or MISSING nodes yields no findings at all (fail
 * open). The result keeps only its string literals — so a name
 * mentioned in a broken file can still protect the same name
 * elsewhere — and sets hasErrors, which the graph turns into a
 * parse error for the file.
 *
 * Grammar loading: the vendored grammar ships prebuilds under
 * vendor/tree-sitter-kotlin/prebuilds/<platform>-<arch>/. When no
 * prebuild exists for the running platform, Kotlin files fail open
 * exactly like parse-error files (string literals still collected)
 * instead of crashing the scan — a missing optional grammar must
 * never take down JS/Python/Java analysis.
 *
 * Read vs write on properties (mirrors the Java field rule): a bare
 * identifier or navigation suffix on the left-hand side of a plain
 * `=` assignment is a WRITE, never a read — it adds no reference, so
 * a write-only property is not reported live. Compound assignment
 * (+=, ...), ++/-- and every other position are reads. A same-named
 * parameter or local shadows the property: a bare identifier that
 * resolves to an enclosing binding is a use of that binding, not of
 * the property. Navigation reads (`this.x`, `obj.x`) count as
 * property reads by name, exactly like Java field accesses.
 */

const fs = require('fs');
const path = require('path');
const { snapshotTree } = require('./tree-snapshot');
const { innermostByStart } = require('./attribute');

const VENDOR_DIR = path.join(__dirname, '..', 'vendor', 'tree-sitter-kotlin');

function loadKotlinLanguage() {
  const candidates = [
    path.join(VENDOR_DIR, 'prebuilds', `${process.platform}-${process.arch}`, 'node.napi.node'),
    path.join(VENDOR_DIR, 'build', 'Release', 'tree_sitter_kotlin_binding.node'),
  ];
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      // Requiring a .node file directly returns the binding exports
      // ({ name, language }), which Parser.setLanguage accepts —
      // the same object tree-sitter-java's node-gyp-build returns.
      return require(candidate);
    } catch (_) { /* try the next candidate */ }
  }
  return null;
}

let parser = null;
let parserTried = false;
function getParser() {
  if (!parserTried) {
    parserTried = true;
    const language = loadKotlinLanguage();
    if (language) {
      try {
        const Parser = require('tree-sitter');
        parser = new Parser();
        parser.setLanguage(language);
      } catch (_) {
        parser = null;
      }
    }
  }
  return parser;
}

// Framework stereotypes on an enclosing Kotlin class: the framework
// reflects over the class's private members, so members are REVIEW
// at most, never SAFE. The Spring/JPA/Lombok core set lives in
// parse-java.js (FRAMEWORK_CLASS_ANNOTATIONS) and applies to Kotlin
// classes too (Spring stereotypes are the same annotations);
// confidence.js unions both sets. This set adds the Kotlin-specific
// stereotypes: kotlinx.serialization generates a serializer that
// reads every property of a @Serializable class; @Parcelize
// generates a CREATOR + writeToParcel that read the primary
// constructor properties; Moshi's @JsonClass(generateAdapter = true)
// generates an adapter that calls the constructor and reads the
// properties. Generated code in the same module reaches members no
// source call names, so members of such classes are REVIEW at most.
const KOTLIN_FRAMEWORK_CLASS_ANNOTATIONS = new Set([
  'Serializable',
  'Parcelize',
  'JsonClass',
]);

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
function parseSource(parserInstance, src) {
  return parserInstance.parse((index) => {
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

// Backtick-quoted identifiers keep their backticks in the node
// text (`fun \`test name\``); strip one pair so names match the
// references that use them.
function identName(node, src) {
  const raw = text(node, src);
  return raw.startsWith('`') && raw.endsWith('`') && raw.length > 1 ? raw.slice(1, -1) : raw;
}

// Full-tree syntax check for the --fix safety net (fix.js): walks
// every child, not just named ones — a MISSING token is anonymous.
// When the grammar is unavailable the check cannot judge the file
// and reports no errors, so --fix proceeds without the net (the
// same contract as an unknown extension).
function hasSyntaxErrors(src) {
  const p = getParser();
  if (!p) return false;
  const tree = parseSource(p, src);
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

const COMMENT_TYPES = new Set(['line_comment', 'multiline_comment']);
function isComment(node) {
  return Boolean(node) && COMMENT_TYPES.has(node.type);
}
// Named children with comments filtered out — positional navigation
// must never count a comment as a declaration part.
function namedChildren(node) {
  const out = [];
  for (let i = 0; i < node.namedChildCount; i++) {
    const c = node.namedChild(i);
    if (!isComment(c)) out.push(c);
  }
  return out;
}
function firstChildOfType(node, type) {
  for (const c of namedChildren(node)) if (c.type === type) return c;
  return null;
}
function childrenOfType(node, type) {
  return namedChildren(node).filter((c) => c.type === type);
}
function childByField(node, field) {
  try { return node.childForFieldName(field); } catch (_) { return null; }
}

// See parse-js.js: node wrapper identity is not stable across calls
// in this tree-sitter binding, so node sameness is compared by
// position.
function sameNode(a, b) {
  return Boolean(a && b && a.startIndex === b.startIndex && a.endIndex === b.endIndex);
}

// Reflective member lookups (mirrors parse-java.js batch 45): the
// Java reflection APIs are callable from Kotlin, and a computed
// (non-literal) first argument may name ANY private member of the
// enclosing class — or of the file facade for top-level code.
const REFLECTIVE_LOOKUP_METHODS = new Set(['getDeclaredMethod', 'getMethod', 'getDeclaredField']);

const CLASS_NODE_TYPES = new Set(['class_declaration', 'object_declaration', 'companion_object']);

// Annotation simple name: the last type_identifier of the
// annotation's user_type (`@com.foo.Bar("x")` -> `Bar`).
function annotationSimpleName(annotationNode, src) {
  const payload = firstChildOfType(annotationNode, 'constructor_invocation') || firstChildOfType(annotationNode, 'user_type');
  const userType = payload && payload.type === 'constructor_invocation' ? firstChildOfType(payload, 'user_type') : payload;
  if (!userType) return '';
  const segments = childrenOfType(userType, 'type_identifier');
  return segments.length ? identName(segments[segments.length - 1], src) : '';
}

// Annotation detail (batch 150), mirroring parse-java.js:
// the qualified name as written plus the raw argument text.
// ServiceLoader provider registration (@AutoService /
// @MetaInfServices) needs the provenance (the real
// annotation vs a same-named local one) and the service
// type named in the argument (`Api::class`); graph.js
// extracts the class literals, so no other annotation
// pays for evaluation it does not need. Named arguments
// land in elements like Java's element=value pairs, so a
// DS @Reference(unbind = "...") on a Kotlin member reads
// the same as its Java twin.
function annotationDetailsOf(node, src) {
  const out = [];
  const modifiers = firstChildOfType(node, 'modifiers');
  if (!modifiers) return out;
  for (const c of childrenOfType(modifiers, 'annotation')) {
    const payload = firstChildOfType(c, 'constructor_invocation') || firstChildOfType(c, 'user_type');
    const userType = payload && payload.type === 'constructor_invocation'
      ? firstChildOfType(payload, 'user_type') : payload;
    if (!userType) continue;
    const qualified = childrenOfType(userType, 'type_identifier')
      .map((seg) => identName(seg, src)).join('.');
    if (!qualified) continue;
    let positional = null;
    const elements = {};
    if (payload && payload.type === 'constructor_invocation') {
      const args = firstChildOfType(payload, 'value_arguments');
      if (args) {
        positional = text(args, src);
        for (const arg of childrenOfType(args, 'value_argument')) {
          const kids = namedChildren(arg);
          // A named argument is `name = value`: the name is
          // a leading simple_identifier and a second named
          // child carries the value.
          if (kids.length >= 2 && kids[0].type === 'simple_identifier'
            && text(arg, src).includes('=')) {
            elements[identName(kids[0], src)] = text(kids[kids.length - 1], src);
          }
        }
      }
    }
    out.push({ name: qualified.split('.').pop(), qualified, positional, elements });
  }
  return out;
}

// Modifiers live in one `modifiers` child (first named child when
// present): annotation children plus categorized modifier nodes
// whose text is the keyword. Absent visibility means public.
function modifiersOf(node, src) {
  const mods = {
    visibility: 'public', annotations: [], decorators: [],
    override: false, expectActual: false, expect: false, actual: false,
    open: false,
    data: false, sealed: false,
    inner: false, const: false, lateinit: false, abstract: false,
    operator: false, infix: false, suspend: false, external: false, inline: false,
    annotationClass: false, valueClass: false, contextParams: [],
  };
  const modifiers = firstChildOfType(node, 'modifiers');
  if (!modifiers) return mods;
  for (const c of namedChildren(modifiers)) {
    if (c.type === 'annotation') {
      const name = annotationSimpleName(c, src);
      if (name) { mods.annotations.push(name); mods.decorators.push(`@${name}`); }
    } else if (c.type === 'visibility_modifier') {
      mods.visibility = text(c, src);
    } else if (c.type === 'member_modifier') {
      if (text(c, src) === 'override') mods.override = true;
      if (text(c, src) === 'lateinit') mods.lateinit = true;
    } else if (c.type === 'platform_modifier') {
      mods.expectActual = true;
      if (text(c, src) === 'expect') mods.expect = true;
      if (text(c, src) === 'actual') mods.actual = true;
    } else if (c.type === 'class_modifier') {
      const t = text(c, src);
      if (t === 'data') mods.data = true;
      else if (t === 'sealed') mods.sealed = true;
      else if (t === 'inner') mods.inner = true;
      else if (t === 'annotation') mods.annotationClass = true;
      else if (t === 'value') mods.valueClass = true;
    } else if (c.type === 'property_modifier') {
      if (text(c, src) === 'const') mods.const = true;
    } else if (c.type === 'inheritance_modifier') {
      if (text(c, src) === 'abstract') mods.abstract = true;
      if (text(c, src) === 'open') mods.open = true;
    } else if (c.type === 'function_modifier') {
      const t = text(c, src);
      if (t === 'operator') mods.operator = true;
      else if (t === 'infix') mods.infix = true;
      else if (t === 'suspend') mods.suspend = true;
      else if (t === 'external') mods.external = true;
      else if (t === 'inline') mods.inline = true;
    } else if (c.type === 'context_receiver') {
      for (const p of childrenOfType(c, 'parameter')) {
        const nameNode = firstChildOfType(p, 'simple_identifier');
        if (nameNode) mods.contextParams.push({ name: identName(nameNode, src), node: p });
      }
    }
  }
  return mods;
}

// The simple type name of a type node: the last type_identifier
// segment of a user_type (unwrapping nullable_type). Returns null
// for function types and anything without a named type.
function simpleTypeName(typeNode, src) {
  if (!typeNode) return null;
  if (typeNode.type === 'nullable_type') return simpleTypeName(namedChildren(typeNode)[0], src);
  if (typeNode.type === 'user_type') {
    const segments = childrenOfType(typeNode, 'type_identifier');
    return segments.length ? identName(segments[segments.length - 1], src) : null;
  }
  if (typeNode.type === 'type_identifier') return identName(typeNode, src);
  return null;
}

// The extension receiver type of a function/property declaration
// (`fun String.bang()` -> 'String'), or null.
function receiverTypeOf(node, src) {
  const receiver = childByField(node, 'receiver') || firstChildOfType(node, 'receiver_type');
  if (!receiver) return null;
  const inner = receiver.type === 'receiver_type' ? namedChildren(receiver)[0] : receiver;
  return simpleTypeName(inner, src);
}

// Supertype simple names of a class/object declaration, from its
// delegation_specifier children (`: Base(1), Greeter, Other by d`).
function supertypesOf(node, src) {
  const out = [];
  for (const spec of childrenOfType(node, 'delegation_specifier')) {
    const invocation = firstChildOfType(spec, 'constructor_invocation');
    const userType = invocation ? firstChildOfType(invocation, 'user_type') : firstChildOfType(spec, 'user_type');
    const name = simpleTypeName(userType, src);
    if (name) out.push(name);
  }
  return out;
}

// True when the declaration carries the named annotation with no
// arguments (`@MethodSource` or `@MethodSource()`), mirroring
// parse-java.js: JUnit treats both the same, and an annotation with
// arguments names its target explicitly, so it is not bare.
function hasBareAnnotation(node, src, name) {
  const modifiers = firstChildOfType(node, 'modifiers');
  if (!modifiers) return false;
  for (const c of childrenOfType(modifiers, 'annotation')) {
    if (annotationSimpleName(c, src) !== name) continue;
    const invocation = firstChildOfType(c, 'constructor_invocation');
    if (!invocation) return true;
    const args = firstChildOfType(invocation, 'value_arguments');
    return !args || namedChildren(args).length === 0;
  }
  return false;
}

// True when any parameter of the declaration carries an @Observes
// annotation (mirrors parse-java.js batch 44): a CDI observer is
// invoked by the container when the event fires.
function hasObservesParameter(params) {
  return params.some((p) => (p.annotations || []).includes('Observes'));
}

// The flat function_value_parameters layout: `parameter_modifiers?`
// applies to the next `parameter`; an expression right after a
// `parameter` is its default value. Returns
// [{ name, node, hasDefault, vararg, annotations }].
function parseValueParameters(paramsNode, src) {
  const params = [];
  if (!paramsNode) return params;
  let pendingMods = null;
  for (const c of namedChildren(paramsNode)) {
    if (c.type === 'parameter_modifiers') {
      pendingMods = c;
    } else if (c.type === 'parameter') {
      const nameNode = firstChildOfType(c, 'simple_identifier');
      const annotations = [];
      let vararg = false;
      if (pendingMods) {
        for (const m of namedChildren(pendingMods)) {
          if (m.type === 'annotation') {
            const n = annotationSimpleName(m, src);
            if (n) annotations.push(n);
          } else if (m.type === 'parameter_modifier' && text(m, src) === 'vararg') {
            vararg = true;
          }
        }
      }
      // Declared parameter type (batch 128): overload
      // disambiguation in graph.js compares argument types
      // against these simple names.
      const typeNode = namedChildren(c).find(
        (k) => k !== nameNode && nameNode && k.startIndex > nameNode.startIndex,
      );
      params.push({
        name: nameNode ? identName(nameNode, src) : null,
        node: c, nameNode, hasDefault: false, vararg, annotations,
        typeName: simpleTypeName(typeNode, src),
      });
      pendingMods = null;
    } else if (params.length && !params[params.length - 1].hasDefault) {
      // The expression right after a parameter is its default value.
      params[params.length - 1].hasDefault = true;
      params[params.length - 1].defaultNode = c;
    }
  }
  return params;
}

// (arity, minArity, varargs) of a parameter list: arity counts every
// parameter; minArity counts the ones a caller must supply (no
// default, not vararg) — a Kotlin call may omit defaulted parameters
// by name, so any call arity from minArity to arity matches.
function arityOf(params) {
  let minArity = 0;
  let varargs = false;
  for (const p of params) {
    if (p.vararg) varargs = true;
    else if (!p.hasDefault) minArity++;
  }
  return { arity: params.length, minArity, varargs };
}

// True when an initializer / delegate expression may run user code
// or change state, so the declaration is load-bearing even when the
// value is never read (mirrors parse-java.js FJ-3): a call, an
// assignment or an update anywhere in it — but never inside a
// lambda or anonymous-function body (that code runs later, if
// ever) or an object literal body. The `by lazy` delegate is the
// one call that is not an effect: creating the Lazy instance runs
// no user code until the property is first read, and the lambda
// body is excluded by the lambda rule.
function initializerHasEffect(valueNode, src) {
  if (!valueNode) return false;
  let effect = false;
  const visit = (n) => {
    if (!n || effect) return;
    if (n.type === 'lambda_literal' || n.type === 'anonymous_function' || n.type === 'object_literal') return;
    if (n.type === 'call_expression') {
      const callee = namedChildren(n)[0];
      const isLazy = callee && callee.type === 'simple_identifier' && identName(callee, src) === 'lazy';
      if (!isLazy) { effect = true; return; }
    }
    if (n.type === 'assignment' || n.type === 'postfix_expression' || n.type === 'prefix_expression') {
      const op = text(n, src);
      if (n.type === 'assignment' || op.includes('++') || op.includes('--')) { effect = true; return; }
    }
    for (const c of namedChildren(n)) visit(c);
  };
  visit(valueNode);
  return effect;
}

function emptyResult() {
  return {
    language: 'kotlin',
    imports: [],
    exports: [],
    definitions: [],
    references: new Set(),
    calls: [],
    // Member reads with receiver context (batch 127): property /
    // field reads and writes, bare member reads, and callable
    // references to properties — the JVM cross-file member credit
    // in graph.js reads these. Plain JSON, like calls.
    memberReads: [],
    dynamic: false,
    dynamicReasons: [],
    dynamicImports: [],
    strings: [],
    stringRanges: [],
    unreachable: [],
    decorators: [],
    hasJsx: false,
    hasErrors: false,
    packageName: '',
    facadeName: null,
    hasMain: false,
    isScript: false,
  };
}

// String literals without a grammar (unsupported platform): a crude
// scan for double-quoted and triple-quoted literals, so a name
// mentioned in an unparsed Kotlin file still protects the same name
// elsewhere — the fail-open half of the ERROR policy.
function collectStringsWithoutGrammar(src, result) {
  const re = /"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"/g;
  let m;
  while ((m = re.exec(src))) {
    result.strings.push(m[0]);
    result.stringRanges.push({ startIndex: m.index, endIndex: m.index + m[0].length });
  }
}

function parseKotlin(filePath, src) {
  const result = emptyResult();
  result.isScript = /\.kts$/i.test(filePath);
  const p = getParser();
  if (!p) {
    result.hasErrors = true;
    collectStringsWithoutGrammar(src, result);
    result.topLevelUses = [];
    result.topLevelUsesArity = [];
    result.topLevelUsesArityScoped = [];
    result.bareReferences = [];
    result.topLevelBareUses = [];
    return result;
  }
  const tree = parseSource(p, src);
  // Plain-object snapshot (tree-snapshot.js, batch 137): one cursor
  // pass replaces per-pass native node marshalling.
  const root = snapshotTree(tree.rootNode, src);
  let hasError = false;
  walk(root, (node) => {
    if (node.type === 'ERROR' || node.isMissing) hasError = true;
    if (node.type === 'string_literal') {
      result.strings.push(text(node, src));
      result.stringRanges.push({ startIndex: node.startIndex, endIndex: node.endIndex });
    }
  });
  if (hasError) {
    result.hasErrors = true;
    result.topLevelUses = [];
    result.topLevelUsesArity = [];
    result.topLevelUsesArityScoped = [];
    result.bareReferences = [];
    result.topLevelBareUses = [];
    return result;
  }
  return parseKotlinTree(filePath, src, root, result);
}

// The full parse. Split out so the ERROR policy above stays the
// single gate every Kotlin file passes through.
function parseKotlinTree(filePath, src, root, result) {
  const isTestFile = /(^|\/)src\/test\/kotlin\//.test(filePath.replace(/\\/g, '/'))
    || /Tests?\.kt$/.test(path.basename(filePath));

  // --- file header: package, JvmName facade, imports ---
  let jvmName = null;
  for (const c of namedChildren(root)) {
    if (c.type === 'file_annotation') {
      const name = annotationSimpleName(c, src);
      if (name) result.decorators.push(`@${name}`);
      if (name === 'JvmName') {
        const m = text(c, src).match(/"([^"]+)"/);
        if (m) jvmName = m[1];
      }
    } else if (c.type === 'package_header') {
      const id = firstChildOfType(c, 'identifier');
      result.packageName = id ? childrenOfType(id, 'simple_identifier').map((s) => identName(s, src)).join('.') : '';
    } else if (c.type === 'import_list') {
      for (const header of childrenOfType(c, 'import_header')) {
        const id = firstChildOfType(header, 'identifier');
        if (!id) continue;
        const segments = childrenOfType(id, 'simple_identifier').map((s) => identName(s, src));
        const full = segments.join('.');
        const alias = firstChildOfType(header, 'import_alias');
        const star = firstChildOfType(header, 'wildcard_import');
        if (star) {
          result.imports.push({
            names: [{ imported: '*', local: '*', kind: 'namespace' }],
            source: full, range: rangeOf(header), sideEffect: false, onDemand: true,
          });
        } else {
          const aliasNode = alias ? firstChildOfType(alias, 'type_identifier') : null;
          const simple = segments[segments.length - 1];
          result.imports.push({
            names: [{ imported: full, local: aliasNode ? identName(aliasNode, src) : simple, kind: 'named' }],
            source: full, range: rangeOf(header), sideEffect: false, onDemand: false,
          });
        }
      }
    }
  }
  if (!result.isScript) {
    const base = path.basename(filePath).replace(/\.kt$/i, '').replace(/[^A-Za-z0-9_]/g, '');
    result.facadeName = jvmName || (base ? `${base.charAt(0).toUpperCase()}${base.slice(1)}Kt` : null);
  }

  // --- pass 0b: KDoc references ---
  // Types and members named in /** ... */ KDoc links resolve through
  // the file's imports, so an import used only there is live:
  // removing it breaks KDoc resolution. A bracketed target names a
  // type by its capitalized segments and a member by its last
  // segment when that segment is a member (lowercase, or after a
  // type segment: [Foo.bar]). Doc mentions are references for the
  // import check only — never occurrences — mirroring parse-java.js.
  const bareReferences = new Set();
  const kdocMembers = new Set();
  const addDocRef = (name) => { if (name) { result.references.add(name); bareReferences.add(name); } };
  walk(root, (node) => {
    if (node.type !== 'multiline_comment') return;
    const comment = text(node, src);
    if (!comment.startsWith('/**')) return;
    for (const m of comment.matchAll(/\[([^\]]+)\]/g)) {
      const target = m[1].trim().split('(')[0].trim();
      if (!/^[A-Za-z_][\w.]*$/.test(target)) continue;
      const segments = target.split('.');
      for (const seg of segments) {
        if (/^[A-Z]/.test(seg)) addDocRef(seg);
      }
      const last = segments[segments.length - 1];
      if (/^[a-z_]/.test(last) || segments.length > 1) kdocMembers.add(last);
    }
    // Tag targets name types the same way (batch 131, moshi:
    // `@throws EOFException` was the only use of an import, and
    // the bracket-only scan graded it SAFE — deleting it breaks
    // KDoc resolution). @see takes a bracketed target (handled
    // above) or a plain name; @param names a parameter, never a
    // type, so it is not a target.
    for (const m of comment.matchAll(/@(?:throws|exception|see)\s+([A-Za-z_][\w.]*)/g)) {
      const segments = m[1].split('.');
      for (const seg of segments) {
        if (/^[A-Z]/.test(seg)) addDocRef(seg);
      }
      const last = segments[segments.length - 1];
      if (/^[a-z_]/.test(last) || segments.length > 1) kdocMembers.add(last);
    }
  });

  const occurrences = []; // { name, startIndex } — general channel (reads + calls)
  const arityOccurrences = []; // { key, startIndex } — "name/arity" / "name/*" / "constructor/N@Class"
  const writeCounts = new Map(); // name -> number of plain-`=` writes
  const addRef = (name, node, startIndex) => {
    if (!name) return;
    result.references.add(name);
    occurrences.push({ name, startIndex: startIndex !== undefined ? startIndex : (node ? node.startIndex : 0) });
  };
  const bareOccurrences = [];
  const addBareRef = (name, node, startIndex) => {
    if (!name) return;
    addRef(name, node, startIndex);
    bareReferences.add(name);
    bareOccurrences.push({ name, startIndex: startIndex !== undefined ? startIndex : (node ? node.startIndex : 0) });
  };
  // Scoped arity keys refine the plain name/arity channel with the
  // receiver context the call was made in, so two classes' private
  // `tick()` methods are told apart: `name/arity@Ctx` for a bare
  // call in class/extension context Ctx ('' = top level),
  // `name/arity#Rc` for a member/operator call on a receiver of
  // known type Rc, `name/arity#*` when the receiver type is
  // unknown. The plain key stays for cascade/compat; the grader's
  // Kotlin arity test reads the scoped channel.
  const addArityOcc = (key, startIndex, scoped) => {
    if (!key) return;
    arityOccurrences.push({ key, scoped: scoped || key, startIndex });
  };

  // Reflective lookups with a computed name, per enclosing class
  // name ('' for top-level code — the file facade class).
  const reflectiveLookupClasses = new Set();
  // Implicit @MethodSource providers (mirrors parse-java.js batch
  // 43): (class, name, test def) triples resolved after pass 1.
  const implicitMethodSourceTests = [];

  // --- pass 1: structure ---
  const classStack = []; // { name, annotations, node, kind, dataClass }
  let anonDepth = 0;
  const currentClass = () => {
    for (let i = classStack.length - 1; i >= 0; i--) {
      if (classStack[i].name) return classStack[i];
    }
    return { name: null, annotations: [], node: null, kind: null, dataClass: false };
  };

  // JVM binary name of the enclosing class (batch 129): the
  // class stack's $-joined segments (`Outer$Inner`,
  // `Worker$Companion`), or the file facade for top-level
  // declarations. Coverage reports name methods by this class,
  // so it is the identity that separates same-named members of
  // two classes in one file. Null when any segment is unknown
  // (an anonymous class compiles to a numbered name no source
  // name predicts).
  const jvmClassNameOf = () => {
    if (classStack.length === 0) return result.facadeName || null;
    const segments = classStack.map((c) => c.jvmSegment);
    return segments.every(Boolean) ? segments.join('$') : null;
  };

  const addDef = (name, kind, node, extra) => {
    if (!name) return null;
    const cls = currentClass();
    const def = {
      name, kind, exported: false, isDefault: false,
      range: rangeOf(node), startLine: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
      decorators: [], annotations: [],
      local: false,
      visibility: 'public',
      className: cls.name,
      jvmClassName: jvmClassNameOf(),
      classAnnotations: [...cls.annotations],
      classKind: cls.kind || null,
      anonymousClass: anonDepth > 0,
      isTestFile,
      _readCount: 0,
      _writeCount: 0,
      ...(extra || {}),
    };
    result.definitions.push(def);
    return def;
  };

  // Accessor ranges per property definition (pass 4 scopes): the
  // getter/setter bodies attribute their occurrences to the property
  // itself, so a getter reading `field` never makes its own
  // property look live, while the initializer still attributes to
  // the enclosing class / top level (it runs at construction).
  const accessorScopes = []; // { def, startIndex, endIndex }

  function collectFunction(node, local) {
    const mods = modifiersOf(node, src);
    const nameNode = firstChildOfType(node, 'simple_identifier');
    if (!nameNode) return null;
    const name = identName(nameNode, src);
    const paramsNode = firstChildOfType(node, 'function_value_parameters');
    const params = parseValueParameters(paramsNode, src);
    const { arity, minArity, varargs } = arityOf(params);
    const hasBody = Boolean(firstChildOfType(node, 'function_body'));
    // Declared return type (batch 128): a call on a call
    // result (`readShort().reverseBytes()`) resolves its
    // receiver type through the inner call's return type in
    // graph.js.
    const fnKids = namedChildren(node);
    const paramsIdx = fnKids.findIndex((k) => k.type === 'function_value_parameters');
    const returnType = paramsIdx >= 0 ? simpleTypeName(fnKids[paramsIdx + 1], src) : null;
    const cls = currentClass();
    const inCompanionOrObject = cls.kind === 'companion_object' || cls.kind === 'object_declaration';
    const def = addDef(name, local ? 'function' : 'method', node, {
      visibility: local ? 'private' : mods.visibility,
      annotations: mods.annotations,
      annotationDetails: annotationDetailsOf(node, src),
      decorators: mods.decorators,
      local,
      static: inCompanionOrObject || mods.annotations.includes('JvmStatic'),
      arity, minArity, varargs, fixedArity: minArity,
      paramTypes: params.map((p) => ({ name: p.name, type: p.typeName || null })),
      returnType,
      isConstructor: false,
      javaName: name,
      override: mods.override,
      open: mods.open,
      external: mods.external,
      // Coverage identity (batch 129): a suspend function's JVM
      // descriptor carries a trailing Continuation parameter the
      // declared arity does not count, so coverage matching
      // needs the flag to accept the +1 descriptor shape.
      suspend: mods.suspend,
      inline: mods.inline,
      // Members of an expect class/interface are expect
      // declarations even without the modifier (the compiler
      // pairs them with actuals), so the enclosing class's
      // expect flag propagates (batch 128 — okio's expect
      // members read as plain internal declarations and their
      // actuals never paired).
      expectActual: mods.expectActual || Boolean(cls.expect),
      expect: mods.expect || Boolean(cls.expect),
      actual: mods.actual,
      // An abstract function (explicit `abstract`, or an interface
      // member with no body) is a contract declaration: the
      // interface/class finding is the actionable unit, so the
      // grader never flags the abstract declaration itself.
      abstract: mods.abstract || (!hasBody && cls.kind === 'interface'),
      receiverType: receiverTypeOf(node, src),
      observesParameter: hasObservesParameter(params),
      privateMethod: mods.visibility === 'private',
    });
    if (def) def._params = params;
    if (!local && mods.annotations.includes('ParameterizedTest')
      && mods.annotations.includes('MethodSource')
      && hasBareAnnotation(node, src, 'MethodSource')) {
      implicitMethodSourceTests.push({ className: cls.name, name, testDef: def });
    }
    // Entry detection: a public top-level `fun main`, or a
    // @JvmStatic main in a companion object / object, is launched
    // by the JVM by name. The definition is marked isEntryMain so
    // the grader never flags the entry point itself (Kotlin's main
    // is a language-level entry construct, not an ordinary public
    // function).
    if (!local && name === 'main' && mods.visibility !== 'private') {
      if (!cls.name || (inCompanionOrObject && mods.annotations.includes('JvmStatic'))) {
        result.hasMain = true;
        if (def) def.isEntryMain = true;
      }
    }
    if (hasBody) {
      for (const p of params) {
        if (!p.name) continue;
        const pDef = addDef(p.name, 'variable', p.node, {
          local: true, isParameter: true, privateMethod: mods.visibility === 'private',
          entryMainParam: Boolean(def && def.isEntryMain),
          visibility: 'private', annotations: p.annotations, decorators: [],
        });
        if (pDef) p._def = pDef;
      }
    }
    return def;
  }

  function collectProperty(node, local, siblings) {
    const mods = modifiersOf(node, src);
    const cls = currentClass();
    const multi = firstChildOfType(node, 'multi_variable_declaration');
    const single = firstChildOfType(node, 'variable_declaration');
    const varDecls = multi ? childrenOfType(multi, 'variable_declaration') : (single ? [single] : []);
    // The initializer / delegate: the first named child after the
    // variable declaration(s) that is not an accessor.
    const kids = namedChildren(node);
    const declEnd = varDecls.length ? varDecls[varDecls.length - 1].endIndex : node.startIndex;
    let initNode = null;
    let delegateNode = null;
    const accessorNodes = [];
    for (const c of kids) {
      if (c.startIndex < declEnd) continue;
      if (c.type === 'getter' || c.type === 'setter') accessorNodes.push(c);
      else if (c.type === 'property_delegate') delegateNode = c;
      else if (!initNode) initNode = c;
    }
    // Accessors on the next line are siblings of the declaration.
    let rangeEnd = node.endIndex;
    if (siblings) {
      const idx = siblings.indexOf(node);
      for (let i = idx + 1; i < siblings.length; i++) {
        const s = siblings[i];
        if (s.type === 'getter' || s.type === 'setter') {
          accessorNodes.push(s);
          rangeEnd = Math.max(rangeEnd, s.endIndex);
        } else break;
      }
    }
    const effectNode = delegateNode ? namedChildren(delegateNode)[0] : initNode;
    const initHasEffect = initializerHasEffect(effectNode, src);
    const defs = [];
    varDecls.forEach((vd, i) => {
      const nameNode = firstChildOfType(vd, 'simple_identifier');
      if (!nameNode) return;
      const name = identName(nameNode, src);
      if (name === '_') return; // destructuring discard: not a usable name
      // Declared type (batch 129): coverage identity names a
      // Boolean `isX` property's getter `isX`, not `getIsX`, so
      // the accessor-name derivation needs the declared type.
      const typeNode = namedChildren(vd).find((c) => c !== nameNode && c.startIndex > nameNode.startIndex);
      const def = addDef(name, 'variable', node, {
        typeName: simpleTypeName(typeNode, src),
        visibility: local ? 'private' : mods.visibility,
        annotations: mods.annotations,
        annotationDetails: annotationDetailsOf(node, src),
        decorators: mods.decorators,
        local,
        static: cls.kind === 'companion_object' || cls.kind === 'object_declaration',
        override: mods.override,
        open: mods.open,
        expectActual: mods.expectActual || Boolean(cls.expect),
        expect: mods.expect || Boolean(cls.expect),
        actual: mods.actual,
        receiverType: receiverTypeOf(node, src),
        initHasEffect,
        // A bare-identifier initializer naming an external
        // declaration is the JS-interop keep-alive idiom
        // (batch 131, kotlinx-datetime: `private val jsJodaTz
        // = JsJodaTimeZoneModule` retains the @JsModule import
        // so timezone data registers). Resolved after pass 1,
        // when every external declaration is known.
        initRefName: initNode && initNode.type === 'simple_identifier' ? identName(initNode, src) : null,
        bindingForm: multi ? 'unpack' : null,
        privateMethod: false,
      });
      if (def) {
        def.range = { ...def.range, endIndex: rangeEnd, endLine: node.endPosition.row + 1 };
        // Recompute endLine from the extended range end.
        def.endLine = src.slice(0, rangeEnd).split('\n').length;
        def.hasAccessor = accessorNodes.length > 0;
        defs.push(def);
        for (const acc of accessorNodes) {
          accessorScopes.push({ def, startIndex: acc.startIndex, endIndex: acc.endIndex });
        }
      }
      // Destructuring's componentN calls are recorded in pass 2,
      // where the initializer's type (the receiver class) is known.
    });
    if (delegateNode) {
      // A delegated property invokes the delegate's getValue /
      // setValue operators on every access; credit them at the
      // declaration site (the arity is the operator contract's,
      // not visible here, so the wildcard form).
      addArityOcc('getValue/*', node.startIndex, 'getValue/*#*');
      result.calls.push({ name: 'getValue', full: 'getValue', line: node.startPosition.row + 1, startIndex: node.startIndex, arity: null, methodRef: true });
      const kindNode = firstChildOfType(node, 'binding_pattern_kind');
      if (kindNode && text(kindNode, src) === 'var') {
        addArityOcc('setValue/*', node.startIndex, 'setValue/*#*');
        result.calls.push({ name: 'setValue', full: 'setValue', line: node.startPosition.row + 1, startIndex: node.startIndex, arity: null, methodRef: true });
      }
    }
    return defs;
  }

  function collectConstructorParams(classNode, clsInfo) {
    // Primary-constructor class_parameters: property parameters
    // (val/var) are members; plain parameters are constructor
    // parameters usable in initializers. Returns the parameter
    // records for scope building.
    const ctor = firstChildOfType(classNode, 'primary_constructor');
    const params = [];
    if (!ctor) return { ctor: null, params };
    const ctorMods = modifiersOf(ctor, src);
    const classParams = childrenOfType(ctor, 'class_parameter');
    for (const cp of classParams) {
      const mods = modifiersOf(cp, src);
      const bindingKind = firstChildOfType(cp, 'binding_pattern_kind');
      const nameNode = firstChildOfType(cp, 'simple_identifier');
      if (!nameNode) continue;
      const name = identName(nameNode, src);
      const kids = namedChildren(cp);
      const typeNode = kids.find((c) => c.type !== 'modifiers' && c.type !== 'binding_pattern_kind' && c !== nameNode && c.startIndex > nameNode.startIndex);
      const defaultNode = kids.filter((c) => c.startIndex > (typeNode ? typeNode.endIndex : nameNode.endIndex))[0] || null;
      const rec = { name, node: cp, nameNode, hasDefault: Boolean(defaultNode), defaultNode, vararg: false, annotations: mods.annotations, typeName: simpleTypeName(typeNode, src) };
      params.push(rec);
      if (bindingKind) {
        const def = addDef(name, 'variable', cp, {
          visibility: mods.visibility,
          annotations: mods.annotations,
          decorators: mods.decorators,
          typeName: rec.typeName,
          static: false,
          override: mods.override,
          open: mods.open,
          expectActual: mods.expectActual || Boolean(clsInfo && clsInfo.expect),
          expect: mods.expect || Boolean(clsInfo && clsInfo.expect),
          actual: mods.actual,
          inParameterList: true,
          dataClassProperty: Boolean(clsInfo && clsInfo.dataClass),
          initHasEffect: initializerHasEffect(defaultNode, src),
        });
        if (def) rec._def = def;
      } else if (!(clsInfo && clsInfo.expect)) {
        // A plain parameter of an expect class's constructor is
        // signature-only (the actual constructor's parameter is
        // the usable one), so it gets no definition to flag.
        const def = addDef(name, 'variable', cp, {
          local: true, isParameter: true, privateMethod: ctorMods.visibility === 'private',
          visibility: 'private', annotations: mods.annotations, decorators: [],
        });
        if (def) rec._def = def;
      }
    }
    const { arity, minArity, varargs } = arityOf(params);
    // A public primary constructor is inseparable from the class
    // declaration itself — the class finding already covers it, and
    // construction sites credit the class through the type channel.
    // Only a non-public primary constructor carries information of
    // its own (it restricts construction), so only it gets a
    // definition. Secondary constructors always do.
    let def = null;
    if (ctorMods.visibility !== 'public') {
      def = addDef('constructor', 'method', ctor, {
        visibility: ctorMods.visibility,
        annotations: ctorMods.annotations,
        decorators: ctorMods.decorators,
        arity, minArity, varargs, fixedArity: minArity,
        paramTypes: params.map((p) => ({ name: p.name, type: p.typeName || null })),
        isConstructor: true,
        open: false,
        external: false,
        expectActual: ctorMods.expectActual || Boolean(clsInfo && clsInfo.expect),
        expect: ctorMods.expect || Boolean(clsInfo && clsInfo.expect),
        actual: ctorMods.actual,
        javaName: clsInfo ? clsInfo.name : null,
      });
      if (def) def._params = params;
    }
    return { ctor, params, ctorDef: def };
  }

  function collectSecondaryConstructor(node) {
    const mods = modifiersOf(node, src);
    const paramsNode = firstChildOfType(node, 'function_value_parameters');
    const params = parseValueParameters(paramsNode, src);
    const { arity, minArity, varargs } = arityOf(params);
    const cls = currentClass();
    const def = addDef('constructor', 'method', node, {
      visibility: mods.visibility,
      annotations: mods.annotations,
      decorators: mods.decorators,
      arity, minArity, varargs, fixedArity: minArity,
      paramTypes: params.map((p) => ({ name: p.name, type: p.typeName || null })),
      isConstructor: true,
      open: false,
      external: false,
      expectActual: mods.expectActual || Boolean(cls.expect),
      expect: mods.expect || Boolean(cls.expect),
      actual: mods.actual,
      javaName: cls.name,
    });
    if (def) def._params = params;
    // An expect secondary constructor's parameters are
    // signature-only, like an expect primary constructor's.
    if (!cls.expect) {
      for (const p of params) {
        if (!p.name) continue;
        const pDef = addDef(p.name, 'variable', p.node, {
          local: true, isParameter: true, privateMethod: mods.visibility === 'private',
          visibility: 'private', annotations: p.annotations, decorators: [],
        });
        if (pDef) p._def = pDef;
      }
    }
    return def;
  }

  function classKindOf(node) {
    if (node.type === 'object_declaration') return 'object_declaration';
    if (node.type === 'companion_object') return 'companion_object';
    for (let i = 0; i < node.childCount; i++) {
      const t = node.child(i).type;
      if (t === 'enum') return 'enum_class';
      if (t === 'interface') return 'interface';
    }
    return 'class_declaration';
  }

  function collectClass(node, local) {
    const mods = modifiersOf(node, src);
    const kind = classKindOf(node);
    const nameNode = firstChildOfType(node, 'type_identifier');
    const outer = currentClass();
    let name = nameNode ? identName(nameNode, src) : null;
    if (node.type === 'companion_object' && !name) name = 'Companion';
    // Companion members belong to the outer class for grading
    // (reached as Outer.member, sharing its private scope and its
    // framework stereotype), so the member context carries the
    // outer class's name and annotations; only the companion
    // definition itself keeps the companion's own name.
    const info = node.type === 'companion_object'
      ? { name: outer.name, jvmSegment: name, annotations: outer.annotations, node, kind, dataClass: false, expect: outer.expect, actual: outer.actual }
      : {
        name, jvmSegment: name, annotations: mods.annotations, node, kind,
        dataClass: mods.data,
        // A class nested in an expect class is itself expect
        // (okio's Buffer.UnsafeCursor): its members pair with
        // actuals like the outer class's do.
        expect: mods.expect || Boolean(outer.expect), actual: mods.actual,
      };
    classStack.push(info);
    if (name) {
      const def = addDef(name, 'class', node, {
        visibility: local ? 'private' : mods.visibility,
        annotations: mods.annotations,
        decorators: mods.decorators,
        expectActual: mods.expectActual,
        expect: mods.expect,
        actual: mods.actual,
        external: mods.external,
        supertypes: supertypesOf(node, src),
        // Batch 150: ServiceLoader provider registration
        // reads the annotation provenance/service type,
        // whether the class can be instantiated at all
        // (abstract/sealed), its own kind (classKind below
        // is the OUTER class's kind), and whether a nested
        // class is `inner` (a non-inner nested class is
        // static on the JVM and instantiable by name).
        annotationDetails: annotationDetailsOf(node, src),
        abstractClass: mods.abstract || mods.sealed,
        topLevelClass: !local && !outer.name,
        ownClassKind: kind,
        innerClass: mods.inner,
        annotationClass: mods.annotationClass,
        // Members of a companion belong to the outer class for
        // grading (they are reached as Outer.member and share its
        // private scope); the companion definition itself is a
        // nested class of the outer.
        className: node.type === 'companion_object' ? outer.name : (local ? outer.name : outer.name),
        classAnnotations: [...outer.annotations],
        classKind: outer.kind || null,
      });
      if (def) def.exported = mods.visibility === 'public' && !local;
    }
    let ctorInfo = { ctor: null, params: [] };
    if (node.type === 'class_declaration') {
      ctorInfo = collectConstructorParams(node, info);
    }
    info._ctorParams = ctorInfo.params;
    const body = firstChildOfType(node, 'class_body') || firstChildOfType(node, 'enum_class_body');
    if (body) collectMembers(body, info);
    classStack.pop();
    return info;
  }

  function collectMembers(body, clsInfo) {
    const kids = namedChildren(body);
    for (const c of kids) {
      if (c.type === 'function_declaration') collectFunction(c, false);
      else if (c.type === 'property_declaration') collectProperty(c, false, kids);
      else if (c.type === 'secondary_constructor') collectSecondaryConstructor(c);
      else if (CLASS_NODE_TYPES.has(c.type)) collectClass(c, false);
      else if (c.type === 'type_alias') collectTypeAlias(c, false);
      else if (c.type === 'enum_entry') {
        const entryBody = firstChildOfType(c, 'class_body');
        if (entryBody) {
          anonDepth++;
          collectMembers(entryBody, clsInfo);
          anonDepth--;
        }
      }
    }
  }

  function collectTypeAlias(node, local) {
    const mods = modifiersOf(node, src);
    const nameNode = firstChildOfType(node, 'type_identifier');
    if (!nameNode) return;
    addDef(identName(nameNode, src), 'type', node, {
      visibility: local ? 'private' : mods.visibility,
      annotations: mods.annotations,
      decorators: mods.decorators,
      local,
    });
  }

  // Local declarations inside function bodies: local functions and
  // classes are definitions; local properties are locals. The
  // structure walk recurses into every statements block so nested
  // locals are collected exactly once.
  function collectLocals(node) {
    for (const c of namedChildren(node)) {
      if (c.type === 'function_declaration') {
        collectFunction(c, true);
        collectLocals(c);
      } else if (c.type === 'class_declaration' || c.type === 'object_declaration') {
        collectClass(c, true);
        collectLocalsIn(c);
      } else if (c.type === 'property_declaration') {
        collectProperty(c, true, namedChildren(node));
        collectLocals(c);
      } else if (c.type === 'type_alias') {
        collectTypeAlias(c, true);
      } else if (c.type === 'object_literal') {
        // Members are collected as members (never as locals);
        // only the locals inside their bodies are collected here.
        anonDepth++;
        const body = firstChildOfType(c, 'class_body');
        if (body) {
          collectMembers(body, currentClass());
          for (const m of namedChildren(body)) {
            if (m.type === 'function_declaration') {
              const fnBody = firstChildOfType(m, 'function_body');
              if (fnBody) collectLocals(fnBody);
            } else if (m.type === 'property_declaration' || m.type === 'getter' || m.type === 'setter') {
              collectLocals(m);
            }
          }
        }
        anonDepth--;
      } else if (c.type === 'class_body' || c.type === 'enum_class_body') {
        collectLocalsIn(node);
      } else {
        collectLocals(c);
      }
    }
  }

  // Top-level structure: declarations at source_file level, then
  // locals everywhere (collectLocals recurses the whole tree but
  // skips re-collecting members: it only descends into function
  // bodies and expression subtrees — class bodies are handled by
  // collectMembers, so the local walk must not re-enter them).
  const topKids = namedChildren(root);
  for (const c of topKids) {
    if (c.type === 'function_declaration') collectFunction(c, false);
    else if (c.type === 'property_declaration') {
      // Script top-level declarations keep their declared
      // visibility: a private one is script-scoped (SAFE-eligible),
      // a public one is reachable by a Kotlin scripting host, so
      // it grades REVIEW like any public declaration.
      collectProperty(c, false, topKids);
    } else if (CLASS_NODE_TYPES.has(c.type)) collectClass(c, false);
    else if (c.type === 'type_alias') collectTypeAlias(c, false);
  }
  // Locals: walk function bodies / initializers / statements.
  // Members were already collected by collectMembers, so a class
  // body contributes only the locals inside its members' bodies —
  // the body itself is never re-collected as declarations.
  function collectLocalsIn(node) {
    for (const c of namedChildren(node)) {
      if (c.type === 'class_body' || c.type === 'enum_class_body') {
        for (const m of namedChildren(c)) {
          if (m.type === 'function_declaration') {
            const body = firstChildOfType(m, 'function_body');
            if (body) collectLocals(body);
          } else if (m.type === 'property_declaration' || m.type === 'secondary_constructor'
            || m.type === 'anonymous_initializer' || m.type === 'getter' || m.type === 'setter'
            || m.type === 'enum_entry') {
            collectLocals(m);
          } else if (CLASS_NODE_TYPES.has(m.type)) {
            collectLocalsIn(m);
          }
        }
      } else if (c.type === 'function_declaration') {
        // A member/top-level function was already collected; its
        // body may hold locals.
        const body = firstChildOfType(c, 'function_body');
        if (body) collectLocals(body);
      } else if (c.type === 'property_declaration' || c.type === 'secondary_constructor'
        || c.type === 'anonymous_initializer' || c.type === 'getter' || c.type === 'setter') {
        collectLocals(c);
      } else {
        collectLocalsIn(c);
      }
    }
  }
  collectLocalsIn(root);

  // --- pass 1b: binding scopes for shadowing ---
  // Map: scope-node startIndex -> [{ name, start, end, def, exclude }]
  const scopesByStart = new Map();
  const addBinding = (scopeNode, name, start, def, exclude, typeName) => {
    if (!name || !scopeNode) return;
    const key = scopeNode.startIndex;
    if (!scopesByStart.has(key)) scopesByStart.set(key, []);
    scopesByStart.get(key).push({ name, start, end: scopeNode.endIndex, def: def || null, exclude: exclude || null, typeName: typeName || null });
  };
  // Declared types of properties by name (for receiver typing:
  // `service.greet()` where service is a typed property). Only
  // unambiguous names are kept — two properties of different types
  // sharing a name make the type unknown.
  const propertyTypes = new Map();
  const notePropertyType = (name, typeName) => {
    if (!name || !typeName) return;
    if (propertyTypes.has(name) && propertyTypes.get(name) !== typeName) propertyTypes.set(name, null);
    else propertyTypes.set(name, typeName);
  };
  // Data-class constructor property names in order, per class —
  // destructuring reads them positionally through componentN.
  const dataClassProps = new Map();
  for (const d of result.definitions) {
    if (d.kind === 'variable' && d.dataClassProperty && d.className) {
      if (!dataClassProps.has(d.className)) dataClassProps.set(d.className, []);
      dataClassProps.get(d.className).push(d.name);
    }
  }
  // The declared/inferred simple type of a variable declaration:
  // its explicit type, or a constructor-call initializer's class.
  const declaredTypeOf = (varDeclNode, initNode) => {
    if (varDeclNode) {
      for (const c of namedChildren(varDeclNode)) {
        const t = simpleTypeName(c, src);
        if (t) return t;
      }
    }
    if (initNode && initNode.type === 'call_expression') {
      const callee = namedChildren(initNode)[0];
      if (callee && callee.type === 'simple_identifier' && /^[^A-Za-z]*[A-Z]/.test(identName(callee, src))) {
        return identName(callee, src);
      }
    }
    return null;
  };
  const defByParamNode = new Map();
  for (const d of result.definitions) {
    if (d.isParameter) defByParamNode.set(d.range.startIndex, d);
  }
  const localDefByName = (name, node) => {
    for (const d of result.definitions) {
      if (d.local && d.name === name && d.range.startIndex <= node.startIndex && node.endIndex <= d.range.endIndex) return d;
    }
    return null;
  };
  const functionDefByNode = new Map();
  for (const d of result.definitions) {
    if (d.kind === 'method' || d.kind === 'function') functionDefByNode.set(d.range.startIndex, d);
  }

  walk(root, (node) => {
    if (node.type === 'function_declaration' || node.type === 'anonymous_function' || node.type === 'secondary_constructor') {
      const def = functionDefByNode.get(node.startIndex);
      const params = def && def._params ? def._params : parseValueParameters(firstChildOfType(node, 'function_value_parameters'), src);
      for (const p of params) {
        if (!p.name) continue;
        let typeName = null;
        for (const c of namedChildren(p.node)) {
          const t = simpleTypeName(c, src);
          if (t) { typeName = t; break; }
        }
        addBinding(node, p.name, p.node.startIndex, p._def || defByParamNode.get(p.node.startIndex) || null, null, typeName);
      }
      if (node.type === 'function_declaration') {
        const mods = modifiersOf(node, src);
        for (const cp of mods.contextParams) addBinding(node, cp.name, cp.node.startIndex, null);
      }
    } else if (node.type === 'lambda_literal') {
      const paramsNode = firstChildOfType(node, 'lambda_parameters');
      if (paramsNode) {
        for (const c of namedChildren(paramsNode)) {
          if (c.type === 'variable_declaration') {
            const n = firstChildOfType(c, 'simple_identifier');
            if (n) addBinding(node, identName(n, src), c.startIndex, null);
          } else if (c.type === 'multi_variable_declaration') {
            for (const vd of childrenOfType(c, 'variable_declaration')) {
              const n = firstChildOfType(vd, 'simple_identifier');
              if (n) addBinding(node, identName(n, src), vd.startIndex, null);
            }
          }
        }
      }
    } else if (node.type === 'statements') {
      for (const stmt of namedChildren(node)) {
        if (stmt.type === 'property_declaration') {
          const multi = firstChildOfType(stmt, 'multi_variable_declaration');
          const vds = multi ? childrenOfType(multi, 'variable_declaration') : childrenOfType(stmt, 'variable_declaration');
          const kids = namedChildren(stmt);
          const initNode = kids[kids.length - 1] && kids[kids.length - 1].type !== 'variable_declaration' && kids[kids.length - 1].type !== 'multi_variable_declaration'
            ? kids[kids.length - 1] : null;
          for (const vd of vds) {
            const n = firstChildOfType(vd, 'simple_identifier');
            if (n) addBinding(node, identName(n, src), vd.startIndex, localDefByName(identName(n, src), vd), null, multi ? null : declaredTypeOf(vd, initNode));
          }
        } else if (stmt.type === 'function_declaration') {
          const n = firstChildOfType(stmt, 'simple_identifier');
          if (n) addBinding(node, identName(n, src), stmt.startIndex, functionDefByNode.get(stmt.startIndex) || null);
        }
      }
    } else if (node.type === 'for_statement') {
      const multi = firstChildOfType(node, 'multi_variable_declaration');
      const vds = multi ? childrenOfType(multi, 'variable_declaration') : childrenOfType(node, 'variable_declaration');
      for (const vd of vds) {
        const n = firstChildOfType(vd, 'simple_identifier');
        if (n) addBinding(node, identName(n, src), vd.startIndex, null);
      }
    } else if (node.type === 'catch_block') {
      const n = firstChildOfType(node, 'simple_identifier');
      if (n) addBinding(node, identName(n, src), n.startIndex, null);
    } else if (node.type === 'when_expression') {
      const subject = firstChildOfType(node, 'when_subject');
      const vd = subject ? firstChildOfType(subject, 'variable_declaration') : null;
      if (vd) {
        const n = firstChildOfType(vd, 'simple_identifier');
        if (n) addBinding(node, identName(n, src), vd.startIndex, null);
      }
    } else if (node.type === 'setter') {
      const param = firstChildOfType(node, 'parameter_with_optional_type');
      const n = param ? firstChildOfType(param, 'simple_identifier') : null;
      addBinding(node, n ? identName(n, src) : 'value', node.startIndex, null);
    } else if (node.type === 'property_declaration') {
      // Member / top-level property types feed receiver typing.
      const parent = node.parent;
      if (parent && (parent.type === 'class_body' || parent.type === 'source_file' || parent.type === 'enum_class_body')) {
        const vd = firstChildOfType(node, 'variable_declaration');
        const n = vd ? firstChildOfType(vd, 'simple_identifier') : null;
        if (n) {
          const kids = namedChildren(node);
          const initNode = kids[kids.length - 1] && kids[kids.length - 1] !== vd ? kids[kids.length - 1] : null;
          notePropertyType(identName(n, src), declaredTypeOf(vd, initNode));
        }
      }
    } else if (CLASS_NODE_TYPES.has(node.type)) {
      // Primary-constructor parameters are in scope in property
      // initializers, init blocks, supertype call arguments and
      // later parameter defaults — but not in member function or
      // accessor bodies, and not in nested classes.
      const ctor = firstChildOfType(node, 'primary_constructor');
      if (!ctor) return;
      const exclude = [];
      const body = firstChildOfType(node, 'class_body') || firstChildOfType(node, 'enum_class_body');
      if (body) {
        for (const c of namedChildren(body)) {
          if (c.type === 'function_declaration' || c.type === 'getter' || c.type === 'setter' || CLASS_NODE_TYPES.has(c.type)) {
            exclude.push({ startIndex: c.startIndex, endIndex: c.endIndex });
          }
          if (c.type === 'property_declaration') {
            for (const acc of [...childrenOfType(c, 'getter'), ...childrenOfType(c, 'setter')]) {
              exclude.push({ startIndex: acc.startIndex, endIndex: acc.endIndex });
            }
          }
        }
      }
      for (const cp of childrenOfType(ctor, 'class_parameter')) {
        const n = firstChildOfType(cp, 'simple_identifier');
        if (!n) continue;
        const name = identName(n, src);
        let typeName = null;
        for (const c of namedChildren(cp)) {
          const t = simpleTypeName(c, src);
          if (t) { typeName = t; break; }
        }
        addBinding(node, name, cp.startIndex, defByParamNode.get(cp.startIndex) || localDefByName(name, cp), exclude, typeName);
        if (firstChildOfType(cp, 'binding_pattern_kind')) notePropertyType(name, typeName);
      }
    }
  });

  // --- pass 2: references, calls, writes ---
  const scopeStack = [];
  const resolveBinding = (name, pos) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      for (const b of scopeStack[i]) {
        if (b.name !== name || !(b.start < pos && pos < b.end)) continue;
        if (b.exclude && b.exclude.some((r) => pos >= r.startIndex && pos < r.endIndex)) continue;
        return b;
      }
    }
    return null;
  };
  // Every binding of a name in the innermost scope that binds
  // it. Local functions can overload: three `fun write_(...)`
  // locals share one statements scope (batch 131,
  // kotlinx-datetime's TzdataCompiler), and crediting only the
  // first binding graded the other two overloads SAFE. A call
  // picks the arity-compatible overload; a callable reference
  // has no visible arity, so it credits every overload — the
  // expected type picks one at compile time, and guessing
  // would risk a false SAFE.
  const resolveBindingsAll = (name, pos) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      const found = scopeStack[i].filter((b) => b.name === name && b.start < pos && pos < b.end
        && !(b.exclude && b.exclude.some((r) => pos >= r.startIndex && pos < r.endIndex)));
      if (found.length) return found;
    }
    return [];
  };
  const localArityFits = (def, arity) => {
    if (!def || arity === null || arity === undefined) return true;
    if (def.minArity !== undefined) return arity >= def.minArity && (def.varargs || arity <= def.arity);
    return arity === def.arity || Boolean(def.varargs && arity >= (def.fixedArity || 0));
  };
  const SCOPE_NODE_TYPES = new Set([
    'function_declaration', 'anonymous_function', 'lambda_literal',
    'statements', 'for_statement', 'catch_block', 'when_expression',
    'setter', 'secondary_constructor', 'class_declaration',
    'object_declaration', 'companion_object',
  ]);
  // Accessor context: `field` inside a getter/setter reads/writes
  // the property's backing field.
  const accessorStack = []; // { propertyName }
  const propertyNameForAccessor = (accessorNode) => {
    const parent = accessorNode.parent;
    if (parent && parent.type === 'property_declaration') {
      const vd = firstChildOfType(parent, 'variable_declaration');
      const n = vd ? firstChildOfType(vd, 'simple_identifier') : null;
      return n ? identName(n, src) : null;
    }
    // Sibling accessor: the preceding property_declaration.
    if (parent) {
      const sibs = namedChildren(parent);
      const idx = sibs.indexOf(accessorNode);
      for (let i = idx - 1; i >= 0; i--) {
        if (sibs[i].type === 'property_declaration') {
          const vd = firstChildOfType(sibs[i], 'variable_declaration');
          const n = vd ? firstChildOfType(vd, 'simple_identifier') : null;
          return n ? identName(n, src) : null;
        }
        if (sibs[i].type !== 'getter' && sibs[i].type !== 'setter') break;
      }
    }
    return null;
  };

  const functionNamesInFile = new Set(result.definitions.filter((d) => d.kind === 'method' || d.kind === 'function').map((d) => d.name));
  const propertyNamesInFile = new Set(result.definitions.filter((d) => d.kind === 'variable' && !d.local).map((d) => d.name));

  // Extension-receiver context: inside `fun String.bang()` a bare
  // call resolves against String's members/extensions first.
  const receiverContextStack = [];
  const currentContext = () => {
    if (receiverContextStack.length) return receiverContextStack[receiverContextStack.length - 1];
    return currentClass().name || '';
  };
  // The extension receivers in scope, recorded on calls and
  // member reads so cross-file credit can bind a bare use
  // inside an extension function/property to the receiver's
  // members and same-receiver extensions (batch 128). Kotlin
  // stacks implicit receivers (an extension inside a
  // scope-function lambda sees both), so every context in
  // scope is recorded, not only the innermost.
  const currentReceiverContexts = () => [...receiverContextStack];
  // Scoped arity keys for a bare call: one per implicit
  // receiver context in scope (the enclosing class when no
  // extension receiver is), so the same-file scoped channel
  // can match a definition reachable through any of them.
  const bareScopedKeys = (name, arity) => {
    // Implicit receivers stack (batch 131, kotlinx-datetime:
    // a private member called bare inside a `sequence { }`
    // lambda graded SAFE — the scoped key carried only the
    // lambda's SequenceScope receiver, never the enclosing
    // class whose member it is). Kotlin resolves a bare call
    // against every implicit receiver in scope, innermost
    // first, so the enclosing class is always one of the
    // contexts beside any extension/lambda receivers. The
    // cost is a possible over-credit when an inner receiver
    // shadows the class member with a same-name/arity member
    // of its own — the fail-open direction, never a false SAFE.
    const contexts = [...receiverContextStack, currentClass().name || ''];
    return [...new Set(contexts)].map((c) => `${name}/${arity}@${c}`);
  };
  // The receiver a scope-function lambda runs with, when the
  // file proves it: `sequence { }` (SequenceScope), the
  // build* family, `with(x) { }` (x's type), and
  // `x.run { }` / `x.apply { }` (the navigation receiver).
  // `let`/`also` lambdas take a parameter, not a receiver.
  const LAMBDA_RECEIVERS = {
    sequence: 'SequenceScope', buildString: 'StringBuilder',
    buildList: 'MutableList', buildSet: 'MutableSet', buildMap: 'MutableMap',
    coroutineScope: 'CoroutineScope', supervisorScope: 'CoroutineScope',
    withContext: 'CoroutineScope',
  };
  function lambdaReceiverContext(node) {
    const annotated = node.parent;
    if (!annotated || annotated.type !== 'annotated_lambda') return null;
    const suffix = annotated.parent;
    if (!suffix || suffix.type !== 'call_suffix') return null;
    const call = suffix.parent;
    if (!call || call.type !== 'call_expression') return null;
    const callee = namedChildren(call)[0];
    if (!callee) return null;
    if (callee.type === 'simple_identifier') {
      const name = identName(callee, src);
      if (LAMBDA_RECEIVERS[name]) return LAMBDA_RECEIVERS[name];
      if (name === 'with') {
        const args = firstChildOfType(suffix, 'value_arguments');
        const first = args ? firstChildOfType(args, 'value_argument') : null;
        const expr = first ? namedChildren(first)[namedChildren(first).length - 1] : null;
        return receiverClassOf(expr);
      }
      return null;
    }
    if (callee.type === 'navigation_expression') {
      const navKids = namedChildren(callee);
      const suffixNode = navKids[navKids.length - 1];
      const nameNode = suffixNode ? firstChildOfType(suffixNode, 'simple_identifier') : null;
      const name = nameNode ? identName(nameNode, src) : null;
      if (name === 'run' || name === 'apply') return receiverClassOf(navKids[0]);
    }
    return null;
  }
  const LITERAL_TYPES = {
    string_literal: 'String', integer_literal: 'Int', boolean_literal: 'Boolean',
    character_literal: 'Char', real_literal: 'Double',
  };
  // Best-effort static type of a receiver expression, from the
  // evidence in the file: literals, constructor calls, typed
  // bindings/properties, `this`, class-name receivers. Null when
  // unknown — the scoped channel then stays wildcard (fail-open).
  function receiverClassOf(node) {
    if (!node) return null;
    if (LITERAL_TYPES[node.type]) return LITERAL_TYPES[node.type];
    if (node.type === 'parenthesized_expression') return receiverClassOf(namedChildren(node)[0]);
    if (node.type === 'this_expression') {
      const t = simpleTypeName(namedChildren(node)[0], src);
      return t || currentContext() || null;
    }
    if (node.type === 'simple_identifier') {
      const name = identName(node, src);
      const b = resolveBinding(name, node.startIndex);
      if (b && b.typeName) return b.typeName;
      if (propertyTypes.get(name)) return propertyTypes.get(name);
      if (/^[^A-Za-z]*[A-Z]/.test(name)) return name;
      return null;
    }
    if (node.type === 'call_expression') {
      const callee = namedChildren(node)[0];
      if (callee && callee.type === 'simple_identifier' && /^[^A-Za-z]*[A-Z]/.test(identName(callee, src))) {
        return identName(callee, src);
      }
      return null;
    }
    if (node.type === 'navigation_expression') {
      const kids = namedChildren(node);
      const suffix = kids[kids.length - 1];
      const nameNode = suffix ? firstChildOfType(suffix, 'simple_identifier') : null;
      return nameNode ? (propertyTypes.get(identName(nameNode, src)) || null) : null;
    }
    return null;
  }

  const recordCall = (name, full, node, arity, extra, scoped) => {
    result.calls.push({
      name, full: full || name, line: node.startPosition.row + 1, startIndex: node.startIndex, arity,
      enclosingClass: currentClass().name, receiverContexts: currentReceiverContexts(), ...(extra || {}),
    });
    // A super call binds a supertype member, never this class's
    // own override or private member: it must not enter the
    // name-based same-file channels (occurrences / bare uses) or
    // the scoped arity channel as a wildcard — the cross-file
    // super channel in graph.js credits the supertype member.
    if (extra && extra.superAccess) {
      addArityOcc(`${name}/${arity}`, node.startIndex, `${name}/${arity}#super`);
      return;
    }
    addRef(name, node);
    const arityKey = (arity === null || arity === undefined) ? `${name}/*` : `${name}/${arity}`;
    const scopedKeys = Array.isArray(scoped) ? scoped : [scoped || arityKey];
    for (const k of scopedKeys) addArityOcc(arityKey, node.startIndex, k);
  };
  const recordOperator = (name, arity, node, receiverClass) => {
    result.calls.push({
      name, full: name, line: node.startPosition.row + 1, startIndex: node.startIndex, arity,
      enclosingClass: currentClass().name, receiverContexts: currentReceiverContexts(), receiverClass: receiverClass || null,
    });
    addArityOcc(`${name}/${arity}`, node.startIndex, `${name}/${arity}#${receiverClass || '*'}`);
  };
  // A member read/write with receiver context (batch 127). The
  // bareReferences channel already carries the name; this record
  // adds what cross-file credit needs to tell two same-named
  // properties apart: the receiver's static type when the file
  // proves it, and the enclosing class for bare reads (which bind
  // a member of the enclosing class or its supertypes, or a
  // top-level declaration).
  const recordMemberRead = (name, node, extra) => {
    result.memberReads.push({
      name, line: node.startPosition.row + 1, startIndex: node.startIndex,
      enclosingClass: currentClass().name, receiverContexts: currentReceiverContexts(), ...(extra || {}),
    });
  };

  function isDefinitionSite(node) {
    const p = node.parent;
    if (!p) return false;
    if (p.type === 'variable_declaration' && sameNode(firstChildOfType(p, 'simple_identifier'), node)) return true;
    if (p.type === 'parameter' && sameNode(firstChildOfType(p, 'simple_identifier'), node)) return true;
    if (p.type === 'class_parameter' && sameNode(firstChildOfType(p, 'simple_identifier'), node)) return true;
    if (p.type === 'parameter_with_optional_type' && sameNode(firstChildOfType(p, 'simple_identifier'), node)) return true;
    if (p.type === 'function_declaration' && sameNode(firstChildOfType(p, 'simple_identifier'), node)) return true;
    if (p.type === 'enum_entry' && sameNode(firstChildOfType(p, 'simple_identifier'), node)) return true;
    if (p.type === 'catch_block' && sameNode(firstChildOfType(p, 'simple_identifier'), node)) return true;
    if (p.type === 'identifier') return true; // package / import path segments
    if (p.type === 'value_argument') {
      // A named argument's name is not a variable reference.
      const kids = namedChildren(p);
      if (kids.length > 1 && sameNode(kids[0], node)) return true;
    }
    if (p.type === 'navigation_suffix') return true; // handled as member read/call
    if (p.type === 'infix_expression') {
      // Only the middle identifier is the function name; the
      // operands are ordinary reads.
      const kids = namedChildren(p);
      return kids.length === 3 && sameNode(kids[1], node);
    }
    if (p.type === 'callable_reference') return true; // handled as the referenced name
    if (p.type === 'type_parameter' || p.type === 'type_constraint') return true;
    return false;
  }

  function handleIdentifier(node) {
    if (isDefinitionSite(node)) return;
    const name = identName(node, src);
    if (name === 'field' && accessorStack.length) {
      const prop = accessorStack[accessorStack.length - 1].propertyName;
      if (prop) { addBareRef(prop, node); return; }
    }
    const b = resolveBinding(name, node.startIndex);
    if (b) {
      if (b.def) b.def._readCount += 1;
      return;
    }
    addBareRef(name, node);
    // An unbound bare identifier reads a member of the enclosing
    // class (or a supertype), a top-level declaration, or an
    // imported name — record it for cross-file member credit.
    recordMemberRead(name, node, { bare: true });
  }

  function handleWriteTarget(node, compound) {
    // node: simple_identifier (bare) or navigation_expression.
    if (node.type === 'simple_identifier') {
      const name = identName(node, src);
      if (name === 'field' && accessorStack.length) {
        const prop = accessorStack[accessorStack.length - 1].propertyName;
        if (prop) { addRef(prop, node); return; }
      }
      const b = resolveBinding(name, node.startIndex);
      if (compound) {
        if (b) { if (b.def) b.def._readCount += 1; } else addBareRef(name, node);
      } else if (b) {
        if (b.def) b.def._writeCount += 1;
      } else {
        writeCounts.set(name, (writeCounts.get(name) || 0) + 1);
      }
      if (!b) recordMemberRead(name, node, { bare: true, write: true });
      return;
    }
    // A navigation write target arrives as a navigation_expression
    // or, from an assignment's left-hand side, as a
    // directly_assignable_expression wrapping the same parts.
    if (node.type === 'navigation_expression' || node.type === 'directly_assignable_expression') {
      const kids = namedChildren(node);
      const suffix = kids[kids.length - 1];
      if (suffix && suffix.type === 'navigation_suffix') {
        const nameNode = firstChildOfType(suffix, 'simple_identifier');
        if (nameNode) {
          const name = identName(nameNode, src);
          const superAccess = Boolean(kids[0] && kids[0].type === 'super_expression');
          if (compound && !superAccess) addBareRef(name, nameNode);
          else if (!compound) writeCounts.set(name, (writeCounts.get(name) || 0) + 1);
          recordMemberRead(name, nameNode, { receiverClass: receiverClassOf(kids[0]), write: true, superAccess });
        }
      }
      // The base expression is read.
      for (const c of kids) if (c.type !== 'navigation_suffix') walk2(c);
      return;
    }
    walk2(node);
  }

  function callArity(callSuffix) {
    if (!callSuffix) return 0;
    let arity = 0;
    const args = firstChildOfType(callSuffix, 'value_arguments');
    if (args) arity += childrenOfType(args, 'value_argument').length;
    if (firstChildOfType(callSuffix, 'annotated_lambda')) arity += 1;
    return arity;
  }

  // Best-effort argument types (batch 128): overload
  // disambiguation in graph.js compares these simple type
  // names against candidates' declared parameter types. Null
  // when the file cannot prove an argument's type (a lambda,
  // a complex expression, a spread) — the filter then leaves
  // that position unconstrained.
  function valueArgTypes(args) {
    const argTypes = [];
    const argNames = [];
    if (args) {
      for (const arg of childrenOfType(args, 'value_argument')) {
        const argKids = namedChildren(arg);
        const named = argKids.length > 1 && argKids[0].type === 'simple_identifier';
        argNames.push(named ? identName(argKids[0], src) : null);
        let spread = false;
        for (let i = 0; i < arg.childCount; i++) if (arg.child(i).type === '*') spread = true;
        const expr = argKids[argKids.length - 1];
        argTypes.push(spread ? null : receiverClassOf(expr));
      }
    }
    return { argTypes, argNames };
  }

  function callArgTypes(suffix) {
    if (!suffix) return { argTypes: [], argNames: [] };
    const { argTypes, argNames } = valueArgTypes(firstChildOfType(suffix, 'value_arguments'));
    if (firstChildOfType(suffix, 'annotated_lambda')) {
      argTypes.push(null);
      argNames.push(null);
    }
    return { argTypes, argNames };
  }

  function handleCall(node) {
    const kids = namedChildren(node);
    const callee = kids[0];
    const suffix = kids.find((c) => c.type === 'call_suffix');
    const arity = callArity(suffix);
    const { argTypes, argNames } = callArgTypes(suffix);
    if (callee && callee.type === 'simple_identifier') {
      const name = identName(callee, src);
      const scoped = bareScopedKeys(name, arity);
      const b = resolveBinding(name, callee.startIndex);
      if (b && b.def) {
        // Invoking a bound local/parameter/function reads it.
        // Overloaded local functions share one scope: credit
        // the arity-compatible overload(s), not just the first
        // binding (batch 131). When no overload fits the arity
        // (a spread or a default-argument shape the arity
        // count misreads), credit every overload — fail-open.
        const overloads = resolveBindingsAll(name, callee.startIndex)
          .filter((x) => x.def && x.def.kind === 'function');
        if (overloads.length > 1) {
          const fitting = overloads.filter((x) => localArityFits(x.def, arity));
          for (const x of (fitting.length ? fitting : overloads)) x.def._readCount += 1;
        } else {
          b.def._readCount += 1;
        }
        recordCall(name, name, node, arity, { bare: true, argTypes, argNames }, scoped);
      } else if (!functionNamesInFile.has(name) && /^[^A-Za-z]*[A-Z]/.test(name)) {
        // Constructor call: Kotlin has no distinct node; a
        // capitalized callee with no same-named function in the
        // file constructs the type. The capital test skips
        // leading punctuation: backticked type names may start
        // with it (moshi's `-JsonUtf8Reader`, batch 133).
        result.calls.push({ name: 'constructor', full: 'constructor', line: node.startPosition.row + 1, startIndex: node.startIndex, arity, argTypes, argNames, forClass: name, enclosingClass: currentClass().name });
        addArityOcc(`constructor/${arity}@${name}`, node.startIndex);
        addBareRef(name, callee);
      } else {
        recordCall(name, name, node, arity, { bare: true, argTypes, argNames }, scoped);
        // Invoking a function-typed property (`handler()`) reads
        // the property: the call is a bare read for the field rule.
        if (propertyNamesInFile.has(name)) addBareRef(name, callee);
      }
    } else if (callee && callee.type === 'navigation_expression') {
      const navKids = namedChildren(callee);
      const suffixNode = navKids[navKids.length - 1];
      const nameNode = suffixNode ? firstChildOfType(suffixNode, 'simple_identifier') : null;
      if (nameNode) {
        const name = identName(nameNode, src);
        const base = navKids[0];
        const full = base && base.type === 'simple_identifier' ? `${identName(base, src)}.${name}` : name;
        const receiverClass = receiverClassOf(base);
        // A call on a call result (`readShort().reverseBytes()`):
        // the inner call's name lets graph.js resolve the
        // receiver type through its declared return type.
        let receiverCallName = null;
        let receiverCallArity = null;
        if (!receiverClass && base && base.type === 'call_expression') {
          const innerCallee = namedChildren(base)[0];
          if (innerCallee && innerCallee.type === 'simple_identifier') {
            receiverCallName = identName(innerCallee, src);
            receiverCallArity = callArity(namedChildren(base).find((c) => c.type === 'call_suffix'));
          } else if (innerCallee && innerCallee.type === 'navigation_expression') {
            const innerKids = namedChildren(innerCallee);
            const innerSuffix = innerKids[innerKids.length - 1];
            const innerName = innerSuffix ? firstChildOfType(innerSuffix, 'simple_identifier') : null;
            if (innerName) {
              receiverCallName = identName(innerName, src);
              receiverCallArity = callArity(namedChildren(base).find((c) => c.type === 'call_suffix'));
            }
          }
        }
        recordCall(name, full, node, arity, { receiverClass, receiverCallName, receiverCallArity, argTypes, argNames, superAccess: Boolean(base && base.type === 'super_expression') }, `${name}/${arity}#${receiverClass || '*'}`);
        // A local extension function is invoked through navigation
        // (`buffer.emitSingleBytes()`): the call reads its binding.
        // (A same-named member would win resolution in Kotlin, so
        // this can over-credit a shadowed local extension — the
        // fail-open direction, never a false SAFE.) Overloaded
        // local extensions credit the arity-compatible overload,
        // like bare calls (batch 131).
        const lb = resolveBinding(name, node.startIndex);
        if (lb && lb.def && lb.def.kind === 'function') {
          const overloads = resolveBindingsAll(name, node.startIndex)
            .filter((x) => x.def && x.def.kind === 'function');
          if (overloads.length > 1) {
            const fitting = overloads.filter((x) => localArityFits(x.def, arity));
            for (const x of (fitting.length ? fitting : overloads)) x.def._readCount += 1;
          } else {
            lb.def._readCount += 1;
          }
        }
        // Invoking a function-typed property through a receiver
        // (`obj.check()` where check is a `T.() -> Boolean`
        // property, batch 131 kotlinx-datetime) reads the
        // property: the bare channel decides private properties,
        // and a navigation call never entered it. The member
        // read carries the invocation cross-file, where graph.js
        // lets a real method candidate win over the property.
        if (propertyNamesInFile.has(name)) addBareRef(name, nameNode);
        recordMemberRead(name, nameNode, { receiverClass, invoked: true, arity });
        // Reflective lookup with a computed name (mirrors Java).
        if (REFLECTIVE_LOOKUP_METHODS.has(name) && suffix) {
          const args = firstChildOfType(suffix, 'value_arguments');
          const first = args ? firstChildOfType(args, 'value_argument') : null;
          const firstExpr = first ? namedChildren(first)[namedChildren(first).length - 1] : null;
          let unwrapped = firstExpr;
          while (unwrapped && unwrapped.type === 'parenthesized_expression') unwrapped = namedChildren(unwrapped)[0];
          if (unwrapped && unwrapped.type !== 'string_literal') {
            reflectiveLookupClasses.add(currentClass().name || '');
          }
        }
      }
      for (const c of navKids) if (c.type !== 'navigation_suffix') walk2(c);
    } else if (callee) {
      // Invoking a callable value: `foo()(x)`, `handler(x)` where
      // handler is a property of function type — the invoke
      // operator. The callee itself is read by the walk.
      recordOperator('invoke', arity, node, receiverClassOf(callee));
      walk2(callee);
    }
    if (suffix) {
      for (const c of namedChildren(suffix)) walk2(c);
    }
  }

  const BINARY_OPERATORS = {
    additive_expression: { '+': 'plus', '-': 'minus' },
    multiplicative_expression: { '*': 'times', '/': 'div', '%': 'rem' },
    comparison_expression: { '<': 'compareTo', '>': 'compareTo', '<=': 'compareTo', '>=': 'compareTo' },
    equality_expression: { '==': 'equals', '!=': 'equals' },
    range_expression: { '..': 'rangeTo', '..<': 'rangeUntil' },
    check_expression: { in: 'contains', '!in': 'contains' },
  };

  function handleNode(node) {
    switch (node.type) {
      case 'simple_identifier':
        handleIdentifier(node);
        return false;
      case 'type_identifier': {
        const p = node.parent;
        const isDefSite = p && (CLASS_NODE_TYPES.has(p.type) || p.type === 'type_alias' || p.type === 'import_alias' || p.type === 'type_parameter');
        if (!isDefSite) addBareRef(identName(node, src), node);
        return false;
      }
      case 'call_expression':
        handleCall(node);
        return false;
      case 'navigation_expression': {
        const kids = namedChildren(node);
        const suffix = kids[kids.length - 1];
        if (suffix && suffix.type === 'navigation_suffix') {
          const nameNode = firstChildOfType(suffix, 'simple_identifier');
          if (nameNode) {
            const name = identName(nameNode, src);
            const superAccess = Boolean(kids[0] && kids[0].type === 'super_expression');
            // A super read binds the supertype's member, not this
            // class's same-named one: no bare reference (the
            // memberRead below carries it to the super channel).
            if (!superAccess) addBareRef(name, nameNode);
            recordMemberRead(name, nameNode, {
              receiverClass: receiverClassOf(kids[0]),
              superAccess,
            });
          }
        }
        for (const c of kids) if (c.type !== 'navigation_suffix') walk2(c);
        return false;
      }
      case 'assignment': {
        let op = '=';
        for (let i = 0; i < node.childCount; i++) {
          const t = node.child(i).type;
          if (t === '=' || t === '+=' || t === '-=' || t === '*=' || t === '/=' || t === '%=') op = t;
        }
        const kids = namedChildren(node);
        const lhs = kids[0];
        const rhs = kids[kids.length - 1];
        if (lhs && lhs.type === 'directly_assignable_expression') {
          const inner = namedChildren(lhs);
          if (inner.length === 1 && inner[0].type === 'simple_identifier') {
            handleWriteTarget(inner[0], op !== '=');
          } else if (inner.length && inner[inner.length - 1].type === 'navigation_suffix') {
            handleWriteTarget(lhs, op !== '=');
          } else {
            // Indexing assignment: `a[i] = v` invokes set.
            recordOperator('set', 2, node, receiverClassOf(inner[0]));
            for (const c of inner) walk2(c);
          }
        } else if (lhs) {
          walk2(lhs);
        }
        if (rhs && rhs !== lhs) walk2(rhs);
        return false;
      }
      case 'indexing_expression': {
        const kids = namedChildren(node);
        const suffix = kids.find((c) => c.type === 'indexing_suffix');
        recordOperator('get', suffix ? namedChildren(suffix).length : 1, node, receiverClassOf(kids[0]));
        for (const c of kids) walk2(c);
        return false;
      }
      case 'infix_expression': {
        const kids = namedChildren(node);
        const nameNode = kids.length === 3 ? kids[1] : kids.find((c) => c.type === 'simple_identifier');
        if (nameNode) {
          const name = identName(nameNode, src);
          const receiverClass = receiverClassOf(kids[0]);
          recordCall(name, name, node, 1, { receiverClass }, `${name}/1#${receiverClass || '*'}`);
        }
        for (const c of kids) if (c !== nameNode) walk2(c);
        return false;
      }
      case 'callable_reference': {
        const nameNode = firstChildOfType(node, 'simple_identifier');
        const typeNode = firstChildOfType(node, 'type_identifier');
        if (nameNode) {
          const name = identName(nameNode, src);
          const receiverClass = typeNode ? identName(typeNode, src) : null;
          result.calls.push({
            name, full: name, line: node.startPosition.row + 1, startIndex: node.startIndex, arity: null,
            methodRef: true, enclosingClass: currentClass().name, receiverContexts: currentReceiverContexts(), receiverClass,
          });
          addRef(name, nameNode);
          // A callable reference reads its bound local (batch
          // 131: `::checkIfAllNegative` and `forEach(::test)`
          // graded their local functions SAFE — the call
          // handler credited bindings, this one never did).
          // Overloads all credit: the expected type picks one.
          for (const x of resolveBindingsAll(name, node.startIndex)) {
            if (x.def) x.def._readCount += 1;
          }
          // A callable reference to a property (`KTypeProjection::javaType`,
          // batch 131 moshi) reads the property: private
          // properties grade on the bare channel, which a
          // callable reference never entered.
          if (propertyNamesInFile.has(name)) addBareRef(name, nameNode);
          if (receiverClass) {
            addArityOcc(`${name}/*`, node.startIndex, `${name}/*#${receiverClass}`);
          } else {
            for (const k of bareScopedKeys(name, '*')) addArityOcc(`${name}/*`, node.startIndex, k);
          }
          // A callable reference can name a property (`Holder::prop`)
          // as well as a function: record the member read too, so
          // cross-file property credit sees it. The two channels
          // cannot both fire wrongly — one class cannot hold a
          // property and a function with the same name.
          recordMemberRead(name, nameNode, { receiverClass });
        }
        if (typeNode) addBareRef(identName(typeNode, src), typeNode);
        return false;
      }
      case 'multi_variable_declaration': {
        // Destructuring reads the destructured type's constructor
        // properties positionally through componentN. The calls
        // carry the initializer's type as receiverClass when it is
        // known (a typed binding, a constructor call), so the
        // cross-file credit can reach the right data class; the
        // same-file bare credit below covers every data class in
        // the file (fail-open: a property read this way is never
        // reported dead).
        const count = childrenOfType(node, 'variable_declaration').length;
        let receiverClass = null;
        const parent = node.parent;
        if (parent && parent.type === 'property_declaration') {
          const kids = namedChildren(parent);
          const init = kids.find((c) => c.startIndex >= node.endIndex && c.type !== 'getter' && c.type !== 'setter' && c.type !== 'property_delegate');
          receiverClass = receiverClassOf(init);
        } else if (parent && parent.type === 'for_statement') {
          const kids = namedChildren(parent);
          receiverClass = receiverClassOf(kids.find((c) => c !== node && c.type !== 'control_structure_body'));
        }
        for (let i = 0; i < count; i++) {
          const name = `component${i + 1}`;
          result.calls.push({
            name, full: name, line: node.startPosition.row + 1, startIndex: node.startIndex, arity: 0,
            enclosingClass: currentClass().name, receiverContexts: currentReceiverContexts(), receiverClass,
          });
          addArityOcc(`${name}/0`, node.startIndex, `${name}/0#${receiverClass || '*'}`);
        }
        for (const props of dataClassProps.values()) {
          for (let i = 0; i < Math.min(count, props.length); i++) addBareRef(props[i], node);
        }
        return true;
      }
      case 'interpolated_identifier': {
        const name = text(node, src).replace(/^\$/, '').replace(/`/g, '');
        if (name) {
          const b = resolveBinding(name, node.startIndex);
          if (b) { if (b.def) b.def._readCount += 1; } else { addBareRef(name, node); recordMemberRead(name, node, { bare: true }); }
        }
        return false;
      }
      case 'annotation':
      case 'file_annotation': {
        const name = annotationSimpleName(node, src);
        if (name) {
          result.decorators.push(`@${name}`);
          addBareRef(name, node);
        }
        for (const c of namedChildren(node)) {
          if (c.type === 'constructor_invocation') {
            const args = firstChildOfType(c, 'value_arguments');
            if (args) walk2(args);
          }
        }
        return false;
      }
      case 'constructor_invocation': {
        // A supertype constructor call (annotation payloads are
        // handled above and never reach here).
        const userType = firstChildOfType(node, 'user_type');
        const segments = userType ? childrenOfType(userType, 'type_identifier') : [];
        const typeName = segments.length ? identName(segments[segments.length - 1], src) : null;
        const args = firstChildOfType(node, 'value_arguments');
        const arity = args ? childrenOfType(args, 'value_argument').length : 0;
        if (typeName) {
          const { argTypes, argNames } = valueArgTypes(args);
          result.calls.push({ name: 'constructor', full: 'constructor', line: node.startPosition.row + 1, startIndex: node.startIndex, arity, argTypes, argNames, forClass: typeName, enclosingClass: currentClass().name });
          addArityOcc(`constructor/${arity}@${typeName}`, node.startIndex);
        }
        for (const c of namedChildren(node)) walk2(c);
        return false;
      }
      case 'constructor_delegation_call': {
        let isThis = false;
        for (let i = 0; i < node.childCount; i++) if (node.child(i).type === 'this') isThis = true;
        const args = firstChildOfType(node, 'value_arguments');
        const arity = args ? childrenOfType(args, 'value_argument').length : 0;
        const cls = currentClass();
        const { argTypes, argNames } = valueArgTypes(args);
        result.calls.push({ name: 'constructor', full: 'constructor', line: node.startPosition.row + 1, startIndex: node.startIndex, arity, argTypes, argNames, forClass: isThis ? cls.name : null, enclosingClass: cls.name });
        addArityOcc(`constructor/${arity}@${isThis ? (cls.name || 'super') : 'super'}`, node.startIndex);
        if (args) walk2(args);
        return false;
      }
      case 'enum_entry': {
        const args = firstChildOfType(node, 'value_arguments');
        const arity = args ? childrenOfType(args, 'value_argument').length : 0;
        const cls = currentClass();
        const { argTypes, argNames } = valueArgTypes(args);
        result.calls.push({ name: 'constructor', full: 'constructor', line: node.startPosition.row + 1, startIndex: node.startIndex, arity, argTypes, argNames, forClass: cls.name, enclosingClass: cls.name });
        addArityOcc(`constructor/${arity}@${cls.name || 'super'}`, node.startIndex);
        for (const c of namedChildren(node)) {
          if (c.type === 'simple_identifier') continue;
          walk2(c);
        }
        return false;
      }
      case 'postfix_expression':
      case 'prefix_expression': {
        let op = '';
        for (let i = 0; i < node.childCount; i++) {
          const t = node.child(i).type;
          if (['++', '--', '!!', '!', '-', '+'].includes(t)) op = t;
        }
        const operand = namedChildren(node)[0];
        const receiverClass = receiverClassOf(operand);
        if (op === '++') recordOperator('inc', 0, node, receiverClass);
        else if (op === '--') recordOperator('dec', 0, node, receiverClass);
        else if (op === '-') recordOperator('unaryMinus', 0, node, receiverClass);
        else if (op === '+') recordOperator('unaryPlus', 0, node, receiverClass);
        else if (op === '!') recordOperator('not', 0, node, receiverClass);
        for (const c of namedChildren(node)) walk2(c);
        return false;
      }
      default: {
        const ops = BINARY_OPERATORS[node.type];
        if (ops) {
          let op = '';
          for (let i = 0; i < node.childCount; i++) {
            const t = node.child(i).type;
            if (ops[t]) op = t;
          }
          if (op) recordOperator(ops[op], 1, node, receiverClassOf(namedChildren(node)[0]));
        }
        return true;
      }
    }
  }

  function walk2(node) {
    const isClass = CLASS_NODE_TYPES.has(node.type);
    let pushedClass = false;
    if (isClass) {
      const nameNode = firstChildOfType(node, 'type_identifier');
      const mods = modifiersOf(node, src);
      let name = nameNode ? identName(nameNode, src) : null;
      let jvmSegment = name;
      if (node.type === 'companion_object') {
        // Companion members resolve in the outer class's scope.
        name = currentClass().name;
        jvmSegment = jvmSegment || 'Companion';
      }
      classStack.push({ name, jvmSegment, annotations: mods.annotations, node, kind: classKindOf(node), dataClass: mods.data });
      pushedClass = true;
    }
    let pushedScope = false;
    if (SCOPE_NODE_TYPES.has(node.type) && scopesByStart.has(node.startIndex)) {
      scopeStack.push(scopesByStart.get(node.startIndex));
      pushedScope = true;
    }
    let pushedAccessor = false;
    if (node.type === 'getter' || node.type === 'setter') {
      accessorStack.push({ propertyName: propertyNameForAccessor(node) });
      pushedAccessor = true;
    }
    let pushedReceiver = false;
    if (node.type === 'function_declaration' || node.type === 'property_declaration') {
      const rt = receiverTypeOf(node, src);
      if (rt) { receiverContextStack.push(rt); pushedReceiver = true; }
    } else if (node.type === 'lambda_literal') {
      // A scope-function lambda adds its receiver as another
      // implicit receiver for its body (batch 128).
      const rt = lambdaReceiverContext(node);
      if (rt) { receiverContextStack.push(rt); pushedReceiver = true; }
    }
    const isAnon = node.type === 'object_literal';
    if (isAnon) anonDepth++;
    const recurse = handleNode(node);
    if (recurse) {
      for (const c of namedChildren(node)) walk2(c);
    }
    if (isAnon) anonDepth--;
    if (pushedReceiver) receiverContextStack.pop();
    if (pushedAccessor) accessorStack.pop();
    if (pushedScope) scopeStack.pop();
    if (pushedClass) classStack.pop();
  }
  walk2(root);

  // --- pass 3: unreachable code (statements after return/throw/break/continue) ---
  walk(root, (node) => {
    if (node.type === 'statements') {
      let terminated = false;
      for (const stmt of namedChildren(node)) {
        if (terminated) {
          const t = text(stmt, src).trim();
          if (t) {
            result.unreachable.push({ range: rangeOf(stmt), line: stmt.startPosition.row + 1, reason: 'code after return/throw/break/continue', snippet: t.slice(0, 120) });
          }
        }
        if (stmt.type === 'jump_expression') {
          for (let i = 0; i < stmt.childCount; i++) {
            const t = stmt.child(i).type;
            if (t === 'return' || t === 'throw' || t === 'break' || t === 'break@' || t === 'continue' || t === 'continue@') terminated = true;
          }
        }
      }
    }
    if (node.type === 'if_expression') {
      const cond = childByField(node, 'condition');
      if (cond && cond.type === 'boolean_literal' && text(cond, src) === 'false') {
        result.unreachable.push({ range: rangeOf(node), line: node.startPosition.row + 1, reason: 'if (false) branch is never taken', snippet: text(node, src).slice(0, 120) });
      }
    }
  });

  // Implicit @MethodSource providers: resolve the (class, name)
  // triples recorded in pass 1 to the provider definitions.
  const implicitMethodSourceDefs = new Set();
  for (const t of implicitMethodSourceTests) {
    if (!t.className) continue;
    for (const d of result.definitions) {
      if (d !== t.testDef && d.kind === 'method' && d.name === t.name && d.className === t.className) {
        implicitMethodSourceDefs.add(d);
      }
    }
  }

  // Per-definition string mentions (same file), own-body excluded —
  // mirrors parse-java.js batch 46.
  const allStrings = result.strings.join('\n');
  const stringMention = (name, def) => {
    const re = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
    if (!re.test(allStrings)) return false;
    const ranges = result.stringRanges;
    if (!Array.isArray(ranges) || ranges.length !== result.strings.length) return true;
    for (let i = 0; i < result.strings.length; i++) {
      const span = ranges[i];
      if (def && def.range && span.startIndex >= def.range.startIndex && span.endIndex <= def.range.endIndex) continue;
      if (re.test(result.strings[i])) return true;
    }
    return false;
  };
  const externalDeclNames = new Set(result.definitions.filter((d) => d.external).map((d) => d.name));
  for (const d of result.definitions) {
    d.externalRefInit = Boolean(d.kind === 'variable' && !d.local && d.initRefName && externalDeclNames.has(d.initRefName));
    d.stringMention = (d.kind === 'method' || d.kind === 'variable' || d.kind === 'function') ? stringMention(d.name, d) : false;
    d.javadocMention = (d.kind === 'method' || d.kind === 'variable' || d.kind === 'function') ? kdocMembers.has(d.name) : false;
    d.implicitMethodSource = implicitMethodSourceDefs.has(d);
    d.reflectiveLookup = (d.kind === 'method' || d.kind === 'variable' || d.kind === 'function')
      ? reflectiveLookupClasses.has(d.className || '') : false;
    d.writeCount = (d._writeCount || 0) + (writeCounts.get(d.name) || 0);
    d.readCount = d._readCount || 0;
    delete d._readCount;
    delete d._writeCount;
    delete d._params;
  }

  // --- pass 4: per-definition reference scopes (same-file cascade) ---
  // Mirrors parse-java.js pass 4, plus accessor scopes: occurrences
  // inside a getter/setter body belong to the property definition,
  // so a getter reading `field` never makes its own property live,
  // while initializer occurrences still belong to the enclosing
  // class / top level (they run at construction).
  for (const c of result.calls) {
    occurrences.push({ name: c.name, startIndex: c.startIndex !== undefined ? c.startIndex : -1 });
  }
  const scopeEntries = [];
  for (const d of result.definitions) {
    if (d.kind !== 'variable') scopeEntries.push({ def: d, startIndex: d.range.startIndex, endIndex: d.range.endIndex });
  }
  // Local-function host chain (batch 129): a local function
  // compiles to a synthetic method named `<host>$<name>` in the
  // enclosing class (measured: `hostLive$localHelper`), so
  // coverage identity needs the enclosing function names,
  // outermost first. Containment is by range, like the scope
  // attribution below.
  const functionDefs = result.definitions.filter((d) => d.kind === 'function' || d.kind === 'method');
  for (const d of functionDefs) {
    if (!d.local) continue;
    const hosts = functionDefs
      .filter((h) => h !== d && h.range.startIndex <= d.range.startIndex && h.range.endIndex >= d.range.endIndex)
      .sort((a, b) => (b.range.endIndex - b.range.startIndex) - (a.range.endIndex - a.range.startIndex));
    if (hosts.length) d.hostName = hosts.map((h) => h.name).join('$');
  }
  for (const s of accessorScopes) scopeEntries.push(s);
  scopeEntries.sort((a, b) => a.startIndex - b.startIndex);
  const usesByDef = new Map();
  const arityByDef = new Map();
  const arityScopedByDef = new Map();
  const bareUsesByDef = new Map();
  const topLevelUses = new Set();
  const topLevelUsesArity = new Set();
  const topLevelUsesArityScoped = new Set();
  const topLevelBareUses = new Set();
  // Sweep attribution (attribute.js, batch 137): amortized O(1)
  // per occurrence when scope ranges nest; the linear scan below
  // remains the fallback when they do not.
  const bestByStart = innermostByStart(
    scopeEntries.map((e) => ({ startIndex: e.startIndex, endIndex: e.endIndex, ref: e })),
    [...occurrences, ...arityOccurrences, ...bareOccurrences].map((o) => o.startIndex),
  );
  const attributeInto = (map, top, startIndex, name) => {
    if (startIndex < 0) { top.add(name); return; }
    let best = null;
    if (bestByStart) {
      best = bestByStart.get(startIndex) || null;
    } else {
      for (const e of scopeEntries) {
        if (e.startIndex > startIndex) break;
        if (startIndex < e.endIndex) {
          if (!best || (e.endIndex - e.startIndex) < (best.endIndex - best.startIndex)) best = e;
        }
      }
    }
    if (best) {
      if (!map.has(best.def)) map.set(best.def, new Set());
      map.get(best.def).add(name);
    } else top.add(name);
  };
  for (const occ of occurrences) attributeInto(usesByDef, topLevelUses, occ.startIndex, occ.name);
  for (const occ of arityOccurrences) {
    attributeInto(arityByDef, topLevelUsesArity, occ.startIndex, occ.key);
    attributeInto(arityScopedByDef, topLevelUsesArityScoped, occ.startIndex, occ.scoped);
  }
  for (const occ of bareOccurrences) attributeInto(bareUsesByDef, topLevelBareUses, occ.startIndex, occ.name);
  for (const d of result.definitions) {
    d.uses = [...(usesByDef.get(d) || [])].sort();
    d.usesArity = [...(arityByDef.get(d) || [])].sort();
    d.usesArityScoped = [...(arityScopedByDef.get(d) || [])].sort();
    d.bareUses = [...(bareUsesByDef.get(d) || [])].sort();
  }
  result.topLevelUses = [...topLevelUses].sort();
  result.topLevelUsesArity = [...topLevelUsesArity].sort();
  result.topLevelUsesArityScoped = [...topLevelUsesArityScoped].sort();
  result.bareReferences = [...bareReferences].sort();
  result.topLevelBareUses = [...topLevelBareUses].sort();

  // De-duplicate definitions (a node visited twice via two paths).
  const seen = new Set();
  result.definitions = result.definitions.filter((d) => {
    const k = `${d.name}:${d.range.startIndex}:${d.range.endIndex}:${d.kind}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  return result;
}

module.exports = { parseKotlin, KOTLIN_FRAMEWORK_CLASS_ANNOTATIONS, hasSyntaxErrors };
