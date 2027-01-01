'use strict';

/**
 * Incremental scan cache.
 *
 * Design recommendation (assembled from Knip / Skylos / graveyard
 * behaviour — see the advanced-research report §4.2; it is a design
 * recommendation, not a verified fact): cache per-file parse results,
 * keyed by content hash, and rebuild the import graph fresh on every
 * run from the cached parses plus fresh entry-point discovery.
 *
 * Cache key per file: SHA-256(file content) + tool version +
 * parser/grammar version + config hash. The config hash covers the
 * resolved entry points, the framework packs, the manifest files
 * (package.json / pyproject.toml / tsconfig / setup files) and the CLI
 * flags that affect findings. A config or tool/parser change therefore
 * forces a full re-parse automatically.
 *
 * Cached value per file: the parsed symbols (definitions, imports with
 * their sources, exports, calls, dynamic-import flags, decorator list,
 * string literals, unreachable ranges), plus the file's export set.
 * The resolved import edge list is NOT cached: an edge depends on the
 * whole repo file set (a new file can change what an import resolves
 * to), so the graph rebuilds edges from the cached parses every run,
 * which is exactly the "graph is always rebuilt" rule. Because the
 * graph is rebuilt, an export-set change in one file is picked up by
 * every file that imports it with no extra invalidation step.
 *
 * Safety: cache read/write failures are fail-open (warn, do a full
 * scan, never abort). `prove` results are never cached: only parses
 * are cached, and `prove` re-runs the test suite every time. A warm
 * run must produce identical findings to a cold run.
 *
 * Default location: node_modules/.cache/deadcode-map/cache.json when
 * the scanned root has a node_modules directory, else
 * .deadcode-map-cache.json next to the scanned root. Both are
 * gitignored-friendly (node_modules is ignored by convention; the
 * dotfile can be ignored with one line). The cache file is never a
 * committed source file.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const FORMAT_VERSION = 36; // v36: JS/TS parses credit a dynamic import() by where its promise/namespace value goes (an awaited or .then member read credits that member through a synthetic local, an escaping namespace/promise credits every export, a namespace/promise binding is scanned for its uses, a static namespace import gets the same member scan; a discarded promise/namespace credits nothing) — v35 caches miss all of it, so a lazily loaded plugin served from one would grade REVIEW with its helper cascading; v35: JS/TS parses credit a require() by where its value goes (inline value use credits the default export through a synthetic local, a member read credits that member, an assignment binds its target, a spread credits every export; a discarded/test value credits nothing), read a static template-literal specifier, and no longer count a plain assignment or for-in/of target as a read — v34 caches miss all of it, so an inline-required plugin served from one would grade REVIEW with its helper cascading; v34: JS/TS definitions record their decorators from preceding siblings too (the TypeScript grammar puts an exported class's and a method's decorators beside the declaration, not inside it) and method definitions record classDecorators/classImplements for framework class-context keeps — v33 caches miss both, so a NestJS @Get handler or PipeTransform.transform served from one would grade REVIEW like an uncalled method; v33: TypeScript parses record export type * re-exports, import-equals require bindings and export = default exports — v32 caches miss them, so a type barrel served from one would grade its target unreferenced; v32: TypeScript method definitions record signatureOnly for a method_signature (interface/object-type contract, class overload signature, declare-class method) — v31 caches miss it, so a signature served from one would grade REVIEW like an uncalled method; v31: Java method and field definitions record protectedMember for DS inherited-member accessibility — v30 caches miss it, so a protected companion in a superclass in another package served from one would grade REVIEW; v30: Kotlin method and property definitions record annotationDetails (named arguments included) for DS reference companion registration — v29 caches miss them, so a Kotlin @Reference bind method served from one would grade KEEP and its unbind companion REVIEW; v29: Java method and field definitions record annotationDetails for Jenkins @Extension factory/field registration — v28 caches miss them, so a factory served from one would grade as an uncalled method and cascade its helpers; v28: Kotlin class definitions record annotationDetails/abstractClass/topLevelClass/ownClassKind/innerClass and Java class definitions record staticClass for ServiceLoader provider registration (batch 150) — v27 caches miss them, so an @AutoService provider served from one would grade as an uncalled class and cascade its helpers; v27: Java class definitions record annotationDetails (qualified name + argument shape), abstractClass and topLevelClass for servlet component registration (batch 149) — v26 caches miss them, so an @WebServlet class served from one would grade as an uncalled class and cascade its helpers; v26: Kotlin parses record backticked constructor calls whose type name starts with punctuation as constructor calls (batch 133) — v25 caches record them as bare calls, so a `-JsonUtf8Reader` construction would earn its constructor no credit; v25: Java parses record supertypes through the superclass/super_interfaces/extends_interfaces grammar wrappers (batch 133) — v24 caches carry `supertypes: []` for every Java class, so dispatch-family credit and the JVM caller-def cascade would miss every Java override; v24: Kotlin parses credit callable references to bound locals and same-file properties, pick arity-compatible local overloads, stack the enclosing class into bare scoped keys, record invoked member reads for function-typed properties, read KDoc @throws/@see tag targets, and record external declarations plus externalRefInit keep-alive properties (batch 131) — v23 caches miss them, so a local used only via ::name, a member called inside a receiver lambda, or an import used only in @throws would grade SAFE; v23: Java parses record isEntryMain on `public static void main` and entryMainParam on entry-main parameters (Kotlin parameters too) (batch 130) — v22 caches miss them, so a Java main served from one would grade REVIEW and its args would look like an ordinary unused parameter; v22: Kotlin parses record suspend + inline on functions, jvmClassName on definitions, typeName on properties and hostName on local functions for JVM coverage identity (batch 129) — v21 caches miss them, so a suspend/extension/internal Kotlin member served from one would keep its coverage record unmatched and grade SAFE at 100% coverage; v21: Kotlin parses record open + external on definitions, receiverContext on calls/memberReads, and expect propagation to expect-class members; Java/Kotlin parses record paramTypes + returnType on definitions and argTypes on calls (batch 128 internal tier) — v20 caches miss them, so an open internal member served from one would look final and grade SAFE, and extension-receiver uses and overloads would earn no cross-file credit; v20: Java/Kotlin parses record memberReads (property/field reads with receiver typing), Java calls carry receiverClass, and constructor calls carry enclosingClass for the JVM member/accessor/constructor credit (batch 127) — v19 caches miss memberReads, so cross-file property reads and constructor calls would earn no credit; v19: .kt/.kts files are parsed and Java/Kotlin parses record packageName + facadeName for the JVM cross-file call credit (batch 126) — v18 caches hold no Kotlin parse and no packageName, so a Kotlin file served from one would grade as unparsed text and JVM callers would earn no credit; v18: .mdx files are parsed and JS/TS variable definitions record a graphql-tag initializer (batch 119) — v17 caches hold no .mdx parse and no graphqlTag flag, so a Gatsby page query served from one would grade as an ordinary dead export; v17: .vue files are parsed (batch 116) — v16 caches hold no .vue parse, and a .vue file served from one would grade as unparsed text; v16: JS/TS parses record memberRefs (batch 112) — v15 caches miss it, so the graph falls back to the references-minus-bare inference that graded live member reads SAFE; v15: JS/TS parses record an explicit type annotation on variable declarators (batch 81) — v14 caches miss typeAnnotation so annotated variables look flaggable; v14: Python parses count augmented-assignment targets as references and record full dotted class bases (batch 81) — v13 caches miss the `+=` read and flag `+=`-used imports unused, and miss fullBases so TestCase imports look unguarded
const DOTFILE_NAME = '.deadcode-map-cache.json';
const NODE_MODULES_CACHE_REL = path.join('node_modules', '.cache', 'deadcode-map', 'cache.json');

function toolVersion() {
  try {
    return require('../package.json').version;
  } catch (_) {
    return 'unknown';
  }
}

function parserVersion() {
  try {
    const versionOf = (name) => require(`${name}/package.json`).version;
    const parts = ['tree-sitter', 'tree-sitter-javascript', 'tree-sitter-typescript', 'tree-sitter-python', 'tree-sitter-java']
      .map((name) => `${name}@${versionOf(name)}`);
    // The Kotlin grammar is vendored (batch 126): its version comes
    // from the vendored package.json, and a missing vendor tree
    // (a partial install) must not break the version string.
    try {
      parts.push(`tree-sitter-kotlin@${require('../vendor/tree-sitter-kotlin/package.json').version}`);
    } catch (_) { parts.push('tree-sitter-kotlin@absent'); }
    return parts.join('+');
  } catch (_) {
    return 'unknown';
  }
}

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/** JSON with sorted object keys, so equal configs hash equally. */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

/** Config hash: resolved entry points, framework packs, manifest files, finding-affecting flags. */
function computeConfigHash(config) {
  return sha256(stableStringify(config));
}

function computeContentHash(content) {
  return sha256(typeof content === 'string' ? content : content);
}

/** Sorted exported names of a parsed file: its export set. */
function exportSetOf(parsed) {
  if (!parsed) return [];
  const names = new Set();
  for (const e of parsed.exports || []) if (e && e.name) names.add(e.name);
  for (const d of parsed.definitions || []) if (d && d.exported && d.name) names.add(d.name);
  return [...names].sort();
}

/**
 * Parsers return Sets for `references` (and `dunder` in Python); the
 * rest of the parsed shape is plain JSON. Serialise the Sets as arrays
 * and restore them on read, so a cached parse is identical to a fresh
 * one for every consumer (graph, confidence, fix).
 */
function serializeParsed(parsed) {
  if (!parsed) return null;
  const out = { ...parsed };
  out.references = [...(parsed.references || [])];
  if (parsed.dunder) out.dunder = [...parsed.dunder];
  return out;
}

function deserializeParsed(data) {
  if (!data) return null;
  const out = { ...data };
  out.references = new Set(Array.isArray(data.references) ? data.references : []);
  if (Array.isArray(data.dunder)) out.dunder = new Set(data.dunder);
  return out;
}

/** Default cache file for a scanned root (see the module header). */
function resolveCacheLocation(root, opts) {
  if (opts && opts.cacheLocation) return path.resolve(opts.cacheLocation);
  const absRoot = path.resolve(root);
  try {
    if (fs.statSync(path.join(absRoot, 'node_modules')).isDirectory()) {
      return path.join(absRoot, NODE_MODULES_CACHE_REL);
    }
  } catch (_) { /* no node_modules — fall through to the dotfile */ }
  return path.join(absRoot, DOTFILE_NAME);
}

function emptyCache() {
  return { entries: new Map(), valid: false, warning: null, avgParseMs: 0, parseParallelism: 0 };
}

/**
 * Load a cache file. Fail-open: a missing, corrupt, or incompatible
 * file yields an empty cache plus a warning, never an abort.
 */
function loadCache(location, expected) {
  const cache = emptyCache();
  let raw;
  try {
    raw = fs.readFileSync(location, 'utf8');
  } catch (_) {
    return cache; // missing cache is normal on a first run
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (_) {
    cache.warning = `ignoring corrupt cache file ${location}: not valid JSON`;
    return cache;
  }
  if (!data || data.format !== FORMAT_VERSION || typeof data.entries !== 'object' || data.entries === null) {
    cache.warning = `ignoring cache file ${location}: unsupported format`;
    return cache;
  }
  if (data.toolVersion !== expected.toolVersion) {
    cache.warning = `ignoring cache file ${location}: tool version changed (${data.toolVersion} -> ${expected.toolVersion})`;
    return cache;
  }
  if (data.parserVersion !== expected.parserVersion) {
    cache.warning = `ignoring cache file ${location}: parser version changed`;
    return cache;
  }
  if (data.configHash !== expected.configHash) {
    cache.warning = `ignoring cache file ${location}: scan configuration changed`;
    return cache;
  }
  for (const [rel, entry] of Object.entries(data.entries)) {
    if (!entry || typeof entry.hash !== 'string' || !entry.parsed) continue;
    cache.entries.set(rel, entry);
  }
  cache.valid = true;
  cache.avgParseMs = typeof data.avgParseMs === 'number' && data.avgParseMs > 0 ? data.avgParseMs : 0;
  // Effective parse parallelism measured by the run that wrote the
  // cache (CPU parse time / parse-phase wall time). A cache written
  // before this field existed has none; the caller falls back to the
  // worker count a cold run would use (see stats()).
  cache.parseParallelism = typeof data.parseParallelism === 'number' && data.parseParallelism >= 1
    ? Math.min(data.parseParallelism, 16)
    : 0;
  return cache;
}

/**
 * Save a cache file. Fail-open: a write failure yields a warning and
 * the scan results are unaffected. Uses a unique temp file + atomic rename
 * and cleans up the temp file on failure (important on Windows).
 */
function saveCache(location, data) {
  const tmp = `${location}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
    fs.renameSync(tmp, location);
    return { ok: true, warning: null };
  } catch (e) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) { /* best effort cleanup */ }
    return { ok: false, warning: `could not write cache file ${location}: ${e.message}` };
  }
}

/**
 * A per-scan cache session: holds the loaded entries, counts hits and
 * misses, and wraps the tree-sitter parsers so the graph reuses cached
 * parses without any change to the graph itself.
 *
 * `fallbackParallelism` is the worker count a cold run would use for
 * this repo (passed in by the caller, which knows the file count and
 * the requested worker count). It is only a fallback for the
 * time-saved estimate when no cold run since this feature landed has
 * measured the real parallelism yet; a measured value always wins.
 */
function createCacheContext({ root, location, configHash, fallbackParallelism }) {
  const expected = { toolVersion: toolVersion(), parserVersion: parserVersion(), configHash };
  const loaded = loadCache(location, expected);
  const warnings = [];
  if (loaded.warning) warnings.push(loaded.warning);
  const entries = loaded.entries; // Map<rel, { hash, exportSet, parsed }>
  const seen = new Set();
  let hits = 0;
  let misses = 0;
  let parseMs = 0;
  // Whether any entry was stored or dropped since load: the only
  // mutations save() can persist. A warm run with no misses stores
  // nothing and drops nothing, so the file on disk already holds
  // exactly what save() would write — rewriting it (JSON.stringify
  // of a multi-MB file, ~200 ms on fastapi) is pure waste.
  let dirty = false;
  // Whether save() last wrote the file (true), skipped the write
  // because nothing changed (false), or never ran (null). Reported
  // in stats() so the skip stays observable, not silent.
  let saved = null;
  // Successful parses only. Files that fail to parse throw before any
  // time is recorded and are never stored, so counting them in the
  // average would drag it to ~0 (fastapi has 13 such files, every run).
  let parsedCount = 0;
  // Average parse cost from the run that populated the cache. A warm
  // run has almost no misses, so its own average would be noise (and
  // files that fail to parse throw before any time is recorded);
  // the stored average is what makes the time-saved estimate honest.
  const storedAvgParseMs = loaded.avgParseMs || 0;
  // Effective parallelism of the parse phase (CPU parse time / parse
  // wall time), measured by the last fully cold run and stored in the
  // cache file. Parses run in a parallel worker pool, so the summed
  // CPU time is NOT the wall time a cold run would take.
  const storedParallelism = loaded.parseParallelism || 0;
  const fallback = typeof fallbackParallelism === 'number' && fallbackParallelism >= 1
    ? fallbackParallelism
    : 1;
  // Wall-clock span of the parse phase as seen from this context: from
  // the first cache touch (lookup or pool pre-pass) to the last. The
  // parse loop in analyze() and the pool pre-pass are the only callers,
  // so the span covers the parse phase and nothing after it. Used both
  // to measure parallelism on cold runs and to subtract this run's own
  // parse-phase cost (cache lookups, deserialisation) from the saving.
  let parsePhaseStart = 0;
  let parsePhaseEnd = 0;
  function touch() {
    const now = Date.now();
    if (parsePhaseStart === 0) parsePhaseStart = now;
    parsePhaseEnd = now;
  }
  function parseWallMs() {
    return parsePhaseStart === 0 ? 0 : Math.max(0, parsePhaseEnd - parsePhaseStart);
  }

  function lookup(rel, contentHash) {
    touch();
    seen.add(rel);
    const entry = entries.get(rel);
    if (entry && entry.hash === contentHash) {
      hits += 1;
      return deserializeParsed(entry.parsed);
    }
    misses += 1;
    return null;
  }

  function store(rel, contentHash, parsed) {
    let stored;
    try {
      // Normalise through JSON: what is stored is exactly what a later
      // run reads back, so a warm parse is identical to a fresh one.
      stored = JSON.parse(JSON.stringify(serializeParsed(parsed)));
    } catch (_) {
      return; // unserialisable parse — skip caching this file, keep scanning
    }
    entries.set(rel, { hash: contentHash, exportSet: exportSetOf(parsed), parsed: stored });
    dirty = true;
  }

  function wrapParse(rel, content, parseFn) {
    const contentHash = computeContentHash(content);
    const cached = lookup(rel, contentHash);
    if (cached) return cached;
    const start = Date.now();
    const parsed = parseFn();
    parseMs += Date.now() - start;
    parsedCount += 1;
    if (parsed) store(rel, contentHash, parsed);
    return parsed;
  }

  return {
    enabled: true,
    root: path.resolve(root),
    location,
    warnings,
    parseJs(file, src, ext, origParseJsTs) {
      const rel = path.relative(path.resolve(root), file);
      return wrapParse(rel, src, () => origParseJsTs(file, src, ext));
    },
    parsePy(file, src, origParsePy) {
      const rel = path.relative(path.resolve(root), file);
      return wrapParse(rel, src, () => origParsePy(file, src));
    },
    parseJava(file, src, origParseJava) {
      const rel = path.relative(path.resolve(root), file);
      return wrapParse(rel, src, () => origParseJava(file, src));
    },
    parseKotlin(file, src, origParseKotlin) {
      const rel = path.relative(path.resolve(root), file);
      return wrapParse(rel, src, () => origParseKotlin(file, src));
    },
    parseSvelte(file, src, origParseSvelte) {
      const rel = path.relative(path.resolve(root), file);
      return wrapParse(rel, src, () => origParseSvelte(file, src));
    },
    parseGjs(file, src, origParseGjs) {
      const rel = path.relative(path.resolve(root), file);
      return wrapParse(rel, src, () => origParseGjs(file, src));
    },
    parseVue(file, src, origParseVue) {
      const rel = path.relative(path.resolve(root), file);
      return wrapParse(rel, src, () => origParseVue(file, src));
    },
    parseMdx(file, src, origParseMdx) {
      const rel = path.relative(path.resolve(root), file);
      return wrapParse(rel, src, () => origParseMdx(file, src));
    },
    /**
     * Non-counting cache read for the parallel parser pool's pre-pass:
     * returns the cached parse (or null) without touching hit/miss
     * counters or `seen`. The pool counts hits via lookupHit only
     * when it actually engages; otherwise the synchronous path counts
     * them once through the wrapped parsers. Without this split, a
     * warm CLI run counted every hit twice (14 instead of 7).
     */
    peekHit(rel, contentHash) {
      touch();
      const entry = entries.get(rel);
      if (entry && entry.hash === contentHash) return deserializeParsed(entry.parsed);
      return null;
    },
    /**
     * Direct cache access for the parallel parser pool: lookupHit counts
     * a hit without counting a miss, recordMiss counts + stores a
     * worker-parsed file. Both mark the file seen so save() keeps it.
     */
    lookupHit(rel, contentHash) {
      touch();
      seen.add(rel);
      const entry = entries.get(rel);
      if (entry && entry.hash === contentHash) {
        hits += 1;
        return deserializeParsed(entry.parsed);
      }
      return null;
    },
    recordMiss(rel, contentHash, parsed, elapsedMs) {
      touch();
      seen.add(rel);
      misses += 1;
      parseMs += elapsedMs || 0;
      if (parsed) {
        parsedCount += 1;
        store(rel, contentHash, parsed);
      }
    },
    /** Persist entries for files seen in this scan; drop deleted files. */
    save() {
      // Measure the parse phase's effective parallelism, but only on a
      // fully cold run: on a mixed run the wall span also covers cache
      // lookups for the hits, which would bias the ratio low (and a
      // low divisor over-claims savings later). A warm run keeps the
      // stored value, like avgParseMs. parseMs is summed CPU parse
      // time; the wall span includes file reads and worker startup, so
      // the ratio is the parallelism the user actually experiences.
      const wall = parseWallMs();
      const measuredParallelism = (hits === 0 && misses >= 10 && wall > 0)
        ? Math.min(16, Math.max(1, parseMs / wall))
        : 0;
      const newAvgParseMs = parsedCount >= 10 ? parseMs / parsedCount : storedAvgParseMs;
      let deleted = 0;
      for (const rel of [...entries.keys()]) {
        if (!seen.has(rel)) { entries.delete(rel); deleted += 1; }
      }
      // Nothing changed since load: no entry stored, none dropped,
      // and neither measured value moved — the file on disk already
      // holds exactly this content. Skip the rewrite (a pure warm
      // run's cache file is multi-MB; the stringify + write cost
      // ~200 ms on fastapi for zero benefit). A miss that failed to
      // parse stores nothing and counts nothing, so it cannot make
      // a skipped save lose data: the failed file simply stays
      // uncached, exactly as before.
      if (!dirty && deleted === 0 && measuredParallelism === 0 && newAvgParseMs === storedAvgParseMs) {
        saved = false;
        return true;
      }
      const data = {
        format: FORMAT_VERSION,
        toolVersion: expected.toolVersion,
        parserVersion: expected.parserVersion,
        configHash: expected.configHash,
        // Keep the last measured average when this run parsed too few
        // files to measure one (a pure warm run, or a run whose only
        // misses are files that fail to parse), so later runs can still
        // estimate savings.
        avgParseMs: newAvgParseMs,
        parseParallelism: measuredParallelism > 0 ? measuredParallelism : storedParallelism,
        entries: Object.fromEntries(entries),
      };
      const result = saveCache(location, data);
      saved = result.ok;
      if (result.warning) warnings.push(result.warning);
      return result.ok;
    },
    stats() {
      const files = hits + misses;
      // Prefer the stored average from the run that populated the
      // cache: it measured hundreds of parses, while this run may have
      // only a couple of misses (or only files that fail to parse).
      const avgMissMs = storedAvgParseMs > 0
        ? storedAvgParseMs
        : (parsedCount > 0 ? parseMs / parsedCount : 0);
      // Wall-clock estimate, not summed CPU time: parses run in a
      // parallel worker pool, so the summed per-file CPU time over-claims
      // the saving by the pool's parallelism (measured ~2.2-2.6x on
      // fastapi / date-fns: ~60 s of CPU time for ~25 s of wall time).
      // The cold parse phase would cost files x avgMissMs of CPU time,
      // spread across `parallelism` workers; this run already spent
      // parseWallMs() on its own parse phase (cache lookups and
      // deserialisation on a warm run), so only the rest was saved.
      const parallelism = storedParallelism > 0 ? storedParallelism : fallback;
      const coldParseWallMs = (files * avgMissMs) / parallelism;
      return {
        enabled: true,
        location,
        files,
        hits,
        misses,
        hitRate: files > 0 ? Math.round((hits / files) * 100) : 0,
        estimatedSavedMs: Math.max(0, Math.round(coldParseWallMs - parseWallMs())),
        // The inputs to the estimate, so the number stays auditable.
        parseWallMs: parseWallMs(),
        parseParallelism: parallelism,
        // Whether the last save() wrote the file (true), skipped the
        // write because nothing changed (false), or save() never ran
        // (null). A warm run with no misses reports false here.
        saved,
        warnings: [...warnings],
      };
    },
  };
}

module.exports = {
  FORMAT_VERSION,
  DOTFILE_NAME,
  toolVersion,
  parserVersion,
  sha256,
  stableStringify,
  computeConfigHash,
  computeContentHash,
  exportSetOf,
  serializeParsed,
  deserializeParsed,
  resolveCacheLocation,
  loadCache,
  saveCache,
  createCacheContext,
};
