'use strict';

/**
 * Coverage evidence from Cobertura coverage.xml, JaCoCo XML, Kover
 * XML, or lcov.info files, if any exist. Maps file -> { linesCovered,
 * linesTotal, pct, coveredLines:Set<number>, allLines:Set<number>,
 * source, functions:Map<string, { name, line, hits, arity? }> }.
 * `allLines` is every line number a report mentions for the file
 * (covered or not); it exists so several runs can be merged exactly —
 * the merged total is the size of the union of reported lines, not a
 * guess from per-run totals. Pure regex / line parsing — no XML
 * dependency.
 *
 * `functions` is the report's own per-function record, keyed
 * "<line>:<name>": lcov `FN:<line>,<name>` paired with
 * `FNDA:<hits>,<name>`, Cobertura `<method name="...">` with the
 * hits summed over its own `<line>` elements (lines of a nested
 * definition inside the method belong to the nested method, not
 * this one) and the line taken as the method's `line` attribute
 * when present, else its first reported line, and JaCoCo
 * `<method name="..." desc="..." line="...">` with hits 1 when its
 * METHOD (else INSTRUCTION) counter shows coverage. Kover writes the
 * same JaCoCo-shaped XML through the IntelliJ coverage engine, with
 * two differences that matter here: its `<method>` elements carry
 * no `line` attribute and no METHOD counter (INSTRUCTION / BRANCH /
 * LINE only), so its records are line-less and are matched by
 * (name, arity) uniqueness within the file instead of by line (see
 * coverageForFunction). Java reports
 * name constructors `<init>`; records store them as `constructor`,
 * the name the Java parser gives constructor definitions, and carry
 * the parameter count parsed from the descriptor / signature so
 * overloads can be told apart. JVM records also carry their
 * class name and full descriptor (batch 129), so same-arity
 * overloads and same-named members of two classes in one file
 * separate by descriptor parameter types and class, and Kotlin
 * records match through the identity hints coverageForFunction
 * documents (suspend/extension/defaults descriptor shapes,
 * module-mangled internal names, property accessors). A
 * function record is exact identity
 * where line ranges are approximate: it demotes a one-line
 * definition the body-line check cannot see, and it is
 * authoritative when present — a nested definition or decorator
 * sharing the line range can no longer demote the outer definition.
 * Merging takes the max hits per function, like the union of covered
 * lines.
 *
 * Report paths are not always repo-relative: Cobertura for Java
 * writes `filename="com/example/Foo.java"` (relative to the source
 * root) and JaCoCo names files by package + sourcefile. A path that
 * does not resolve directly under the scanned root is matched by
 * path suffix against the files on disk (src/main/java/...), so a
 * Maven / Gradle layout resolves; when several files share the
 * suffix the entry registers under each — coverage only ever
 * demotes, so the extra registrations can add REVIEWs, never a
 * false SAFE. No suffix match keeps the direct resolution, which
 * simply never matches a scanned file (fail-open).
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

/** Decode the XML entities an attribute value can carry (JaCoCo and Cobertura write `<init>` as `&lt;init&gt;`). */
function decodeXmlEntities(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}

/**
 * Parameter count from a JVM method descriptor / signature
 * (`(ILjava/lang/String;[I)V` -> 3), or null when the text is not a
 * descriptor. Primitive letters count one each, `L...;` counts one,
 * `[` prefixes belong to the type after them.
 */
function descriptorArity(desc) {
  if (!desc || desc[0] !== '(') return null;
  let arity = 0;
  let i = 1;
  while (i < desc.length && desc[i] !== ')') {
    const c = desc[i];
    if (c === '[') { i += 1; continue; }
    if (c === 'L') {
      const semi = desc.indexOf(';', i);
      if (semi === -1) return null;
      arity += 1;
      i = semi + 1;
      continue;
    }
    if ('BCDFIJSZ'.includes(c)) { arity += 1; i += 1; continue; }
    return null;
  }
  return desc[i] === ')' ? arity : null;
}

/**
 * Parameter types of a JVM method descriptor as raw descriptor
 * fragments (`(ILjava/lang/String;[I)V` -> ['I', 'Ljava/lang/String;', '[I']),
 * or null when the text is not a descriptor.
 */
function descriptorParams(desc) {
  if (!desc || desc[0] !== '(') return null;
  const params = [];
  let i = 1;
  while (i < desc.length && desc[i] !== ')') {
    let j = i;
    while (desc[j] === '[') j += 1;
    if (desc[j] === 'L') {
      const semi = desc.indexOf(';', j);
      if (semi === -1) return null;
      params.push(desc.slice(i, semi + 1));
      i = semi + 1;
      continue;
    }
    if ('BCDFIJSZ'.includes(desc[j])) { params.push(desc.slice(i, j + 1)); i = j + 1; continue; }
    return null;
  }
  return desc[i] === ')' ? params : null;
}

const DESCRIPTOR_PRIMITIVES = { B: 'byte', C: 'char', D: 'double', F: 'float', I: 'int', J: 'long', S: 'short', Z: 'boolean' };

/**
 * One descriptor parameter in the normalized vocabulary coverage
 * hints use: primitives by Java name (`I` -> `int`), object types
 * by simple name (`Ljava/lang/String;` -> `String`,
 * `Lcom/example/Outer$Inner;` -> `Outer$Inner`), arrays with a
 * `[]` suffix per dimension. Null for an unparseable fragment.
 */
function normalizedDescriptorParam(fragment) {
  if (!fragment) return null;
  let dims = 0;
  let i = 0;
  while (fragment[i] === '[') { dims += 1; i += 1; }
  let base;
  if (fragment[i] === 'L' && fragment.endsWith(';')) {
    base = fragment.slice(i + 1, -1).split('/').pop();
  } else if (DESCRIPTOR_PRIMITIVES[fragment[i]]) {
    base = DESCRIPTOR_PRIMITIVES[fragment[i]];
  } else {
    return null;
  }
  return base + '[]'.repeat(dims);
}

/** Normalized parameter list of a descriptor, or null. */
function normalizedDescriptorParams(desc) {
  const params = descriptorParams(desc);
  if (!params) return null;
  const out = params.map(normalizedDescriptorParam);
  return out.includes(null) ? null : out;
}

/** Function-record name for a report method name: Java constructors arrive as `<init>`, the parser calls them `constructor`. */
function coverageMethodName(rawName) {
  const name = decodeXmlEntities(rawName);
  return name === '<init>' ? 'constructor' : name;
}

const RESOLVE_SKIP_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', '.next',
  '.nuxt', '.svelte-kit', '.output', '.astro', '.parcel-cache',
  'coverage', '.coverage', '__pycache__', '.venv', 'venv', '.tox',
  '.pytest_cache', '.mypy_cache', '.turbo', 'vendor', 'target',
]);

/**
 * Resolve a report path (posix-style, possibly source-root-relative)
 * to the scanned file(s) it names. Direct resolution wins when the
 * file exists; otherwise the tree is walked once (cached in `cache`)
 * for files whose path ends with `/` + the report path — the Maven
 * `src/main/java/com/example/Foo.java` shape. Several matches
 * register the entry under each (demotion-only, so safe); no match
 * falls back to the direct path, which never matches a scanned
 * file. Returns an array of absolute paths, never empty.
 */
function resolveCoverageFiles(root, relPosix, cache) {
  const direct = path.resolve(root, relPosix);
  if (fs.existsSync(direct)) return [direct];
  if (!cache.files) {
    cache.files = [];
    const walk = (dir) => {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
      for (const e of entries) {
        if (e.isDirectory()) {
          if (!RESOLVE_SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name));
        } else if (e.isFile()) {
          cache.files.push(path.join(dir, e.name));
        }
      }
    };
    walk(root);
  }
  const suffix = `/${relPosix}`;
  const matches = cache.files.filter((f) => f.split(path.sep).join('/').endsWith(suffix));
  return matches.length ? matches : [direct];
}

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

  // JaCoCo XML is a different schema (`<report>` / `<package>` /
  // `<sourcefile>`, no Cobertura `<class filename=...>`): hand it to
  // its own parser. Sniffed by shape, not by file name, so an
  // explicit `--coverage report.xml` works either way. The filename
  // test requires a whitespace before the attribute name — JaCoCo's
  // `sourcefilename=` contains `filename=` and must not match.
  if (/<report[\s>]/.test(xml) && !/<class\b[^>]*\sfilename="/.test(xml)) {
    return parseJacocoXml(root, xmlPath, xml);
  }

  const resolveCache = {};
  const byFile = new Map();
  // <class name="..." filename="src/foo.js" line-rate="0.5" ...> ... <line number="12" hits="0"/>
  // (\s before filename so a JaCoCo sourcefilename= never matches here)
  // The (?:\/>|>...<\/class>) alternative matters: a self-closing
  // element (a class/method/sourcefile with nothing to report)
  // otherwise swallows every following sibling up to the next
  // closing tag — measured on gson's real JaCoCo report, where 17
  // self-closing <sourcefile/> elements (interfaces, annotations)
  // ate the line data of 11 following files.
  const classRe = /<class\b[^>]*\sfilename="([^"]+)"[^>]*?(?:\/>|>([\s\S]*?)<\/class>)/g;
  let m;
  while ((m = classRe.exec(xml)) !== null) {
    const filename = m[1];
    const body = m[2] || '';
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
    const methodRe = /<method\b([^>]*?)(?:\/>|>([\s\S]*?)<\/method>)/g;
    let mm;
    while ((mm = methodRe.exec(body)) !== null) {
      const nameMatch = /name="([^"]+)"/.exec(mm[1]);
      if (!nameMatch) continue;
      const name = coverageMethodName(nameMatch[1]);
      const sigMatch = /signature="([^"]+)"/.exec(mm[1]);
      const arity = sigMatch ? descriptorArity(decodeXmlEntities(sigMatch[1])) : null;
      const methodBody = mm[2] || '';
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
        arity,
        // Only a JVM-shaped signature is a descriptor worth
        // keeping (Python Cobertura writes signatures like
        // `_dead()`, which carry no parameter types).
        desc: sigMatch && descriptorParams(decodeXmlEntities(sigMatch[1])) ? decodeXmlEntities(sigMatch[1]) : null,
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
      const rec = { name: m.name, line: m.line, hits };
      if (m.arity !== null) rec.arity = m.arity;
      if (m.desc) rec.desc = m.desc;
      functions.set(`${m.line}:${m.name}`, rec);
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
      const entry = {
        linesTotal: total, linesCovered: hit,
        pct: Math.round((hit / total) * 100), coveredLines: covered,
        allLines, source: 'cobertura', functions,
      };
      // Cobertura for Java writes source-root-relative filenames
      // (com/example/Foo.java); resolve them onto the scanned tree.
      for (const file of resolveCoverageFiles(root, filename, resolveCache)) {
        byFile.set(file, entry);
      }
    }
  }
  return byFile.size ? byFile : null;
}

/**
 * JaCoCo XML (Maven `target/site/jacoco/jacoco.xml`, Gradle
 * `build/reports/jacoco/test/jacocoTestReport.xml`) and Kover XML
 * (Gradle `build/reports/kover/report.xml`, per-variant
 * `report<Variant>.xml`, the 0.6-era `build/reports/kover/xml/`
 * layout, Maven `target/site/kover/report.xml`):
 *   <report><package name="com/example">
 *     <class name="com/example/Worker" sourcefilename="Worker.java">
 *       <method name="run" desc="()I" line="8">
 *         <counter type="METHOD" missed="0" covered="1"/> ...
 *       </method> ...
 *     </class>
 *     <sourcefile name="Worker.java">
 *       <line nr="8" mi="0" ci="3" mb="0" cb="0"/> ...
 *     </sourcefile>
 *   </package></report>
 * Line data lives on <sourcefile>: `ci` covered instructions > 0
 * means the line executed (a partially covered line has ci > 0 and
 * mi > 0 — executed either way). Method identity lives on <class>:
 * the METHOD counter is the executed-at-least-once signal (hits 1),
 * falling back to the INSTRUCTION counter; `line` is the first
 * bytecode line, inside the definition's range but not always its
 * first line. Inner classes (`com/example/Outer$Inner`) share the
 * outer sourcefile, so their methods merge into its entry.
 * `<clinit>` (the static initializer) names no definition and is
 * skipped. A class compiled without debug info has no `line` on its
 * methods and no <sourcefile> lines — its methods carry no usable
 * identity and are skipped, the fail-open direction.
 *
 * Kover's writer (the IntelliJ coverage engine, measured
 * 2026-12-18 against a report it generated) emits the same
 * elements with the same attribute names, but its <method>
 * elements have no `line` attribute at all and its method counters
 * are INSTRUCTION / BRANCH / LINE (no METHOD counter). A method
 * without a `line` is therefore not dropped: it becomes a line-less
 * record (`line: null`, keyed by class + name + full descriptor so
 * two classes in one file, and same-arity overloads in one class,
 * keep distinct records), with hits from
 * the INSTRUCTION counter (else LINE). coverageForFunction matches
 * a line-less record only when it is the file's sole record for
 * that (name, arity) — identity by elimination, never a guess
 * among several. A JaCoCo class without debug info also produces
 * line-less methods, but it has no <sourcefile> lines either, so
 * its records can only corroborate/demote through that same
 * uniqueness rule; the recorded JaCoCo limit (no-debug-info
 * classes contribute nothing) narrows to "contribute only when
 * the (name, arity) is unique in the file".
 *
 * Entries from a Kover report carry source 'kover' (the report
 * name "Intellij Coverage Report", or a path under a kover/
 * directory) so coverage evidence names the tool that measured
 * it; a Kover report with a custom title copied outside a kover/
 * directory still parses, labelled 'jacoco'.
 */
function parseJacocoXml(root, explicitPath, xmlText) {
  const candidates = explicitPath ? [path.resolve(root, explicitPath)] : [
    path.join(root, 'jacoco.xml'),
    path.join(root, 'target', 'site', 'jacoco', 'jacoco.xml'),
    path.join(root, 'build', 'reports', 'jacoco', 'test', 'jacocoTestReport.xml'),
    path.join(root, 'build', 'reports', 'kover', 'report.xml'),
    path.join(root, 'target', 'site', 'kover', 'report.xml'),
  ];
  let xmlPath = null;
  for (const c of candidates) if (fs.existsSync(c)) { xmlPath = c; break; }
  if (!xmlPath) return null;
  let xml = xmlText;
  if (xml === undefined) {
    try { xml = fs.readFileSync(xmlPath, 'utf8'); } catch (_) { return null; }
  }

  const reportNameMatch = /<report\b[^>]*\bname="([^"]*)"/.exec(xml);
  const isKover = (reportNameMatch !== null && decodeXmlEntities(reportNameMatch[1]).includes('Intellij Coverage'))
    || xmlPath.split(path.sep).some((s) => s.toLowerCase() === 'kover');
  const resolveCache = {};
  const byFile = new Map();
  const entryFor = (rel) => {
    let entry = byFile.get(rel);
    if (!entry) {
      entry = {
        linesTotal: 0, linesCovered: 0, pct: 0,
        coveredLines: new Set(), allLines: new Set(),
        source: isKover ? 'kover' : 'jacoco', functions: new Map(),
      };
      byFile.set(rel, entry);
    }
    return entry;
  };

  const packageRe = /<package\b[^>]*name="([^"]*)"[^>]*?(?:\/>|>([\s\S]*?)<\/package>)/g;
  let pm;
  while ((pm = packageRe.exec(xml)) !== null) {
    const pkg = decodeXmlEntities(pm[1]);
    const body = pm[2] || '';
    const relFor = (sourceName) => (pkg ? `${pkg}/${sourceName}` : sourceName);

    // Self-closing <sourcefile name="X.java"/> elements (interfaces
    // and annotations carry no lines) must not swallow the
    // sourcefiles after them — see the Cobertura classRe note.
    const sourceRe = /<sourcefile\b[^>]*name="([^"]+)"[^>]*?(?:\/>|>([\s\S]*?)<\/sourcefile>)/g;
    let sm;
    while ((sm = sourceRe.exec(body)) !== null) {
      const entry = entryFor(relFor(decodeXmlEntities(sm[1])));
      const lineRe = /<line\b[^>]*nr="(\d+)"[^>]*\/?>/g;
      let lm;
      while ((lm = lineRe.exec(sm[2] || '')) !== null) {
        const tag = lm[0];
        const nr = parseInt(lm[1], 10);
        const ciMatch = /ci="(\d+)"/.exec(tag);
        const ci = ciMatch ? parseInt(ciMatch[1], 10) : 0;
        entry.allLines.add(nr);
        if (ci > 0) entry.coveredLines.add(nr);
      }
    }

    const classRe = /<class\b([^>]*?)(?:\/>|>([\s\S]*?)<\/class>)/g;
    let cm;
    while ((cm = classRe.exec(body)) !== null) {
      const attrs = cm[1];
      const classNameMatch = /name="([^"]+)"/.exec(attrs);
      const sourceMatch = /sourcefilename="([^"]+)"/.exec(attrs);
      let sourceName = sourceMatch ? decodeXmlEntities(sourceMatch[1]) : null;
      if (!sourceName && classNameMatch) {
        // Derive from the class name: com/example/Outer$Inner -> Outer.java
        const simple = decodeXmlEntities(classNameMatch[1]).split('/').pop().split('$')[0];
        if (simple) sourceName = `${simple}.java`;
      }
      if (!sourceName) continue;
      const entry = entryFor(relFor(sourceName));
      const methodRe = /<method\b([^>]*?)(?:\/>|>([\s\S]*?)<\/method>)/g;
      let mm;
      while ((mm = methodRe.exec(cm[2] || '')) !== null) {
        const nameMatch = /name="([^"]+)"/.exec(mm[1]);
        if (!nameMatch) continue;
        const rawName = decodeXmlEntities(nameMatch[1]);
        if (rawName === '<clinit>') continue;
        const name = coverageMethodName(nameMatch[1]);
        const descMatch = /desc="([^"]+)"/.exec(mm[1]);
        const arity = descMatch ? descriptorArity(decodeXmlEntities(descMatch[1])) : null;
        // Kover methods carry no `line` attribute: the record is
        // line-less (line: null) and is matched by (name, arity)
        // uniqueness instead (see coverageForFunction). Its key
        // carries the class name and the full descriptor so two
        // classes in one sourcefile — and two same-arity overloads
        // in one class, process(int) vs process(String) — keep
        // distinct records for the uniqueness check; keying by
        // arity alone would merge those overloads into one record
        // and attribute the executed one's hits to the dead one.
        const lineMatch = /line="(\d+)"/.exec(mm[1]);
        const line = lineMatch ? parseInt(lineMatch[1], 10) : null;
        let hits = 0;
        const methodCounter = /<counter\b[^>]*type="METHOD"[^>]*covered="(\d+)"/.exec(mm[2] || '');
        const insnCounter = /<counter\b[^>]*type="INSTRUCTION"[^>]*covered="(\d+)"/.exec(mm[2] || '');
        const lineCounter = /<counter\b[^>]*type="LINE"[^>]*covered="(\d+)"/.exec(mm[2] || '');
        if (methodCounter) hits = parseInt(methodCounter[1], 10) > 0 ? 1 : 0;
        else if (insnCounter) hits = parseInt(insnCounter[1], 10) > 0 ? 1 : 0;
        else if (lineCounter) hits = parseInt(lineCounter[1], 10) > 0 ? 1 : 0;
        const className = classNameMatch ? decodeXmlEntities(classNameMatch[1]) : '';
        const desc = descMatch ? decodeXmlEntities(descMatch[1]) : '';
        const key = line !== null
          ? `${line}:${name}`
          : `~${className}:${name}:${desc || (arity === null ? '?' : arity)}`;
        const prev = entry.functions.get(key);
        const rec = { name, line, hits: prev ? Math.max(prev.hits, hits) : hits };
        if (arity !== null) rec.arity = arity;
        else if (prev && prev.arity !== undefined) rec.arity = prev.arity;
        // Identity beyond (name, arity) (batch 129): the class
        // separates same-named members of two classes in one
        // file, and the descriptor's parameter types separate
        // same-arity overloads — both were ambiguity the
        // body-line fallback had to carry alone.
        if (className) rec.className = className;
        else if (prev && prev.className) rec.className = prev.className;
        if (desc) rec.desc = desc;
        else if (prev && prev.desc) rec.desc = prev.desc;
        entry.functions.set(key, rec);
      }
    }
  }

  const resolved = new Map();
  for (const [rel, entry] of byFile) {
    entry.linesTotal = entry.allLines.size;
    entry.linesCovered = entry.coveredLines.size;
    entry.pct = entry.linesTotal > 0 ? Math.round((entry.linesCovered / entry.linesTotal) * 100) : 0;
    if (entry.linesTotal === 0 && entry.functions.size === 0) continue;
    for (const file of resolveCoverageFiles(root, rel, resolveCache)) {
      resolved.set(file, entry);
    }
  }
  return resolved.size ? resolved : null;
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

  const resolveCache = {};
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
      const entry = {
        linesTotal: current.total, linesCovered: current.hit,
        pct: Math.round((current.hit / current.total) * 100),
        coveredLines: current.covered, allLines: current.allLines, source: 'lcov',
        functions,
      };
      // A relative SF path that does not resolve directly may be
      // source-root-relative; match it by suffix like the XML
      // parsers. Absolute paths and direct hits are unchanged.
      const files = current.rel ? resolveCoverageFiles(root, current.rel, resolveCache) : [current.file];
      for (const file of files) byFile.set(file, entry);
    }
    current = null;
  };
  for (const line of content.split('\n')) {
    if (line.startsWith('SF:')) {
      flush();
      const raw = line.slice(3).trim();
      const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw);
      current = { file: abs, rel: path.isAbsolute(raw) ? null : raw.split(path.sep).join('/'), covered: new Set(), allLines: new Set(), total: 0, hit: 0, fns: [], fnda: [] };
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
          functions.set(key, old ? { ...old, hits: Math.max(old.hits, rec.hits) } : { ...rec });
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
 * coverage.xml / lcov.info / jacoco.xml, or any *.xml / *.info file
 * whose name starts with `coverage`, `lcov`, or `jacoco`
 * (coverage-run1.xml, lcov-e2e.info, jacocoTestReport.xml), plus
 * Kover's report*.xml under a kover/ directory (the name alone is
 * too generic to collect anywhere). Other
 * files are ignored, so a directory of mixed run outputs merges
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
      const inKoverDir = full.split(path.sep).some((s) => s.toLowerCase() === 'kover');
      if (base === 'coverage.xml' || base === 'lcov.info' || base === 'jacoco.xml'
        || ((base.endsWith('.xml') || base.endsWith('.info'))
          && (base.startsWith('coverage') || base.startsWith('lcov') || base.startsWith('jacoco')))
        || (inKoverDir && /^report.*\.xml$/.test(base))) {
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
 * Coverage evidence for a scan: Cobertura XML, JaCoCo XML, Kover
 * XML, or lcov,
 * auto-discovered or explicit. Returns the same file map as
 * parseCoverageXml, with a `source` field ('cobertura' | 'jacoco' |
 * 'kover' | 'lcov' | 'merged') on each entry, or null when no coverage file
 * exists or none parses.
 *
 * `explicitPath` is one file path, one directory path, or a list of
 * either. A single file behaves exactly as before; a directory or a
 * list merges its reports by union of covered lines per file (see
 * mergeCoverage). With no explicit path, auto-discovery merges every
 * report it finds among the standard locations (coverage.xml,
 * coverage/coverage.xml, lcov.info, coverage/lcov.info, jacoco.xml,
 * the Maven target/site/jacoco/jacoco.xml, the Gradle
 * build/reports/jacoco/test/jacocoTestReport.xml, Kover's
 * build/reports/kover/report.xml and target/site/kover/report.xml,
 * and a root report.xml, content-sniffed) plus the same
 * Maven/Gradle layouts under every module of a multi-module build
 * (see findModuleCoverageFiles) — a repo whose
 * unit tests write coverage.xml and whose e2e tests write lcov.info
 * gets the union of both runs, not just the first file found. A
 * lone auto-discovered report keeps its own source; two or more
 * merge, exactly like an explicit list.
 */
/**
 * Coverage reports a multi-module build writes per module: Maven
 * puts one JaCoCo (or Cobertura, or Kover) report under each module's
 * target/site/, Gradle one under each project's
 * build/reports/jacoco/ (or build/reports/kover/). A root-only search finds none of them —
 * measured on gson (2026-12-17): the real report at
 * gson/target/site/jacoco/jacoco.xml attached coverage to 664
 * findings when passed explicitly and to none when auto-discovered.
 * The walk looks for target/build directories a few levels down
 * (module layouts nest: modules/core/target, apps/api/build) and
 * checks the standard report layouts under each. It never descends
 * into a build directory, node_modules, .git, hidden directories,
 * or fixture/test-data directories (a fixture's planted report is
 * test data, not this repo's coverage), and it is bounded so a
 * pathological tree cannot stall a scan. Sorted for a deterministic
 * merge order.
 */
function findModuleCoverageFiles(root) {
  const out = [];
  const SKIP = new Set(['node_modules', 'fixtures', 'test-fixtures', 'testdata']);
  const MAX_DEPTH = 5;
  const MAX_DIRS = 5000;
  let visited = 0;
  const addIf = (file) => { if (fs.existsSync(file)) out.push(file); };
  const checkBuildDir = (dir, name) => {
    if (name === 'target') {
      addIf(path.join(dir, 'site', 'jacoco', 'jacoco.xml'));
      addIf(path.join(dir, 'site', 'jacoco-aggregate', 'jacoco.xml'));
      addIf(path.join(dir, 'site', 'cobertura', 'coverage.xml'));
      // Kover's Maven plugin writes under the reporting directory:
      // target/site/kover/report.xml.
      addIf(path.join(dir, 'site', 'kover', 'report.xml'));
      return;
    }
    // Gradle: build/reports/jacoco/<task>/jacoco<Task>Report.xml,
    // with the test task's report at test/jacocoTestReport.xml.
    addIf(path.join(dir, 'reports', 'cobertura', 'coverage.xml'));
    // Kover: build/reports/kover/report.xml for the total variant,
    // report<Variant>.xml per Android/custom variant, and the
    // 0.6-era build/reports/kover/xml/report.xml layout.
    for (const sub of ['', 'xml']) {
      const koverDir = path.join(dir, 'reports', 'kover', sub);
      let files;
      try { files = fs.readdirSync(koverDir); } catch (_) { continue; }
      for (const f of files) {
        if (/^report.*\.xml$/i.test(f)) out.push(path.join(koverDir, f));
      }
    }
    const jacocoDir = path.join(dir, 'reports', 'jacoco');
    let subs;
    try { subs = fs.readdirSync(jacocoDir, { withFileTypes: true }); } catch (_) { return; }
    for (const sub of subs) {
      if (!sub.isDirectory()) continue;
      let files;
      try { files = fs.readdirSync(path.join(jacocoDir, sub.name)); } catch (_) { continue; }
      for (const f of files) {
        if (f.toLowerCase().startsWith('jacoco') && f.toLowerCase().endsWith('.xml')) {
          out.push(path.join(jacocoDir, sub.name, f));
        }
      }
    }
  };
  const walk = (dir, depth) => {
    if (depth > MAX_DEPTH || visited >= MAX_DIRS) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (e.name.startsWith('.') || SKIP.has(e.name)) continue;
      visited += 1;
      const full = path.join(dir, e.name);
      if (e.name === 'target' || e.name === 'build') { checkBuildDir(full, e.name); continue; }
      walk(full, depth + 1);
    }
  };
  walk(root, 1);
  return out.sort();
}

function parseCoverage(root, explicitPath) {
  // Absolutize once: the per-format parsers resolve report paths
  // against the root, and auto-discovered files are already
  // root-joined — with a relative root the join would resolve
  // twice (fixtures/x/fixtures/x/...) and auto-discovery would
  // silently find nothing (measured 2026-12-18: a relative-root
  // scan attached no coverage where the absolute root attached
  // it). The CLI resolves its root first; API callers may not.
  const absRoot = path.resolve(root);
  if (explicitPath) {
    if (Array.isArray(explicitPath)) {
      if (explicitPath.length === 0) return null;
      const maps = explicitPath.map((p) => parseCoverageInput(absRoot, p)).filter(Boolean);
      if (maps.length === 0) return null;
      if (maps.length === 1) return maps[0];
      return mergeCoverage(maps);
    }
    return parseCoverageInput(absRoot, explicitPath);
  }
  const autoFiles = [...new Set([
    path.join(absRoot, 'coverage.xml'),
    path.join(absRoot, 'coverage', 'coverage.xml'),
    path.join(absRoot, 'lcov.info'),
    path.join(absRoot, 'coverage', 'lcov.info'),
    path.join(absRoot, 'jacoco.xml'),
    path.join(absRoot, 'target', 'site', 'jacoco', 'jacoco.xml'),
    path.join(absRoot, 'build', 'reports', 'jacoco', 'test', 'jacocoTestReport.xml'),
    path.join(absRoot, 'build', 'reports', 'kover', 'report.xml'),
    path.join(absRoot, 'target', 'site', 'kover', 'report.xml'),
    // A report copied to the root under its generic name: the
    // parsers sniff the content, so a non-coverage report.xml
    // parses to nothing and is ignored.
    path.join(absRoot, 'report.xml'),
    ...findModuleCoverageFiles(absRoot),
  ])].filter((f) => fs.existsSync(f));
  const maps = autoFiles.map((f) => parseSingleCoverageFile(absRoot, f)).filter(Boolean);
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
 * report's own per-function record (lcov `FN:` / `FNDA:`, Cobertura
 * `<method>`, or JaCoCo `<method>`), matched by (name, definition
 * line). When the line does not match exactly, a record is still
 * accepted when its line falls inside the definition's range (or
 * just above it, where a decorator sits) — some producers number
 * the first body line instead of the definition line, and JaCoCo
 * numbers the first bytecode line, which for a wrapped signature is
 * a body line. Same-name records (Java overloads) are told apart
 * by that range — overload ranges are disjoint — and, when the
 * definition's arity and the records' descriptor arities are both
 * known, by arity. Several records left in range after that is
 * ambiguous identity, never a guess: null, and callers fall back
 * to the body-line check.
 *
 * Line-less records (Kover methods, which carry no `line`
 * attribute) match by elimination instead: when no lined record
 * names this function in range, a line-less record is accepted
 * only when it is the file's sole line-less record for this
 * identity. The optional `hints` carry the JVM identity a
 * source name alone cannot express (batch 129): acceptable
 * arities and descriptor parameter shapes (a Kotlin suspend
 * function's descriptor adds a Continuation parameter, an
 * extension's adds the receiver, and Kover merges a member
 * function's `$default` synthetic into a record whose
 * descriptor leads with the enclosing class), the enclosing
 * class, module-mangled internal names, and local-function
 * host names. Hints only ever narrow a candidate set that
 * contains a matching member — they never create a match and
 * never exclude a sole candidate — so same-arity overloads
 * and same-named members of two classes separate by
 * descriptor shape and class when the report carries them,
 * and stay ambiguous (body-line fallback) when it does not.
 * A lined record in range always wins over a line-less one (a
 * merged JaCoCo + Kover pair describes the same methods
 * twice; the lined identity is the precise one).
 * Returns { hits, line, source } or null
 * when the file has no coverage data or no record names this
 * function.
 */
function coverageForFunction(coverage, file, name, startLine, endLine, arity, hints) {
  if (!coverage) return null;
  const entry = coverage.get(path.resolve(file));
  if (!entry || !entry.functions) return null;
  const h = hints || {};
  // JVM identity beyond the source name (batch 129, measured on
  // real Kover + JaCoCo reports from compiled Kotlin): an
  // internal member's record carries the module-mangled name
  // (`internalOne$probe_a` — a `$` suffix with no further `$`,
  // never the `$default` synthetic), and a local function's
  // record is `<host>$<name>`. Both are opt-in hints: Java has
  // no mangling, so a Java `foo$bar` method must never match
  // `foo`.
  const nameOk = (rec) => {
    if (rec.name === name) return true;
    if (h.names && h.names.includes(rec.name)) return true;
    if (h.hostName && rec.name === `${h.hostName}$${name}`) return true;
    if (h.mangled && rec.name.startsWith(`${name}$`)) {
      const suffix = rec.name.slice(name.length + 1);
      if (suffix && !suffix.includes('$') && suffix !== 'default') return true;
    }
    return false;
  };
  const arities = h.arities && h.arities.length
    ? h.arities
    : (arity === undefined || arity === null ? null : [arity]);
  const arityOk = (rec) => !arities || rec.arity === undefined || arities.includes(rec.arity);
  // Descriptor parameter shapes: the record's descriptor
  // parameter list, normalized, must equal one expected shape.
  // Shapes only ever NARROW a candidate set that has a
  // shape-matching member — a sole candidate is never excluded
  // by a shape, so a shape the type erasure makes wrong (a
  // typealias, a generic Array) costs the narrowing, never the
  // match.
  const shapeOk = (rec) => {
    if (!h.paramShapes || !h.paramShapes.length || !rec.desc) return false;
    const params = normalizedDescriptorParams(rec.desc);
    if (!params) return false;
    return h.paramShapes.some((shape) => shape.length === params.length
      && shape.every((t, i) => t === params[i]));
  };
  const classOk = (rec) => {
    if (!h.className || !rec.className) return false;
    const simple = rec.className.split('/').pop();
    return simple === h.className || simple.endsWith(`$${h.className}`);
  };
  // Narrowing tiers: descriptor shape, then arity, then
  // class. Shape and class tiers apply only when they keep at
  // least one candidate — a shape the type erasure makes
  // wrong costs the narrowing, never the match. The arity
  // tier is lenient for lined candidates (the line range is
  // the primary identity there) but strict for line-less
  // ones: with no line to rescue it, a sole line-less record
  // of the wrong arity is a different overload, not this
  // function (the pre-batch-129 line-less rule).
  const narrow = (candidates, arityStrict) => {
    let out = candidates;
    if (h.paramShapes && h.paramShapes.length) {
      const shaped = out.filter(shapeOk);
      if (shaped.length > 0) out = shaped;
    }
    if (arities) {
      const byArity = out.filter(arityOk);
      if (arityStrict || byArity.length > 0) out = byArity;
    }
    if (h.className) {
      const byClass = out.filter(classOk);
      if (byClass.length > 0) out = byClass;
    }
    return out;
  };
  const exact = entry.functions.get(`${startLine}:${name}`);
  if (exact && arityOk(exact)) {
    return { hits: exact.hits, line: exact.line, source: entry.source || null };
  }
  let candidates = [];
  for (const rec of entry.functions.values()) {
    if (!nameOk(rec)) continue;
    if (rec.line === null || rec.line === undefined) continue;
    if (rec.line >= startLine - 2 && rec.line <= endLine) candidates.push(rec);
  }
  candidates = narrow(candidates, false);
  if (candidates.length === 1) {
    return { hits: candidates[0].hits, line: candidates[0].line, source: entry.source || null };
  }
  if (candidates.length > 1) return null;
  // No lined record in range: a line-less record (Kover) matches
  // only as the file's sole record for this identity — name
  // (with its JVM variants), arity/shape, and class tiers
  // applied the same way.
  let lineLess = [];
  for (const rec of entry.functions.values()) {
    if (!nameOk(rec)) continue;
    if (rec.line !== null && rec.line !== undefined) continue;
    lineLess.push(rec);
  }
  lineLess = narrow(lineLess, true);
  if (lineLess.length === 1) {
    return { hits: lineLess[0].hits, line: lineLess[0].line, source: entry.source || null };
  }
  return null;
}

/**
 * Coverage identity for one Kotlin property: its getter/setter
 * records (`getX` / `setX`, `isX` for a Boolean `isX` property,
 * each possibly module-mangled for an internal property).
 * A property's execution lives on its accessors, not on a
 * record under the property's own name, so the field body-line
 * check alone cannot see a one-line custom getter run — the
 * measured false SAFE this closes (batch 129). The aggregate
 * is one-way like every coverage signal: any accessor record
 * with hits proves the property was touched; accessor records
 * all at 0 hits prove none of them ran. Records are narrowed
 * by class when a class hint matches any of them, else by
 * lined records inside the property's range, else line-less
 * records — the same fail-open ladder as coverageForFunction.
 * Returns { hits, source } or null when no accessor record
 * names this property.
 */
function coverageForProperty(coverage, file, accessorNames, startLine, endLine, hints) {
  if (!coverage || !accessorNames || accessorNames.length === 0) return null;
  const entry = coverage.get(path.resolve(file));
  if (!entry || !entry.functions) return null;
  const h = hints || {};
  const nameOk = (rec) => accessorNames.some((n) => {
    if (rec.name === n) return true;
    if (h.mangled && rec.name.startsWith(`${n}$`)) {
      const suffix = rec.name.slice(n.length + 1);
      return Boolean(suffix) && !suffix.includes('$') && suffix !== 'default';
    }
    return false;
  });
  // Getter arity 0, setter arity 1; an extension property's
  // accessors take the receiver first (+1). Anything else
  // under an accessor name is a different member.
  const arityOk = (rec) => rec.arity === undefined || rec.arity <= 2;
  let records = [...entry.functions.values()].filter((rec) => nameOk(rec) && arityOk(rec));
  if (records.length === 0) return null;
  if (h.className) {
    const byClass = records.filter((rec) => {
      if (!rec.className) return false;
      const simple = rec.className.split('/').pop();
      return simple === h.className || simple.endsWith(`$${h.className}`);
    });
    if (byClass.length > 0) records = byClass;
  }
  const linedInRange = records.filter((rec) => rec.line !== null && rec.line !== undefined
    && rec.line >= startLine - 2 && rec.line <= endLine);
  if (linedInRange.length > 0) {
    records = linedInRange;
  } else {
    const lineLess = records.filter((rec) => rec.line === null || rec.line === undefined);
    if (lineLess.length > 0) records = lineLess;
    else return null; // only lined records outside the range: another property's accessors
  }
  const hits = records.some((rec) => rec.hits > 0) ? 1 : 0;
  return { hits, source: entry.source || null };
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
function coverageCorroboratesDead(coverage, file, name, startLine, endLine, arity, hints) {
  if (!coverage) return false;
  const entry = coverage.get(path.resolve(file));
  if (!entry) return false;
  // A Kotlin property's execution lives on its accessor
  // records; when they exist they are authoritative the same
  // way a function record is (batch 129).
  if (hints && hints.propertyNames) {
    const propCov = coverageForProperty(coverage, file, hints.propertyNames, startLine, endLine, hints);
    if (propCov) return propCov.hits === 0;
  }
  const fnCov = coverageForFunction(coverage, file, name, startLine, endLine, arity, hints);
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

module.exports = { parseCoverageXml, parseJacocoXml, parseLcov, parseCoverage, mergeCoverage, findModuleCoverageFiles, coverageForSymbol, coverageForSymbolBody, coverageForFunction, coverageForProperty, coverageCorroboratesDead };
