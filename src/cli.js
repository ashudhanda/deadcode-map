'use strict';

/**
 * deadcode-map CLI.
 *
 * Usage:
 *   deadcode-map [path] [--json out.json] [--map out.html]
 *     [--fail-on safe|review] [--min-confidence safe|review]
 *     [--baseline] [--update-baseline] [--show-baseline]
 *     [--fix] [--prove] [--test-command "npm test"]
 *     [--include-review] [--include-fixtures] [--top N] [--no-color]
 *     [--config deadcode-map.config.json] [--diff <baseRef>]
 *     [--sarif report.sarif] [--cascade] [--force]
 *
 * --fix deletes files and code, so it is git-backed: outside a git
 * repository it refuses unless --force is passed, because there is no
 * git history to review the deletions or undo them. Serve-mode
 * in-UI deletes follow the same rule (same applyFix, same hazard):
 * on a non-git project the server refuses deletes and the served page
 * hides the Delete buttons, unless serve was started with --force.
 *
 * The path may be a directory or a single file. A single file still
 * scans its whole project (a function can be called from another file),
 * but only that file's findings are reported, fixed, or mapped.
 * Run with no path in a project to scan the current directory.
 */

const fs = require('fs');
const path = require('path');
const { scan, scanAsync } = require('../src/index');
const { resolveProjectRoot, toPosix } = require('./discover');
const { printTerminal, summarize, toJsonReport } = require('../src/output');
const { writeMap } = require('../src/map');
const { loadBaseline, saveBaseline, splitBaseline } = require('../src/baseline');
const { applyFix, applyFixCascade } = require('../src/fix');
const { getGitDiff, filterFindingsByDiff } = require('../src/diff');
const { writeSarif } = require('../src/sarif');
const { prove } = require('../src/prove');
const { defaultTestCommand, isGitRepo } = require('../src/git');

const VERSION = require('../package.json').version;

function help() {
  return `deadcode-map v${VERSION} — find dead code, prove it is dead, see it on a map.

Usage:
  deadcode-map [path] [options]
  deadcode-map mcp                 Start the MCP server on stdio (for AI tools)
  deadcode-map serve [path] [--port N] [--force]
                                   Live map on http://127.0.0.1:8123/ — delete SAFE findings from the UI

  Run with no path in a project to scan the current directory.
  A path may be a directory or a single file: for a file, the whole
  project is still scanned (a function can be called from another file),
  but only that file's findings are reported, fixed, or mapped.

  A static --map file opened in a browser cannot edit files, so it
  offers a copyable fix command per file instead. For real in-UI
  deletion, use serve: it binds localhost only, deletes SAFE findings
  only (never REVIEW/KEEP), only inside the scanned project, and the
  UI confirms before every delete.

Options:
  --json <file>                    Write the full JSON report to <file> (--json - writes it to stdout)
  --map <file>                     Write the single-file offline HTML map to <file>
  --fail-on <level>                Exit 1 when new SAFE (default) or REVIEW dead code exists
  --min-confidence <level>         Show only findings at or above this grade (safe|review)
  --baseline                       Hide findings already recorded in .deadcode-map.json
  --update-baseline                Write current findings to .deadcode-map.json and exit 0
  --show-baseline                  Show baseline findings too (default: hidden with --baseline)
  --fix                            Delete SAFE findings only (git-backed, one file at a time; refuses outside a git repo unless --force)
  --force                          With --fix or serve: allow deleting in a project that is not a git repository (deletions cannot be reviewed or undone)
  --prove                          Delete SAFE findings in a scratch git worktree and run tests
  --serve                          Same as the serve subcommand: live map with in-UI deletion (localhost only)
  --port <n>                       Port for serve mode (default 8123, localhost only)
  --test-command <cmd>             Test command for --prove (default: auto-detected)
  --include-review                 Let --fix / --prove act on REVIEW findings too (default: SAFE only)
  --config <file>                  Project config (deadcode-map.config.json); auto-discovered at the repo root
  --diff <baseRef>                 Incremental CI mode: only findings in files/lines changed vs <baseRef> (e.g. origin/main)
  --diff-scope <hunk|file>         --diff granularity: changed lines only (default) or whole changed files
  --sarif <file>                   Write a SARIF 2.1.0 report for GitHub Code Scanning
  --cascade                        With --fix: repeat scan-and-delete until no new SAFE findings appear
  --java-safe                      Opt in to SAFE grades for Java
  --kotlin-safe                    Opt in to SAFE grades for Kotlin
  --include-fixtures               Scan fixture/test-data directories too (excluded by default)
  --no-gitignore                   Do not skip paths ignored by .gitignore
  --top <n>                        How many findings to list in the terminal (default 10)
  --cache                          Cache per-file parses to speed up repeat scans
  --no-cache                       Force a full scan: ignore the cache and write nothing
  --cache-stats                    Enable the cache and print hit/miss stats after the scan
  --timing                         Print per-phase scan timings to stderr (prepare/parse/graph/git/coverage/grade/cache/total)
  --coverage <file>                Use this Cobertura/JaCoCo/Kover XML or lcov file/dir as a confidence signal
  --no-coverage                    Ignore any coverage file in the scanned repo
  --no-color                       Disable coloured output
  --version                        Print the version
  --help                           Print this help
`;
}

function usageError(msg) {
  console.error(`deadcode-map: ${msg}\n`);
  process.exit(2);
}

function requireValue(args, idx, flag) {
  const val = args[idx + 1];
  if (val === undefined || (val !== '-' && val.startsWith('--'))) {
    usageError(`option ${flag} requires a value`);
  }
  return val;
}

function parseArgs(argv) {
  const opts = {
    path: '.', json: null, map: null, failOn: null, minConfidence: null,
    baseline: false, updateBaseline: false, showBaseline: false,
    fix: false, prove: false, testCommand: null, includeReview: false,
    includeFixtures: false, noGitignore: false, top: 10, color: true,
    javaSafe: false, kotlinSafe: false, cache: false, noCache: false, cacheStats: false,
    timing: false, force: false,
    coveragePath: null, noCoverage: false,
    configPath: null, diff: null, diffScope: 'hunk', sarif: null, cascade: false,
    serve: false, port: null,
  };
  const args = argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--help' || a === '-h') { console.log(help()); process.exit(0); }
    else if (a === '--version' || a === '-v') { console.log(VERSION); process.exit(0); }
    else if (a === '--json') { opts.json = requireValue(args, i, a); i += 1; }
    else if (a === '--map') { opts.map = requireValue(args, i, a); i += 1; }
    else if (a === '--fail-on') {
      const v = requireValue(args, i, a).toLowerCase();
      if (v !== 'safe' && v !== 'review') usageError(`invalid --fail-on level "${v}" (expected "safe" or "review")`);
      opts.failOn = v;
      i += 1;
    } else if (a === '--min-confidence') {
      const v = requireValue(args, i, a).toLowerCase();
      if (v !== 'safe' && v !== 'review') usageError(`invalid --min-confidence level "${v}" (expected "safe" or "review")`);
      opts.minConfidence = v;
      i += 1;
    } else if (a === '--baseline') opts.baseline = true;
    else if (a === '--update-baseline') opts.updateBaseline = true;
    else if (a === '--show-baseline') opts.showBaseline = true;
    else if (a === '--fix') opts.fix = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--prove') opts.prove = true;
    else if (a === '--serve') opts.serve = true;
    else if (a === '--port') {
      const n = parseInt(requireValue(args, i, a), 10);
      if (Number.isNaN(n) || n < 1 || n > 65535) usageError('invalid --port value (expected 1-65535)');
      opts.port = n;
      i += 1;
    }
    else if (a === '--test-command') { opts.testCommand = requireValue(args, i, a); i += 1; }
    else if (a === '--include-review') opts.includeReview = true;
    else if (a === '--config') { opts.configPath = requireValue(args, i, a); i += 1; }
    else if (a === '--diff') { opts.diff = requireValue(args, i, a); i += 1; }
    else if (a === '--diff-scope') {
      const v = requireValue(args, i, a).toLowerCase();
      if (v !== 'hunk' && v !== 'file') usageError(`invalid --diff-scope "${v}" (expected "hunk" or "file")`);
      opts.diffScope = v;
      i += 1;
    } else if (a === '--sarif') { opts.sarif = requireValue(args, i, a); i += 1; }
    else if (a === '--cascade') opts.cascade = true;
    else if (a === '--java-safe') opts.javaSafe = true;
    else if (a === '--kotlin-safe') opts.kotlinSafe = true;
    else if (a === '--include-fixtures') opts.includeFixtures = true;
    else if (a === '--no-gitignore') opts.noGitignore = true;
    else if (a === '--top') {
      const n = parseInt(requireValue(args, i, a), 10);
      if (Number.isNaN(n) || n < 1) usageError(`invalid --top value (expected positive integer)`);
      opts.top = n;
      i += 1;
    } else if (a === '--cache') opts.cache = true;
    else if (a === '--no-cache') opts.noCache = true;
    else if (a === '--cache-stats') opts.cacheStats = true;
    else if (a === '--timing') opts.timing = true;
    else if (a === '--coverage') { opts.coveragePath = requireValue(args, i, a); i += 1; }
    else if (a === '--no-coverage') opts.noCoverage = true;
    else if (a === '--no-color') opts.color = false;
    else if (a.startsWith('-')) { console.error(`Unknown option: ${a}\n${help()}`); process.exit(2); }
    else opts.path = a;
  }
  return opts;
}

async function runServe(root, serveOpts) {
  const { startServe, DEFAULT_PORT } = require('./serve');
  let stat;
  try {
    stat = fs.statSync(root);
  } catch (_) {
    console.error(`deadcode-map serve: no such directory: ${root}`);
    process.exit(2);
  }
  if (!stat.isDirectory()) {
    console.error('deadcode-map serve: path must be a directory, not a file');
    process.exit(2);
  }
  const port = serveOpts.port || DEFAULT_PORT;
  let running;
  try {
    running = await startServe(root, serveOpts);
  } catch (e) {
    console.error(`deadcode-map serve: could not start on port ${port} (${e.message}) — try --port <n>`);
    process.exit(1);
  }
  console.log(`deadcode-map serve: map at ${running.url} — serving ${root}`);
  console.log('Deletes are SAFE-only, inside this project only, and confirmed in the UI. Press Ctrl+C to stop.');
  // In-UI deletes are git-backed like --fix (batch 73): without git
  // history there is no diff to review and no undo. Say so at startup
  // instead of letting the user discover it from a failed delete.
  if (!running.deletesEnabled) {
    console.log(`In-UI deletes are disabled: ${root} is not a git repository — deletions cannot be reviewed or undone. Run "git init" in the project first, or restart serve with --force.`);
  } else if (!running.gitBacked) {
    console.log('Warning: this project is not a git repository — in-UI deletions cannot be reviewed with git diff or undone.');
  }
}

function parseServeArgs(argv) {
  const out = { path: '.', port: null, javaSafe: false, kotlinSafe: false, includeFixtures: false, force: false };
  const args = argv.slice(3);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--port') {
      const n = parseInt(requireValue(args, i, a), 10);
      if (Number.isNaN(n) || n < 1 || n > 65535) usageError('invalid --port value (expected 1-65535)');
      out.port = n;
      i += 1;
    } else if (a === '--java-safe') out.javaSafe = true;
    else if (a === '--kotlin-safe') out.kotlinSafe = true;
    else if (a === '--include-fixtures') out.includeFixtures = true;
    else if (a === '--force') out.force = true;
    else if (a.startsWith('-')) { console.error(`Unknown option: ${a}\n${help()}`); process.exit(2); }
    else out.path = a;
  }
  return out;
}

async function main() {
  if (process.argv[2] === 'mcp') {
    const { startMcpServer } = require('./mcp-server');
    startMcpServer().catch((e) => {
      console.error(`deadcode-map MCP server failed to start: ${e.message}`);
      process.exit(1);
    });
    return;
  }

  if (process.argv[2] === 'serve') {
    const serveArgs = parseServeArgs(process.argv);
    await runServe(path.resolve(serveArgs.path), serveArgs);
    return;
  }

  const opts = parseArgs(process.argv);
  const inputPath = path.resolve(opts.path);
  const info = opts.json === '-' ? console.error : console.log;

  let stat;
  try {
    stat = fs.statSync(inputPath);
  } catch (_) {
    console.error(`deadcode-map: no such file or directory: ${inputPath}`);
    process.exit(2);
  }
  // Single-file mode: the argument is a file, the scan root is its
  // project (nearest ancestor with a project marker), and findings are
  // filtered to that file only. The graph is still the whole project,
  // so a function called from another file is never flagged SAFE here.
  let root = inputPath;
  let targetRel = null;
  if (stat.isDirectory()) {
    root = inputPath;
  } else if (stat.isFile()) {
    root = resolveProjectRoot(inputPath);
    targetRel = toPosix(path.relative(root, inputPath));
  } else {
    console.error(`deadcode-map: not a file or directory: ${inputPath}`);
    process.exit(2);
  }
  if (opts.updateBaseline && targetRel) {
    usageError('--update-baseline is not supported in single-file mode; run it on the project directory instead');
  }
  if (opts.serve) {
    await runServe(root, { port: opts.port, javaSafe: opts.javaSafe, kotlinSafe: opts.kotlinSafe, includeFixtures: opts.includeFixtures, force: opts.force });
    return;
  }

  const cacheOpts = { cache: opts.cache, noCache: opts.noCache, cacheStats: opts.cacheStats };
  const coverageOpts = { coveragePath: opts.coveragePath, noCoverage: opts.noCoverage };
  const excludeFiles = [opts.json, opts.map, opts.sarif]
    .filter((p) => p && p !== '-')
    .map((p) => path.resolve(p));

  let { discovery, graph, findings, cache, timings } = await scanAsync(root, {
    includeFixtures: opts.includeFixtures,
    noGitignore: opts.noGitignore,
    excludeFiles,
    javaSafe: opts.javaSafe,
    kotlinSafe: opts.kotlinSafe,
    configPath: opts.configPath,
    timing: opts.timing,
    ...cacheOpts,
    ...coverageOpts,
  });

  // Single-file mode: everything downstream (baseline, --fix, --prove,
  // --map, --json, --fail-on) sees only this file's findings. The
  // grading itself is unchanged — it ran on the whole project graph.
  if (targetRel) findings = findings.filter((f) => f.file === targetRel);

  // --timing goes to stderr, so --json - keeps stdout pure JSON.
  if (opts.timing && timings) {
    const fmt = (v) => (typeof v === 'number' ? `${v}ms` : '—');
    const stringIndex = typeof timings.stringIndexMs === 'number'
      ? ` (string index ${fmt(timings.stringIndexMs)})` : '';
    console.error(`Timing: prepare ${fmt(timings.prepare)} · parse ${fmt(timings.parse)} `
      + `· graph ${fmt(timings.graph)} · git ${fmt(timings.git)} · coverage ${fmt(timings.coverage)} `
      + `· grade ${fmt(timings.grade)}${stringIndex} · cache save ${fmt(timings.cacheSave)} · total ${fmt(timings.total)}`);
  }

  let visible = findings;
  const baseline = opts.baseline || opts.updateBaseline ? loadBaseline(root) : null;
  if (opts.updateBaseline) {
    const p = saveBaseline(root, findings);
    console.log(`Baseline written to ${p} (${findings.length} findings).`);
    process.exit(0);
  }
  let baselineCount = 0;
  if (baseline && !opts.showBaseline) {
    const split = splitBaseline(findings, baseline);
    baselineCount = split.baseline.length;
    visible = split.fresh;
  }

  if (opts.minConfidence === 'safe') visible = visible.filter((f) => f.grade === 'SAFE');
  else if (opts.minConfidence === 'review') visible = visible.filter((f) => f.grade !== 'KEEP');

  let diffHidden = 0;
  if (opts.diff) {
    const diffData = getGitDiff(root, opts.diff);
    const filtered = filterFindingsByDiff(visible, diffData, { scope: opts.diffScope });
    visible = filtered.findings;
    diffHidden = filtered.hidden;
  }

  const summary = summarize(visible);
  if (opts.json !== '-') printTerminal(visible, { root, top: opts.top, color: opts.color });
  if (targetRel) info(`  (single-file mode: only findings in ${targetRel} — graph built from the whole project at ${root})`);
  if (baselineCount && opts.json !== '-') console.log(`  (${baselineCount} findings hidden by baseline .deadcode-map.json)\n`);
  if (diffHidden && opts.json !== '-') console.log(`  (${diffHidden} findings hidden by --diff ${opts.diff})\n`);

  if (opts.json) {
    const report = toJsonReport(root, visible, summary, { baselineHidden: baselineCount });
    if (opts.json === '-') {
      // The parse worker pool leaves stdout non-blocking (creating a
      // worker_threads Worker flips fd 1, and the flag stays set after
      // the workers terminate), so a large report is still queued in
      // the stream when process.exit() runs at the end of main() — the
      // JSON was truncated mid-string at the 64 KiB pipe buffer. Await
      // the write callback before anything below can exit.
      const text = JSON.stringify(report, null, 2) + '\n';
      await new Promise((resolve) => process.stdout.write(text, () => resolve()));
    } else {
      fs.writeFileSync(opts.json, JSON.stringify(report, null, 2) + '\n', 'utf8');
      console.log(`JSON report written to ${opts.json}`);
    }
  }

  if (opts.map) {
    writeMap(root, graph, visible, path.resolve(opts.map), targetRel ? { singleFile: targetRel } : undefined);
    info(`Map written to ${opts.map} (open it by double-clicking)`);
  }

  if (opts.sarif) {
    writeSarif(root, visible, path.resolve(opts.sarif));
    info(`SARIF 2.1.0 report written to ${opts.sarif}`);
  }

  if (opts.fix) {
    // --fix deletes files and code with no undo of its own: the git
    // history is the safety net (review with git diff, revert with
    // git checkout). Outside a git repository there is no net, so
    // refuse unless the caller explicitly opts out with --force.
    // The scan above still ran and its report still stands — only the
    // destructive step is refused.
    if (!isGitRepo(root) && !opts.force) {
      usageError(`--fix refused: ${root} is not a git repository — --fix deletes files and there is no git history to review or undo. Run "git init" in the project first, or re-run with --force to delete without that safety net`);
    }
    const label = opts.includeReview ? 'SAFE/REVIEW' : 'SAFE';
    if (opts.cascade) {
      const result = applyFixCascade(
        root,
        () => {
          const r = scan(root, {
            includeFixtures: opts.includeFixtures,
            noGitignore: opts.noGitignore,
            configPath: opts.configPath,
            excludeFiles,
            javaSafe: opts.javaSafe,
            kotlinSafe: opts.kotlinSafe,
            ...coverageOpts,
          });
          // Single-file mode: each cascade pass re-scans the project,
          // but only the target file's findings may be deleted.
          if (targetRel) r.findings = r.findings.filter((f) => f.file === targetRel);
          return r;
        },
        { includeReview: opts.includeReview, maxPasses: 5 },
      );
      info(`--fix --cascade: ${result.passes.length} pass(es), removed ${result.appliedCount} ${label} finding(s); ${result.deletedFiles.length} file(s) deleted.`);
      for (const c of result.changed) info(`  ${c.file}: removed ${c.removed} item(s)${c.error ? ` (error: ${c.error})` : ''}`);
    } else {
      const fixFindings = opts.includeReview ? visible : visible.filter((f) => f.grade === 'SAFE');
      const result = applyFix(root, graph, fixFindings, { includeReview: opts.includeReview });
      info(`--fix: removed ${result.appliedCount} ${label} finding(s); ${result.deletedFiles.length} file(s) deleted.`);
      for (const c of result.changed) info(`  ${c.file}: removed ${c.removed} item(s)${c.error ? ` (error: ${c.error})` : ''}`);
    }
    // The "review with git" line is only true in a git repo. With
    // --force on a non-git project, say so plainly instead: the
    // deletions above cannot be reviewed or undone.
    if (isGitRepo(root)) info('Review the diff with git before committing.');
    else info('Warning: this project is not a git repository — the deletions above cannot be reviewed with git diff or undone.');
  }

  if (opts.prove) {
    const testCmd = opts.testCommand || defaultTestCommand(root, discovery.pkg);
    info(`--prove: running "${testCmd || '(no test command)'}" in a scratch git worktree…`);
    const result = prove(
      root,
      graph,
      opts.includeReview ? visible : visible.filter((f) => f.grade === 'SAFE'),
      {
        testCommand: testCmd,
        includeReview: opts.includeReview,
        includeFixtures: opts.includeFixtures,
        noGitignore: opts.noGitignore,
        javaSafe: opts.javaSafe,
        kotlinSafe: opts.kotlinSafe,
        coveragePath: opts.coveragePath,
        noCoverage: opts.noCoverage,
      },
    );
    info(`--prove: ${result.status} — ${result.proven || 0} proven, ${result.breaks || 0} break${result.breaks === 1 ? 's' : ''}.`);
    for (const r of result.results || []) info(`  ${r.status.padEnd(7)} ${r.cluster} — ${r.reason}`);
    if (result.reason) info(`  ${result.reason}`);
  }

  if (opts.cacheStats) {
    const out = opts.json === '-' ? console.error : console.log;
    if (!cache || !cache.enabled) {
      out('Cache: disabled (--no-cache), no stats collected.');
    } else {
      out(`Cache: ${cache.hits} hit(s), ${cache.misses} missed (${cache.hitRate}% hit rate), `
        + `~${cache.estimatedSavedMs}ms parse time saved — ${cache.location}`);
    }
  }

  if (opts.failOn) {
    const level = opts.failOn === 'review' ? ['SAFE', 'REVIEW'] : ['SAFE'];
    const failing = visible.filter((f) => level.includes(f.grade));
    if (failing.length) {
      console.error(`deadcode-map: FAIL — ${failing.length} new ${opts.failOn}-level dead-code finding(s).`);
      process.exit(1);
    }
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(`deadcode-map: ${e && e.message ? e.message : e}`);
  process.exit(1);
});
