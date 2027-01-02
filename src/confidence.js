'use strict';

/**
 * Confidence + evidence engine.
 *
 * Grades: SAFE (provable — delete it), REVIEW (human eye needed),
 * KEEP (never flag). Default output shows SAFE + REVIEW, hides KEEP.
 *
 * Rules, in order:
 *  - Entry points, tests, stories, config, migrations, framework magic,
 *    dunder / protocol methods, decorated handlers: KEEP.
 *  - Dynamic imports / reflection nearby: never SAFE.
 *  - Public API of a published library: REVIEW at best, never SAFE.
 *  - Same-file use: alive — a symbol called in its own file is never flagged.
 *  - String reference anywhere else: REVIEW, never SAFE — unless
 *    the definition is one no string can reach (a nested local, or
 *    an unexported top-level definition in a JS/TS module): a
 *    string in another file cannot reference a local binding.
 *  - Everything else with 0 importers / 0 callers / 0 string refs: SAFE.
 */

const fs = require('fs');
const path = require('path');
const { depMentionRegExp } = require('./graph');
const { coverageForSymbol, coverageForSymbolBody, coverageForFunction, coverageForProperty, coverageCorroboratesDead } = require('./coverage');
const { isManualScriptPath, toPosix } = require('./discover');
const { FRAMEWORK_CLASS_ANNOTATIONS } = require('./parse-java');
const { KOTLIN_FRAMEWORK_CLASS_ANNOTATIONS } = require('./parse-kotlin');
const { loadFrameworks, buildPackageSignalIndex, activePacksForFile, frameworkKeepFile, frameworkKeepSymbol, frameworkEntryKindKeep, frameworkKeepsDependency, frameworkAppObject, frameworkAppObjectReason, collectFrameworkClassAnnotations } = require('./rules/frameworks');
const { isJavaSerializationCallback } = require('./rules/java-policy');

/**
 * Coverage demotion reason for one definition, or null when coverage
 * does not show it executed. When the coverage report names this
 * exact function (lcov FN:/FNDA: or Cobertura <method>), its hit
 * count is authoritative: it demotes a one-line definition the
 * body-line check cannot see, and it stops a nested definition or
 * decorator sharing the line range from demoting the outer
 * definition. Without a function record, the body-line check applies
 * as before. Coverage can only demote SAFE to REVIEW, never promote.
 * Fields have no function record, so their call site keeps the
 * body-line check inline instead of using this helper.
 */
/**
 * JVM coverage identity hints for one definition (batch 129,
 * measured on real Kover + JaCoCo reports from compiled
 * Kotlin): the descriptor shapes and name variants a coverage
 * record for this definition can carry. A Kotlin suspend
 * function's descriptor adds a trailing Continuation
 * parameter, an extension's adds the receiver first, and
 * Kover merges a member function's `$default` synthetic into
 * a record whose descriptor leads with the enclosing class —
 * each shifts the descriptor arity away from the declared
 * arity, so (name, declared arity) identity missed every
 * one-line member of those shapes and graded executed members
 * SAFE at 100% coverage. Descriptor parameter shapes
 * (normalized simple type names) separate same-arity
 * overloads; the enclosing JVM class separates same-named
 * members of two classes in one file. Java definitions get
 * the shape + class hints only (Java has no mangling, no
 * receiver or Continuation parameters). Returns undefined for
 * non-JVM definitions, which keep the plain (name, arity)
 * identity.
 */
const KOTLIN_TYPE_NORMALIZED = {
  Int: 'int', Long: 'long', Boolean: 'boolean', Double: 'double',
  Float: 'float', Byte: 'byte', Short: 'short', Char: 'char',
  Unit: 'void', Any: 'Object', Nothing: 'Void',
  IntArray: 'int[]', LongArray: 'long[]', BooleanArray: 'boolean[]',
  DoubleArray: 'double[]', FloatArray: 'float[]', ByteArray: 'byte[]',
  ShortArray: 'short[]', CharArray: 'char[]',
};

function normalizedKotlinType(t) {
  if (!t) return null;
  if (KOTLIN_TYPE_NORMALIZED[t]) return KOTLIN_TYPE_NORMALIZED[t];
  // Array<T> erases to an array of its element type, which the
  // simple name does not carry — no trustworthy shape.
  if (t === 'Array') return null;
  // A type parameter erases to Object.
  if (/^[A-Z]$/.test(t)) return 'Object';
  return t;
}

function kotlinAccessorNames(def) {
  const name = def.name;
  if (!name) return null;
  const cap = name.charAt(0).toUpperCase() + name.slice(1);
  if (def.typeName === 'Boolean' && /^is[A-Z]/.test(name)) {
    return [name, `set${name.slice(2)}`];
  }
  return [`get${cap}`, `set${cap}`];
}

function jvmCoverageHints(def, parsed) {
  if (!parsed || (parsed.language !== 'kotlin' && parsed.language !== 'java')) return undefined;
  const isKotlin = parsed.language === 'kotlin';
  const hints = {};
  if (isKotlin) {
    // Only internal members compile to module-mangled names;
    // gating on visibility keeps a local function's synthetic
    // record (`hostLive$localHelper`) from matching its host.
    hints.mangled = def.visibility === 'internal';
    if (def.jvmClassName) hints.className = def.jvmClassName;
    if (def.hostName) hints.hostName = def.hostName;
    if (def.kind === 'variable' && !def.local) {
      const names = kotlinAccessorNames(def);
      if (names) hints.propertyNames = names;
    }
  } else if (def.className) {
    hints.className = def.className;
  }
  if ((def.kind === 'method' || def.kind === 'function') && Array.isArray(def.paramTypes)) {
    const rawTypes = def.paramTypes.map((p) => p.type);
    let shapes = null;
    if (rawTypes.every(Boolean)) {
      const normalized = isKotlin
        ? rawTypes.map(normalizedKotlinType)
        : rawTypes.map((t) => (/^[A-Z]$/.test(t) ? 'Object' : t));
      if (normalized.every(Boolean)) {
        if (def.varargs && normalized.length > 0) {
          normalized[normalized.length - 1] += '[]';
        }
        if (isKotlin) {
          const receiver = def.receiverType ? normalizedKotlinType(def.receiverType) : null;
          if (!def.receiverType || receiver) {
            const base = [...(receiver ? [receiver] : []), ...normalized, ...(def.suspend ? ['Continuation'] : [])];
            shapes = [base];
            const memberWithDefaults = !def.local && def.className
              && def.minArity !== undefined && def.minArity < def.arity && def.jvmClassName;
            if (memberWithDefaults) shapes.push([def.jvmClassName, ...base]);
          }
        } else {
          shapes = [normalized];
          // A type parameter's raw name as an alternate shape:
          // a same-named real class erases to itself, not Object.
          if (rawTypes.some((t) => /^[A-Z]$/.test(t))) {
            const raw = rawTypes.map((t, i) => (def.varargs && i === rawTypes.length - 1 ? `${t}[]` : t));
            shapes.push(raw);
          }
        }
      }
    }
    if (shapes) {
      hints.paramShapes = shapes;
      hints.arities = [...new Set(shapes.map((s) => s.length))];
    } else if (def.arity !== undefined && def.arity !== null) {
      const expected = def.arity
        + (isKotlin && def.suspend ? 1 : 0)
        + (isKotlin && def.receiverType ? 1 : 0);
      hints.arities = [expected];
      if (isKotlin && !def.local && def.className
        && def.minArity !== undefined && def.minArity < def.arity) {
        hints.arities.push(expected + 1);
      }
    }
  }
  return hints;
}

function coverageDemotionReason(coverage, file, def, parsed) {
  if (!coverage) return null;
  const fnCov = coverageForFunction(coverage, file, def.name, def.startLine, def.endLine, def.arity, jvmCoverageHints(def, parsed));
  if (fnCov) {
    return fnCov.hits > 0
      ? `0 static callers, but coverage records show this function was executed (${fnCov.hits} hit${fnCov.hits === 1 ? '' : 's'}) — something executes it, likely dynamically or via a framework`
      : null;
  }
  const bodyCov = coverageForSymbolBody(coverage, file, def.startLine, def.endLine);
  if (bodyCov && bodyCov.pct > 0) {
    return `0 static callers, but ${bodyCov.pct}% of its body lines are covered by tests — something executes it, likely dynamically or via a framework`;
  }
  return null;
}

// Attach 0%-coverage corroboration to a SAFE finding: the evidence
// flag `coverageCorroborated: true` plus a reason suffix, so the
// second "nobody runs this" observation is visible in text output,
// the map, SARIF and MCP, and machine-readable in JSON. Evidence
// only — the grade never changes, and a finding without the flag is
// no weaker for it (stale or partial coverage can show 0% for live
// code). `corroborated` is the boolean for this finding kind;
// `suffix` is its reason text. Used inside gradeFindings, next to
// withCascade.
const withCorroboration = (finding, corroborated, suffix) => {
  if (!corroborated) return finding;
  finding.evidence = { ...finding.evidence, coverageCorroborated: true };
  finding.reason = `${finding.reason}${suffix}`;
  return finding;
};
const CORROBORATED_SYMBOL_SUFFIX = ' — coverage corroborates: 0% of its body ran in the covered runs';
const CORROBORATED_FILE_SUFFIX = ' — coverage corroborates: 0% of its lines ran in the covered runs';

// `.e2e-spec.` is the NestJS / vitest end-to-end marker (each sample
// runs `e2e/**/*.e2e-spec.ts` via its own vitest.config.e2e.mts): a
// test entry point like `.spec.` / `.test.`, never a dead file.
const TEST_FILE = /(\.test\.|\.spec\.|\.test-d\.|\.e2e-spec\.|_test\.py$|test_[^/]+\.py$|conftest\.py$|(^|\/)test\.(?:[jt]sx?|mts|cts)$|Test\.java$|Tests?\.kt$)/;
// A file literally named test.ts / test.tsx (date-fns) holds type-test
// functions whose bodies ARE the assertions — the declarations are the
// test, so the file is test code: KEEP at most, never SAFE.
// Files under a tests/ / test/ / __tests__/ directory are test code even
// when their names do not match TEST_FILE (axios `tests/module/...`
// type-test helpers, umami `src/test/test-utils.tsx`): KEEP at most,
// never SAFE. Their declarations ARE the test.
const TEST_DIR = /(^|\/)(tests?|test|__tests__)\//;
// Batch 92: the variant-after alternative (`vitest.config.coverage.ts`)
// must stay in step with ENTRY_PATTERNS in discover.js — the entry
// pattern keeps the file, this keeps its symbols; either alone splits
// file vs symbol grading (the batch-56 lesson).
const CONFIG_FILE = /(\.config\.(?:[jt]s|mts|cts|mjs|cjs)|\.config\.[A-Za-z0-9_-]+\.(?:[jt]sx?|mts|cts|mjs|cjs)$|webpack\.config|vite\.config|jest\.config|babel\.config|tailwind\.config|(^|\/)vercel\.(?:ts|mts|js|mjs|cjs)$|(^|\/)(?:\.(?:lintstagedrc|huskyrc)|\.?(?:simple-git-hooks|nano-staged))\.(?:js|cjs|mjs)$|(^|\/)\.storybook\/(?:main|preview|manager)\.(?:[jt]sx?|mts|cts|mjs|cjs)$|(^|\/)knexfile\.(?:js|cjs|mjs|ts|mts|cts)$|(^|\/)ormconfig\.(?:js|cjs|mjs|ts|mts|cts)$|(^|\/)codegen\.(?:js|cjs|mjs|ts|mts|cts)$|(^|\/)\.(?:eslintrc|babelrc|prettierrc|stylelintrc|postcssrc|releaserc|commitlintrc)\.(?:js|cjs|mjs|ts|mts|cts)$|\.d\.ts$)/;

// A function's own local that the file-level keep does NOT cover
// (batch 81, Skylos 5.11.0 folder roles: a test runner, a framework,
// or an operator never reads a function's own locals — only the
// function itself is resolved by them). A local variable is only
// readable inside its function, so it grades on its own reads. An
// undecorated nested function has no registration path without a
// reference, so it grades normally too. A nested function WITH a
// decorator stays covered: the decorator may register it (Flask
// `@app.teardown_appcontext`, Click `@cli.command`, pytest-benchmark
// `@benchmark` — all live through the decorator, and the framework
// packs do not list every such decorator). Nested classes and methods
// stay covered as well: their registration shapes are unmeasured.
function localGradesNormally(def) {
  if (!def.local) return false;
  if (def.kind === 'variable') return true;
  if (def.kind === 'function' && !(def.decorators && def.decorators.length)) return true;
  return false;
}

// An author-marked intentional unused name (batch 81): the author
// knows the name is unused and wrote it anyway — a keep-alive
// reference (`_rast = gdal.GDALRaster(...)  # noqa: F841`, the raster
// must stay alive or GDAL deletes it), a value stripped from a rest
// object, a test-only name. The marker sits on the definition's own
// line or the line above: Python `# noqa` (bare, or with F841 in its
// code list), JS/TS `eslint-disable` (bare, or with no-unused-vars) /
// `@ts-ignore` / `@ts-expect-error`, Java `@SuppressWarnings` (with
// "unused"). Returns the marker text for the reason, or null.
function suppressionMarker(lines, def, declarationOnly) {
  if (!lines || !def.startLine) return null;
  // The def's own lines first: a Java local's range INCLUDES its
  // annotations, so @SuppressWarnings sits inside the range (below
  // the first annotation line), not above it. Then the lines above
  // that belong to the declaration's prefix: annotations and
  // directive comments. A Java @SuppressWarnings may sit two lines
  // up, behind another annotation (`@Testable` then
  // `@SuppressWarnings("unused")` — the junit5 `var var = "var"`
  // shape, whose def range starts at the declaration, not the
  // annotations). The walk stops at the first line that is not
  // blank, an annotation, or a comment, so a marker for a
  // different declaration cannot leak in. declarationOnly (JVM
  // members) limits the own-lines scan to the declaration's first
  // lines: a method's range spans its body, and a marker on a
  // local inside the body must not demote the method itself.
  const near = [];
  const scanEnd = declarationOnly
    ? Math.min(def.endLine || def.startLine, def.startLine + 3)
    : (def.endLine || def.startLine);
  for (let i = def.startLine - 1; i < Math.min(lines.length, scanEnd); i++) {
    near.push(lines[i]);
    // Declaration-only scan stops at the body: a marker annotation
    // sits on the declaration's own lines, never after the opening
    // brace (a marker on a local inside the body belongs to the
    // local, not to this definition).
    if (declarationOnly && lines[i].includes('{')) break;
  }
  for (let i = def.startLine - 2; i >= Math.max(0, def.startLine - 5); i--) {
    const line = lines[i];
    if (!line) break;
    const t = line.trim();
    if (t === '' || t.startsWith('@') || t.startsWith('//') || t.startsWith('#') || t.startsWith('/*') || t.startsWith('*')) {
      near.push(line);
    } else break;
  }
  for (const line of near.filter(Boolean)) {
    // A real marker is a trailing comment: the marker (with optional
    // codes) reaches the end of the line. The end anchor matters —
    // a prose comment that merely MENTIONS the marker (e.g. "# noqa
    // — only the string guard...") must not match.
    const noqa = /#\s*noqa(?::\s*([A-Za-z0-9, ]+))?\s*$/i.exec(line);
    if (noqa && (!noqa[1] || noqa[1].split(',').map((c) => c.trim().toUpperCase()).includes('F841'))) return '# noqa';
    const eslint = /eslint-disable(?:-next-line|-line)?(?:\s+([a-z0-9/,\s-]+?))?\s*(?:\*\/)?\s*$/.exec(line);
    if (eslint && (!eslint[1] || /no-unused-vars/.test(eslint[1]))) return 'eslint-disable';
    if (/\/\/\s*@ts-(?:ignore|expect-error)\s*$/.test(line)) return '@ts-ignore';
    if (/@SuppressWarnings\b/.test(line) && /unused/i.test(line)) return '@SuppressWarnings("unused")';
    // Kotlin's spelling of the same author marker (batch 126):
    // `@Suppress("unused")` on the declaration or its prefix lines.
    if (/@Suppress\b/.test(line) && /"unused"/i.test(line)) return '@Suppress("unused")';
  }
  return null;
}

// True when a local's name appears as a quoted string (exact, or as
// the last dotted segment) on a line outside the definition's own
// lines (batch 81): a string forward reference (`Union[..., 'JSONObj',
// ...]` resolves JSONObj by name at runtime), which the bare-name
// reference set cannot see. Only names of 3+ characters: a 1–2
// character name in a string is noise. REVIEW, never SAFE.
function sameFileStringUse(lines, def) {
  if (!lines || !def.local || !def.name || def.name.length < 3) return false;
  const name = def.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`["'](?:[\\w.]*\\.)?${name}["']`);
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    if (lineNo >= def.startLine && lineNo <= def.endLine) continue;
    if (re.test(lines[i])) return true;
  }
  return false;
}

// True when a string in another file cannot reference this
// definition at all, so a cross-file string mention of its name
// must not demote it to REVIEW. A nested local (JS/TS or Python)
// is scoped to its enclosing function: no other file can name it,
// and a common local name (`unit`, `shareId`) matching a string
// elsewhere is a coincidence, not a reference. An unexported,
// undecorated top-level definition in a JS/TS module file is
// module-private the same way: another file can only reach the
// module's exports, so a config or sibling naming the helper in a
// string resolves to nothing. Everything a string CAN reach keeps
// the demotion: exported symbols (a dynamic-import namespace can
// be indexed by name), methods and class members (dynamic
// dispatch by name), classic-script top-level declarations (page
// globals, reachable as window[name] — a file with no module
// syntax), Python module-level names (getattr on the module,
// underscore-private included), JVM members (reflection reaches
// even private members by name; that branch never consults this),
// and decorated definitions (a decorator may register the
// definition under a string token). A same-file string mention
// of a local keeps its own demotion above: it can be an eval or
// a forward reference in the scope that owns the binding.
function stringCannotReach(parsed, def) {
  if (!parsed || !def || def.exported || def.isDefault) return false;
  if (def.kind === 'method' || def.className) return false;
  if (def.decorators && def.decorators.length) return false;
  if (def.local) return parsed.language === 'js' || parsed.language === 'py';
  return parsed.language === 'js' && Boolean(parsed.hasModuleSyntax);
}

function gradeFindings(ctx) {
  const { root, discovery, graph, git, coverage, isLibrary } = ctx;
  // Framework packs with a `requires` field only apply when the
  // file's nearest package shows the framework (batch 55, per-package
  // scoping of the batch-54 gate): next.json's `app/` / `pages/`
  // entry patterns hid dead code in FastAPI/Flask repos, and the
  // repo-wide batch-54 fix still hid it in any plain package that
  // shared a monorepo with a Next.js app. The packs for a file are
  // resolved once per file and memoized, so every grading path (file,
  // symbol, decorator, app object, seeding) sees the same per-file
  // active set. prove.js re-grades in a worktree through this same
  // function, so it gets the same scoping. The parse cache is
  // unaffected: it stores parses only, and grading is recomputed
  // fresh every run.
  const { packs: allPacks } = ctx;
  const packIndex = buildPackageSignalIndex(allPacks, discovery);
  const packsByFile = new Map(); // abs file -> filtered packs array
  const packsForFile = (abs) => {
    let p = packsByFile.get(abs);
    if (!p) {
      p = activePacksForFile(allPacks, discovery, abs, packIndex);
      packsByFile.set(abs, p);
    }
    return p;
  };
  // Distinct filtered pack sets are few (one per package); identify
  // each by object identity so the symbol memo below stays small.
  const packSetIds = new Map(); // packs array -> small integer
  const packSetIdFor = (arr) => {
    let id = packSetIds.get(arr);
    if (id === undefined) { id = packSetIds.size; packSetIds.set(arr, id); }
    return id;
  };
  // Framework class stereotypes (pack keepClassAnnotations + the
  // parse-java fallback set), per pack set — a gated pack's class
  // annotations must not leak into a package the pack does not apply
  // to. Only ungated packs declare them today, so the value is the
  // same as the old once-per-scan union; this keeps it correct if a
  // gated pack ever declares one.
  const annSetsByPackSet = new Map(); // packs array -> Set
  const classAnnotationsFor = (arr) => {
    let s = annSetsByPackSet.get(arr);
    if (!s) {
      s = collectFrameworkClassAnnotations(arr, new Set([...FRAMEWORK_CLASS_ANNOTATIONS, ...KOTLIN_FRAMEWORK_CLASS_ANNOTATIONS]));
      annSetsByPackSet.set(arr, s);
    }
    return s;
  };
  const { files, importers, importsByFile, reachable, filesMentioning, filesMentioningDep, filesMentioningFile, symbolUsage, reExportedFiles, reExporters, jvmCredited, jvmCreditedBy } = graph;

  // Java SAFE is OFF by default (batch 9): measured precision on real
  // Java repos is 0.3% (google/gson 0/64, junit-team/junit5 1/589),
  // because the Java call graph has no cross-file resolution and its
  // same-file live roots are empty — so --fix would delete live code.
  // Opt in with ctx.javaSafe (--java-safe on the CLI) only while
  // measuring, until precision is re-measured above 90% and the
  // default is flipped back. Every Java SAFE below goes through
  // javaGrade, so the gate cannot be bypassed by a new call site.
  const javaSafeEnabled = Boolean(ctx.javaSafe);
  const javaGrade = (language, grade) => (language === 'java' && grade === 'SAFE' && !javaSafeEnabled ? 'REVIEW' : grade);
  const JAVA_SAFE_GATE = 'Java SAFE is disabled by default (batch 9: 0.3% precision on real repos) — review before deleting';
  const javaSafeReason = (reason) => (javaSafeEnabled ? reason : `${reason}. ${JAVA_SAFE_GATE}`);
  // Kotlin SAFE is OFF by default for the same reason (batch 126):
  // the parser is new and its precision on real Kotlin repos is not
  // yet measured above the bar Java's gate sets. Opt in with
  // ctx.kotlinSafe (--kotlin-safe) while measuring. Every Kotlin
  // SAFE below goes through jvmGrade, so the gate cannot be
  // bypassed by a new call site.
  const kotlinSafeEnabled = Boolean(ctx.kotlinSafe);
  const KOTLIN_SAFE_GATE = 'Kotlin SAFE is disabled by default (batch 126: new parser, real-repo precision not yet measured) — review before deleting';
  const jvmGrade = (language, grade) => (language === 'kotlin'
    ? (grade === 'SAFE' && !kotlinSafeEnabled ? 'REVIEW' : grade)
    : javaGrade(language, grade));
  const jvmSafeReason = (language, reason) => (language === 'kotlin'
    ? (kotlinSafeEnabled ? reason : `${reason}. ${KOTLIN_SAFE_GATE}`)
    : javaSafeReason(reason));
  // Kotlin internal tier (batch 128): discovery proves which
  // Gradle/Maven modules are completely scanned
  // (discovery.kotlinModules). Grading re-checks two voids
  // discovery cannot know: a module file with parse errors (its
  // calls are unread, so an internal caller could hide there) and
  // a module class doing computed-name reflection (it may invoke
  // any member by a name no string literal carries). Either voids
  // the proof for the whole module — fail-open, never a new SAFE.
  const kotlinModules = (ctx.discovery && ctx.discovery.kotlinModules) || new Map();
  const voidKotlinModules = new Map(); // module dir -> reason
  files.forEach((info, f) => {
    const mod = kotlinModules.get(f);
    if (!mod || !mod.proven || voidKotlinModules.has(mod.module)) return;
    if (info.parseError) {
      voidKotlinModules.set(mod.module, 'a file in the module has parse errors, so its calls cannot be ruled out');
    } else if (info.parsed && (info.parsed.definitions || []).some((d) => d.reflectiveLookup)) {
      voidKotlinModules.set(mod.module, 'a class in the module looks up members by reflection with a computed name, so an internal member may be invoked reflectively');
    }
  });
  const kotlinModuleState = (file) => {
    const mod = kotlinModules.get(file);
    if (!mod) return null;
    const voidReason = voidKotlinModules.get(mod.module);
    return voidReason ? { ...mod, proven: false, reason: voidReason } : mod;
  };
  // Declared JVM test roots (batch 143): discovery computes
  // per-module main/test source roots from the build files
  // (Maven sourceDirectory/testSourceDirectory/<sources>/
  // build-helper, Gradle sourceSets/suites/Android/MPP) and
  // classifies every JVM file under a test root — but no
  // module's main root — as test code. A moved test root
  // (specs/, verification/, a suite's src/functionalCheck)
  // matches no path regex, so without this its helpers grade
  // as main code and the main code only they call cascades
  // REVIEW. The regexes stay as the fail-open fallback: a
  // root only ever adds test classification, and only JVM
  // files are in the set, so JS/Py grading cannot change.
  const sourceRootTestFiles = (ctx.discovery && ctx.discovery.sourceRoots
    && ctx.discovery.sourceRoots.testFiles) || new Set();
  const inTestRoot = (f) => sourceRootTestFiles.has(f);
  // Bare custom source sets (batch 145, step 3): a Gradle
  // set no role reached — not shipped in the artifact,
  // not run by the test runner, compiled on demand. Its
  // files grade main-like (no test KEEP), but its public
  // surface is not downstream-callable API, so it gets
  // no library conduit, and an entry main inside it (a
  // tool launcher) does not turn the module into an
  // entry module and strip the shipped library's
  // conduit. The launcher itself stays a cascade root
  // through its entry main, so what it calls stays live.
  const sourceRootCustomFiles = (ctx.discovery && ctx.discovery.sourceRoots
    && ctx.discovery.sourceRoots.customFiles) || new Set();
  const inCustomRoot = (f) => sourceRootCustomFiles.has(f);
  // Not-compiled JVM files (batch 144): discovery proves
  // which JVM files no declared root compiles (replaced
  // roots, compiler/source-set excludes) when every build
  // system in the module agrees and was completely read.
  // A candidate is only dead when no live code reaches
  // it: javac implicitly compiles a referenced excluded
  // source, so the JVM cascade below decides liveness —
  // candidates seed nothing (no entry main, no framework
  // keep, no library conduit: the build never loads
  // them), and a candidate a live caller reaches is
  // implicitly compiled and grades normally.
  const notCompiled = (ctx.discovery && ctx.discovery.sourceRoots
    && ctx.discovery.sourceRoots.notCompiled) || new Map();

  // Framework-keep memo (batch 34): frameworkKeepSymbol depends only on
  // (name, decorators, receivers, class context) — rel is unused — but it
  // was called once per definition per fixpoint round, re-looping every
  // pack's keepDecorators each time (100k calls on django). One entry
  // per distinct (pack set, name, decorators, receivers) tuple per scan;
  // the pack set is part of the key since batch 55 (the same symbol in
  // two packages can see different packs). Callers only read the
  // returned array (length / [0]), never mutate it.
  const fwSymMemo = new Map();
  const fwSymCached = (file, rel, name, decorators, receivers, def, language) => {
    const context = def ? { kind: def.kind, language, classDecorators: def.classDecorators, classImplements: def.classImplements } : null;
    const key = JSON.stringify([packSetIdFor(packsForFile(file)), name || '', decorators || [], receivers || {}, context]);
    let reasons = fwSymMemo.get(key);
    if (!reasons) {
      reasons = frameworkKeepSymbol(rel, name, decorators, packsForFile(file), receivers, context);
      fwSymMemo.set(key, reasons);
    }
    return reasons;
  };

  const findingsById = new Map();
  // Definitions already graded SAFE in this scan (batch 132, the
  // def-level cross-file cascade): a cascade target may grade SAFE
  // only when every definition that uses it is itself proven dead,
  // so the SAFE set is tracked as findings land and the fixpoint
  // below repeats while it grows. Keyed by (rel file, rangeStart),
  // the pair every symbol finding carries.
  const provenDeadDefs = new Set();
  const defByRelRange = new Map();
  for (const [, info] of files) {
    if (!info.parsed) continue;
    for (const d of info.parsed.definitions || []) {
      if (d.range) defByRelRange.set(`${info.rel}\0${d.range.startIndex}`, d);
    }
  }
  const add = (f) => {
    // The base id is category:file:symbol:startLine — but two distinct
    // findings can share it (two unreachable statements, two dead
    // imports of the same name, or two definitions of the same name on
    // one line), and the second was silently dropped (batch 27). A
    // finding that carries rangeStart (its source offset) is
    // disambiguated by it, but only on collision, so every existing id
    // stays unchanged: a re-grade of the same finding in a later
    // cascade pass has the same rangeStart and still dedupes under the
    // same id, while a genuinely distinct same-line sibling gets
    // `base#rangeStart` and is kept. The suffix applies whenever the
    // rangeStart differs — same-line siblings can also differ in
    // GRADE (coverage demotes one arrow-function body to REVIEW while
    // its one-line sibling stays SAFE), and suffixing only on
    // same-grade collisions dropped the SAFE one.
    const baseId = `${f.category}:${f.file}:${f.symbol || ''}:${f.startLine || 0}`;
    let id = baseId;
    if (f.rangeStart !== undefined) {
      const suffixed = `${baseId}#${f.rangeStart}`;
      if (findingsById.has(suffixed)) {
        id = suffixed;
      } else if (findingsById.has(baseId)) {
        const prev = findingsById.get(baseId);
        if (prev.rangeStart !== f.rangeStart) id = suffixed;
      }
    }
    f.id = id;
    const prev = findingsById.get(id);
    // A finding re-graded in a later cascade pass keeps its FIRST
    // evidence (and grade): re-stamping it would overwrite an
    // iteration-1 finding with iteration-3 cascade metadata. The one
    // exception is a grade change (REVIEW -> SAFE in a later pass),
    // which is a new verdict and must replace the old one.
    if (prev && prev.grade === f.grade) {
      // Liveness-dependent evidence still goes stale under the
      // first-evidence rule: a string referrer that died in a later
      // cascade pass must stop being cited as live (batch 27: a REVIEW
      // file kept citing dead l.js in stringRefs). The reason and
      // grade stay from the first finding; only the live referrer list
      // is refreshed. (importers/callers in evidence are 0 by
      // construction for every finding that reaches here, so
      // stringRefs is the only field that can go stale.)
      if (prev.evidence && f.evidence && Array.isArray(f.evidence.stringRefs)) {
        prev.evidence.stringRefs = f.evidence.stringRefs;
      }
      // The cascade REVIEW cap can lift in a later pass while the
      // grade stays REVIEW on another ceiling (an exported symbol
      // whose only caller proves SAFE, but which is public API):
      // the first reason then claims a caller is itself only
      // REVIEW when that caller now grades SAFE. Proven-dead only
      // grows, so the cap only ever lifts — refresh the reason
      // (and its cascade trail) when it does.
      if (prev.reason && prev.reason.includes('a caller is itself only REVIEW')
        && f.reason && f.reason.startsWith('only used by')
        && !f.reason.includes('a caller is itself only REVIEW')) {
        prev.reason = f.reason;
        if (prev.evidence && f.evidence && f.evidence.cascade) {
          prev.evidence.cascade = f.evidence.cascade;
        }
      }
      return prev;
    }
    findingsById.set(id, f);
    if (f.grade === 'SAFE' && f.rangeStart !== undefined
      && (f.category === 'function' || f.category === 'class' || f.category === 'variable' || f.category === 'type' || f.category === 'method')) {
      const d = defByRelRange.get(`${f.file}\0${f.rangeStart}`);
      if (d) provenDeadDefs.add(d);
    }
    return f;
  };

  // ---- Relative paths + coverage, computed once per scan ----
  // The evidence builder below calls path.relative once per string
  // referrer per finding, and coverage.get(path.resolve(file)) once
  // per file per fixpoint iteration. The warm-run profile (batch 29)
  // put path.relative / resolve / normalizeString at ~23% of warm
  // CPU on fastapi, most of it inside grading. Every referrer comes
  // from the graph or discovery file sets, so a lookup covers them
  // all; the fallback keeps paths from anywhere else correct.
  // Coverage keys are resolved absolute paths and the file keys here
  // are already absolute, so one resolution per file per scan is
  // enough — the map is built once, not once per iteration.
  const relByFile = new Map();
  for (const [abs, info] of files) if (info.rel) relByFile.set(abs, info.rel);
  for (const f of discovery.textFiles || []) {
    if (!relByFile.has(f)) relByFile.set(f, toPosix(path.relative(root, f)));
  }
  const relOf = (f) => relByFile.get(f) || path.relative(root, f);
  const covByFile = new Map();
  if (coverage) {
    for (const [file] of files) covByFile.set(file, coverage.get(path.resolve(file)) || null);
  }
  const covOf = (f) => (coverage ? covByFile.get(f) || null : null);

  // ---- FP-6 cross-file class-attribute indexes (built once) ----
  // Frameworks consume class attributes via attribute lookup, not via
  // a code reference to the defining file — so the import graph alone
  // cannot see the use. Two narrow, binding-aware signals recover it:
  //  (R1) the override family: the attribute overrides one defined on
  //  an ancestor class, or a subclass overrides it. The override
  //  proves the attribute is part of the inherited interface.
  //  (R2) the attribute name is read as `obj.<name>` / `self.<name>`
  //  in another file. Only attribute syntax counts, and only to
  //  REVIEW: the same name can exist on an unrelated object.
  // Both signals are computed from the parsers' class inventories
  // (parse-py `classes`, per-definition `className`) and import edges
  // — no bare-name matching across files, no "all class attributes
  // are KEEP" widening. Files without a class inventory (JS/TS) simply
  // yield no matches: fail-open, never a new SAFE.
  const attrReaders = new Map(); // attr name -> Set<abs file> reading it as obj.name
  const classesByFile = new Map(); // abs file -> Map<className, {name, bases, file}>
  const classAttrs = new Map(); // "file\0class" -> Set<attr name defined in that class>
  // Whether any parsed definition is a class-body variable: the Sphinx
  // documented-attribute scan below is only consulted for those, so a
  // repo without one (or without any class attributes at all) skips
  // reading every .txt/.md file (batch 34).
  let hasClassAttrVar = false;
  for (const [gfile, ginfo] of graph.files) {
    if (!ginfo.parsed) continue;
    for (const n of ginfo.parsed.attributeRefs || []) {
      if (!attrReaders.has(n)) attrReaders.set(n, new Set());
      attrReaders.get(n).add(gfile);
    }
    const byName = new Map();
    for (const c of ginfo.parsed.classes || []) byName.set(c.name, { name: c.name, bases: c.bases || [], file: gfile });
    if (byName.size > 0) classesByFile.set(gfile, byName);
    for (const d of ginfo.parsed.definitions || []) {
      // A @property method (or a nested class) with the same name
      // overrides the base attribute too: Django's PostgreSQL backend
      // defines prohibits_null_characters_in_text_exception as a
      // @cached_property method over the base class's plain attribute,
      // and the override is real even though the kinds differ.
      if (!d.className || (d.kind !== 'variable' && d.kind !== 'method' && d.kind !== 'class')) continue;
      if (d.kind === 'variable') hasClassAttrVar = true;
      const key = `${gfile}\0${d.className}`;
      if (!classAttrs.has(key)) classAttrs.set(key, new Set());
      classAttrs.get(key).add(d.name);
    }
  }
  // Documented class attributes (Django `supports_get_result`): a
  // Sphinx `.. attribute:: Class.attr` directive in the repo's docs
  // (.txt / .md) documents the attribute as public API of its class,
  // even when no code in the repo reads it — the docs are the interface
  // contract for third-party backends. Only the exact `Class.attr`
  // pair counts (a bare attr name would collide across classes), and
  // the grade is REVIEW, never KEEP: docs can go stale, so a human
  // still checks. Prose files are read here on purpose: unlike the
  // string-reference pass, this is not a claim that the docs execute
  // the code — it is a claim that the docs promise the attribute exists.
  const documentedClassAttrs = new Map(); // "Class.attr" -> doc rel path
  // The directive regex is the expensive half of this scan (it tests
  // every line of every .txt/.md file): a plain substring pre-check
  // skips it on files that cannot match, and the whole scan is skipped
  // when no class-body variable exists to look up (see hasClassAttrVar).
  if (hasClassAttrVar) for (const f of discovery.textFiles || []) {
    const ext = path.extname(f).toLowerCase();
    if (ext !== '.txt' && ext !== '.md') continue;
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
    if (!text.includes('.. attribute::') && !text.includes('.. autoattribute::')) continue;
    for (const m of text.matchAll(/^\s*\.\.\s+(?:attribute|autoattribute)::\s+([\w.]+)\s*$/gm)) {
      const parts = m[1].split('.');
      if (parts.length < 2) continue;
      const key = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
      if (!documentedClassAttrs.has(key)) documentedClassAttrs.set(key, relOf(f));
    }
  }
  // Source lines per file, split lazily and cached: the suppression
  // and same-file-string checks (batch 81) read the definition's own
  // line and its neighbours, but only for findings that reach the
  // SAFE decision — splitting every file up front would waste the
  // parse phase on files with no candidates.
  const srcLinesCache = new Map();
  const srcLinesFor = (absFile) => {
    if (!srcLinesCache.has(absFile)) {
      const f = files.get(absFile);
      srcLinesCache.set(absFile, f && f.src ? f.src.split('\n') : []);
    }
    return srcLinesCache.get(absFile);
  };
  // Resolve a base-class name to the class that defines it: the same
  // file first, then an import edge of the importing file — following
  // re-exports through package __init__ files, e.g. `from
  // django.db.models import Func` reaches expressions.py. Dotted bases
  // (`mod.Base`) are recorded by their leading name and do not resolve:
  // a known gap, fail-open. Only successful resolutions are cached; a
  // miss is recomputed, so a resolution that failed only because of a
  // cycle guard is never frozen in.
  const classDefCache = new Map();
  const resolveClass = (fromFile, name, seen) => {
    const key = `${fromFile}\0${name}`;
    if (classDefCache.has(key)) return classDefCache.get(key);
    let found = null;
    const local = classesByFile.get(fromFile);
    if (local && local.has(name)) found = { file: fromFile, name };
    if (!found) {
      const nextSeen = new Set(seen || []);
      nextSeen.add(key);
      const edges = graph.importsByFile ? graph.importsByFile.get(fromFile) : null;
      for (const e of edges || []) {
        const hit = (e.names || []).find((n) => n.local === name);
        if (!hit || hit.kind === 'namespace') continue;
        const targetClasses = classesByFile.get(e.target);
        if (targetClasses && targetClasses.has(hit.imported)) { found = { file: e.target, name: hit.imported }; break; }
        if (!nextSeen.has(`${e.target}\0${hit.imported}`)) {
          const via = resolveClass(e.target, hit.imported, nextSeen);
          if (via) { found = via; break; }
        }
      }
    }
    if (found) classDefCache.set(key, found);
    return found;
  };
  // Transitive ancestors of a class, as "file\0name" -> {file, name}.
  const ancestorsCache = new Map();
  const ancestorsOf = (file, name) => {
    const key = `${file}\0${name}`;
    if (ancestorsCache.has(key)) return ancestorsCache.get(key);
    const out = new Map();
    const cls = classesByFile.get(file) ? classesByFile.get(file).get(name) : null;
    const queue = (cls ? cls.bases : []).map((b) => ({ fromFile: file, base: b }));
    const seen = new Set([key]);
    while (queue.length > 0) {
      const { fromFile, base } = queue.pop();
      const parent = resolveClass(fromFile, base);
      if (!parent) continue;
      const pkey = `${parent.file}\0${parent.name}`;
      if (seen.has(pkey)) continue;
      seen.add(pkey);
      out.set(pkey, parent);
      const pcls = classesByFile.get(parent.file) ? classesByFile.get(parent.file).get(parent.name) : null;
      for (const b of pcls ? pcls.bases : []) queue.push({ fromFile: parent.file, base: b });
    }
    ancestorsCache.set(key, out);
    return out;
  };
  // Is an unused import in a Python test file a name pytest/unittest
  // reads from the test module's namespace without a visible read?
  // (batch 81, Skylos 5.11.0 folder roles: test paths no longer
  // blanket-keep unused imports, so these names are the guard that
  // keeps the change from flagging them.) Returns the keep reason, or
  // null when the import is ordinary dead code. A fixture requested by
  // parameter name needs no guard here: the parameter name already
  // counts as a reference to the import, so such an import never
  // reaches this check.
  const testNamespaceReason = (fromFile, rel, imp, n) => {
    const binding = n.local;
    // pytest collects test names from the test module.
    if (/^(test|Test)/.test(binding)) return 'pytest collects test names from the test module';
    // pytest hooks imported into conftest.py.
    if (/(^|\/)conftest\.py$/.test(rel) && binding.startsWith('pytest_')) return 'pytest hook imported into conftest.py';
    // Provider-resolved checks: find the import edge, then the
    // provider definition. An import that does not resolve to a repo
    // file has no provider to inspect, so it is not guarded here.
    let target = null;
    let imported = null;
    for (const e of importsByFile.get(fromFile) || []) {
      if (e.source !== imp.source) continue;
      const hit = (e.names || []).find((x) => x.local === binding);
      if (hit) { target = e.target; imported = hit.imported; break; }
    }
    if (!target) return null;
    const info = files.get(target);
    const parsed = info && info.parsed;
    if (!parsed) return null;
    // An imported @pytest.fixture: importing it into a test module
    // registers it for that module's tests.
    const def = (parsed.definitions || []).find((d) => d.name === imported);
    if (def && (def.decorators || []).some((d) => d.replace(/^@/, '').replace(/\(.*$/, '').split('.').pop() === 'fixture')) {
      return 'pytest fixture imported into a test module';
    }
    // An imported TestCase subclass: unittest collects TestCase
    // classes from the test module's namespace. The class itself, or
    // any ancestor, may carry the TestCase name — directly
    // (`class MyCase(TestCase)`) or through a dotted base
    // (`class SharedCase(unittest.TestCase)`, whose bare `bases`
    // inventory only keeps the leading `unittest`, so the full dotted
    // base from `fullBases` is what carries the signal).
    const resolved = resolveClass(fromFile, binding, new Set());
    if (resolved) {
      const chain = [resolved, ...ancestorsOf(resolved.file, resolved.name).values()];
      for (const { file, name } of chain) {
        if (name.endsWith('TestCase')) return 'unittest collects TestCase classes from the test module';
        const cinfo = files.get(file);
        const cls = cinfo && cinfo.parsed && (cinfo.parsed.classes || []).find((c) => c.name === name);
        for (const fb of (cls && cls.fullBases) || []) {
          const last = fb.replace(/\[.*$/, '').split('.').pop();
          if (last && last.endsWith('TestCase')) return 'unittest collects TestCase classes from the test module';
        }
      }
    }
    return null;
  };
  // Transitive descendants, via the inverted parent links.
  const childrenOf = new Map(); // "file\0class" -> Set<"file\0class">
  for (const [cfile, byName] of classesByFile) {
    for (const cls of byName.values()) {
      for (const b of cls.bases) {
        const parent = resolveClass(cfile, b);
        if (!parent) continue;
        const pkey = `${parent.file}\0${parent.name}`;
        if (!childrenOf.has(pkey)) childrenOf.set(pkey, new Set());
        childrenOf.get(pkey).add(`${cfile}\0${cls.name}`);
      }
    }
  }
  const descendantsCache = new Map();
  const descendantsOf = (file, name) => {
    const key = `${file}\0${name}`;
    if (descendantsCache.has(key)) return descendantsCache.get(key);
    const out = new Set();
    const queue = [...(childrenOf.get(key) || [])];
    const seen = new Set([key]);
    while (queue.length > 0) {
      const cur = queue.pop();
      if (seen.has(cur)) continue;
      seen.add(cur);
      out.add(cur);
      for (const next of childrenOf.get(cur) || []) if (!seen.has(next)) queue.push(next);
    }
    descendantsCache.set(key, out);
    return out;
  };
  const attrsOfClass = (file, name) => classAttrs.get(`${file}\0${name}`) || new Set();
  const overrideCache = new Map(); // "file\0class\0attr" -> {fromAncestor, bySubclass} | null
  const classAttrOverride = (file, className, attr) => {
    const key = `${file}\0${className}\0${attr}`;
    if (overrideCache.has(key)) return overrideCache.get(key);
    let result = null;
    const fromAncestor = [...ancestorsOf(file, className).values()].find((a) => attrsOfClass(a.file, a.name).has(attr)) || null;
    let bySubclass = null;
    for (const dkey of descendantsOf(file, className)) {
      const sep = dkey.indexOf('\0');
      const d = { file: dkey.slice(0, sep), name: dkey.slice(sep + 1) };
      if (attrsOfClass(d.file, d.name).has(attr)) { bySubclass = d; break; }
    }
    if (fromAncestor || bySubclass) result = { fromAncestor, bySubclass };
    overrideCache.set(key, result);
    return result;
  };
  // Other files (relative paths) that read `attr` as an attribute,
  // excluding files already graded SAFE-dead: dead code citing dead
  // code does not keep an attribute alive. Memoized per gradeOnce call
  // (batch 34): deadFiles only grows between calls, never within one,
  // so the result for a (file, attr) pair is stable for the whole call
  // — and the same attribute name is looked up once per class that
  // defines it. Callers only read the returned array (length / slice /
  // JSON), never mutate it.
  let attrReadMemo = new Map();
  const attrReadElsewhere = (file, attr) => {
    const key = `${file}\0${attr}`;
    const hit = attrReadMemo.get(key);
    if (hit) return hit;
    const readers = attrReaders.get(attr);
    if (!readers) return [];
    const out = [...readers].filter((f) => f !== file && !deadFiles.has(f)).map((f) => relOf(f)).sort();
    attrReadMemo.set(key, out);
    return out;
  };

  // Cascade fixpoint (deadcode 2.7.0 shipped this shape): one run cannot
  // see second-order dead code — a symbol whose only importers are dead
  // files looks used in the first pass. So grading repeats, each time
  // ignoring usage that comes only from files already graded SAFE-dead,
  // until no new SAFE file appears. Findings that appear only in a later
  // pass carry evidence.cascade = { iteration, via: [dead files] } so the
  // report can group them under their dead root.
  //
  // Same-file cascade runs inside each pass too: the per-definition
  // reference scopes (see gradeOnce) mark a symbol live only when a
  // live definition in the same file uses it, so a helper used only by
  // a dead sibling is dead in the same pass. The outer fixpoint still
  // matters across files: a symbol whose only caller sat in a file
  // that became dead this iteration loses that caller next iteration.
  const deadFiles = new Set(); // abs paths graded SAFE as files
  // A re-export pins its target's symbols only while the re-exporter
  // itself is alive (batch 27): a barrel nobody imports is dead, and
  // its target's exports die with it. A target re-exported from
  // several barrels stays pinned while ANY re-exporter is live.
  // deadFiles grows monotonically across iterations, so the pin drops
  // the iteration after the last re-exporter dies — the target's
  // symbols are then graded on their own evidence (and a grade change
  // REVIEW -> SAFE replaces the first finding).
  const hasLiveReExporter = (file) => {
    const exporters = reExporters ? reExporters.get(file) : null;
    if (!exporters) return false;
    for (const e of exporters) if (!deadFiles.has(e)) return true;
    return false;
  };
  // Dead import cycles (batch 27): files that import only each other
  // (a <-> b, or a file importing itself) have no live importer, so
  // the fixpoint has no seed for them — the whole cycle stays
  // invisible (0 findings). Seeding finds strongly connected
  // components of the import graph with no other sign of life and
  // adds them to deadFiles, so the next iteration grades them as dead
  // files. A component is seeded only when EVERY member would grade
  // SAFE as a file except for the importer check (not an entry / test
  // / config / framework / hand-run file, not a library, not covered,
  // no string mentions from live files outside the component), and no
  // file outside the component imports a member unless it is already
  // dead. Partial seeding is safe: if one member turns out REVIEW (a
  // live string mention), its importer keeps the others alive, so no
  // false SAFE. Seeding runs only when the fixpoint makes no progress
  // — a stuck state is the only place a cycle can hide.
  // Seeded files get their symbols graded once, in the iteration
  // right after seeding: a chain file's symbols are graded in the
  // pass where its importers are dead but it is not dead yet, and a
  // seeded file must match that — otherwise a dead cycle would report
  // its files but hide its functions. The carve-out is one iteration
  // only; after that the file is already-dead like any other.
  const seededFiles = new Set();
  let seededIteration = 0;
  const isSeedableFile = (f, compSet) => {
    const info = files.get(f);
    if (!info || info.parseError || !info.parsed) return false;
    if (info.parsed.language === 'java' || info.parsed.language === 'kotlin') return false; // JVM files are never dead-file candidates: package-scoped visibility means no file can be proven unimported from the import graph
    if (info.parsed.isSvelteFile) return false; // batch 64: a component file is never a dead-file candidate
    if (info.parsed.isMdxFile) return false; // batch 119: MDX content renders through GraphQL/templates that never import it — never a dead-cycle seed
    if (f.endsWith('.pyi')) return false; // batch 75: a type stub describes a compiled module — never a dead-cycle seed
    // Batch 72: only the import-only salvage (a file the transform
    // could not handle — see parse-gjs.js) is exempt here. A
    // template-bearing file parsed through the transform has real
    // definitions and grades like any JS/TS file, including seeding.
    if (info.parsed.gjsImportOnly) return false;
    if (discovery.entries.has(f)) return false;
    const rel = info.rel;
    if (TEST_FILE.test(rel) || TEST_DIR.test(rel) || CONFIG_FILE.test(rel)) return false;
    if (isManualScriptPath(rel)) return false;
    if (frameworkKeepFile(rel, packsForFile(f)).length > 0) return false;
    // A file defining a framework app object hosts the server entry
    // point (batch 48) — it is never seeded as a dead cycle member,
    // for the same reason entry files are not.
    if (frameworkAppObjectReason(info.parsed.definitions, info.parsed.receiverAssignments, packsForFile(f))) return false;
    const kind = discovery.fileKind ? discovery.fileKind(f) : (isLibrary ? 'library' : 'unknown');
    if (kind === 'library') return false;
    const cov = covOf(f);
    if (cov && cov.pct > 0) return false;
    // No string mentions from live files outside the component: the
    // file by path and its top-level non-local non-method symbols (the
    // same predicate as the file branch — locals and class members
    // are not the file's public name, batch 27 B5). Mentions from
    // inside the component, or from already-dead files, do not block.
    // The file check is path-based (batch 31): a bare stem token is
    // not a file reference, so 'quoted' in main.js no longer blocks
    // seeding — the fixture names the file by path ('./quoted.js').
    const liveMention = (name) => [...filesMentioning(name)].some((h) => h !== f && !compSet.has(h) && !deadFiles.has(h));
    const livePathMention = [...filesMentioningFile(f)].some((h) => h !== f && !compSet.has(h) && !deadFiles.has(h));
    if (livePathMention) return false;
    for (const d of info.parsed.definitions) {
      if (d.local || d.kind === 'method' || d.className) continue;
      // A module-private definition's name in a string elsewhere
      // cannot load this file either (stringCannotReach).
      if (stringCannotReach(info.parsed, d)) continue;
      if (liveMention(d.name)) return false;
    }
    return true;
  };
  // Iterative Tarjan: strongly connected components over the files
  // that are neither reachable nor already dead.
  const tarjanSCC = (nodes, adj) => {
    const index = new Map();
    const lowlink = new Map();
    const onStack = new Set();
    const stack = [];
    const components = [];
    let counter = 0;
    for (const start of nodes) {
      if (index.has(start)) continue;
      const work = [[start, 0]];
      index.set(start, counter);
      lowlink.set(start, counter);
      counter += 1;
      stack.push(start);
      onStack.add(start);
      while (work.length > 0) {
        const frame = work[work.length - 1];
        const v = frame[0];
        const neighbors = [...(adj.get(v) || [])];
        if (frame[1] < neighbors.length) {
          const w = neighbors[frame[1]];
          frame[1] += 1;
          if (!index.has(w)) {
            index.set(w, counter);
            lowlink.set(w, counter);
            counter += 1;
            stack.push(w);
            onStack.add(w);
            work.push([w, 0]);
          } else if (onStack.has(w)) {
            lowlink.set(v, Math.min(lowlink.get(v), index.get(w)));
          }
        } else {
          work.pop();
          if (work.length > 0) {
            const parent = work[work.length - 1][0];
            lowlink.set(parent, Math.min(lowlink.get(parent), lowlink.get(v)));
          }
          if (lowlink.get(v) === index.get(v)) {
            const comp = [];
            let w;
            do {
              w = stack.pop();
              onStack.delete(w);
              comp.push(w);
            } while (w !== v);
            components.push(comp);
          }
        }
      }
    }
    return components;
  };
  const findCycleSeeds = () => {
    const nodes = [...files.keys()].filter((f) => !reachable.has(f) && !deadFiles.has(f));
    const nodeSet = new Set(nodes);
    const adj = new Map();
    for (const f of nodes) {
      const targets = new Set();
      for (const e of (importsByFile.get(f) || [])) {
        if (e.target && nodeSet.has(e.target)) targets.add(e.target);
      }
      adj.set(f, targets);
    }
    const seeds = new Set();
    for (const comp of tarjanSCC(nodes, adj)) {
      // A cycle is a component of two or more files, or one file
      // importing itself. A lone file with no cycle needs no seed —
      // the fixpoint already grades it on its own importers.
      const isCycle = comp.length > 1 || (comp.length === 1 && (adj.get(comp[0]) || new Set()).has(comp[0]));
      if (!isCycle) continue;
      const compSet = new Set(comp);
      if (!comp.every((f) => isSeedableFile(f, compSet))) continue;
      let blocked = false;
      for (const m of comp) {
        for (const imp of (importers.get(m) || [])) {
          if (!compSet.has(imp) && !deadFiles.has(imp)) { blocked = true; break; }
        }
        if (blocked) break;
      }
      if (blocked) continue;
      for (const m of comp) seeds.add(m);
    }
    return seeds;
  };
  // ---- Def-level cross-file cascade (batch 132) ----
  // The file-level cascade above cannot see a symbol whose only
  // callers are dead definitions inside live files: symbolUsage
  // credits a name when any live FILE imports or calls it, so a
  // helper called only by an unused export (and that export's own
  // callee, transitively) stays invisible (measured 2026-12-19:
  // 10 missed symbols across JS/Python/Java probe packages, 0
  // false SAFE today — the gap is recall). This pass attributes
  // every cross-file credit to the definitions that actually use
  // the imported binding (per-definition `uses` from the parsers,
  // top-level uses as root edges), resolves import bindings to
  // target definitions through aliases and re-export chains, and
  // computes reachability from live roots once per fixpoint
  // iteration. A definition with attributed credit but no
  // reachable caller loses its file-level "used" suppression and
  // grades on its own evidence under the existing ceilings —
  // the cascade never invents a grade, and a target whose caller
  // is itself only REVIEW caps at REVIEW (deleting on a
  // maybe-live root is how false SAFEs are born). Credit that
  // cannot be attributed to a definition (a member read with no
  // positioned call, a dynamic caller file, a markup-only use)
  // stays live: fail-open, never a new SAFE. JS/TS + Python
  // only; JVM caller-def anchoring is computeJvmCascade below
  // (batch 133).
  // A Storybook story export: Storybook loads the story file by
  // glob (the default `.stories.*` convention or a
  // `.storybook/main.*` stories glob — discovery.storyFiles) and
  // renders its named exports by name, so an exported top-level
  // definition is a framework-invoked root even though nothing
  // imports it. Only exports count: an unexported definition or
  // a local inside a story file grades normally, exactly like a
  // dead helper inside any other entry file.
  const storyFiles = discovery.storyFiles || new Set();
  const isStoryExport = (file, def) => storyFiles.has(file)
    && !def.local && !def.className
    && (def.exported || def.isDefault);
  // A tool-config plugin/config export: ESLint, PostCSS, Babel,
  // Prettier or Stylelint loads the file by the string locator
  // in its config (discovery.toolConfigFiles) and resolves the
  // export itself — a plugin's default export, a shared config
  // object, Prettier's parsers/printers — so an exported
  // top-level definition is a tool-invoked root even though
  // nothing imports it. Only exports count: an unexported
  // definition or a local inside the file grades normally.
  const toolConfigFiles = discovery.toolConfigFiles || new Set();
  const isToolConfigExport = (file, def) => toolConfigFiles.has(file)
    && !def.local && !def.className
    && (def.exported || def.isDefault);
  // An ORM entity/migration/subscriber/seeder export: TypeORM
  // or MikroORM loads the file by the glob or folder in its
  // config (discovery.ormFiles) and resolves the exported
  // class itself, so an exported top-level definition is an
  // ORM-invoked root even though nothing imports it. Only
  // exports count: an unexported definition or a local
  // inside the file grades normally, and a method of the
  // exported class grades like a method of any imported
  // class.
  const ormFiles = discovery.ormFiles || new Set();
  const isOrmExport = (file, def) => ormFiles.has(file)
    && !def.local && !def.className
    && (def.exported || def.isDefault);
  // A WXT entrypoint's main() method: WXT loads the entrypoint
  // file by its path in the entrypoints directory and invokes
  // the main() of the defineBackground / defineContentScript /
  // defineUnlistedScript options object it default-exports, so
  // the method is a framework-invoked root even though nothing
  // calls it. Only an object-literal main method counts: a
  // class method or a local sharing the name grades normally,
  // and so does every other export in the file.
  const wxtFiles = discovery.wxtFiles || new Set();
  const isWxtMain = (file, def) => wxtFiles.has(file)
    && def.kind === 'method' && def.name === 'main'
    && !def.local && !def.className;
  // A Plasmo entry file's framework-resolved exports: Plasmo
  // loads the file by its conventional name (discovery.
  // plasmoFiles) and resolves the export itself — a page, tab
  // page or messaging handler's default export (the component
  // or handler it mounts/calls), and a content script's
  // config object plus its CSUI lifecycle hooks (getStyle,
  // the anchor getters, getRootContainer, render and friends)
  // alongside its default-exported component. Only those
  // exports count: a dead named export or a local inside the
  // file grades normally, and a background / sandbox script
  // resolves no export at all.
  const plasmoFiles = discovery.plasmoFiles || new Map();
  const PLASMO_CSUI_HOOKS = new Set(['config', 'getStyle',
    'getOverlayAnchor', 'getOverlayAnchorList', 'getInlineAnchor',
    'getInlineAnchorList', 'getRootContainer', 'getShadowHostId',
    'mountShadowHost', 'createShadowRoot', 'render']);
  const isPlasmoExport = (file, def) => {
    const kind = plasmoFiles.get(file);
    if (!kind || def.local || def.className) return false;
    if (kind === 'page' || kind === 'handler') return Boolean(def.isDefault);
    if (kind === 'content') {
      return Boolean(def.isDefault)
        || (def.exported && PLASMO_CSUI_HOOKS.has(def.name));
    }
    return false;
  };
  const defCascadeEligible = (info, def) => {
    if (!info || !info.parsed || info.parseError) return false;
    const lang = info.parsed.language;
    if (lang !== 'js' && lang !== 'py') return false;
    if (info.parsed.isSvelteFile || info.parsed.isMdxFile || info.parsed.gjsImportOnly) return false;
    if (info.rel && info.rel.endsWith('.pyi')) return false;
    if (!def || def.local || def.kind === 'method' || def.className) return false;
    if (!Array.isArray(info.parsed.topLevelUses)) return false;
    return true;
  };
  const computeDefCascade = () => {
    const infoOf = (f) => files.get(f);
    const defFile = new Map(); // def -> abs file
    const defsByFileName = new Map(); // file -> Map<name, def[]>
    const topDefsByFile = new Map(); // file -> Map<name, def[]> (non-local, non-method)
    const usersByFile = new Map(); // file -> Map<usedName, Set<callerDef>>
    const topUsesByFile = new Map(); // file -> Set<name>
    const memberNamesByFile = new Map(); // file -> Set<member name>
    for (const [f, info] of files) {
      if (!info.parsed) continue;
      const byName = new Map();
      const topByName = new Map();
      const users = new Map();
      for (const d of info.parsed.definitions || []) {
        defFile.set(d, f);
        if (!byName.has(d.name)) byName.set(d.name, []);
        byName.get(d.name).push(d);
        if (!d.local && d.kind !== 'method') {
          if (!topByName.has(d.name)) topByName.set(d.name, []);
          topByName.get(d.name).push(d);
        }
        for (const u of d.uses || []) {
          if (!users.has(u)) users.set(u, new Set());
          users.get(u).add(d);
        }
      }
      defsByFileName.set(f, byName);
      topDefsByFile.set(f, topByName);
      usersByFile.set(f, users);
      topUsesByFile.set(f, new Set(info.parsed.topLevelUses || []));
      const bare = new Set(Array.isArray(info.parsed.bareReferences) ? info.parsed.bareReferences : []);
      const members = Array.isArray(info.parsed.memberRefs)
        ? new Set(info.parsed.memberRefs)
        : new Set([...(info.parsed.references || [])].filter((n) => !bare.has(n)));
      for (const n of info.parsed.attributeRefs || []) members.add(n);
      memberNamesByFile.set(f, members);
    }
    const kindOfFile = (f) => (discovery.fileKind ? discovery.fileKind(f) : (isLibrary ? 'library' : 'unknown'));
    const keepSymbolsFile = (f) => {
      const info = infoOf(f);
      if (!info || !info.parsed) return false;
      const rel = info.rel;
      return TEST_FILE.test(rel) || TEST_DIR.test(rel) || CONFIG_FILE.test(rel)
        || inTestRoot(f)
        || (isManualScriptPath(rel) && !info.parsed.isScript)
        || frameworkKeepFile(rel, packsForFile(f)).length > 0;
    };
    // Top-level code runs when its file loads, and a file that
    // is not proven dead may load (an importer loads it, a
    // library file is imported downstream, a classic script is
    // loaded by its page) — the same assumption the same-file
    // cascade makes with topLevelUses. The dead-file fixpoint
    // removes the credit iteration by iteration as files die.
    const topFileLive = (f) => !deadFiles.has(f);
    // Resolve an export name in a file to the definitions it
    // binds, following aliases, default exports, re-export
    // chains and import bindings re-exported by name (a Python
    // __init__ import, a JS import-then-export). Cycles resolve
    // to nothing (fail-open at the guard below).
    const resolveMemo = new Map();
    const resolveExport = (file, exportName, seen) => {
      const key = `${file}\0${exportName}`;
      if (resolveMemo.has(key)) return resolveMemo.get(key);
      if (seen.has(key)) return new Set();
      seen.add(key);
      const out = new Set();
      const info = infoOf(file);
      if (info && info.parsed) {
        const top = topDefsByFile.get(file) || new Map();
        for (const d of top.get(exportName) || []) out.add(d);
        if (exportName === 'default') {
          for (const d of info.parsed.definitions || []) if (d.isDefault && !d.local) out.add(d);
        }
        for (const e of info.parsed.exports || []) {
          if (e.reExport || e.name !== exportName || !e.local) continue;
          for (const d of top.get(e.local) || []) out.add(d);
          if (out.size === 0) {
            for (const edge of importsByFile.get(file) || []) {
              const hit = (edge.names || []).find((n) => n.local === e.local && n.kind !== 'namespace');
              if (hit) for (const d of resolveExport(edge.target, hit.imported, seen)) out.add(d);
            }
          }
        }
        for (const edge of importsByFile.get(file) || []) {
          if (!edge.reExport) continue;
          for (const n of edge.names || []) {
            // A plain star re-export (`export * from`) records
            // kind 'namespace' with local '*': it re-exports
            // every named export under its own name. An aliased
            // star (`export * as ns`) re-exports only the
            // namespace object, never a named export.
            if (n.imported === '*' && n.local === '*' && exportName !== 'default') {
              for (const d of resolveExport(edge.target, exportName, seen)) out.add(d);
              continue;
            }
            if (n.kind === 'namespace') continue;
            if (n.local === exportName) {
              for (const d of resolveExport(edge.target, n.imported, seen)) out.add(d);
            }
          }
        }
        if (out.size === 0) {
          for (const edge of importsByFile.get(file) || []) {
            if (edge.reExport) continue;
            const hit = (edge.names || []).find((n) => n.local === exportName && n.kind !== 'namespace');
            if (hit) for (const d of resolveExport(edge.target, hit.imported, seen)) out.add(d);
          }
        }
      }
      seen.delete(key);
      resolveMemo.set(key, out);
      return out;
    };
    const reachEdges = new Map(); // callerDef -> Set<targetDef>
    const callersOf = new Map(); // targetDef -> { defs:Set, topFiles:Set, ctorFiles:Set }
    const callerRecord = (target) => {
      if (!callersOf.has(target)) callersOf.set(target, { defs: new Set(), topFiles: new Set(), ctorFiles: new Set() });
      return callersOf.get(target);
    };
    const addEdge = (caller, target) => {
      if (!reachEdges.has(caller)) reachEdges.set(caller, new Set());
      reachEdges.get(caller).add(target);
      if (defFile.get(caller) !== defFile.get(target)) callerRecord(target).defs.add(caller);
    };
    const addTopEdge = (f, target) => {
      if (f !== defFile.get(target)) callerRecord(target).topFiles.add(f);
    };
    const topTargets = new Map(); // file -> Set<targetDef> reached by top-level uses
    const noteTop = (f, target) => {
      if (!topTargets.has(f)) topTargets.set(f, new Set());
      topTargets.get(f).add(target);
      addTopEdge(f, target);
    };
    const enclosingDef = (f, call) => {
      const info = infoOf(f);
      if (!info || !info.parsed) return null;
      let best = null;
      for (const d of info.parsed.definitions || []) {
        if (!d.range) continue;
        const inside = call.startIndex !== undefined
          ? (d.range.startIndex <= call.startIndex && call.startIndex < d.range.endIndex)
          : (d.startLine <= call.line && call.line <= d.endLine);
        if (!inside) continue;
        if (!best || (d.range.endIndex - d.range.startIndex) < (best.range.endIndex - best.range.startIndex)) best = d;
      }
      return best;
    };
    const attributeCall = (f, call, target) => {
      const caller = enclosingDef(f, call);
      if (caller) addEdge(caller, target);
      else noteTop(f, target);
    };
    // Same-file edges (reachability only) + top-level same-file.
    for (const [f, info] of files) {
      if (!info.parsed) continue;
      const byName = defsByFileName.get(f) || new Map();
      for (const d of info.parsed.definitions || []) {
        for (const u of d.uses || []) {
          for (const t of byName.get(u) || []) if (t !== d) addEdge(d, t);
        }
      }
      for (const u of topUsesByFile.get(f) || []) {
        for (const t of byName.get(u) || []) noteTop(f, t);
      }
    }
    const isJvmFile = (f) => {
      const info = infoOf(f);
      return info && info.parsed && (info.parsed.language === 'java' || info.parsed.language === 'kotlin');
    };
    const markupOnlyFile = (f) => {
      const info = infoOf(f);
      return info && info.parsed && (info.parsed.isSvelteFile === true);
    };
    // Module-object locals per (caller file, target file): a
    // namespace import, a require/default binding, or a Python
    // module import — member access through one of these reaches
    // the target's exports without naming them in an import list.
    const moduleLocals = new Map(); // `${f}\0${t}` -> Set<local>
    const noteModuleLocal = (f, t, local) => {
      const key = `${f}\0${t}`;
      if (!moduleLocals.has(key)) moduleLocals.set(key, new Set());
      moduleLocals.get(key).add(local);
    };
    const exportedDefsOf = (t) => {
      const info = infoOf(t);
      if (!info || !info.parsed) return [];
      return (info.parsed.definitions || []).filter((d) => !d.local && d.kind !== 'method' && !d.className
        && (d.exported || info.parsed.language === 'py'));
    };
    // Edges for one module-object local (`ns`, a Python module
    // binding, a require object): a caller that member-calls
    // through the local (`ns.helper()`) reaches exactly the
    // called members; a caller that uses the local any other
    // way (a member read, passing the module as a value) may
    // reach any export, so it edges to all of them — over-credit
    // is the fail-open direction, and the member-call precision
    // is what keeps a sibling export (`mod.liveFn()` beside a
    // dead `deadFn`) from inheriting the live one's credit.
    const moduleUseEdges = (f, target, local, bareWidens) => {
      const finfo = infoOf(f);
      const users = usersByFile.get(f) || new Map();
      const topUses = topUsesByFile.get(f) || new Set();
      const memberCallNames = (caller) => {
        const names = new Set();
        for (const call of finfo.parsed.calls || []) {
          if (!call.full || !call.full.startsWith(`${local}.`)) continue;
          if (enclosingDef(f, call) === caller) names.add(call.full.slice(local.length + 1).split('.')[0]);
        }
        return names;
      };
      // A bare (non-member) occurrence of the local — `foo(ns)`,
      // `{...ns}`, `print(mod)` — passes the module object as a
      // value, so any export may be reached through it. Member
      // occurrences (`ns.helper`, `mod.__all__`) reach only the
      // named members: the called names plus the file's member
      // reads. The source scan is deliberately crude (fail-open):
      // any bare occurrence in the caller's range widens to all.
      const callerText = (caller) => {
        const src = finfo.src || '';
        if (caller) return src.slice(caller.range.startIndex, caller.range.endIndex);
        const chars = src.split('');
        const blank = (r) => { if (r) for (let i = r.startIndex; i < r.endIndex && i < chars.length; i++) chars[i] = ' '; };
        for (const d of finfo.parsed.definitions || []) blank(d.range);
        for (const imp of finfo.parsed.imports || []) blank(imp.range);
        return chars.join('');
      };
      const bareModuleUse = (caller) => {
        // A synthetic require() local (`require#0`, parse-js) never
        // appears in the source text: it is minted exactly where
        // the module object escapes as a value (a spread, a
        // computed member read, a rest destructure), and its
        // recorded use already attributes it to this caller or the
        // top level, so it widens by construction.
        if (local.includes('#')) return true;
        const esc = local.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`(?<![\\w$])${esc}(?![\\w$])(?!\\s*(?:\\.|\\[|\\?\\.))`).test(callerText(caller));
      };
      // Member reads attributed to THIS caller only: `local.member`,
      // `local['member']`, or a destructure `{ member } = local`
      // inside the caller's range. The file-level member set would
      // credit every caller with every member (ns.shared in the
      // live def rescuing ns.helper in the dead one).
      const memberReadsOf = (caller) => {
        const text = callerText(caller);
        const esc = local.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const names = new Set();
        for (const m of text.matchAll(new RegExp(`(?<![\\w$])${esc}\\s*(?:\\.|\\?\\.)\\s*([A-Za-z_$][\\w$]*)`, 'g'))) names.add(m[1]);
        for (const m of text.matchAll(new RegExp(`(?<![\\w$])${esc}\\s*\\[\\s*['"]([A-Za-z_$][\\w$]*)['"]\\s*\\]`, 'g'))) names.add(m[1]);
        for (const m of text.matchAll(new RegExp(`\\{([^{}]*)\\}\\s*=\\s*(?:await\\s+)?${esc}(?![\\w$])`, 'g'))) {
          for (const part of m[1].split(',')) {
            const name = part.split(':')[0].trim().replace(/^\.\.\./, '');
            if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
          }
        }
        return names;
      };
      const edgeFor = (caller, isTop) => {
        // Bare widening matches graph.js: a namespace import
        // credits every export, but a require/module object
        // credits only the members actually read (`Object.keys
        // (helper)` does not rescue deadFn — prove_safe is the
        // net for that shape, by design).
        if (bareWidens && bareModuleUse(caller)) {
          for (const t of exportedDefsOf(target)) {
            if (isTop) noteTop(f, t); else addEdge(caller, t);
          }
          return;
        }
        const names = memberCallNames(caller);
        for (const n of memberReadsOf(caller)) names.add(n);
        for (const t of exportedDefsOf(target)) {
          const aliasNames = [t.name];
          const tinfo = infoOf(target);
          for (const ex of (tinfo && tinfo.parsed.exports) || []) {
            if (ex.reExport || ex.local !== t.name) continue;
            if (ex.name) aliasNames.push(ex.name);
            // A member read spells the default export `default`
            // (`ns.default()`), whatever the definition is named.
            if (ex.isDefault || ex.kind === 'default') aliasNames.push('default');
          }
          if (!aliasNames.some((a) => names.has(a))) continue;
          if (isTop) noteTop(f, t); else addEdge(caller, t);
        }
      };
      for (const caller of users.get(local) || []) edgeFor(caller, false);
      const defless = (finfo.parsed.definitions || []).length === 0;
      if (topUses.has(local) || (defless && finfo.parsed.references && finfo.parsed.references.has(local))) {
        edgeFor(null, true);
      }
    };
    // Named / namespace / module import edges.
    for (const [f, edges] of importsByFile) {
      const finfo = infoOf(f);
      if (!finfo || !finfo.parsed || isJvmFile(f)) continue;
      const users = usersByFile.get(f) || new Map();
      const topUses = topUsesByFile.get(f) || new Set();
      const defless = (finfo.parsed.definitions || []).length === 0;
      const callerUses = (local) => {
        const out = new Set(users.get(local) || []);
        return out;
      };
      const topUsesLocal = (local) => topUses.has(local)
        || (defless && finfo.parsed.references && finfo.parsed.references.has(local));
      for (const e of edges) {
        if (!e.target || e.target === f) continue;
        if (isJvmFile(e.target)) continue;
        for (const n of e.names || []) {
          if (n.kind === 'namespace') {
            noteModuleLocal(f, e.target, n.local);
            moduleUseEdges(f, e.target, n.local, true);
            continue;
          }
          const targets = resolveExport(e.target, n.imported, new Set());
          if (targets.size === 0) {
            // A module binding (`import mod`, `from pkg import
            // colors`): the local names the module object itself.
            noteModuleLocal(f, e.target, n.local);
            moduleUseEdges(f, e.target, n.local, false);
            continue;
          }
          if (n.imported === 'default' || n.kind === 'default') noteModuleLocal(f, e.target, n.local);
          if (e.reExport) continue; // consumers resolve through the chain
          for (const caller of callerUses(n.local)) {
            for (const t of targets) addEdge(caller, t);
          }
          if (topUsesLocal(n.local)) for (const t of targets) noteTop(f, t);
        }
      }
    }
    // Member-use edges: `x.helper()`, `mod.val`, destructured
    // dynamic imports — attributed by the positioned call when
    // one exists, else by a module-local use in the caller.
    for (const [f, edges] of importsByFile) {
      const finfo = infoOf(f);
      if (!finfo || !finfo.parsed || isJvmFile(f)) continue;
      const members = memberNamesByFile.get(f) || new Set();
      if (members.size === 0) continue;
      const users = usersByFile.get(f) || new Map();
      const topUses = topUsesByFile.get(f) || new Set();
      const targetsSeen = new Set();
      for (const e of edges) {
        if (!e.target || e.target === f || targetsSeen.has(e.target) || isJvmFile(e.target)) continue;
        targetsSeen.add(e.target);
        const tinfo = infoOf(e.target);
        if (!tinfo || !tinfo.parsed) continue;
        const locals = moduleLocals.get(`${f}\0${e.target}`) || new Set();
        const moduleUsers = new Set();
        for (const local of locals) for (const c of users.get(local) || []) moduleUsers.add(c);
        const moduleTop = [...locals].some((l) => topUses.has(l));
        for (const t of exportedDefsOf(e.target)) {
          const aliasNames = [t.name];
          for (const ex of tinfo.parsed.exports || []) {
            if (ex.reExport || ex.local !== t.name) continue;
            if (ex.name && ex.name !== t.name) aliasNames.push(ex.name);
            if (ex.isDefault || ex.kind === 'default') aliasNames.push('default');
          }
          if (!aliasNames.some((a) => members.has(a))) continue;
          let attributed = false;
          for (const call of finfo.parsed.calls || []) {
            if (!call.full) continue;
            if (!aliasNames.some((a) => call.full.endsWith(`.${a}`))) continue;
            attributeCall(f, call, t);
            attributed = true;
          }
          // Per-caller precision: a module user reaches only the
          // members its own uses name (`ns.shared` in the live def
          // must not rescue `ns.helper` in the dead one). A member
          // read no caller names stays unattributed and the guard
          // below keeps the target live (fail-open).
          for (const caller of moduleUsers) {
            if ((caller.uses || []).some((u) => aliasNames.includes(u))) { addEdge(caller, t); attributed = true; }
          }
          if (moduleTop && aliasNames.some((a) => topUses.has(a))) { noteTop(f, t); attributed = true; }
          if (!attributed) {
            // Destructured dynamic import / require: the binding
            // name itself is used by the caller definition.
            for (const caller of users.get(t.name) || []) { addEdge(caller, t); attributed = true; }
            if (topUses.has(t.name)) { noteTop(f, t); attributed = true; }
          }
        }
      }
    }
    // Constructor + classic-script bare-call edges (the two
    // cross-file calledIn channels in graph.js).
    for (const [f, finfo] of files) {
      if (!finfo.parsed || isJvmFile(f)) continue;
      for (const call of finfo.parsed.calls || []) {
        if (call.name === 'constructor' && call.forClass) {
          for (const e of importsByFile.get(f) || []) {
            const direct = (e.names || []).find((n) => n.local === call.forClass || n.imported === call.forClass);
            const ns = (e.names || []).some((n) => n.kind === 'namespace');
            if (!direct && !ns) continue;
            const exportName = direct ? direct.imported : call.forClass;
            for (const t of resolveExport(e.target, exportName, new Set())) {
              attributeCall(f, call, t);
              callerRecord(t).ctorFiles.add(f);
              const tinfo = infoOf(defFile.get(t));
              for (const d of (tinfo && tinfo.parsed.definitions) || []) {
                if (d.name === 'constructor') { attributeCall(f, call, d); callerRecord(d).ctorFiles.add(f); }
              }
            }
          }
        }
      }
    }
    // Unattributed-credit guard: every file-level credit a
    // target holds must be explained by an attributed edge, a
    // re-export, or a provably unused import. Anything else
    // (a member read with no positioned call, a dynamic caller,
    // markup-only use, a stale parse without scopes) keeps the
    // target live under the old file-level rule.
    const unattributed = new Set();
    const reExportFilesOf = new Map(); // targetDef -> Set<re-exporter file>
    for (const [f, edges] of importsByFile) {
      for (const e of edges) {
        if (!e.reExport || !e.target) continue;
        for (const n of e.names || []) {
          if (n.kind === 'namespace' && n.local !== '*') continue;
          const names = n.imported === '*' ? [...(topDefsByFile.get(e.target) || new Map()).keys()] : [n.imported];
          for (const nm of names) {
            for (const t of resolveExport(e.target, nm, new Set())) {
              if (!reExportFilesOf.has(t)) reExportFilesOf.set(t, new Set());
              reExportFilesOf.get(t).add(f);
            }
          }
        }
      }
    }
    const exportedThrough = (f, target) => {
      const finfo = infoOf(f);
      if (!finfo || !finfo.parsed) return false;
      for (const ex of finfo.parsed.exports || []) {
        if (!ex.local) continue;
        for (const edge of importsByFile.get(f) || []) {
          const hit = (edge.names || []).find((n) => n.local === ex.local && n.kind !== 'namespace');
          if (hit && resolveExport(edge.target, hit.imported, new Set()).has(target)) return true;
        }
      }
      return false;
    };
    for (const [f, info] of files) {
      if (!info.parsed || !defCascadeEligible(info, (info.parsed.definitions || [])[0] || {})) {
        // Eligibility is per-definition below; this loop only
        // needs files that can hold targets at all.
        if (!info.parsed || (info.parsed.language !== 'js' && info.parsed.language !== 'py')) continue;
      }
      const usageMapF = symbolUsage.get(f) || new Map();
      for (const d of info.parsed.definitions || []) {
        if (!defCascadeEligible(info, d)) continue;
        const usage = usageMapF.get(d.name);
        if (!usage) continue;
        const rec = callerRecord(d);
        const attributedFrom = (g) => [...rec.defs].some((c) => defFile.get(c) === g)
          || rec.topFiles.has(g) || rec.ctorFiles.has(g);
        for (const g of usage.importedBy) {
          if (g === f || deadFiles.has(g)) continue;
          if (attributedFrom(g)) continue;
          const ginfo = infoOf(g);
          if (!ginfo || !ginfo.parsed) { unattributed.add(d); continue; }
          if (markupOnlyFile(g)) { unattributed.add(d); continue; }
          if (ginfo.parsed.dynamic) { unattributed.add(d); continue; }
          if (!Array.isArray(ginfo.parsed.topLevelUses)) { unattributed.add(d); continue; }
          if (reExportFilesOf.get(d) && reExportFilesOf.get(d).has(g)) continue;
          if (exportedThrough(g, d)) continue;
          // Provably unused import: the binding is named in an
          // import of this target and referenced nowhere in g
          // (the dead-import finding covers g's side).
          let explained = false;
          for (const e of importsByFile.get(g) || []) {
            if (e.target !== f) continue;
            for (const n of e.names || []) {
              if (n.kind === 'namespace') {
                if (!ginfo.parsed.references.has(n.local)) explained = true;
                continue;
              }
              if (!resolveExport(e.target, n.imported, new Set()).has(d)) continue;
              if (!ginfo.parsed.references.has(n.local)
                && !(ginfo.parsed.calls || []).some((c) => c.name === n.local)) explained = true;
            }
          }
          if (!explained) unattributed.add(d);
        }
        for (const g of usage.calledIn) {
          if (g === f || deadFiles.has(g)) continue;
          if (attributedFrom(g)) continue;
          const ginfo = infoOf(g);
          if (!ginfo || !ginfo.parsed) { unattributed.add(d); continue; }
          // Classic-script bare call: attribute by the call site.
          let explained = false;
          for (const call of ginfo.parsed.calls || []) {
            const bare = call.name === d.name && call.full === call.name;
            const ctor = call.name === 'constructor' && call.forClass === d.name;
            if (bare || ctor) { attributeCall(g, call, d); explained = true; }
          }
          if (!explained) unattributed.add(d);
        }
      }
    }
    // Roots and conduits.
    const roots = new Set();
    const conduits = new Set();
    for (const [f, targets] of topTargets) {
      if (!topFileLive(f)) continue;
      for (const t of targets) roots.add(t);
    }
    const overloadedByFile = new Map();
    for (const [f, info] of files) {
      if (!info.parsed) continue;
      const names = new Set();
      for (const d of info.parsed.definitions || []) {
        if ((d.decorators || []).some((dec) => /(^|[@.])overload\b/.test(dec))) names.add(d.name);
      }
      overloadedByFile.set(f, names);
    }
    for (const [f, info] of files) {
      if (!info.parsed || isJvmFile(f)) continue;
      const kind = kindOfFile(f);
      const keepSyms = keepSymbolsFile(f);
      const gatsbyKind = discovery.gatsbyEntryKinds ? discovery.gatsbyEntryKinds.get(f) : undefined;
      const gatsbyShadow = discovery.gatsbyShadowExports ? discovery.gatsbyShadowExports.get(f) : undefined;
      for (const d of info.parsed.definitions || []) {
        if (keepSyms && !d.local) roots.add(d);
        if (coverage && coverageDemotionReason(coverage, f, d, info.parsed)) roots.add(d);
        if (fwSymCached(f, info.rel, d.name, d.decorators, info.parsed.receiverAssignments, d, info.parsed.language).length > 0) conduits.add(d);
        if (frameworkEntryKindKeep(gatsbyKind, d, allPacks, gatsbyShadow) !== null) conduits.add(d);
        if (isStoryExport(f, d)) conduits.add(d);
        if (isToolConfigExport(f, d)) conduits.add(d);
        if (isOrmExport(f, d)) conduits.add(d);
        if (isWxtMain(f, d)) conduits.add(d);
        if (isPlasmoExport(f, d)) conduits.add(d);
        if (d.frameworkField || d.ambient) conduits.add(d);
        if (info.parsed.dunder && info.parsed.dunder.has(d.name)) conduits.add(d);
        if (d.kind === 'method' && d.name.startsWith('__')) conduits.add(d);
        if ((overloadedByFile.get(f) || new Set()).has(d.name)) conduits.add(d);
        if (d.exported && kind === 'library') conduits.add(d);
        if (d.exported && reExportedFiles && reExportedFiles.has(f) && hasLiveReExporter(f)) conduits.add(d);
        const reFiles = reExportFilesOf.get(d);
        if (reFiles) {
          for (const r of reFiles) {
            if (!deadFiles.has(r) && (discovery.entries.has(r) || kindOfFile(r) === 'library')) conduits.add(d);
          }
        }
        // A string mention makes a definition a conduit only when
        // a string can reach it: a module-private definition named
        // in a string elsewhere is still dead, so its callees do
        // not become live through it (stringCannotReach).
        if (!d.local && d.kind !== 'method' && !stringCannotReach(info.parsed, d)) {
          const mentioned = [...filesMentioning(d.name)].some((g) => !deadFiles.has(g));
          if (mentioned) conduits.add(d);
        }
      }
    }
    const bfs = (seeds) => {
      const seen = new Set();
      const queue = [...seeds];
      while (queue.length) {
        const cur = queue.pop();
        if (seen.has(cur)) continue;
        seen.add(cur);
        for (const nxt of reachEdges.get(cur) || []) if (!seen.has(nxt)) queue.push(nxt);
      }
      return seen;
    };
    const live = bfs(roots);
    // Method conduits, to a fixpoint: a method's callees are
    // live when its enclosing class is reachable or kept; a
    // method with no findable enclosing class stays a conduit
    // (fail-open, the same-file rule).
    let reachableAll = bfs(new Set([...roots, ...conduits]));
    for (;;) {
      let grew = false;
      for (const [f, info] of files) {
        if (!info.parsed || isJvmFile(f)) continue;
        const classDefs = (info.parsed.definitions || []).filter((d) => d.kind === 'class');
        for (const d of info.parsed.definitions || []) {
          if (d.kind !== 'method' || conduits.has(d)) continue;
          let enc = null;
          for (const c of classDefs) {
            if (c.range.startIndex <= d.range.startIndex && d.range.endIndex <= c.range.endIndex) {
              if (!enc || (c.range.endIndex - c.range.startIndex) < (enc.range.endIndex - enc.range.startIndex)) enc = c;
            }
          }
          if (!enc || reachableAll.has(enc) || conduits.has(enc)) { conduits.add(d); grew = true; }
        }
      }
      if (!grew) break;
      reachableAll = bfs(new Set([...roots, ...conduits]));
    }
    const callerLive = (c) => live.has(c) || conduits.has(c) || reachableAll.has(c);
    const result = new Map(); // def -> cascade info
    const depthMemo = new Map();
    const depthOf = (d, seen) => {
      if (depthMemo.has(d)) return depthMemo.get(d);
      if (seen.has(d)) return 1;
      seen.add(d);
      let depth = 1;
      for (const c of callerRecord(d).defs) {
        if (deadFiles.has(defFile.get(c))) continue;
        depth = Math.max(depth, depthOf(c, seen) + 1);
      }
      seen.delete(d);
      depthMemo.set(d, depth);
      return depth;
    };
    for (const [f, info] of files) {
      if (!info.parsed) continue;
      const usageMapF = symbolUsage.get(f) || new Map();
      for (const d of info.parsed.definitions || []) {
        if (!defCascadeEligible(info, d)) continue;
        const rec = callerRecord(d);
        const usage = usageMapF.get(d.name) || { importedBy: new Set(), calledIn: new Set() };
        const liveImporterFiles = new Set();
        const liveCallerFiles = new Set();
        const deadCallerDefs = [];
        for (const c of rec.defs) {
          const cf = defFile.get(c);
          if (deadFiles.has(cf)) continue;
          if (callerLive(c)) liveImporterFiles.add(cf);
          else deadCallerDefs.push(c);
        }
        for (const g of rec.topFiles) if (topFileLive(g)) liveImporterFiles.add(g);
        // A re-export from a package entry or a library barrel
        // is live public-API credit, not a dead caller: the
        // entry's export list IS the use (downstream code
        // imports it from there). A re-export from an app
        // barrel earns credit only through a consumer, which
        // the attributed edges already carry.
        for (const g of reExportFilesOf.get(d) || []) {
          if (!deadFiles.has(g) && (discovery.entries.has(g) || kindOfFile(g) === 'library')) {
            liveImporterFiles.add(g);
          }
        }
        // A Python test-namespace import (batch 81) is collected
        // by the test runner from the test module's namespace —
        // a TestCase subclass, a test* name, a pytest fixture or
        // hook — so the import itself is a live use even though
        // no definition references the binding.
        for (const g of usage.importedBy) {
          if (g === f || deadFiles.has(g) || liveImporterFiles.has(g)) continue;
          const ginfo = infoOf(g);
          if (!ginfo || !ginfo.parsed || ginfo.parsed.language !== 'py') continue;
          if (!(TEST_FILE.test(ginfo.rel) || TEST_DIR.test(ginfo.rel))) continue;
          for (const e of importsByFile.get(g) || []) {
            if (e.target !== f) continue;
            for (const n of e.names || []) {
              if (n.kind === 'namespace') continue;
              if (!resolveExport(e.target, n.imported, new Set()).has(d)) continue;
              const imp = (ginfo.parsed.imports || []).find((i) => i.source === e.source
                && (i.names || []).some((x) => x.local === n.local));
              if (imp && testNamespaceReason(g, ginfo.rel, imp, n)) liveImporterFiles.add(g);
            }
          }
        }
        for (const g of rec.ctorFiles) {
          if (deadFiles.has(g)) continue;
          const hasLiveCtorCaller = [...rec.defs].some((c) => defFile.get(c) === g && callerLive(c))
            || (rec.topFiles.has(g) && topFileLive(g));
          if (hasLiveCtorCaller) liveCallerFiles.add(g);
        }
        const hadFileCredit = [...usage.importedBy].some((g) => g !== f && !deadFiles.has(g))
          || [...usage.calledIn].some((g) => g !== f && !deadFiles.has(g));
        const spuriousFiles = [];
        if (hadFileCredit && deadCallerDefs.length === 0 && liveImporterFiles.size === 0 && liveCallerFiles.size === 0) {
          for (const g of usage.importedBy) if (g !== f && !deadFiles.has(g)) spuriousFiles.push(g);
          for (const g of usage.calledIn) if (g !== f && !deadFiles.has(g) && !spuriousFiles.includes(g)) spuriousFiles.push(g);
        }
        result.set(d, {
          unattributed: unattributed.has(d),
          liveImporterFiles,
          liveCallerFiles,
          hasLiveCrossCaller: liveImporterFiles.size > 0 || liveCallerFiles.size > 0,
          deadCallerDefs,
          deadCallerLabels: deadCallerDefs.map((c) => `${infoOf(defFile.get(c)).rel}:${c.name}`),
          spuriousFiles,
          reExportFiles: [...(reExportFilesOf.get(d) || [])].filter((g) => !deadFiles.has(g)),
          hadFileCredit,
          depth: depthOf(d, new Set()),
        });
      }
    }
    return result;
  };

  // ---- JVM caller-def cascade (batch 133) ----
  // The JVM step of the def-level cascade: jvmCredited credited a
  // definition when any live FILE called it, so a helper called
  // only by dead definitions inside live files stayed invisible
  // (measured 2026-12-19: 11 method/field/ctor symbols across the
  // probe packages, 0 false SAFE — the gap is recall). graph.js
  // now attributes every JVM credit to the caller definition that
  // makes the use (jvmCreditedBy: caller defs, top-level edges,
  // unattributed file credit). This pass computes JVM definition
  // reachability from live roots — entry mains and framework
  // entries, test/config/manual files, coverage-executed
  // definitions, framework-kept definitions, string-mentioned
  // conduits, and the public API of library modules (the JVM
  // analogue of the JS/Py library-export conduit: a public member
  // of a public class in a module with a build file and no entry
  // main is callable from downstream code, so its callees stay
  // live) — over the attributed cross-file edges, same-file
  // uses/usesArity edges, member-to-class edges (a running member
  // implies its class loaded, so class-load contexts of a
  // reachable class run), dispatch edges (a reachable base method
  // reaches its overrides), and expect/actual pair edges. A
  // target with attributed credit but no reachable caller loses
  // its file-level "used" suppression and grades under the
  // existing JVM ceilings: public/package/protected REVIEW, a
  // proven-module internal SAFE only once every caller is proven
  // SAFE. Unattributed credit (a reflective caller file, a type
  // reference no definition's uses place) stays live: fail-open,
  // never a new SAFE. Same-file private helpers of cascade-REVIEW
  // methods stay live under the FJ-7 non-private-root assumption;
  // proven-SAFE internal callers already exclude their helpers
  // from those roots, so internal chains lift through the
  // existing arity path.
  // JVM cascade static structure (batch 134): everything the
  // cascade needs that does not depend on deadFiles — the
  // reachability edges, supertype chains, module/library
  // classification, framework/test/benchmark/service roots and
  // the public-surface conduits — is built once per scan. The
  // fixpoint recomputes the cascade per iteration because
  // deadFiles grows; rebuilding the static structure each time
  // (supertype chains rescanned per candidate, module walks
  // per file) dominated junit5-scale scans. Per iteration only
  // the deadFiles-dependent parts run: top-level targets whose
  // file is not dead, string-mention roots, the reachability
  // walk and the result assembly.
  let jvmCascadeStatic = null;
  const buildJvmCascadeStatic = () => {
    const infoOf = (f) => files.get(f);
    const isJvm = (f) => {
      const info = infoOf(f);
      return info && info.parsed && (info.parsed.language === 'java' || info.parsed.language === 'kotlin');
    };
    const defFile = new Map();
    for (const [f, info] of files) {
      if (!info.parsed) continue;
      for (const d of info.parsed.definitions || []) defFile.set(d, f);
    }
    const keepFileMemo = new Map();
    const keepFile = (f) => {
      let keep = keepFileMemo.get(f);
      if (keep === undefined) {
        const info = infoOf(f);
        if (!info || !info.parsed) keep = false;
        else {
          const rel = info.rel;
          keep = TEST_FILE.test(rel) || TEST_DIR.test(rel) || CONFIG_FILE.test(rel)
            || inTestRoot(f)
            || (isManualScriptPath(rel) && !info.parsed.isScript)
            || frameworkKeepFile(rel, packsForFile(f)).length > 0;
        }
        // A not-compiled candidate is never a keep root:
        // the test runner and the framework only load
        // compiled classes (batch 144).
        if (notCompiled.has(f)) keep = false;
        keepFileMemo.set(f, keep);
      }
      return keep;
    };
    // JVM test source sets are live roots for the cascade even
    // where the grading keep rules do not KEEP them: Maven
    // failsafe runs src/it (*IT classes), Gradle runs
    // testFixtures and JMH source sets, Kotlin multiplatform
    // runs src/*Test. Their code executes under the test runner,
    // so a helper only they call is live (batch 133: WorkerIT in
    // src/it kept Worker.work live; without this the cascade
    // flagged it through a dead-looking IT method).
    const jvmTestSource = (rel, f) => !notCompiled.has(f) && (/(^|\/)src\/(it|integration[-_]?[Tt]est|testFixtures|jmh|androidTest)\//.test(rel)
      || /(^|\/)src\/[A-Za-z]*[Tt]est[A-Za-z]*\//.test(rel)
      || /(IT|Test|Tests|TestCase)\.(java|kt)$/.test(rel)
      || inTestRoot(f));
    // JVM module kind: the nearest ancestor directory holding a
    // pom.xml or a Gradle build file. A module with a build file
    // and no entry main / framework entry / Android component in
    // its main sources is a library module: its public API is
    // downstream-callable. Test files never make a module an
    // app — including a main method inside a declared test
    // root (batch 143): keepFile and jvmTestSource both read
    // the roots, so a moved test root's launcher cannot turn
    // a library module into an entry module and strip its
    // public-API conduit.
    const buildDirs = new Set();
    for (const f of discovery.allFiles || []) {
      const base = path.basename(f);
      // Gradle build files are not always named build.gradle:
      // settings can rename them per project (junit5's
      // junit-jupiter-api.gradle.kts via buildFileName), so any
      // *.gradle / *.gradle.kts except the settings file marks
      // a module directory (batch 133).
      if (base === 'pom.xml' || (/\.gradle(\.kts)?$/.test(base) && !/^settings\.gradle/.test(base))) {
        buildDirs.add(path.dirname(f));
      }
    }
    const moduleDirMemo = new Map();
    const moduleDirOf = (f) => {
      let dir = path.dirname(f);
      const walked = [];
      let found;
      for (;;) {
        if (moduleDirMemo.has(dir)) { found = moduleDirMemo.get(dir); break; }
        walked.push(dir);
        if (buildDirs.has(dir)) { found = dir; break; }
        if (dir === root || path.dirname(dir) === dir) { found = root; break; }
        dir = path.dirname(dir);
      }
      for (const d of walked) moduleDirMemo.set(d, found);
      return found;
    };
    const entryModules = new Set();
    for (const [f, info] of files) {
      // A bare custom set's launcher is a tool entry, not
      // the shipped artifact's entry point: it never
      // makes its module an entry module (batch 145).
      if (!isJvm(f) || notCompiled.has(f) || keepFile(f) || jvmTestSource(info.rel, f) || inCustomRoot(f)) continue;
      if ((info.parsed.definitions || []).some((d) => d.isEntryMain || d.isFrameworkEntry || d.androidComponent || d.isMainClass)) {
        entryModules.add(moduleDirOf(f));
      }
    }
    const isLibraryModule = (f) => {
      const m = moduleDirOf(f);
      return buildDirs.has(m) && !entryModules.has(m);
    };
    const classDefsByFile = new Map(); // file -> Map<className, def> (first wins)
    for (const [f, info] of files) {
      if (!info.parsed) continue;
      const byName = new Map();
      for (const d of info.parsed.definitions || []) {
        if (d.kind === 'class' && !byName.has(d.name)) byName.set(d.name, d);
      }
      classDefsByFile.set(f, byName);
    }
    const classDefOf = (f, d) => {
      if (!d.className) return null;
      const byName = classDefsByFile.get(f);
      return (byName && byName.get(d.className)) || null;
    };
    const isPublicSurface = (f, d) => {
      if (d.local || d.isParameter) return false;
      // @PublishedApi internal declarations are part of the
      // public ABI (binary-compatibility shims like
      // kotlinx-datetime's parseOrNullJvm): conduits like
      // public API (batch 133).
      if ((d.annotations || []).includes('PublishedApi')) return true;
      if (d.kind === 'class') return d.visibility === 'public';
      if (d.visibility !== 'public' && d.visibility !== 'protected') return false;
      if (!d.className) return true; // Kotlin top-level: the file facade is public
      const cls = classDefOf(f, d);
      return Boolean(cls && cls.visibility === 'public');
    };
    const reachEdges = new Map(); // callerDef -> Set<targetDef>
    const addEdge = (caller, target) => {
      if (!caller || !target || caller === target) return;
      if (!reachEdges.has(caller)) reachEdges.set(caller, new Set());
      reachEdges.get(caller).add(target);
    };
    // Top-level credit per target, kept unfiltered: whether the
    // crediting file is dead changes per fixpoint iteration.
    const creditedTopFiles = new Map(); // targetDef -> [file]
    for (const [target, rec] of jvmCreditedBy) {
      for (const caller of rec.defs) addEdge(caller, target);
      if (rec.topFiles.size) creditedTopFiles.set(target, [...rec.topFiles]);
    }
    // Same-file edges from the parsers' per-definition scopes:
    // name uses, refined by (name, arity) keys for methods.
    // Over-approximation by name is the fail-open direction.
    // Arity keys are parsed once per definition (batch 134):
    // the fit check then reads the parsed parts instead of
    // re-running the key regexes per (use, target) pair.
    const parseArityKey = (key) => {
      const m = key.match(/^(.+)\/(\d+|\*)(?:[@#].*)?$/);
      if (!m) return null;
      const parsed = { name: m[1], arity: m[2] === '*' ? '*' : parseInt(m[2], 10), ctorClass: null };
      if (m[1] === 'constructor') {
        const cm = key.match(/^constructor\/(\d+|\*)@(.+)$/);
        if (cm) parsed.ctorClass = cm[2];
      }
      return parsed;
    };
    const arityFitsParsed = (parsed, def) => {
      if (!parsed) return false;
      if (def.isConstructor) {
        if (parsed.name !== 'constructor') return false;
        if (parsed.ctorClass === null || parsed.ctorClass !== def.className) return false;
        return parsed.arity === '*' || parsed.arity === def.arity
          || (def.minArity !== undefined && parsed.arity >= def.minArity && (def.varargs || parsed.arity <= def.arity));
      }
      if (parsed.name !== def.name) return false;
      if (parsed.arity === '*') return true;
      const a = parsed.arity;
      if (def.minArity !== undefined) return a >= def.minArity && (def.varargs || a <= def.arity);
      return a === def.arity || (def.varargs && a >= (def.fixedArity || 0));
    };
    const staticTopTargets = new Set();
    const topTargetsByFile = new Map(); // file -> Set<def> its top-level code uses
    for (const [f, info] of files) {
      if (!isJvm(f)) continue;
      const defs = info.parsed.definitions || [];
      const byName = new Map();
      const ctorsByClass = new Map();
      for (const d of defs) {
        if (!byName.has(d.name)) byName.set(d.name, []);
        byName.get(d.name).push(d);
        if (d.isConstructor) {
          if (!ctorsByClass.has(d.className)) ctorsByClass.set(d.className, []);
          ctorsByClass.get(d.className).push(d);
        }
      }
      for (const d of defs) {
        const arityKeys = [...(d.usesArity || []), ...(d.usesArityScoped || [])];
        const keysByName = new Map();
        for (const k of arityKeys) {
          const parsed = parseArityKey(k);
          if (!parsed) continue;
          if (!keysByName.has(parsed.name)) keysByName.set(parsed.name, []);
          keysByName.get(parsed.name).push(parsed);
        }
        for (const u of d.uses || []) {
          for (const t of byName.get(u) || []) {
            if (t === d) continue;
            if (t.kind === 'method' && arityKeys.length > 0
              && !(keysByName.get(t.isConstructor ? 'constructor' : t.name) || []).some((p) => arityFitsParsed(p, t))) continue;
            addEdge(d, t);
          }
        }
        for (const p of keysByName.get('constructor') || []) {
          for (const t of ctorsByClass.get(p.ctorClass) || []) {
            if (arityFitsParsed(p, t)) addEdge(d, t);
          }
        }
        // A running member implies its class loaded: class-load
        // contexts (field initializers, static blocks) of a
        // reachable class run through the class definition's
        // attributed edges.
        if (d.className) {
          const cls = classDefOf(f, d);
          if (cls) addEdge(d, cls);
        }
      }
      for (const u of info.parsed.topLevelUses || []) {
        for (const t of byName.get(u) || []) {
          if (!topTargetsByFile.has(f)) topTargetsByFile.set(f, new Set());
          topTargetsByFile.get(f).add(t);
          // Top-level code in a not-compiled file never
          // runs; it seeds only once the file proves live
          // (implicit compilation, batch 144).
          if (!notCompiled.has(f)) staticTopTargets.add(t);
        }
      }
    }
    // Dispatch edges: a reachable base/interface method reaches
    // its overrides. Supertype chains resolve by simple name in
    // the same package first, then any package (over-approx).
    const classDefsByName = new Map(); // name -> [{ file, def }]
    const nestedClassDefsByOuter = new Map(); // outer className -> [{ file, def }]
    for (const [f, info] of files) {
      if (!isJvm(f)) continue;
      for (const d of info.parsed.definitions || []) {
        if (d.kind !== 'class') continue;
        if (!classDefsByName.has(d.name)) classDefsByName.set(d.name, []);
        classDefsByName.get(d.name).push({ file: f, def: d });
        if (d.className) {
          if (!nestedClassDefsByOuter.has(d.className)) nestedClassDefsByOuter.set(d.className, []);
          nestedClassDefsByOuter.get(d.className).push({ file: f, def: d });
        }
      }
    }
    const supertypeNamesMemo = new Map(); // `${package}|${className}` -> Set<name>
    const supertypeNamesOf = (f, className) => {
      const pkg = infoOf(f).parsed.packageName || '';
      const memoKey = `${pkg}|${className}`;
      let out = supertypeNamesMemo.get(memoKey);
      if (out) return out;
      out = new Set();
      const seen = new Set();
      const queue = [className];
      while (queue.length) {
        const cur = queue.pop();
        if (!cur || seen.has(cur)) continue;
        seen.add(cur);
        out.add(cur);
        const cands = classDefsByName.get(cur) || [];
        const samePkg = cands.filter((c) => (infoOf(c.file).parsed.packageName || '') === pkg);
        for (const c of (samePkg.length ? samePkg : cands)) {
          for (const s of c.def.supertypes || []) queue.push(s);
        }
        // Companion/nested class defs declared inside cur carry
        // supertypes for members the parser attributes to cur
        // itself (moshi's `companion object Factory :
        // JsonAdapter.Factory` inside ClassJsonAdapter: create's
        // className is ClassJsonAdapter, its dispatch base is
        // JsonAdapter.Factory.create). Their supertypes join
        // cur's chain (batch 133).
        for (const c of nestedClassDefsByOuter.get(cur) || []) {
          if ((infoOf(c.file).parsed.packageName || '') !== pkg) continue;
          for (const s of c.def.supertypes || []) queue.push(s);
        }
      }
      supertypeNamesMemo.set(memoKey, out);
      return out;
    };
    const methodsByName = new Map();
    for (const [f, info] of files) {
      if (!isJvm(f)) continue;
      for (const d of info.parsed.definitions || []) {
        if (d.kind !== 'method' || d.isConstructor || !d.className) continue;
        if (!methodsByName.has(d.name)) methodsByName.set(d.name, []);
        methodsByName.get(d.name).push({ file: f, def: d });
      }
    }
    const arityCompat = (a, b) => {
      if (a.arity === undefined || b.arity === undefined) return true;
      const fits = (x, y) => x === y || (b.minArity !== undefined && x >= b.minArity && (b.varargs || x <= b.arity));
      return fits(a.arity, b.arity) || fits(b.arity, a.arity);
    };
    for (const [, cands] of methodsByName) {
      for (const cand of cands) {
        const chain = supertypeNamesOf(cand.file, cand.def.className);
        for (const base of cands) {
          if (base === cand) continue;
          if (!arityCompat(base.def, cand.def)) continue;
          if (base.def.className !== cand.def.className && chain.has(base.def.className)) {
            addEdge(base.def, cand.def);
          } else if (base.def.className === cand.def.className && base.file === cand.file
            && base.def.abstract && cand.def.anonymousClass) {
            // Enum-constant bodies override the enum's abstract
            // methods under the enum's own class name (gson
            // LongSerializationPolicy.typeAdapter): the constant
            // body is an anonymous subclass, so a credited
            // abstract reaches it.
            addEdge(base.def, cand.def);
          }
        }
        // Expect/actual pairs: the compiler matches them across
        // source sets, so a reachable expect reaches its actuals.
        if (cand.def.actual) {
          for (const exp of cands) {
            if (exp.def.expect && arityCompat(exp.def, cand.def)) addEdge(exp.def, cand.def);
          }
        }
      }
    }
    // Property dispatch edges: a credited base property reaches
    // its overrides the same way (kotlinx-datetime's
    // builderRepresentation getters call Padding.toKotlinCode;
    // without the edge the getters look unreachable and the
    // helper cascades, batch 133).
    const varsByName = new Map();
    for (const [f, info] of files) {
      if (!isJvm(f)) continue;
      for (const d of info.parsed.definitions || []) {
        if (d.kind !== 'variable' || d.local || d.isParameter || !d.className) continue;
        if (!varsByName.has(d.name)) varsByName.set(d.name, []);
        varsByName.get(d.name).push({ file: f, def: d });
      }
    }
    for (const [, cands] of varsByName) {
      for (const cand of cands) {
        const chain = supertypeNamesOf(cand.file, cand.def.className);
        for (const base of cands) {
          if (base === cand || base.def.className === cand.def.className) continue;
          if (chain.has(base.def.className)) addEdge(base.def, cand.def);
        }
      }
    }
    // Overrides of external bases (stdlib or dependency
    // interfaces with no class definition in the scan —
    // KSerializer.deserialize, Any.toString) are dispatched by
    // code outside the scan: a reachable class reaches them.
    // Java has no override flag, so its Object/Comparable
    // contract names stand in (batch 133).
    for (const [, cands] of methodsByName) {
      for (const cand of cands) {
        const d = cand.def;
        const isContract = d.override
          || /^(toString|equals|hashCode|compareTo|compare|run|call)$/.test(d.name);
        if (!isContract) continue;
        const chain = supertypeNamesOf(cand.file, d.className);
        const hasInScanBase = cands.some((b) => b !== cand && b.def.className !== d.className && chain.has(b.def.className));
        if (hasInScanBase) continue;
        const cls = (classDefsByName.get(d.className) || []).find((c) => c.file === cand.file)
          || (classDefsByName.get(d.className) || [])[0];
        if (cls) addEdge(cls.def, d);
      }
    }
    // ServiceLoader providers are instantiated by the
    // platform by name — JupiterTestEngine and friends
    // are roots even though no code constructs them
    // (batch 133). Batch 148 gates the seeding on the
    // services file actually reaching a classpath:
    // discovery registers shipped providers as main
    // classes (effective resource roots, webapp
    // WEB-INF/classes, assembly, module-root and
    // no-build shapes) and test-classpath providers as
    // test-service classes, each resolved inside its own
    // module. Until then this reader seeded every
    // META-INF/services path in the scan — docs, a
    // replaced resource root, a nested testservices
    // directory — matched by simple name across modules,
    // so unshipped providers and same-named strangers
    // kept their helpers live. Picocli @Command classes
    // are likewise instantiated and invoked by the CLI
    // framework.
    // JUnit extension classes named in @ExtendWith(...) are
    // instantiated and invoked by the test engine by class
    // literal (ParameterizedTestExtension behind
    // @ParameterizedTest): roots like ServiceLoader providers
    // (batch 133).
    const extensionClasses = new Set();
    for (const [, info] of files) {
      if (!info.parsed) continue;
      for (const d of info.parsed.definitions || []) {
        if (!(d.annotations || []).includes('ExtendWith')) continue;
        for (const u of d.uses || []) if (u !== 'ExtendWith') extensionClasses.add(u);
      }
    }
    // Roots and conduits that do not depend on deadFiles. The
    // string-mention root (a name mentioned by a non-dead file)
    // is added per iteration in computeJvmCascade.
    const staticSeeds = new Set();
    for (const [f, info] of files) {
      if (!isJvm(f)) continue;
      const keep = keepFile(f) || jvmTestSource(info.rel, f);
      const library = isLibraryModule(f);
      // Benchmark harnesses invoke methods reflectively: JMH
      // @Benchmark methods, and Caliper-style classes (a
      // *Benchmark class whose own main hands the class to a
      // runner). Their methods are roots, or every helper only
      // a benchmark calls cascades (gson metrics, batch 133).
      const benchClasses = new Set();
      const mainClassNames = new Set();
      const testServiceClassNames = new Set();
      for (const d of info.parsed.definitions || []) {
        if (d.isEntryMain && /(Benchmark|Benchmarks)$/.test(d.className || '')) benchClasses.add(d.className);
        // Picocli instantiates @Command classes and invokes
        // their call/run methods reflectively.
        if (d.kind === 'class' && (d.annotations || []).includes('Command')) benchClasses.add(d.name);
        if (d.isMainClass) mainClassNames.add(d.name);
        if (d.isTestServiceClass) testServiceClassNames.add(d.name);
      }
      for (const d of info.parsed.definitions || []) {
        // A not-compiled candidate seeds nothing but
        // coverage: no entry main launches, no framework
        // loads it, and its public surface is not in the
        // artifact (batch 144). Coverage still seeds — an
        // executed candidate contradicts the proof and
        // fails open to normal grading.
        if (notCompiled.has(f)) {
          if (coverage && coverageDemotionReason(coverage, f, d, info.parsed)) staticSeeds.add(d);
          continue;
        }
        if (keep && !d.local) staticSeeds.add(d);
        if (d.isEntryMain || d.isFrameworkEntry || d.androidComponent || d.isMainClass) staticSeeds.add(d);
        // A registered launcher class is instantiated by
        // the JVM or its framework, which invokes its
        // non-private methods (a JavaFX start(), an agent
        // premain): they are roots, so what only they call
        // stays live (batch 144 — a not-compiled helper
        // only a launcher method calls is implicitly
        // compiled). Private methods seed nothing.
        if (d.kind === 'method' && d.visibility !== 'private' && d.className && mainClassNames.has(d.className)) staticSeeds.add(d);
        if (d.kind === 'method' && ((d.annotations || []).includes('Benchmark') || benchClasses.has(d.className))) staticSeeds.add(d);
        // A test-classpath provider is instantiated by the
        // test runner by name (batch 148): its members are
        // roots like test code, so what only they call
        // stays live. Shipped providers seed through the
        // main-class rules above.
        if (!d.local && d.className && testServiceClassNames.has(d.className)) staticSeeds.add(d);
        if (d.isTestServiceClass) staticSeeds.add(d);
        if (!d.local && d.className && extensionClasses.has(d.className)) staticSeeds.add(d);
        if (d.kind === 'method' && benchClasses.has(d.className)) staticSeeds.add(d);
        if (coverage && coverageDemotionReason(coverage, f, d, info.parsed)) staticSeeds.add(d);
        if (fwSymCached(f, info.rel, d.name, d.decorators, info.parsed.receiverAssignments, d, info.parsed.language).length > 0) staticSeeds.add(d);
        if (d.expectActual) staticSeeds.add(d);
        if (d.kind === 'method' && (d.implicitMethodSource || d.observesParameter)) staticSeeds.add(d);
        // Java serialization callbacks are invoked by the
        // serialization runtime via reflection (writeReplace
        // constructs the Ser proxy in kotlinx-datetime): roots
        // regardless of annotations (batch 133).
        if (d.kind === 'method' && /^(readObject|writeObject|readObjectNoData|readResolve|writeReplace|readExternal|writeExternal)$/.test(d.name)) staticSeeds.add(d);
        if (d.kind === 'method' && d.visibility === 'private' && (d.annotations || []).length > 0) staticSeeds.add(d);
        if (d.isConstructor && (d.classKind === 'enum_declaration' || d.classKind === 'enum_class')) staticSeeds.add(d);
        if (d.kind === 'class' && (d.classKind === 'enum_declaration' || d.classKind === 'enum_class')) staticSeeds.add(d);
        // The library conduit protects the shipped main
        // surface only: a bare custom set's public
        // members are not downstream-callable API, so
        // what only they call cascades (batch 145).
        if (library && isPublicSurface(f, d) && !inCustomRoot(f)) staticSeeds.add(d);
      }
    }
    return { infoOf, isJvm, defFile, reachEdges, creditedTopFiles, staticTopTargets, topTargetsByFile, staticSeeds };
  };
  const computeJvmCascade = () => {
    const result = new Map();
    result.reachableDefs = new Set();
    result.liveCandidateFiles = new Set();
    if ((!jvmCreditedBy || jvmCreditedBy.size === 0) && notCompiled.size === 0) return result;
    if (!jvmCascadeStatic) jvmCascadeStatic = buildJvmCascadeStatic();
    const { infoOf, isJvm, defFile, reachEdges, creditedTopFiles, staticTopTargets, topTargetsByFile, staticSeeds } = jvmCascadeStatic;
    // Not-compiled liveness (batch 144): a candidate file
    // is live when live code reaches one of its
    // definitions (javac implicitly compiles a referenced
    // excluded source) or a live file imports it (javac
    // needs the imported type). A live candidate's own
    // top-level code, string mentions and credits then
    // count like any compiled file's — iterate to a
    // fixpoint, since candidate liveness is monotonic.
    const liveCandidateFiles = new Set();
    const fileLive = (g) => !deadFiles.has(g) && (!notCompiled.has(g) || liveCandidateFiles.has(g));
    let reachableDefs = new Set();
    for (;;) {
      const seeds = new Set(staticSeeds);
      for (const t of staticTopTargets) seeds.add(t);
      for (const f of liveCandidateFiles) {
        for (const t of topTargetsByFile.get(f) || []) seeds.add(t);
      }
      for (const [target, gs] of creditedTopFiles) {
        if (gs.some((g) => fileLive(g))) seeds.add(target);
      }
      // Unattributed (reflective) credit from a live file
      // seeds a candidate target: the reflective caller
      // may load it, which implicitly compiles it.
      for (const [target, rec] of jvmCreditedBy || []) {
        if (!notCompiled.has(defFile.get(target))) continue;
        if ([...rec.unattributedFiles].some((g) => fileLive(g))) seeds.add(target);
      }
      // A definition whose name is string-mentioned by a
      // live file is a root (the mention may be a
      // reflective or framework reference). Memoized per
      // name for this round: file liveness is fixed
      // during the round. A not-compiled candidate's
      // definitions are never seeded by a mention: a
      // reflective load of an uncompiled class fails at
      // runtime (or resolves to a dependency's class,
      // which deleting this source cannot change), so
      // the mention demotes the candidate's findings to
      // REVIEW in grading instead of making it live —
      // and the exclude pattern naming the file in a
      // build file is the proof itself, never a
      // reference (batch 144).
      const mentionedLiveMemo = new Map();
      for (const [f, info] of files) {
        if (!isJvm(f) || notCompiled.has(f)) continue;
        for (const d of info.parsed.definitions || []) {
          if (d.local) continue;
          let live = mentionedLiveMemo.get(d.name);
          if (live === undefined) {
            live = false;
            for (const g of filesMentioning(d.name)) {
              if (fileLive(g)) { live = true; break; }
            }
            mentionedLiveMemo.set(d.name, live);
          }
          if (live) seeds.add(d);
        }
      }
      reachableDefs = new Set();
      const queue = [...seeds];
      while (queue.length) {
        const cur = queue.pop();
        if (reachableDefs.has(cur)) continue;
        reachableDefs.add(cur);
        for (const nxt of reachEdges.get(cur) || []) if (!reachableDefs.has(nxt)) queue.push(nxt);
      }
      let grew = false;
      for (const f of notCompiled.keys()) {
        if (liveCandidateFiles.has(f) || deadFiles.has(f)) continue;
        const info = infoOf(f);
        const hasReachable = Boolean(info && info.parsed
          && (info.parsed.definitions || []).some((d) => reachableDefs.has(d)));
        const hasLiveImporter = [...(importers.get(f) || new Set())]
          .some((g) => g !== f && fileLive(g));
        if (hasReachable || hasLiveImporter) { liveCandidateFiles.add(f); grew = true; }
      }
      if (!grew) break;
    }
    result.reachableDefs = reachableDefs;
    result.liveCandidateFiles = liveCandidateFiles;
    const depthMemo = new Map();
    const depthOf = (d, seen) => {
      if (depthMemo.has(d)) return depthMemo.get(d);
      if (seen.has(d)) return 1;
      seen.add(d);
      let depth = 1;
      const rec = jvmCreditedBy.get(d);
      if (rec) {
        for (const c of rec.defs) {
          if (deadFiles.has(defFile.get(c))) continue;
          depth = Math.max(depth, depthOf(c, seen) + 1);
        }
      }
      seen.delete(d);
      depthMemo.set(d, depth);
      return depth;
    };
    for (const [target, rec] of jvmCreditedBy) {
      const tf = defFile.get(target);
      if (!tf || !isJvm(tf)) continue;
      const liveCallerFiles = new Set();
      const deadCallerDefs = [];
      let hadCredit = false;
      for (const c of rec.defs) {
        const cf = defFile.get(c);
        if (!cf || cf === tf || deadFiles.has(cf)) continue;
        hadCredit = true;
        if (reachableDefs.has(c)) liveCallerFiles.add(cf);
        else deadCallerDefs.push(c);
      }
      for (const g of rec.topFiles) {
        if (g === tf || deadFiles.has(g)) continue;
        hadCredit = true;
        if (fileLive(g)) liveCallerFiles.add(g);
      }
      const unattributed = [...rec.unattributedFiles].some((g) => g !== tf && fileLive(g));
      if (unattributed) hadCredit = true;
      result.set(target, {
        unattributed,
        liveCallerFiles,
        hasLiveCaller: liveCallerFiles.size > 0 || unattributed,
        deadCallerDefs,
        deadCallerLabels: deadCallerDefs.map((c) => `${infoOf(defFile.get(c)).rel}:${c.name}`),
        hadCredit,
        depth: depthOf(target, new Set()),
      });
    }
    return result;
  };

  // The fixpoint peels one dead-file layer per iteration, so a chain
  // of N dead files needs N iterations to surface: the cap must cover
  // the longest possible chain. Every iteration that adds a dead file
  // adds at least one, and there are at most files.size dead files —
  // so files.size + 1 always suffices, and the loop still terminates.
  // A fixed cap of 6 silently truncated longer chains (batch 27: f7
  // and f8 of an 8-file chain got no finding at all).
  // The def-level cascade (batch 132) adds a second growth
  // dimension: an iteration that proves a new definition SAFE can
  // lift the REVIEW cap on its callees, one chain hop per pass in
  // the worst case — so the cap also covers the definition count,
  // and the loop continues while provenDeadDefs grows. Every
  // continuing iteration adds a dead file or a proven-dead
  // definition, so the loop still terminates.
  let totalDefs = 0;
  for (const [, info] of files) if (info.parsed) totalDefs += (info.parsed.definitions || []).length;
  const MAX_ITERATIONS = files.size + totalDefs + 1;
  let iteration = 0;
  while (iteration < MAX_ITERATIONS) {
    iteration += 1;
    const provenBefore = provenDeadDefs.size;
    gradeOnce(iteration);
    let addedDead = false;
    for (const f of findingsById.values()) {
      if (f.grade === 'SAFE' && f.category === 'file') {
        const abs = path.resolve(root, f.file);
        if (!deadFiles.has(abs)) { deadFiles.add(abs); addedDead = true; }
      }
    }
    if (addedDead || provenDeadDefs.size > provenBefore) continue;
    // No new dead file this pass: try to seed a dead import cycle
    // (batch 27). If seeding adds files, loop again so they get
    // their file findings; otherwise the fixpoint is done.
    const seeds = findCycleSeeds();
    if (seeds.size === 0) break;
    seededIteration = iteration;
    for (const s of seeds) { deadFiles.add(s); seededFiles.add(s); }
  }

  function gradeOnce(iteration) {
    // deadFiles grew since the last call (or this is the first call),
    // so per-(file, attr) attribute-reader results from the last call
    // are stale — drop them. The memo is rebuilt lazily within this call.
    attrReadMemo = new Map();
    // Def-level cross-file cascade (batch 132): recomputed per
    // iteration because deadFiles (a root/liveness input) grows.
    const defCascade = computeDefCascade();
    // JVM caller-def cascade (batch 133): same per-iteration
    // recompute; provenDeadDefs lifts its REVIEW cap as callers
    // prove SAFE across iterations.
    const jvmCascade = computeJvmCascade();
    for (const [file, info] of files) {
    const rel = info.rel;
    if (info.parseError) continue; // never flag what we could not parse
    const parsed = info.parsed;
    // Java utility classes (FJ-2, batch 10): a class whose direct
    // members are all static — no instance fields, no instance
    // methods. Members of nested or anonymous classes do not count
    // (their className is the nested class, or anonymousClass is
    // set), and constructors do not count (they are never static).
    // A stale parse without the `static` / `anonymousClass` fields
    // fails open: undefined static reads as an instance member, so
    // the class is not treated as a utility class.
    let javaUtilityClasses = null;
    if (parsed.language === 'java') {
      const hasInstanceMember = new Map(); // className -> boolean
      for (const d of parsed.definitions) {
        if (!d.className || d.anonymousClass) continue;
        if (d.kind === 'method' && !d.isConstructor && d.static !== true) hasInstanceMember.set(d.className, true);
        if (d.kind === 'variable' && !d.local && d.static !== true) hasInstanceMember.set(d.className, true);
        if (!hasInstanceMember.has(d.className)) hasInstanceMember.set(d.className, false);
      }
      javaUtilityClasses = new Set([...hasInstanceMember.entries()].filter(([, v]) => !v).map(([k]) => k));
    }
    const gitInfo = git.info.get(file);
    const covFile = covOf(file);
    const isEntry = discovery.entries.has(file);
    const entryReason = discovery.entries.get(file) || '';
    // Batch 119: the Gatsby registration kind for this file (a
    // page, a gatsby-node file, a theme shadow, ...) and, for a
    // shadow, the export names its counterpart declares. The
    // pack keeps only the exports the framework resolves in
    // that kind, so a dead export inside a live Gatsby entry
    // file still surfaces.
    const gatsbyKind = discovery.gatsbyEntryKinds ? discovery.gatsbyEntryKinds.get(file) : undefined;
    const gatsbyShadow = discovery.gatsbyShadowExports ? discovery.gatsbyShadowExports.get(file) : undefined;
    const isTest = TEST_FILE.test(rel) || TEST_DIR.test(rel)
      || ((parsed.language === 'java' || parsed.language === 'kotlin') && inTestRoot(file));
    const isConfig = CONFIG_FILE.test(rel);
    // A Kotlin script (.kts) is code with provable privates, not an
    // operator-invoked shell-style script: it grades through the
    // JVM branch like any Kotlin source, so the manual-script keep
    // does not apply to it.
    const isManualScript = isManualScriptPath(rel) && !(parsed && parsed.isScript);
    const fwReasons = frameworkKeepFile(rel, packsForFile(file));
    // A file defining a framework app object is an entry file (batch
    // 48): uvicorn / gunicorn loads the app by the "module:app"
    // string outside the repo, so the file is KEEP, hidden by
    // default — but its symbols are still graded normally (entry
    // semantics: keepFile, not keepSymbols, so a dead helper inside
    // main.py is still flagged).
    const appObjectReason = frameworkAppObjectReason(parsed.definitions, parsed.receiverAssignments, packsForFile(file));
    // Library vs app, per file: a published library's exports are public
    // API (REVIEW at most); an app repo's exported-but-uncalled symbols
    // may be SAFE. Unknown (no manifest signal) keeps the old behaviour.
    const kind = discovery.fileKind ? discovery.fileKind(file) : (isLibrary ? 'library' : 'unknown');
    // The FILE is kept when it is an entry point / test / config / framework
    // file. But symbols inside an entry file are graded normally — a dead
    // helper inside main.py is still dead. Only test / config / framework
    // files keep their symbols, because those symbols are resolved by the
    // framework or test runner, not by imports. Manually-run scripts
    // (scripts/ or tools/) keep their symbols too: their functions are
    // invoked by the operator, not by the import graph — see
    // isManualScriptPath in discover.js. A function's own locals are the
    // exception (batch 81): a local variable is only readable inside its
    // function, and an undecorated nested function has no registration
    // path without a reference — so the symbol branch below lets those
    // grade normally instead of keeping them.
    const keepFile = isEntry || isTest || isConfig || fwReasons.length > 0 || !!appObjectReason;
    const keepSymbols = isTest || isConfig || isManualScript || fwReasons.length > 0;
    // In a later cascade pass, a file already graded SAFE-dead keeps its
    // iteration-1 findings; re-grading its symbols would only add noise
    // inside an already-dead file. Exception (batch 27): a file seeded
    // as a dead cycle gets its symbols graded once, in the iteration
    // right after seeding — the pass where its importers are dead but
    // it was not dead yet, matching a chain file's symbols.
    const alreadyDeadFile = deadFiles.has(file) && !(seededFiles.has(file) && iteration === seededIteration + 1);

    const evidenceBase = {
      gitAgeDays: gitInfo ? gitInfo.ageDays : null,
      gitLastCommit: gitInfo ? gitInfo.lastCommit : null,
      gitCommits: gitInfo ? gitInfo.commits : null,
      coveragePct: covFile ? covFile.pct : null,
      coverageSource: covFile ? (covFile.source || null) : null,
    };

    // ---- Dead file ----
    // Importers that are themselves dead do not keep a file alive: if
    // the only importer of B is dead file A, B is dead in the same run.
    // A file importing itself does not keep itself alive either: the
    // import is circular, and reachability already says the file is
    // unreachable (batch 27 — a self-loop file whose stem is
    // string-mentioned got no finding at all: not seedable, and its
    // own import counted as a live importer). Other importers still
    // count normally.
    const liveImporters = [...(importers.get(file) || new Set())].filter((f) => f !== file && !deadFiles.has(f));
    const importerCount = liveImporters.length;
    // Not-compiled verdict for this file (batch 144): a
    // candidate the cascade could not reach from live
    // code and no live file imports is dead on the build
    // proof alone.
    const ncInfo = notCompiled.get(file) || null;
    const ncDeadFile = Boolean(ncInfo && !jvmCascade.liveCandidateFiles.has(file));
    const ncLiveStringRefs = () => {
      const refs = new Set();
      // A build file's mention (the exclude pattern, a
      // launcher name) is not a reflective reference to a
      // not-compiled file (batch 144).
      const liveRef = (g) => g !== file && !deadFiles.has(g)
        && !(notCompiled.has(g) && !jvmCascade.liveCandidateFiles.has(g))
        && !(path.basename(g) === 'pom.xml' || /\.gradle(\.kts)?$/.test(path.basename(g)));
      for (const g of filesMentioningFile(file)) if (liveRef(g)) refs.add(relOf(g));
      for (const d of parsed.definitions) {
        if (d.local || d.kind === 'method') continue;
        if (d.className && d.className !== d.name) continue;
        for (const g of filesMentioning(d.name)) if (liveRef(g)) refs.add(relOf(g));
      }
      return [...refs];
    };
    // JVM files are never dead-file candidates: imports name
    // packages, not files, and same-package references need no
    // import at all, so no Java/Kotlin file can be proven
    // unimported (whole dead classes are out of scope). Symbol
    // findings inside JVM files still apply.
    const isJavaFile = info.parsed && (info.parsed.language === 'java' || info.parsed.language === 'kotlin');
    // A `.svelte` file never gets a file finding of its own (batch
    // 64): it carries no definitions, and a component can be loaded
    // dynamically (`<svelte:component>`, a variable dynamic import)
    // with no static edge — flagging an unimported component SAFE
    // would be a false positive the graph cannot rule out. The file
    // still contributes its script imports, which is what this batch
    // is for; and it still counts as a live importer of the modules
    // it imports (it never enters deadFiles).
    // A template-bearing `.gjs` / `.gts` file follows the same rule
    // (batch 71) ONLY on the import-only salvage path (batch 72):
    // it carries no definitions, and a component can be loaded by
    // the Ember resolver or invoked dynamically with no static edge.
    // A transformed file (the normal path since batch 72) has real
    // definitions and exports, so it grades like plain JS/TS — a
    // dead component surfaces (REVIEW in a library, KEEP in an
    // Ember app, SAFE in a plain package). A template-less `.gjs` /
    // `.gts` file is fully parsed and graded like plain JS/TS (see
    // parse-gjs.js).
    const isSvelteFile = info.parsed && info.parsed.isSvelteFile === true;
    // Batch 119: an `.mdx` file never gets a file finding (the
    // `.svelte` ruling): MDX content is rendered through GraphQL
    // by templates that never import it, so an unimported `.mdx`
    // file cannot be proven dead from the import graph. Its
    // imports still edge (src/parse-mdx.js), so a component only
    // an MDX page imports stays live.
    const isMdxFile = info.parsed && info.parsed.isMdxFile === true;
    const gjsImportOnly = info.parsed && info.parsed.gjsImportOnly === true;
    // `isGjsFile` is still needed below: the dead-import skip applies
    // to every template-bearing file, transformed or salvaged, since
    // its imports may be used in the `<template>` markup.
    const isGjsFile = info.parsed && info.parsed.isGjsFile === true;
    // A `.pyi` type stub is never a dead-file candidate (batch 75):
    // it describes a compiled module that exists whether or not this
    // repo imports it, so an unimported stub is not dead code — it is
    // the public API surface of shipped compiled code. Its symbols
    // still grade below, floored at REVIEW.
    const isPyiFile = file.endsWith('.pyi');
    // A not-compiled JVM file is the one JVM file that
    // CAN be proven dead as a file (batch 144): the proof
    // is the build's root model, not the import graph.
    // Coverage, a live string mention, or an author
    // suppression marker demote it to REVIEW.
    if (isJavaFile && ncDeadFile) {
      const refs = ncLiveStringRefs();
      const covered = covFile && covFile.pct > 0;
      const hasMarker = parsed.definitions.some((d) => suppressionMarker(srcLinesFor(file), d, true));
      const grade = refs.length || covered || hasMarker ? 'REVIEW' : 'SAFE';
      add({
        category: 'file', file: rel, symbol: null, grade,
        startLine: 1, endLine: null, size: info.size,
        reason: covered
          ? `not compiled: ${ncInfo.detail} — but ${covFile.pct}% of its lines are covered by tests, so something may execute it`
          : hasMarker
            ? `not compiled: ${ncInfo.detail} — but a member is author-marked intentional; review before deleting`
            : refs.length
              ? `not compiled: ${ncInfo.detail} — but referenced by name as a string elsewhere`
              : `not compiled: ${ncInfo.detail} — no live code references it, so deleting it cannot change the build`,
        evidence: {
          importers: 0, reachable: false, stringRefs: refs,
          notCompiled: { module: ncInfo.module, kind: ncInfo.kind, detail: ncInfo.detail },
          ...evidenceBase,
        },
        deleteDiff: `delete ${rel} (${info.size} bytes)`,
      });
    }
    if (!isJavaFile && !isSvelteFile && !isMdxFile && !gjsImportOnly && !isPyiFile && !reachable.has(file) && importerCount === 0) {
      if (keepFile) {
        // KEEP findings are recorded but hidden by default.
        add({
          category: 'file', file: rel, symbol: null, grade: 'KEEP',
          startLine: 1, endLine: null, size: info.size,
          reason: isEntry ? `entry point: ${entryReason}` : isTest ? 'test file' : isConfig ? 'config file' : fwReasons[0] || appObjectReason,
          evidence: { importers: 0, reachable: false, ...evidenceBase },
        });
      } else {
        // A file is string-referenced only when a string names the
        // file BY PATH (batch 31) — a bare stem token is not a file
        // reference: an import of another file with the same stem
        // ('@/components/common/Link'), a package name ('react'), or
        // a UI label ("Link" in a translation file, `title: 'Link'`)
        // all used to keep genuinely dead files at REVIEW. See
        // filesMentioningFile in src/graph.js for what counts.
        const stringRefs = filesMentioningFile(file);
        // String mentions from dead files do not keep a file alive either
        // (dynamic.js mentioning './lazy-target.js' in a string is dead
        // code mentioning dead code) — but they are the cascade trail.
        const deadStringRefs = [...stringRefs].filter((f) => deadFiles.has(f));
        const mentionedElsewhere = [...stringRefs].filter((f) => f !== file && !deadFiles.has(f));
        // A file is also string-referenced when any of its symbols is
        // mentioned by name elsewhere (e.g. a config naming a handler).
        // Only top-level symbols count: a local (a `const url` inside a
        // component) is not the file's public name, and its mentions in
        // unrelated files are coincidences — umami's SettingsButton.tsx
        // was kept at REVIEW by its local `url` matching 116 files,
        // though neither the file nor the component is referenced
        // anywhere. Locals never keep a file alive. Neither do class
        // members (batch 27): a method or class-body attribute is not
        // the file's public name either — a bare string "url" can
        // never load the file that defines `Widget.url()` — so methods
        // (kind 'method', JS/TS/Python/Java alike) and any definition
        // carrying a className (Python class-body variables, Java
        // fields) are skipped here too. A type alias or interface
        // stays: it IS a top-level definition. Only the file-level
        // loop changes; the member's own symbol finding still grades
        // on its own evidence (methods are REVIEW at most).
        const symbolStringRefs = [];
        const deadSymbolStringRefs = [];
        for (const d of parsed.definitions) {
          if (d.local) continue;
          if (d.kind === 'method' || d.className) continue;
          // A module-private definition is not the file's public
          // name either: a string naming it cannot load the file
          // (stringCannotReach). An exported symbol's mention
          // still keeps the file at REVIEW.
          if (stringCannotReach(parsed, d)) continue;
          const hits = [...filesMentioning(d.name)];
          for (const h of hits) {
            if (h === file) continue;
            if (deadFiles.has(h)) deadSymbolStringRefs.push(relOf(h));
            else symbolStringRefs.push(relOf(h));
          }
        }
        const allStringRefs = [...new Set([...mentionedElsewhere.map((f) => relOf(f)), ...symbolStringRefs])];
        if (allStringRefs.length > 0) {
          add({
            category: 'file', file: rel, symbol: null, grade: 'REVIEW',
            startLine: 1, endLine: null, size: info.size,
            reason: 'no importers, but referenced by name as a string elsewhere',
            evidence: { importers: 0, reachable: false, stringRefs: allStringRefs, ...evidenceBase },
          });
        } else {
          // Public API of a published library: a file with no importers
          // could still be part of the public surface.
          // Coverage demotes a dead file the same way it demotes a dead
          // symbol (see below): lines executed with no importers means
          // something runs this file (a script entry, dynamic loading,
          // or stale coverage data) — REVIEW, never SAFE.
          const covered = covFile && covFile.pct > 0;
          const grade = kind === 'library' || covered ? 'REVIEW' : 'SAFE';
          // A file with 0% coverage is corroborated dead by a second,
          // independent observation (no importers AND nothing ran it
          // in the covered runs) — evidence only, the grade stays
          // SAFE and the flag is the same one symbol findings carry.
          const fileCorroborated = grade === 'SAFE' && covFile && covFile.linesTotal > 0 && covFile.pct === 0;
          const finding = withCorroboration({
            category: 'file', file: rel, symbol: null, grade,
            startLine: 1, endLine: null, size: info.size,
            reason: kind === 'library'
              ? 'no importers, but this is a published library — public surface, review before deleting'
              : covered
                ? `no importers, but ${covFile.pct}% of its lines are covered by tests — something executes this file`
                : 'no importers, not an entry point, not referenced by name anywhere',
            evidence: { importers: 0, reachable: false, stringRefs: [], ...evidenceBase },
            deleteDiff: `delete ${rel} (${info.size} bytes)`,
          }, fileCorroborated, CORROBORATED_FILE_SUFFIX);
          if (iteration > 1 && grade === 'SAFE') {
            const via = [...new Set([
              ...[...(importers.get(file) || new Set())].filter((f) => deadFiles.has(f)).map((f) => relOf(f)),
              ...deadStringRefs.map((f) => relOf(f)),
              ...deadSymbolStringRefs,
            ])];
            finding.evidence = { ...finding.evidence, cascade: { iteration, via } };
          }
          add(finding);
        }
      }
    }
    if (alreadyDeadFile) continue;

    // ---- Dead symbols (functions / classes / variables / types / exports) ----
    const usageMap = symbolUsage.get(file) || new Map();
    // Names with at least one @overload-decorated definition form an
    // overload group: the stubs are type information and the
    // implementation is invoked through the overloaded name.
    const overloadedNames = new Set();
    for (const d of parsed.definitions) {
      if ((d.decorators || []).some((dec) => /(^|[@.])overload\b/.test(dec))) overloadedNames.add(d.name);
    }
    // Import bindings (const x = require('...') / import x from '...') are
    // covered by the dead-import findings below, not as dead symbols.
    // Identity is by RANGE OVERLAP, not by name (batch 27): the old
    // name-based skip swallowed every same-named definition — a
    // module-level assignment shadowing a Python import, a nested
    // function, a shadowing local, a re-exported local — none of which
    // is the binding. A definition IS the binding only when it is a
    // variable declarator whose source range overlaps the import
    // statement's range for the same local. The two range shapes differ
    // by form — `const bar = require(...)` records the declarator
    // range around the require call, a multi-line destructured require
    // records the name inside the statement range — so overlap (not
    // containment) is the predicate. Python imports record no
    // definitions at all, so the skip naturally never fires there; a
    // Python one-liner (`from x import helper; helper = 5`) is disjoint
    // by construction, since the assignment starts after the import
    // statement ends.
    const rangesOverlap = (a, b) => a.startIndex <= b.endIndex && a.endIndex >= b.startIndex;
    const importBindingDefs = new Set();
    for (const imp of parsed.imports) {
      if (!imp.range) continue;
      for (const n of imp.names || []) {
        for (const d of parsed.definitions) {
          if (d.kind !== 'variable' || d.name !== n.local || !d.range) continue;
          if (rangesOverlap(d.range, imp.range)) importBindingDefs.add(d);
        }
      }
    }
    // A Kotlin top-level function is a function, not a method: it
    // belongs to no class. (The parser records it as kind 'method'
    // so the JVM grading branch handles it uniformly.)
    const categoryOf = (kind, def) => (parsed.language === 'kotlin' && kind === 'method' && def && !def.className && !def.isConstructor
      ? 'function'
      : ({ function: 'function', class: 'class', type: 'type', variable: 'variable', method: 'method' }[kind] || 'function'));
    // ---- Same-file cascade: per-definition reference scopes ----
    // A symbol is kept alive by same-file use only when the use comes
    // from live code. The parsers record, per definition, the names
    // referenced inside its body (`uses`) plus the names referenced by
    // top-level code (`topLevelUses`, which runs on import). Liveness
    // is reachability from live roots over that definition graph:
    // top-level uses, live cross-file uses, framework-kept definitions
    // (they run via framework dispatch), dunder methods (they run
    // implicitly when their class is constructed), and exported
    // definitions of a library / public-API file (downstream code may
    // call them, and through them their helpers). A name used only
    // inside another dead definition — or only by itself, as in pure
    // recursion — is not reachable and is graded on its own evidence.
    // Reachability also catches dead cycles (mutual recursion with no
    // entry point), which a purely iterative cascade cannot see. When
    // the parsers predate scopes (stale cache), fall back to the old
    // file-level same-file flag — fail-open, never a new SAFE.
    // Limitation, stated honestly: names are matched, not bindings, so
    // a parameter or local that shadows a top-level name still counts
    // as a use of it (a false negative, never a false SAFE).
    //
    // Liveness is tracked per DEFINITION, not per name: two definitions
    // may share a name — a module-level const and a method of the same
    // name (NestJS `missingFile`: the const at line 61 and the
    // NodeStreamController route handler at line 694) — and the old
    // name-keyed graph merged them into one node. The kept method is a
    // conduit, not a live root, so the shared name was deleted from the
    // live set and the const it alone uses looked dead. Per-definition
    // nodes keep the method's conduit status from deleting the const's
    // liveness: the method still gets its own REVIEW finding, the const
    // is live through the method. Name resolution inside the graph is
    // still by name (a use of `foo` reaches every definition named
    // `foo`), so the only change is which definitions a kept-but-unreached
    // name takes down with it: none that it does not own.
    const scopes = Array.isArray(parsed.topLevelUses);
    // Kotlin internal tier (batch 128): an internal member is
    // SAFE-eligible when its module is proven complete (above) or
    // its effective visibility is private — an internal member of
    // a private or local class cannot be reached outside this
    // file, whatever the module boundary. Overrides and open /
    // interface members stay REVIEW: dispatch through a supertype
    // and module-local overrides make deletion unsafe. A missing
    // `open` flag (stale parse) is never eligible — fail-open.
    const ktModule = parsed.language === 'kotlin' ? kotlinModuleState(file) : null;
    const ktModuleProven = Boolean(ktModule && ktModule.proven);
    const ktClassDefs = parsed.language === 'kotlin'
      ? parsed.definitions.filter((d) => d.kind === 'class') : [];
    const ktEffectivePrivate = (def) => ktClassDefs.some((c) => c !== def
      && (c.visibility === 'private' || c.local)
      && c.range.startIndex <= def.range.startIndex
      && def.range.endIndex <= c.range.endIndex);
    const ktInternalEligible = (def) => parsed.language === 'kotlin'
      && def.visibility === 'internal' && !def.local
      && def.override !== true && def.open === false
      && def.classKind !== 'interface'
      && (ktModuleProven || ktEffectivePrivate(def));
    const ktInternalProofLabel = (def) => (ktModuleProven
      ? 'in a proven-complete module'
      : 'inside a private class, so effectively private');
    let sameFileLiveDefs = null;
    // Definitions live code (or a kept conduit: framework dispatch,
    // exported public API, a test/config file) actually reaches in
    // this file, plus each method's enclosing class and the users
    // of each name — used below to name the unreached users behind
    // a cascade finding instead of claiming 0 callers. Null on a
    // stale parse without scopes: no naming, fail-open.
    let sameFileReachedDefs = null;
    let enclosingClassByMethod = null;
    let usersByName = null;
    // Java bare-use channel (parse-java.js pass 4): definition ->
    // Set<names it reads by bare identifier>. Null when the parse
    // predates the channel (stale cache) — the field rule below then
    // falls back to the old scope-based flag, fail-open.
    let defBareUses = null;
    // Java arity channel: the set of live definitions whose bodies can
    // keep a private method alive, and the (name, arity) liveness test
    // for a private method / constructor. See the assignment below.
    // Definition-based, not name-based: a dead private overload that
    // shares a live method's name must not contribute its own calls —
    // its callee would otherwise look live through a method that
    // never runs (batch 27: ArityA helper).
    let javaLiveScopeDefs = null;
    let javaArityIsLive = null;
    // Java assumed-live roots (non-private methods, classes) that
    // live code actually uses — see the assignment below.
    let javaUsedByLive = null;
    // Live class names, populated by the same-file cascade below and
    // read by the grading loop after it (the public-surface rule for
    // class attributes). Declared here so it survives the `if (scopes)`
    // block; on a stale parse cache it stays empty and the rule below
    // never fires — fail-open, never a new SAFE.
    let liveClassNames = new Set();
    if (scopes) {
      const defsByName = new Map(); // name -> definitions with that name
      for (const d of parsed.definitions) {
        if (!defsByName.has(d.name)) defsByName.set(d.name, []);
        defsByName.get(d.name).push(d);
      }
      const defUses = new Map(); // definition -> Set<used names>
      for (const d of parsed.definitions) defUses.set(d, new Set(d.uses || []));
      if (Array.isArray(parsed.topLevelBareUses)) {
        defBareUses = new Map(); // definition -> Set<bare-read names>
        for (const d of parsed.definitions) defBareUses.set(d, new Set(d.bareUses || []));
      }
      // Live roots: top-level code (runs on import) and live
      // cross-file uses. A kept definition is a CONDUIT, not a live
      // root: it still gets its own KEEP / REVIEW finding, but the
      // names it uses stay alive through it (a framework-dispatched
      // handler really runs, and a public-API function may be called
      // by downstream code). So liveness is reachability from the live
      // roots UNION reachability from the kept definitions, minus the
      // kept definitions themselves unless a live root reaches them.
      // Without that last step, every exported-but-never-imported
      // function vanished from the report instead of being REVIEW.
      const liveRootNames = new Set(parsed.topLevelUses || []);
      const isJvmFile = parsed.language === 'java' || parsed.language === 'kotlin';
      for (const [name, u] of usageMap) {
        // Def-level seeding (batch 132): when every definition
        // with this name is cascade-eligible and its cross-file
        // credit is fully attributed, the name is a live root
        // only when a reachable definition (or live top-level
        // code) actually uses it — a dead definition in a live
        // file no longer seeds its cross-file callees as live.
        // Any unattributed credit, or a same-named method/local
        // the name-keyed channels cannot tell apart, keeps the
        // old file-level seeding (fail-open).
        if (!isJvmFile) {
          const nameDefs = defsByName.get(name) || [];
          const eligible = nameDefs.filter((d) => defCascade.has(d));
          if (nameDefs.length > 0 && eligible.length === nameDefs.length
            && eligible.every((d) => !defCascade.get(d).unattributed)) {
            if (eligible.some((d) => defCascade.get(d).hasLiveCrossCaller)) liveRootNames.add(name);
            continue;
          }
        }
        const liveImporters = [...u.importedBy].filter((f) => !deadFiles.has(f));
        const liveCallers = [...u.calledIn].filter((f) => f !== file && !deadFiles.has(f));
        if (liveImporters.length > 0 || liveCallers.length > 0) liveRootNames.add(name);
      }
      const liveRootDefs = new Set();
      for (const name of liveRootNames) for (const d of defsByName.get(name) || []) liveRootDefs.add(d);
      if (isJvmFile && jvmCredited) {
        // JVM cross-file credit is per-definition (graph.js
        // jvmCredited), but usageMap is keyed by name: seeding
        // roots by name makes every same-named definition a root,
        // so crediting Widget.size also seeded DeadWidget.size as
        // live and its REVIEW vanished (batch 127 probe). Re-seed
        // the cross-file part per definition: drop the name-keyed
        // roots that came only from calledIn, then add exactly
        // the credited definitions with a live caller. Top-level
        // uses and importer roots stay name-keyed (JVM imports
        // resolve to no file edge, so importedBy is empty here).
        const nameSeeded = new Set();
        for (const name of liveRootNames) {
          if ((parsed.topLevelUses || []).includes(name)) continue;
          for (const d of defsByName.get(name) || []) nameSeeded.add(d);
        }
        for (const d of nameSeeded) liveRootDefs.delete(d);
        for (const d of parsed.definitions) {
          // Caller-def seeding (batch 133): when the definition's
          // cross-file credit is fully attributed, it is a live
          // root only when a reachable caller definition (or a
          // live top-level edge) uses it — a dead definition in a
          // live file no longer seeds its cross-file callees.
          // Unattributed credit keeps the file-level seeding.
          const cascadeInfo = jvmCascade.get(d);
          if (cascadeInfo && !cascadeInfo.unattributed) {
            if (cascadeInfo.hasLiveCaller) liveRootDefs.add(d);
            continue;
          }
          const callers = jvmCredited.get(d);
          if (callers && [...callers].some((f) => f !== file && !deadFiles.has(f))) liveRootDefs.add(d);
        }
      }
      // Java: seed the live roots with the file's own non-private
      // methods. Java has no import resolution (graph.js never
      // resolves a fully-qualified class-name import to a file edge),
      // so usageMap carries no cross-file Java callers and the roots
      // above are ~only topLevelUses — usually empty. A non-private
      // method is reachable from outside this file (the tool already
      // grades it REVIEW as such), so its callees are live: the BFS
      // below propagates liveness transitively through same-file
      // calls, and the arity-aware javaArityIsLive() stays the
      // decider for private methods. Without this, every helper
      // called only from a non-private method of a package-private
      // class looked dead (FJ-7 / FJ-9): the method-conduit rule
      // only fires when the enclosing class is live, and a
      // package-private class never is. The parser records only
      // 'private' / 'public' / 'package' — a protected method has no
      // public modifier, so it lands in 'package', and every
      // non-'private' value is a live root here. Constructors count
      // too: a non-private constructor really runs from outside.
      // Seeded per DEFINITION, not per name: a private overload
      // sharing a public method's name must not become a root — its
      // liveness is decided by the arity check, and a dead private
      // overload must not rescue its own callees.
      if (parsed.language === 'java' || parsed.language === 'kotlin') {
        for (const d of parsed.definitions) {
          // A proven-module internal method is NOT an assumed-live
          // root (batch 128): every caller it can have is inside
          // the scanned module, so its liveness is decided by the
          // arity channel and cross-file credit, like a private
          // method's. Unproven internal methods keep the root.
          if (d.kind === 'method' && d.visibility !== 'private' && !ktInternalEligible(d)) liveRootDefs.add(d);
          // A framework entry function (batch 130: a Ktor module
          // named in application.conf) is invoked by the framework,
          // so its callees are live even when it is a proven-module
          // internal the root rule above excludes.
          if (d.isFrameworkEntry) liveRootDefs.add(d);
          // Kotlin top-level properties: a non-private top-level
          // val/var may be read from any file in its module (or
          // another), and its initializer runs when the file facade
          // class loads — so it is a live root like a non-private
          // method, and the helpers its initializer calls are live
          // through it. The property itself keeps its REVIEW
          // finding unless live code reads it (jvmUsedByLive).
          if (parsed.language === 'kotlin' && d.kind === 'variable' && !d.local && !d.className && d.visibility !== 'private' && !ktInternalEligible(d)) liveRootDefs.add(d);
          // A non-private Kotlin property with a getter/setter:
          // the accessor runs on every read/write, including reads
          // from other files this tool cannot credit yet, so the
          // property is a live root and its accessor's callees are
          // live through it (okio CipherFactory: encrypt's getter
          // calls create(), which calls newCipher()). A private
          // property's accessor runs only on in-file reads, which
          // the bare channel already decides.
          if (parsed.language === 'kotlin' && d.kind === 'variable' && !d.local && d.hasAccessor && d.visibility !== 'private' && !ktInternalEligible(d)) liveRootDefs.add(d);
          // A class's field initializers and static blocks run when
          // the class loads, and the tool never proves a class dead
          // (whole dead classes are out of scope) — so the class
          // definition is a live root too, and the helpers its
          // initializers call, and the constants they read, are live
          // through it (FJ-7 / FJ-9: a method ref in a static
          // converter registry, a predicate built in a field
          // initializer, a constant read only in another constant's
          // initializer). The class itself keeps its REVIEW finding
          // unless live code uses it — see javaUsedByLive below.
          if (d.kind === 'class') liveRootDefs.add(d);
        }
      }
      // A method is a conduit too: the tool deliberately never proves
      // a method dead (methods are REVIEW at most — objects, tests and
      // frameworks call them through dispatch the static graph cannot
      // see), so a method's callees must not be provable dead through
      // it either. Without this, every helper called only from methods
      // of a live class looked dead: Click's _normalize_opt (called
      // from Parser methods), FastAPI's _dependency_semaphores (read in
      // a method), Flask's _got_registered_once, axios's normalizeDate
      // (called from a VitePress transform method) all went SAFE.
      // Narrowed (batch 4): a method is a conduit only when its
      // enclosing class is live. A method of a dead class — a class
      // nothing ever constructs, imports, or references — never runs,
      // so the helper it alone calls is dead too, and a dead method
      // forwarding to another method no longer rescues that target
      // either. The enclosing class is found by range containment (a
      // method's range sits inside its class's range), so this works
      // for JS and Python alike with no parser change. When no
      // enclosing class can be found (an object-literal method, a
      // class expression the parser did not record), the method stays
      // a conduit: fail-open, never a new SAFE. Class liveness comes
      // from the live roots, the kept (non-method) definitions, and —
      // by the fixpoint below — the classes kept-method conduits
      // reach: a class is live when live code references it, when it
      // is itself kept (framework / exported public API), when a kept
      // definition reaches it (a framework handler that instantiates
      // it really runs), or when a method of a live class reaches it
      // (that method really runs, so the class it builds really
      // exists). The cost of the old rule was false negatives —
      // helpers used only by methods of a dead class stayed hidden.
      // That is now fixed for the known-class case; the unknown-class
      // case keeps the safe direction.
      const classDefs = parsed.definitions.filter((d) => d.kind === 'class');
      const enclosingClassName = (def) => {
        let best = null;
        for (const c of classDefs) {
          if (c.range.startIndex <= def.range.startIndex && def.range.endIndex <= c.range.endIndex) {
            if (!best || (c.range.endIndex - c.range.startIndex) < (best.range.endIndex - best.range.startIndex)) best = c;
          }
        }
        return best ? best.name : null;
      };
      // Enclosing class per method, computed once per file (batch 34):
      // keepDef below is called once per definition per fixpoint round,
      // and the old code rescanned every class for every method on
      // every round. Only methods are mapped — keepDef never asks
      // about another kind, and a method is always present.
      const enclosingClassByDef = new Map();
      for (const d of parsed.definitions) {
        if (d.kind === 'method') enclosingClassByDef.set(d, enclosingClassName(d));
      }
      enclosingClassByMethod = enclosingClassByDef;
      usersByName = new Map(); // used name -> definitions using it
      for (const d of parsed.definitions) {
        for (const u of defUses.get(d) || []) {
          if (!usersByName.has(u)) usersByName.set(u, []);
          usersByName.get(u).push(d);
        }
      }
      // Kept for a reason other than "is a method": framework dispatch,
      // a model field, declaration merging, an overload group, a dunder,
      // or exported public API. Methods are added by keepDef below,
      // once their enclosing class is known to be live.
      // Java: a method with any annotation (@PostConstruct, @Scheduled,
      // ...) runs by framework dispatch, an @Override method runs when
      // the supertype method is invoked, and a method of an anonymous
      // class (Runnable.run, ActionListener.actionPerformed) runs by
      // interface dispatch, never by name — all three are conduits.
      const baseKeepDef = (d) => keepSymbols
        || fwSymCached(file, rel, d.name, d.decorators, parsed.receiverAssignments, d, parsed.language).length > 0
        || frameworkEntryKindKeep(gatsbyKind, d, allPacks, gatsbyShadow) !== null
        || isStoryExport(file, d)
        || isToolConfigExport(file, d)
        || isOrmExport(file, d)
        || isWxtMain(file, d)
        || isPlasmoExport(file, d)
        || d.frameworkField || d.ambient || overloadedNames.has(d.name)
        || (parsed.dunder && parsed.dunder.has(d.name))
        || (d.kind === 'method' && d.name.startsWith('__'))
        || ((parsed.language === 'java' || parsed.language === 'kotlin') && d.kind === 'method' && ((d.annotations || []).length > 0 || d.anonymousClass === true || d.override === true || d.expectActual === true))
        || (d.exported && (kind === 'library' || kind === 'unknown' || (reExportedFiles && reExportedFiles.has(file) && hasLiveReExporter(file))));
      const baseKeepDefs = new Set();
      for (const d of parsed.definitions) if (baseKeepDef(d)) baseKeepDefs.add(d);
      const bfsDefs = (seeds) => {
        const seen = new Set();
        const queue = [...seeds];
        while (queue.length) {
          const cur = queue.pop();
          if (seen.has(cur)) continue;
          seen.add(cur);
          for (const used of defUses.get(cur) || []) {
            for (const nxt of defsByName.get(used) || []) if (!seen.has(nxt)) queue.push(nxt);
          }
        }
        return seen;
      };
      const liveDefs = bfsDefs(liveRootDefs);
      const viaBaseKeptDefs = bfsDefs(baseKeepDefs);
      liveClassNames = new Set();
      for (const d of classDefs) {
        if (liveDefs.has(d) || baseKeepDefs.has(d) || viaBaseKeptDefs.has(d)) liveClassNames.add(d.name);
      }
      // Same logic as before, as a block body so the enclosing-class
      // lookup is one Map read instead of two range scans per call
      // (batch 34). An absent map entry (never happens for methods —
      // they are all mapped above) reads as "no enclosing class",
      // the fail-open direction.
      const keepDef = (d) => {
        if (baseKeepDef(d)) return true;
        if (d.kind !== 'method') return false;
        const enc = enclosingClassByDef.get(d);
        if (enc !== null && enc !== undefined && !liveClassNames.has(enc)) return false;
        // Java private methods are NOT conduits: a helper called only
        // by a dead private method is dead too (same-file cascade for
        // private methods). An annotated private method is already
        // base-kept above, so only unannotated private methods lose
        // conduit status here. Public / protected / package-private
        // methods of a live class stay conduits, as before. A
        // proven-module Kotlin internal method loses conduit status
        // the same way (batch 128): its callers are all in-module,
        // so a helper only it calls is dead with it.
        return !(((parsed.language === 'java' || parsed.language === 'kotlin') && d.visibility === 'private' && !(d.annotations || []).length && d.override !== true)
          || (ktInternalEligible(d) && !(d.annotations || []).length));
      };
      // Fixpoint (batch 8): a class reached only through a kept
      // method's callees is live too — its methods are conduits, and
      // the names they use are reachable. Without this, a nested class
      // built by a factory a live class's method calls (Django's
      // postgis `postgis_adapters` returning `PostGISTextDumper` /
      // `PostGISBinaryDumper`, whose `BaseDumper.get_key` / `upgrade`
      // reference `GeometryType` / `GeographyType` / `RasterType`)
      // never counted as live, so the names its methods use looked
      // dead. The loop only grows liveClassNames, bounded by the
      // number of classes in the file, so it always terminates; each
      // round can only add liveness, never a new SAFE.
      let keepDefs = new Set();
      let viaKeptDefs = new Set();
      for (;;) {
        keepDefs = new Set();
        for (const d of parsed.definitions) if (keepDef(d)) keepDefs.add(d);
        viaKeptDefs = bfsDefs(keepDefs);
        let grew = false;
        for (const d of viaKeptDefs) {
          if (d.kind === 'class' && !liveClassNames.has(d.name)) { liveClassNames.add(d.name); grew = true; }
        }
        if (!grew) break;
      }
      sameFileReachedDefs = new Set([...liveDefs, ...baseKeepDefs]);
      sameFileLiveDefs = new Set([...liveDefs, ...viaKeptDefs]);
      // A kept definition keeps its own finding (a framework
      // handler is KEEP, an exported library function is REVIEW),
      // so it is not live merely by being kept. But a method a
      // kept definition calls is live through it, exactly like a
      // function callee: deleting every kept method here flagged
      // a Nest handler's same-class helper REVIEW ("0 in-repo
      // callers") even though the handler calls it. Only a kept
      // definition itself, or one reached solely through method
      // conduits (a dead public method's helper), is deleted.
      for (const d of keepDefs) {
        if (!liveDefs.has(d) && (baseKeepDefs.has(d) || !viaBaseKeptDefs.has(d))) {
          sameFileLiveDefs.delete(d);
        }
      }
      // Java assumed-live roots (a non-private method, a class
      // definition) are live by assumption, not by use — but a root
      // that live code actually uses is used, not merely assumed:
      // it keeps the old no-finding behaviour instead of gaining a
      // REVIEW finding. javaUsedByLive is the defs some OTHER live
      // def uses by name (a def never counts as used by itself, so
      // a self-recursive public method still gets its REVIEW).
      // Without this, every public method a live method calls and
      // every class live code constructs would newly show up as
      // REVIEW on real repos (352 new REVIEWs on junit5).
      if (parsed.language === 'java' || parsed.language === 'kotlin') {
        javaUsedByLive = new Set();
        for (const e of [...liveDefs, ...viaKeptDefs]) {
          for (const used of defUses.get(e) || []) {
            // 'constructor' is one shared name for every constructor
            // in the file: a this() chain and a `new` construction
            // are indistinguishable by name, so it cannot tell a
            // chained-to constructor from a constructed one — and
            // the contract is that public constructors stay REVIEW.
            // (A constructed CLASS is still marked used: `new Foo()`
            // records the class name 'Foo' as a use too.)
            if (used === 'constructor') continue;
            for (const d of defsByName.get(used) || []) if (d !== e) javaUsedByLive.add(d);
          }
        }
        // Kotlin top-level code (a script's statements, a top-level
        // property initializer) runs when the file facade loads —
        // the analogue of a Java static initializer, whose calls
        // attribute to the class definition (a live root). Top-level
        // uses therefore mark their targets used. Java's
        // topLevelUses is empty in practice, so this is inert there.
        for (const used of parsed.topLevelUses || []) {
          if (used === 'constructor') continue;
          for (const d of defsByName.get(used) || []) javaUsedByLive.add(d);
        }
      }
      // Java: a private method is live only when live code calls it
      // with a matching (name, arity). The name-based sameFileLive
      // cannot tell format/1 from format/2, so private methods get
      // their own arity-aware test over the live-scope definitions:
      // calls from a definition reachable from a live root or a kept
      // definition, plus top-level (class-level) calls.
      // A method reference has no visible arity and counts for every
      // overload of the name; a varargs method matches any call with
      // arity >= its fixed arity; a call from the candidate itself
      // (pure recursion) never rescues it — the exclusion is by
      // definition identity (see the loop below), not by (name,
      // arity) key, so a call between two distinct overloads that
      // share a name and an arity still counts.
      // Constructors match by (name, arity, class): `new Foo()` and
      // `this()` carry the class, `super()` carries none and matches
      // nothing in this file.
      if (parsed.language === 'java' || parsed.language === 'kotlin') {
        javaLiveScopeDefs = new Set([...liveDefs, ...viaKeptDefs]);
        javaArityIsLive = (def) => {
          const key = def.isConstructor
            ? `constructor/${def.arity}@${def.className || 'super'}`
            : `${def.name}/${def.arity}`;
          const calls = new Set(parsed.topLevelUsesArity || []);
          for (const d of parsed.definitions) {
            // Only genuinely live definitions contribute calls: a dead
            // private overload sharing a live method's name is not in
            // this set, so its calls never rescue its own callees.
            if (!javaLiveScopeDefs.has(d)) continue;
            // The candidate's OWN calls never rescue it (pure
            // recursion stays dead) — but the exclusion is by
            // definition identity, not by (name, arity) key: two
            // distinct overloads can share a name and an arity, and
            // a call between them is a genuine cross-overload call,
            // not a self-call. The old key-based exclusion swallowed
            // those calls (FJ-7: every same-name / same-arity
            // overload chain in junit5 looked dead — the public
            // overload calling the private one with the same arity).
            if (d === def) continue;
            for (const u of d.usesArity || []) calls.add(u);
          }
          if (def.isConstructor) {
            return calls.has(key) || calls.has(`constructor/*@${def.className || 'super'}`);
          }
          // Kotlin scoped channel: calls carry their receiver
          // context (`name/arity@Ctx` bare in class/extension Ctx,
          // `name/arity#Rc` on a receiver of known type Rc, `#*`
          // unknown), so two classes' private same-name methods
          // are told apart — a bare tick() inside Service credits
          // Service.tick, never OtherService.tick. A scoped key
          // matches when the arity fits (default arguments widen
          // the range) and the context can reach the definition:
          // its own class, its extension receiver type, a dispatch
          // relation (override of a supertype of Rc, or declared
          // in a supertype of Rc), or — for bare calls — a plain
          // top-level definition, visible from every context.
          if (parsed.language === 'kotlin' && Array.isArray(parsed.topLevelUsesArityScoped)) {
            const scopedCalls = new Set(parsed.topLevelUsesArityScoped || []);
            for (const d of parsed.definitions) {
              if (!javaLiveScopeDefs.has(d) || d === def) continue;
              for (const u of d.usesArityScoped || []) scopedCalls.add(u);
            }
            const supertypesByClass = new Map();
            const outerByClass = new Map();
            for (const d of parsed.definitions) {
              if (d.kind === 'class' && Array.isArray(d.supertypes)) supertypesByClass.set(d.name, d.supertypes);
              if (d.kind === 'class' && d.className) outerByClass.set(d.name, d.className);
            }
            const chainHas = (from, target) => {
              const seen = new Set();
              const queue = [from];
              while (queue.length) {
                const cur = queue.pop();
                if (!cur || seen.has(cur)) continue;
                seen.add(cur);
                if (cur === target) return true;
                for (const s of supertypesByClass.get(cur) || []) queue.push(s);
              }
              return false;
            };
            // A private member of an outer class is visible inside
            // its nested classes, so a bare call in a nested class
            // reaches the outer class's private members.
            const isAncestorClass = (ancestor, descendant) => {
              let cur = descendant;
              const seen = new Set();
              while (cur && !seen.has(cur)) {
                if (cur === ancestor) return true;
                seen.add(cur);
                cur = outerByClass.get(cur);
              }
              return false;
            };
            const arityFits = (a) => {
              if (a === null) return true;
              if (def.minArity !== undefined) return a >= def.minArity && (def.varargs || a <= def.arity);
              return a === def.arity || (def.varargs && a >= (def.fixedArity || 0));
            };
            for (const c of scopedCalls) {
              const m = c.match(/^(.+)\/(\d+|\*)([@#])(.*)$/);
              if (!m || m[1] !== def.name) continue;
              if (!arityFits(m[2] === '*' ? null : parseInt(m[2], 10))) continue;
              const marker = m[3];
              const target = m[4];
              if (target === '*') return true;
              if (marker === '#') {
                if (def.className === target || def.receiverType === target) return true;
                if (def.className && (chainHas(def.className, target) || chainHas(target, def.className))) return true;
                // An extension function dispatches on the receiver
                // type's hierarchy, which may live in another file:
                // when the receiver class is not defined in this
                // file, its hierarchy is unknown here and the
                // extension cannot be ruled out (fail-open).
                if (def.receiverType && (!supertypesByClass.has(target) || chainHas(target, def.receiverType))) return true;
              } else {
                if (def.className === target || def.receiverType === target) return true;
                if (def.className && target && isAncestorClass(def.className, target)) return true;
                // An extension function applies bare inside a
                // member of any subtype of its receiver type:
                // the implicit receiver `this` is a Directive
                // inside Year : Directive (batch 131,
                // kotlinx-datetime's UnicodeFormat.Directive
                // helpers called from nested subclasses graded
                // SAFE). A private member of a supertype stays
                // unreachable from a subclass, so only the
                // extension receiver widens this way.
                if (def.receiverType && target && chainHas(target, def.receiverType)) return true;
                if (!def.className && !def.receiverType) return true;
              }
            }
            return false;
          }
          if (calls.has(`${def.name}/*`)) return true;
          if (calls.has(`${def.name}/${def.arity}`)) return true;
          // Kotlin default arguments: a call may omit any defaulted
          // parameter, so every call arity from the required count
          // (minArity) up to the declared total matches — and a
          // vararg parameter absorbs any larger arity.
          if (def.minArity !== undefined) {
            for (const c of calls) {
              const m = c.match(/^(.+)\/(\d+)$/);
              if (!m || m[1] !== def.name) continue;
              const a = parseInt(m[2], 10);
              if (a >= def.minArity && (def.varargs || a <= def.arity)) return true;
            }
          }
          if (def.varargs) {
            for (const c of calls) {
              const m = c.match(/^(.+)\/(\d+)$/);
              if (m && m[1] === def.name && parseInt(m[2], 10) >= (def.fixedArity || 0)) return true;
            }
          }
          return false;
        };
      }
    }
    // Bare-name references for this file (see parse-js.js /
    // parse-py.js / parse-java.js): names read as bare identifiers,
    // never member names. A stale parse cache predates the field, so
    // a missing array falls back to the old name-based flag below —
    // fail-open, never a new SAFE from a stale cache.
    const bareRefSet = Array.isArray(parsed.bareReferences) ? new Set(parsed.bareReferences) : null;
    // Call names, computed once per file (batch 34): the per-definition
    // `(parsed.calls || []).some(...)` below rescanned the whole call
    // list for every definition — O(defs x calls) per file per
    // iteration. bareCalledNames holds calls whose full callee is the
    // bare name itself (a bare call `foo()`); callNames holds every
    // call name (for the dead-import check, which is name-only).
    const bareCalledNames = new Set();
    const callNames = new Set();
    for (const c of parsed.calls || []) {
      callNames.add(c.name);
      if (c.full === c.name) bareCalledNames.add(c.name);
    }
    for (const def of parsed.definitions) {
      if (importBindingDefs.has(def)) continue;
      // A signature-only TypeScript method (interface/object-type
      // contract, class overload signature, declare-class method)
      // has no body to delete: no finding of its own, like a Java
      // abstract/interface method. The enclosing type or the
      // overload implementation carries the finding instead.
      if (def.signatureOnly) continue;
      // Methods belong to a class; a method with no callers is a candidate
      // only when it is not an override / protocol method. Dunder methods
      // are recorded as KEEP (considered, never flagged) for transparency.
      if (def.kind === 'method' && ((parsed.dunder && parsed.dunder.has(def.name)) || def.name.startsWith('__'))) {
        add({
          category: 'method', file: rel, symbol: def.name, grade: 'KEEP',
          startLine: def.startLine, endLine: def.endLine,
          rangeStart: def.range.startIndex,
          size: def.range.endIndex - def.range.startIndex,
          reason: `dunder / protocol method ${def.name}`,
          evidence: { importers: 0, callers: 0, stringRefs: [], exported: false, coveragePct: null, ...evidenceBase },
          deleteDiff: '',
        });
        continue;
      }
      const usage = usageMap.get(def.name) || { importedBy: new Set(), calledIn: new Set(), stringIn: new Set(), sameFile: false };
      // Cascade: usage from dead files does not count. A symbol whose
      // only importers/callers are dead files is dead in the same run.
      // One pass per set (batch 34), not five filter passes: the same
      // Set was spread and filtered twice (live / dead), and calledIn
      // a third time for calledElsewhere. for..of visits a Set in
      // insertion order, exactly as filter over a spread does, so the
      // order of every list below is unchanged.
      const importedBy = [];
      const deadImporters = [];
      for (const f of usage.importedBy) (deadFiles.has(f) ? deadImporters : importedBy).push(f);
      const calledIn = [];
      const deadCallers = [];
      const calledElsewhere = [];
      for (const f of usage.calledIn) {
        if (deadFiles.has(f)) { deadCallers.push(f); continue; }
        calledIn.push(f);
        if (f !== file) calledElsewhere.push(f);
      }
      // Locals (nested functions, variables assigned in a body) keep
      // the old file-level rule: a local is part of its enclosing
      // function's implementation, so any reference in the file keeps
      // it alive — the cascade must not flag it merely because its
      // enclosing function is dead. Module- and class-level symbols
      // use the reachability scopes above (or the old rule when the
      // parsers predate scopes).
      //
      // But the file-level rule is bare-name only for locals, and a
      // local can never be used from another file: the old name-keyed
      // flag swallowed a dead local `foo` whenever the file also
      // called a same-named method (`obj.foo()` names the member, not
      // the local), and cross-file credit under the same name belonged
      // to a same-named top-level symbol, never to the local. A bare
      // call `foo()` in this file still counts, via the bare
      // references (the callee identifier is a bare read) — and, for
      // a stale parse without bareReferences, via the old flag.
      // Java locals skip the name flag entirely: the Java branch
      // below grades them on binding-resolved reads (readCount), so a
      // same-named method call never keeps one alive.
      const isJavaLocal = (parsed.language === 'java' || parsed.language === 'kotlin') && def.local;
      const bareCallInFile = !isJavaLocal && bareCalledNames.has(def.name);
      // A getter/setter is invoked by property access, not by a call:
      // `ctx.slots` runs `get slots()`, so a same-file reference by
      // that name — a property read or write — is a use. A plain
      // method needs a bare read or a bare call; a property access
      // alone (`obj.foo`) names the member, not the local.
      const isAccessor = def.kind === 'method' && (def.isGetter || def.isSetter);
      const localSameFileUse = isJavaLocal
        ? false
        : isAccessor
          ? usage.sameFile
          : (bareRefSet ? bareRefSet.has(def.name) : usage.sameFile) || bareCallInFile;
      // A Java private field's reads are bare-identifier occurrences,
      // and only bare reads from LIVE code count: a bare read inside a
      // dead method (FJ-9: a field read only by a dead method stays
      // SAFE) does not count, and neither does a same-named method
      // call from live code (`foo()` calls the method, it does not
      // read the field). Top-level bare reads count too — a field
      // initializer runs at class load, and the class is a live root.
      // Without the per-definition bare channel (stale parse), fall
      // back to the old scope-based flag, fail-open.
      // A proven-module Kotlin internal property grades on the
      // same bare-read channel as a private field (batch 128):
      // every read it can have is a bare or member read inside
      // the scanned module.
      const isJavaPrivateField = (parsed.language === 'java' || parsed.language === 'kotlin') && def.kind === 'variable' && !def.local && (def.visibility === 'private' || ktInternalEligible(def));
      let fieldSameFileUse;
      if (isJavaPrivateField && defBareUses) {
        const topBare = parsed.topLevelBareUses || [];
        fieldSameFileUse = topBare.includes(def.name)
          || [...sameFileLiveDefs].some((d) => d !== def && (defBareUses.get(d) || new Set()).has(def.name));
      } else if (isJavaPrivateField) {
        fieldSameFileUse = scopes ? sameFileLiveDefs.has(def) : (usage.sameFile || calledIn.includes(file));
      } else {
        fieldSameFileUse = usage.sameFile || calledIn.includes(file);
      }
      const sameFileUse = def.local
        ? localSameFileUse
        : (isJavaPrivateField
          ? fieldSameFileUse
          : (scopes ? sameFileLiveDefs.has(def) : (usage.sameFile || calledIn.includes(file))));
      // Java private methods need arity-aware liveness, not the
      // name-based same-file flag: format/2 is dead even when format/1
      // is called from live code. The Java branch below decides with
      // (name, arity), so the name-based flag must not skip it here.
      // (Private fields keep the bare-name flag above: their reads are
      // bare-identifier occurrences from live code, so it is exact
      // for them.)
      const javaPrivateMethod = (parsed.language === 'java' || parsed.language === 'kotlin') && def.kind === 'method' && (def.visibility === 'private' || ktInternalEligible(def));
      // A Java assumed-live root (a non-private method, a class
      // definition) is live by assumption, not by use: a same-file
      // call to one must not suppress its own REVIEW finding
      // ("reachable from outside this file" / "whole dead classes
      // are out of scope") — the root is the method itself, not
      // evidence that it is used. (Same reason private methods use
      // the arity channel instead of the name-based flag.) But a
      // root that live code actually uses — see javaUsedByLive
      // above — is used, and keeps the old no-finding behaviour.
      // Without this, seeding the roots above would silently delete
      // every public-method and class REVIEW finding.
      const javaAssumedLive = (parsed.language === 'java' || parsed.language === 'kotlin')
        && !ktInternalEligible(def)
        && (def.kind === 'class' || (def.kind === 'method' && def.visibility !== 'private')
          || (parsed.language === 'kotlin' && def.kind === 'variable' && !def.local && !def.className && def.visibility !== 'private'));
      const sameFileUseEffective = javaPrivateMethod
        ? false
        : (javaAssumedLive && javaUsedByLive ? javaUsedByLive.has(def) : sameFileUse);
      // Same-file use is real use: a symbol called or referenced in its
      // own file is alive, full stop. It used to be flagged REVIEW as
      // "unexport-to-local", but that turned every module's own helpers
      // into noise (e.g. our own isGitRepo / resolveRelative /
      // buildMapData). An export that is only used in its own file is
      // still used — never a finding.
      //
      // Cross-file credit never belongs to a non-exported VARIABLE
      // local: a nested variable cannot be imported or called by name
      // from another file, so an importer or caller under the same
      // name is using a same-named top-level symbol instead (or the
      // namespace-import over-approximation, which credits every
      // definition of the target file). Function and method locals
      // are different: they CAN escape — a factory that returns an
      // object of helpers (`cacheCtx.parseJs`, called cross-file as a
      // member) — so they keep their cross-file credit. (An exported
      // local keeps it too: `export { localFn }` names it as public
      // surface, so it is graded as an export.)
      const isEscapableLocal = def.local && !def.exported && def.kind === 'variable';
      // Def-level cross-file credit (batch 132): when this
      // definition's credit is fully attributed to caller
      // definitions, only callers reachable from a live root (or
      // a conduit) count — credit from a dead definition in a
      // live file no longer suppresses the finding. Unattributed
      // credit keeps the file-level lists (fail-open).
      const cascadeInfo = defCascade.get(def);
      const useDefCredit = !isEscapableLocal && cascadeInfo && !cascadeInfo.unattributed;
      const crossFileImporters = isEscapableLocal ? []
        : (useDefCredit ? [...cascadeInfo.liveImporterFiles] : importedBy);
      // JVM cross-file credit is per-definition (graph.js
      // jvmCredited): symbolUsage is keyed by name, so it cannot
      // tell two same-name definitions in one file apart
      // (FriendlyGreeter.greet vs UnusedGreeterImpl.greet). For
      // JVM definitions the precise map decides; the name-keyed
      // entry still feeds live-root seeding above.
      const isJvmDef = parsed.language === 'java' || parsed.language === 'kotlin';
      // An importer that is itself a dead not-compiled
      // candidate never runs, so its import keeps nothing
      // alive (batch 144).
      const crossFileImportersLive = isJvmDef
        ? crossFileImporters.filter((g) => !(notCompiled.has(g) && !jvmCascade.liveCandidateFiles.has(g)))
        : crossFileImporters;
      // JVM caller-def credit (batch 133): when the credit is
      // fully attributed, only reachable caller definitions count
      // — a dead definition in a live file no longer suppresses
      // the finding. Unattributed credit keeps the file-level
      // list (fail-open).
      const jvmCascadeInfo = isJvmDef ? jvmCascade.get(def) : undefined;
      const useJvmDefCredit = !isEscapableLocal && jvmCascadeInfo && !jvmCascadeInfo.unattributed;
      const crossFileCallers = isEscapableLocal ? []
        : (isJvmDef && jvmCredited
          ? (useJvmDefCredit
            ? [...jvmCascadeInfo.liveCallerFiles]
            : [...(jvmCredited.get(def) || [])].filter((f) => f !== file && !deadFiles.has(f)))
          : (useDefCredit ? [...cascadeInfo.liveCallerFiles] : calledElsewhere));
      if (crossFileImportersLive.length === 0 && crossFileCallers.length === 0 && sameFileUseEffective && !ncDeadFile) {
        continue;
      }
      const isUsed = crossFileImportersLive.length > 0 || crossFileCallers.length > 0;
      if (isUsed) continue;

      // One pass (batch 34), not two filters plus a map: stringElsewhere
      // is only ever used as relative paths (evidence.stringRefs) and
      // deadStringRefs only as absolute paths (cascadeVia maps them
      // later), so each hit is converted at most once, in Set order —
      // the same order and values as the old filter + map.
      const stringElsewhere = [];
      const deadStringRefs = [];
      // A definition no cross-file string can reach (a nested
      // local, a module-private top-level definition) is not
      // demoted by a string mention of its name elsewhere, and
      // the mention is not recorded as a string ref: it is a
      // coincidence, not a reference (stringCannotReach). The
      // count is kept only so the SAFE reason can say so instead
      // of claiming no string mentions exist.
      const unreachableByString = stringCannotReach(parsed, def);
      let ignoredStringMentions = 0;
      for (const f of filesMentioning(def.name)) {
        if (unreachableByString) {
          if (f !== file && !deadFiles.has(f)) ignoredStringMentions += 1;
        } else if (deadFiles.has(f)) deadStringRefs.push(f);
        else if (f !== file) stringElsewhere.push(relOf(f));
      }
      const ignoredStringNote = ignoredStringMentions > 0
        ? ` — named only as a string elsewhere, which cannot reference ${def.local ? 'a local binding' : 'a module-private binding'}`
        : '';
      // Unreached users: definitions in this file that use this
      // name but that no live code (and no kept conduit) reaches,
      // plus dead files that call it. A finding whose only users
      // are unreached must say so — "0 callers" is false when a
      // dead caller exists, and the trail is what a reviewer
      // needs to delete the chain in order. Naming is
      // conservative where name matching could lie: a method
      // user in another class may call a same-named method of
      // its own class, so only same-class method users (and
      // non-method users, which resolve the name directly) are
      // named for a method; a local is named only by a user
      // whose range contains it (its enclosing definition); a
      // constructor shares its name with every constructor in
      // the file, so it is never named this way; JVM members
      // keep their arity-precise reasons and are not named by
      // name alone.
      const unreachedUserLabels = [];
      if (sameFileReachedDefs && usersByName && !isJvmDef && def.name !== 'constructor') {
        for (const user of usersByName.get(def.name) || []) {
          if (user === def || user.kind === 'class') continue;
          if (sameFileReachedDefs.has(user)) continue;
          if (def.local && !(user.range && def.range
            && user.range.startIndex <= def.range.startIndex
            && def.range.endIndex <= user.range.endIndex)) continue;
          if (def.kind === 'method' && user.kind === 'method'
            && enclosingClassByMethod
            && enclosingClassByMethod.get(user) !== enclosingClassByMethod.get(def)) continue;
          const label = `${rel}:${user.name}`;
          if (!unreachedUserLabels.includes(label)) unreachedUserLabels.push(label);
        }
      }
      // A dead file calling this name counts as a user; for a
      // method it must also import this file, or the call may
      // name a same-named method of another class entirely. A
      // member call from another file credits importedBy, not
      // calledIn (graph.js member-use credit), so a method's
      // dead-file users arrive through deadImporters.
      const deadCallerFileLabels = [...new Set([
        ...deadCallers,
        ...(def.kind === 'method' ? deadImporters : []),
      ]
        .filter((g) => def.kind !== 'method'
          || (importsByFile.get(g) || []).some((e) => e.target === file))
        .map((f) => relOf(f)))];
      const onlyUsedByLabels = [...unreachedUserLabels, ...deadCallerFileLabels];
      const onlyUsedBy = onlyUsedByLabels.length > 0
        ? `only used by ${deadCallerFileLabels.length > 0 ? 'code' : 'definitions'} no live code reaches (${onlyUsedByLabels.slice(0, 3).join(', ')}${onlyUsedByLabels.length > 3 ? ', ...' : ''})`
        : null;
      const cov = coverage
        ? coverageForSymbol(coverage, file, def.startLine, def.endLine)
        : null;
      const snippet = info.src.slice(def.range.startIndex, Math.min(def.range.endIndex, def.range.startIndex + 400));

      const common = {
        category: categoryOf(def.kind, def),
        file: rel, symbol: def.name, grade: 'REVIEW',
        startLine: def.startLine, endLine: def.endLine,
        rangeStart: def.range.startIndex,
        size: def.range.endIndex - def.range.startIndex,
        evidence: {
          // evidenceBase first: its coveragePct is the FILE pct, and the
          // symbol pct below must win for a symbol finding (the old
          // order silently showed the file pct for every symbol).
          ...evidenceBase,
          importers: crossFileImportersLive.length, callers: crossFileCallers.length,
          stringRefs: stringElsewhere,
          exported: def.exported, coveragePct: cov ? cov.pct : null,
          ...(onlyUsedByLabels.length > 0
            ? { cascade: { via: onlyUsedByLabels } }
            : {}),
        },
        deleteDiff: snippet,
      };
      // Cascade evidence: this finding only exists because dead files
      // were removed as users. Group it under its dead root.
      const cascadeVia = [...new Set([
        ...deadImporters, ...deadCallers, ...deadStringRefs,
      ])].map((f) => relOf(f));
      const withCascade = (finding) => {
        if (iteration > 1 && finding.grade === 'SAFE' && cascadeVia.length > 0) {
          const via = [...new Set([
            ...((finding.evidence && finding.evidence.cascade
              && finding.evidence.cascade.via) || []),
            ...cascadeVia,
          ])];
          finding.evidence = { ...finding.evidence, cascade: { iteration, via } };
        }
        return finding;
      };

      // Not-compiled JVM file (batch 144): the declared
      // build never compiles this file and no live code
      // reaches it, so its members have no downstream
      // caller, no framework to invoke them, and no test
      // runner to keep them — the JVM ceilings and keeps
      // below do not apply. SAFE on the build proof,
      // demoted only by a live string mention (possible
      // reflection), coverage, or an author suppression
      // marker. Locals keep their binding-resolved
      // grading in the JVM branch below.
      if (ncDeadFile && isJvmDef && !def.local) {
        const ncRefs = [];
        for (const g of filesMentioning(def.name)) {
          if (g !== file && !deadFiles.has(g)
            && !(notCompiled.has(g) && !jvmCascade.liveCandidateFiles.has(g))
            && !(path.basename(g) === 'pom.xml' || /\.gradle(\.kts)?$/.test(path.basename(g)))) ncRefs.push(relOf(g));
        }
        const ncCov = coverageDemotionReason(coverage, file, def, parsed);
        const ncMarker = suppressionMarker(srcLinesFor(file), def, true);
        const ncEvidence = {
          ...common.evidence, stringRefs: ncRefs,
          notCompiled: { module: ncInfo.module, kind: ncInfo.kind, detail: ncInfo.detail },
        };
        if (ncMarker) {
          add({ ...common, grade: 'REVIEW', evidence: ncEvidence, reason: `not compiled: ${ncInfo.detail} — but author-marked intentional (${ncMarker}); review before deleting` });
        } else if (ncCov) {
          add({ ...common, grade: 'REVIEW', evidence: ncEvidence, reason: `not compiled: ${ncInfo.detail} — but ${ncCov}` });
        } else if (ncRefs.length) {
          add({ ...common, grade: 'REVIEW', evidence: ncEvidence, reason: `not compiled: ${ncInfo.detail} — but referenced by name as a string elsewhere` });
        } else {
          add(withCascade({ ...common, grade: 'SAFE', evidence: ncEvidence, reason: `not compiled: ${ncInfo.detail} — no live code references it, so deleting it cannot change the build` }));
        }
        continue;
      }

      // KEEP: framework / decorator / dunder / entry-file symbols.
      // Framework checks here are per-symbol: only THIS definition's own
      // decorators count, never another symbol's decorator in the same file.
      const fwSym = fwSymCached(file, rel, def.name, def.decorators, parsed.receiverAssignments, def, parsed.language);
      // A class proven registered by name (batch 138 main
      // class, provider/plugin/DS annotation registration)
      // is never a finding; a name-based framework KEEP
      // (an OSGi @Component also matching Spring's
      // stereotype list) must not resurrect it.
      if (fwSym.length > 0 && !def.isMainClass) {
        add({ ...common, grade: 'KEEP', reason: fwSym[0] });
        continue;
      }
      // Batch 119: an export the framework resolves in this
      // file's Gatsby registration kind (a page's Head, a
      // gatsby-node API, a graphql-tagged page query, a theme
      // shadow's counterpart export) is KEEP; every other
      // export in the same entry file grades normally.
      // The kind itself is the gate: discovery records it only
      // for a file a Gatsby composition registered, so the
      // pack's name sets are read unfiltered — a registered
      // plugin's own package shows no Gatsby signal for the
      // per-package pack gate (its gatsby-browser APIs are
      // still framework-resolved).
      const kindKeep = frameworkEntryKindKeep(gatsbyKind, def, allPacks, gatsbyShadow);
      if (kindKeep) {
        add({ ...common, grade: 'KEEP', reason: kindKeep });
        continue;
      }
      // A Storybook story export is rendered by name: the story
      // file is loaded by glob, so the export is never imported
      // and must not grade as exported-but-unused. Its callees
      // stay live through the conduit seeding above.
      if (isStoryExport(file, def)) {
        add({ ...common, grade: 'KEEP', reason: 'Storybook story export — Storybook loads the story file by glob and renders its named exports by name' });
        continue;
      }
      // A tool-config plugin/config export is resolved by the
      // tool that loads the file by string locator, so the
      // export is never imported and must not grade as
      // exported-but-unused. Its callees stay live through the
      // conduit seeding above.
      if (isToolConfigExport(file, def)) {
        add({ ...common, grade: 'KEEP', reason: 'tool-config plugin/config export — the tool loads this file by string locator and resolves its exports itself' });
        continue;
      }
      // An ORM entity/migration/subscriber/seeder export is
      // resolved by the ORM that loads the file by glob or
      // folder, so the export is never imported and must not
      // grade as exported-but-unused. Its callees stay live
      // through the conduit seeding above.
      if (isOrmExport(file, def)) {
        add({ ...common, grade: 'KEEP', reason: 'ORM entity/migration/subscriber/seeder export — the ORM loads this file by glob or folder from its config and resolves its exports itself' });
        continue;
      }
      // A WXT entrypoint main() method is invoked by WXT when
      // the entrypoint loads; its callees stay live through
      // the conduit seeding above.
      if (isWxtMain(file, def)) {
        add({ ...common, grade: 'KEEP', reason: 'WXT entrypoint main() — WXT loads this entrypoint by path and invokes the main() of its defineBackground / defineContentScript / defineUnlistedScript options' });
        continue;
      }
      // A Plasmo entry export is resolved by Plasmo itself
      // when it loads the file by its conventional name; its
      // callees stay live through the conduit seeding above.
      if (isPlasmoExport(file, def)) {
        add({ ...common, grade: 'KEEP', reason: 'Plasmo entry export — Plasmo loads this file by its conventional name and resolves this export itself' });
        continue;
      }
      // Django template-tag render functions: `@register.tag(name="x")`
      // decorates the parser, which builds a template Node with
      // func=<render fn> — the function named `x` in the same file is
      // invoked by the template engine at render time, never by
      // in-repo code (django/contrib/admin templatetags: `search_form`,
      // `admin_actions`, `prepopulated_fields_js` were REVIEW before
      // this rule — 0 callers in-repo, saved from SAFE only by the
      // file's dynamic-getattr downgrade). Only a module-level
      // function counts: a local or method sharing a tag name is a
      // coincidence, not the render function. This sits after the
      // same-file-use check above on purpose, so a render function
      // that IS called or imported keeps its no-finding behaviour
      // instead of gaining a KEEP finding. `parsed.tagNames` is
      // absent on stale cache entries — then the rule silently does
      // not fire (fail-open), and the cache version bump makes that
      // window one run at most.
      if (def.kind === 'function' && !def.local && parsed.tagNames && parsed.tagNames.includes(def.name)) {
        add({ ...common, grade: 'KEEP', reason: `framework pack django.json: template tag "${def.name}" render function — invoked by the template engine through the @register.tag parser` });
        continue;
      }
      // Pydantic / dataclass model fields are populated by the framework
      // from external data, never read by attribute in-repo.
      if (def.frameworkField) {
        add({ ...common, grade: 'KEEP', reason: 'Pydantic/dataclass model field — populated by the framework, never read by attribute in-repo' });
        continue;
      }
      // `declare module` / `declare global` augmentation is declaration
      // merging: the declaration IS the use.
      if (def.ambient) {
        add({ ...common, grade: 'KEEP', reason: 'declare module/global augmentation — declaration merging, the declaration IS the use' });
        continue;
      }
      // An @overload group: the stubs are type information and the
      // implementation is invoked through the overloaded name (by the
      // framework or by callers the static graph cannot see). Keep the
      // whole group, not just the stubs.
      if (overloadedNames.has(def.name)) {
        add({ ...common, grade: 'KEEP', reason: '@overload group — stubs are type information and the implementation is invoked through the overloaded name' });
        continue;
      }
      // `__unittest = True` in a module tells unittest to trim that
      // module's frames from tracebacks: the test runner reads the
      // module attribute, so it is never dead code (Django's
      // contrib/messages/test.py sets it for its test-mixin module).
      if (def.name === '__unittest') {
        add({ ...common, grade: 'KEEP', reason: '__unittest module attribute — unittest trims this module\'s frames from tracebacks, the runner reads it' });
        continue;
      }
      if (parsed.dunder && parsed.dunder.has(def.name)) {
        add({ ...common, grade: 'KEEP', reason: `module dunder ${def.name} — read by the import system / packaging tooling, never auto-deleted` });
        continue;
      }
      // A JVM private method that live code calls (arity channel)
      // is used, full stop — the arity-aware analogue of the
      // same-file-use skip above, which JVM private methods bypass
      // because name-based use is inexact for overloads. Without
      // this, a Kotlin script's top-level call to its own helper
      // still produced a manual-script KEEP finding for the helper.
      if (isManualScript && (parsed.language === 'java' || parsed.language === 'kotlin')
        && def.kind === 'method' && (def.visibility === 'private' || ktInternalEligible(def))
        && javaArityIsLive && javaArityIsLive(def)) {
        continue;
      }
      if (keepSymbols && !localGradesNormally(def)) {
        add({ ...common, grade: 'KEEP', reason: isTest ? (def.local && (def.decorators || []).length ? 'in a test file — decorated nested function, kept: the decorator may register it' : 'in a test file') : isConfig ? 'in a config file' : isManualScript ? 'in a manually-run script (scripts/ or tools/) — invoked by the operator, not by imports' : fwReasons[0] || 'framework / entry file' });
        continue;
      }
      // Framework app object (batch 48, research 2026-12-05 step 2):
      // a module-level variable bound to a constructor the pack maps
      // to the 'app' role is the server entry point — the server loads
      // it by the "module:name" string outside the repo, so it is
      // KEEP, never auto-deleted. This sits after the test / config /
      // manual-script keep on purpose, so an app object in a test
      // file keeps its 'in a test file' reason (the 7 bench KEEP app
      // variables are all in test files — their grades do not change).
      // Only module-level variables count: a local of a function and
      // a class attribute are coincidences, not entry points. No memo:
      // the check is one object lookup plus a 3-pack scan per
      // definition, unlike frameworkKeepSymbol's decorator-list scan
      // (batch 34). The string-mention REVIEW below never fires for
      // an app object — the uvicorn "main:app" string is exactly the
      // kind of mention the keep exists for.
      if (def.kind === 'variable' && !def.local && !def.className) {
        const appReason = frameworkAppObject(def.name, parsed.receiverAssignments, packsForFile(file));
        if (appReason) {
          add({ ...common, grade: 'KEEP', reason: appReason });
          continue;
        }
      }
      // Class-attribute rules (FP-6). These sit AFTER the dunder and
      // test/config KEEP checks above on purpose: a dunder or a
      // test-file attribute keeps its existing KEEP reason, and these
      // rules only ever demote a finding that would otherwise be SAFE
      // (or a REVIEW string-mention) — never a KEEP.
      // Alias of a method defined in the same class (`x = method`, or
      // a chained assignment `__setitem__ = ... = popitem = _fail`):
      // the names are one object with a live method, part of the
      // class's interface — never SAFE.
      if (def.chainedAlias) {
        add({ ...common, grade: 'KEEP', reason: `alias of ${def.chainedAliasOf || 'a method'} in the same class — the name is the same object as the method, part of the class interface` });
        continue;
      }
      // A class that subclasses an externally-defined base and defines
      // only attributes (no methods) is a framework-consumed config
      // class (a Pygments Style subclass): the framework reads the
      // attributes at runtime, so they are KEEP, never SAFE.
      if (def.configClassAttr) {
        add({ ...common, grade: 'KEEP', reason: 'config class: subclass of an externally-defined base that defines only attributes — the framework reads the attributes at runtime' });
        continue;
      }
      // Class-attribute override family (FP-6). A class attribute that
      // overrides one defined on an ancestor class, or that a subclass
      // overrides, is part of the inherited class interface: the
      // framework reads it via attribute lookup on instances
      // (`connection.features.supports_x`, `self.arity`), not via a
      // code reference to the defining file. REVIEW, never SAFE. This
      // sits AFTER the config-class rule above on purpose: a config
      // class attribute is KEEP (the framework reads the whole class),
      // and these rules only ever demote a finding that would otherwise
      // be SAFE — never a KEEP.
      if (def.className && def.kind === 'variable') {
        const ovr = classAttrOverride(file, def.className, def.name);
        if (ovr && ovr.fromAncestor) {
          add({ ...common, grade: 'REVIEW', reason: `class attribute overrides ${def.name} defined on ancestor class ${ovr.fromAncestor.name} (${relOf(ovr.fromAncestor.file)}) — part of the inherited interface, read via attribute lookup` });
          continue;
        }
        if (ovr && ovr.bySubclass) {
          add({ ...common, grade: 'REVIEW', reason: `class attribute overridden by subclass ${ovr.bySubclass.name} (${relOf(ovr.bySubclass.file)}) — part of the class interface, read via attribute lookup` });
          continue;
        }
        // Cross-file attribute read (FP-6): another file reads this
        // name as an attribute (`obj.<name>` / `self.<name>`). Only
        // attribute syntax counts — a bare-name match elsewhere is not
        // the same evidence — and the grade is REVIEW, never KEEP: the
        // same attribute name can exist on an unrelated object (a
        // coincidental match is possible), so a human still checks, but
        // the attribute is never auto-deleted. Reads from files already
        // graded SAFE-dead do not count (dead code citing dead code).
        const readers = attrReadElsewhere(file, def.name);
        if (readers.length > 0) {
          add({ ...common, grade: 'REVIEW', reason: `read as .${def.name} in ${readers.length} other file${readers.length === 1 ? '' : 's'} (${readers.slice(0, 3).join(', ')}${readers.length > 3 ? ', ...' : ''}) — attribute lookup, not a code reference`, evidence: { ...common.evidence, attrReaders: readers } });
          continue;
        }
        // Documented in the repo's docs (Sphinx `.. attribute::`):
        // the docs promise the attribute exists, so it is public API
        // even when no code in the repo reads it (Django documents
        // BaseTaskBackend.supports_get_result in docs/ref/tasks.txt
        // as a backend capability third-party backends implement).
        const docPath = documentedClassAttrs.get(`${def.className}.${def.name}`);
        if (docPath) {
          add({ ...common, grade: 'REVIEW', reason: `documented as ${def.className}.${def.name} in ${docPath} — public API, review before deleting` });
          continue;
        }
      }
      // A class attribute documented with a Sphinx `#:` comment is part
      // of the class's documented public API (an extension-facing flag):
      // REVIEW, never SAFE.
      if (def.documentedAttr) {
        add({ ...common, grade: 'REVIEW', reason: 'documented class attribute (Sphinx #: comment) — part of the class public API' });
        continue;
      }
      // A class attribute assigned in a subclass of an externally-defined
      // base may override a parent attribute that parent-framework code
      // outside this repo reads (Werkzeug's Response.default_mimetype):
      // the parent source is not here to prove it dead, so REVIEW,
      // never SAFE.
      if (def.externalBase) {
        add({ ...common, grade: 'REVIEW', reason: 'class attribute in a subclass of an externally-defined base — may override a parent attribute read by the parent framework' });
        continue;
      }
      // A class attribute of a live class is part of the class's public
      // surface: any code holding the class, an instance, or a subclass
      // can read it by attribute lookup — including downstream code
      // outside this repo, which the in-repo graph cannot see. REVIEW,
      // never SAFE: the same reason methods are REVIEW at most. A
      // class attribute of a dead class keeps its normal grade:
      // nothing can reach the class, so the attribute is dead with it.
      // (Django's StaticFilesHandlerMixin.handles_files, Typer's
      // TyperGroup.command_class / group_class, and FastAPI's
      // HTTPBearer.bearerFormat all graded SAFE before this rule.)
      // Python only: a Java field is provable in-file when private,
      // and JS class fields are not recorded as definitions at all.
      if (parsed.language === 'py' && def.className && def.kind === 'variable' && liveClassNames.has(def.className)) {
        add({ ...common, grade: 'REVIEW', reason: `class attribute of live class ${def.className} — readable by attribute lookup from anywhere the class is reachable, including downstream code` });
        continue;
      }
      if (parsed.dynamic) {
        add({ ...common, grade: 'REVIEW', reason: `${onlyUsedBy ? `${onlyUsedBy}, but` : '0 callers, but'} file uses dynamic imports/reflection (${parsed.dynamicReasons[0] || 'dynamic'}) — cannot prove safe` });
        continue;
      }
      // ---- JVM (Java + Kotlin): private-only SAFE scope ----
      // Public / protected / package-private JVM members can be
      // reached from outside this file (another class, another
      // package, a framework), and whole dead classes are out of
      // scope: REVIEW at most, never SAFE. Private members are
      // provable in-file (Kotlin private is file-scoped at top
      // level and class-scoped for members), and only they can be
      // SAFE. Kotlin internal is module-scoped (batch 128): an
      // internal member grades through the same private path when
      // its module is proven completely scanned
      // (ktInternalEligible) or its effective visibility is
      // private; every other internal member stays REVIEW with
      // the unproven boundary named.
      //
      // This branch sits BEFORE the generic string-mention check
      // below on purpose: a local or parameter cannot be invoked by
      // name from another file, so a string that happens to contain
      // its name (single-letter names match everywhere) must not
      // demote it — locals grade on binding-resolved reads alone.
      // Non-local members still get the string check, inside the
      // branch, after the more specific annotation / framework
      // reasons.
      if (parsed.language === 'java' || parsed.language === 'kotlin') {
        const isKotlin = parsed.language === 'kotlin';
        const langLabel = isKotlin ? 'Kotlin' : 'Java';
        const methodNoun = isKotlin ? 'function' : 'method';
        const fieldNoun = isKotlin ? 'property' : 'field';
        // Locals and parameters grade on binding-resolved reads, not
        // on the file-level reference set: a same-named field read
        // elsewhere must not keep a local alive, and a local's own
        // reads resolve to the binding, not the name.
        if (def.local) {
          if ((def.readCount || 0) > 0) continue; // read somewhere: live, no finding
          // An entry main's parameter is part of the launcher
          // contract (`main(String[] args)` / `main(args: Array<String>)`):
          // the JVM passes it by signature, so an unread args is
          // never a finding (batch 130).
          if (def.entryMainParam) continue;
          // A framework-invoked member's parameter is part
          // of the reflective contract (graph.js marks it):
          // a Stapler form field bound by name, the service
          // instance SCR passes to a DS bind method — an
          // unread parameter is never a finding either.
          if (def.frameworkParam) continue;
          // An author suppression marker (@SuppressWarnings("unused")
          // on the line or the line above, batch 81) means the author
          // knows this local is unused and means to keep it — a
          // deliberate test, not an oversight. REVIEW, never SAFE.
          // Checked here, before the parameter/initHasEffect/SAFE
          // branches below, because the Java local branch returns
          // before the generic suppression cap is reached.
          const marker = suppressionMarker(srcLinesFor(file), def);
          if (marker) {
            add({ ...common, grade: 'REVIEW', reason: `unused local variable, but author-marked intentional (${marker}) — the author knows this name is unused; review before deleting` });
            continue;
          }
          if (def.bindingForm) {
            // A Kotlin destructuring local (`val (a, b) = pair`):
            // removing one name corrupts the declaration — the
            // component count must match. REVIEW, never SAFE.
            add({ ...common, grade: 'REVIEW', reason: 'unused destructuring target — removing it alone would corrupt the declaration; remove the whole destructuring instead' });
            continue;
          }
          if (def.isParameter) {
            // An unused parameter is never SAFE: deleting it changes
            // the method's arity, so every call site would break, and
            // --fix only deletes the declaration. A human removes the
            // parameter and updates its call sites together.
            add({ ...common, grade: 'REVIEW', reason: def.privateMethod ? `unused parameter of a private ${methodNoun} — removing it requires updating its call sites` : `unused parameter of a non-private ${methodNoun} — changing a public/protected signature is an API break, and removing it requires updating its call sites` });
            continue;
          }
          if ((def.writeCount || 0) > 0) {
            add({ ...common, grade: 'REVIEW', reason: 'local variable assigned but never read — deleting the declaration would leave the assignments behind' });
            continue;
          }
          // A load-bearing unused local (FJ-3): the initializer calls
          // a method or creates an object, so the declaration does
          // work even though the value is never read — advancing a
          // reader (JsonReader.nextName), validating input (new
          // SimpleDateFormat(pattern) throws on a bad pattern), or
          // running the measured work of a benchmark (gson.fromJson).
          // Deleting the declaration would remove that call. REVIEW,
          // never SAFE: a human decides whether the call matters.
          // A pure initializer (a literal, a name, arithmetic) stays
          // SAFE below.
          if (def.initHasEffect) {
            add({ ...common, grade: 'REVIEW', reason: 'unused local variable, but its initializer calls a method or creates an object — the call may have side effects, so deleting the declaration would remove the call' });
            continue;
          }
          add(withCascade({ ...common, grade: jvmGrade(parsed.language, 'SAFE'), reason: jvmSafeReason(parsed.language, def.kind === 'function' ? 'unused local function — never called' : 'unused local variable — never read or written') }));
          continue;
        }
        // JVM caller-def cascade (batch 133): this definition
        // held cross-file credit, but every attributed caller is
        // itself unreachable from live roots — the cascade
        // removes the "used" suppression and the grade still
        // comes from the JVM ceilings below (public/package/
        // protected REVIEW; a proven-module internal SAFE only
        // once every caller is proven SAFE, else the REVIEW cap).
        // A string mention keeps the ordinary string reason: the
        // cascade never outranks it.
        const jvmCascadeFires = Boolean(jvmCascadeInfo && jvmCascadeInfo.hadCredit
          && !jvmCascadeInfo.hasLiveCaller && !jvmCascadeInfo.unattributed
          && stringElsewhere.length === 0);
        const jvmCascadeWho = jvmCascadeFires
          ? `only used by definitions no live code reaches (${jvmCascadeInfo.deadCallerLabels.slice(0, 3).join(', ')}${jvmCascadeInfo.deadCallerLabels.length > 3 ? ', ...' : ''})`
          : '';
        const jvmCascadeCapReview = jvmCascadeFires
          && jvmCascadeInfo.deadCallerDefs.some((c) => !provenDeadDefs.has(c));
        const jvmCascadeEvidence = jvmCascadeFires
          ? { ...common.evidence, cascade: { via: jvmCascadeInfo.deadCallerLabels, depth: jvmCascadeInfo.depth } }
          : common.evidence;
        if (def.kind === 'class') {
          // A class holding the entry main is launched by the JVM
          // by name — proven live, never a finding.
          if (parsed.definitions.some((d) => d.isEntryMain && d.className === def.name)) continue;
          // A class a build file registers as its main class
          // (batch 138) is launched by the JVM by name the same
          // way, main method or not — never a finding. Its
          // methods still grade normally below. A provider a
          // test-classpath services file names (batch 148) is
          // instantiated by the test runner by name the same
          // way — never a class finding either.
          if (def.isMainClass || def.isTestServiceClass) continue;
          // A class named by AndroidManifest.xml is instantiated
          // by the Android framework by name (batch 130) — kept,
          // with the manifest as the evidence.
          if (def.androidComponent) {
            add({ ...common, grade: 'KEEP', reason: 'AndroidManifest component — instantiated by the Android framework by name' });
            continue;
          }
          add(jvmCascadeFires
            ? { ...common, grade: 'REVIEW', reason: `${jvmCascadeWho} — no live caller reaches it; whole dead classes are out of scope for this tool`, evidence: jvmCascadeEvidence }
            : { ...common, grade: 'REVIEW', reason: `${langLabel} class — whole dead classes are out of scope for this tool` });
          continue;
        }
        if (def.kind !== 'method' && def.kind !== 'variable') {
          add({ ...common, grade: 'REVIEW', reason: `${langLabel} member — REVIEW at most, never SAFE` });
          continue;
        }
        // The entry main (Kotlin top-level `fun main`, a @JvmStatic
        // main in a companion/object, or Java `public static void
        // main`) is launched by the JVM by name — the entry point
        // itself is never a finding. A framework entry function
        // (batch 130: a Ktor module named in application.conf) is
        // invoked by the framework the same way.
        if (def.isEntryMain || def.isFrameworkEntry) continue;
        // An abstract method is a contract declaration: deleting it
        // breaks every implementer, and the enclosing type's
        // finding is the actionable unit — never flagged itself.
        // (Native methods keep their own KEEP rule below.)
        if (def.abstract && !def.native) continue;
        if (def.visibility !== 'private' && !ktInternalEligible(def)) {
          if (jvmCascadeFires) {
            const covReasonJvm = coverageDemotionReason(coverage, file, def, parsed);
            add({
              ...common, grade: 'REVIEW', evidence: jvmCascadeEvidence,
              reason: covReasonJvm || `${jvmCascadeWho} — no live caller reaches it; ${def.visibility === 'package' ? 'package-private' : def.visibility} ${langLabel} ${def.isConstructor ? 'constructor' : def.kind === 'method' ? methodNoun : fieldNoun} is reachable from outside this file, so REVIEW at most`,
            });
            continue;
          }
          add({ ...common, grade: 'REVIEW', reason: def.visibility === 'internal'
            ? (def.override
              ? `internal override ${def.kind === 'method' ? methodNoun : fieldNoun} — dispatched through its supertype, so deleting it breaks the override contract`
              : (def.open || def.classKind === 'interface')
                ? `open internal Kotlin ${def.isConstructor ? 'constructor' : def.kind === 'method' ? 'function' : 'property'} — overridable inside the module, so deleting it can break an override`
                : `internal Kotlin ${def.isConstructor ? 'constructor' : def.kind === 'method' ? 'function' : 'property'} — module-scoped, and ${ktModule ? ktModule.reason : 'no Gradle/Maven module boundary is proven for this file'}`)
            : def.override
              ? `override ${def.kind === 'method' ? methodNoun : fieldNoun} — dispatched through its supertype, reachable from outside this file`
              : `${def.visibility === 'package' ? 'package-private' : def.visibility} ${langLabel} ${def.isConstructor ? 'constructor' : def.kind === 'method' ? methodNoun : fieldNoun} — reachable from outside this file` });
          continue;
        }
        // Private member, or a proven-module internal member
        // (batch 128), from here on. visLabel keeps every reason
        // below honest about which tier proved the member.
        const visLabel = def.visibility === 'internal' ? 'internal' : 'private';
        // Kotlin expect/actual: the pair is matched by the compiler
        // across source sets, so neither side is provable from one
        // file. REVIEW at most, never SAFE (a private expect/actual
        // is not legal Kotlin, so this is defensive). Like the
        // demotions below, it fires only for a method the arity
        // test says is not live: an expect member live code calls
        // is used, and gets no finding (batch 128).
        if (def.expectActual && (def.kind !== 'method' || (javaArityIsLive && !javaArityIsLive(def)))) {
          add({ ...common, grade: 'REVIEW', reason: 'expect/actual declaration — matched by the compiler across source sets, never auto-deleted' });
          continue;
        }
        // Private member from here on.
        // An author suppression marker (@SuppressWarnings("unused")
        // in Java, @Suppress("unused") in Kotlin) means the author
        // knows this member is unused and means to keep it — a
        // deliberate test, not an oversight. REVIEW, never SAFE,
        // and it outranks the annotated KEEP below: the marker
        // annotation itself is not framework invocation. Unless
        // another annotation is present too (@Serial, @Contract, a
        // picocli @Option): then a framework really does reach the
        // member and the suppression only silences the compiler, so
        // the annotated KEEP below wins (junit5 batch-126 bench:
        // serialPersistentFields, throwAs, the picocli fields).
        const otherAnnotations = (def.annotations || []).filter((a) => a !== 'Suppress' && a !== 'SuppressWarnings');
        const jvmMarker = suppressionMarker(srcLinesFor(file), def, true);
        if (jvmMarker && otherAnnotations.length === 0) {
          add({ ...common, grade: 'REVIEW', reason: `unused ${visLabel} ${def.kind === 'method' ? methodNoun : fieldNoun}, but author-marked intentional (${jvmMarker}) — the author knows this name is unused; review before deleting` });
          continue;
        }
        // The three KEEPs below carry the batch-46 arity guard
        // (batch 130): a method live code calls gets no finding at
        // all, however it is annotated — a private @Composable
        // helper called from a live composable, or a private
        // @Transactional helper called from a public method, is
        // used code, not a KEEP. Fields need no guard: they reach
        // here only when unread from live code. When arity data is
        // unavailable the method falls through to the "arity data
        // unavailable" REVIEW below instead.
        if ((def.annotations || []).length > 0
          && (def.kind !== 'method' || (javaArityIsLive && !javaArityIsLive(def)))) {
          add({ ...common, grade: 'KEEP', reason: `annotated @${otherAnnotations[0] || def.annotations[0]} — framework-invoked, never auto-deleted` });
          continue;
        }
        if (def.native && (def.kind !== 'method' || (javaArityIsLive && !javaArityIsLive(def)))) {
          add({ ...common, grade: 'KEEP', reason: 'native method — implemented outside Java, never called from Java source' });
          continue;
        }
        // Kotlin external function (batch 128): the declaration
        // names a native implementation, and native code invokes
        // JVM methods by name through JNI — a name no Kotlin call
        // site needs. REVIEW, never SAFE.
        if (def.external) {
          add({ ...common, grade: 'REVIEW', reason: 'external function — implemented in native code, which may invoke it by name through JNI, so it is never auto-deleted' });
          continue;
        }
        if (def.name === 'serialVersionUID') {
          add({ ...common, grade: 'KEEP', reason: 'serialVersionUID — read by Java serialization, never auto-deleted' });
          continue;
        }
        // Java serialization callbacks (FJ-4): private methods the
        // serialization runtime invokes by reflection. The (name,
        // arity) pair is the contract — see rules/java-policy.js.
        if (isJavaSerializationCallback(def)
          && (def.kind !== 'method' || (javaArityIsLive && !javaArityIsLive(def)))) {
          add({ ...common, grade: 'KEEP', reason: `private ${def.name} — Java serialization callback, invoked by the serialization runtime via reflection, never called from source` });
          continue;
        }
        // Private enum constructor (FJ-2b): an enum's constants
        // invoke its constructor at class-load time, and the call
        // graph records that (batch 10: enum_constant nodes are
        // constructor calls), so an invoked constructor is live and
        // gets no finding — this rule only fires for a constructor
        // no constant invokes, and even then it is KEEP, never SAFE:
        // the constructor is the wrong deletion unit for an enum;
        // delete the constant, or the enum, instead.
        if (def.isConstructor && (def.classKind === 'enum_declaration' || def.classKind === 'enum_class')
          && (!javaArityIsLive || !javaArityIsLive(def))) {
          add({ ...common, grade: 'KEEP', reason: 'private enum constructor — no enum constant invokes this constructor, but the constructor is the wrong deletion unit for an enum; delete the constant, or the enum, instead' });
          continue;
        }
        // Private constructor of a utility class (FJ-2): every
        // member of the class is static, so the constructor is an
        // instantiation guard, not dead code — its purpose is
        // precisely to be uncallable. Deleting it would expose a
        // public default constructor and change the class's API
        // (and trip Error Prone's PrivateConstructorForUtilityClass
        // check). See README "Java scope" for the policy. A
        // constructor actually called from live code is live and
        // gets no finding — this rule only fires for uncalled ones.
        if (!isKotlin && def.isConstructor && def.className && javaUtilityClasses && javaUtilityClasses.has(def.className)
          && (!javaArityIsLive || !javaArityIsLive(def))) {
          add({ ...common, grade: 'KEEP', reason: `private constructor of utility class ${def.className} — every member is static, so the constructor is an instantiation guard, not dead code; deleting it would expose a public default constructor` });
          continue;
        }
        // The enclosing-class stereotype check is data-driven as well as
        // hardcoded: FRAMEWORK_CLASS_ANNOTATIONS (parse-java.js) is the
        // fallback for the core stereotypes and Lombok, and the
        // framework packs contribute their keepClassAnnotations lists
        // (frameworks/spring.json, frameworks/jackson-jpa.json) — so a
        // pack-only stereotype such as @ControllerAdvice or
        // @JsonIgnoreProperties keeps members at REVIEW too, with no
        // annotation list hardcoded here for the new packs.
        // Arity guard (batch 46, batch 41's placement trap): the three
        // demotions below — framework class, same-file string mention,
        // cross-file string mention — fire only for a method the arity
        // test says is not live. A method live code calls gets no
        // finding at all, however it is named (a @Service helper called
        // by a public method, a helper printed by its caller, a helper
        // named in another file's string). Fields need no guard: they
        // reach here only when unread from live code. When arity data
        // is unavailable the method falls through to the "arity data
        // unavailable" REVIEW below instead.
        const fwClassAnn = (def.classAnnotations || []).find((a) => classAnnotationsFor(packsForFile(file)).has(a));
        if (fwClassAnn && (def.kind !== 'method' || (javaArityIsLive && !javaArityIsLive(def)))) {
          add({ ...common, grade: 'REVIEW', reason: `enclosing class is annotated @${fwClassAnn} — the framework may invoke this member` });
          continue;
        }
        if (def.stringMention && (def.kind !== 'method' || (javaArityIsLive && !javaArityIsLive(def)))) {
          add({ ...common, grade: 'REVIEW', reason: 'referenced by name in a string literal in this file — possible reflective use' });
          continue;
        }
        // Named by a Javadoc {@link} / {@linkplain} / @see in this
        // file (batch 41, research 2026-12-04 false SAFE 1): the
        // documentation references the member by name, so deleting it
        // breaks the Javadoc reference — the same reason a doc-only
        // import stays live (FJ-1). REVIEW, never SAFE: the link is a
        // documentation reference, not a runtime call, so a human
        // decides whether the member or the doc goes. A member named
        // only in plain prose or in a {@code} token is not demoted —
        // the parser records only tag targets. A private method still
        // needs the arity check below: a Javadoc-linked method that
        // live code actually calls is live and gets no finding — the
        // link alone does not make a called method dead (junit5's
        // AnnotationUtils.findAnnotation is the live example: called
        // by the public overloads, @see-linked in their docs). So the
        // demotion fires only for a method the arity test says is not
        // live, or for a field (fields reach here only when unread
        // from live code, so they need no guard). When arity data is
        // unavailable (stale parse) the method falls through to the
        // "arity data unavailable" REVIEW below instead.
        if (def.javadocMention && (def.kind !== 'method' || (javaArityIsLive && !javaArityIsLive(def)))) {
          add({ ...common, grade: 'REVIEW', reason: isKotlin ? 'referenced by a KDoc link in this file — removing it breaks the KDoc reference' : 'referenced by a Javadoc {@link} / @see in this file — removing it breaks the Javadoc reference' });
          continue;
        }
        if (stringElsewhere.length > 0 && (def.kind !== 'method' || (javaArityIsLive && !javaArityIsLive(def)))) {
          add({ ...common, grade: 'REVIEW', reason: `${onlyUsedBy ? `${onlyUsedBy}, but` : 'no live callers, but'} referenced by name as a string elsewhere` });
          continue;
        }
        if (def.kind === 'variable') {
          if ((def.writeCount || 0) > 0) {
            add({ ...common, grade: 'REVIEW', reason: `${visLabel} ${fieldNoun} written but never read — deleting the declaration would leave the assignments behind` });
            continue;
          }
          // A load-bearing unused field (batch 11, the field analog
          // of FJ-3 for locals): the initializer calls a method or
          // creates an object, so the declaration does work even
          // though the field is never read — the call runs when the
          // class loads / an instance is created. Deleting the
          // declaration would remove that call. REVIEW, never SAFE:
          // a human decides whether the call matters. A pure
          // initializer (a literal, a name, arithmetic) stays SAFE
          // below.
          if (def.initHasEffect) {
            add({ ...common, grade: 'REVIEW', reason: `unused ${visLabel} ${fieldNoun}, but its initializer calls a ${methodNoun} or creates an object — the call may have side effects, so deleting the declaration would remove the call` });
            continue;
          }
          // JS-interop keep-alive (batch 131): a property whose
          // initializer is a bare reference to an external
          // declaration retains that external module — Kotlin/JS
          // emits an @JsModule import only for referenced
          // externals, so deleting the property can drop the
          // module's registration side effects. REVIEW, never
          // SAFE: a human decides whether the retention matters.
          if (def.externalRefInit) {
            add({ ...common, grade: 'REVIEW', reason: `unused ${visLabel} ${fieldNoun}, but its initializer references an external declaration — the JS-interop keep-alive idiom, so deleting it can drop the external module import` });
            continue;
          }
          // Coverage demotion (batch 27): the same rule as the
          // generic path — a field whose body lines were executed is
          // not provably dead. Body lines only, so a one-line field
          // is never demoted; the def line itself executes at class
          // load and proves nothing. (Unreachable findings and dead
          // imports get no coverage check: no coverage signal can
          // exist for code that never runs or for an import line.)
          // A Kotlin property is the exception (batch 129): its
          // execution lives on its getter/setter records, so an
          // executed accessor demotes a one-line custom getter
          // the body-line check cannot see.
          const propCov = coverage && isKotlin
            ? coverageForProperty(coverage, file, kotlinAccessorNames(def), def.startLine, def.endLine, jvmCoverageHints(def, parsed))
            : null;
          if (propCov && propCov.hits > 0) {
            add({ ...common, grade: 'REVIEW', reason: '0 static callers, but coverage records show its getter/setter was executed — something accesses it, likely dynamically or via a framework' });
            continue;
          }
          const fieldBodyCov = coverage ? coverageForSymbolBody(coverage, file, def.startLine, def.endLine) : null;
          if (fieldBodyCov && fieldBodyCov.pct > 0) {
            add({ ...common, grade: 'REVIEW', reason: `0 static callers, but ${fieldBodyCov.pct}% of its body lines are covered by tests — something executes it, likely dynamically or via a framework` });
            continue;
          }
          // PMD 6.50 rule for fields, class side (batch 42, research
          // 2026-12-04 false SAFE 5): annotations often enable a
          // framework (dependency injection, mocking, Lombok) that
          // uses the field by reflection or other means static
          // analysis cannot see. PMD ignores a private field when
          // the field has ANY annotation OR the enclosing class has
          // ANY annotation — a denylist cannot cover unknown
          // frameworks (a @CustomBean class's unused field graded
          // SAFE). The field's own annotation is already covered
          // above: any annotated private member is KEEP
          // ("framework-invoked"). The missing half is the class
          // side — the known-framework check above only fires for
          // stereotypes in the packs, so a field in a class with any
          // other annotation is REVIEW at most, never SAFE. This
          // sits after the write / load-bearing / coverage checks
          // above, so it only fires for a field that would otherwise
          // grade SAFE — the more specific REVIEW reasons keep their
          // wording. The blanket is field-specific on purpose: it is
          // NOT extended to methods — a @Service class's dead
          // private helper is the most common real Java dead code,
          // and an annotated method is already base-kept when the
          // annotation is on the method itself.
          const annClass = (def.classAnnotations || []).find((a) => !classAnnotationsFor(packsForFile(file)).has(a));
          if (annClass) {
            add({ ...common, grade: 'REVIEW', reason: isKotlin ? `enclosing class is annotated @${annClass} — an annotation may enable framework use of this property by reflection, so it is never auto-deleted` : `enclosing class is annotated @${annClass} — an annotation may enable framework use of this field by reflection, so it is never auto-deleted (PMD 6.50 rule)` });
            continue;
          }
          // Reflective lookup with a computed name (batch 45,
          // research 2026-12-04 false SAFE 2): the enclosing class
          // calls getDeclaredMethod / getMethod / getDeclaredField
          // with a non-literal first argument, so it may invoke ANY
          // of its private members by name at runtime — the name is
          // not in source as a literal, so no string mention
          // protects the member (the probe: ReflectConcat calls
          // getDeclaredMethod("by" + "NameOnly") and byNameOnly
          // graded SAFE). REVIEW at most, never SAFE. A literal
          // first argument names exactly one member, and that member
          // is already REVIEW via its own string mention, so only
          // non-literal lookups set the flag. This sits after the
          // write / load-bearing / coverage / PMD-6.50 checks above,
          // so it only fires for a field that would otherwise grade
          // SAFE — the more specific REVIEW reasons keep their
          // wording. Methods get the same rule in the method tail
          // below, after the arity check (a live-called method gets
          // no finding at all — batch 41's placement trap).
          if (def.reflectiveLookup) {
            add({ ...common, grade: 'REVIEW', reason: 'enclosing class looks up members by reflection with a computed name (getDeclaredMethod / getMethod / getDeclaredField with a non-literal argument) — this member may be invoked reflectively, so it is never auto-deleted' });
            continue;
          }
          // Kotlin data-class properties: the generated componentN /
          // copy / equals members read them, and destructuring
          // reaches them without naming them, so an unread data
          // property is not provable from name evidence alone in
          // this batch. REVIEW, never SAFE.
          if (def.dataClassProperty) {
            add({ ...common, grade: 'REVIEW', reason: 'data-class property — generated componentN/copy/equals members and destructuring can read it without naming it' });
            continue;
          }
          const fieldFinding = jvmCascadeFires
            ? {
              ...common, evidence: jvmCascadeEvidence,
              grade: jvmCascadeCapReview ? 'REVIEW' : jvmGrade(parsed.language, 'SAFE'),
              reason: jvmCascadeCapReview
                ? `${jvmCascadeWho} — a caller is itself only REVIEW, so this caps at REVIEW`
                : jvmSafeReason(parsed.language, `${jvmCascadeWho} — every caller is proven dead, so no live caller reaches it`),
            }
            : { ...common, grade: jvmGrade(parsed.language, 'SAFE'), reason: jvmSafeReason(parsed.language, def.visibility === 'internal' ? `internal ${fieldNoun} ${ktInternalProofLabel(def)}, never read or written, 0 string mentions` : `private ${fieldNoun}, never read or written, 0 string mentions`) };
          // 0%-coverage corroboration, SAFE only: the Java SAFE gate
          // demotes this to REVIEW when --java-safe is off, and a
          // REVIEW finding carries no corroboration.
          add(withCascade(withCorroboration(fieldFinding, fieldFinding.grade === 'SAFE' && coverageCorroboratesDead(coverage, file, def.name, def.startLine, def.endLine, def.arity, jvmCoverageHints(def, parsed)), CORROBORATED_SYMBOL_SUFFIX)));
          continue;
        }
        // Private method / constructor: arity-aware liveness.
        if (!javaArityIsLive) {
          add({ ...common, grade: 'REVIEW', reason: `${visLabel} ${methodNoun} with 0 name-based callers, but arity data is unavailable (stale parse) — cannot prove safe` });
          continue;
        }
        if (javaArityIsLive(def)) continue; // called from live code: no finding
        // Implicit JUnit 5 @MethodSource provider (batch 43, research
        // 2026-12-04 false SAFE 3): a @ParameterizedTest method in
        // this class with a bare @MethodSource is fed at runtime by
        // the same-named static method in the same class — JUnit
        // resolves the provider by name, with no call in source (the
        // Sonar S1144 shape: even full semantic analysis misses the
        // implicit reference). KEEP, like the serialization
        // callbacks: the runtime invokes it by reflection. This sits
        // after the arity check on purpose: a provider live code
        // also calls gets no finding at all (batch 41's placement
        // trap).
        if (def.implicitMethodSource) {
          add({ ...common, grade: 'KEEP', reason: 'JUnit 5 @MethodSource provider — a @ParameterizedTest method in this class with a bare @MethodSource invokes this method by name at runtime (implicit provider)' });
          continue;
        }
        // CDI observer (batch 44, research 2026-12-04 false SAFE 4):
        // a private method with a parameter annotated @Observes is
        // invoked by the CDI container when the event fires — the
        // runtime resolves it by parameter type, with no call in
        // source (the Sonar S1144 CDI shape). KEEP, like the
        // serialization callbacks and the @MethodSource provider:
        // the container invokes it by reflection. Targeted on
        // purpose: only @Observes counts — Sonar warns against
        // blanket-keeping methods with any annotated parameter
        // (@NonNull etc. imply no use). This sits after the arity
        // check: an observer live code also calls gets no finding
        // at all (batch 41's placement trap).
        if (def.observesParameter) {
          add({ ...common, grade: 'KEEP', reason: 'CDI observer — a parameter annotated @Observes means the CDI container invokes this method when the event fires (jakarta.enterprise.event.Observes / javax.enterprise.event.Observes), so it is never auto-deleted' });
          continue;
        }
        // Coverage demotion (batch 27, function records batch 35):
        // same rule as the generic path — a private method whose body
        // lines were executed is not provably dead (tests, framework
        // dispatch, dynamic calls the graph cannot see). A one-line
        // method has no body lines, so only its function record can
        // demote it.
        const methodCovReason = coverageDemotionReason(coverage, file, def, parsed);
        if (methodCovReason) {
          add({ ...common, grade: 'REVIEW', reason: methodCovReason });
          continue;
        }
        // Reflective lookup with a computed name (batch 45, research
        // 2026-12-04 false SAFE 2): see the field branch above. This
        // sits after the arity check on purpose: a member of a
        // reflective class that live code also calls gets no finding
        // at all (batch 41's placement trap) — the demotion fires
        // only for a member the arity test says is not live.
        if (def.reflectiveLookup) {
          add({ ...common, grade: 'REVIEW', reason: 'enclosing class looks up members by reflection with a computed name (getDeclaredMethod / getMethod / getDeclaredField with a non-literal argument) — this member may be invoked reflectively, so it is never auto-deleted' });
          continue;
        }
        const methodFinding = jvmCascadeFires
          ? {
            ...common, evidence: jvmCascadeEvidence,
            grade: jvmCascadeCapReview ? 'REVIEW' : jvmGrade(parsed.language, 'SAFE'),
            reason: jvmCascadeCapReview
              ? `${jvmCascadeWho} — a caller is itself only REVIEW, so this caps at REVIEW`
              : jvmSafeReason(parsed.language, `${jvmCascadeWho} — every caller is proven dead, so no live caller reaches it`),
          }
          : { ...common, grade: jvmGrade(parsed.language, 'SAFE'), reason: jvmSafeReason(parsed.language, def.visibility === 'internal'
            ? (def.isConstructor ? `internal constructor ${ktInternalProofLabel(def)}, never called with this arity, 0 string mentions` : `internal ${methodNoun} ${ktInternalProofLabel(def)}, no live callers by (name, arity), 0 string mentions`)
            : (def.isConstructor ? 'private constructor, never called with this arity, 0 string mentions' : `private ${methodNoun}, no live callers by (name, arity), 0 string mentions`)) };
        // 0%-coverage corroboration, SAFE only (see the field site
        // above): a one-line method is corroborable through its
        // function record, a multi-line one through its body lines.
        add(withCascade(withCorroboration(methodFinding, methodFinding.grade === 'SAFE' && coverageCorroboratesDead(coverage, file, def.name, def.startLine, def.endLine, def.arity, jvmCoverageHints(def, parsed)), CORROBORATED_SYMBOL_SUFFIX)));
        continue;
      }
      if (stringElsewhere.length > 0) {
        add({ ...common, grade: 'REVIEW', reason: `${onlyUsedBy ? `${onlyUsedBy}, but` : 'no live callers, but'} referenced by name as a string elsewhere` });
        continue;
      }
      // Def-level cross-file cascade (batch 132): this
      // definition held file-level credit (a live file imports
      // or calls its name) but no reachable definition uses it
      // — every attributed caller is itself unreachable, or the
      // import is never used by live code, or a re-export has
      // no consumer. The cascade removes the "used"
      // suppression; the grade still comes from the existing
      // ceilings, and a caller that is itself only REVIEW caps
      // the target at REVIEW (provenDeadDefs lifts the cap
      // once every caller grades SAFE).
      if (cascadeInfo && !cascadeInfo.unattributed && cascadeInfo.hadFileCredit
        && !cascadeInfo.hasLiveCrossCaller) {
        const viaDefs = cascadeInfo.deadCallerLabels;
        const viaFiles = cascadeInfo.spuriousFiles.map((g) => relOf(g));
        const via = viaDefs.length > 0 ? viaDefs : viaFiles;
        const capReview = cascadeInfo.deadCallerDefs.some((c) => !provenDeadDefs.has(c));
        const marker2 = suppressionMarker(srcLinesFor(file), def);
        const ceilingReview = (def.exported && (kind === 'library' || kind === 'unknown'))
          || (def.exported && reExportedFiles && reExportedFiles.has(file) && hasLiveReExporter(file))
          || Boolean(def.bindingForm) || Boolean(marker2) || Boolean(def.typeParams)
          || (def.kind === 'variable' && def.callInit && !def.exported)
          || (def.kind === 'variable' && def.typeAnnotation && !def.exported)
          || capReview;
        const covReason2 = ceilingReview ? null : coverageDemotionReason(coverage, file, def, parsed);
        const grade2 = ceilingReview || covReason2 ? 'REVIEW' : 'SAFE';
        const who = viaDefs.length > 0
          ? `only used by definitions no live code reaches (${viaDefs.slice(0, 3).join(', ')}${viaDefs.length > 3 ? ', ...' : ''})`
          : cascadeInfo.reExportFiles.length > 0
            ? `re-exported by ${cascadeInfo.reExportFiles.map((g) => relOf(g)).slice(0, 3).join(', ')} but no live code imports it through the re-export`
            : `imported by ${viaFiles.slice(0, 3).join(', ')} but never used by live code there`;
        const reason2 = covReason2
          ? covReason2
          : grade2 === 'SAFE'
            ? (cascadeInfo.deadCallerDefs.length > 0
              ? `${who} — every caller is proven dead, so no live caller reaches it${ignoredStringNote}`
              : `${who} — no live caller reaches it${ignoredStringNote}`)
            : capReview && cascadeInfo.deadCallerDefs.length > 0
              ? `${who} — a caller is itself only REVIEW, so this caps at REVIEW`
              : `${who} — no live caller reaches it`;
        const cascadeFinding = {
          ...common, grade: grade2, reason: reason2,
          evidence: { ...common.evidence, cascade: { via, depth: cascadeInfo.depth } },
        };
        add(grade2 === 'SAFE'
          ? withCorroboration(cascadeFinding, coverageCorroboratesDead(coverage, file, def.name, def.startLine, def.endLine, def.arity, jvmCoverageHints(def, parsed)), CORROBORATED_SYMBOL_SUFFIX)
          : cascadeFinding);
        continue;
      }
      // A module re-exported from a package __init__ (Python
      // `from . import colors as colors`) or a JS barrel is public API:
      // its contents are REVIEW at most, never SAFE — even in an app.
      // But only while the re-exporter is alive (batch 27): a barrel
      // nobody imports is dead, and its target's exports die with it.
      if (def.exported && reExportedFiles && reExportedFiles.has(file) && hasLiveReExporter(file)) {
        add({ ...common, grade: 'REVIEW', reason: 'exported via a package re-export — public API, never auto-deleted' });
        continue;
      }
      if (def.exported && kind === 'library') {
        add({ ...common, grade: 'REVIEW', reason: 'exported public API of a published package — never auto-deleted' });
        continue;
      }
      if (def.exported && kind === 'unknown') {
        // Exported but never imported anywhere. Same-file use already excluded
        // above (isUsed). This is a real candidate, but public surface —
        // REVIEW, not SAFE, unless it is also unexported in practice.
        add({ ...common, grade: 'REVIEW', reason: 'exported but never imported by any file in the repo' });
        continue;
      }
      if (def.kind === 'method') {
        // Methods are often called from outside the repo (objects, tests,
        // framework dispatch). Never SAFE on static evidence alone. A
        // #private method is the exception to the dispatch claim: only
        // code inside its class can call it, so the review unit is the
        // caller chain inside the class, not an external object.
        const methodReason = def.name.startsWith('#')
          ? (onlyUsedBy
            ? `${onlyUsedBy} — a #private method can only be called inside its class, so review the caller chain`
            : 'method with 0 in-repo callers — a #private method can only be called inside its class')
          : (onlyUsedBy
            ? `${onlyUsedBy} — could still be called via an object or framework`
            : 'method with 0 in-repo callers — could be called via an object or framework');
        add({ ...common, grade: 'REVIEW', reason: methodReason });
        continue;
      }
      // A name bound by unpacking / walrus / for / with / except / a
      // match-case pattern, or a direct element of an array
      // destructuring pattern, is REVIEW at most: deleting the name
      // alone would corrupt the statement — unpacking counts must match,
      // a for header needs its target, an alias is part of its clause, a
      // case capture is part of its pattern, and removing an array
      // element shifts the positions of later elements. A human removes
      // the whole statement instead. (Object-pattern bindings are
      // name-keyed and deletable, so they can still go SAFE — unless
      // the pattern has a rest sibling, which makes them
      // 'rest-destructure': removing one would put the property back
      // into the rest object.)
      if (def.bindingForm) {
        const bindingReasons = {
          unpack: 'unused unpacking target — removing it would change what the other targets receive; remove the whole assignment instead',
          walrus: 'unused walrus target — the name is bound by := inside an expression; removing it alone would corrupt the expression',
          for: 'unused for-loop target — removing it alone would corrupt the loop header; remove the whole loop instead',
          alias: 'unused with/except alias — removing it alone would corrupt the clause',
          match: 'unused match-case binding — removing it alone would corrupt the pattern; remove the whole case instead',
          'array-destructure': 'unused array-destructured binding — removing it would shift the positions of later elements; remove the whole destructuring instead',
          'rest-destructure': 'unused object-destructured binding next to a rest element — removing it would put the property back into the rest object; remove the whole destructuring instead',
        };
        add({ ...common, grade: 'REVIEW', reason: bindingReasons[def.bindingForm] || 'unused binding target — removing it alone would corrupt the statement' });
        continue;
      }
      // A `.pyi` stub definition is type information for a compiled
      // module that exists outside this repo (batch 75): an unimported
      // stub symbol is REVIEW at most — never SAFE, never auto-deleted.
      // This sits after the KEEP branches above (a stub dunder keeps
      // its KEEP reason) and after the method / binding REVIEW
      // branches, so it only ever catches what would otherwise grade
      // SAFE: an unexported stub symbol with 0 callers and 0 string
      // mentions (usually a private name like `_T_co` — a public name
      // already floors at REVIEW through the exported branches above).
      // An unimported stub symbol stays REVIEW forever unless a human
      // removes it from the stub — that is the correct conservatism
      // for compiled code, not a missed finding.
      if (isPyiFile) {
        add({ ...common, grade: 'REVIEW', reason: 'defined in a type stub (.pyi) for a compiled module — the symbol exists in compiled code outside this repo, review before deleting' });
        continue;
      }
      // Author-marked intentional (batch 81): a `# noqa` / eslint
      // disable / @ts-ignore / @SuppressWarnings("unused") on the
      // definition's line or the line above means the author knows the
      // name is unused — a keep-alive reference, a stripped rest
      // value, a test-only name. REVIEW, never SAFE: the tool must not
      // auto-delete what the author deliberately kept.
      const marker = suppressionMarker(srcLinesFor(file), def);
      if (marker) {
        add({ ...common, grade: 'REVIEW', reason: `unused, but author-marked intentional (${marker}) — the author knows this name is unused; review before deleting` });
        continue;
      }
      // A never-called generic function is often a type test (batch
      // 81): date-fns defines `function _test<T>(...)` inside `it`
      // blocks to assert generic type inference — the body must
      // type-check even though it never runs, so deleting it would
      // silently drop the assertion. REVIEW, never SAFE.
      if (def.typeParams) {
        add({ ...common, grade: 'REVIEW', reason: `generic function ${onlyUsedBy || 'with 0 callers'} — likely a type test (its body must type-check even though it never runs); review before deleting` });
        continue;
      }
      // An unused variable whose initializer may run user code (batch
      // 81): a call, a constructor, an await — the JS/TS and Python
      // analogue of the Java FJ-3 initHasEffect rule. Deleting the
      // declaration would remove the call, so REVIEW, never SAFE.
      // Exported names are excluded: an exported value's initializer
      // is the module's public surface (a SvelteKit `query(...)`
      // remote function, a factory export), and the tool's contract
      // is that an unused export in an app repo can go SAFE — the
      // export, not the call, is what the grader judges there.
      if (def.kind === 'variable' && def.callInit && !def.exported) {
        add({ ...common, grade: 'REVIEW', reason: 'unused variable, but its initializer calls a function or creates an object — the call may have side effects, so deleting the declaration would remove the call' });
        continue;
      }
      // An unused variable with an explicit type annotation (batch
      // 81): `const x: boolean = expr` asserts expr is assignable
      // to the annotation — deleting the declaration removes that
      // check (the date-fns `_assign` shape, a deliberate type
      // assertion in a test). REVIEW, never SAFE. A variable with
      // no annotation is a plain value. Exported names are excluded
      // for the same reason as callInit above.
      if (def.kind === 'variable' && def.typeAnnotation && !def.exported) {
        add({ ...common, grade: 'REVIEW', reason: 'unused variable, but it carries an explicit type annotation — the annotation asserts the initializer has that type, so deleting the declaration would remove the check' });
        continue;
      }
      // A local used by name as a string in the same file (batch 81):
      // a string forward reference (`Union[..., 'JSONObj', ...]`
      // resolves the name at runtime), which the bare-name reference
      // set cannot see. REVIEW, never SAFE.
      if (def.local && sameFileStringUse(srcLinesFor(file), def)) {
        add({ ...common, grade: 'REVIEW', reason: `${onlyUsedBy ? `${onlyUsedBy}, but` : '0 callers, but'} referenced by name as a string in this file (a string forward reference) — review before deleting` });
        continue;
      }
      // An exported symbol in a file live code names by path as a
      // string (`${location.origin}/src/runner`): the file grades
      // REVIEW through the path-mention net, and its exports are
      // the surface that reference loads, so they are REVIEW too —
      // deleting one would empty a file something names. An
      // unexported symbol is not that surface and can still go
      // SAFE on its own evidence. A config naming the file (a
      // Procfile, a workflow echo) runs it as a script, not a
      // module, so only a parsed code referrer demotes; an entry
      // file's dead export likewise stays SAFE.
      if (def.exported && !discovery.entries.has(file)) {
        // An importer's path mention is its import specifier, which
        // the import graph already owns: a dead export in an
        // imported file (the umami react.ts chain) stays SAFE.
        const pathRefs = [...filesMentioningFile(file)]
          .filter((g) => g !== file && !deadFiles.has(g) && files.has(g)
            && !(importsByFile.get(g) || []).some((e) => e.target === file))
          .map((g) => relOf(g));
        if (pathRefs.length) {
          add({
            ...common, grade: 'REVIEW',
            evidence: { ...common.evidence, stringRefs: pathRefs },
            reason: `${onlyUsedBy ? `${onlyUsedBy}, but` : '0 callers, but'} this file is referenced by path as a string elsewhere — its exports are that reference's surface, review before deleting`,
          });
          continue;
        }
      }
      // Unexported, 0 references, 0 string refs, no dynamic use — or an
      // exported symbol in an app repo, where there is no published
      // public surface to protect: SAFE — unless coverage says
      // otherwise. Coverage is a second, independent signal: a symbol
      // with no static callers whose body lines were executed (tests,
      // framework dispatch, dynamic calls the graph cannot see) is not
      // provably dead. Coverage can only demote SAFE to REVIEW, never
      // promote: stale or partial coverage data can add REVIEWs, never
      // false SAFEs. The check uses body lines only
      // (coverageForSymbolBody) when the report carries no record for
      // this function — a `def` / `function` / `class` line executes
      // when its module is imported, so counting it would demote every
      // function in an imported module. When the report does name the
      // function, its hit count decides instead: a one-line definition
      // becomes demotable, and a nested definition sharing the range
      // no longer demotes the outer one (see coverageDemotionReason).
      const covReason = coverageDemotionReason(coverage, file, def, parsed);
      if (covReason) {
        add({ ...common, grade: 'REVIEW', reason: covReason });
      } else {
        // 0%-coverage corroboration is the missing half of the
        // coverage signal: coverage used to only ever weaken a
        // finding (demote SAFE to REVIEW). A SAFE finding whose body
        // never ran in the covered runs now carries that second
        // observation as evidence — the grade stays SAFE.
        const safeFinding = { ...common, grade: 'SAFE', reason: def.exported ? `exported in an app repo, ${onlyUsedBy || '0 callers, 0 references'}, 0 string mentions` : ignoredStringNote ? `unexported, ${onlyUsedBy || '0 callers, 0 references'}${ignoredStringNote}` : `unexported, ${onlyUsedBy || '0 callers, 0 references'}, 0 string mentions` };
        add(withCascade(withCorroboration(safeFinding, coverageCorroboratesDead(coverage, file, def.name, def.startLine, def.endLine, def.arity, jvmCoverageHints(def, parsed)), CORROBORATED_SYMBOL_SUFFIX)));
      }
    }

    // ---- Dead imports ----
    // A name the file ALSO defines at top level is a conditional
    // definition, not a dead import: `if PY313: from copy import
    // replace / else: def replace(...)` (Django's utils/copy.py) provides
    // the same public name under every version, and the import IS the
    // public API on the branch where it runs. Deleting the import would
    // remove the name on that branch. An unconditional shadowing
    // (`from x import y` then a later `def y()`) looks the same and is
    // missed instead — a false negative, never a false SAFE.
    const topLevelDefNames = new Set();
    const srcLines = (info.src || '').split('\n');
    for (const d of parsed.definitions) {
      if (d.local) continue;
      // A `const foo = require('./foo')` binding is the import itself,
      // not a second definition of the name: the definition sits on the
      // require line, so it must not shield the import. A genuine
      // shadowing definition (`def replace` under `else:` in Django's
      // utils/copy.py) sits on its own line. Only variable definitions
      // are excluded: a require binding is always a variable
      // declarator, while a function definition whose line merely
      // mentions require (a parameter named `require`) is still a
      // shadowing definition. (Same exclusion as the web analyzer,
      // docs/analyzer.js, which does not gate on kind.)
      if (d.kind === 'variable') {
        // A require binding is the import itself, not a second
        // definition of the name: it sits inside (or around) the
        // import statement's range, including multi-line destructured
        // forms (batch 27). The same-line test below is the fallback
        // for imports without a recorded range.
        if (importBindingDefs.has(d)) continue;
        const defLine = srcLines[d.startLine - 1] || '';
        if (/require\s*\(/.test(defLine) || /^\s*import\b/.test(defLine)) continue;
      }
      topLevelDefNames.add(d.name);
    }
    // A `.svelte` file's imports may be used in its markup, which is
    // not parsed (see parse-svelte.js) — an import that looks unused
    // in the script blocks is never a dead import here. The import
    // edge itself still counts: the target's exports are live.
    // Same for a template-bearing `.gjs` / `.gts` file (batch 71):
    // its imports may be used in its `<template>` markup, which is
    // not parsed (see parse-gjs.js).
    for (const imp of (isSvelteFile || isGjsFile) ? [] : parsed.imports) {
      if (imp.sideEffect || imp.reExport) continue;
      for (const n of imp.names || []) {
        if (n.kind === 'namespace') continue; // import * as ns — usage is via ns.x
        if (topLevelDefNames.has(n.local)) continue; // conditional definition of the same name
        if (!parsed.references.has(n.local) && !callNames.has(n.local)) {
          const isTestFile = isTest;
          // Import-as-probe (FP-13): an unused import inside try/except
          // exists to test whether the dependency is installed (Django's
          // `try: import numpy` flag, `try: from PIL import Image`); the
          // import IS the use. REVIEW, never SAFE — a leftover optional
          // import in a try block looks identical, so a human checks.
          // JVM imports are REVIEW while their SAFE gate is off.
          const javaImportGated = (parsed.language === 'java' && !javaSafeEnabled) || (parsed.language === 'kotlin' && !kotlinSafeEnabled);
          // Kotlin lowercase imports name functions or properties,
          // which operator, infix, delegate and destructuring
          // conventions can use without the name ever appearing
          // (`a + b` reaches an imported `plus`). REVIEW, never
          // SAFE; a capitalized (type-like) import has no such
          // invisible use and grades like a Java import.
          const kotlinConventionImport = parsed.language === 'kotlin' && /^[a-z_]/.test(n.local);
          // Python test files (batch 81, Skylos 5.11.0 folder roles):
          // an unused import there is dead code like anywhere else —
          // except the names pytest/unittest read from the test
          // module's namespace, which stay KEEP (testNamespaceReason).
          // Other languages keep the blanket test-file KEEP: only
          // Python has the namespace mechanism.
          const isPyTestFile = isTestFile && parsed.language === 'py';
          const namespaceReason = isPyTestFile ? testNamespaceReason(file, rel, imp, n) : null;
          const keptAsTestFile = isTestFile && (!isPyTestFile || namespaceReason);
          const grade = keptAsTestFile ? 'KEEP' : (imp.inTryExcept || javaImportGated || kotlinConventionImport) ? 'REVIEW' : 'SAFE';
          add({
            category: 'import', file: rel, symbol: n.local, grade,
            startLine: imp.range.startLine, endLine: imp.range.endLine,
            rangeStart: imp.range.startIndex,
            size: imp.range.endIndex - imp.range.startIndex,
            reason: keptAsTestFile ? (namespaceReason ? `unused import in a test file — kept: ${namespaceReason}` : 'unused import in a test file (kept)') : imp.inTryExcept ? `imported "${n.imported}" from "${imp.source}" inside try/except but never referenced — the import itself may be the availability probe` : javaImportGated ? `imported "${n.imported}" from "${imp.source}" but never referenced in this file. ${parsed.language === 'kotlin' ? KOTLIN_SAFE_GATE : JAVA_SAFE_GATE}` : kotlinConventionImport ? `imported "${n.imported}" from "${imp.source}" but never referenced by name in this file — a Kotlin function import can be used invisibly by operator, infix, delegate or destructuring conventions` : `imported "${n.imported}" from "${imp.source}" but never referenced in this file`,
            evidence: { importers: 0, callers: 0, stringRefs: [], exported: false, coveragePct: null, ...evidenceBase },
            deleteDiff: `remove "${n.local}" from import of "${imp.source}" in ${rel}`,
          });
        }
      }
    }

    // ---- Unreachable code ----
    // Test files are KEEP at most: a test's unreachable branch is the
    // test's business (an assertion after a throw, a generator kept
    // alive), never a SAFE delete.
    for (const u of parsed.unreachable || []) {
      add({
        category: 'unreachable', file: rel, symbol: null, grade: isTest ? 'KEEP' : jvmGrade(parsed.language, 'SAFE'),
        startLine: u.line, endLine: u.line,
        rangeStart: u.range ? u.range.startIndex : undefined,
        size: u.snippet ? u.snippet.length : 0,
        reason: isTest ? 'unreachable code in a test file (kept)' : (parsed.language === 'java' && !javaSafeEnabled ? `${u.reason}. ${JAVA_SAFE_GATE}` : parsed.language === 'kotlin' && !kotlinSafeEnabled ? `${u.reason}. ${KOTLIN_SAFE_GATE}` : u.reason),
        evidence: { importers: 0, callers: 0, stringRefs: [], exported: false, coveragePct: null, ...evidenceBase },
        deleteDiff: u.snippet || '',
      });
    }
    }
  }

  // ---- Dead dependencies (JS only) ----
  if (discovery.pkg && discovery.pkg.dependencies) {
    // A dependency is used when a real import/require names it (exact
    // or subpath: lodash/fp, @scope/pkg/sub), when a package.json
    // script names it, or when a code/config string names it (the
    // strict string-reference pass — prose in a README never counts).
    // The old check scanned every text file for the bare name, so a
    // README mention counted as usage, and a scoped name (@scope/pkg)
    // could never match at all (\b fails before '@').
    const pkgJsons = new Set(discovery.textFiles.filter((f) => path.basename(f) === 'package.json'));
    // Framework-consumed dependencies (batch 114): a pack active
    // for the root package may declare a dependency the framework
    // itself imports (Nuxt consumes vue through its runtime and
    // the SFC compiler), so app code never names it. Credited
    // before the import scan, per root package only — a plain
    // package's vue still reports.
    const rootPacks = packsForFile(path.join(discovery.root, 'package.json'));
    for (const [dep] of Object.entries(discovery.pkg.dependencies)) {
      if (frameworkKeepsDependency(rootPacks, dep)) continue;
      let found = false;
      for (const [, info] of graph.files) {
        if (info.language !== 'js' || !info.parsed) continue;
        if (info.parsed.imports.some((imp) => imp.source && (imp.source === dep || imp.source.startsWith(dep + '/')))) { found = true; break; }
        // Dynamic imports are real imports too: `await import('pkg')`
        // names the dependency, but its source never reaches the
        // string index (import specifiers are not free string mentions,
        // batch 31), so it must be counted here, not via filesMentioningDep.
        if ((info.parsed.dynamicImports || []).some((src) => src === dep || src.startsWith(dep + '/'))) { found = true; break; }
      }
      // package.json scripts count as usage (but not the dependencies
      // block itself — a dep must not count as used by its own entry).
      // Dep-aware match (batch 27): the plain symbol regex matched
      // `left-pad` inside `left-pad-x`, so a script naming only the
      // longer package kept the shorter dep alive.
      if (!found && depMentionRegExp(dep).test(JSON.stringify(discovery.pkg.scripts || {}))) found = true;
      if (!found) {
        for (const f of filesMentioningDep(dep)) {
          if (!pkgJsons.has(f)) { found = true; break; }
        }
      }
      if (!found) {
        add({
          category: 'dependency', file: 'package.json', symbol: dep, grade: 'REVIEW',
          startLine: 1, endLine: null, size: 0,
          reason: `dependency "${dep}" is never imported, required, named in a script, or referenced by a code/config string — the depsnap prove-unused bet`,
          evidence: { importers: 0, callers: 0, stringRefs: [], exported: false, coveragePct: null, gitAgeDays: null, gitLastCommit: null, gitCommits: null },
          deleteDiff: `npm uninstall ${dep}`,
        });
      }
    }
  }

  return [...findingsById.values()];
}

// Explicit `loadFrameworks: loadFrameworks` (not shorthand): a shorthand
// property in `module.exports = {...}` records an export but not a use
// (parse-js.js), so the shorthand form reads the import as dead.
module.exports = { gradeFindings, loadFrameworks: loadFrameworks };
