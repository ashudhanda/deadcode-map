'use strict';

/**
 * Import graph + symbol usage + string-reference pass.
 *
 * This is the part that must be right: flat name-matching is the Vulture
 * mistake. A symbol is used only when a real import, call, reference, or
 * string mention reaches it.
 */

const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
const { parseJsTs } = require('./parse-js');
const { parsePy } = require('./parse-py');
const { parseJava } = require('./parse-java');
const { parseKotlin } = require('./parse-kotlin');
const { parseSvelte } = require('./parse-svelte');
const { parseGjs } = require('./parse-gjs');
const { parseVue } = require('./parse-vue');
const { parseMdx } = require('./parse-mdx');
const { toPosix } = require('./discover');

const JS_EXTS = ['.js', '.jsx', '.ts', '.tsx', '.mts', '.cts', '.mjs', '.cjs'];
// `.pyi` is a Python source file too (batch 75): a type stub is
// syntactically valid Python (PEP 561) and the only source a compiled
// extension module ships, so it is parsed, string-indexed and resolved
// exactly like `.py` — but always AFTER `.py`: the `.py` file is the
// runtime module, the stub is the fallback when no runtime source
// exists (resolving to the stub first would re-grade every repo that
// ships stubs next to source for no accuracy gain).
const PY_EXTS = ['.py', '.pyi'];
const JAVA_EXTS = ['.java'];
// Kotlin sources (batch 126): `.kt` files and standalone `.kts`
// scripts. Gradle build scripts (`*.gradle.kts`) never reach the
// graph — discover.js excludes them from code files; they are read
// as build configuration instead. JVM import resolution does not
// create file edges (Java precedent), so Kotlin files resolve no
// extensionless specifiers; cross-file JVM credit flows through
// the package-aware call channel below.
const KOTLIN_EXTS = ['.kt', '.kts'];
// A `.gjs` / `.gts` file is a parsed code file too (batch 71): its
// salvaged imports are real edges, and its strings are indexed like
// a JS file's. It is NOT in JS_EXTS: import resolution never appends
// `.gjs` to an extensionless specifier from a `.js` file's
// perspective — the extension candidates in resolveFromBase below
// list it explicitly, after the plain JS/TS ones (a same-stem `.js`
// file wins, the flat-wins rule from batch 69).
const GJS_EXTS = ['.gjs', '.gts'];
// A `.svelte` file is a parsed code file too (batch 64): its script
// strings are indexed like a JS file's, and an unparseable one falls
// back to raw text like any other code file. It is NOT in JS_EXTS:
// import resolution never appends `.svelte` to an extensionless
// specifier (Svelte imports name the file), and the parse dispatch
// below branches on it explicitly.
// A `.vue` file is a parsed code file too (batch 116): its script
// imports are real edges and its template tags/expressions are
// references (see parse-vue.js). It is NOT in JS_EXTS: import
// resolution appends `.vue` only through the explicit candidate
// list in resolveFromBase, after the plain JS/TS ones (a
// same-stem `.ts` file wins, the flat-wins rule from batch 69).
// An `.mdx` file is a parsed code file too (batch 119): its ESM
// imports are real edges and its JSX tags/expressions are
// references (see parse-mdx.js). It is NOT in JS_EXTS: import
// resolution appends `.mdx` only through the explicit candidate
// list in resolveFromBase, after the plain JS/TS ones.
const isParsedCodeExt = (ext) => JS_EXTS.includes(ext) || PY_EXTS.includes(ext) || JAVA_EXTS.includes(ext) || KOTLIN_EXTS.includes(ext) || ext === '.svelte' || ext === '.vue' || ext === '.mdx' || GJS_EXTS.includes(ext);

const WORD_CHAR = 'A-Za-z0-9_';
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Boundary-aware regex for a name that may start with a non-word char
 * (a scoped dependency: @scope/pkg). Plain \b fails before '@', so a
 * scoped name could never match at all. For names that start and end
 * with a word char this builds exactly \b...\b, so symbol matching is
 * unchanged. The leading boundary may consume one char; callers that
 * need exact positions must account for m[0].length - name.length.
 */
function mentionRegExp(name, flags) {
  const esc = escapeRegExp(name);
  const start = new RegExp(`^[${WORD_CHAR}]`).test(name) ? '\\b' : `(?:^|[^${WORD_CHAR}])`;
  const end = new RegExp(`[${WORD_CHAR}]$`).test(name) ? '\\b' : `(?![${WORD_CHAR}])`;
  return new RegExp(start + esc + end, flags);
}

/**
 * Boundary-aware regex for a DEPENDENCY name: like mentionRegExp,
 * except `-` counts as a name character. Plain `\b` fires at hyphen
 * boundaries, so the symbol regex matched `left-pad` inside
 * `left-pad-x` — a script naming a different package, or a config
 * value naming `left-pad-x`, kept `left-pad` alive (batch 27).
 * A dep name continues over letters, digits, `_` and `-`; anything
 * else (`/`, `.`, `@`, whitespace, quotes) ends it, so a subpath
 * (`left-pad/x`) or a versioned token (`left-pad@1.0.0`) still
 * counts as a use. Lookbehind/lookahead (Node 18+) keep the match
 * exactly the name, so the position math in codeLikeStringMention
 * needs no adjustment for it.
 */
function depMentionRegExp(dep, flags) {
  const esc = escapeRegExp(dep);
  return new RegExp(`(?<![A-Za-z0-9_-])${esc}(?![A-Za-z0-9_-])`, flags);
}

// Platform-variant modules (Metro / Expo): an import of './Button'
// loads Button.ios.js on iOS, Button.android.js on Android,
// Button.native.js on either native platform and Button.web.js on
// web, falling back to Button.js. The variant is never named by an
// import, so without variant edges it grades file SAFE while the
// base name is imported (measured 2026-12-30, guava bench run).
const PLATFORM_SEGMENTS = ['native', 'ios', 'android', 'web', 'windows', 'macos'];

function resolveFromBase(base, existingFiles) {
  const candidates = [];
  if (path.extname(base)) candidates.push(base);
  // TypeScript ESM style: source files import `./x.js` but the file on
  // disk is `x.ts` (tsc rewrites the extension at build time). Without
  // this, every `.js`-suffixed import in a TS repo missed its edge and
  // the target's exports looked dead (umami's seed scripts, date-fns).
  if (base.endsWith('.js')) {
    for (const ext of ['.ts', '.tsx', '.d.ts', '.mts', '.cts']) candidates.push(base.slice(0, -3) + ext);
  }
  // Same rewrite for the explicit-module extensions (batch 90):
  // `./x.mjs` is x.mts on disk, `./x.cjs` is x.cts.
  if (base.endsWith('.mjs')) candidates.push(base.slice(0, -4) + '.mts');
  if (base.endsWith('.cjs')) candidates.push(base.slice(0, -4) + '.cts');
  // Same rewrite for JSX: `./Button.jsx` is Button.tsx on disk. The
  // literal .jsx candidate above still wins when both files exist.
  if (base.endsWith('.jsx')) candidates.push(base.slice(0, -4) + '.tsx');
  for (const ext of [...JS_EXTS, ...GJS_EXTS, '.vue', '.mdx', ...PY_EXTS]) candidates.push(base + ext);
  // A platform variant with no base file still resolves the import:
  // './Button' with only Button.android.tsx on disk is that file.
  for (const seg of PLATFORM_SEGMENTS) {
    for (const ext of JS_EXTS) candidates.push(`${base}.${seg}${ext}`);
  }
  for (const ext of [...JS_EXTS, ...GJS_EXTS, '.vue', '.mdx', ...PY_EXTS]) candidates.push(path.join(base, 'index' + ext));
  for (const seg of PLATFORM_SEGMENTS) {
    for (const ext of JS_EXTS) candidates.push(path.join(base, `index.${seg}${ext}`));
  }
  candidates.push(path.join(base, '__init__.py'));
  candidates.push(path.join(base, '__init__.pyi'));
  for (const c of candidates) if (existingFiles.has(c)) return c;
  return null;
}

function resolveRelative(fromFile, source, existingFiles) {
  if (!source.startsWith('.')) return null;
  return resolveFromBase(path.resolve(path.dirname(fromFile), source), existingFiles);
}

/**
 * Parse JSON with comments (//, /* ... *\/) and trailing commas (tsconfig / jsconfig).
 */
function parseJsonc(raw) {
  let out = '';
  let inString = false;
  let quote = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 1;
      } else if (ch === quote) {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      quote = ch;
      out += ch;
    } else if (ch === '/' && next === '/') {
      while (i < raw.length && raw[i] !== '\n') i += 1;
      out += '\n';
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i += 1;
      i += 1;
    } else {
      out += ch;
    }
  }
  // Remove trailing commas before } or ].
  const cleaned = out.replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(cleaned);
}

/**
 * Load a tsconfig / jsconfig and recursively merge `extends` chains
 * (supports relative parent configs, single string or array in TS 5+, with cycle guard).
 */
function readTsConfigMerged(file, seen = new Set()) {
  const abs = path.resolve(file);
  if (seen.has(abs)) return null;
  seen.add(abs);

  let cfg;
  try {
    cfg = parseJsonc(fs.readFileSync(abs, 'utf8'));
  } catch (_) {
    return null;
  }
  if (!cfg || typeof cfg !== 'object') return null;

  const dir = path.dirname(abs);
  let baseOpts = {};
  let baseUrlDir = dir;

  const extendList = Array.isArray(cfg.extends)
    ? cfg.extends
    : (typeof cfg.extends === 'string' ? [cfg.extends] : []);

  for (const extRef of extendList) {
    if (typeof extRef !== 'string' || !extRef.startsWith('.')) continue;
    const baseCandidate = path.resolve(dir, extRef);
    const parentPath = fs.existsSync(baseCandidate) && fs.statSync(baseCandidate).isFile()
      ? baseCandidate
      : (fs.existsSync(baseCandidate + '.json') ? baseCandidate + '.json' : null);
    if (!parentPath) continue;
    const parent = readTsConfigMerged(parentPath, seen);
    if (!parent) continue;
    baseOpts = {
      ...baseOpts,
      ...parent.compilerOptions,
      paths: { ...(baseOpts.paths || {}), ...(parent.compilerOptions.paths || {}) },
    };
    if (parent.compilerOptions.baseUrl && !cfg.compilerOptions?.baseUrl) {
      baseUrlDir = parent.baseUrlDir;
    }
  }

  const ownOpts = (cfg.compilerOptions && typeof cfg.compilerOptions === 'object') ? cfg.compilerOptions : {};
  const mergedOpts = {
    ...baseOpts,
    ...ownOpts,
    paths: { ...(baseOpts.paths || {}), ...(ownOpts.paths || {}) },
  };
  if (ownOpts.baseUrl) baseUrlDir = dir;

  return { compilerOptions: mergedOpts, baseUrlDir };
}

/**
 * tsconfig / jsconfig `paths` aliases (`@/*` -> `./src/*`), the
 * standard Next.js / Vite / monorepo import style. Without this, every
 * `@/lib/...` import missed its edge and the target's exports looked
 * dead (umami: most of its 196 SAFE findings were `@/` imports).
 *
 * `extends` chains are followed (relative parent configs), and JSONC
 * (comments, trailing commas) is accepted, so a base config holding
 * the paths works too.
 */
function loadTsAliases(discovery) {
  const out = [];
  for (const f of discovery.textFiles || []) {
    const base = path.basename(f);
    if (base !== 'tsconfig.json' && base !== 'jsconfig.json') continue;
    const resolved = readTsConfigMerged(f);
    if (!resolved) continue;
    const opts = resolved.compilerOptions || {};
    if (!opts.paths || typeof opts.paths !== 'object') continue;
    const dir = path.dirname(f);
    const baseUrl = opts.baseUrl ? path.resolve(resolved.baseUrlDir, opts.baseUrl) : dir;
    const paths = [];
    for (const [pattern, targets] of Object.entries(opts.paths)) {
      if (!Array.isArray(targets)) continue;
      const star = pattern.indexOf('*');
      paths.push({
        prefix: star < 0 ? pattern : pattern.slice(0, star),
        suffix: star < 0 ? '' : pattern.slice(star + 1),
        hasStar: star >= 0,
        targets: targets.filter((t) => typeof t === 'string'),
      });
    }
    if (paths.length) out.push({ dir, baseUrl, paths });
  }
  return out;
}

function resolveAlias(fromFile, source, aliases, existingFiles) {
  // Nearest config to the importing file wins: monorepo packages can
  // each have their own tsconfig with their own paths.
  let best = null;
  for (const a of aliases) {
    if (fromFile === a.dir || fromFile.startsWith(a.dir + path.sep)) {
      if (!best || a.dir.length > best.dir.length) best = a;
    }
  }
  if (!best) return null;
  for (const p of best.paths) {
    let rest = null;
    if (p.hasStar) {
      if (!source.startsWith(p.prefix) || !source.endsWith(p.suffix)) continue;
      rest = source.slice(p.prefix.length, source.length - p.suffix.length);
    } else if (source === p.prefix) {
      rest = '';
    } else continue;
    for (const t of p.targets) {
      const mapped = p.hasStar ? t.replace('*', rest) : t;
      const target = resolveFromBase(path.resolve(best.baseUrl, mapped), existingFiles);
      if (target) return target;
    }
  }
  return null;
}

/** A Python module path without an extension: try `<path>.py`, then `<path>/__init__.py` — then the `.pyi` stub forms, in the same `.py`-first order as resolvePyModule (batch 75). Without the stub candidates, a relative re-export from a stub-only package (`from ._ext import Foo` in `mylib/__init__.py` — the pydantic-core shape) never resolves, even though the absolute import from outside the package does. */
function pyModuleFile(dir, existingFiles) {
  for (const cand of [dir + '.py', path.join(dir, '__init__.py'), dir + '.pyi', path.join(dir, '__init__.pyi')]) {
    if (existingFiles.has(cand)) return cand;
  }
  return null;
}

/**
 * Python relative import: `from . import x`, `from ..utils import y`.
 *
 * Returns a list of { target, names } edges — one per module the import
 * actually binds — because `from . import a, b` imports two separate
 * modules, and `from .pkg import sub` may bind the submodule pkg/sub
 * rather than an attribute of pkg.
 *
 * `level` is the leading-dot count (1 = current package, 2 = parent, ...).
 * A name that the target package defines itself is an attribute of that
 * package, not a submodule — so it gets an edge to the package, never a
 * spurious edge to a same-named file.
 */
function resolvePyRelative(fromFile, source, names, level, existingFiles, files) {
  let base = path.dirname(fromFile);
  for (let i = 1; i < level; i++) base = path.dirname(base); // level 1 = current directory
  const defines = (file, name) => {
    const info = files.get(file);
    return Boolean(info && info.parsed && info.parsed.definitions.some((d) => d.name === name));
  };
  const byTarget = new Map(); // target -> merged names
  const addEdge = (target, edgeNames) => {
    if (!target) return;
    if (!byTarget.has(target)) byTarget.set(target, []);
    for (const n of edgeNames) {
      if (!byTarget.get(target).some((x) => x.imported === n.imported && x.local === n.local)) byTarget.get(target).push(n);
    }
  };
  if (source) {
    const modPath = path.join(base, ...source.split('.'));
    const modFile = pyModuleFile(modPath, existingFiles);
    if (modFile) {
      addEdge(modFile, names);
      for (const n of names || []) {
        if (n.imported === '*') continue;
        if (defines(modFile, n.imported)) continue;
        addEdge(pyModuleFile(path.join(modPath, n.imported), existingFiles), [n]);
      }
    }
  } else {
    // `from . import a, b` — each name is a module in the base directory.
    const init = path.join(base, '__init__.py');
    for (const n of names || []) {
      if (n.imported === '*') {
        if (existingFiles.has(init)) addEdge(init, [n]);
        continue;
      }
      if (existingFiles.has(init) && defines(init, n.imported)) { addEdge(init, [n]); continue; }
      const sub = pyModuleFile(path.join(base, n.imported), existingFiles);
      if (sub) addEdge(sub, [n]);
      else if (existingFiles.has(init)) addEdge(init, [n]);
    }
  }
  return [...byTarget.entries()].map(([target, edgeNames]) => ({ target, names: edgeNames }));
}

/**
 * Python bare import: `from utils import x` in the same directory, from
 * a package boundary, or at the root.
 *
 * A bare module name resolves against three kinds of import root, in
 * order: the importing file's own directory (a sibling module), each
 * ancestor package-boundary directory nearest first (a nested package's
 * absolute import — `from app.util import x` inside packages/plain-lib/
 * resolves from packages/plain-lib/, not only from the scan root), and
 * the scan root itself. The boundary walk never climbs above the scan
 * root, and nearest wins, so a sibling package's same-named module never
 * shadows the importer's own package. A directory is a package boundary
 * when it holds a package.json, a named pyproject.toml / setup.py /
 * setup.cfg, or a Django manage.py (see discover.js manifestDirs).
 *
 * Each directory is also tried as a `src/`-layout root
 * (`<dir>/src/<parts>`), after its flat form and before the next
 * directory, so `from flask import x` in a repo whose package lives at
 * `<manifestDir>/src/flask/` resolves. Flat always wins over `src/`
 * within one directory, and the nearest directory wins overall — a
 * repo with both a flat package and a `src/` package of the same
 * top-level name resolves to the flat one, and a farther manifest's
 * flat package never shadows the nearest manifest's `src/` package.
 *
 * A package may also declare its own package dir in its config
 * (batch 67): maturin `python-source`, setuptools `packages.find
 * where` / `package-dir`, hatch `packages`, poetry `packages ...
 * from`, setup.cfg `package_dir`. discover.js reads those into
 * `pyPackageDirs` (manifest dir -> [relative dirs]); each declared dir
 * is tried after the flat form and before the `src/` fallback, so
 * `from pydantic_core import x` resolves to
 * `<manifestDir>/python/pydantic_core/` in pydantic-core. Only a
 * declared dir is tried — an undeclared `python/` or `lib/` dir is
 * not an import root, so a wrong-package shadow can only come from a
 * config the project itself wrote.
 *
 * Finally, a cross-package import (batch 68): the top-level package
 * may be provided by a manifest that is not an ancestor of the
 * importing file — a sibling package in the same repo (`pydantic/`
 * importing `pydantic_core` from `pydantic-core/python/`). discover.js
 * builds that workspace-package index (`pyWorkspacePackages`, top
 * segment -> package dir) from every manifest's import roots, and it
 * is tried only after the whole ancestor walk fails, so a nearer
 * manifest's own package always wins over a sibling's.
 */
function resolvePyModule(fromFile, source, existingFiles, root, manifestDirs, pyPackageDirs, pyWorkspacePackages) {
  const parts = source.split('.');
  const dirs = [];
  const addDir = (dir) => { if (dir && !dirs.includes(dir)) dirs.push(dir); };
  addDir(path.dirname(fromFile));
  let dir = path.dirname(fromFile);
  while (dir === root || dir.startsWith(root + path.sep)) {
    if (manifestDirs && manifestDirs.has(dir)) addDir(dir);
    if (dir === root) break;
    dir = path.dirname(dir);
  }
  addDir(root);
  for (const d of dirs) {
    // Flat layout first, then the package dirs this package's own
    // config declares, then the src/ fallback (batch 58).
    const bases = [path.join(d, ...parts)];
    for (const r of (pyPackageDirs && pyPackageDirs.get(d)) || []) {
      if (r !== 'src') bases.push(path.join(d, r, ...parts));
    }
    bases.push(path.join(d, 'src', ...parts));
    for (const base of bases) {
      for (const cand of [base + '.py', path.join(base, '__init__.py'), base + '.pyi', path.join(base, '__init__.pyi')]) {
        if (existingFiles.has(cand)) return cand;
      }
    }
  }
  // Cross-package import (batch 68): the top-level package is provided
  // by a manifest that is not an ancestor of the importing file. The
  // index maps the top segment to its package dir, so the rest of the
  // dotted path resolves under it exactly like a flat package.
  if (pyWorkspacePackages && pyWorkspacePackages.has(parts[0])) {
    const base = path.join(pyWorkspacePackages.get(parts[0]), ...parts.slice(1));
    for (const cand of [base + '.py', path.join(base, '__init__.py'), base + '.pyi', path.join(base, '__init__.pyi')]) {
      if (existingFiles.has(cand)) return cand;
    }
  }
  return null;
}

/**
 * Workspace package self-references (FP-8): a monorepo's own packages
 * are imported by name from inside the repo (`import { createApp } from
 * 'vue'` in vuejs-core, `@vue/shared` from a sibling package,
 * `dts-built-test/src/index` as a workspace subpath). The name resolves
 * to the package's own source, not to an npm install: the package
 * directory's src/index (preferred — dist/ is build output and is
 * skipped from scans) or the manifest's main / module / types entry
 * when no src/index exists. Longest name wins, so `@vue` never shadows
 * `@vue/shared`. A name with no in-repo source returns null and falls
 * through to the alias / external-dependency handling below.
 */
function loadWorkspacePackages(discovery, existingFiles) {
  const byName = new Map(); // package name -> { dir, sourceEntry }
  for (const f of discovery.textFiles || []) {
    if (path.basename(f) !== 'package.json') continue;
    let manifest;
    try { manifest = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { continue; }
    if (!manifest || typeof manifest.name !== 'string' || !manifest.name) continue;
    if (byName.has(manifest.name)) continue; // first manifest wins; duplicates are a repo error
    const dir = path.dirname(f);
    let sourceEntry = null;
    for (const ext of ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs']) {
      const cand = path.join(dir, 'src', 'index' + ext);
      if (existingFiles.has(cand)) { sourceEntry = cand; break; }
    }
    if (!sourceEntry) {
      const entries = [];
      const collect = (v) => {
        if (typeof v === 'string') entries.push(v);
        else if (v && typeof v === 'object') Object.values(v).forEach(collect);
      };
      collect(manifest.main); collect(manifest.module); collect(manifest.types); collect(manifest.typings);
      collect(manifest.exports);
      for (const e of entries) {
        const resolved = resolveFromBase(path.resolve(dir, e), existingFiles);
        if (resolved) { sourceEntry = resolved; break; }
      }
    }
    if (!sourceEntry) {
      for (const ext of ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs']) {
        const cand = path.join(dir, 'index' + ext);
        if (existingFiles.has(cand)) { sourceEntry = cand; break; }
      }
    }
    byName.set(manifest.name, { dir, sourceEntry, exports: manifest.exports });
  }
  return [...byName.entries()].sort((a, b) => b[0].length - a[0].length); // longest name first
}

/**
 * Does a package.json `exports` map cover the subpath `rest` (the part
 * after `<name>/` in a `<name>/<rest>` import)? A subpath key is `./` +
 * rest, matched exactly or through a `*` wildcard pattern
 * (`./*`, `./features/*`); condition names (`import`, `node`, `default`)
 * are not subpaths, but a subpath map nested under a condition object
 * still counts — Node lets conditions wrap subpath maps. A string or
 * array `exports` value names no subpath, so it covers nothing. The
 * check is key-only: the values point at the build output (`dist/`),
 * which is skipped from scans and absent in a fresh checkout, so the
 * authoring source under `src/` is the resolvable target, never the
 * value itself.
 */
function exportsMapCoversSubpath(exportsMap, rest) {
  const keys = [];
  const collect = (v) => {
    if (!v || typeof v !== 'object') return;
    for (const [k, val] of Object.entries(v)) {
      if (k.startsWith('./')) keys.push(k);
      else if (val && typeof val === 'object') collect(val);
    }
  };
  collect(exportsMap);
  const key = './' + rest;
  for (const pattern of keys) {
    if (pattern === key) return true;
    const star = pattern.indexOf('*');
    if (star < 0) continue;
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (key.startsWith(prefix) && key.endsWith(suffix) && key.length >= prefix.length + suffix.length) return true;
  }
  return false;
}

function resolveWorkspaceSelfRef(source, workspacePackages, existingFiles) {
  for (const [name, pkg] of workspacePackages) {
    if (source === name) return pkg.sourceEntry;
    if (source.startsWith(name + '/')) {
      const rest = source.slice(name.length + 1);
      const flat = resolveFromBase(path.join(pkg.dir, rest), existingFiles);
      if (flat) return flat;
      // No file at `<pkg>/<rest>`: a package whose `exports` map
      // covers this subpath publishes it from the build output
      // (`./dist/<rest>`), so the authoring source is `<pkg>/src/<rest>`
      // (batch 69 — v2 Ember addons and plain libraries both author in
      // src/ and build to dist/). Flat wins over src/, so a package
      // that ships a flat file is never re-routed; a package with no
      // `exports` map at all gets no src/ fallback — the map is the
      // authority that the subpath is public, not a directory guess.
      // dist/ itself stays unresolvable by design (SKIP_DIRS, and it
      // is absent in a fresh checkout).
      if (exportsMapCoversSubpath(pkg.exports, rest)) {
        return resolveFromBase(path.join(pkg.dir, 'src', rest), existingFiles);
      }
      return null;
    }
  }
  return null;
}

/**
 * Subpath imports (`#name`, package.json `imports`): collect the
 * target paths a `#` specifier maps to under one manifest's `imports`
 * map, in the order they should be tried. Node semantics: an exact
 * key wins over wildcard patterns; a value may be a string, an array
 * of fallbacks, or a conditional object ({"node": ..., "default": ...})
 * — conditions are runtime facts the scanner cannot know, so every
 * string value is tried in order and the first one that exists on
 * disk wins. A wildcard key ("#utils/*") substitutes the matched
 * part into the target pattern; a target with no `*` under a
 * wildcard key is invalid per Node and is skipped, as is a `*`
 * target under an exact key.
 */
function collectSubpathTargets(imports, source) {
  if (!imports || typeof imports !== 'object') return [];
  const out = [];
  const pushValue = (v, allowStar) => {
    if (typeof v === 'string') {
      if (!allowStar && v.includes('*')) return;
      out.push(v);
    } else if (Array.isArray(v)) {
      v.forEach((x) => pushValue(x, allowStar));
    } else if (v && typeof v === 'object') {
      Object.values(v).forEach((x) => pushValue(x, allowStar));
    }
  };
  if (Object.prototype.hasOwnProperty.call(imports, source)) {
    pushValue(imports[source], false);
    return out;
  }
  for (const [pattern, value] of Object.entries(imports)) {
    const star = pattern.indexOf('*');
    if (star < 0) continue;
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (!source.startsWith(prefix) || !source.endsWith(suffix)) continue;
    const rest = source.slice(prefix.length, source.length - suffix.length);
    const pushPattern = (v) => {
      if (typeof v === 'string') {
        if (!v.includes('*')) return;
        out.push(v.replace('*', rest));
      } else if (Array.isArray(v)) {
        v.forEach(pushPattern);
      } else if (v && typeof v === 'object') {
        Object.values(v).forEach(pushPattern);
      }
    };
    pushPattern(value);
  }
  return out;
}

/**
 * Resolve a `#` specifier through the nearest package.json `imports`
 * map — the manifest closest to the importing file wins, so a nested
 * package's map shadows the root's (same nearest-wins rule as the
 * tsconfig `paths` aliases in resolveAlias). A specifier with no
 * matching key, or whose targets name no file on disk, returns null.
 */
function resolveSubpathImport(fromFile, source, subpathImports, existingFiles) {
  if (!source.startsWith('#')) return null;
  let best = null;
  for (const m of subpathImports || []) {
    if (fromFile === m.dir || fromFile.startsWith(m.dir + path.sep)) {
      if (!best || m.dir.length > best.dir.length) best = m;
    }
  }
  if (!best) return null;
  for (const t of collectSubpathTargets(best.imports, source)) {
    const target = resolveFromBase(path.resolve(best.dir, t), existingFiles);
    if (target) return target;
  }
  return null;
}

function analyze(root, discovery, opts) {
  const options = opts || {};
  const parsers = options.parsers || {};
  const parseJsFn = parsers.parseJsTs || parseJsTs;
  const parsePyFn = parsers.parsePy || parsePy;
  const parseJavaFn = parsers.parseJava || parseJava;
  const parseKotlinFn = parsers.parseKotlin || parseKotlin;
  const parseSvelteFn = parsers.parseSvelte || parseSvelte;
  const parseGjsFn = parsers.parseGjs || parseGjs;
  const parseVueFn = parsers.parseVue || parseVue;
  const parseMdxFn = parsers.parseMdx || parseMdx;
  const preparsed = options.preparsed || null; // optional Map<absPath, { parsed, src, parseError }>

  const existingFiles = new Set(discovery.codeFiles);
  const tsAliases = loadTsAliases(discovery);
  const workspacePackages = loadWorkspacePackages(discovery, existingFiles);
  const files = new Map(); // abs -> { rel, language, parsed, src, size }

  for (const f of discovery.codeFiles) {
    const ext = path.extname(f).toLowerCase();
    const pre = preparsed ? preparsed.get(f) : null;
    if (pre) {
      files.set(f, {
        rel: toPosix(path.relative(root, f)),
        language: pre.parsed ? pre.parsed.language : (ext === '.py' ? 'py' : ext === '.java' ? 'java' : KOTLIN_EXTS.includes(ext) ? 'kotlin' : 'js'),
        parsed: pre.parsed,
        src: pre.src,
        size: pre.src.length,
        ext,
        parseError: pre.parseError || (pre.parsed ? (pre.parsed.hasErrors ? 'parse errors' : null) : 'parse failed'),
      });
      continue;
    }

    let src;
    try { src = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
    let parsed;
    try {
      // A file whose parse contains ERROR / MISSING nodes is treated as
      // unparsed (parse-java.js sets hasErrors and returns no
      // definitions): its own findings are skipped, but its string
      // literals still protect the same names elsewhere.
      parsed = ext === '.svelte' ? parseSvelteFn(f, src) : ext === '.vue' ? parseVueFn(f, src) : ext === '.mdx' ? parseMdxFn(f, src) : GJS_EXTS.includes(ext) ? parseGjsFn(f, src) : JS_EXTS.includes(ext) ? parseJsFn(f, src, ext) : JAVA_EXTS.includes(ext) ? parseJavaFn(f, src) : KOTLIN_EXTS.includes(ext) ? parseKotlinFn(f, src) : parsePyFn(f, src);
    } catch (e) {
      // A parse failure must never kill the whole run; the file is skipped
      // with a warning and treated as live (never flagged).
      parsed = null;
    }
    files.set(f, {
      rel: toPosix(path.relative(root, f)), language: parsed ? parsed.language : (ext === '.py' ? 'py' : ext === '.java' ? 'java' : KOTLIN_EXTS.includes(ext) ? 'kotlin' : 'js'),
      parsed, src, size: src.length, ext, parseError: parsed ? (parsed.hasErrors ? 'parse errors' : null) : 'parse failed',
    });
  }

  // Subpath-import entries (package.json `imports`, e.g. "#utils":
  // "./src/utils.js"): a target is an entry point only when its `#name`
  // is actually imported somewhere in the repo — otherwise it grades
  // normally, so a file that is only a subpath-import target nobody
  // imports is flagged instead of silently kept (Knip 6.46.0 #2408
  // shape). The check uses the parsers' own import records (static
  // imports, side-effect imports and dynamic import() alike), so a
  // name mentioned only in a comment or a string does not count. It
  // runs before the reachability BFS below, so both the graph and the
  // grader see the filtered entries. An exact `#name` match is
  // required: `#utils/helpers` does not count as an import of `#utils`.
  // A file whose own parse failed records no imports, so a target used
  // only from such a file can still be flagged — the string pass then
  // holds it at REVIEW, never SAFE.
  if (discovery.subpathEntries && discovery.subpathEntries.size > 0) {
    const usedSubpathNames = new Set();
    for (const [, info] of files) {
      if (!info.parsed) continue;
      for (const imp of info.parsed.imports || []) {
        if (typeof imp.source === 'string' && imp.source.startsWith('#')) usedSubpathNames.add(imp.source);
      }
      for (const dyn of info.parsed.dynamicImports || []) {
        if (typeof dyn === 'string' && dyn.startsWith('#')) usedSubpathNames.add(dyn);
      }
    }
    for (const [target, names] of discovery.subpathEntries) {
      if (![...names].some((n) => usedSubpathNames.has(n))) continue;
      if (!files.has(target)) continue; // not a scanned code file
      if (!discovery.entries.has(target)) {
        discovery.entries.set(target, 'package.json subpath import entry point');
      }
    }
  }

  // Kotlin entry points (batch 126): a file declaring a top-level
  // `fun main` (or an object / companion `@JvmStatic fun main`, or a
  // Spring `runApplication` main) is launched by the JVM by name, and
  // a standalone `.kts` script executes top to bottom — both are
  // entries. The signal comes from the parse (parse-kotlin.js sets
  // hasMain / isScript), not a text pattern, so a `fun main` inside a
  // comment or string registers nothing. Registered here, before the
  // reachability BFS, exactly like the subpath-import entries above.
  // Entry status keeps the file; its dead private helpers still grade
  // normally, so this cannot hide dead code inside a main file.
  for (const [f, info] of files) {
    if (!info.parsed || info.parsed.language !== 'kotlin') continue;
    if (discovery.entries.has(f)) continue;
    if (info.parsed.isScript) discovery.entries.set(f, 'Kotlin script entry point');
    else if (info.parsed.hasMain) discovery.entries.set(f, 'Kotlin main entry point');
  }

  // Framework entry markings (batch 130): a Ktor module function
  // named in application.conf is invoked by Ktor at startup, and
  // an AndroidManifest component class is instantiated by the
  // Android framework — both by name, from config discovery
  // resolved to files. Mark the definitions so the grader treats
  // them as framework entries (never findings for the module
  // function; KEEP with the manifest as evidence for the class).
  for (const [f, names] of discovery.ktorModules || []) {
    const info = files.get(f);
    if (!info || !info.parsed) continue;
    for (const d of info.parsed.definitions) {
      if (d.kind === 'method' && names.has(d.name)) d.isFrameworkEntry = true;
    }
  }
  for (const [f, names] of discovery.androidComponents || []) {
    const info = files.get(f);
    if (!info || !info.parsed) continue;
    for (const d of info.parsed.definitions) {
      if (d.kind === 'class' && names.has(d.name)) d.androidComponent = true;
    }
  }

  // Build-registered main classes (batch 138): a class a pom or
  // Gradle build names as its main class is launched by the JVM
  // by name, main method or not (a JavaFX Application subclass
  // has none). Mark the class definitions so the grader
  // suppresses their class finding like an entry-main holding
  // class; their methods still grade normally.
  for (const [f, names] of discovery.mainClasses || []) {
    const info = files.get(f);
    if (!info || !info.parsed) continue;
    for (const d of info.parsed.definitions) {
      if (d.kind === 'class' && names.has(d.name)) d.isMainClass = true;
    }
  }

  // Spring factories classes (a shipped META-INF/
  // spring.factories names them under a registration key):
  // Boot instantiates the class and calls its interface
  // methods reflectively, so the parameters of its
  // non-private methods are framework contract — the
  // environment and application passed to an
  // EnvironmentPostProcessor — never unused-parameter
  // findings. The class itself already registers
  // main-class-shaped through discovery.mainClasses.
  for (const [f, names] of discovery.springFactoriesClasses || []) {
    const info = files.get(f);
    if (!info || !info.parsed) continue;
    for (const d of info.parsed.definitions) {
      if (d.kind !== 'method' || d.local || d.isConstructor) continue;
      if (!d.className || !names.has(d.className)) continue;
      if (d.visibility === 'private') continue;
      if (!d.range) continue;
      for (const param of info.parsed.definitions) {
        if (!param.local || !param.isParameter || !param.range) continue;
        if (param.range.startIndex >= d.range.startIndex
          && param.range.endIndex <= d.range.endIndex) {
          param.frameworkParam = true;
        }
      }
    }
  }

  // GraalVM native-image classes (a shipped
  // META-INF/native-image/**/reflect-config.json names
  // them): the members a reflect entry names — private
  // included — are accessed reflectively in the native
  // binary, and the allDeclared and allPublic flags cover
  // whole member sets the same way, so those members are
  // framework-invoked, never findings, and their
  // parameters are part of the reflective signature. The
  // class itself already registers main-class-shaped
  // through discovery.mainClasses; unnamed members grade
  // normally, so a dead private method the entry does not
  // name stays SAFE.
  for (const [f, byClass] of discovery.nativeImageClasses || []) {
    const info = files.get(f);
    if (!info || !info.parsed) continue;
    for (const d of info.parsed.definitions) {
      if (d.local || !d.className) continue;
      const slot = byClass.get(d.className)
        || byClass.get(String(d.className).split('.').pop());
      if (!slot) continue;
      const isPublic = d.visibility === 'public';
      let named = false;
      if (d.kind === 'method') {
        if (d.isConstructor) {
          named = slot.methods.has('<init>')
            || slot.flags.has('allDeclaredConstructors')
            || slot.flags.has('queryAllDeclaredConstructors')
            || (isPublic && (slot.flags.has('allPublicConstructors')
              || slot.flags.has('queryAllPublicConstructors')));
        } else {
          named = slot.methods.has(d.name)
            || slot.flags.has('allDeclaredMethods')
            || slot.flags.has('queryAllDeclaredMethods')
            || (isPublic && (slot.flags.has('allPublicMethods')
              || slot.flags.has('queryAllPublicMethods')));
        }
      } else if (d.kind === 'variable') {
        named = slot.fields.has(d.name)
          || slot.flags.has('allDeclaredFields')
          || (isPublic && slot.flags.has('allPublicFields'));
      }
      if (!named) continue;
      d.isFrameworkEntry = true;
      if (d.kind !== 'method' || !d.range) continue;
      for (const param of info.parsed.definitions) {
        if (!param.local || !param.isParameter || !param.range) continue;
        if (param.range.startIndex >= d.range.startIndex
          && param.range.endIndex <= d.range.endIndex) {
          param.frameworkParam = true;
        }
      }
    }
  }

  // Test-classpath ServiceLoader providers (batch 148): a
  // services file the build copies to the test output
  // names classes the test runner instantiates by name.
  // Mark them so the grader suppresses their class
  // finding and the cascade seeds them like test code —
  // without the entry-module signal a shipped launcher
  // carries.
  for (const [f, names] of discovery.testServiceClasses || []) {
    const info = files.get(f);
    if (!info || !info.parsed) continue;
    for (const d of info.parsed.definitions) {
      if (d.kind === 'class' && names.has(d.name)) d.isTestServiceClass = true;
    }
  }

  // Servlet annotation components (batch 149): the servlet
  // container scans WEB-INF/classes and WEB-INF/lib jars for
  // @WebServlet / @WebFilter / @WebListener classes and
  // instantiates them by annotation, exactly like the
  // web.xml classes batch 147 registers — so a qualifying
  // class is a main-class entry (class finding suppressed,
  // non-private methods cascade roots, private members grade
  // normally). Measured first on
  // hidden_files/servlet-annotations-measure-2026-12-22/ (17
  // packages): every annotated component graded +3 false
  // REVIEW (the class plus the Helper cascade), 0 false
  // SAFE, in every packaging context. Registration is
  // therefore packaging-blind (a jar may land in
  // WEB-INF/lib; an embedded container without
  // @ServletComponentScan is unprovable statically — the
  // batch-142 register-regardless precedent, over-credit
  // only hides REVIEWs) and gated only on what the source
  // proves: jakarta/javax servlet.annotation provenance (a
  // same-named local annotation type, or an import from
  // another package, registers nothing), a URL mapping for
  // servlet/filter (a name-only @WebServlet is not a valid
  // registration), a concrete top-level class, not test /
  // custom-set / not-compiled code, and no proven
  // metadata-complete descriptor for the module (discovery
  // collects those from the effective web.xml and shipped
  // web fragments). Kotlin servlet classes are not read
  // here (no probe/bench evidence — recorded limit).
  {
    const SERVLET_ANNOTATIONS = new Set(['WebServlet', 'WebFilter', 'WebListener']);
    const MAPPING_ELEMENTS = {
      WebServlet: ['value', 'urlPatterns'],
      WebFilter: ['value', 'urlPatterns', 'servletNames'],
      WebListener: [],
    };
    // A mapping value counts when it names something: a
    // non-empty string, a non-empty array, or a constant
    // expression. An empty string / empty array maps
    // nothing, exactly like a missing element.
    const mappingPresent = (raw) => {
      if (raw === null || raw === undefined) return false;
      const v = String(raw).trim();
      if (!v || v === '""' || v === "''" || v === '{}') return false;
      if (v.startsWith('{')) {
        const inner = v.slice(1, v.lastIndexOf('}')).trim();
        return Boolean(inner) && inner !== '""' && inner !== "''";
      }
      return true;
    };
    // Same-package annotation types defined in the scan: a
    // bare @WebServlet resolving to one of these is the
    // project's own annotation, never the servlet one.
    const localAnnotationTypes = new Set();
    for (const [, info] of files) {
      if (!info.parsed || info.parsed.language !== 'java') continue;
      for (const d of info.parsed.definitions || []) {
        if (d.kind === 'class' && d.classKind === 'annotation_type_declaration') {
          localAnnotationTypes.add(`${info.parsed.packageName || ''}.${d.name}`);
        }
      }
    }
    const metadataDirs = discovery.metadataCompleteDirs || new Set();
    const moduleDirs = discovery.jvmModuleDirs || new Set();
    const scanRoot = discovery.root || root;
    // The module a file belongs to for the metadata gate:
    // the nearest ancestor that is a JVM module or a
    // metadata-complete directory (a no-build webapp
    // module has no build file). The gate fires only when
    // that nearest directory is the metadata-complete one —
    // a nested module with its own descriptor is scanned
    // on its own terms.
    const metadataGated = (f) => {
      let dir = path.dirname(f);
      for (;;) {
        if (metadataDirs.has(dir)) return true;
        if (moduleDirs.has(dir)) return false;
        if (dir === scanRoot || path.dirname(dir) === dir) return metadataDirs.has(scanRoot);
        dir = path.dirname(dir);
      }
    };
    const sourceRoots = discovery.sourceRoots || {};
    const testFiles = sourceRoots.testFiles || new Set();
    const customFiles = sourceRoots.customFiles || new Set();
    const notCompiledFiles = sourceRoots.notCompiled || new Map();
    for (const [f, info] of files) {
      if (!info.parsed || info.parsed.language !== 'java') continue;
      if (testFiles.has(f) || customFiles.has(f) || notCompiledFiles.has(f)) continue;
      // Test source trees the roots do not classify (a
      // no-build src/test layout) are test code all the
      // same: the container never scans them.
      if (/(^|\/)src\/(test|androidTest|testFixtures|it)\//.test(info.rel)) continue;
      if (metadataGated(f)) continue;
      const imports = info.parsed.imports || [];
      for (const d of info.parsed.definitions || []) {
        if (d.kind !== 'class' || d.classKind !== 'class_declaration') continue;
        if (!d.topLevelClass || d.abstractClass) continue;
        for (const ann of d.annotationDetails || []) {
          if (!SERVLET_ANNOTATIONS.has(ann.name)) continue;
          // Provenance: fully qualified jakarta/javax, a
          // matching single-type or wildcard import, or a
          // bare name no local annotation type claims and
          // no other package's import supplies.
          let proven = false;
          if (ann.qualified === `jakarta.servlet.annotation.${ann.name}`
            || ann.qualified === `javax.servlet.annotation.${ann.name}`) {
            proven = true;
          } else if (ann.qualified === ann.name) {
            const imported = imports.find((i) => !i.onDemand
              && typeof i.source === 'string'
              && i.source.split('.').pop() === ann.name);
            const wildcard = imports.some((i) => i.onDemand
              && (i.source === 'jakarta.servlet.annotation'
                || i.source === 'javax.servlet.annotation'));
            if (imported) {
              proven = imported.source === `jakarta.servlet.annotation.${ann.name}`
                || imported.source === `javax.servlet.annotation.${ann.name}`;
            } else if (wildcard) {
              proven = true;
            } else {
              proven = !localAnnotationTypes.has(`${info.parsed.packageName || ''}.${ann.name}`);
            }
          }
          if (!proven) continue;
          const mappingKeys = MAPPING_ELEMENTS[ann.name];
          if (mappingKeys.length
            && !mappingPresent(ann.positional)
            && !mappingKeys.some((k) => mappingPresent(ann.elements[k]))) continue;
          d.isMainClass = true;
          d.servletComponent = ann.name;
          if (!discovery.entries.has(f)) {
            discovery.entries.set(f, `@${ann.name} servlet component (container-instantiated by annotation scanning)`);
          }
          break;
        }
      }
    }
  }

  // ServiceLoader provider annotations (batch 150): the
  // @AutoService (Google Auto) and @MetaInfServices
  // (metainf-services) annotation processors generate the
  // META-INF/services/<service> file batch 148 registers
  // when it is checked in — but the generated file is build
  // output, never checked in, so a provider named only by
  // the annotation graded exactly like the no-services
  // control. Measured first on
  // hidden_files/provider-registration-2026-12-22/ (22
  // packages): every annotated provider reported 11
  // findings against the 7-finding shipped-services
  // control (+4 false REVIEW: provider class, interface,
  // Helper cascade), 0 false SAFE, Java and Kotlin alike
  // (moshi's JsonClassSymbolProcessorProvider is a real
  // Kotlin @AutoService provider). A qualifying class now
  // registers main-class-shaped (class finding suppressed,
  // non-private methods cascade roots, dead private methods
  // still SAFE), gated on what the source proves: the real
  // annotation's provenance (fully qualified, single-type,
  // wildcard or aliased import; a same-named local
  // annotation type or another package's import registers
  // nothing), a service type the class actually provides
  // (@AutoService's value is required and the processor
  // errors when the provider does not implement it, so a
  // value naming an unrelated type registers nothing —
  // the supertype chain is walked through the scan and an
  // unknown external supertype fails open, since the
  // service may be implemented above it; @MetaInfServices
  // without a value infers the implemented interfaces, so
  // it needs at least one supertype), a concrete public
  // class (a nested provider must be static — Java
  // `static`, Kotlin non-`inner` — to be instantiable by
  // name), and not test / custom-set / not-compiled code
  // (a test-root provider's generated services file lands
  // on the test classpath, where test grading already
  // keeps it).
  //
  // Plugin-framework registrations are the
  // same shape with different generated indexes: PF4J's
  // @Extension (org.pf4j.Extension) is published by its
  // annotation processor in META-INF/extensions.idx,
  // NetBeans' @ServiceProvider / @ServiceProviders
  // (org.openide.util.lookup.*) generate the
  // META-INF/services/<service> file, and Jenkins'
  // @Extension (hudson.Extension) plus the variant
  // plugin's @OptionalExtension are indexed by SezPoz
  // under META-INF/annotations for automatic discovery.
  // Measured first on
  // hidden_files/plugin-annotations-2026-12-22/ (31
  // packages at HEAD 4d6f136): every registering shape
  // reported the 11-finding no-annotation control against
  // the 7-finding registered shape (+4 false REVIEW), 0
  // false SAFE — class, nested-static, factory-method and
  // static-field forms alike (Jenkins registers all
  // three). Gates mirror the provider annotations' provenance
  // discipline, with each framework's own validity rule:
  // NetBeans' required service= element must name a type
  // the class provides; a PF4J/Jenkins extension must
  // reach an ExtensionPoint through its supertype chain
  // (an unknown external supertype — a Builder, a
  // Descriptor — fails open, since the point may sit
  // above it; a chain the scan can see whole that never
  // reaches one detects no point and registers nothing),
  // or name its points= explicitly (PF4J), each of which
  // the class must provide. @Extension is two frameworks'
  // name: the import decides which, and a bare name no
  // local annotation type claims registers generically,
  // since both frameworks register it the same way.
  //
  // OSGi Declarative Services is the same shape again:
  // @Component (org.osgi.service.component.annotations)
  // is processed at build time into an OSGI-INF component
  // descriptor the Service Component Runtime reads, and
  // the legacy Apache Felix SCR annotations
  // (org.apache.felix.scr.annotations, service declared
  // by a separate @Service) and bnd's own
  // (aQute.bnd.annotation.component, provide=) generate
  // the same descriptor. Measured first on
  // hidden_files/osgi-component-2026-12-23/ (27 packages
  // at HEAD fe049b2): the @Component name already earns a
  // Spring-stereotype KEEP for the class, but no entry —
  // every registering shape reported 8 findings (run /
  // unusedPublic / deadPrivate false REVIEW) against the
  // 5-finding registered shape, 0 false SAFE. The service
  // types default to the directly implemented interfaces
  // and a component with no service is still activated,
  // so no supertype is required; an explicit service= /
  // provide= / Felix @Service naming a type the class
  // does not provide is a descriptor the processor
  // rejects, and registers nothing. @Component is also
  // Spring's and Dagger's name: those imports register
  // nothing here (the Spring stereotype KEEP already
  // applies), and a bare name no local annotation type
  // claims registers generically. enabled=false still
  // registers — the descriptor names the component and
  // another component can enable it by name, so it is
  // not proven dead. The DS lifecycle/reference members
  // (@Activate / @Deactivate / @Modified / @Reference,
  // private included) of a registered component are
  // framework-invoked, never findings.
  //
  // Jenkins' other SezPoz indexes register methods, not
  // classes: @Initializer / @Terminator (hudson.init) are
  // invoked at startup / shutdown, @CLIMethod /
  // @CLIResolver (hudson.cli.declarative) expose a method
  // as a CLI command and resolve the instance it runs on,
  // and @OptionHandlerExtension (hudson.cli.declarative)
  // auto-discovers an OptionHandler class. Measured first
  // on hidden_files/jenkins-index-2026-12-23/ (32 packages
  // at HEAD d5d8c9c): every registering shape reported the
  // 12-finding unannotated control (+4 false REVIEW: the
  // class, the annotated method, the Helper cascade), 0
  // false SAFE. @Symbol (org.jenkinsci.Symbol) is not a
  // registration: it names an extension for DSL lookup
  // and discovery stays @Extension's job, so a @Symbol
  // class without @Extension registers nothing, and
  // CLICommand is an ExtensionPoint class whose
  // implementations register through @Extension — there
  // is no @CLICommand annotation. A qualifying method is
  // framework-invoked (never a finding) and its owner
  // registers main-class-shaped, like the @Extension
  // factory form. Validity mirrors each index: an
  // initializer/terminator is static, or an instance
  // method on a class @Extension already registers (the
  // finder invokes it on the extension instance); a
  // @CLIMethod needs its command name; a @CLIResolver is
  // static and returns the model instance it resolves;
  // an option handler reaches OptionHandler through its
  // supertype chain (unknown external supertype fails
  // open, a chain visible whole that never reaches one
  // registers nothing) and may be a package-private
  // nested class, the shape Jenkins core itself uses.
  {
    const PROVIDER_ANNOTATIONS = [
      { name: 'AutoService', fq: 'com.google.auto.service.AutoService', pkg: 'com.google.auto.service', kind: 'service-value' },
      { name: 'MetaInfServices', fq: 'org.kohsuke.metainf_services.MetaInfServices', pkg: 'org.kohsuke.metainf_services', kind: 'metainf' },
      { name: 'ServiceProvider', fq: 'org.openide.util.lookup.ServiceProvider', pkg: 'org.openide.util.lookup', kind: 'netbeans' },
      { name: 'ServiceProviders', fq: 'org.openide.util.lookup.ServiceProviders', pkg: 'org.openide.util.lookup', kind: 'netbeans-multi' },
      { name: 'Extension', fq: 'org.pf4j.Extension', pkg: 'org.pf4j', kind: 'pf4j' },
      { name: 'Extension', fq: 'hudson.Extension', pkg: 'hudson', kind: 'jenkins' },
      { name: 'OptionalExtension', fq: 'org.jenkinsci.plugins.variant.OptionalExtension', pkg: 'org.jenkinsci.plugins.variant', kind: 'jenkins' },
      { name: 'Component', fq: 'org.osgi.service.component.annotations.Component', pkg: 'org.osgi.service.component.annotations', kind: 'osgi' },
      { name: 'Component', fq: 'org.apache.felix.scr.annotations.Component', pkg: 'org.apache.felix.scr.annotations', kind: 'felix' },
      { name: 'Component', fq: 'aQute.bnd.annotation.component.Component', pkg: 'aQute.bnd.annotation.component', kind: 'bnd' },
      { name: 'OptionHandlerExtension', fq: 'hudson.cli.declarative.OptionHandlerExtension', pkg: 'hudson.cli.declarative', kind: 'option-handler' },
    ];
    const STAPLER_ANNOTATIONS = [
      { name: 'DataBoundConstructor', fq: 'org.kohsuke.stapler.DataBoundConstructor', pkg: 'org.kohsuke.stapler', kind: 'databound-ctor' },
      { name: 'DataBoundSetter', fq: 'org.kohsuke.stapler.DataBoundSetter', pkg: 'org.kohsuke.stapler', kind: 'databound-setter' },
      { name: 'WebMethod', fq: 'org.kohsuke.stapler.WebMethod', pkg: 'org.kohsuke.stapler', kind: 'web-method' },
      { name: 'JavaScriptMethod', fq: 'org.kohsuke.stapler.bind.JavaScriptMethod', pkg: 'org.kohsuke.stapler.bind', kind: 'javascript-method' },
    ];
    const JENKINS_METHOD_ANNOTATIONS = [
      { name: 'Initializer', fq: 'hudson.init.Initializer', pkg: 'hudson.init', kind: 'initializer' },
      { name: 'Terminator', fq: 'hudson.init.Terminator', pkg: 'hudson.init', kind: 'terminator' },
      { name: 'CLIMethod', fq: 'hudson.cli.declarative.CLIMethod', pkg: 'hudson.cli.declarative', kind: 'cli-method' },
      { name: 'CLIResolver', fq: 'hudson.cli.declarative.CLIResolver', pkg: 'hudson.cli.declarative', kind: 'cli-resolver' },
    ];
    // Packages whose @Component is a different framework's
    // registration (Spring component scanning, Dagger's
    // component interface): a wildcard import from one
    // proves the annotation is not a DS component, exactly
    // like a single-type import from another package.
    const NON_DS_COMPONENT_PKGS = new Set([
      'org.springframework.stereotype', 'dagger',
    ]);
    const DS_MEMBER_PKGS = new Set([
      'org.osgi.service.component.annotations',
      'org.apache.felix.scr.annotations',
      'aQute.bnd.annotation.component',
    ]);
    const DS_MEMBER_ANNOTATIONS = new Set(['Activate', 'Deactivate', 'Modified', 'Reference']);
    const localAnnotationTypes = new Set();
    const classDefsByName = new Map();
    for (const [, info] of files) {
      if (!info.parsed || (info.parsed.language !== 'java' && info.parsed.language !== 'kotlin')) continue;
      for (const d of info.parsed.definitions || []) {
        if (d.kind !== 'class') continue;
        if (d.classKind === 'annotation_type_declaration' || d.annotationClass) {
          localAnnotationTypes.add(`${info.parsed.packageName || ''}.${d.name}`);
        }
        if (!classDefsByName.has(d.name)) classDefsByName.set(d.name, []);
        classDefsByName.get(d.name).push(d);
      }
    }
    // DS members named by a descriptor or a reference (the
    // lifecycle names, bind/unbind/updated companions, a
    // reference field) are looked up by the runtime on the
    // component instance, so the search walks the superclass
    // chain: public and protected members are invoked from
    // any superclass, a package-private member only from a
    // superclass in the component's own package, and a
    // private member only in the implementation class
    // itself (the DS accessibility table). Annotations on
    // superclass members are the opposite case — bnd does
    // not inspect superclasses by default, so an @Activate
    // or @Reference in a base class registers nothing
    // unless the build opts into inheritance
    // (-dsannotations-options: inherit), while Felix
    // @Component inherits base-class declarations by
    // default (inherit = false opts out); both readings
    // are below. Measured first on
    // hidden_files/ds-inherited-2026-12-23/ (18 packages at
    // HEAD cce67ac): every inherited companion/lifecycle
    // member graded REVIEW with its parameter, 0 false
    // SAFE; private-in-base and package-private in another
    // package are the accessibility controls.
    const classEntriesByName = new Map();
    for (const [f, info] of files) {
      if (!info.parsed || (info.parsed.language !== 'java' && info.parsed.language !== 'kotlin')) continue;
      for (const d of info.parsed.definitions || []) {
        if (d.kind !== 'class') continue;
        if (!classEntriesByName.has(d.name)) classEntriesByName.set(d.name, []);
        classEntriesByName.get(d.name).push({ def: d, file: f, info });
      }
    }
    // Resolve one supertype simple name from the class that
    // declares it: a single-type import proves the package
    // (and shadows a same-package type of the same name),
    // then a wildcard import, then the declaring class's
    // own package, then a lone candidate. An ambiguous name
    // resolves to nothing — marking a same-named class's
    // member would hide a real finding.
    const resolveSupertype = (entry, name) => {
      const candidates = (classEntriesByName.get(name) || [])
        .filter((c) => c.def !== entry.def);
      if (!candidates.length) return null;
      const imports = entry.info.parsed.imports || [];
      const single = imports.find((i) => !i.onDemand
        && typeof i.source === 'string'
        && (i.source.split('.').pop() === name
          || (i.names || []).some((n) => n.local === name)));
      if (single) {
        return candidates.find((c) => `${c.info.parsed.packageName || ''}.${name}` === single.source) || null;
      }
      const wild = candidates.filter((c) => imports.some((i) => i.onDemand
        && i.source === (c.info.parsed.packageName || '')));
      if (wild.length === 1) return wild[0];
      const ownPkg = entry.info.parsed.packageName || '';
      const samePkg = candidates.filter((c) => (c.info.parsed.packageName || '') === ownPkg);
      if (samePkg.length === 1) return samePkg[0];
      return candidates.length === 1 ? candidates[0] : null;
    };
    // Superclass-chain levels, nearest first, cycle-safe.
    // Interfaces ride along: a public default method is an
    // inherited member the runtime lookup finds the same
    // way.
    const hierarchyLevels = (ownerEntry) => {
      const levels = [];
      const seen = new Set([ownerEntry.def]);
      let level = [ownerEntry];
      while (level.length) {
        levels.push(level);
        const next = [];
        for (const entry of level) {
          for (const name of entry.def.supertypes || []) {
            const sup = resolveSupertype(entry, name);
            if (sup && !seen.has(sup.def)) { seen.add(sup.def); next.push(sup); }
          }
        }
        level = next;
      }
      return levels;
    };
    const dsAccessible = (member, declaring, impl, isOwn) => {
      if (isOwn) return true;
      if (member.visibility === 'public' || member.visibility === 'protected'
        || member.protectedMember) return true;
      // An interface member with no modifier is implicitly
      // public in Java.
      if (declaring.def.classKind === 'interface_declaration') return true;
      if (member.visibility === 'package') {
        return (declaring.info.parsed.packageName || '')
          === (impl.info.parsed.packageName || '');
      }
      return false;
    };
    // Parameters of a framework-invoked member are part of
    // the reflective contract (the service instance and
    // properties map SCR passes, the form fields Stapler
    // binds by name): never unused-parameter findings,
    // since removing one breaks the lookup.
    const markFrameworkParamsIn = (info, method) => {
      if (!method.range) return;
      for (const d of info.parsed.definitions || []) {
        if (!d.local || !d.isParameter || !d.range) continue;
        if (d.range.startIndex >= method.range.startIndex
          && d.range.endIndex <= method.range.endIndex) {
          d.frameworkParam = true;
        }
      }
    };
    // Mark the members a DS name resolves to: the nearest
    // level of the hierarchy declaring an accessible member
    // of that name wins (a private declaration in a nearer
    // superclass does not shadow an accessible one above
    // it, and an abstract declaration is not the member the
    // runtime invokes).
    const markDsMembers = (ownerEntry, names, kinds) => {
      const levels = hierarchyLevels(ownerEntry);
      for (const name of names) {
        for (let li = 0; li < levels.length; li++) {
          const found = [];
          for (const entry of levels[li]) {
            for (const d of entry.info.parsed.definitions || []) {
              if (!kinds.includes(d.kind) || d.local || d.isConstructor) continue;
              if (d.className !== entry.def.name || d.name !== name) continue;
              if (d.abstract) continue;
              if (dsAccessible(d, entry, ownerEntry, li === 0)) found.push([entry, d]);
            }
          }
          if (!found.length) continue;
          for (const [entry, d] of found) {
            d.isFrameworkEntry = true;
            markFrameworkParamsIn(entry.info, d);
          }
          break;
        }
      }
    };
    // Does the class provide the named service type? Walk
    // the supertype chain through the scan; a supertype no
    // scanned class defines may implement the service
    // above the visible code, so that path fails open.
    // ExtensionPoint (both frameworks' marker) and Object
    // are known terminals: nothing is implemented above
    // them, so they never fail a chain open.
    const TERMINAL_SUPERTYPES = new Set(['ExtensionPoint', 'Object']);
    const providesService = (def, serviceSimple) => {
      const seen = new Set();
      const queue = [...(def.supertypes || [])];
      let unknown = false;
      while (queue.length) {
        const name = queue.shift();
        if (name === serviceSimple) return true;
        if (seen.has(name)) continue;
        seen.add(name);
        const supers = classDefsByName.get(name);
        if (!supers || !supers.length) {
          if (!TERMINAL_SUPERTYPES.has(name)) unknown = true;
          continue;
        }
        for (const s of supers) queue.push(...(s.supertypes || []));
      }
      return unknown;
    };
    // PF4J/Jenkins point detection: the chain must reach
    // an ExtensionPoint marker, or leave the scan through
    // an unknown external supertype that may extend one
    // (hudson.tasks.Builder, hudson.model.Descriptor).
    // A chain visible whole that reaches neither detects
    // no extension point.
    const reachesType = (def, target) => {
      const seen = new Set();
      const queue = [...(def.supertypes || [])];
      while (queue.length) {
        const name = queue.shift();
        if (name === target) return true;
        if (seen.has(name)) continue;
        seen.add(name);
        const supers = classDefsByName.get(name);
        if (!supers || !supers.length) {
          if (!TERMINAL_SUPERTYPES.has(name)) return true;
          continue;
        }
        for (const s of supers) queue.push(...(s.supertypes || []));
      }
      return false;
    };
    const reachesExtensionPoint = (def) => reachesType(def, 'ExtensionPoint');
    const classLiteralsIn = (text) => [...String(text || '')
      .matchAll(/([\w$]+(?:\.[\w$]+)*)\s*(?:\.class|::class)\b/g)]
      .map((m) => m[1]);
    // Which registration annotation is this, if any? The
    // fully qualified name, a single-type or aliased
    // import, or a wildcard import proves it; another
    // package's import or a same-named local annotation
    // type proves the opposite. A bare name nothing
    // claims registers — for @Extension, which PF4J and
    // Jenkins share, generically.
    const specOf = (list, ann, imports, packageName) => {
      if (ann.qualified !== ann.name) {
        return list.find((sp) => sp.fq === ann.qualified) || null;
      }
      const imported = imports.find((i) => !i.onDemand
        && typeof i.source === 'string'
        && (i.source.split('.').pop() === ann.name
          || (i.names || []).some((n) => n.local === ann.name)));
      if (imported) {
        return list.find((sp) => sp.fq === imported.source) || null;
      }
      const wildcard = list.find((sp) => sp.name === ann.name
        && imports.some((i) => i.onDemand && i.source === sp.pkg));
      if (wildcard) return wildcard;
      if (ann.name === 'Component'
        && imports.some((i) => i.onDemand && NON_DS_COMPONENT_PKGS.has(i.source))) return null;
      if (localAnnotationTypes.has(`${packageName || ''}.${ann.name}`)) return null;
      const named = list.filter((sp) => sp.name === ann.name);
      if (named.length === 1) return named[0];
      if (named.length > 1) {
        return { name: ann.name, fq: ann.name, kind: ann.name === 'Component' ? 'component' : 'extension' };
      }
      return null;
    };
    const providerSpecOf = (ann, imports, packageName) => specOf(PROVIDER_ANNOTATIONS, ann, imports, packageName);
    // Which DS family an annotation in another file
    // belongs to, from that file's imports: the qualified
    // name, a single-type import, or a wildcard import
    // proves it; another package's import or a same-named
    // local annotation type proves the opposite, and a
    // bare name nothing claims takes the caller's
    // fallback.
    const DS_REFERENCE_PKGS = {
      osgi: 'org.osgi.service.component.annotations',
      felix: 'org.apache.felix.scr.annotations',
      bnd: 'aQute.bnd.annotation.component',
    };
    const dsKindIn = (ann, entryInfo, fallback) => {
      if (ann.qualified !== ann.name) {
        const pkg = ann.qualified.slice(0, ann.qualified.length - ann.name.length - 1);
        return Object.keys(DS_REFERENCE_PKGS)
          .find((k) => DS_REFERENCE_PKGS[k] === pkg) || null;
      }
      const entryImports = entryInfo.parsed.imports || [];
      const imported = entryImports.find((i) => !i.onDemand
        && typeof i.source === 'string'
        && (i.source.split('.').pop() === ann.name
          || (i.names || []).some((n) => n.local === ann.name)));
      if (imported) {
        return Object.keys(DS_REFERENCE_PKGS)
          .find((k) => imported.source === `${DS_REFERENCE_PKGS[k]}.${ann.name}`) || null;
      }
      const wild = Object.keys(DS_REFERENCE_PKGS)
        .find((k) => entryImports.some((i) => i.onDemand && i.source === DS_REFERENCE_PKGS[k]));
      if (wild) return wild;
      if (localAnnotationTypes.has(`${entryInfo.parsed.packageName || ''}.${ann.name}`)) return null;
      return fallback || null;
    };
    // The framework's own validity rule for the annotated
    // class. Returns the service label for the entry
    // reason, or null when the annotation registers
    // nothing on this class.
    // Elements only the Felix annotation declares: a bare
    // @Component carrying one of them is Felix's, since
    // the OSGi and bnd annotations have no such element
    // for it to compile against.
    const FELIX_ONLY_ELEMENTS = ['componentAbstract', 'ds', 'activate',
      'deactivate', 'modified', 'inherit'];
    const felixLike = (spec, ann) => spec.kind === 'felix'
      || (spec.kind === 'component'
        && FELIX_ONLY_ELEMENTS.some((k) => k in (ann.elements || {})));
    const registrationLabel = (spec, ann, d, imports, packageName, ownerEntry) => {
      const elements = ann.elements || {};
      if ((spec.kind === 'osgi' || spec.kind === 'component' || spec.kind === 'bnd')
        && !felixLike(spec, ann)) {
        // service= (OSGi) / provide= (bnd) name the service
        // types; absent or empty means the directly
        // implemented interfaces, or no service at all —
        // the component is activated either way. A named
        // type the class does not provide is a descriptor
        // the processor rejects.
        const services = classLiteralsIn(
          spec.kind === 'bnd' ? elements.provide : elements.service);
        if (!services.length) return (d.supertypes || [])[0] || d.name;
        return services.some((svc) => providesService(d, svc.split('.').pop()))
          ? services[0] : null;
      }
      if (felixLike(spec, ann)) {
        // Two attributes decide whether a descriptor is
        // generated at all: ds = false generates no
        // Declarative Services descriptor for the
        // component, and componentAbstract = true marks
        // an abstract service description that is not
        // added to the descriptor, only reused through
        // inheritance — on a concrete class both leave
        // nothing for the runtime to activate, so the
        // class registers nothing (a subclass still
        // inherits its declarations). Only the literal
        // values count: a constant expression is not
        // read, since unregistering a live component is
        // the unsafe direction. Measured first on
        // hidden_files/felix-validity-2026-12-24/
        // (21 packages at HEAD 6f409b7): ds = false and
        // componentAbstract = true on a concrete class
        // registered exactly like the plain control,
        // 0 false SAFE.
        if (String(elements.ds || '').trim() === 'false') return null;
        if (String(elements.componentAbstract || '').trim() === 'true') return null;
        // Felix declares the service with a separate
        // @Service; without one the component provides no
        // service but is still activated. A @Service
        // naming a type the class does not provide
        // registers nothing. Only a Felix-provenance
        // @Service counts — a Spring @Service beside it
        // is another framework's. The declaration is
        // inherited too: @Component's inherit attribute
        // defaults to true, so a plain subclass takes
        // the service (and reference) declarations of
        // base classes that themselves carry @Component,
        // and an inherited @Service naming an unprovided
        // type puts the same invalid service list in
        // the subclass's descriptor as an own one does.
        // inherit = false opts out; a value that is
        // neither absent nor the literal true is not
        // read as opting in here, since unregistering a
        // live component is the unsafe direction. A
        // superclass that is not a component ends the
        // walk — nothing above it is inherited through
        // it. Measured first on
        // hidden_files/felix-inherit-default-2026-12-24/
        // (15 packages at HEAD 6a613b8): a plain
        // @Component subclass graded its base reference
        // members REVIEW like inherit = false, and an
        // inherited unprovided @Service still
        // registered, 0 false SAFE.
        const felixServiceOf = (def, defImports, defPackage) => (def.annotationDetails || [])
          .find((a) => a.name === 'Service'
            && (a.qualified === 'org.apache.felix.scr.annotations.Service'
              || (a.qualified === a.name
                && !defImports.some((i) => !i.onDemand && typeof i.source === 'string'
                  && i.source.split('.').pop() === 'Service'
                  && i.source !== 'org.apache.felix.scr.annotations.Service')
                && !localAnnotationTypes.has(`${defPackage || ''}.Service`))));
        const servicesOf = (svcAnn) => (svcAnn
          ? classLiteralsIn([svcAnn.positional, (svcAnn.elements || {}).value]
            .filter(Boolean).join(' '))
          : []);
        const services = servicesOf(felixServiceOf(d, imports, packageName));
        const inheritRaw = String(elements.inherit || '').trim();
        if (ownerEntry && (inheritRaw === '' || inheritRaw === 'true')) {
          for (const level of hierarchyLevels(ownerEntry).slice(1)) {
            let blocked = false;
            for (const entry of level) {
              if (entry.def.classKind === 'interface_declaration') continue;
              const isComponent = (entry.def.annotationDetails || []).some(
                (a) => a.name === 'Component' && dsKindIn(a, entry.info, null) === 'felix');
              if (!isComponent) { blocked = true; continue; }
              services.push(...servicesOf(felixServiceOf(entry.def,
                entry.info.parsed.imports || [], entry.info.parsed.packageName)));
            }
            if (blocked) break;
          }
        }
        if (!services.length) return (d.supertypes || [])[0] || d.name;
        return services.some((svc) => providesService(d, svc.split('.').pop()))
          ? services[0] : null;
      }
      if (spec.kind === 'service-value' || spec.kind === 'metainf') {
        const argText = [ann.positional, ...Object.values(elements)]
          .filter(Boolean).join(' ');
        const services = classLiteralsIn(argText);
        if (!services.length) {
          if (spec.kind === 'service-value') return null;
          return (d.supertypes || []).length ? d.supertypes[0] : null;
        }
        return services.some((svc) => providesService(d, svc.split('.').pop()))
          ? services[0] : null;
      }
      if (spec.kind === 'netbeans') {
        const services = classLiteralsIn(elements.service);
        return services.length
          && services.some((svc) => providesService(d, svc.split('.').pop()))
          ? services[0] : null;
      }
      if (spec.kind === 'netbeans-multi') {
        const argText = [ann.positional, ...Object.values(elements)]
          .filter(Boolean).join(' ');
        const services = [...argText.matchAll(
          /service\s*=\s*([\w$]+(?:\.[\w$]+)*)\s*(?:\.class|::class)\b/g)]
          .map((m) => m[1]);
        return services.length
          && services.some((svc) => providesService(d, svc.split('.').pop()))
          ? services[0] : null;
      }
      if (spec.kind === 'option-handler') {
        // Auto-discovery instantiates the handler, so the
        // class must reach OptionHandler through its
        // supertype chain; an unknown external supertype
        // may extend it and fails open.
        return reachesType(d, 'OptionHandler') ? 'OptionHandler' : null;
      }
      if (spec.kind === 'pf4j' && elements.points) {
        const points = classLiteralsIn(elements.points);
        return points.length
          && points.some((svc) => providesService(d, svc.split('.').pop()))
          ? points[0] : null;
      }
      // pf4j / jenkins / generic @Extension
      return reachesExtensionPoint(d) ? (d.supertypes || [])[0] : null;
    };
    const entryReasonOf = (spec, label, ann) => {
      if (spec.kind === 'pf4j') {
        return '@Extension PF4J extension (annotation processor publishes it in META-INF/extensions.idx)';
      }
      if (spec.kind === 'jenkins' || spec.kind === 'extension') {
        return `@${spec.name} Jenkins extension (SezPoz index registers it for automatic discovery)`;
      }
      if (spec.kind === 'osgi' || (spec.kind === 'component' && !felixLike(spec, ann))) {
        return '@Component OSGi Declarative Services component (build generates its OSGI-INF descriptor)';
      }
      if (felixLike(spec, ann)) {
        return '@Component Apache Felix SCR component (build generates its OSGI-INF descriptor)';
      }
      if (spec.kind === 'bnd') {
        return '@Component bnd Declarative Services component (build generates its OSGI-INF descriptor)';
      }
      if (spec.kind === 'option-handler') {
        return '@OptionHandlerExtension Jenkins option handler (SezPoz index registers it for automatic discovery)';
      }
      return `@${spec.name} service provider (annotation processor generates META-INF/services/${label})`;
    };
    const sourceRoots = discovery.sourceRoots || {};
    const testFiles = sourceRoots.testFiles || new Set();
    const customFiles = sourceRoots.customFiles || new Set();
    const notCompiledFiles = sourceRoots.notCompiled || new Map();
    for (const [f, info] of files) {
      if (!info.parsed || (info.parsed.language !== 'java' && info.parsed.language !== 'kotlin')) continue;
      if (testFiles.has(f) || customFiles.has(f) || notCompiledFiles.has(f)) continue;
      if (/(^|\/)src\/(test|androidTest|testFixtures|it)\//.test(info.rel)) continue;
      const imports = info.parsed.imports || [];
      for (const d of info.parsed.definitions || []) {
        if (d.kind !== 'class' || d.abstractClass) continue;
        const ownKind = info.parsed.language === 'kotlin' ? d.ownClassKind : d.classKind;
        if (ownKind !== 'class_declaration') continue;
        if (!d.topLevelClass) {
          const instantiable = info.parsed.language === 'kotlin' ? !d.innerClass : d.staticClass;
          if (!instantiable) continue;
        }
        for (const ann of d.annotationDetails || []) {
          const spec = providerSpecOf(ann, imports, info.parsed.packageName);
          if (!spec) continue;
          // A provider/extension/component is instantiated
          // by name from outside its package, so it must be
          // public. An option handler is discovered from
          // the SezPoz index and instantiated reflectively
          // inside Jenkins — core's own is a package-private
          // nested class — so visibility does not gate it.
          if (spec.kind !== 'option-handler' && d.visibility !== 'public') continue;
          const label = registrationLabel(spec, ann, d, imports, info.parsed.packageName,
            { def: d, file: f, info });
          if (!label) continue;
          d.isMainClass = true;
          d.serviceProvider = spec.name;
          if (spec.kind === 'osgi' || spec.kind === 'felix'
            || spec.kind === 'bnd' || spec.kind === 'component') {
            d.osgiComponent = true;
            d.osgiKind = felixLike(spec, ann) ? 'felix' : spec.kind;
          }
          if (!discovery.entries.has(f)) {
            discovery.entries.set(f, entryReasonOf(spec, label, ann));
          }
          break;
        }
      }
      const markFrameworkParams = (method) => markFrameworkParamsIn(info, method);
      // Checked-in DS descriptors (discovery matched the
      // shipped descriptor to its Service-Component
      // header): the runtime instantiates the
      // implementation class by name, so a concrete public
      // class registers main-class-shaped and the
      // descriptor's lifecycle / reference members
      // (activate / deactivate / modified, reference
      // bind / unbind / updated / field, private included)
      // are framework-invoked. An abstract or non-public
      // class, or a <provide> interface the class does not
      // provide, is a descriptor the runtime cannot
      // activate and registers nothing; enabled=false
      // still registers, another component can enable it
      // by name.
      for (const reg of discovery.osgiRegistrations || []) {
        if (reg.file !== f) continue;
        const implSimple = reg.impl.split('.').pop();
        const owner = (info.parsed.definitions || []).find((d) => d.kind === 'class'
          && d.name === implSimple && !d.abstractClass);
        if (!owner) continue;
        const ownKind = info.parsed.language === 'kotlin' ? owner.ownClassKind : owner.classKind;
        if (ownKind !== 'class_declaration') continue;
        if (!owner.topLevelClass) {
          const instantiable = info.parsed.language === 'kotlin' ? !owner.innerClass : owner.staticClass;
          if (!instantiable) continue;
        }
        if (owner.visibility !== 'public') continue;
        if ((reg.services || []).length
          && !reg.services.some((svc) => providesService(owner, svc.split('.').pop()))) continue;
        owner.isMainClass = true;
        owner.osgiComponent = true;
        if (!owner.osgiKind) owner.osgiKind = 'descriptor';
        if (!discovery.entries.has(f)) discovery.entries.set(f, reg.reason);
        markDsMembers({ def: owner, file: f, info },
          reg.members || [], ['method', 'variable']);
      }
      // A registered DS component's lifecycle and reference
      // members (@Activate / @Deactivate / @Modified /
      // @Reference, private included — the runtime calls
      // them reflectively) are framework-invoked, never
      // findings. Provenance mirrors the class gate: the
      // DS packages prove it, another package's import or
      // a same-named local annotation type disproves it.
      for (const d of info.parsed.definitions || []) {
        if (d.kind !== 'method' && d.kind !== 'variable') continue;
        if (d.local) continue;
        const owner = (info.parsed.definitions || [])
          .find((c) => c.kind === 'class' && c.name === d.className);
        if (!owner || !owner.osgiComponent) continue;
        for (const ann of d.annotationDetails || []) {
          if (!DS_MEMBER_ANNOTATIONS.has(ann.name)) continue;
          let proven = false;
          if (ann.qualified !== ann.name) {
            proven = DS_MEMBER_PKGS.has(ann.qualified.slice(0, ann.qualified.length - ann.name.length - 1));
          } else {
            const imported = imports.find((i) => !i.onDemand
              && typeof i.source === 'string'
              && (i.source.split('.').pop() === ann.name
                || (i.names || []).some((n) => n.local === ann.name)));
            if (imported) {
              proven = [...DS_MEMBER_PKGS].some((pkg) => imported.source === `${pkg}.${ann.name}`);
            } else if (imports.some((i) => i.onDemand && DS_MEMBER_PKGS.has(i.source))) {
              proven = true;
            } else {
              proven = !localAnnotationTypes.has(`${info.parsed.packageName || ''}.${ann.name}`);
            }
          }
          if (!proven) continue;
          d.isFrameworkEntry = true;
          markFrameworkParams(d);
          break;
        }
      }
      // A DS reference also names its event methods
      // without annotating them, and the runtime calls
      // those by name: Felix puts @Reference on the class
      // (or inside @References) or a field, with
      // bind=/unbind=/updated= naming the methods and
      // bind<Name>/unbind<Name> as the defaults for the
      // reference name (the field name on a field), unless
      // strategy = LOOKUP, which calls none of them; OSGi
      // puts @Reference on the bind method and derives
      // the unbind/updated names by prefix replacement
      // (bind/set/add -> unbind/unset/remove and updated,
      // otherwise un/updated prefixed), explicit
      // unbind=/updated= overriding and "-" declaring
      // none, while a field or @Component(reference = ...)
      // reference has no defaults but explicit
      // bind=/unbind=/updated= still name event methods;
      // bnd derives or names only the unbind method.
      // Measured first on
      // hidden_files/ds-reference-2026-12-23/ (26 packages
      // at HEAD 39e4f09): every companion graded REVIEW
      // with its parameter, default-named ones cascading
      // Helper REVIEW, 0 false SAFE; lookup, "-",
      // fake-local, other-package, no-@Component and the
      // plain OSGi field are the controls. Provenance
      // mirrors the member gate above; a bare name takes
      // the family its placement proves (class-level is
      // Felix's alone, a method is OSGi/bnd's, a field
      // with explicit names is either, so no defaults
      // are inferred for it).
      const dsKindOf = (ann, fallback) => {
        if (ann.qualified !== ann.name) {
          const pkg = ann.qualified.slice(0, ann.qualified.length - ann.name.length - 1);
          return Object.keys(DS_REFERENCE_PKGS)
            .find((k) => DS_REFERENCE_PKGS[k] === pkg) || null;
        }
        const imported = imports.find((i) => !i.onDemand
          && typeof i.source === 'string'
          && (i.source.split('.').pop() === ann.name
            || (i.names || []).some((n) => n.local === ann.name)));
        if (imported) {
          return Object.keys(DS_REFERENCE_PKGS)
            .find((k) => imported.source === `${DS_REFERENCE_PKGS[k]}.${ann.name}`) || null;
        }
        const wild = Object.keys(DS_REFERENCE_PKGS)
          .find((k) => imports.some((i) => i.onDemand && i.source === DS_REFERENCE_PKGS[k]));
        if (wild) return wild;
        if (localAnnotationTypes.has(`${info.parsed.packageName || ''}.${ann.name}`)) return null;
        return fallback || null;
      };
      const stringElement = (elements, key) => {
        const raw = elements && elements[key];
        if (typeof raw !== 'string') return null;
        const m = raw.trim().match(/^"([^"\\]*)"$/)
          || raw.trim().match(/^'([^'\\]*)'$/);
        return m ? m[1] : null;
      };
      // @Reference annotations nested in another
      // annotation's argument text (@References({ ... }),
      // @Component(reference = ...)): the qualified name
      // as written plus the string/enum elements the
      // companion rules read.
      const nestedReferences = (rawText) => {
        const out = [];
        if (!rawText) return out;
        const re = /@?((?:[A-Za-z_$][\w$]*\.)*Reference)\s*\(/g;
        let m;
        while ((m = re.exec(rawText)) !== null) {
          if (m.index > 0 && /[\w$]/.test(rawText[m.index - 1])) continue;
          let i = re.lastIndex;
          let depth = 1;
          let inStr = null;
          while (i < rawText.length && depth > 0) {
            const ch = rawText[i];
            if (inStr) {
              if (ch === inStr && rawText[i - 1] !== '\\') inStr = null;
            } else if (ch === '"' || ch === "'") inStr = ch;
            else if (ch === '(') depth++;
            else if (ch === ')') depth--;
            i++;
          }
          const inner = rawText.slice(re.lastIndex, i - 1);
          const elements = {};
          for (const em of inner.matchAll(
            /\b(name|bind|unbind|updated|strategy)\s*=\s*("[^"\\]*"|'[^'\\]*'|[\w$.]+)/g)) {
            elements[em[1]] = em[2];
          }
          out.push({ name: 'Reference', qualified: m[1], elements });
          re.lastIndex = i;
        }
        return out;
      };
      const derivedUnbind = (n) => (n.startsWith('bind') ? `unbind${n.slice(4)}`
        : n.startsWith('set') ? `unset${n.slice(3)}`
          : n.startsWith('add') ? `remove${n.slice(3)}` : `un${n}`);
      const derivedUpdated = (n) => (n.startsWith('bind') ? `updated${n.slice(4)}`
        : n.startsWith('set') ? `updated${n.slice(3)}`
          : n.startsWith('add') ? `updated${n.slice(3)}` : `updated${n}`);
      for (const owner of info.parsed.definitions || []) {
        if (owner.kind !== 'class' || !owner.osgiComponent) continue;
        const names = new Set();
        const addExplicit = (elements) => {
          // A Felix lookup reference is resolved through
          // the component context; even a named bind
          // method is never called for it.
          if (elements && /LOOKUP/.test(elements.strategy || '')) return;
          for (const key of ['bind', 'unbind', 'updated']) {
            const v = stringElement(elements, key);
            if (v && v !== '-') names.add(v);
          }
        };
        const felixDefaults = (elements, refName) => {
          if (!refName) return;
          if (elements && /LOOKUP/.test(elements.strategy || '')) return;
          const cap = refName[0].toUpperCase() + refName.slice(1);
          if (!stringElement(elements, 'bind')) {
            names.add(`bind${cap}`);
            names.add(`bind${refName}`);
          }
          if (!stringElement(elements, 'unbind')) {
            names.add(`unbind${cap}`);
            names.add(`unbind${refName}`);
          }
        };
        for (const ann of owner.annotationDetails || []) {
          if (ann.name === 'Component' && owner.osgiKind === 'felix') {
            // The Felix annotation also names the
            // lifecycle methods in its own attributes —
            // activate / deactivate / modified — instead
            // of annotating them, and the generated
            // descriptor carries those names to the
            // runtime, which calls them by name on the
            // component instance (private included, and
            // through the superclass chain under the
            // accessibility table). The OSGi and bnd
            // annotations have no such elements; their
            // lifecycle methods carry @Activate and
            // friends. An empty name names no method.
            // Measured first on
            // hidden_files/felix-validity-2026-12-24/
            // (21 packages at HEAD 6f409b7): every named
            // lifecycle method graded REVIEW with its
            // parameter, 0 false SAFE.
            if (dsKindOf(ann, 'felix') !== 'felix') continue;
            for (const key of ['activate', 'deactivate', 'modified']) {
              const v = stringElement(ann.elements, key);
              if (v) names.add(v);
            }
          } else if (ann.name === 'Reference') {
            if (dsKindOf(ann, 'felix') !== 'felix') continue;
            addExplicit(ann.elements);
            felixDefaults(ann.elements, stringElement(ann.elements, 'name'));
          } else if (ann.name === 'References') {
            if (dsKindOf(ann, 'felix') !== 'felix') continue;
            for (const nested of nestedReferences(ann.positional)) {
              if (dsKindOf(nested, 'felix') !== 'felix') continue;
              addExplicit(nested.elements);
              felixDefaults(nested.elements, stringElement(nested.elements, 'name'));
            }
          } else if (ann.name === 'Component') {
            const refText = (ann.elements || {}).reference;
            if (!refText) continue;
            const ck = dsKindOf(ann, null);
            if (ck === 'felix' || ck === 'bnd') continue;
            for (const nested of nestedReferences(refText)) {
              if (dsKindOf(nested, 'osgi') !== 'osgi') continue;
              addExplicit(nested.elements);
            }
          }
        }
        for (const d of info.parsed.definitions || []) {
          if (d.kind !== 'method' && d.kind !== 'variable') continue;
          if (d.local || d.className !== owner.name) continue;
          for (const ann of d.annotationDetails || []) {
            if (ann.name !== 'Reference') continue;
            if (d.kind === 'method') {
              if (d.isConstructor) continue;
              const kind = dsKindOf(ann, owner.osgiKind === 'bnd' ? 'bnd' : 'osgi');
              if (kind !== 'osgi' && kind !== 'bnd') continue;
              const unbind = stringElement(ann.elements, 'unbind');
              if (unbind && unbind !== '-') names.add(unbind);
              else if (!unbind) names.add(derivedUnbind(d.name));
              if (kind === 'osgi') {
                const updated = stringElement(ann.elements, 'updated');
                if (updated && updated !== '-') names.add(updated);
                else if (!updated) names.add(derivedUpdated(d.name));
              }
            } else {
              const kind = dsKindOf(ann,
                owner.osgiKind === 'felix' ? 'felix' : 'generic');
              if (!kind) continue;
              addExplicit(ann.elements);
              if (kind === 'felix') {
                felixDefaults(ann.elements,
                  stringElement(ann.elements, 'name') || d.name);
              }
            }
          }
        }
        if (!names.size) continue;
        markDsMembers({ def: owner, file: f, info }, names, ['method']);
      }
      // Superclass DS annotations under inheritance:
      // bnd does not inspect a component's superclasses
      // by default, so @Activate / @Reference declared
      // in a base class register nothing (the controls
      // above) until the build opts in with
      // -dsannotations-options: inherit (discovery
      // collects the module directories whose .bnd file,
      // pom bundle instructions or Gradle bnd instruction
      // declare it), which makes bnd use the DS
      // annotations in the component's class hierarchy.
      // Felix is the opposite default: @Component's
      // inherit attribute defaults to true, so a plain
      // subclass inherits the service, property and
      // reference declarations of base classes unless
      // it declares inherit = false — the Felix plugin
      // requires each superclass itself to carry
      // @Component, and a superclass that does not ends
      // the walk, so nothing above it is inherited
      // through it; bnd requires no such thing. The
      // inherited members are framework-invoked under
      // the same accessibility table as descriptor-named
      // members (a private @Activate in a base class is
      // still not callable on the component instance),
      // and an inherited @Reference names its companions
      // exactly as an own one does. Measured first on
      // hidden_files/ds-inherit-optin-2026-12-24/ (16
      // packages at HEAD 4b4d1c2) and
      // hidden_files/felix-inherit-default-2026-12-24/
      // (15 packages at HEAD 6a613b8): every inheriting
      // shape graded exactly like its no-inherit
      // control, 0 false SAFE.
      for (const owner of info.parsed.definitions || []) {
        if (owner.kind !== 'class' || !owner.osgiComponent) continue;
        const felixInherit = owner.osgiKind === 'felix'
          && (owner.annotationDetails || []).some((ann) => ann.name === 'Component'
            && String((ann.elements || {}).inherit || '').trim() !== 'false');
        const bndInherit = (owner.osgiKind === 'osgi' || owner.osgiKind === 'bnd'
          || owner.osgiKind === 'component')
          && [...(discovery.dsInheritDirs || [])]
            .some((dir) => f.startsWith(dir + path.sep));
        if (!felixInherit && !bndInherit) continue;
        const ownerEntry = { def: owner, file: f, info };
        const names = new Set();
        const addExplicit = (elements) => {
          if (elements && /LOOKUP/.test(elements.strategy || '')) return;
          for (const key of ['bind', 'unbind', 'updated']) {
            const v = stringElement(elements, key);
            if (v && v !== '-') names.add(v);
          }
        };
        const felixDefaults = (elements, refName) => {
          if (!refName) return;
          if (elements && /LOOKUP/.test(elements.strategy || '')) return;
          const cap = refName[0].toUpperCase() + refName.slice(1);
          if (!stringElement(elements, 'bind')) {
            names.add(`bind${cap}`);
            names.add(`bind${refName}`);
          }
          if (!stringElement(elements, 'unbind')) {
            names.add(`unbind${cap}`);
            names.add(`unbind${refName}`);
          }
        };
        let felixBlocked = false;
        for (const level of hierarchyLevels(ownerEntry).slice(1)) {
          if (felixInherit && felixBlocked) break;
          let levelBlocked = false;
          for (const entry of level) {
            if (felixInherit && !(entry.def.annotationDetails || []).some(
              (ann) => ann.name === 'Component'
                && dsKindIn(ann, entry.info, null) === 'felix')) {
              // A superclass that is not a component ends
              // the Felix walk; an interface in the same
              // level does not.
              if (entry.def.classKind !== 'interface_declaration') levelBlocked = true;
              continue;
            }
            for (const ann of entry.def.annotationDetails || []) {
              if (ann.name === 'Reference') {
                if (dsKindIn(ann, entry.info, 'felix') !== 'felix') continue;
                addExplicit(ann.elements);
                felixDefaults(ann.elements, stringElement(ann.elements, 'name'));
              } else if (ann.name === 'References') {
                if (dsKindIn(ann, entry.info, 'felix') !== 'felix') continue;
                for (const nested of nestedReferences(ann.positional)) {
                  if (dsKindIn(nested, entry.info, 'felix') !== 'felix') continue;
                  addExplicit(nested.elements);
                  felixDefaults(nested.elements, stringElement(nested.elements, 'name'));
                }
              } else if (ann.name === 'Component' && bndInherit) {
                const refText = (ann.elements || {}).reference;
                if (!refText) continue;
                const ck = dsKindIn(ann, entry.info, null);
                if (ck === 'felix' || ck === 'bnd') continue;
                for (const nested of nestedReferences(refText)) {
                  if (dsKindIn(nested, entry.info, 'osgi') !== 'osgi') continue;
                  addExplicit(nested.elements);
                }
              }
            }
            for (const d of entry.info.parsed.definitions || []) {
              if (d.kind !== 'method' && d.kind !== 'variable') continue;
              if (d.local || d.className !== entry.def.name) continue;
              for (const ann of d.annotationDetails || []) {
                if (!DS_MEMBER_ANNOTATIONS.has(ann.name)) continue;
                const kind = dsKindIn(ann, entry.info,
                  ann.name === 'Reference' && d.kind === 'method'
                    ? (owner.osgiKind === 'bnd' ? 'bnd' : 'osgi') : 'generic');
                if (!kind) continue;
                if (dsAccessible(d, entry, ownerEntry, false)) {
                  d.isFrameworkEntry = true;
                  markFrameworkParamsIn(entry.info, d);
                }
                if (ann.name !== 'Reference') continue;
                if (d.kind === 'method') {
                  if (d.isConstructor) continue;
                  if (kind !== 'osgi' && kind !== 'bnd') continue;
                  const unbind = stringElement(ann.elements, 'unbind');
                  if (unbind && unbind !== '-') names.add(unbind);
                  else if (!unbind) names.add(derivedUnbind(d.name));
                  if (kind === 'osgi') {
                    const updated = stringElement(ann.elements, 'updated');
                    if (updated && updated !== '-') names.add(updated);
                    else if (!updated) names.add(derivedUpdated(d.name));
                  }
                } else {
                  addExplicit(ann.elements);
                  if (kind === 'felix') {
                    felixDefaults(ann.elements,
                      stringElement(ann.elements, 'name') || d.name);
                  }
                }
              }
            }
          }
          if (levelBlocked) felixBlocked = true;
        }
        if (names.size) markDsMembers(ownerEntry, names, ['method']);
      }
      // Jenkins also registers a static factory method or
      // a static field carrying @Extension: Hudson calls
      // the factory / reads the field and registers the
      // instance it gets. The enclosing class is the
      // registered unit (main-class-shaped, so what the
      // factory and the instance's methods call stays
      // live); the member itself is framework-invoked,
      // never a finding. A non-static member registers
      // nothing — there is no instance to call it on.
      if (info.parsed.language !== 'java') continue;
      for (const d of info.parsed.definitions || []) {
        if (d.kind !== 'method' && d.kind !== 'variable') continue;
        if (d.local || !d.static || d.visibility === 'private') continue;
        if (d.kind === 'method' && (d.isConstructor || !d.returnType || d.returnType === 'void')) continue;
        if (d.kind === 'variable' && !d.typeName) continue;
        for (const ann of d.annotationDetails || []) {
          const spec = providerSpecOf(ann, imports, info.parsed.packageName);
          if (!spec || (spec.kind !== 'jenkins' && spec.kind !== 'extension')) continue;
          const owner = (info.parsed.definitions || [])
            .find((c) => c.kind === 'class' && c.name === d.className);
          if (!owner || owner.abstractClass) continue;
          if (!owner.topLevelClass && !owner.staticClass) continue;
          d.isFrameworkEntry = true;
          owner.isMainClass = true;
          owner.serviceProvider = spec.name;
          if (!discovery.entries.has(f)) {
            discovery.entries.set(f,
              `@${spec.name} Jenkins extension ${d.kind === 'method' ? 'factory method' : 'field'} (SezPoz index registers it for automatic discovery)`);
          }
          break;
        }
      }
      // Jenkins' method indexes: @Initializer /
      // @Terminator run at startup / shutdown, a
      // @CLIMethod is a CLI command, and a @CLIResolver
      // resolves the instance a command runs on — all
      // discovered from the SezPoz index, so no caller
      // names them. The method is framework-invoked and
      // its owner registers main-class-shaped, like the
      // @Extension factory form above. An instance
      // initializer/terminator is invoked on the
      // extension instance, so it registers only when
      // @Extension already registers its owner; a static
      // one stands alone, abstract owner included. A
      // @CLIMethod without its command name registers no
      // command, and a resolver must be static and return
      // the instance it resolves. A private method is
      // never invoked reflectively by these finders.
      const METHOD_ENTRY_REASONS = {
        initializer: '@Initializer Jenkins initializer (SezPoz index registers it to run at startup)',
        terminator: '@Terminator Jenkins terminator (SezPoz index registers it to run at shutdown)',
        'cli-method': '@CLIMethod Jenkins CLI command (SezPoz index registers it for automatic discovery)',
        'cli-resolver': '@CLIResolver Jenkins CLI resolver (SezPoz index registers it for automatic discovery)',
      };
      for (const d of info.parsed.definitions || []) {
        if (d.kind !== 'method' || d.local || d.isConstructor) continue;
        if (d.visibility === 'private') continue;
        for (const ann of d.annotationDetails || []) {
          const spec = specOf(JENKINS_METHOD_ANNOTATIONS, ann, imports, info.parsed.packageName);
          if (!spec) continue;
          const owner = (info.parsed.definitions || [])
            .find((c) => c.kind === 'class' && c.name === d.className);
          if (!owner) continue;
          if (spec.kind === 'initializer' || spec.kind === 'terminator') {
            if (!d.static && !owner.serviceProvider) continue;
          } else if (spec.kind === 'cli-method') {
            const name = String((ann.elements || {}).name || '').trim();
            if (!name || name === '""' || name === "''") continue;
          } else if (spec.kind === 'cli-resolver') {
            if (!d.static || !d.returnType || d.returnType === 'void') continue;
          }
          d.isFrameworkEntry = true;
          owner.isMainClass = true;
          if (!owner.serviceProvider) owner.serviceProvider = spec.name;
          if (!discovery.entries.has(f)) {
            discovery.entries.set(f, METHOD_ENTRY_REASONS[spec.kind]);
          }
          break;
        }
      }
      // Stapler databinding and web methods: Jenkins
      // constructs a Describable through its single public
      // @DataBoundConstructor and then calls its public
      // @DataBoundSetter methods for the optional fields —
      // from form submission, Pipeline step invocation and
      // Configuration-as-Code alike, all reflective, with
      // no call site naming either. A public @WebMethod is
      // bound to HTTP by name and a public
      // @JavaScriptMethod (org.kohsuke.stapler.bind) is
      // callable from client-side JavaScript proxies the
      // same way. Measured first on
      // hidden_files/stapler-databound-2026-12-23/ (9
      // packages at HEAD ca0af83): the databound class
      // reported the 11-finding unannotated control and
      // the web-method shapes kept their method and Helper
      // cascade REVIEW, 0 false SAFE; a nested @Extension
      // DescriptorImpl registered the file but did not
      // root the outer class's databound members.
      // Provenance mirrors the indexes above (fully
      // qualified, single-type, wildcard or bare; a
      // same-named local annotation, javax.jws @WebMethod
      // or an import of JavaScriptMethod from
      // org.kohsuke.stapler instead of .bind registers
      // nothing). Databinding registers main-class-shaped
      // only on a concrete public class (nested only
      // static) whose constructor is public — Stapler
      // instantiates it by name; a lone @DataBoundSetter
      // without a databound constructor registers
      // nothing, since nothing constructs the class for
      // Stapler to set fields on. A web method's owner is
      // reached by URL traversal from a live object, so
      // it need not be instantiable by name, but the
      // method itself must be public and non-static.
      // The bare doXxx convention and @RequirePOST alone
      // register nothing: dispatch needs a URL-reachable
      // object plus routability rules this scan cannot
      // prove. Parameters of a framework-invoked member
      // are form fields Stapler binds by name, never
      // unused-parameter findings.
      const staplerOwnerOf = (d) => (info.parsed.definitions || [])
        .find((c) => c.kind === 'class' && c.name === d.className);
      for (const d of info.parsed.definitions || []) {
        if (d.kind !== 'method' || d.local || !d.isConstructor) continue;
        if (d.visibility !== 'public') continue;
        for (const ann of d.annotationDetails || []) {
          const spec = specOf(STAPLER_ANNOTATIONS, ann, imports, info.parsed.packageName);
          if (!spec || spec.kind !== 'databound-ctor') continue;
          const owner = staplerOwnerOf(d);
          if (!owner || owner.abstractClass || owner.visibility !== 'public') continue;
          if (owner.classKind !== 'class_declaration') continue;
          if (!owner.topLevelClass && !owner.staticClass) continue;
          d.isFrameworkEntry = true;
          markFrameworkParams(d);
          owner.isMainClass = true;
          owner.staplerDatabound = true;
          if (!discovery.entries.has(f)) {
            discovery.entries.set(f,
              '@DataBoundConstructor Stapler databinding (Jenkins constructs it from form and Pipeline data)');
          }
          break;
        }
      }
      for (const d of info.parsed.definitions || []) {
        if (d.kind !== 'method' || d.local || d.isConstructor) continue;
        if (d.visibility !== 'public' || d.static || d.anonymousClass) continue;
        for (const ann of d.annotationDetails || []) {
          const spec = specOf(STAPLER_ANNOTATIONS, ann, imports, info.parsed.packageName);
          if (!spec || spec.kind === 'databound-ctor') continue;
          const owner = staplerOwnerOf(d);
          if (!owner || owner.classKind !== 'class_declaration') continue;
          if (spec.kind === 'databound-setter' && !owner.staplerDatabound) continue;
          d.isFrameworkEntry = true;
          markFrameworkParams(d);
          owner.isMainClass = true;
          if (!discovery.entries.has(f)) {
            discovery.entries.set(f, spec.kind === 'databound-setter'
              ? '@DataBoundConstructor Stapler databinding (Jenkins constructs it from form and Pipeline data)'
              : spec.kind === 'web-method'
                ? '@WebMethod Stapler web method (bound to HTTP by name)'
                : '@JavaScriptMethod Stapler JavaScript method (callable from client-side proxies)');
          }
          break;
        }
      }
    }
  }

  // Nuxt package lookup + alias resolution (batches 115/116): a
  // file's Nuxt package is its NEAREST package when that package
  // is a Nuxt app — a plain package nested inside a Nuxt repo is
  // ordinary code, and a Nuxt package nested inside a plain repo
  // still resolves its own files. The alias map comes from
  // discover.js (defaults ~/@ -> srcDir, ~~/@@ -> rootDir,
  // #shared / #server, plus the config's own `alias` entries).
  // On a fresh clone the generated .nuxt/tsconfig.json does not
  // exist, so tsconfig `paths` cannot carry these — the alias
  // resolution below is what makes `~/lib/x` an edge.
  const nuxtPackages = discovery.nuxtPackages || [];
  const nuxtPkgByDir = new Map(nuxtPackages.map((p) => [p.dir, p]));
  // Batch 117: a module package's runtime files run inside
  // the consuming app, so their Nuxt package is the consumer
  // — ~/ aliases and auto-import credit resolve in the app's
  // merged registry, exactly as Nuxt executes them.
  const nuxtModulePkgByDir = new Map((discovery.nuxtModulePackages || []).map((p) => [p.dir, p]));
  const nuxtManifestDirs = discovery.manifestDirs || new Set();
  const nuxtScanRoot = discovery.root || root;
  const nuxtPackageFor = (abs) => {
    let dir = path.dirname(abs);
    for (;;) {
      if (nuxtPkgByDir.has(dir)) return nuxtPkgByDir.get(dir);
      const modulePkg = nuxtModulePkgByDir.get(dir);
      if (modulePkg && modulePkg.consumers.length) {
        const consumer = nuxtPkgByDir.get(modulePkg.consumers[0]);
        if (consumer) return consumer;
      }
      if (nuxtManifestDirs.has(dir)) return null;
      if (dir === nuxtScanRoot || path.dirname(dir) === dir) return null;
      dir = path.dirname(dir);
    }
  };
  const resolveNuxtAlias = (fromFile, source) => {
    if (!nuxtPackages.length || !source) return null;
    const pkg = nuxtPackageFor(fromFile);
    if (!pkg || !pkg.aliases) return null;
    const keys = [...pkg.aliases.keys()].sort((a, b) => b.length - a.length);
    for (const key of keys) {
      if (source === key) return resolveFromBase(pkg.aliases.get(key), existingFiles);
      if (source.startsWith(`${key}/`)) {
        return resolveFromBase(path.join(pkg.aliases.get(key), source.slice(key.length + 1)), existingFiles);
      }
    }
    return null;
  };

  // --- import edges ---
  const importers = new Map(); // file -> Set<file> that import it
  const importsByFile = new Map(); // file -> [{ target, source, names }]
  const externalDeps = new Map(); // bare specifier -> Set<file>
  for (const [f, info] of files) {
    if (!info.parsed) continue;
    const edges = [];
    for (const imp of info.parsed.imports) {
      // Python relative imports resolve to one edge per module they bind
      // (see resolvePyRelative). They must be handled before the
      // startsWith('.') branch below: a relative source like ".core"
      // is not a JS-style relative path.
      if (imp.fromImport && imp.relative) {
        for (const t of resolvePyRelative(f, imp.source, imp.names, imp.level || 1, existingFiles, files)) {
          edges.push({ target: t.target, source: imp.source, names: t.names, range: imp.range, reExport: Boolean(imp.reExport) });
          if (!importers.has(t.target)) importers.set(t.target, new Set());
          importers.get(t.target).add(f);
        }
        continue;
      }
      let target = null;
      if (imp.source.startsWith('.')) {
        target = resolveRelative(f, imp.source, existingFiles);
      } else if (info.language === 'py' && imp.source) {
        // Python: a bare module name usually means a sibling file.
        // discovery.root is the absolute scan root: the raw root
        // argument may be relative (library callers), and a relative
        // root would make the boundary walk below match nothing — and
        // the old root fallback silently missed for the same reason.
        target = resolvePyModule(f, imp.source, existingFiles, discovery.root || root, discovery.manifestDirs, discovery.pyPackageDirs, discovery.pyWorkspacePackages);
        if (!target) {
          if (!externalDeps.has(imp.source)) externalDeps.set(imp.source, new Set());
          externalDeps.get(imp.source).add(f);
        }
      } else if (info.language !== 'py' && imp.source) {
        // Subpath imports first: a `#name` resolves through the
        // nearest package.json `imports` map, never to an npm package
        // or a tsconfig alias — a `#` specifier is neither a workspace
        // package name nor a paths pattern.
        if (imp.source.startsWith('#')) {
          target = resolveSubpathImport(f, imp.source, discovery.subpathImports, existingFiles);
          // Nuxt's #shared / #server aliases (batch 116) are not
          // package.json subpath imports; they resolve through
          // the Nuxt alias map when the subpath map misses.
          if (!target) target = resolveNuxtAlias(f, imp.source);
        } else {
          // Workspace self-reference first: the repo's own package name
          // resolves to its source, never to an npm install (FP-8).
          // Nuxt aliases (~/, @/, ~~/, @@/, config `alias`) next
          // (batch 116): the build resolves them, while a
          // tsconfig `paths` entry is only the type-level mirror.
          // tsconfig/jsconfig `paths` aliases (`@/lib/...`): the standard
          // Next.js / Vite / monorepo import style. A bare specifier that
          // is neither is an external dependency (npm package).
          target = resolveWorkspaceSelfRef(imp.source, workspacePackages, existingFiles);
          if (!target) target = resolveNuxtAlias(f, imp.source);
          if (!target) target = resolveAlias(f, imp.source, tsAliases, existingFiles);
        }
        if (!target) {
          if (!externalDeps.has(imp.source)) externalDeps.set(imp.source, new Set());
          externalDeps.get(imp.source).add(f);
        }
      }
      if (target) {
        edges.push({ target, source: imp.source, names: imp.names, range: imp.range, reExport: Boolean(imp.reExport) });
        if (!importers.has(target)) importers.set(target, new Set());
        importers.get(target).add(f);
        if (info.language === 'py' && imp.fromImport) {
          // `from pkg import sub` binds the submodule pkg/sub, not an
          // attribute of pkg/__init__.py — unless the package defines
          // the name itself. Without this edge the submodule looks dead.
          const targetInfo = files.get(target);
          const defined = new Set((targetInfo && targetInfo.parsed ? targetInfo.parsed.definitions : []).map((d) => d.name));
          const targetDir = path.dirname(target);
          for (const n of imp.names || []) {
            if (n.imported === '*' || defined.has(n.imported)) continue;
            const sub = pyModuleFile(path.join(targetDir, n.imported), existingFiles);
            if (sub && sub !== target) {
              edges.push({ target: sub, source: imp.source, names: [n], range: imp.range, reExport: Boolean(imp.reExport) });
              if (!importers.has(sub)) importers.set(sub, new Set());
              importers.get(sub).add(f);
            }
          }
        }
      }
    }
    // Dynamic import() targets are real edges too — a file loaded only
    // via import() is live, not dead. Aliases, workspace
    // self-references and subpath imports apply here as well.
    for (const dyn of info.parsed.dynamicImports || []) {
      const target = dyn.startsWith('.')
        ? resolveRelative(f, dyn, existingFiles)
        : dyn.startsWith('#')
          ? (resolveSubpathImport(f, dyn, discovery.subpathImports, existingFiles)
            || resolveNuxtAlias(f, dyn))
          : (resolveWorkspaceSelfRef(dyn, workspacePackages, existingFiles)
            || resolveNuxtAlias(f, dyn)
            || resolveAlias(f, dyn, tsAliases, existingFiles));
      if (target) {
        edges.push({ target, source: dyn, names: [], range: null, dynamic: true });
        if (!importers.has(target)) importers.set(target, new Set());
        importers.get(target).add(f);
      }
    }
    importsByFile.set(f, edges);
  }

  // --- Platform-variant and native-implementation edges ---
  // An import edge to Button.js also loads its platform variants
  // (Button.ios.js and friends, see PLATFORM_SEGMENTS), and an
  // entry file's variants load the same way (index.native.js is
  // the native entry beside index.js). A variant with no import
  // of its base name and no JVM sibling stays uncredited: an
  // orphan Widget.ios.js is still dead. Separately, a
  // Platform.native.js beside Platform.java / Platform.kt is the
  // J2CL/GWT native implementation of that class, loaded by
  // naming convention (guava's guava-gwt super-source graded
  // file SAFE on the 2026-12-30 bench) — an edge from the JVM
  // file, so the native file lives and dies with its class.
  {
    const variantFilesOf = (target) => {
      const dir = path.dirname(target);
      const base = path.basename(target);
      const ext = JS_EXTS.find((e) => base.endsWith(e));
      if (!ext) return [];
      let stem = base.slice(0, -ext.length);
      const seg = PLATFORM_SEGMENTS.find((s) => stem.endsWith(`.${s}`));
      if (seg) stem = stem.slice(0, -(seg.length + 1));
      const out = [];
      for (const s of PLATFORM_SEGMENTS) {
        for (const e of JS_EXTS) out.push(path.join(dir, `${stem}.${s}${e}`));
      }
      // The plain counterparts too: resolution may land on a
      // variant first (Button.ios.js before Button/index.js),
      // and the generic file is what other platforms load.
      for (const e of JS_EXTS) out.push(path.join(dir, `${stem}${e}`));
      for (const e of JS_EXTS) out.push(path.join(dir, stem, `index${e}`));
      // The directory form of the same module: Button.js beside
      // Button/index.ios.js, and Button/index.js beside
      // Button.ios.js.
      if (stem === 'index') {
        const parent = path.dirname(dir);
        const name = path.basename(dir);
        for (const s of PLATFORM_SEGMENTS) {
          for (const e of JS_EXTS) out.push(path.join(parent, `${name}.${s}${e}`));
        }
      } else {
        for (const s of PLATFORM_SEGMENTS) {
          for (const e of JS_EXTS) out.push(path.join(dir, stem, `index.${s}${e}`));
        }
      }
      return out.filter((c) => c !== target && existingFiles.has(c) && files.has(c));
    };
    const addVariantEdge = (referrer, target, names, source) => {
      if (!importsByFile.has(referrer)) importsByFile.set(referrer, []);
      const edges = importsByFile.get(referrer);
      if (edges.some((e) => e.target === target)) return;
      edges.push({ target, source, names: names || [], range: null, platformVariant: true });
      if (!importers.has(target)) importers.set(target, new Set());
      importers.get(target).add(referrer);
    };
    for (const [referrer, edges] of [...importsByFile]) {
      for (const e of [...edges]) {
        for (const v of variantFilesOf(e.target)) addVariantEdge(referrer, v, e.names, e.source);
      }
    }
    for (const entry of discovery.entries.keys()) {
      for (const v of variantFilesOf(entry)) addVariantEdge(entry, v, [], 'platform-variant-entry');
    }
    for (const f of files.keys()) {
      const m = /^(.*)\.native(\.(?:js|jsx|ts|tsx|mts|cts|mjs|cjs))$/.exec(f);
      if (!m) continue;
      for (const jvmExt of ['.java', '.kt', '.kts']) {
        const sibling = m[1] + jvmExt;
        if (existingFiles.has(sibling) && files.has(sibling)) {
          addVariantEdge(sibling, f, [], 'native-implementation');
          break;
        }
      }
    }
  }

  // --- Nuxt auto-import name credit (batches 115/116) ---
  // Nuxt registers composables/, utils/ and server/utils/ exports
  // and components/ files by NAME: app/server code uses them with
  // no import statement, so the import graph alone grades a live
  // auto-imported util SAFE (measured 2026-12-16: the probe's
  // server util `formatServer`, called from parsed .ts, graded
  // file + symbol SAFE; app names called from .vue reached only
  // REVIEW through the raw-text string net). The credit is an
  // import edge in everything but source text: this section
  // registers each candidate's exported names, then adds an edge
  // from every referrer that bare-references a registered name,
  // so reachability, symbol usage and the dead-file cascade treat
  // an auto-import exactly like a written import — a candidate
  // referenced only by a dead file still surfaces SAFE in the
  // cascade, and an unreferenced candidate surfaces at once. It
  // is deliberately NOT an entry directory (batch 114's ruling):
  // entry status would hide genuinely unused candidates.
  //
  // Registration (per Nuxt package, from src/discover.js
  // nuxtPackages — the same gate, srcDir rule and config reading
  // as batches 114/116): top-level and */index files of
  // srcDir/composables, srcDir/utils and srcDir/types register
  // their named exports under their export names and a default
  // export under the camelCase filename (`format-price.ts` ->
  // `formatPrice`); a candidate's re-exports register the
  // re-exported names against the defining file (the index
  // re-export shape Nuxt documents for nesting). server/utils
  // and server/types register the same way into a separate
  // server map: Nitro auto-imports server names into server
  // code only, so an app file naming a server util (or a server
  // file naming a composable) earns no credit. shared/utils and
  // shared/types register into BOTH maps (batch 116, verified
  // on nuxt.com/docs/directory-structure/shared: shared code is
  // auto-imported in the Vue app and the Nitro server; on Nuxt 3
  // only with future.compatibilityVersion: 4, which discover.js
  // encodes as sharedAutoImport). Extra scan directories from
  // imports.dirs / nitro.imports.dirs register the same way (a
  // `/**` glob recursively, a plain directory at its top level).
  // components/ files register under their path-prefixed
  // PascalCase name (`base/MyButton.vue` -> `BaseMyButton`; a
  // `global/` prefix registers with and without it), and a
  // `Lazy` prefix on a reference resolves to the same component.
  // Custom components dirs (components.dirs) register with their
  // prefix / pathPrefix rules; `components.dirs: []` registers
  // none. Two candidates registering one name both take the
  // credit: Nuxt itself rejects the conflict at build time, and
  // crediting both is the direction that never deletes live code.
  //
  // Referrers: a bare reference (parsed.bareReferences — values,
  // type names and JSX names, never a member name, so
  // `helpers.formatServer()` earns nothing) in a parsed JS/TS or
  // .vue file of the same package, unless the referrer binds the
  // name itself (an import local or a top-level definition
  // shadows the auto-import, exactly as unimport leaves it
  // alone; a .vue file's bound names come from parse-vue.js,
  // script bindings plus v-for / slot locals). nuxt.config.* is
  // not a referrer: the config loads before the auto-import
  // transform exists. Component tags in a .vue template and
  // bare references naming a component add an edge to the
  // component file itself (.vue or JS), so reachability flows
  // from entries through rendered components exactly as through
  // imports — a component nobody renders stays unreachable and
  // surfaces as a dead file, and a util used only inside it
  // cascades with it.
  //
  // Config switches (batch 116): imports.autoImport: false (and
  // nitro.imports.autoImport for the server map) disables the
  // implicit credit — the names are still registered, because an
  // explicit `import { useCounter } from '#imports'` resolves
  // through the same registry and credits its names (likewise
  // '#imports/server' and '#components'). imports.scan: false
  // disables the project scan itself, so nothing registers.
  if (nuxtPackages.length > 0) {
    const isUnderDir = (abs, dir) => abs.startsWith(dir + path.sep);
    const isTopOrIndex = (abs, baseDir) => {
      const rel = path.relative(baseDir, abs);
      if (!rel || rel.startsWith('..')) return false;
      const parts = rel.split(path.sep);
      if (parts.length === 1) return true;
      return parts.length === 2 && path.basename(abs, path.extname(abs)) === 'index';
    };
    const camelCaseStem = (abs) => {
      let stem = path.basename(abs, path.extname(abs));
      if (stem === 'index') stem = path.basename(path.dirname(abs));
      const parts = stem.split(/[^A-Za-z0-9$]+/).filter(Boolean);
      if (parts.length === 0) return '';
      return parts[0][0].toLowerCase() + parts[0].slice(1)
        + parts.slice(1).map((p) => p[0].toUpperCase() + p.slice(1)).join('');
    };
    const defaultLocalOf = (file) => {
      const info = files.get(file);
      if (!info || !info.parsed) return null;
      const def = (info.parsed.definitions || []).find((d) => d.isDefault);
      return def ? def.name : null;
    };
    const validLocalOf = (file, local) => {
      if (!local || local === 'default') return null;
      const info = files.get(file);
      if (!info || !info.parsed) return null;
      return (info.parsed.definitions || []).some((d) => d.name === local) ? local : null;
    };
    // Resolve an export name to the file and local definition that
    // provide it, following re-export edges (the index shape:
    // `export { useFlag } from './nested/use-flag'`, `export *`).
    const resolveExportLocal = (file, exportName, seen = new Set()) => {
      if (!file || seen.has(file)) return null;
      seen.add(file);
      const info = files.get(file);
      if (!info || !info.parsed) return null;
      for (const e of info.parsed.exports || []) {
        if (e.reExport) continue;
        if (exportName === 'default') {
          if (e.isDefault || e.kind === 'default') return { file, local: defaultLocalOf(file) };
        } else if (e.name === exportName) {
          return { file, local: validLocalOf(file, e.local || e.name) };
        }
      }
      for (const edge of importsByFile.get(file) || []) {
        if (!edge.reExport) continue;
        for (const n of edge.names || []) {
          if (n.imported === '*' && n.local === '*') {
            if (exportName === 'default') continue;
            const hit = resolveExportLocal(edge.target, exportName, seen);
            if (hit) return hit;
          } else if (n.local === exportName) {
            const hit = resolveExportLocal(edge.target, n.imported, seen);
            if (hit) return hit;
            return { file: edge.target, local: null };
          }
        }
      }
      return null;
    };
    const collectExportNames = (file, seen = new Set(), out = new Set()) => {
      if (!file || seen.has(file)) return out;
      seen.add(file);
      const info = files.get(file);
      if (!info || !info.parsed) return out;
      for (const e of info.parsed.exports || []) {
        if (e.reExport || e.isDefault || e.kind === 'default' || e.kind === 'namespace') continue;
        if (e.name) out.add(e.name);
      }
      for (const edge of importsByFile.get(file) || []) {
        if (!edge.reExport) continue;
        for (const n of edge.names || []) {
          if (n.imported === '*' && n.local === '*') collectExportNames(edge.target, seen, out);
          else if (n.local && n.local !== '*') out.add(n.local);
        }
      }
      return out;
    };
    const registerInto = (map, name, target) => {
      if (!name || !target || !target.file) return;
      if (!map.has(name)) map.set(name, []);
      if (!map.get(name).some((t) => t.file === target.file && t.local === target.local)) {
        map.get(name).push(target);
      }
    };
    const registerCandidate = (file, map) => {
      const info = files.get(file);
      if (!info || !info.parsed) return;
      for (const e of info.parsed.exports || []) {
        if (e.reExport || e.kind === 'namespace') continue;
        if (e.isDefault || e.kind === 'default') {
          registerInto(map, camelCaseStem(file), { file, local: defaultLocalOf(file) });
        } else if (e.name) {
          registerInto(map, e.name, { file, local: validLocalOf(file, e.local || e.name) });
        }
      }
      for (const edge of importsByFile.get(file) || []) {
        if (!edge.reExport) continue;
        for (const n of edge.names || []) {
          if (n.imported === '*' && n.local === '*') {
            for (const name of collectExportNames(edge.target)) {
              registerInto(map, name, resolveExportLocal(edge.target, name) || { file: edge.target, local: null });
            }
          } else if (n.local && n.local !== '*') {
            registerInto(map, n.local, resolveExportLocal(edge.target, n.imported) || { file: edge.target, local: null });
          }
        }
      }
    };
    // Per-package maps: app names, server names, components.
    const pkgMaps = new Map();
    for (const pkg of nuxtPackages) {
      pkgMaps.set(pkg, { app: new Map(), server: new Map(), components: new Map() });
    }
    // Batch 117: credit runs over the merged layer stack. A
    // referrer credits names registered by its own package,
    // by every layer in its package's stack, and by every
    // stack its package belongs to (a layer component calling
    // an app composable credits it — Nuxt merges the registry
    // both ways). The top consumer's config switches govern
    // the merged behaviour (c12/defu: the project's scalar
    // wins), so scan / autoImport read from the top record.
    const topOf = (pkg) => nuxtPkgByDir.get(pkg.topDir) || pkg;
    const creditPkgsOf = new Map();
    for (const pkg of nuxtPackages) {
      const dirs = new Set(pkg.stack || [pkg.dir]);
      for (const other of nuxtPackages) {
        if ((other.stack || []).includes(pkg.dir)) {
          for (const d of other.stack) dirs.add(d);
        }
      }
      creditPkgsOf.set(pkg, [...dirs].map((d) => nuxtPkgByDir.get(d)).filter(Boolean));
    }
    const mergedTargets = (pkg, mapKey, name) => {
      const out = [];
      for (const p of creditPkgsOf.get(pkg) || [pkg]) {
        const targets = pkgMaps.get(p)[mapKey].get(name);
        if (targets) out.push(...targets);
      }
      return out.length ? out : null;
    };
    const registerComponent = (pkg, entry, abs) => {
      const rel = path.relative(entry.dir, abs);
      if (!rel || rel.startsWith('..')) return;
      const parts = rel.split(path.sep);
      // A `.client` / `.server` suffix selects where the component
      // renders, not its name (Comments.client.vue -> Comments).
      parts[parts.length - 1] = path.basename(abs, path.extname(abs)).replace(/\.(client|server)$/, '');
      if (parts[parts.length - 1] === 'index') parts.pop();
      // Grouping directories `(foo)` organise files without
      // joining the name (nuxt.com/docs/directory-structure/
      // app/components).
      const named = parts.filter((p) => !/^\(.*\)$/.test(p));
      if (named.length === 0) return;
      // The name is the path in PascalCase with duplicate segments
      // removed (same source): base/BaseCard.vue is BaseCard, not
      // BaseBaseCard, and base/foo/FooButton.vue is BaseFooButton.
      // pathPrefix: false drops the directory segments; a config
      // prefix joins in front of the name.
      const wordsOf = (part) => {
        const words = [];
        for (const seg of part.split(/[^A-Za-z0-9$]+/).filter(Boolean)) {
          for (const w of seg.match(/[A-Z]+(?![a-z])|[A-Z][a-z0-9]*|[a-z][a-z0-9]*/g) || [seg]) words.push(w);
        }
        return words;
      };
      const componentName = (segments) => {
        const words = [];
        for (const seg of segments) {
          for (const w of wordsOf(seg)) {
            if (words.length > 0 && words[words.length - 1].toLowerCase() === w.toLowerCase()) continue;
            words.push(w);
          }
        }
        return words.map((w) => w[0].toUpperCase() + w.slice(1)).join('');
      };
      const isVue = path.extname(abs).toLowerCase() === '.vue';
      const target = { file: abs, isVue, local: isVue ? null : defaultLocalOf(abs) };
      const maps = pkgMaps.get(pkg);
      const segments = entry.pathPrefix === false ? named.slice(-1) : named;
      const prefixWords = entry.prefix ? wordsOf(entry.prefix) : [];
      const namedWithPrefix = (segs) => componentName([...prefixWords, ...segs]);
      registerInto(maps.components, namedWithPrefix(segments), target);
      if (named[0] === 'global' && named.length > 1) {
        registerInto(maps.components, namedWithPrefix(named.slice(1)), target);
      }
    };
    for (const [f, info] of files) {
      if (info.language !== 'js' || !info.parsed) continue;
      const pkg = nuxtPackageFor(f);
      if (!pkg) continue;
      const maps = pkgMaps.get(pkg);
      const isJs = JS_EXTS.includes(info.ext);
      if (isJs) {
        const scanDirs = (dirs, map) => {
          for (const entry of dirs) {
            if (entry.recursive ? isUnderDir(f, entry.dir) : isTopOrIndex(f, entry.dir)) {
              registerCandidate(f, map);
            }
          }
        };
        const top = topOf(pkg);
        if (top.scan !== false) {
          if (isTopOrIndex(f, path.join(pkg.srcDir, 'composables'))
            || isTopOrIndex(f, path.join(pkg.srcDir, 'utils'))
            || isTopOrIndex(f, path.join(pkg.srcDir, 'types'))) {
            registerCandidate(f, maps.app);
          }
          scanDirs(pkg.importsDirs || [], maps.app);
          if (top.sharedAutoImport !== false
            && (isTopOrIndex(f, path.join(pkg.sharedDir, 'utils'))
              || isTopOrIndex(f, path.join(pkg.sharedDir, 'types')))) {
            registerCandidate(f, maps.app);
          }
        }
        if (top.serverScan !== false) {
          if (isTopOrIndex(f, path.join(pkg.serverDir, 'utils'))
            || isTopOrIndex(f, path.join(pkg.serverDir, 'types'))) {
            registerCandidate(f, maps.server);
          }
          scanDirs(pkg.nitroImportsDirs || [], maps.server);
          // Batch 117: a module's addServerScanDir registers
          // its server utils/types like the app's own.
          for (const scanDir of pkg.serverScanDirs || []) {
            if (isTopOrIndex(f, path.join(scanDir, 'utils'))
              || isTopOrIndex(f, path.join(scanDir, 'types'))) {
              registerCandidate(f, maps.server);
            }
          }
          if (top.sharedAutoImport !== false
            && (isTopOrIndex(f, path.join(pkg.sharedDir, 'utils'))
              || isTopOrIndex(f, path.join(pkg.sharedDir, 'types')))) {
            registerCandidate(f, maps.server);
          }
        }
      }
      for (const entry of pkg.componentsDirs || []) {
        if (isUnderDir(f, entry.dir)) registerComponent(pkg, entry, f);
      }
    }
    // Batch 117: explicit module registrations (addImports /
    // addServerImports / addComponent in a local module)
    // register their names directly — the name may be an
    // alias (`as`) or differ from the filename, which no
    // directory scan can express. A 'default' local registers
    // under the camelCase filename, as unimport derives it.
    for (const pkg of nuxtPackages) {
      const maps = pkgMaps.get(pkg);
      for (const imp of pkg.moduleImports || []) {
        const regName = imp.name === 'default' ? camelCaseStem(imp.file) : imp.name;
        registerInto(maps.app, regName, resolveExportLocal(imp.file, imp.local) || { file: imp.file, local: null });
      }
      for (const imp of pkg.moduleServerImports || []) {
        const regName = imp.name === 'default' ? camelCaseStem(imp.file) : imp.name;
        registerInto(maps.server, regName, resolveExportLocal(imp.file, imp.local) || { file: imp.file, local: null });
      }
      for (const comp of pkg.moduleComponents || []) {
        const isVue = path.extname(comp.file).toLowerCase() === '.vue';
        const resolved = resolveExportLocal(comp.file, comp.exportName);
        registerInto(maps.components, comp.name, {
          file: comp.file,
          isVue,
          local: isVue ? null : (resolved ? resolved.local : null),
        });
      }
    }
    const componentTargetsFor = (pkg, name) => {
      const direct = mergedTargets(pkg, 'components', name);
      if (direct) return direct;
      if (name.startsWith('Lazy')) return mergedTargets(pkg, 'components', name.slice(4));
      return null;
    };
    // --- credit edges ---
    const autoEdgeKeys = new Set();
    const addAutoEdge = (referrer, target, local, autoName) => {
      if (!target || referrer === target) return;
      const key = `${referrer}\0${target}\0${local || ''}`;
      if (autoEdgeKeys.has(key)) return;
      autoEdgeKeys.add(key);
      if (!importsByFile.has(referrer)) importsByFile.set(referrer, []);
      importsByFile.get(referrer).push({
        target,
        source: 'nuxt-auto-import',
        names: local ? [{ imported: local, local: autoName, kind: 'named' }] : [],
        range: null,
        autoImport: true,
      });
      if (!importers.has(target)) importers.set(target, new Set());
      importers.get(target).add(referrer);
    };
    const addComponentEdge = (referrer, target, name) => {
      // A component edge carries the default-export name for a JS
      // component (its symbol usage) and no name for a .vue
      // component (the file itself is the unit). The edge is an
      // import in everything but source text, so reachability
      // and the dead-file cascade treat a rendered component as
      // imported by its renderer.
      if (target.isVue) addAutoEdge(referrer, target.file, null, name);
      else addAutoEdge(referrer, target.file, target.local, name);
    };
    for (const [f, info] of files) {
      if (info.language !== 'js' || !info.parsed) continue;
      if (!JS_EXTS.includes(info.ext) && info.ext !== '.vue') continue;
      if (/^nuxt\.config\./.test(path.basename(f))) continue;
      const pkg = nuxtPackageFor(f);
      if (!pkg) continue;
      const bound = new Set();
      for (const imp of info.parsed.imports || []) for (const n of imp.names || []) bound.add(n.local);
      if (info.ext === '.vue') {
        for (const name of info.parsed.vueBoundNames || []) bound.add(name);
      } else {
        // Only bindings a bare identifier can resolve to shadow
        // the auto-import: a method or class member of the same
        // name binds nothing at module scope (`useThing()` never
        // calls `Holder.useThing`), so it must not block the
        // credit.
        for (const d of info.parsed.definitions || []) {
          if (!d.local && d.kind !== 'method' && !d.className) bound.add(d.name);
        }
      }
      // Server scope (batch 117): the package's own server
      // directory, plus every server scope its merged stack
      // and its modules registered — a layer's server file
      // and a module's runtime server handler run in Nitro,
      // where server names auto-import and app names do not.
      const inServer = (creditPkgsOf.get(pkg) || [pkg]).some((p) => (p.serverScopeFiles || []).includes(f)
        || (p.serverScopeDirs || [p.serverDir]).some((d) => isUnderDir(f, d)));
      // Explicit registry imports credit their names even when
      // the implicit transform is off: `import { useCounter }
      // from '#imports'` is the documented explicit form.
      for (const imp of info.parsed.imports || []) {
        const mapKey = imp.source === '#imports' ? 'app'
          : imp.source === '#imports/server' ? 'server'
            : imp.source === '#components' ? 'components'
              : null;
        if (!mapKey) continue;
        for (const n of imp.names || []) {
          const targets = mergedTargets(pkg, mapKey, n.imported);
          if (targets) {
            for (const t of targets) {
              if (mapKey === 'components') addComponentEdge(f, t, n.imported);
              else addAutoEdge(f, t.file, t.local, n.imported);
            }
          }
        }
      }
      const top = topOf(pkg);
      const implicit = inServer
        ? (top.serverAutoImport === null || top.serverAutoImport === undefined ? top.autoImport : top.serverAutoImport)
        : top.autoImport;
      if (implicit !== false) {
        const bare = Array.isArray(info.parsed.bareReferences) ? info.parsed.bareReferences : [...(info.parsed.references || [])];
        for (const name of bare) {
          if (bound.has(name)) continue;
          const targets = mergedTargets(pkg, inServer ? 'server' : 'app', name);
          if (targets) for (const t of targets) addAutoEdge(f, t.file, t.local, name);
          if (!inServer) {
            const compTargets = componentTargetsFor(pkg, name);
            if (compTargets) for (const t of compTargets) addComponentEdge(f, t, name);
          }
        }
      }
      if (!inServer && info.ext === '.vue') {
        for (const name of info.parsed.vueTags || []) {
          const compTargets = componentTargetsFor(pkg, name);
          if (compTargets) for (const t of compTargets) addComponentEdge(f, t, name);
        }
      }
    }
  }


  // --- re-exported modules ---
  // A module bound by name through a re-export — Python
  // `from . import colors as colors` in `__init__.py`, JS
  // `export * as ns from './x'` — is public API of its package, and
  // users reach its contents through the package (`import typer` then
  // `typer.colors.RED`), not through a direct import edge to the module
  // file. reExports maps a re-exporting file to module name -> target
  // file; reExportedFiles is the set of those target files (public API,
  // REVIEW at most — see confidence.js).
  const moduleStem = (f) => {
    const base = path.basename(f, path.extname(f));
    return base === '__init__' ? path.basename(path.dirname(f)) : base;
  };
  const reExports = new Map(); // file -> Map<moduleName, targetFile>
  const reExportedFiles = new Set();
  for (const [f, edges] of importsByFile) {
    for (const e of edges) {
      if (!e.reExport) continue;
      for (const n of e.names || []) {
        // Namespace re-export binds the alias (`export * as ns`);
        // a named re-export binds the module when the imported name is
        // the module's own name (`from . import colors`).
        const modName = n.kind === 'namespace' ? n.local : (n.imported || '').split('.').pop();
        if (!modName || modName === '*') continue;
        if (n.kind !== 'namespace' && modName !== moduleStem(e.target)) continue;
        // A named re-export is a module re-export only when the name
        // is NOT also a symbol the target file defines: `export
        // { helper } from './helper.js'` re-exports the helper
        // function, not the helper module — the names coincide because
        // the function shares the file's stem. `from . import colors`
        // still counts: colors.py defines no symbol named colors.
        // (Trade-off: a module that defines a same-named symbol loses
        // the re-export protection for its other symbols; that shape
        // is rare, and the import edge itself still keeps the module
        // reachable.) When the target failed to parse, keep the old
        // behaviour — treat it as a module re-export.
        if (n.kind !== 'namespace') {
          const targetInfo = files.get(e.target);
          if (targetInfo && targetInfo.parsed
            && (targetInfo.parsed.definitions || []).some((d) => d.name === modName)) continue;
        }
        if (!reExports.has(f)) reExports.set(f, new Map());
        reExports.get(f).set(modName, e.target);
        reExportedFiles.add(e.target);
      }
    }
  }

  // Inverted index: target file -> the files re-exporting it. The
  // confidence grader gates the re-export pin on a LIVE re-exporter
  // (batch 27): a barrel nobody imports is dead, and its target's
  // exports die with it. A target re-exported from several barrels
  // stays pinned while ANY re-exporter is live.
  const reExporters = new Map(); // targetFile -> Set<re-exporterFile>
  for (const [exporter, mods] of reExports) {
    for (const target of mods.values()) {
      if (!reExporters.has(target)) reExporters.set(target, new Set());
      reExporters.get(target).add(exporter);
    }
  }

  // --- reachability from entry points ---
  const reachable = new Set(discovery.entries.keys());
  // Batch 116: .vue files reach through the ordinary channels —
  // Nuxt pages/layouts/app.vue are discovery entries, rendered
  // components take a tag edge from their renderer, and explicit
  // imports edge like any JS import — so no special live-.vue
  // root set is needed here.
  const queue = [...reachable];
  while (queue.length) {
    const cur = queue.pop();
    for (const e of importsByFile.get(cur) || []) {
      if (!reachable.has(e.target)) { reachable.add(e.target); queue.push(e.target); }
    }
  }

  // --- repo-wide string index (for the string-reference pass) ---
  // A mention only counts when it looks like a real dynamic reference,
  // not prose. Code files are searched inside string literals only, and
  // only when the name is the whole string or delimited by code
  // characters (/, ., :, -, _, ...): 'handlers.named' and './named'
  // count, 'a named export is nice' does not. Prose files (.md, .txt)
  // never execute, so they never count. Config / template files
  // (.json, .yaml, .html, ...) keep the raw-text match, because a value
  // there can wire a handler by name ({"handler": "stringOnlyFn"}).
  //
  // Coverage reports are tool output, not references: a Cobertura
  // coverage.xml lists every file it measured (filename="dead.py"),
  // so without this exclusion every covered file would look
  // string-referenced and the coverage demotion would never fire.
  // A JaCoCo report names every method it measured, so the same
  // exclusion covers jacoco*.xml (batch 120: a root jacoco.xml
  // demoted genuinely dead Java methods to REVIEW by string
  // mention). Same rule as src/coverage.js auto-discovery:
  // coverage*.xml / lcov*.info / jacoco*.xml (and the exact names
  // coverage.xml / lcov.info / jacoco.xml). Kover's report.xml is
  // too generic a name for a name-only rule (batch 123: a root
  // report.xml demoted 8 methods by string mention), so XML files
  // are also excluded by content shape — a JaCoCo/Kover report
  // (<sourcefile> + sourcefilename= + <counter type="...">) or a
  // Cobertura report (<class filename="..."> + <line hits="...">)
  // is tool output whatever it is named; a hand-written XML with
  // that exact shape is a coverage report. Kover's canonical
  // report*.xml under a kover/ directory is excluded by path too.
  // The sniff reads each remaining .xml file once (cached); the
  // index build reads it again for the tokens — XML files are few
  // and small next to the code files.
  const coverageSniffCache = new Map();
  const isCoverageReport = (f) => {
    const base = path.basename(f);
    if ((base.startsWith('coverage') || base.startsWith('lcov') || base.startsWith('jacoco')) && /\.(xml|info)$/.test(base)) return true;
    if (/^report.*\.xml$/i.test(base) && f.split(path.sep).some((s) => s.toLowerCase() === 'kover')) return true;
    if (!/\.xml$/i.test(base)) return false;
    if (coverageSniffCache.has(f)) return coverageSniffCache.get(f);
    let result = false;
    try {
      const text = fs.readFileSync(f, 'utf8');
      result = (text.includes('<sourcefile') && text.includes('sourcefilename=') && text.includes('<counter type="'))
        || (/<class\b[^>]*\sfilename="/.test(text) && /<line\b[^>]*\shits="/.test(text));
    } catch (_) { result = false; }
    coverageSniffCache.set(f, result);
    return result;
  };
  // A pre-commit config / hook manifest is parsed in its own
  // language (see preCommitEntries in src/discover.js): a hook
  // that really runs a file registers it as an entry point, and
  // every other path-shaped string in the file — a pygrep regex,
  // a fail message, an entry under a remote repo, a hook name,
  // a files pattern, a comment — runs nothing. The generic
  // mention scan must not also credit those, or a file named
  // only there would grade REVIEW instead of SAFE.
  // A browser-extension manifest.json is parsed in its own
  // language too (see extensionManifestEntries in
  // src/discover.js): a script or page it really loads
  // registers as an entry point, and every other path-shaped
  // string — a description, an icons value, a matches pattern
  // — loads nothing. The gate is the content, not the name: a
  // PWA web-app manifest of the same filename carries no
  // manifest_version and is not suppressed.
  const extensionManifestCache = new Map();
  const isExtensionManifest = (f) => {
    if (path.basename(f) !== 'manifest.json') return false;
    if (extensionManifestCache.has(f)) return extensionManifestCache.get(f);
    let result = false;
    try {
      const parsed = JSON.parse(fs.readFileSync(f, 'utf8'));
      result = parsed && (parsed.manifest_version === 2
        || parsed.manifest_version === 3);
    } catch (_) { result = false; }
    extensionManifestCache.set(f, result);
    return result;
  };
  const isPreCommitFile = (f) => isExtensionManifest(f)
    || /^\.pre-commit-(?:config|hooks)\.ya?ml$/
    .test(path.basename(f))
    // Git-hook runner configs (husky, lefthook, lint-staged,
    // simple-git-hooks, nano-staged) are
    // parsed in their own language too: a command that really
    // runs a file registers it as an entry point, and every
    // other path-shaped string — a staged-file glob, a hook or
    // command name, an env value, a comment — runs nothing.
    // package.json is not suppressed: it carries far more than
    // hook config, and its other mentions stay live.
    || /^(?:\.?lefthook(?:-local)?\.(?:ya?ml|toml|jsonc?)|\.lintstagedrc(?:\.(?:json|ya?ml|js|cjs|mjs))?|lint-staged\.config\.(?:js|cjs|mjs)|\.huskyrc(?:\.(?:json|ya?ml|js))?|husky\.config\.js|\.?simple-git-hooks\.(?:js|cjs|mjs|json)|\.?nano-staged\.(?:js|cjs|mjs|json)|\.nanostagedrc|\.pre-commit\.json)$/
      .test(path.basename(f))
    // VS Code workspace JSON (.vscode/tasks.json, launch.json,
    // settings.json) is parsed in its own language too: a task
    // command or launch program that really runs a file
    // registers it as an entry point (see vscodeEntries in
    // src/discover.js), and every other path-shaped string —
    // a label, detail, comment, env value, problemMatcher,
    // setting or launch name — runs nothing.
    || (f.split(path.sep).includes('.vscode')
      && /\.json$/.test(path.basename(f)))
    // A Storybook main config is parsed in its own language too
    // (see storybookEntries in src/discover.js): a stories glob
    // that really matches a file registers it as an entry point,
    // and every other path-shaped string — an addons or framework
    // name, a glob in a comment — loads nothing. preview/manager
    // are ordinary code Storybook runs, so their strings keep
    // counting like any other module's.
    || (f.split(path.sep).slice(-2, -1)[0] === '.storybook'
      && /^main\.(?:js|mjs|cjs|ts|mts|cts)$/.test(path.basename(f)))
    // Test-runner configs (Cypress, Playwright, Jest, Vitest)
    // are parsed in their own language too (see
    // testRunnerEntries in src/discover.js): a setup/support/spec
    // file the config really loads registers as an entry point,
    // and every other path-shaped string — a baseUrl, a reporter
    // name, a comment — loads nothing.
    || /^(?:cypress|playwright|jest|vitest)(?:\.[\w-]+)?\.config(?:\.[\w-]+)?\.(?:js|mjs|cjs|ts|mts|cts)$/
      .test(path.basename(f))
    // Bundler configs (webpack/Rspack, Vite, Rollup, tsup) are
    // parsed in their own language too (see bundlerEntries in
    // src/discover.js): an entry/input file the config really
    // loads registers as an entry point, and every other
    // path-shaped string — an output filename, a dependOn chunk
    // name, a dev-server open path, a comment — loads nothing.
    || /^(?:webpack|rspack|vite|rollup|tsup)(?:\.[\w-]+)?\.config(?:\.[\w-]+)?\.(?:js|mjs|cjs|ts|mts|cts)$/
      .test(path.basename(f))
    // PM2 ecosystem and nodemon configs are parsed in their own
    // language too (see pm2TextEntries / nodemonEntries in
    // src/discover.js): an app script or exec command that really
    // runs a file registers it as an entry point, and every other
    // path-shaped string — a process name, an env value, a watch
    // or ignore pattern, a comment — runs nothing.
    || /^(?:ecosystem(?:\.config)?\.(?:js|cjs|mjs|json5?|ya?ml)|nodemon\.json)$/
      .test(path.basename(f))
    // Database tooling configs (Prisma, Knex, Sequelize) are
    // parsed in their own language too (see prismaSeedEntries /
    // knexEntries / sequelizeRcEntries in src/discover.js): a
    // seed command or a seeds/migrations directory that really
    // runs a file registers it as an entry point, and every
    // other path-shaped string — a comment, a connection url, a
    // models path — runs nothing.
    || /^(?:prisma7?\.config\.(?:js|cjs|mjs|ts|mts|cts)|knexfile\.(?:js|cjs|mjs|ts|mts|cts)|\.sequelizerc)$/
      .test(path.basename(f))
    // ORM configs (TypeORM ormconfig, MikroORM
    // mikro-orm.config) are parsed in their own language too
    // (see ormEntries in src/discover.js): an entity,
    // migration, subscriber or seeder file the config really
    // loads registers as an entry point, and every other
    // path-shaped string — a comment, a connection url, a
    // cli generation directory — loads nothing. A data-source
    // or Nest module file is ordinary code and is not in
    // this list.
    || /^(?:ormconfig\.(?:js|cjs|mjs|ts|mts|cts|json|ya?ml)|mikro-orm\.config\.(?:js|cjs|mjs|ts|mts|cts))$/
      .test(path.basename(f))
    // Tool configs (ESLint legacy, PostCSS, Babel, Prettier,
    // Stylelint, semantic-release, commitlint) are parsed in
    // their own language too (see
    // toolConfigTextEntries / toolConfigObjectEntries in
    // src/discover.js): a locator that really loads a file
    // registers it as an entry point, and every other
    // path-shaped string — a comment, a settings value, a rule
    // option — loads nothing. Flat eslint.config.* is not in
    // this list: it is ordinary code whose imports credit
    // normally.
    || /^(?:\.(?:eslintrc|babelrc|prettierrc|stylelintrc|postcssrc)(?:\.(?:js|cjs|mjs|ts|mts|cts|json|ya?ml|toml))?|\.(?:releaserc|commitlintrc)(?:\.(?:js|cjs|mjs|ts|mts|cts|json|ya?ml))?|(?:babel|postcss|prettier|stylelint)\.config\.(?:js|cjs|mjs|ts|mts|cts|json)|(?:release|commitlint)\.config\.(?:js|cjs|mjs|ts|mts|cts))$/
      .test(path.basename(f))
    // GraphQL Code Generator configs are parsed in their own
    // language too (see codegenEntries in src/discover.js): a
    // plugin, preset, schema, type-locator, require or hook file
    // the config really loads registers as an entry point, and
    // every other path-shaped string — a documents glob, a
    // generates output key, a watch pattern, a settings value, a
    // comment — loads nothing. The `codegen` block in
    // package.json is not suppressed, like the tool configs.
    || /^codegen\.(?:js|cjs|mjs|ts|mts|cts|json|ya?ml)$/
      .test(path.basename(f))
    // Electron packaging configs (electron-builder.*, forge
    // .config.*) are parsed in their own language too (see
    // electronBuilderTextEntries / forgeTextEntries in
    // src/discover.js): a hook or maker file the config really
    // loads registers as an entry point, and every other
    // path-shaped string — a comment, an icon, a files glob —
    // loads nothing. The `build` and `config.forge` blocks in
    // package.json are not suppressed, like the tool configs,
    // and ordinary main-process code is not in this list: a
    // preload string there is a real mention when the reader
    // cannot resolve it.
    || /^(?:electron-builder\.(?:ya?ml|json5?|toml)|(?:electron-builder|forge)\.config\.(?:js|cjs|mjs|ts|mts|cts))$/
      .test(path.basename(f));
  const PROSE_EXTS = new Set(['.md', '.txt']);
  // Config files that wire code by name: Spring XML, MyBatis mapper
  // XML, application.properties — a member name in one of these is a
  // real reference (Java string-mention downgrade), so they match raw
  // text like .json / .yaml do. Prose files (.md, .txt) never count.
  // Batch 116: .vue left this set — a parsed SFC is searched
  // inside its script/template string literals like any code
  // file, so template prose (`<p>About</p>`) no longer counts
  // as a mention.
  const RAW_MATCH_EXTS = new Set(['.json', '.yaml', '.yml', '.toml', '.html', '.css', '.xml', '.properties']);

  /** True when `name` appears in a string literal as code, not as a word in a sentence. */
  function codeLikeStringMention(literal, name, regexFor = mentionRegExp) {
    const re = regexFor(name, 'g');
    let m;
    while ((m = re.exec(literal)) !== null) {
      // The leading boundary may have consumed one char (scoped names
      // like @scope/pkg); the name itself starts after it.
      const start = m.index + (m[0].length - name.length);
      const end = start + name.length;
      const before = start === 0 ? '' : literal[start - 1];
      const after = end >= literal.length ? '' : literal[end];
      // A quote / string edge, or a non-space character on both sides,
      // means the name sits in code, not in a sentence.
      const beforeOk = before === '' || !/\s/.test(before);
      const afterOk = after === '' || !/\s/.test(after);
      if (beforeOk && afterOk) return true;
    }
    return false;
  }

  /** Dep-aware code-like mention: same shape, but `-` is a name character (see depMentionRegExp). */
  function codeLikeDepMention(literal, name) {
    return codeLikeStringMention(literal, name, depMentionRegExp);
  }

  const textCache = new Map();
  // Static import sources per file, for the string index (batch 31):
  // a string literal that IS an import specifier ('@/components/common/Link',
  // 'react') is consumed by the import statement — the import graph owns
  // it, so it must not also count as a bare-name string mention of a
  // same-named symbol or file. Without this, importing common/Link kept
  // every dead symbol named Link (or `common`, or `components`) at
  // REVIEW. Only static sources are excluded: a dynamic import with a
  // variable (`import(`./${name}`)`, `importlib.import_module(x)`)
  // records no source, so its string stays indexed. Python
  // `importlib.import_module` likewise records no source (parse-py.js
  // sets only `dynamic`).
  const importSourcesByFile = new Map(); // abs file -> Set<source string>
  function importSourcesOf(absFile) {
    if (importSourcesByFile.has(absFile)) return importSourcesByFile.get(absFile);
    const set = new Set();
    const info = files.get(absFile);
    if (info && info.parsed) {
      for (const imp of info.parsed.imports || []) if (imp.source) set.add(imp.source);
      for (const src of info.parsed.dynamicImports || []) set.add(src);
    }
    importSourcesByFile.set(absFile, set);
    return set;
  }
  const stripStringQuotes = (literal) => literal.replace(/^['"`]|['"`]$/g, '');
  function isImportSource(absFile, literal) {
    return importSourcesOf(absFile).has(stripStringQuotes(literal));
  }
  // Inverted string index, built once per scan (lazily, on first use).
  // The old filesMentioning scanned every text file per symbol —
  // O(symbols x files) — which collapsed throughput past ~1000 files
  // (umami: 25 -> 8.7 files/s). The index maps each code-like token to
  // the files mentioning it, so a lookup is a hash hit, not a scan.
  // Tokenisation mirrors codeLikeStringMention: in code files a token
  // only counts when it sits in code (delimited by non-space characters),
  // so words inside sentences do not count; in raw config files any
  // whole-word token counts, matching the old raw-text regex. Names with
  // non-word characters (scoped deps, hyphenated names) are rare and
  // keep the old per-name scan via scanFilesMentioning below.
  let stringIndex = null; // Map<token, Set<file>> | null
  function buildStringIndex() {
    // Timed for --timing (opts.timings, passed by src/index.js): the
    // index is built lazily on the first string lookup, which happens
    // during grading, so this is a sub-phase of the grade phase.
    const t0 = options.timings ? performance.now() : 0;
    const index = new Map(); // token -> Set<abs file>
    const addToken = (token, file) => {
      if (!index.has(token)) index.set(token, new Set());
      index.get(token).add(file);
    };
    const addLiteral = (literal, file, codeLike) => {
      const re = /[A-Za-z_][A-Za-z0-9_]*/g;
      let m;
      while ((m = re.exec(literal)) !== null) {
        // A token must not start in the middle of a number: `%5c` in a
        // URL is not a reference to `c`, and `%70age` is not a reference
        // to `age` — \b in the old per-name scan agrees (a digit before
        // the name breaks the word boundary). The token regex can only
        // start a match right after a digit (a letter or `_` before it
        // would have been consumed into the token itself), so a digit
        // guard is the whole fix. (The web analyzer has the same guard.)
        if (m.index > 0 && /[0-9]/.test(literal[m.index - 1])) continue;
        if (codeLike) {
          const before = m.index === 0 ? '' : literal[m.index - 1];
          const after = m.index + m[0].length >= literal.length ? '' : literal[m.index + m[0].length];
          if ((before !== '' && /\s/.test(before)) || (after !== '' && /\s/.test(after))) continue;
        }
        addToken(m[0], file);
      }
    };
    for (const f of discovery.textFiles) {
      const ext = path.extname(f).toLowerCase();
      if (PROSE_EXTS.has(ext)) continue; // prose never executes
      if (isCoverageReport(f)) continue; // tool output, not a reference
      if (isPreCommitFile(f)) continue; // parsed in its own language
      if (isParsedCodeExt(ext)) {
        const info = files.get(f);
        if (info && info.parsed) {
          // Import specifiers are not free string mentions (batch 31):
          // the import graph owns them — see importSourcesOf above.
          for (const s of info.parsed.strings || []) if (!isImportSource(f, s)) addLiteral(s, f, true);
          continue;
        }
        // Unparseable code file: fall back to a raw-text match rather
        // than risk hiding a real reference.
      } else if (!RAW_MATCH_EXTS.has(ext)) {
        continue; // unknown text extension — do not guess
      }
      try {
        addLiteral(fs.readFileSync(f, 'utf8'), f, false);
      } catch (_) { /* binary / unreadable */ }
    }
    stringIndex = index;
    if (options.timings) {
      options.timings.stringIndexMs = Math.round((performance.now() - t0) * 10) / 10;
    }
  }
  // The old per-name scan, kept for names the index cannot answer
  // (scoped / hyphenated / dotted names with non-word characters).
  function scanFilesMentioning(name) {
    const re = mentionRegExp(name);
    const hits = new Set();
    for (const f of discovery.textFiles) {
      const ext = path.extname(f).toLowerCase();
      if (PROSE_EXTS.has(ext)) continue; // prose never executes
      if (isCoverageReport(f)) continue; // tool output, not a reference
      if (isPreCommitFile(f)) continue; // parsed in its own language
      if (isParsedCodeExt(ext)) {
        const info = files.get(f);
        if (info && info.parsed) {
          // String literals only — comments and sentences in docstrings
          // do not count; see codeLikeStringMention. Import specifiers
          // are not free string mentions (batch 31, see importSourcesOf).
          if ((info.parsed.strings || []).some((s) => !isImportSource(f, s) && codeLikeStringMention(s, name))) hits.add(f);
          continue;
        }
        // Unparseable code file: fall back to a raw-text match rather
        // than risk hiding a real reference.
      } else if (!RAW_MATCH_EXTS.has(ext)) {
        continue; // unknown text extension — do not guess
      }
      try {
        const content = fs.readFileSync(f, 'utf8');
        if (re.test(content)) hits.add(f);
      } catch (_) { /* binary / unreadable */ }
    }
    return hits;
  }
  // Dep-aware per-name scan: the plain scan's \b matched `left-pad`
  // inside `left-pad-x` (batch 27), so a dep could never be flagged
  // when a longer hyphenated name was the only mention.
  function scanFilesMentioningDep(name) {
    const re = depMentionRegExp(name);
    const hits = new Set();
    for (const f of discovery.textFiles) {
      const ext = path.extname(f).toLowerCase();
      if (PROSE_EXTS.has(ext)) continue; // prose never executes
      if (isCoverageReport(f)) continue; // tool output, not a reference
      if (isPreCommitFile(f)) continue; // parsed in its own language
      if (isParsedCodeExt(ext)) {
        const info = files.get(f);
        if (info && info.parsed) {
          // String literals only — comments and sentences in docstrings
          // do not count; see codeLikeStringMention. Import specifiers
          // are not free string mentions (batch 31, see importSourcesOf).
          if ((info.parsed.strings || []).some((s) => !isImportSource(f, s) && codeLikeDepMention(s, name))) hits.add(f);
          continue;
        }
        // Unparseable code file: fall back to a raw-text match rather
        // than risk hiding a real reference.
      } else if (!RAW_MATCH_EXTS.has(ext)) {
        continue; // unknown text extension — do not guess
      }
      try {
        const content = fs.readFileSync(f, 'utf8');
        if (re.test(content)) hits.add(f);
      } catch (_) { /* binary / unreadable */ }
    }
    return hits;
  }
  function filesMentioning(name) {
    if (textCache.has(name)) return textCache.get(name);
    let hits;
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      if (!stringIndex) buildStringIndex();
      hits = stringIndex.get(name) || new Set();
    } else {
      hits = scanFilesMentioning(name);
    }
    textCache.set(name, hits);
    return hits;
  }

  // Dep-aware filesMentioning: word-only dep names use the string
  // index, which is already exact (a file containing `toolkit` has
  // token `toolkit`, not `tool`); hyphenated / scoped names go
  // through the dep-aware scan. Separate cache: the dep-aware result
  // for a hyphenated name differs from the symbol result.
  const depTextCache = new Map();
  function filesMentioningDep(name) {
    if (depTextCache.has(name)) return depTextCache.get(name);
    let hits;
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      hits = filesMentioning(name);
    } else {
      hits = scanFilesMentioningDep(name);
    }
    depTextCache.set(name, hits);
    return hits;
  }

  // --- path-based file mentions (batch 31) ---
  // A string mentions a FILE only when it names the file by path. The
  // old rule matched the file's bare stem token inside any string, so
  // an import of another file with the same stem ('@/components/common/Link'
  // kept src/components/svg/Link.tsx at REVIEW in umami, 35 files), a
  // package name ('react' kept src/lib/react.ts at REVIEW, 480 files),
  // and UI labels ("Link" in translation files, `title: 'Link'`) all
  // kept genuinely dead files at REVIEW. A bare stem is not a file
  // reference. What counts:
  //  - a path suffix of the file (components/svg/Link, with or without
  //    the extension, after an alias or root prefix);
  //  - a relative path (./Link, ../svg/Link) resolving to the file from
  //    the referring file's directory;
  //  - the bare filename with its extension (Link.tsx).
  // Bare symbol names still count for SYMBOL findings (a config naming
  // a handler keeps the handler at REVIEW); only the file-level stem
  // check moves to path mentions — see confidence.js. The token index
  // above is unchanged apart from the import-source exclusion.
  let pathMentionIndex = null; // Map<abs target, Set<abs referrer>>
  function buildPathMentionIndex() {
    const index = new Map();
    const suffixMap = new Map(); // normalized path suffix -> Set<abs target>
    const addSuffix = (suffix, target) => {
      if (!suffix) return;
      if (!suffixMap.has(suffix)) suffixMap.set(suffix, new Set());
      suffixMap.get(suffix).add(target);
    };
    // Every scanned code file, under its bare filename and all its
    // directory-qualified suffixes (with and without the extension).
    // The bare stem is deliberately NOT a key: 'Link' alone must not
    // match svg/Link.tsx.
    for (const [abs, info] of files) {
      const rel = toPosix(info.rel);
      const parts = rel.split('/');
      const last = parts[parts.length - 1];
      const ext = path.extname(last);
      const stem = ext ? last.slice(0, -ext.length) : last;
      addSuffix(last, abs);
      for (let i = 0; i < parts.length - 1; i++) {
        addSuffix(parts.slice(i).join('/'), abs);
        addSuffix([...parts.slice(i, -1), stem].join('/'), abs);
      }
    }
    const addPathMention = (target, referrer) => {
      if (!index.has(target)) index.set(target, new Set());
      index.get(target).add(referrer);
    };
    // A variable segment is not part of the path it prefixes:
    // `${location.origin}/src/runner` (a JS template literal, the
    // vue-core sfc-playground shape), `{origin}/src/runner.py` (a
    // Python f-string), `$ORIGIN/src/runner`, `${ORIGIN}/src/runner`
    // and `%ORIGIN%/src/runner` (shell / Windows env vars in a
    // config) all name the file by the path after the variable.
    // Only a whole leading (or trailing) segment is stripped — a
    // real directory segment in front (`/vendor/src/runner`) or a
    // variable in the middle (`src/${name}/runner`) still names a
    // different path and matches nothing. Braces balance, so an
    // interpolation holding an object literal still strips whole.
    const stripVariableSegments = (value) => {
      let s = value;
      for (;;) {
        const lead = s.match(/^(?:\$\{|\{|\$\()/);
        if (lead) {
          const open = lead[0].endsWith('(') ? '(' : '{';
          const close = open === '(' ? ')' : '}';
          let depth = 0;
          let i = lead[0].length - 1;
          for (; i < s.length; i++) {
            if (s[i] === open) depth++;
            else if (s[i] === close && --depth === 0) break;
          }
          if (i >= s.length) return s; // unbalanced — not a variable segment
          s = s.slice(i + 1).replace(/^\//, '');
          continue;
        }
        const named = s.match(/^(?:\$[A-Za-z_][A-Za-z0-9_]*|%[A-Za-z_][A-Za-z0-9_]*%)\//);
        if (named) { s = s.slice(named[0].length); continue; }
        break;
      }
      // A trailing variable segment (`/src/runner/${name}`) is a
      // dynamic suffix after the named file, not part of its path.
      s = s.replace(/\/(?:\$\{[^{}]*\}|\{[^{}]*\}|\$[A-Za-z_][A-Za-z0-9_]*|%[A-Za-z_][A-Za-z0-9_]*%)$/, '');
      return s;
    };
    // One string literal (parsed strings carry their quotes; raw-text
    // extractions do not). Records a mention only when the string
    // names a scanned file by path.
    const recordPathString = (referrer, raw) => {
      let s = String(raw).trim();
      // A Python string prefix (f'...', rf"...") sits before the quote.
      const prefixed = s.match(/^[A-Za-z]{1,2}(['"])/);
      if (prefixed && s.endsWith(prefixed[1])) s = s.slice(prefixed[0].length, -1);
      else if (s.length >= 2 && ((s[0] === '"' && s[s.length - 1] === '"') || (s[0] === "'" && s[s.length - 1] === "'") || (s[0] === '`' && s[s.length - 1] === '`'))) s = s.slice(1, -1);
      if (!s) return;
      // A URL is not a repo path.
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) return;
      // Strip query/hash (import specifiers with ?query, template urls).
      s = s.split(/[?#]/)[0];
      if (!s) return;
      s = stripVariableSegments(s);
      if (!s) return;
      // `${base}/../src/runner`: the variable's value is unknown, so
      // the dot segments after it cannot resolve exactly — read the
      // remainder as a relative path from the referrer, and let the
      // suffix match below see through the dot segments too.
      if (/^\/(?:\.\.?\/)/.test(s)) s = s.slice(1);
      // Relative path: resolve from the referring file's directory
      // (extension search + index files + .js->.ts, like imports).
      if (s.startsWith('./') || s.startsWith('../')) {
        const resolved = resolveFromBase(path.resolve(path.dirname(referrer), s), existingFiles);
        if (resolved) addPathMention(resolved, referrer);
        return;
      }
      // Bare filename with extension: 'Link.tsx'.
      if (/^[A-Za-z0-9_.-]+\.[A-Za-z0-9]+$/.test(s) && !s.includes('/')) {
        const targets = suffixMap.get(s);
        if (targets) for (const t of targets) addPathMention(t, referrer);
        return;
      }
      if (!s.includes('/')) return; // a bare stem is not a file reference.
      // Alias / root prefix, then suffix-match. Also try with a code
      // extension stripped (TS ESM style: './x.js' for x.ts).
      const norm = s.replace(/^[@~]\//, '').replace(/^(?:\/|\.\/|\.\.\/)+/, '');
      let targets = suffixMap.get(norm);
      if (!targets) {
        const m = norm.match(/^(.*)(\.(?:js|jsx|ts|tsx|mts|cts|mjs|cjs|py|java|kt|kts))$/);
        if (m) targets = suffixMap.get(m[1]);
      }
      if (targets) for (const t of targets) addPathMention(t, referrer);
    };
    for (const f of discovery.textFiles) {
      const ext = path.extname(f).toLowerCase();
      if (PROSE_EXTS.has(ext)) continue; // prose never executes
      if (isCoverageReport(f)) continue; // tool output, not a reference
      if (isPreCommitFile(f)) continue; // parsed in its own language
      if (isParsedCodeExt(ext)) {
        const info = files.get(f);
        if (info && info.parsed) {
          for (const s of info.parsed.strings || []) recordPathString(f, s);
          continue;
        }
        // Unparseable code file: fall back to raw text (fail-open).
      } else if (!RAW_MATCH_EXTS.has(ext)) {
        continue; // unknown text extension — do not guess
      }
      try {
        const content = fs.readFileSync(f, 'utf8');
        // Quoted strings (any content — the record step filters).
        for (const m of content.matchAll(/"([^"\n]*)"|'([^'\n]*)'|`([^`\n]*)`/g)) {
          recordPathString(f, m[1] ?? m[2] ?? m[3]);
        }
        // Path tokens (YAML/TOML values without quotes — and paths
        // inside nested quotes, which the pass above mis-pairs:
        // Django `{% static "admin/js/theme.js" %}` pairs the outer
        // quotes and drops the inner path, so a template reference
        // must also be found as a bare token. The prefix class
        // includes quotes for exactly that shape, and the optional
        // leading slash covers absolute template paths. A `/` is
        // deliberately NOT a prefix: inside `a/b/c.js` the shorter
        // `b/c.js` must not match as a second, wrongly-attributed
        // mention.
        // The segment class also carries `$%{}` so an unquoted
        // variable-prefixed path (`url: ${ORIGIN}/src/runner` in
        // YAML) is extracted whole for the record step to strip.
        for (const m of content.matchAll(/(?:^|[\s=:\"'`])(\/?(?:[A-Za-z0-9_@~.$%{}-]+\/)+[A-Za-z0-9_@~.$%{}-]+)/g)) {
          recordPathString(f, m[1]);
        }
        // Bare filenames as tokens (same nested-quote shape: a bare
        // filename inside `{% static "theme.js" %}`). The prefix is
        // quotes only — a filename preceded by a space is one word of
        // a longer command (`ts-node generate-typings.ts` in another
        // sample's package.json script), not a reference to a
        // same-named file elsewhere; that shape must stay SAFE.
        for (const m of content.matchAll(/(?:^|[\"'`])([A-Za-z0-9_.-]+\.[A-Za-z0-9]+)/g)) {
          recordPathString(f, m[1]);
        }
      } catch (_) { /* binary / unreadable */ }
    }
    pathMentionIndex = index;
  }
  // Files whose strings name this file by path (batch 31) — the
  // file-finding equivalent of filesMentioning, without the bare-token
  // false positives. Built lazily, once per scan.
  function filesMentioningFile(absFile) {
    if (!pathMentionIndex) buildPathMentionIndex();
    return pathMentionIndex.get(absFile) || new Set();
  }

  // --- per-symbol usage ---
  // usage: Map<file, Map<symbolName, { importedBy:Set, calledIn:Set, stringIn:Set, sameFile:boolean }>>
  // Export-name -> local-name aliases per file, from the parsers' export
  // entries (`export { liveFn as live }`, `module.exports = { live:
  // liveFn }`, `exports.live = liveFn`): an importer names the EXPORT
  // name, but symbolUsage is keyed by the LOCAL definition name, so
  // without this map an aliased live export graded REVIEW "exported but
  // never imported" even while imported (batch 66 probe: pair.js
  // liveFn). Same-name exports need no entry — the name already matches.
  const exportAliases = new Map(); // file -> Map<exportedName, localName>
  for (const [f, info] of files) {
    if (!info.parsed) continue;
    for (const e of info.parsed.exports || []) {
      if (e.reExport || !e.name || !e.local || e.name === e.local) continue;
      if (!exportAliases.has(f)) exportAliases.set(f, new Map());
      exportAliases.get(f).set(e.name, e.local);
    }
  }
  const symbolUsage = new Map();
  for (const [f, info] of files) {
    if (!info.parsed) continue;
    const map = new Map();
    for (const d of info.parsed.definitions) {
      map.set(d.name, { importedBy: new Set(), calledIn: new Set(), stringIn: new Set(), sameFile: false });
    }
    symbolUsage.set(f, map);
  }

  // Same-file references + calls.
  for (const [f, info] of files) {
    if (!info.parsed) continue;
    const map = symbolUsage.get(f);
    for (const ref of info.parsed.references) {
      if (map.has(ref)) map.get(ref).sameFile = true;
    }
    for (const call of info.parsed.calls) {
      if (map.has(call.name)) map.get(call.name).calledIn.add(f);
    }
  }

  // Constructor calls through a barrel re-export (batch 70): `new
  // Badge2()` where Badge2 is imported from a barrel that re-exports
  // the class (`export { default as Badge } from './badge.js'`) must
  // credit the class file's `constructor`, not the barrel's (which has
  // none). Follow the barrel's re-export edges to the file that
  // defines the class, translating the name at each hop (the
  // barrel-visible name is the re-export's local; the name in the
  // next file is its imported name). The class check keeps it
  // precise: a barrel that re-exports a plain function under a
  // class-like name must not credit a co-located class's constructor
  // (probe: mixed.js exports helperFn and class Other; `new
  // Widget()` constructs the function, never Other). A star
  // re-export provides every named export under its own name, never
  // the default; `export * as ns` provides only the namespace object
  // itself, which is never a class, so it is not followed. Chained
  // barrels recurse (visited set breaks cycles). Known limit: an
  // anonymous default class (`export default class { ... }`) has no
  // class definition to match, so its constructor through a barrel
  // stays REVIEW — the conservative direction, never a wrong credit.
  const creditCtorThrough = (file, exportName, caller, seen = new Set()) => {
    if (!file || seen.has(file)) return;
    seen.add(file);
    const info = files.get(file);
    if (!info || !info.parsed) return;
    // The class must be an export of this file: a namespace member
    // (`ns.Badge`) only exists for exported names, so an unexported
    // same-named class must not take the credit.
    const isClass = (info.parsed.definitions || []).some((d) => d.kind === 'class' && d.exported
      && (d.name === exportName || (exportName === 'default' && d.isDefault)));
    if (isClass) {
      const map = symbolUsage.get(file);
      if (map && map.has('constructor')) map.get('constructor').calledIn.add(caller);
      return;
    }
    for (const re of importsByFile.get(file) || []) {
      if (!re.reExport) continue;
      for (const rn of re.names || []) {
        if (rn.imported === '*') {
          if (rn.local !== '*' || exportName === 'default') continue;
          creditCtorThrough(re.target, exportName, caller, seen);
        } else if (rn.local === exportName) {
          creditCtorThrough(re.target, rn.imported, caller, seen);
        }
      }
    }
  };

  // Cross-file: importers of a file that name a symbol.
  for (const [f, edges] of importsByFile) {
    for (const e of edges) {
      const targetMap = symbolUsage.get(e.target);
      if (!targetMap) continue;
      // A file importing its own symbol is not a live use of it: a
      // self-import is a 1-file cycle, and the binding is unused
      // unless the file's own code references it (which the
      // definition graph catches). Without this, a self-imported
      // symbol was a live root in the very iteration its file died,
      // and after that the symbol section was skipped for the dead
      // file — so the function was never reported (batch 27, Bug 2).
      // This exclusion is for REAL imports only. The member-use
      // channel below is different: a member call in the defining
      // file (`lookup.as_oracle(...)`, `super().as_oracle(...)`) IS a
      // real use of a same-named method, and the name-based graph
      // cannot tell which class's method it calls — so same-file
      // member uses still credit the symbol (Django's json.py
      // `as_oracle` family is kept alive exactly this way).
      const isSelfImport = f === e.target;
      for (const n of e.names || []) {
        if (n.kind === 'namespace') {
          // import * as ns — every export of the target is potentially used.
          if (!isSelfImport) for (const u of targetMap.values()) u.importedBy.add(f);
        } else if (targetMap.has(n.imported)) {
          if (!isSelfImport) targetMap.get(n.imported).importedBy.add(f);
        } else if (!isSelfImport && exportAliases.get(e.target)?.has(n.imported)
          && targetMap.has(exportAliases.get(e.target).get(n.imported))) {
          // Aliased export: the importer names the export (`live`), the
          // definition is the local (`liveFn`) — credit the local.
          targetMap.get(exportAliases.get(e.target).get(n.imported)).importedBy.add(f);
        } else if (n.imported === 'default') {
          if (!isSelfImport) for (const [name, u] of targetMap) {
            const def = files.get(e.target).parsed.definitions.find((d) => d.name === name);
            if (def && def.isDefault) u.importedBy.add(f);
          }
        }
      }
      // Member use via a required module object: require('./x').fn() or
      // const x = require('./x'); x.fn(). The import names are empty, but
      // the export name appears as a property reference in the importer.
      const importerInfo = files.get(f);
      if (importerInfo && importerInfo.parsed) {
        // A bare reference to a name is NOT a use of the target's
        // export: it is the importer's own local (`const bar = 99` in
        // the importer must not keep the target's `bar` alive), a
        // global, or an explicitly imported name (handled by the named
        // branch above). Only a MEMBER access (`x.bar`, `obj.method()`)
        // can reach an export through an imported object. The parsers
        // separate the two. JS/TS records member reads explicitly
        // (`memberRefs`, batch 112): `obj.foo`, `obj['foo']` and
        // destructuring keys, and nothing else — an object-literal
        // key is not a read. The old inference (`references -
        // bareReferences`) lost a member read whenever the same name
        // was also used bare in the importer (`extra.extra`, a local
        // `readVal` beside `ns.readVal`), grading a live export
        // SAFE, and over-kept exports named only as object keys.
        // Parsers without memberRefs (Python, Java, GJS salvage)
        // keep the inference; Python also records `attributeRefs`.
        // Rescue for the combined shape (a local of the same name AND
        // a member call of it): a call whose `full` form ends in
        // `.name` is a member call even when the name is also used
        // bare, so it still counts.
        const bare = new Set(Array.isArray(importerInfo.parsed.bareReferences)
          ? importerInfo.parsed.bareReferences : []);
        const memberNames = Array.isArray(importerInfo.parsed.memberRefs)
          ? new Set(importerInfo.parsed.memberRefs)
          : new Set(
            [...(importerInfo.parsed.references || [])].filter((n) => !bare.has(n)),
          );
        for (const n of importerInfo.parsed.attributeRefs || []) memberNames.add(n);
        const memberCalled = (name) => (importerInfo.parsed.calls || []).some((c) => c.full
          && c.full.endsWith(`.${name}`));
        const isMemberUse = (name) => memberNames.has(name) || memberCalled(name);
        for (const [name, u] of targetMap) {
          if (isMemberUse(name)) u.importedBy.add(f);
        }
        // Aliased exports under member use (`mod.live()` where the file
        // exports `live` for local `liveFn`): the member name is the
        // export name, the usage key is the local — credit through the
        // alias map, same as the named-import branch above.
        for (const [exported, local] of exportAliases.get(e.target) || []) {
          if (targetMap.has(local) && isMemberUse(exported)) targetMap.get(local).importedBy.add(f);
        }
        // `ns.default` / `const { default: x } = ns` reads the default
        // export, whose record names the local (`export default
        // function defFn`), not 'default' — credit the isDefault
        // definition, same as the named-import branch above.
        if (isMemberUse('default')) {
          const targetInfo = files.get(e.target);
          for (const [name, u] of targetMap) {
            const def = targetInfo && targetInfo.parsed
              ? targetInfo.parsed.definitions.find((d) => d.name === name) : null;
            if (def && def.isDefault) u.importedBy.add(f);
          }
        }
        // Re-exported modules: an importer that reaches a package
        // through its __init__ (`import typer`, `from typer import
        // colors`) and then uses `typer.colors.RED` touches colors.py's
        // RED, even though the import edge points at __init__.py, not
        // colors.py. Same shape for JS namespace re-exports. Same
        // member-only rule: a bare RED in the importer is its own
        // local, not colors.py's RED.
        const reExp = reExports.get(e.target);
        if (reExp) {
          for (const [modName, subFile] of reExp) {
            const reachesModule = (e.names || []).some((n) => n.imported === modName || n.local === modName)
              || importerInfo.parsed.references.has(modName);
            if (!reachesModule) continue;
            const subMap = symbolUsage.get(subFile);
            if (!subMap) continue;
            for (const [name, u] of subMap) {
              const calledAsMember = (importerInfo.parsed.calls || []).some((c) => c.full
                && (c.full === `${modName}.${name}` || c.full.endsWith(`.${modName}.${name}`)));
              if (isMemberUse(name) || calledAsMember) u.importedBy.add(f);
            }
          }
        }
      }
    }
    // Constructor calls across files: `new Client()` in an importer
    // that imports Client from another file calls that file's
    // `constructor` method. Same-file construction is already covered
    // by the same-file calls loop above.
    const importerInfo = files.get(f);
    if (importerInfo && importerInfo.parsed) {
      for (const call of importerInfo.parsed.calls || []) {
        if (call.name !== 'constructor' || !call.forClass) continue;
        for (const e of edges) {
          // Direct import: the binding is the constructed class. The
          // credit stays unconditional here (as before): the target
          // may define an anonymous default class, which has no class
          // definition to match, and tightening this branch would
          // lose that credit.
          const direct = (e.names || []).find((n) => n.local === call.forClass || n.imported === call.forClass);
          if (direct) {
            const targetMap = symbolUsage.get(e.target);
            if (targetMap && targetMap.has('constructor')) targetMap.get('constructor').calledIn.add(f);
            // The target may be a barrel: follow its re-export of the
            // name the consumer imported (an alias renames the class,
            // so the barrel-visible name is the imported name, not
            // the local one).
            creditCtorThrough(e.target, direct.imported, f);
          }
          // Namespace member: `new ns.Badge()` — the class is an
          // export of the imported namespace, so the constructed name
          // is the export name to follow through the target (which
          // may itself be a barrel). JS only: Java on-demand imports
          // (`import com.foo.*`) use the same namespace record shape
          // but are bare-name construction, a separate question —
          // the old code credited nothing there, and this batch
          // keeps it that way.
          if (importerInfo.language !== 'js') continue;
          for (const n of e.names || []) {
            if (n.kind !== 'namespace') continue;
            creditCtorThrough(e.target, call.forClass, f);
          }
        }
      }
    }
  }

  // --- JVM cross-file call credit (batch 126) ---
  // Java and Kotlin imports name packages and classes, not files, so
  // the import-edge machinery above never credits a JVM method
  // called from another file: a public Java method called from
  // Kotlin (and a Kotlin top-level function called from Java
  // through its file facade) graded REVIEW with 0 callers, and its
  // evidence said nothing calls it. This channel credits a call
  // across JVM files only when the target is unambiguous:
  //
  //   * the defining file is in the caller's package, or the caller
  //     imports its class, its Kotlin file facade, or the called
  //     top-level name itself (a star import of the package counts);
  //   * the call's arity is compatible with the definition (exact /
  //     varargs for Java, the required..total range for Kotlin
  //     default arguments; a method reference has no arity and
  //     matches every overload);
  //   * exactly ONE candidate definition survives across every
  //     eligible file — two same-named methods in one package are
  //     ambiguous and neither is credited, so the credit can only
  //     remove a REVIEW whose caller is certain, never invent one.
  //
  // Private members are untouched: they are file- or class-scoped,
  // so no cross-file call can reach them, and their grading stays
  // with the same-file arity channel in confidence.js.
  // A file whose parse predates packageName (stale cache) takes no
  // part — the FORMAT_VERSION bump makes that window one run.
  //
  // Batch 127 adds the member channels beside the call channel,
  // under the same unambiguous-target rule: cross-file property /
  // field reads and writes (memberReads from the parsers, with
  // receiver typing), Java accessor calls onto Kotlin properties
  // (getX/setX/isX), Kotlin synthetic-property reads of Java
  // getters, and constructor calls (including super(...) through
  // the supertype graph, with exact-arity preference over varargs
  // and default-argument widening, as overload resolution does).
  const jvmCredited = new Map(); // def -> Set<caller file>
  // Caller-def attribution (batch 133): the same credit, attributed
  // to the definition that makes the use — the innermost scope
  // definition enclosing the call/read site (a class definition
  // means a class-load context: a field initializer, a static
  // block, an enum constant), a top-level edge when no definition
  // encloses the site, or an unattributed file credit when the
  // site cannot be placed (a type reference with no per-def uses
  // match, a stale parse). The confidence engine's JVM cascade
  // reads this map; jvmCredited stays for the name-keyed seeding.
  const jvmCreditedBy = new Map(); // def -> { defs:Set, topFiles:Set, unattributedFiles:Set }
  {
    const jvmFiles = [];
    const jvmMethodsByName = new Map(); // name -> [{ file, def }]
    const jvmVarsByName = new Map(); // name -> [{ file, def }] (batch 127 member channels)
    const jvmCtorsByClass = new Map(); // class simple name -> [{ file, def }]
    const jvmDefFile = new Map(); // def -> file
    for (const [f, info] of files) {
      if (!info.parsed || (info.language !== 'java' && info.language !== 'kotlin')) continue;
      if (typeof info.parsed.packageName !== 'string') continue;
      jvmFiles.push(f);
      for (const d of info.parsed.definitions || []) {
        jvmDefFile.set(d, f);
        if (d.kind === 'variable' && !d.local && !d.isParameter && d.visibility !== 'private') {
          if (!jvmVarsByName.has(d.name)) jvmVarsByName.set(d.name, []);
          jvmVarsByName.get(d.name).push({ file: f, def: d });
        }
        if (d.isConstructor && d.className) {
          if (!jvmCtorsByClass.has(d.className)) jvmCtorsByClass.set(d.className, []);
          jvmCtorsByClass.get(d.className).push({ file: f, def: d });
        }
        if (d.kind !== 'method' || d.isConstructor) continue;
        if (!jvmMethodsByName.has(d.name)) jvmMethodsByName.set(d.name, []);
        jvmMethodsByName.get(d.name).push({ file: f, def: d });
      }
    }
    if (jvmFiles.length > 1) {
      const classNamesOf = new Map(); // file -> Set<class simple names>
      for (const f of jvmFiles) {
        const names = new Set();
        for (const d of files.get(f).parsed.definitions || []) {
          if (d.kind === 'class') names.add(d.name);
        }
        classNamesOf.set(f, names);
      }
      const arityCompatible = (call, def) => {
        if (call.arity === null || call.arity === undefined) return true;
        if (def.minArity !== undefined) {
          return call.arity >= def.minArity && (def.varargs || call.arity <= def.arity);
        }
        if (call.arity === def.arity) return true;
        return Boolean(def.varargs && call.arity >= (def.fixedArity || 0));
      };
      const eligibleFullMemo = new Map(); // `${caller}|${target}|${callName}` -> boolean (batch 134)
      const importEligible = (caller, target, callName) => {
        const fullKey = `${caller}|${target}|${callName}`;
        const fullHit = eligibleFullMemo.get(fullKey);
        if (fullHit !== undefined) return fullHit;
        const result = importEligibleUncached(caller, target, callName);
        eligibleFullMemo.set(fullKey, result);
        return result;
      };
      // Per-caller import structures (batch 134): eligibility
      // used to rescan the caller's whole import list per
      // (caller, target, name) triple — 73% of junit5's scan
      // time. The structures below answer the same two
      // questions by lookup: which packages the caller reaches
      // (star imports, and per package the first segments and
      // full rests of imported class names), and which packages
      // a directly imported top-level name comes from.
      const callerImportsMemo = new Map(); // caller file -> structures
      const callerImports = (caller) => {
        let s = callerImportsMemo.get(caller);
        if (s) return s;
        const starPkgs = new Set();
        const byPkg = new Map(); // pkg -> { firsts:Set, rests:Set }
        const directNamePkgs = new Map(); // imported name -> Set<pkg>
        for (const imp of files.get(caller).parsed.imports || []) {
          const src = imp.source || '';
          if (!src) continue;
          const star = imp.onDemand || (imp.names || []).some((n) => n.kind === 'namespace');
          if (star) {
            starPkgs.add(src);
          } else {
            // A Java static import names the member after the class
            // (`import static com.example.Util.help`): the class is
            // everything but the last segment.
            const fqcn = imp.staticImport ? src.split('.').slice(0, -1).join('.') : src;
            const segs = fqcn.split('.');
            for (let i = 1; i < segs.length; i++) {
              const pkg = segs.slice(0, i).join('.');
              let entry = byPkg.get(pkg);
              if (!entry) { entry = { firsts: new Set(), rests: new Set() }; byPkg.set(pkg, entry); }
              entry.firsts.add(segs[i]);
              entry.rests.add(segs.slice(i).join('.'));
            }
          }
          // The direct-name rule reads every non-static import,
          // star imports included (their last segment is a
          // package segment, which can still match a called
          // top-level name in the parent package).
          if (!imp.staticImport) {
            const parts = src.split('.');
            const name = parts[parts.length - 1];
            if (!directNamePkgs.has(name)) directNamePkgs.set(name, new Set());
            directNamePkgs.get(name).add(parts.slice(0, -1).join('.'));
          }
        }
        s = { starPkgs, byPkg, directNamePkgs };
        callerImportsMemo.set(caller, s);
        return s;
      };
      const importEligibleUncached = (caller, target, callName) => {
        const cInfo = files.get(caller);
        const tInfo = files.get(target);
        const tPkg = tInfo.parsed.packageName;
        if (cInfo.parsed.packageName === tPkg) return true;
        const s = callerImports(caller);
        if (s.starPkgs.has(tPkg)) return true;
        const entry = tPkg ? s.byPkg.get(tPkg) : undefined;
        if (entry) {
          const tClasses = classNamesOf.get(target) || new Set();
          for (const c of tClasses) if (entry.firsts.has(c)) return true;
          const tFacade = tInfo.parsed.facadeName || null;
          if (tFacade && entry.rests.has(tFacade)) return true;
        }
        // A direct import of the called top-level name itself
        // (Kotlin `import com.other.helper`): the import's last
        // segment is the name, its package part the defining
        // file's package.
        const pkgs = s.directNamePkgs.get(callName);
        return Boolean(pkgs && pkgs.has(tPkg));
      };
      // Supertype graph by fully-qualified class name, for
      // dispatch-aware credit: a call on a Greeter receiver reaches
      // Greeter.greet and every override in a subtype, never an
      // unrelated same-name method. Supertype names resolve in the
      // declaring file's package (or through its imports).
      const fqcnOf = (file, def) => {
        const pkg = files.get(file).parsed.packageName || '';
        // A Java class definition's className is its own name (the
        // parser pushes the class before recording it); only a
        // genuinely enclosing class contributes a nesting prefix.
        const nested = def.className && def.className !== def.name ? `${def.className}.` : '';
        return pkg ? `${pkg}.${nested}${def.name}` : `${nested}${def.name}`;
      };
      const classFqcnByFileName = new Map(); // `${file}|${simpleName}` -> fqcn
      const supertypesByFqcn = new Map(); // fqcn -> Set<fqcn>
      for (const f of jvmFiles) {
        for (const d of files.get(f).parsed.definitions || []) {
          if (d.kind !== 'class') continue;
          classFqcnByFileName.set(`${f}|${d.name}`, fqcnOf(f, d));
        }
      }
      // Every class FQCN defined in the scan: type resolution's
      // "is this candidate defined anywhere" checks read this set
      // instead of scanning every JVM file per unique type name
      // (batch 134 — the per-name file scan was quadratic on
      // junit5-scale repos).
      const classFqcnSet = new Set(classFqcnByFileName.values());
      const resolveTypeMemo = new Map();
      const resolveTypeName = (file, simpleName) => {
        const memoKey = `${file}|${simpleName}`;
        if (resolveTypeMemo.has(memoKey)) return resolveTypeMemo.get(memoKey);
        const info = files.get(file);
        const pkg = info.parsed.packageName || '';
        const sameFile = classFqcnByFileName.get(`${file}|${simpleName}`);
        let resolved = sameFile || null;
        if (!resolved) {
          for (const imp of info.parsed.imports || []) {
            const src = imp.source || '';
            if (src.endsWith(`.${simpleName}`)) { resolved = src; break; }
          }
        }
        if (!resolved) {
          // Star imports (`import kotlinx.datetime.internal.
          // format.*`): the type resolves through the imported
          // package when a scanned file defines it there
          // (batch 133 — without this, CachedFormatStructure
          // resolved to its bare name, its supertype chain was
          // empty, and the FormatStructure extension call lost
          // its credit).
          for (const imp of info.parsed.imports || []) {
            const star = imp.onDemand || (imp.names || []).some((n) => n.imported === '*' || n.kind === 'namespace');
            if (!star || !imp.source) continue;
            const candidate = `${imp.source}.${simpleName}`;
            if (classFqcnSet.has(candidate)) { resolved = candidate; break; }
          }
        }
        if (!resolved) {
          const candidate = pkg ? `${pkg}.${simpleName}` : simpleName;
          if (classFqcnSet.has(candidate)) resolved = candidate;
          // A type defined nowhere in the scan (a stdlib type
          // like String, an external library type) resolves to
          // its bare simple name, so both sides of a comparison
          // agree on it (batch 128: fabricating the caller's
          // package made `String` in okio.internal a different
          // type from `String` in okio, and every extension on
          // a stdlib receiver lost its credit).
          if (!resolved) resolved = simpleName;
        }
        resolveTypeMemo.set(memoKey, resolved);
        return resolved;
      };
      for (const f of jvmFiles) {
        for (const d of files.get(f).parsed.definitions || []) {
          if (d.kind !== 'class' || !Array.isArray(d.supertypes)) continue;
          const set = new Set();
          for (const s of d.supertypes) set.add(resolveTypeName(f, s));
          supertypesByFqcn.set(fqcnOf(f, d), set);
        }
      }
      const chainCache = new Map();
      const supertypeChain = (fqcn) => {
        if (chainCache.has(fqcn)) return chainCache.get(fqcn);
        const out = new Set();
        const queue = [fqcn];
        while (queue.length) {
          const cur = queue.pop();
          if (!cur || out.has(cur)) continue;
          out.add(cur);
          for (const s of supertypesByFqcn.get(cur) || []) queue.push(s);
        }
        chainCache.set(fqcn, out);
        return out;
      };
      const defClassFqcnMemo = new Map(); // def -> fqcn | null (batch 134)
      const defClassFqcn = (cand) => {
        let cf = defClassFqcnMemo.get(cand.def);
        if (cf === undefined) {
          cf = !cand.def.className ? null
            : (classFqcnByFileName.get(`${cand.file}|${cand.def.className}`)
              || resolveTypeName(cand.file, cand.def.className));
          defClassFqcnMemo.set(cand.def, cf);
        }
        return cf;
      };
      // Precise per-definition credit, beside the name-keyed
      // symbolUsage entry: symbolUsage is keyed by name, so it
      // cannot tell FriendlyGreeter.greet from
      // UnusedGreeterImpl.greet in the same file. The grader reads
      // this map for JVM definitions; the name-keyed entry stays
      // for live-root seeding.
      // Caller-def attribution (batch 133): a credit site is
      // placed in the innermost scope definition enclosing it —
      // the parsers' own scope rule (variable definitions are not
      // scopes, except a Kotlin property with an accessor, whose
      // getter/setter body belongs to the property). A site in a
      // class definition is a class-load context (field
      // initializer, static block, enum constant). A site with no
      // enclosing definition is a top-level edge (a Kotlin script
      // statement, a top-level property initializer). Type
      // references and bare expect/actual reads carry no site:
      // they attribute through the per-definition `uses` channel,
      // and a name no definition uses stays unattributed. Credit
      // from a file whose class looks members up by reflection
      // with a computed name is unattributed: the reflection may
      // reach the target from code the call graph cannot place.
      const jvmScopeDefsByFile = new Map(); // file -> scope defs sorted by start
      const jvmReflectiveFiles = new Set();
      // Per-file name indexes (batch 134): the credit loops below
      // used to rescan a file's whole definition list per call,
      // read and credit site — quadratic in definitions per file
      // on junit5-scale repos. Each index preserves the scanned
      // order, so results are identical.
      const jvmUsesDefsByFile = new Map(); // file -> Map<usedName, def[]>
      const jvmTopUsesByFile = new Map(); // file -> Set<name>
      const jvmExpectDefsByFile = new Map(); // file -> Map<name, def[]>
      const jvmMethodDefsByFile = new Map(); // file -> Map<name, def[]> (non-constructor methods)
      const jvmVarDefsByFile = new Map(); // file -> Map<name, def[]> (non-local, non-parameter variables)
      const jvmCompanionsByFile = new Map(); // file -> Companion class defs
      const pushByName = (map, name, d) => {
        if (!map.has(name)) map.set(name, []);
        map.get(name).push(d);
      };
      for (const f of jvmFiles) {
        const allDefs = files.get(f).parsed.definitions || [];
        const defs = allDefs
          .filter((d) => d.range && (d.kind !== 'variable' || d.hasAccessor))
          .sort((a, b) => a.range.startIndex - b.range.startIndex);
        jvmScopeDefsByFile.set(f, defs);
        if (allDefs.some((d) => d.reflectiveLookup)) jvmReflectiveFiles.add(f);
        const usesDefs = new Map();
        const expectDefs = new Map();
        const methodDefs = new Map();
        const varDefs = new Map();
        const companions = [];
        for (const d of allDefs) {
          for (const u of d.uses || []) pushByName(usesDefs, u, d);
          if (d.expect) pushByName(expectDefs, d.name, d);
          if (d.kind === 'method' && !d.isConstructor) pushByName(methodDefs, d.name, d);
          if (d.kind === 'variable' && !d.local && !d.isParameter) pushByName(varDefs, d.name, d);
          if (d.kind === 'class' && d.name === 'Companion') companions.push(d);
        }
        jvmUsesDefsByFile.set(f, usesDefs);
        jvmTopUsesByFile.set(f, new Set(files.get(f).parsed.topLevelUses || []));
        jvmExpectDefsByFile.set(f, expectDefs);
        jvmMethodDefsByFile.set(f, methodDefs);
        jvmVarDefsByFile.set(f, varDefs);
        jvmCompanionsByFile.set(f, companions);
      }
      // Name -> files / definitions indexes for the loops that
      // used to scan every JVM file per referenced name (batch
      // 134): class files for the type-reference channel,
      // expect/actual variables for the bare-read pairing, and
      // data-class constructor properties for componentN reads.
      // All built in jvmFiles order, definitions in file order.
      const jvmClassFilesByName = new Map(); // class simple name -> [file]
      const jvmExpectActualVarsByName = new Map(); // name -> [{ file, def }]
      const jvmDataPropsByClass = new Map(); // className -> Map<file, def[]>
      for (const f of jvmFiles) {
        for (const name of classNamesOf.get(f) || []) pushByName(jvmClassFilesByName, name, f);
        for (const d of files.get(f).parsed.definitions || []) {
          if (d.kind === 'variable' && !d.local && (d.expect || d.actual)) {
            pushByName(jvmExpectActualVarsByName, d.name, { file: f, def: d });
          }
          if (d.dataClassProperty && d.className) {
            if (!jvmDataPropsByClass.has(d.className)) jvmDataPropsByClass.set(d.className, new Map());
            pushByName(jvmDataPropsByClass.get(d.className), f, d);
          }
        }
      }
      // Scope ranges come from parse-tree nodes, so they nest
      // cleanly (never partially overlap). When a file's ranges
      // nest, the innermost enclosing definition is found by
      // binary search plus a short backward scan: scanning
      // backward from the last definition starting at or before
      // the site, the first enclosing definition is innermost,
      // and the scan can stop at the first definition that ends
      // at or before the site while starting before the best
      // found — under nesting, no earlier definition can enclose
      // the site with a smaller span. A file whose ranges do
      // not nest (never observed from the parsers) keeps the
      // original linear min-span scan, so attribution is exact
      // either way.
      const jvmScopeNestsByFile = new Map(); // file -> boolean
      for (const [f, defs] of jvmScopeDefsByFile) {
        let nests = true;
        const stack = [];
        for (const d of defs) {
          while (stack.length && stack[stack.length - 1].range.endIndex <= d.range.startIndex) stack.pop();
          if (stack.length && d.range.endIndex > stack[stack.length - 1].range.endIndex) { nests = false; break; }
          stack.push(d);
        }
        jvmScopeNestsByFile.set(f, nests);
      }
      const attributeJvmSite = (g, startIndex) => {
        const defs = jvmScopeDefsByFile.get(g) || [];
        if (!jvmScopeNestsByFile.get(g)) {
          let best = null;
          for (const d of defs) {
            if (d.range.startIndex > startIndex) break;
            if (startIndex < d.range.endIndex) {
              if (!best || (d.range.endIndex - d.range.startIndex) < (best.range.endIndex - best.range.startIndex)) best = d;
            }
          }
          return best;
        }
        let lo = 0;
        let hi = defs.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (defs[mid].range.startIndex <= startIndex) lo = mid + 1;
          else hi = mid;
        }
        let best = null;
        for (let i = lo - 1; i >= 0; i--) {
          const d = defs[i];
          if (startIndex < d.range.endIndex) {
            // <= : scanning backward, an equal-span definition
            // found later sits earlier in the original order and
            // wins the tie, exactly as the forward scan's
            // first-wins rule picks it.
            if (!best || (d.range.endIndex - d.range.startIndex) <= (best.range.endIndex - best.range.startIndex)) best = d;
          } else if (best && d.range.startIndex < best.range.startIndex) break;
        }
        return best;
      };
      const credit = (cand, g, site) => {
        const map = symbolUsage.get(cand.file);
        const u = map && map.get(cand.def.name);
        if (u) u.calledIn.add(g);
        if (!jvmCredited.has(cand.def)) jvmCredited.set(cand.def, new Set());
        jvmCredited.get(cand.def).add(g);
        if (!jvmCreditedBy.has(cand.def)) jvmCreditedBy.set(cand.def, { defs: new Set(), topFiles: new Set(), unattributedFiles: new Set() });
        const rec = jvmCreditedBy.get(cand.def);
        if (jvmReflectiveFiles.has(g)) { rec.unattributedFiles.add(g); return; }
        if (site && typeof site.startIndex === 'number' && site.startIndex >= 0) {
          const caller = attributeJvmSite(g, site.startIndex);
          if (caller) rec.defs.add(caller);
          else rec.topFiles.add(g);
          return;
        }
        if (site && site.usesName) {
          let placed = false;
          for (const d of (jvmUsesDefsByFile.get(g) || new Map()).get(site.usesName) || []) {
            rec.defs.add(d); placed = true;
          }
          if ((jvmTopUsesByFile.get(g) || new Set()).has(site.usesName)) { rec.topFiles.add(g); placed = true; }
          if (!placed) rec.unattributedFiles.add(g);
          return;
        }
        rec.unattributedFiles.add(g);
      };
      // Receiver match for the member channels (batch 127): a
      // member candidate matches a receiver of known type when the
      // member's class is in the receiver's supertype chain or the
      // receiver's class is in the member class's chain (dispatch
      // both ways, as in the call channel). A top-level candidate
      // matches only its file's facade name — Java reads a Kotlin
      // top-level @JvmField through `FacadeKt.name`.
      const receiverMatches = (cand, receiverClass, g) => {
        if (!cand.def.className) {
          return files.get(cand.file).parsed.facadeName === receiverClass;
        }
        const cf = defClassFqcn(cand);
        if (!cf) return false;
        const rcFqcn = resolveTypeName(g, receiverClass);
        return supertypeChain(rcFqcn).has(cf) || supertypeChain(cf).has(rcFqcn);
      };
      // A super access binds a member of a supertype of the
      // enclosing class — never the enclosing class's own override.
      const superMatches = (cand, enclosingClass, g) => {
        if (!enclosingClass || !cand.def.className) return false;
        const encFqcn = resolveTypeName(g, enclosingClass);
        const cf = defClassFqcn(cand);
        return Boolean(cf && cf !== encFqcn && supertypeChain(encFqcn).has(cf));
      };
      // A Java static import names the member itself
      // (`import static com.example.Util.FIELD`): a bare read or
      // call of that name binds the imported member even though
      // its class is outside the enclosing chain.
      const staticallyImported = (g, cand, name) => {
        const cf = defClassFqcn(cand);
        if (!cf) return false;
        return (files.get(g).parsed.imports || []).some(
          (imp) => imp.staticImport && imp.source === `${cf}.${name}`,
        );
      };
      // Implicit-receiver contexts of a bare use (batch 128): the
      // enclosing class and, inside an extension function or
      // property, the extension receiver type. A bare call/read
      // binds a member of either context (or its supertypes), or
      // an extension whose receiver type is a supertype of a
      // context type. With no known context (a scope-function
      // lambda receiver the parser does not track) the filters
      // keep every candidate and the unambiguous-target rule
      // decides, as before.
      const contextChainMemo = new Map(); // `${file}|${names}` -> Set<fqcn> (batch 134)
      const contextChain = (g, names) => {
        const key = `${g}|${names.filter(Boolean).join('\0')}`;
        let chain = contextChainMemo.get(key);
        if (!chain) {
          chain = new Set();
          for (const n of names) {
            if (!n) continue;
            for (const x of supertypeChain(resolveTypeName(g, n))) chain.add(x);
          }
          contextChainMemo.set(key, chain);
        }
        return chain;
      };
      const extensionApplies = (cand, chain) => {
        if (!cand.def.receiverType) return false;
        const rf = resolveTypeName(cand.file, cand.def.receiverType);
        return Boolean(rf && chain.has(rf));
      };
      // Overload resolution by argument types (batch 128): the
      // parsers record best-effort argument types and declared
      // parameter types; a candidate is type-applicable when
      // every known argument type fits its parameter (equal,
      // a subtype through the supertype graph or the stdlib
      // hierarchy hints, or a Java widening/boxing step). An
      // unknown type on either side leaves the position
      // unconstrained, and a filter that would remove every
      // candidate falls back to the unfiltered set — type
      // evidence narrows, it never invents a dead end.
      const STDLIB_SUPERTYPES = {
        Byte: ['Number', 'Comparable'], Short: ['Number', 'Comparable'],
        Int: ['Number', 'Comparable'], Long: ['Number', 'Comparable'],
        Float: ['Number', 'Comparable'], Double: ['Number', 'Comparable'],
        Integer: ['Number', 'Comparable'], Character: ['Comparable'],
        Number: ['Any', 'Object'], Char: ['Comparable', 'Any'],
        Boolean: ['Comparable', 'Any'], String: ['CharSequence', 'Comparable', 'Any', 'Object'],
        CharSequence: ['Any', 'Object'], StringBuilder: ['CharSequence', 'Object'],
        List: ['Collection', 'Any', 'Object'], ArrayList: ['List', 'Object'],
        LinkedList: ['List', 'Object'], Set: ['Collection', 'Any', 'Object'],
        HashSet: ['Set', 'Object'], Collection: ['Iterable', 'Any', 'Object'],
        Iterable: ['Any', 'Object'], Map: ['Any', 'Object'], HashMap: ['Map', 'Object'],
        Comparable: ['Any', 'Object'],
      };
      const stdlibChainMemo = new Map(); // simple name -> Set (batch 134)
      const stdlibChain = (simple) => {
        let out = stdlibChainMemo.get(simple);
        if (!out) {
          out = new Set();
          const queue = [simple];
          while (queue.length) {
            const cur = queue.pop();
            if (!cur || out.has(cur)) continue;
            out.add(cur);
            for (const s of STDLIB_SUPERTYPES[cur] || []) queue.push(s);
          }
          stdlibChainMemo.set(simple, out);
        }
        return out;
      };
      const simpleOf = (fq) => (fq ? fq.split('.').pop() : null);
      const subtypeMemo = new Map(); // `${sub}|${sup}` -> boolean (batch 134)
      const isSubtypeOrEq = (subFq, supFq) => {
        if (!subFq || !supFq) return false;
        const key = `${subFq}|${supFq}`;
        let result = subtypeMemo.get(key);
        if (result === undefined) {
          if (subFq === supFq) result = true;
          else if (supertypeChain(subFq).has(supFq)) result = true;
          else {
            const supSimple = simpleOf(supFq);
            result = supSimple === 'Any' || supSimple === 'Object'
              || stdlibChain(simpleOf(subFq)).has(supSimple);
          }
          subtypeMemo.set(key, result);
        }
        return result;
      };
      const JAVA_WIDENING = {
        byte: ['short', 'int', 'long', 'float', 'double', 'Byte', 'Number', 'Object'],
        short: ['int', 'long', 'float', 'double', 'Short', 'Number', 'Object'],
        char: ['int', 'long', 'float', 'double', 'Character', 'Object'],
        int: ['long', 'float', 'double', 'Integer', 'Number', 'Object'],
        long: ['float', 'double', 'Long', 'Number', 'Object'],
        float: ['double', 'Float', 'Number', 'Object'],
        double: ['Double', 'Number', 'Object'],
        boolean: ['Boolean', 'Object'],
        Byte: ['byte', 'Number', 'Object'], Short: ['short', 'Number', 'Object'],
        Integer: ['int', 'Number', 'Object'], Long: ['long', 'Number', 'Object'],
        Float: ['float', 'Number', 'Object'], Double: ['double', 'Number', 'Object'],
        Character: ['char', 'Object'], Boolean: ['boolean', 'Object'],
      };
      const paramCompatMemo = new Map(); // def -> Map<`${file}|${argShape}`, boolean> (batch 134)
      const paramCompatible = (g, call, cand) => {
        const pts = cand.def.paramTypes;
        if (!pts || !Array.isArray(call.argTypes)) return true;
        // The verdict depends only on the caller file (type
        // resolution context), the call's argument shape, and
        // the candidate's parameter types — memoize per shape so
        // repeated call shapes skip the pairwise type walk.
        const shapeKey = `${g}|${JSON.stringify([call.argTypes, call.argNames || null])}`;
        let byShape = paramCompatMemo.get(cand.def);
        if (byShape && byShape.has(shapeKey)) return byShape.get(shapeKey);
        const result = paramCompatibleUncached(g, call, cand, pts);
        if (!byShape) { byShape = new Map(); paramCompatMemo.set(cand.def, byShape); }
        byShape.set(shapeKey, result);
        return result;
      };
      const paramCompatibleUncached = (g, call, cand, pts) => {
        const pairs = [];
        const used = new Set();
        call.argTypes.forEach((t, i) => {
          const nm = call.argNames && call.argNames[i];
          if (!nm) return;
          const pi = pts.findIndex((p) => p.name === nm);
          if (pi >= 0) { pairs.push([t, pts[pi]]); used.add(pi); }
        });
        let pi = 0;
        call.argTypes.forEach((t, i) => {
          if (call.argNames && call.argNames[i]) return;
          while (pi < pts.length && used.has(pi)) pi++;
          if (pi < pts.length) { pairs.push([t, pts[pi]]); used.add(pi); pi++; }
          else if (cand.def.varargs && pts.length) pairs.push([t, pts[pts.length - 1]]);
        });
        const javaCaller = files.get(g).language === 'java';
        for (const [t, p] of pairs) {
          if (!t || !p || !p.type) continue;
          const af = resolveTypeName(g, t);
          const pf = resolveTypeName(cand.file, p.type);
          if (isSubtypeOrEq(af, pf)) continue;
          if (javaCaller && (JAVA_WIDENING[t] || []).includes(simpleOf(pf))) continue;
          return false;
        }
        return true;
      };
      // Most-specific selection: a candidate dominates another
      // when every compared type (extension receiver, then
      // parameters) is a subtype-or-equal of the other's and
      // at least one is strict. The receiver position compares
      // only between two extensions — between two members the
      // declaring class is the dispatch family, not a
      // specificity signal, and dropping the base would break
      // the family credit below.
      const dominatesMemo = new Map(); // def -> Map<def, boolean> (batch 134)
      const dominates = (a, b) => {
        let byOther = dominatesMemo.get(a.def);
        if (byOther && byOther.has(b.def)) return byOther.get(b.def);
        const result = dominatesUncached(a, b);
        if (!byOther) { byOther = new Map(); dominatesMemo.set(a.def, byOther); }
        byOther.set(b.def, result);
        return result;
      };
      const dominatesUncached = (a, b) => {
        const pa = a.def.paramTypes || [];
        const pb = b.def.paramTypes || [];
        if (pa.length !== pb.length) return false;
        let strict = false;
        if (a.def.receiverType && b.def.receiverType) {
          const ra = resolveTypeName(a.file, a.def.receiverType);
          const rb = resolveTypeName(b.file, b.def.receiverType);
          if (ra !== rb) {
            if (!isSubtypeOrEq(ra, rb)) return false;
            strict = true;
          }
        }
        for (let i = 0; i < pa.length; i++) {
          const ta = pa[i] && pa[i].type ? resolveTypeName(a.file, pa[i].type) : null;
          const tb = pb[i] && pb[i].type ? resolveTypeName(b.file, pb[i].type) : null;
          if (!ta || !tb || ta === tb) continue;
          if (!isSubtypeOrEq(ta, tb)) return false;
          strict = true;
        }
        return strict;
      };
      const mostSpecific = (candidates) => (candidates.length < 2
        ? candidates
        : candidates.filter((c) => !candidates.some((o) => o !== c && dominates(o, c))));
      // Resolution precedence: a member binds before an
      // extension, an extension before a plain top-level
      // declaration (Kotlin and Java both prefer the implicit
      // receiver's members). Applied only after the type
      // filter, so a member whose parameters do not fit never
      // shadows an applicable extension.
      const tierOf = (cand) => (cand.def.className ? 0 : (cand.def.receiverType ? 1 : 2));
      const applyTiers = (candidates) => {
        if (candidates.length < 2) return candidates;
        const min = Math.min(...candidates.map(tierOf));
        return candidates.filter((c) => tierOf(c) === min);
      };
      const refineCandidates = (g, call, candidates, useTiers) => {
        let out = candidates;
        const typed = out.filter((c) => paramCompatible(g, call, c));
        if (typed.length) out = typed;
        if (useTiers) out = applyTiers(out);
        return mostSpecific(out);
      };
      // A call on a call result: resolve the receiver type
      // through the inner call's declared return type when
      // every arity-compatible definition agrees on it (the
      // stdlib conversion names cover the no-definition case).
      const STDLIB_CONVERSIONS = {
        toByte: 'Byte', toShort: 'Short', toInt: 'Int', toLong: 'Long',
        toChar: 'Char', toFloat: 'Float', toDouble: 'Double', toString: 'String',
      };
      const receiverCallMemo = new Map(); // `${name}|${arity}` -> type | null (batch 134)
      const resolveReceiverCall = (call) => {
        if (!call.receiverCallName) return null;
        const memoKey = `${call.receiverCallName}|${call.receiverCallArity}`;
        if (receiverCallMemo.has(memoKey)) return receiverCallMemo.get(memoKey);
        const result = resolveReceiverCallUncached(call);
        receiverCallMemo.set(memoKey, result);
        return result;
      };
      const resolveReceiverCallUncached = (call) => {
        const types = new Set();
        for (const cand of jvmMethodsByName.get(call.receiverCallName) || []) {
          if (!cand.def.returnType) continue;
          if (call.receiverCallArity !== null && call.receiverCallArity !== undefined
            && !arityCompatible({ arity: call.receiverCallArity }, cand.def)) continue;
          types.add(cand.def.returnType);
        }
        if (types.size === 1) return [...types][0];
        if (types.size === 0) return STDLIB_CONVERSIONS[call.receiverCallName] || null;
        return null;
      };
      // Candidate resolution by call shape (batch 134): the base
      // candidate list for a use depends only on the caller
      // file, the called name and the arity (arity compatibility
      // reads nothing else of the call), so it is memoized per
      // (file, name, arity) and each channel applies its own
      // receiver/context filters on a copy. On junit5 the same
      // shapes recur thousands of times; rebuilding the list
      // per call made resolution quadratic in same-name
      // definitions.
      const methodCandidatesMemo = new Map();
      const eligibleMethodCandidates = (g, name, arity) => {
        const key = `${g}|${name}|${arity}`;
        let list = methodCandidatesMemo.get(key);
        if (!list) {
          list = [];
          for (const cand of jvmMethodsByName.get(name) || []) {
            if (cand.file === g) continue;
            if (!arityCompatible({ arity }, cand.def)) continue;
            if (!importEligible(g, cand.file, name)) continue;
            list.push(cand);
          }
          methodCandidatesMemo.set(key, list);
        }
        return list.slice();
      };
      const varCandidatesMemo = new Map();
      const eligibleVarCandidates = (g, name) => {
        const key = `${g}|${name}`;
        let list = varCandidatesMemo.get(key);
        if (!list) {
          list = [];
          for (const cand of jvmVarsByName.get(name) || []) {
            if (cand.file === g) continue;
            if (!importEligible(g, cand.file, name)) continue;
            list.push(cand);
          }
          varCandidatesMemo.set(key, list);
        }
        return list.slice();
      };
      const kotlinVarCandidatesMemo = new Map();
      const eligibleKotlinVarCandidates = (g, name) => {
        const key = `${g}|${name}`;
        let list = kotlinVarCandidatesMemo.get(key);
        if (!list) {
          list = eligibleVarCandidates(g, name)
            .filter((cand) => files.get(cand.file).language === 'kotlin');
          kotlinVarCandidatesMemo.set(key, list);
        }
        return list.slice();
      };
      const getterCandidatesMemo = new Map();
      const eligibleGetterCandidates = (g, getterName) => {
        const key = `${g}|${getterName}`;
        let list = getterCandidatesMemo.get(key);
        if (!list) {
          list = eligibleMethodCandidates(g, getterName, 0)
            .filter((cand) => files.get(cand.file).language === 'java');
          getterCandidatesMemo.set(key, list);
        }
        return list.slice();
      };
      const ctorCandidatesMemo = new Map();
      const eligibleCtorCandidates = (g, className, arity) => {
        const key = `${g}|${className}|${arity}`;
        let list = ctorCandidatesMemo.get(key);
        if (!list) {
          list = [];
          for (const cand of jvmCtorsByClass.get(className) || []) {
            if (cand.file === g) continue;
            if (cand.def.visibility === 'private') continue;
            if (!arityCompatible({ arity }, cand.def)) continue;
            if (!importEligible(g, cand.file, className)) continue;
            list.push(cand);
          }
          ctorCandidatesMemo.set(key, list);
        }
        return list.slice();
      };
      for (const g of jvmFiles) {
        const gInfo = files.get(g);
        // Same-file top-level definitions shadow cross-file ones
        // for bare calls (a private top-level function is
        // file-scoped; a same-package redeclaration would not
        // compile), so a bare call that binds locally earns no
        // cross-file credit.
        const localTopLevel = new Map(); // name -> [defs]
        for (const d of gInfo.parsed.definitions || []) {
          if (d.kind === 'method' && !d.className && !d.local) {
            if (!localTopLevel.has(d.name)) localTopLevel.set(d.name, []);
            localTopLevel.get(d.name).push(d);
          }
        }
        for (const call of gInfo.parsed.calls || []) {
          if (!call.name || call.name === 'constructor') continue;
          let candidates = eligibleMethodCandidates(g, call.name, call.arity);
          if (!candidates.length) continue;
          const receiverClass = call.receiverClass || resolveReceiverCall(call);
          let useTiers = false;
          if (call.bare) {
            // A bare call binds to a same-file top-level definition
            // first, then to a member of the enclosing class or its
            // supertypes — never to an unrelated class's member.
            // An expect declaration is the exception: the call
            // binds the expect/actual pair, so the actuals must
            // still be credited by the pairing below.
            const localMatches = (localTopLevel.get(call.name) || []).filter((d) => arityCompatible(call, d));
            if (localMatches.length && !localMatches.some((d) => d.expect)) continue;
            if (localMatches.some((d) => d.expect)) {
              candidates = candidates.filter((c) => c.def.actual);
            }
            const ctxNames = [call.enclosingClass, ...(call.receiverContexts || [])].filter(Boolean);
            useTiers = ctxNames.length > 0;
            const reachable = contextChain(g, ctxNames);
            candidates = candidates.filter((cand) => {
              if (staticallyImported(g, cand, call.name)) return true;
              // An extension candidate binds a bare call only
              // through an implicit receiver it applies to — two
              // same-named extensions on different receivers
              // (okio's Buffer.commonReadByte beside
              // RealBufferedSource.commonReadByte) are told apart
              // by the call's context, not left ambiguous. A
              // member extension (declared inside a class) also
              // needs its dispatch receiver in scope: okio's
              // TestUtil.reverseBytes must not shadow the
              // top-level Util.reverseBytes outside TestUtil.
              if (cand.def.receiverType) {
                if (!ctxNames.length) return true;
                if (!extensionApplies(cand, reachable)) return false;
                if (cand.def.className) {
                  const cf = defClassFqcn(cand);
                  return Boolean(cf && reachable.has(cf));
                }
                return true;
              }
              if (!cand.def.className) return true;
              if (!ctxNames.length) return true;
              const cf = defClassFqcn(cand);
              return Boolean(cf && reachable.has(cf));
            });
          } else if (call.superAccess) {
            candidates = candidates.filter((cand) => superMatches(cand, call.enclosingClass, g));
          } else if (receiverClass) {
            useTiers = true;
            const dispatchChain = contextChain(g, [call.enclosingClass, ...(call.receiverContexts || [])]);
            candidates = candidates.filter((cand) => {
              // A member extension binds a receiver call only
              // with its dispatch receiver in scope (or named
              // as the receiver itself, the explicit form).
              if (cand.def.className && cand.def.receiverType) {
                const cf = defClassFqcn(cand);
                const dispatchInScope = Boolean(cf && dispatchChain.has(cf));
                if (!dispatchInScope) return receiverMatches(cand, receiverClass, g);
              }
              if (cand.def.receiverType === receiverClass) return true;
              // An extension on a supertype of the receiver's
              // type applies too (`fun BufferedSource.x()`
              // called on a Buffer).
              if (cand.def.receiverType
                && extensionApplies(cand, supertypeChain(resolveTypeName(g, receiverClass)))) return true;
              // A top-level candidate matches its file's facade
              // name (`KotlinSideKt.kotlinHelper()` from Java):
              // receiverMatches carries that rule (batch 127 —
              // Java calls gained receiverClass, and the old
              // class-only filter dropped every facade call).
              return receiverMatches(cand, receiverClass, g);
            });
          }
          if (!candidates.length) continue;
          // A same-file member (or extension) that the call
          // binds shadows cross-file extensions and top-level
          // declarations: member precedence is by type, not by
          // file, so excluding same-file definitions from the
          // candidate set must not hand the call to a cross-file
          // extension (batch 128: Gauge.read the member in the
          // caller's file vs Gauge.read the extension in
          // another). Cross-file members stay: an override in
          // another file still joins the dispatch family.
          const localShadow = (() => {
            const defs = (jvmMethodDefsByFile.get(g) || new Map()).get(call.name) || [];
            const bindsLocally = (d, chain) => {
              if (!arityCompatible(call, d)) return false;
              if (!paramCompatible(g, call, { file: g, def: d })) return false;
              if (d.className && !d.receiverType) {
                const cf = classFqcnByFileName.get(`${g}|${d.className}`) || resolveTypeName(g, d.className);
                return Boolean(cf && chain.has(cf));
              }
              if (d.receiverType) {
                const rf = resolveTypeName(g, d.receiverType);
                return Boolean(rf && chain.has(rf));
              }
              return false;
            };
            if (call.bare) {
              const chain = contextChain(g, [call.enclosingClass, ...(call.receiverContexts || [])]);
              return defs.some((d) => bindsLocally(d, chain));
            }
            if (receiverClass) {
              const chain = supertypeChain(resolveTypeName(g, receiverClass));
              return defs.some((d) => bindsLocally(d, chain));
            }
            return false;
          })();
          if (localShadow) {
            candidates = candidates.filter((c) => c.def.className && !c.def.receiverType);
            if (!candidates.length) continue;
          }
          candidates = refineCandidates(g, call, candidates, useTiers);
          if (!candidates.length) continue;
          // Kotlin expect/actual: the compiler pairs an expect
          // declaration with its actuals across source sets, so a
          // call matching the pair credits the whole pair. The
          // expect usually sits in the caller's own (common) file,
          // so it counts toward the pair even though same-file
          // candidates are excluded above.
          const pair = candidates.filter((c) => c.def.expect || c.def.actual);
          const expectInCaller = ((jvmExpectDefsByFile.get(g) || new Map()).get(call.name) || [])
            .some((d) => arityCompatible(call, d));
          if ((expectInCaller || pair.some((c) => c.def.expect)) && pair.some((c) => c.def.actual)) {
            for (const c of pair) credit(c, g, { startIndex: call.startIndex });
            candidates = candidates.filter((c) => !pair.includes(c));
            if (!candidates.length) continue;
          }
          if (candidates.length === 1) {
            credit(candidates[0], g, { startIndex: call.startIndex });
            continue;
          }
          // Dispatch family: one base declaration plus overrides in
          // its subtypes — a call through the base type reaches
          // the base and every override, so the whole family is
          // credited. Anything else stays ambiguous: no credit.
          // The family is derived from the supertype graph (batch
          // 127): Java definitions carry no override flag, so the
          // flag-based test never formed a Java family — a call on
          // a JsonElement receiver left JsonElement.toString and
          // its overrides uncredited. A base is a candidate whose
          // class sits in every other candidate's supertype chain;
          // exactly one base makes a family. The override-flag
          // form stays as a fallback for candidates the graph
          // cannot place (extension functions).
          const chainBases = candidates.filter((c) => {
            const cf = defClassFqcn(c);
            if (!cf) return false;
            return candidates.every((o) => {
              if (o === c) return true;
              const of = defClassFqcn(o);
              return Boolean(of && of !== cf && supertypeChain(of).has(cf));
            });
          });
          if (chainBases.length === 1) {
            for (const c of candidates) credit(c, g, { startIndex: call.startIndex });
            continue;
          }
          // Enum-constant bodies override the enum's abstract
          // methods under the enum's own class name, so the
          // chain test (which needs distinct class FQCNs) never
          // forms their family: one abstract candidate plus
          // anonymous-class candidates of the same class is a
          // family too (gson LongSerializationPolicy.typeAdapter,
          // batch 133 — without this the call credited nothing
          // and the constant bodies looked dead).
          const sameClassBases = candidates.filter((c) => c.def.abstract
            && candidates.every((o) => o === c
              || (o.def.anonymousClass && defClassFqcn(o) === defClassFqcn(c))));
          if (sameClassBases.length === 1) {
            for (const c of candidates) credit(c, g, { startIndex: call.startIndex });
            continue;
          }
          const bases = candidates.filter((c) => !c.def.override);
          if (bases.length === 1) {
            const baseFqcn = defClassFqcn(bases[0]);
            const family = candidates.every((c) => c === bases[0]
              || (c.def.override && baseFqcn && supertypeChain(defClassFqcn(c)).has(baseFqcn)));
            if (family) for (const c of candidates) credit(c, g, { startIndex: call.startIndex });
          }
        }
        // Expect/actual properties pair the same way over bare
        // reads: common code reading the expect val reaches every
        // actual val through the compiler's pairing.
        for (const name of gInfo.parsed.bareReferences || []) {
          const varCandidates = (jvmExpectActualVarsByName.get(name) || [])
            .filter((c) => c.file !== g && importEligible(g, c.file, name));
          if (!varCandidates.length) continue;
          const expectInCaller = ((jvmExpectDefsByFile.get(g) || new Map()).get(name) || []).length > 0;
          if ((expectInCaller || varCandidates.some((c) => c.def.expect)) && varCandidates.some((c) => c.def.actual)) {
            for (const c of varCandidates) credit(c, g, { usesName: name });
          }
        }
        // Destructuring reads a data class's constructor properties
        // positionally: a componentN call on a receiver of known
        // data-class type credits the Nth constructor property.
        for (const call of gInfo.parsed.calls || []) {
          const m = call.name && call.name.match(/^component(\d+)$/);
          if (!m || !call.receiverClass) continue;
          const idx = parseInt(m[1], 10) - 1;
          for (const [f, props] of jvmDataPropsByClass.get(call.receiverClass) || []) {
            if (f === g) continue;
            if (!importEligible(g, f, call.receiverClass)) continue;
            if (props[idx]) credit({ file: f, def: props[idx] }, g, { startIndex: call.startIndex });
          }
        }
        // Cross-file member reads and writes (batch 127): a
        // property/field read in another file (`holder.prop`,
        // `Holder.STATIC`, a bare top-level or inherited read, a
        // write) credits the definition under the same
        // unambiguous-target rule as calls. Before this channel
        // every live cross-file read graded REVIEW "reachable from
        // outside this file" with 0 readers — the evidence said
        // nothing reads it (probe: 14 of 16 findings in
        // a-kotlin-reads, 8 of 17 in b-java-reads). Private members
        // are excluded: no cross-file read can reach them. A bare
        // read that binds a same-file member or top-level (the
        // enclosing class's own field shadows an imported name)
        // earns no cross-file credit.
        const localVarBinds = (name, enclosingClass, receiverContexts) => {
          const encChain = contextChain(g, [enclosingClass, ...(receiverContexts || [])]);
          return ((jvmVarDefsByFile.get(g) || new Map()).get(name) || []).some((d) => {
            if (!d.className) return true;
            const cf = classFqcnByFileName.get(`${g}|${d.className}`);
            return Boolean(cf && encChain.has(cf));
          });
        };
        const memberCandidates = (name, read) => {
          let candidates = eligibleVarCandidates(g, name);
          if (read.superAccess) {
            candidates = candidates.filter((c) => superMatches(c, read.enclosingClass, g));
          } else if (read.bare) {
            const ctxNames = [read.enclosingClass, ...(read.receiverContexts || [])].filter(Boolean);
            const encChain = contextChain(g, ctxNames);
            candidates = candidates.filter((c) => {
              if (!c.def.className) return true;
              if (staticallyImported(g, c, name)) return true;
              if (!ctxNames.length) return true;
              const cf = defClassFqcn(c);
              if (!cf || !encChain.has(cf)) return false;
              // A member extension property also needs its
              // extension receiver in scope.
              if (c.def.receiverType) return extensionApplies(c, encChain);
              return true;
            });
          } else if (read.receiverClass) {
            const dispatchChain = contextChain(g, [read.enclosingClass, ...(read.receiverContexts || [])]);
            candidates = candidates.filter((c) => {
              // A member extension property needs its dispatch
              // receiver in scope, like the call channel.
              if (c.def.className && c.def.receiverType) {
                const cf = defClassFqcn(c);
                if (!cf || !dispatchChain.has(cf)) return receiverMatches(c, read.receiverClass, g);
              }
              // An extension property binds a read on a receiver
              // of its receiver type (or a subtype), like the
              // call channel.
              if (c.def.receiverType) {
                return c.def.receiverType === read.receiverClass
                  || extensionApplies(c, supertypeChain(resolveTypeName(g, read.receiverClass)));
              }
              return receiverMatches(c, read.receiverClass, g);
            });
          }
          return candidates;
        };
        for (const read of gInfo.parsed.memberReads || []) {
          if (!read.name) continue;
          if (read.bare && localVarBinds(read.name, read.enclosingClass, read.receiverContexts)) continue;
          // An invoked read (`obj.check()`, batch 131) is a call
          // first: when a real method candidate survives the
          // call channel's own filters, the call binds the
          // method and the property earns nothing — only a
          // function-typed property with no method rival is
          // read by invoking it.
          if (read.invoked) {
            const methodRivals = eligibleMethodCandidates(g, read.name, read.arity).filter((cand) => {
              if (read.superAccess) return superMatches(cand, read.enclosingClass, g);
              if (read.receiverClass) return receiverMatches(cand, read.receiverClass, g)
                || Boolean(cand.def.receiverType && (cand.def.receiverType === read.receiverClass
                  || extensionApplies(cand, supertypeChain(resolveTypeName(g, read.receiverClass)))));
              return true;
            });
            if (methodRivals.length) continue;
          }
          let candidates = memberCandidates(read.name, read);
          // Member-before-extension precedence and extension
          // specificity, as in the call channel (batch 128).
          if (read.receiverClass) candidates = mostSpecific(applyTiers(candidates));
          if (candidates.length === 1) {
            credit(candidates[0], g, { startIndex: read.startIndex });
            continue;
          }
          // Expect/actual properties pair over receiver reads
          // too (batch 128): a read matching the pair credits
          // the expect declaration and every actual — the
          // bareReferences loop above covers only bare reads.
          if (candidates.length > 1) {
            const pair = candidates.filter((c) => c.def.expect || c.def.actual);
            if (pair.length === candidates.length
              && pair.some((c) => c.def.expect) && pair.some((c) => c.def.actual)) {
              for (const c of pair) credit(c, g, { startIndex: read.startIndex });
              continue;
            }
            // Property dispatch family (batch 133): a read
            // through the base type reaches the base property
            // and every override, like the call channel's
            // family — without it, kotlinx-datetime's
            // builderRepresentation getters earned no credit
            // and their callees cascaded.
            const chainBases = candidates.filter((c) => {
              const cf = defClassFqcn(c);
              if (!cf) return false;
              return candidates.every((o) => {
                if (o === c) return true;
                const of = defClassFqcn(o);
                return Boolean(of && of !== cf && supertypeChain(of).has(cf));
              });
            });
            if (chainBases.length === 1) {
              for (const c of candidates) credit(c, g, { startIndex: read.startIndex });
            }
            continue;
          }
          // Kotlin synthetic property: `holder.label` where the
          // Java class declares getLabel() — the read binds the
          // getter, not a field. Only when no field candidate
          // survived (a real field wins the syntax), and only for
          // a navigation read: a bare `label` never binds a getter.
          if (gInfo.language !== 'kotlin' || read.bare) continue;
          const cap = read.name.charAt(0).toUpperCase() + read.name.slice(1);
          const getters = [];
          for (const getterName of [`get${cap}`, `is${cap}`]) {
            for (const cand of eligibleGetterCandidates(g, getterName)) {
              if (read.superAccess && !superMatches(cand, read.enclosingClass, g)) continue;
              if (read.receiverClass && !receiverMatches(cand, read.receiverClass, g)) continue;
              getters.push(cand);
            }
          }
          if (getters.length === 1) credit(getters[0], g, { startIndex: read.startIndex });
        }
        // Java accessor calls onto Kotlin properties (batch 127):
        // `holder.getProp()`, `holder.setProp(v)`,
        // `FacadeKt.getTopVal()`, `Outer.Companion.getProp()` read
        // or write the Kotlin property, whose definition name is
        // the property name — the call channel cannot see it.
        // Kotlin's accessor naming: get + Capitalized(name), a
        // name starting with `is` keeps its getter (`isReady()`)
        // and its setter replaces the prefix (`setReady(v)`).
        // The channel fires only when no real method of that name
        // survives the call channel's own filters — a Java
        // getX() method is the call channel's business.
        const decapitalize = (s) => (/^[A-Z][A-Z]/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));
        for (const call of gInfo.parsed.calls || []) {
          if (!call.name || call.name === 'constructor') continue;
          const propNames = [];
          let m;
          const readArity = call.arity === 0 || (call.methodRef && call.arity === null);
          const writeArity = call.arity === 1 || (call.methodRef && call.arity === null);
          if (readArity && (m = call.name.match(/^get([A-Z].*)$/))) propNames.push(decapitalize(m[1]));
          if (readArity && (m = call.name.match(/^is([A-Z].*)$/))) propNames.push(`is${m[1]}`);
          if (writeArity && (m = call.name.match(/^set([A-Z].*)$/))) {
            propNames.push(decapitalize(m[1]), `is${m[1]}`);
          }
          if (!propNames.length) continue;
          const methodCandidates = eligibleMethodCandidates(g, call.name, call.arity).filter((cand) => {
            if (call.superAccess) return superMatches(cand, call.enclosingClass, g);
            if (call.receiverClass) return receiverMatches(cand, call.receiverClass, g);
            return true;
          });
          if (methodCandidates.length) continue;
          const candidates = [];
          for (const propName of propNames) {
            for (const cand of eligibleKotlinVarCandidates(g, propName)) candidates.push(cand);
          }
          const filtered = call.superAccess
            ? candidates.filter((c) => superMatches(c, call.enclosingClass, g))
            : call.receiverClass
              ? candidates.filter((c) => receiverMatches(c, call.receiverClass, g))
              : candidates;
          if (filtered.length === 1) credit(filtered[0], g, { startIndex: call.startIndex });
        }
        // Constructor calls (batch 127): `new Gadget(1)`,
        // `Widget(3)`, `Sub : Base(1)`, `super(7)`, `Gadget::new`
        // credit the constructor definition they invoke. The
        // class definition already earned its type-reference
        // credit; the constructor REVIEW ("reachable from
        // outside") was pure noise for a constructed class. Overload
        // resolution prefers an exact-arity constructor over a
        // varargs or default-argument widening, so exact candidates
        // win before the unique-candidate rule applies. A super
        // call targets the direct supertypes of the enclosing
        // class. Private constructors are excluded: only same-file
        // code (the class itself, a nested class, a companion) can
        // invoke one, and the same-file arity channel owns those.
        // Implicit super() calls (a Java subclass constructor with
        // no explicit super/this) are not recorded by the parser
        // and earn no credit — a recorded limit.
        const exactArity = (call, def) => {
          if (call.arity === null || call.arity === undefined) return false;
          if (def.varargs) return false;
          return call.arity === def.arity;
        };
        for (const call of gInfo.parsed.calls || []) {
          if (call.name !== 'constructor') continue;
          let targetNames = [];
          if (call.forClass) {
            targetNames = [call.forClass];
          } else if (call.enclosingClass) {
            const encFqcn = resolveTypeName(g, call.enclosingClass);
            targetNames = [...(supertypesByFqcn.get(encFqcn) || [])].map((fq) => fq.split('.').pop());
          }
          if (!targetNames.length) continue;
          let candidates = [];
          for (const t of targetNames) {
            for (const cand of eligibleCtorCandidates(g, t, call.arity)) candidates.push(cand);
          }
          const exact = candidates.filter((c) => exactArity(call, c.def));
          if (exact.length) candidates = exact;
          candidates = refineCandidates(g, call, candidates, false);
          if (candidates.length === 1) credit(candidates[0], g, { startIndex: call.startIndex });
          // A capitalized Kotlin callee is recorded as a
          // constructor call, but Kotlin factory functions are
          // capitalized too (kotlinx-datetime's ReducedIntParser):
          // when no constructor matches, a same-named function
          // candidate is the real target (batch 133).
          else if (candidates.length === 0 && call.forClass) {
            const fnCandidates = eligibleMethodCandidates(g, call.forClass, call.arity)
              .filter((cand) => !cand.def.isConstructor);
            const refined = refineCandidates(g, call, fnCandidates, false);
            if (refined.length === 1) credit(refined[0], g, { startIndex: call.startIndex });
          }
          // Expect/actual constructors pair like members (batch
          // 128): a construction matching the pair credits the
          // expect constructor and every actual.
          else if (candidates.length > 1) {
            const pair = candidates.filter((c) => c.def.expect || c.def.actual);
            if (pair.length === candidates.length
              && pair.some((c) => c.def.expect) && pair.some((c) => c.def.actual)) {
              for (const c of pair) credit(c, g, { startIndex: call.startIndex });
            }
          }
        }
        // Type references credit class definitions the same way: a
        // class named in a type position, a supertype list or a
        // constructor call in an eligible file is used, so its
        // "whole dead classes are out of scope" REVIEW is noise.
        // The parsers' bareReferences carry type names (binding-
        // resolved, so a same-named local never counts), and the
        // unique-candidate rule keeps the credit precise. The
        // constructor definition itself is not credited — public
        // constructors stay REVIEW, as in same-file grading.
        for (const name of gInfo.parsed.bareReferences || []) {
          if (!/^[A-Z]/.test(name)) continue;
          const candidates = (jvmClassFilesByName.get(name) || [])
            .filter((f) => f !== g && importEligible(g, f, name));
          if (candidates.length !== 1) continue;
          const classDef = (files.get(candidates[0]).parsed.definitions || [])
            .find((d) => d.kind === 'class' && d.name === name);
          if (classDef) credit({ file: candidates[0], def: classDef }, g, { usesName: name });
        }
      }
      // A companion object whose member earned cross-file credit
      // is itself used: `Holder.companionProp` never names the
      // Companion class, so the type channel cannot credit it,
      // and its "whole dead classes" REVIEW would outlive the
      // member credit that proves it live. Credit the companion
      // definition from the same callers when a credited member's
      // range sits inside it.
      for (const [def, callers] of [...jvmCredited]) {
        const f = jvmDefFile.get(def);
        if (!f || files.get(f).language !== 'kotlin') continue;
        for (const d of jvmCompanionsByFile.get(f) || []) {
          if (d.className !== def.className) continue;
          if (def.startLine >= d.startLine && def.endLine <= d.endLine) {
            for (const g of callers) credit({ file: f, def: d }, g);
            // The companion inherits the member's caller-def
            // attribution (batch 133): the same callers reach it,
            // so its cascade verdict matches the member's.
            const memberRec = jvmCreditedBy.get(def);
            const companionRec = jvmCreditedBy.get(d);
            if (memberRec && companionRec) {
              for (const c of memberRec.defs) companionRec.defs.add(c);
              for (const g of memberRec.topFiles) companionRec.topFiles.add(g);
              for (const g of memberRec.unattributedFiles) companionRec.unattributedFiles.add(g);
              for (const g of [...companionRec.unattributedFiles]) {
                if (!memberRec.unattributedFiles.has(g)) companionRec.unattributedFiles.delete(g);
              }
            }
          }
        }
      }
    }
  }

  // --- classic scripts and global-scope calls (Django admin JS) ---
  // A classic (non-module) script has no module syntax: `module.exports`
  // counts even when it binds no names (`module.exports = {}`), and so
  // does `export {}`, so the flag comes from the parser, not from the
  // import/export lists. Top-level declarations of a classic script are
  // globals of the page they load on — callable by bare name from any
  // other script loaded with them. A bare-name call in one classic
  // script resolves to the global definition of that name when exactly
  // one top-level definition of it exists repo-wide: the calling file
  // neither defines nor imports the name (a local binding would win),
  // and the definition sits in another classic script. Names defined
  // more than once are ambiguous and resolve to nothing; a global with
  // no in-repo caller is still graded on its own evidence (a plain
  // script's unreferenced function is SAFE — a classic script is not a
  // free pass, only its observed cross-script calls are).
  // Calls only, not bare references: a member access (`obj.foo()`)
  // records the same base name as a global call, and a bare reference
  // is not a call.
  const classicScripts = new Set();
  for (const [f, info] of files) {
    if (info.language !== 'js' || !info.parsed) continue;
    if (!info.parsed.hasModuleSyntax) classicScripts.add(f);
  }
  const globalDefs = new Map(); // name -> abs file of the unique global definition
  {
    const defCounts = new Map(); // name -> top-level runtime defs with that name
    const classicDefFile = new Map(); // name -> file, when a classic script defines it
    for (const [f, info] of files) {
      if (info.language !== 'js' || !info.parsed) continue;
      for (const d of info.parsed.definitions || []) {
        if (d.local || d.kind === 'method' || d.kind === 'type') continue;
        defCounts.set(d.name, (defCounts.get(d.name) || 0) + 1);
        if (classicScripts.has(f) && !classicDefFile.has(d.name)) classicDefFile.set(d.name, f);
      }
    }
    for (const [name, f] of classicDefFile) {
      if (defCounts.get(name) === 1) globalDefs.set(name, f);
    }
  }
  for (const [g, ginfo] of files) {
    if (!classicScripts.has(g) || !ginfo.parsed) continue;
    const definedHere = new Set();
    for (const d of ginfo.parsed.definitions || []) {
      if (!d.local && d.kind !== 'method' && d.kind !== 'type') definedHere.add(d.name);
    }
    const importedHere = new Set();
    for (const imp of ginfo.parsed.imports || []) for (const n of imp.names || []) importedHere.add(n.local);
    for (const call of ginfo.parsed.calls || []) {
      // A `new X()` in a classic script constructs the global X: the
      // parser records it as a `constructor` call with the constructed
      // name in `forClass` (the member-access base — `new ns.X()`
      // builds X), so the global lookup must use forClass, not the
      // literal call name `constructor`. Without this, vuejs/vue's
      // `new MemoryStats()` in the classic script
      // benchmarks/dbmon/lib/monitor.js never rescued the global
      // MemoryStats defined in benchmarks/dbmon/lib/memory-stats.js.
      // A plain call to a function literally named `constructor` has
      // no forClass, so it still resolves under its own name.
      const name = call.name === 'constructor' && call.forClass ? call.forClass : call.name;
      if (definedHere.has(name) || importedHere.has(name)) continue;
      const defFile = globalDefs.get(name);
      if (!defFile || defFile === g) continue;
      const map = symbolUsage.get(defFile);
      const u = map && map.get(name);
      if (u) u.calledIn.add(g);
    }
  }

  return {
    files, importers, importsByFile, externalDeps, reachable,
    filesMentioning, filesMentioningDep, filesMentioningFile, symbolUsage, reExports, reExportedFiles, reExporters, classicScripts, jvmCredited, jvmCreditedBy,
  };
}

module.exports = { analyze, resolveRelative, mentionRegExp, depMentionRegExp, exportsMapCoversSubpath };
