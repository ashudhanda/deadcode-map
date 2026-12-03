'use strict';

/**
 * Coverage evidence from Cobertura coverage.xml or lcov.info files,
 * if any exist. Maps file -> { linesCovered, linesTotal, pct,
 * coveredLines:Set<number>, allLines:Set<number>, source,
 * functions:Map<string, { name, line, hits }> }.
 * `allLines` is every line number a report mentions for the file
 * (covered or not); it exists so several runs can be merged exactly —
 * the merged total is the size of the union of reported lines, not a
 * guess from per-run totals. Pure regex / line parsing — no XML
 * dependency.
 *
 * `functions` is the report's own per-function record, keyed
 * "<line>:<name>": lcov `FN:<line>,<name>` paired with
 * `FNDA:<hits>,<name>`, and Cobertura `<method name="...">` with the
 * hits summed over its own `<line>` elements (lines of a nested
 * definition inside the method belong to the nested method, not
 * this one) and the line taken as the method's `line` attribute
 * when present, else its first reported line. A function record is
 * exact identity where line ranges are approximate: it demotes a
 * one-line definition the body-line check cannot see, and it is
 * authoritative when present — a nested definition or decorator
 * sharing the line range can no longer demote the outer definition.
 * Merging takes the max hits per function, like the union of covered
 * lines.
 *
 * Merging: `parseCoverage` accepts one file, one directory, or a list
 * of either. Several runs merge by union of covered lines per file
 * (and union of reported lines for the total), so a line counts as
 * covered when ANY run covered it. Merging is one-way safe, like a
 * single report: it can only demote a would-be SAFE finding to
 * REVIEW, never invent a SAFE. Runs taken against different code
 * states mix line numbers the same way a single stale report does —
 * the cost is extra REVIEWs, never a false SAFE.
 */

const fs = require('fs');
const path = require('path');

function parseCoverageXml(root, explicitPath) {
  const candidates = explicitPath ? [path.resolve(root, explicitPath)] : [
    path.join(root, 'coverage.xml'),
    path.join(root, 'coverage', 'coverage.xml'),
  ];
  let xmlPath = null;
  for (const c of candidates) if (fs.existsSync(c)) { xmlPath = c; break; }
  if (!xmlPath) return null;
  let xml;
  try { xml = fs.readFileSync(xmlPath, 'utf8'); } catch (_) { return null; }

  const byFile = new Map();
  // <class name="..." filename="src/foo.js" line-rate="0.5" ...> ... <line number="12" hits="0"/>
  const classRe = /<class\b[^>]*filename="([^"]+)"[^>]*>([\s\S]*?)<\/class>/g;
  let m;
  while ((m = classRe.exec(xml)) !== null) {
    const filename = m[1];
    const body = m[2];
    // Per-function records first: <method name="foo"> with its own
    // <line> elements. The line is the method's `line` attribute
    // when the producer gives one (JaCoCo), else the first line the
    // method reports (the definition line in Cobertura output). Hits
    // count only the method's OWN lines: a nested definition's lines
    // belong to the nested method, not the outer one, so an outer
    // method is not demoted by its nested definition's execution —
    // the same exact identity lcov FNDA gives. A method with no
    // lines carries no identity and is skipped. The method blocks
    // are then stripped before the class-level line count — real
    // Cobertura output lists each line twice (once inside its
    // method, once at class level), and counting both would inflate
    // linesTotal / linesCovered.
    const parsedMethods = [];
    const methodRe = /<method\b([^>]*)>([\s\S]*?)<\/method>/g;
    let mm;
    while ((mm = methodRe.exec(body)) !== null) {
      const nameMatch = /name="([^"]+)"/.exec(mm[1]);
      if (!nameMatch) continue;
      const name = nameMatch[1];
      const methodBody = mm[2];
      const lineAttr = /line="(\d+)"/.exec(mm[1]);
      const lines = new Map();
      const mLineRe = /<line\b[^>]*number="(\d+)"[^>]*hits="(\d+)"[^>]*\/?>/g;
      let mlm;
      while ((mlm = mLineRe.exec(methodBody)) !== null) {
        lines.set(parseInt(mlm[1], 10), parseInt(mlm[2], 10));
      }
      if (lines.size === 0) continue;
      const sorted = [...lines.keys()].sort((a, b) => a - b);
      parsedMethods.push({
        name,
        line: lineAttr ? parseInt(lineAttr[1], 10) : sorted[0],
        lastLine: sorted[sorted.length - 1],
        lines,
      });
    }
    const functions = new Map();
    for (const m of parsedMethods) {
      // Lines of a method nested inside this one (a definition whose
      // range sits inside this method's range) are the nested
      // method's own — executing them proves the nested function ran,
      // not this one.
      const nestedLines = new Set();
      for (const n of parsedMethods) {
        if (n === m) continue;
        if (n.line > m.line && n.lastLine <= m.lastLine) {
          for (const ln of n.lines.keys()) nestedLines.add(ln);
        }
      }
      let hits = 0;
      for (const [ln, h] of m.lines) if (!nestedLines.has(ln)) hits += h;
      functions.set(`${m.line}:${m.name}`, { name: m.name, line: m.line, hits });
    }
    const covered = new Set();
    const allLines = new Set();
    let total = 0;
    let hit = 0;
    const lineRe = /<line\b[^>]*number="(\d+)"[^>]*hits="(\d+)"[^>]*\/?>/g;
    let lm;
    const bodyWithoutMethods = body.replace(/<method\b[^>]*>[\s\S]*?<\/method>/g, '');
    while ((lm = lineRe.exec(bodyWithoutMethods)) !== null) {
      total += 1;
      const ln = parseInt(lm[1], 10);
      allLines.add(ln);
      const hits = parseInt(lm[2], 10);
      if (hits > 0) { hit += 1; covered.add(ln); }
    }
    if (total === 0) {
      // No class-level lines at all: a producer that lists lines
      // only inside its methods. Count those instead of dropping
      // the file (the pre-method behaviour).
      lineRe.lastIndex = 0;
      while ((lm = lineRe.exec(body)) !== null) {
        total += 1;
        const ln = parseInt(lm[1], 10);
        allLines.add(ln);
        const hits = parseInt(lm[2], 10);
        if (hits > 0) { hit += 1; covered.add(ln); }
      }
    }
    if (total > 0) {
      byFile.set(path.resolve(root, filename), {
        linesTotal: total, linesCovered: hit,
        pct: Math.round((hit / total) * 100), coveredLines: covered,
        allLines, source: 'cobertura', functions,
      });
    }
  }
  return byFile.size ? byFile : null;
}

/**
 * lcov format (jest, vitest, coverage.py via lcov export, gcov):
 *   TN:<test name>
 *   SF:<source file path, absolute or relative to the repo root>
 *   FN:<line number>,<function name>
 *   FNDA:<hit count>,<function name>
 *   DA:<line number>,<hit count>[,<checksum>]
 *   end_of_record
 * A file contributes one record; DA lines are counted per record, so a
 * repeated SF block for the same file overwrites the previous one.
 * FN/FNDA pairs are matched in order per name, so two functions with
 * the same name at different lines each keep their own hit count; an
 * FNDA with no matching FN, or an FN with no FNDA, carries no usable
 * identity and is dropped. Paths that do not resolve under the scanned
 * root are kept as-is — they simply never match a scanned file, which
 * is fail-open.
 */
function parseLcov(root, explicitPath) {
  const candidates = explicitPath ? [path.resolve(root, explicitPath)] : [
    path.join(root, 'lcov.info'),
    path.join(root, 'coverage', 'lcov.info'),
  ];
  let lcovPath = null;
  for (const c of candidates) if (fs.existsSync(c)) { lcovPath = c; break; }
  if (!lcovPath) return null;
  let content;
  try { content = fs.readFileSync(lcovPath, 'utf8'); } catch (_) { return null; }

  const byFile = new Map();
  let current = null; // { file, covered:Set, allLines:Set, total, hit, fns:[{name,line}], fnda:[{name,hits}] }
  const flush = () => {
    if (current && current.total > 0) {
      // Pair each FNDA with the earliest unmatched FN of the same
      // name, in file order — the lcov producer emits one FN/FNDA
      // pair per function, in the same order.
      const functions = new Map();
      const fnQueue = new Map();
      for (const fn of current.fns) {
        if (!fnQueue.has(fn.name)) fnQueue.set(fn.name, []);
        fnQueue.get(fn.name).push(fn);
      }
      for (const fnda of current.fnda) {
        const queue = fnQueue.get(fnda.name);
        if (!queue || queue.length === 0) continue;
        const fn = queue.shift();
        functions.set(`${fn.line}:${fn.name}`, { name: fn.name, line: fn.line, hits: fnda.hits });
      }
      byFile.set(current.file, {
        linesTotal: current.total, linesCovered: current.hit,
        pct: Math.round((current.hit / current.total) * 100),
        coveredLines: current.covered, allLines: current.allLines, source: 'lcov',
        functions,
      });
    }
    current = null;
  };
  for (const line of content.split('\n')) {
    if (line.startsWith('SF:')) {
      flush();
      const raw = line.slice(3).trim();
      const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw);
      current = { file: abs, covered: new Set(), allLines: new Set(), total: 0, hit: 0, fns: [], fnda: [] };
    } else if (line.startsWith('FN:') && current) {
      const rest = line.slice(3);
      const comma = rest.indexOf(',');
      const ln = parseInt(rest.slice(0, comma), 10);
      const name = rest.slice(comma + 1).trim();
      if (!Number.isNaN(ln) && name) current.fns.push({ name, line: ln });
    } else if (line.startsWith('FNDA:') && current) {
      const rest = line.slice(5);
      const comma = rest.indexOf(',');
      const hits = parseInt(rest.slice(0, comma), 10);
      const name = rest.slice(comma + 1).trim();
      if (!Number.isNaN(hits) && name) current.fnda.push({ name, hits });
    } else if (line.startsWith('DA:') && current) {
      const parts = line.slice(3).split(',');
      const ln = parseInt(parts[0], 10);
      const hits = parseInt(parts[1], 10);
      if (Number.isNaN(ln)) continue;
      current.total += 1;
      current.allLines.add(ln);
      if (hits > 0) { current.hit += 1; current.covered.add(ln); }
    } else if (line.startsWith('end_of_record')) {
      flush();
    }
  }
  flush();
  return byFile.size ? byFile : null;
}

/**
 * Merge several per-file coverage maps (one per run) into a single
 * map: per file, the union of covered lines and the union of reported
 * lines. A line counts as covered when ANY run covered it, so adding
 * a run can only raise coverage, never lower it. `linesTotal` is the
 * size of the union of reported lines; when an entry has no `allLines`
 * (a hand-built map), its total falls back to the largest per-run
 * total for that file. `source` keeps a single shared source
 * ('cobertura' / 'lcov') and becomes 'merged' when the runs disagree.
 * Per-function records merge the same way: a function counts as
 * executed when ANY run executed it, so hits take the max per
 * function. Null / empty maps are skipped. Returns null when nothing
 * merges. Merging is idempotent: merging a map with itself changes
 * nothing.
 */
function mergeCoverage(maps) {
  const merged = new Map();
  for (const map of maps || []) {
    if (!map) continue;
    for (const [file, entry] of map) {
      const prev = merged.get(file);
      if (!prev) {
        merged.set(file, {
          linesTotal: entry.linesTotal, linesCovered: entry.linesCovered,
          pct: entry.pct, coveredLines: new Set(entry.coveredLines || []),
          allLines: entry.allLines ? new Set(entry.allLines) : null,
          source: entry.source || null,
          functions: entry.functions ? new Map(entry.functions) : undefined,
        });
        continue;
      }
      const covered = new Set([...prev.coveredLines, ...(entry.coveredLines || [])]);
      let functions = prev.functions || null;
      if (entry.functions) {
        functions = new Map(prev.functions || []);
        for (const [key, rec] of entry.functions) {
          const old = functions.get(key);
          functions.set(key, old ? { name: rec.name, line: rec.line, hits: Math.max(old.hits, rec.hits) } : { ...rec });
        }
      }
      let total;
      let allLines = null;
      if (prev.allLines && entry.allLines) {
        allLines = new Set([...prev.allLines, ...entry.allLines]);
        total = allLines.size;
      } else {
        // No exact line sets: the union of lines cannot exceed the
        // largest run's total, and cannot be smaller than either run's
        // covered count — take the largest total as the safe bound.
        total = Math.max(prev.linesTotal, entry.linesTotal, covered.size);
      }
      const sources = new Set([prev.source, entry.source].filter(Boolean));
      merged.set(file, {
        linesTotal: total, linesCovered: covered.size,
        pct: total > 0 ? Math.round((covered.size / total) * 100) : 0,
        coveredLines: covered, allLines,
        source: sources.size === 1 ? [...sources][0] : 'merged',
        functions,
      });
    }
  }
  return merged.size ? merged : null;
}

/**
 * Parse one explicit coverage file (absolute path). Format by
 * extension (.info -> lcov, .xml -> Cobertura), with content sniffing
 * for unknown extensions. Returns null when the file is missing,
 * unreadable, or holds no coverage data.
 */
function parseSingleCoverageFile(root, absPath) {
  if (!fs.existsSync(absPath)) return null;
  if (/\.info$/i.test(absPath)) return parseLcov(root, absPath);
  if (/\.xml$/i.test(absPath)) return parseCoverageXml(root, absPath);
  // Unknown extension: sniff the content.
  try {
    const head = fs.readFileSync(absPath, 'utf8').slice(0, 200);
    if (head.includes('SF:') || head.startsWith('TN:')) return parseLcov(root, absPath);
    return parseCoverageXml(root, absPath);
  } catch (_) { return null; }
}

/**
 * Coverage report files inside a directory, recursively: files named
 * coverage.xml / lcov.info, or any *.xml / *.info file whose name
 * starts with `coverage` or `lcov` (coverage-run1.xml, lcov-e2e.info).
 * Other files are ignored, so a directory of mixed run outputs merges
 * only its reports. Sorted by path for a deterministic merge order.
 */
function collectCoverageFiles(dir) {
  const out = [];
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) { walk(full); continue; }
      if (!e.isFile()) continue;
      const base = e.name.toLowerCase();
      if (base === 'coverage.xml' || base === 'lcov.info'
        || ((base.endsWith('.xml') || base.endsWith('.info'))
          && (base.startsWith('coverage') || base.startsWith('lcov')))) {
        out.push(full);
      }
    }
  };
  walk(dir);
  return out.sort();
}

/**
 * Parse one explicit coverage input: a file path, a directory path,
 * or a list of either. A directory merges every report it holds; a
 * list merges its entries in order. Missing, empty, or unparsable
 * inputs are skipped, so one bad run never blocks the rest; when
 * every input is skipped the result is null. A single file input
 * behaves exactly as before (same map, same `source`).
 */
function parseCoverageInput(root, input) {
  const abs = path.resolve(root, input);
  let stat;
  try { stat = fs.statSync(abs); } catch (_) { return null; }
  if (stat.isDirectory()) {
    const maps = collectCoverageFiles(abs).map((f) => parseSingleCoverageFile(root, f));
    const found = maps.filter(Boolean);
    if (found.length === 0) return null;
    if (found.length === 1) return found[0];
    return mergeCoverage(found);
  }
  return parseSingleCoverageFile(root, abs);
}

/**
 * Coverage evidence for a scan: Cobertura XML or lcov, auto-discovered
 * or explicit. Returns the same file map as parseCoverageXml, with a
 * `source` field ('cobertura' | 'lcov' | 'merged') on each entry, or
 * null when no coverage file exists or none parses.
 *
 * `explicitPath` is one file path, one directory path, or a list of
 * either. A single file behaves exactly as before; a directory or a
 * list merges its reports by union of covered lines per file (see
 * mergeCoverage). With no explicit path, auto-discovery merges every
 * report it finds among the four standard locations (coverage.xml,
 * coverage/coverage.xml, lcov.info, coverage/lcov.info) — a repo
 * whose unit tests write coverage.xml and whose e2e tests write
 * lcov.info gets the union of both runs, not just the first file
 * found. A lone auto-discovered report keeps its own source; two or
 * more merge, exactly like an explicit list.
 */
function parseCoverage(root, explicitPath) {
  if (explicitPath) {
    if (Array.isArray(explicitPath)) {
      if (explicitPath.length === 0) return null;
      const maps = explicitPath.map((p) => parseCoverageInput(root, p)).filter(Boolean);
      if (maps.length === 0) return null;
      if (maps.length === 1) return maps[0];
      return mergeCoverage(maps);
    }
    return parseCoverageInput(root, explicitPath);
  }
  const autoFiles = [
    path.join(root, 'coverage.xml'),
    path.join(root, 'coverage', 'coverage.xml'),
    path.join(root, 'lcov.info'),
    path.join(root, 'coverage', 'lcov.info'),
  ].filter((f) => fs.existsSync(f));
  const maps = autoFiles.map((f) => parseSingleCoverageFile(root, f)).filter(Boolean);
  if (maps.length === 0) return null;
  if (maps.length === 1) return maps[0];
  return mergeCoverage(maps);
}

function coverageForSymbol(coverage, file, startLine, endLine) {
  if (!coverage) return null;
  const entry = coverage.get(path.resolve(file));
  if (!entry) return null;
  let total = 0;
  let hit = 0;
  for (let ln = startLine; ln <= endLine; ln++) {
    total += 1;
    if (entry.coveredLines.has(ln)) hit += 1;
  }
  if (total === 0) return null;
  return { pct: Math.round((hit / total) * 100), linesTotal: total, linesCovered: hit, source: entry.source || null };
}

/**
 * Body-line coverage for one definition: lines strictly after the
 * definition line up to its end line. The definition line itself is
 * excluded on purpose: a `def` / `function` / `class` line executes
 * when its module is imported, so counting it would mark every
 * function in an imported module as covered. Returns null when the
 * file has no coverage data or the definition has no body lines (a
 * one-line definition), so callers treat it as "no signal".
 */
function coverageForSymbolBody(coverage, file, startLine, endLine) {
  if (!coverage) return null;
  const entry = coverage.get(path.resolve(file));
  if (!entry) return null;
  let total = 0;
  let hit = 0;
  for (let ln = startLine + 1; ln <= endLine; ln++) {
    total += 1;
    if (entry.coveredLines.has(ln)) hit += 1;
  }
  if (total === 0) return null;
  return { pct: Math.round((hit / total) * 100), linesTotal: total, linesCovered: hit, source: entry.source || null };
}

/**
 * Exact function-hit identity for one definition: the coverage
 * report's own per-function record (lcov `FN:` / `FNDA:` or
 * Cobertura `<method>`), matched by (name, definition line). When
 * the line does not match exactly, a record is still accepted when
 * it is the only record with that name in the file and its line
 * falls inside the definition's range (or just above it, where a
 * decorator sits) — some producers number the first body line
 * instead of the definition line. Returns { hits, line, source } or
 * null when the file has no coverage data or no record names this
 * function, so callers fall back to the body-line check.
 */
function coverageForFunction(coverage, file, name, startLine, endLine) {
  if (!coverage) return null;
  const entry = coverage.get(path.resolve(file));
  if (!entry || !entry.functions) return null;
  const exact = entry.functions.get(`${startLine}:${name}`);
  if (exact) return { hits: exact.hits, line: exact.line, source: entry.source || null };
  let only = null;
  let count = 0;
  for (const rec of entry.functions.values()) {
    if (rec.name !== name) continue;
    count += 1;
    only = rec;
  }
  if (count === 1 && only.line >= startLine - 2 && only.line <= endLine) {
    return { hits: only.hits, line: only.line, source: entry.source || null };
  }
  return null;
}

/**
 * 0%-coverage corroboration for one definition: true when the coverage
 * report says this definition's body never ran — a second, independent
 * "nobody runs this" observation next to the static 0-references
 * evidence. Evidence only, NEVER a grade change: stale or partial
 * coverage (a unit-only run, a report from an older revision) can
 * show 0% for live code, so a corroborated SAFE stays SAFE and an
 * uncorroborated SAFE is no weaker for it. Triage and --prove can
 * rank corroborated SAFEs first.
 *
 * The signal is the one coverageDemotionReason uses, read the other
 * way round: when the report names the function, its hit count is
 * authoritative — 0 hits corroborates (so a one-line definition
 * becomes corroborable), any hit means it ran and does not
 * corroborate. Without a function record, the body lines must be
 * reported in the file's line set and none of them covered; body
 * lines the report never mentions are no signal at all — a partially
 * instrumented file must not corroborate by absence. The definition
 * line itself never counts: it executes when the module is imported
 * or the class loads, so its hit count proves nothing either way
 * (a one-line field, whose range is only its definition line, is
 * therefore never corroborated). Returns false when there is no
 * coverage, the file is not in the report, or the report carries no
 * usable signal for this definition.
 */
function coverageCorroboratesDead(coverage, file, name, startLine, endLine) {
  if (!coverage) return false;
  const entry = coverage.get(path.resolve(file));
  if (!entry) return false;
  const fnCov = coverageForFunction(coverage, file, name, startLine, endLine);
  if (fnCov) return fnCov.hits === 0;
  if (!entry.allLines) return false;
  let reported = 0;
  for (let ln = startLine + 1; ln <= endLine; ln++) {
    if (!entry.allLines.has(ln)) continue;
    reported += 1;
    if (entry.coveredLines.has(ln)) return false;
  }
  return reported > 0;
}

module.exports = { parseCoverageXml, parseLcov, parseCoverage, mergeCoverage, coverageForSymbol, coverageForSymbolBody, coverageForFunction, coverageCorroboratesDead };
