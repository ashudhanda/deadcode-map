'use strict';

/** Public entry point: run a scan (sync or parallel async) and return the report. */

const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
const { discover } = require('./discover');
const { analyze } = require('./graph');
const { parseJsTs } = require('./parse-js');
const { parsePy } = require('./parse-py');
const { parseJava } = require('./parse-java');
const { parseKotlin } = require('./parse-kotlin');
const { parseSvelte } = require('./parse-svelte');
const { parseGjs } = require('./parse-gjs');
const { parseVue } = require('./parse-vue');
const { parseMdx } = require('./parse-mdx');
const { gradeFindings, loadFrameworks } = require('./confidence');
const { BASELINE_FILE } = require('./baseline');
const { gitInfo } = require('./git');
const { parseCoverage } = require('./coverage');
const { parseFilesParallel, resolveWorkerCount } = require('./parser-pool');
const { loadConfig, configToFrameworkPack } = require('./config');
const { applyInlineIgnores } = require('./rules/ignore');
const {
  computeConfigHash,
  computeContentHash,
  createCacheContext,
  resolveCacheLocation,
  sha256,
} = require('./cache');

const CONFIG_MANIFEST_NAMES = new Set([
  'package.json', 'pyproject.toml', 'tsconfig.json', 'jsconfig.json', 'setup.py', 'setup.cfg',
  'pom.xml', 'build.gradle', 'build.gradle.kts',
]);

// Markers identifying deadcode-map's own outputs. A map HTML or JSON
// report embeds the finding data (symbol names, reasons, delete diffs),
// so one written inside the project would count as string mentions on
// the next scan and demote SAFE findings to REVIEW. Only .html/.json
// files are checked: those are the only outputs the tool writes.
const OWN_OUTPUT_MARKERS = {
  '.html': ['<meta name="generator" content="deadcode-map">', '<title>deadcode-map'],
  '.json': ['"tool": "deadcode-map"'],
};

/** True when a text file is deadcode-map's own map/report output. */
function isOwnOutput(file) {
  const markers = OWN_OUTPUT_MARKERS[path.extname(file).toLowerCase()];
  if (!markers) return false;
  let head = '';
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, 4096, 0);
    fs.closeSync(fd);
    head = buf.subarray(0, n).toString('utf8');
  } catch (_) {
    return false;
  }
  return markers.some((m) => head.includes(m));
}

function manifestHashes(discovery) {
  const out = {};
  for (const f of discovery.allFiles || []) {
    if (!CONFIG_MANIFEST_NAMES.has(path.basename(f))) continue;
    try {
      out[path.relative(discovery.root, f)] = computeContentHash(fs.readFileSync(f));
    } catch (_) { /* unreadable manifest — skip it */ }
  }
  return out;
}

/**
 * Cache options on `opts`:
 *   opts.cache       — enable the parse cache (--cache)
 *   opts.noCache     — force a full scan, no cache read or write (--no-cache, wins over --cache)
 *   opts.cacheStats  — print hit/miss stats; implies --cache (--cache-stats)
 *   opts.cacheLocation — explicit cache file path (tests / scripts)
 *
 * Default: OFF. A scan is read-only by default and writes nothing
 * into the scanned repo unless the user opts in with --cache.
 */
function buildCacheContext(root, discovery, packs, opts) {
  if (!opts || opts.noCache) return null;
  if (!opts.cache && !opts.cacheStats) return null;
  const entries = [...discovery.entries.entries()]
    .map(([abs, reason]) => ({ file: path.relative(discovery.root, abs), reason }))
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const configHash = computeConfigHash({
    entries,
    includeFixtures: Boolean(opts.includeFixtures),
    noGitignore: Boolean(opts.noGitignore),
    javaSafe: Boolean(opts.javaSafe),
    kotlinSafe: Boolean(opts.kotlinSafe),
    coveragePath: opts.coveragePath || null,
    noCoverage: Boolean(opts.noCoverage),
    packs: packs.map((p) => p._file || ''),
    packContents: sha256(JSON.stringify(packs)),
    manifests: manifestHashes(discovery),
  });
  const location = resolveCacheLocation(root, opts);
  return createCacheContext({
    root,
    location,
    configHash,
    // Worker count a cold run would use for this repo: an upper bound on
    // the parse parallelism, so a warm run on a cache written before any
    // run measured the real parallelism still estimates wall-clock
    // savings — erring low, never high. A measured value always wins.
    fallbackParallelism: resolveWorkerCount(discovery.codeFiles.length, opts && opts.workers),
  });
}

function buildCachedParsers(cacheCtx) {
  if (!cacheCtx) return null;
  return {
    parseJsTs: (file, src, ext) => cacheCtx.parseJs(file, src, ext, parseJsTs),
    parsePy: (file, src) => cacheCtx.parsePy(file, src, parsePy),
    parseJava: (file, src) => cacheCtx.parseJava(file, src, parseJava),
    parseKotlin: (file, src) => cacheCtx.parseKotlin(file, src, parseKotlin),
    parseSvelte: (file, src) => cacheCtx.parseSvelte(file, src, parseSvelte),
    parseGjs: (file, src) => cacheCtx.parseGjs(file, src, parseGjs),
    parseVue: (file, src) => cacheCtx.parseVue(file, src, parseVue),
    parseMdx: (file, src) => cacheCtx.parseMdx(file, src, parseMdx),
  };
}

function prepareScan(root, opts) {
  const loadedCfg = loadConfig(root, opts && opts.configPath);
  const cfg = loadedCfg.config || {};
  const mergedOpts = {
    ...opts,
    includeFixtures: (opts && opts.includeFixtures !== undefined) ? opts.includeFixtures : Boolean(cfg.includeFixtures),
    noGitignore: (opts && opts.noGitignore !== undefined) ? opts.noGitignore : Boolean(cfg.noGitignore),
    javaSafe: (opts && opts.javaSafe !== undefined) ? opts.javaSafe : Boolean(cfg.javaSafe),
    kotlinSafe: (opts && opts.kotlinSafe !== undefined) ? opts.kotlinSafe : Boolean(cfg.kotlinSafe),
    extraEntries: Array.isArray(cfg.entries) ? cfg.entries : [],
    ignorePatterns: Array.isArray(cfg.ignore) ? cfg.ignore : [],
  };
  const discovery = discover(root, mergedOpts);
  // Exclude the project config file itself from string-reference scanning.
  if (loadedCfg.path) {
    discovery.textFiles = (discovery.textFiles || []).filter((f) => f !== loadedCfg.path);
    discovery.allFiles = (discovery.allFiles || []).filter((f) => f !== loadedCfg.path);
  }
  // The cache file must never be scanned, in any mode: it contains
  // cached symbol names, which would otherwise count as string
  // references and keep dead code alive.
  const cacheFile = resolveCacheLocation(root, opts);
  if (cacheFile.startsWith(discovery.root + path.sep)) {
    discovery.textFiles = (discovery.textFiles || []).filter((f) => f !== cacheFile);
    discovery.allFiles = (discovery.allFiles || []).filter((f) => f !== cacheFile);
  }
  // The baseline file (.deadcode-map.json) is excluded the same way:
  // it lists finding ids and symbol names, so on the run after
  // --update-baseline its contents counted as string references and
  // demoted SAFE findings to REVIEW.
  const baselineFile = path.join(discovery.root, BASELINE_FILE);
  discovery.textFiles = (discovery.textFiles || []).filter((f) => f !== baselineFile);
  discovery.allFiles = (discovery.allFiles || []).filter((f) => f !== baselineFile);
  // The tool's own outputs are skipped the same way: a map or report
  // from an earlier run must never count as a string mention, or a
  // --map run followed by --fix would silently delete nothing.
  discovery.textFiles = (discovery.textFiles || []).filter((f) => !isOwnOutput(f));
  discovery.allFiles = (discovery.allFiles || []).filter((f) => !isOwnOutput(f));

  const packs = loadFrameworks(path.join(__dirname, '..', 'frameworks'), discovery.configEntryDirs, discovery.root, discovery.configEntryFiles);
  const customPack = configToFrameworkPack(cfg, loadedCfg.path);
  if (customPack) packs.push(customPack);
  const cacheCtx = buildCacheContext(root, discovery, packs, mergedOpts);
  return { discovery, packs, cacheCtx, mergedOpts, config: cfg };
}

/**
 * Phase timings, only when opts.timing is set (--timing on the CLI).
 * Recorded in milliseconds (one decimal): prepare (config + discovery),
 * parse (parallel parse / cache lookups), graph (import edges + BFS +
 * per-symbol usage), git, coverage, grade (grading + string index),
 * cacheSave, total. The sync path parses inside analyze(), so its
 * parse phase is null and its graph phase includes parsing. The
 * string-index build is a sub-phase of grade, recorded by graph.js
 * under `stringIndexMs` when it runs.
 */
function timeIt(timings, name, start) {
  if (timings) timings[name] = Math.round((performance.now() - start) * 10) / 10;
}

function finalizeScan(root, opts, discovery, packs, cacheCtx, graph, timings) {
  let t = performance.now();
  if (cacheCtx) {
    cacheCtx.save();
    for (const w of cacheCtx.warnings) console.error(`deadcode-map cache: ${w}`);
  }
  timeIt(timings, 'cacheSave', t);
  t = performance.now();
  const git = gitInfo(root, discovery.codeFiles);
  timeIt(timings, 'git', t);
  // Coverage is re-read fresh every run (never cached): it is evidence
  // about the current code, and a stale coverage file can only demote
  // SAFE to REVIEW, never invent a SAFE.
  t = performance.now();
  const coverage = opts && opts.noCoverage ? null : parseCoverage(root, opts && opts.coveragePath);
  timeIt(timings, 'coverage', t);
  t = performance.now();
  const rawFindings = gradeFindings({
    root: discovery.root,
    discovery,
    graph,
    git,
    coverage,
    packs,
    isLibrary: discovery.isLibrary,
    javaSafe: Boolean(opts && opts.javaSafe),
    kotlinSafe: Boolean(opts && opts.kotlinSafe),
  });
  const findings = applyInlineIgnores(discovery.root, graph, rawFindings);
  timeIt(timings, 'grade', t);
  return {
    root: discovery.root,
    discovery,
    graph,
    findings,
    git,
    coverage,
    packs,
    cache: cacheCtx
      ? cacheCtx.stats()
      : { enabled: false, location: null, files: 0, hits: 0, misses: 0, hitRate: 0, estimatedSavedMs: 0, parseWallMs: 0, parseParallelism: 1, saved: null, warnings: [] },
  };
}

function scan(root, opts) {
  const timings = opts && opts.timing ? {} : null;
  const t0 = performance.now();
  let t = t0;
  const { discovery, packs, cacheCtx, mergedOpts } = prepareScan(root, opts);
  timeIt(timings, 'prepare', t);
  t = performance.now();
  // Sync path: parsing happens inside analyze(), so the parse phase is
  // null here and the graph phase includes it.
  const graph = analyze(root, discovery, { parsers: buildCachedParsers(cacheCtx), timings });
  timeIt(timings, 'graph', t);
  const result = finalizeScan(root, mergedOpts, discovery, packs, cacheCtx, graph, timings);
  timeIt(timings, 'total', t0);
  if (timings) result.timings = timings;
  return result;
}

async function scanAsync(root, opts) {
  const timings = opts && opts.timing ? {} : null;
  const t0 = performance.now();
  let t = t0;
  const { discovery, packs, cacheCtx, mergedOpts } = prepareScan(root, opts);
  timeIt(timings, 'prepare', t);
  t = performance.now();
  const preparsed = await parseFilesParallel(root, discovery, cacheCtx, opts && opts.workers);
  timeIt(timings, 'parse', t);
  t = performance.now();
  const graph = preparsed
    ? analyze(root, discovery, { preparsed, timings })
    : analyze(root, discovery, { parsers: buildCachedParsers(cacheCtx), timings });
  timeIt(timings, 'graph', t);
  const result = finalizeScan(root, mergedOpts, discovery, packs, cacheCtx, graph, timings);
  timeIt(timings, 'total', t0);
  if (timings) result.timings = timings;
  return result;
}

module.exports = { scan, scanAsync };
