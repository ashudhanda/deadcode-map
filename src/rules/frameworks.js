'use strict';

/**
 * Framework rule-pack loader and matcher.
 * Pre-compiles regexes and Sets once at load time instead of recompiling
 * on every file / symbol during grading.
 *
 * Behaviour is identical to the inline helpers this replaces, with
 * the same reason strings — the web-batch15 tests pin
 * `decorator "register"` etc. exactly. Decorator matching is
 * boundary-aware since batch 130 (see decoratorMatches): dotted
 * spellings still match, a pack entry that is merely a substring
 * of a longer annotation name no longer does. Only the regex
 * compilation is hoisted.
 */

const fs = require('fs');
const path = require('path');
const { toPosix } = require('../discover');

function compilePatterns(list) {
  const out = [];
  for (const pat of list || []) {
    try {
      out.push({ raw: pat, re: new RegExp(pat) });
    } catch (_) {
      /* ignore malformed regex in user pack */
    }
  }
  return out;
}

function loadFrameworks(dir, configEntryDirs, root, configEntryFiles) {
  const packs = [];
  if (!fs.existsSync(dir)) return packs;
  for (const f of fs.readdirSync(dir).sort()) {
    if (!f.endsWith('.json')) continue;
    try {
      const pack = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      pack._file = f;
      packs.push(pack);
    } catch (_) {
      /* bad pack — skip, do not crash */
    }
  }
  // Config-directory entry patterns are appended before compiling,
  // so the compiled regexes include them (batch 79). Config-file
  // entry patterns (batch 80) are appended the same way.
  applyConfigEntryPatterns(packs, configEntryDirs, root, configEntryFiles);
  for (let i = packs.length - 1; i >= 0; i--) {
    const pack = packs[i];
    try {
      // Non-enumerable compiled indexes so JSON.stringify(packs) for the
      // cache config hash stays deterministic and identical to raw JSON.
      Object.defineProperty(pack, '_compiled', {
        enumerable: false,
        value: {
          entryPatterns: compilePatterns(pack.entryPatterns),
          keepFiles: compilePatterns(pack.keepFiles),
          keepExports: new Set(pack.keepExports || []),
          keepNames: new Set(pack.keepNames || []),
          // Dependencies the framework itself consumes (batch 114):
          // Nuxt requires vue but app code never imports it — the
          // SFC compiler and the framework runtime do — so the
          // dead-dependency check credits it when the pack applies.
          keepDependencies: new Set(pack.keepDependencies || []),
          // Entry-kind-scoped export keeps (batch 119): kind ->
          // Set of export names the framework resolves in a file
          // discovery registered under that kind (Gatsby Node /
          // browser / SSR APIs, page Head / getServerData /
          // config, ...). Scoped by kind, never pack-global:
          // `config` and `query` are generic names, and a global
          // keep would hide dead exports package-wide. The kind
          // comes from discovery's registration, so the keep
          // fires only in a file the framework actually loads.
          entryKindExports: new Map(
            Object.entries(pack.entryKindExports || {})
              .filter(([, v]) => Array.isArray(v))
              .map(([k, v]) => [k, new Set(v.filter((n) => typeof n === 'string'))])),
          // Kinds whose `graphql`-tagged exports the framework
          // extracts whatever their name (batch 119: a Gatsby
          // page query's export name is arbitrary).
          graphqlTagKinds: new Set(pack.graphqlTagKinds || []),
          keepDecorators: pack.keepDecorators || [],
          keepClassAnnotations: new Set(pack.keepClassAnnotations || []),
          // Class-context method keeps: interface name -> method
          // names the framework calls on an implementing class
          // (NestJS PipeTransform.transform, NestInterceptor
          // .intercept), class-decorator name -> method names it
          // calls on a decorated class (gateway hooks under
          // @WebSocketGateway, lifecycle hooks under @Injectable),
          // and the class decorators whose constructor the
          // framework's DI container calls. The parser records the
          // enclosing class's decorators and implements list on
          // each method definition; a same-named helper in an
          // ordinary class matches none of these.
          interfaceMethods: new Map(
            Object.entries(pack.interfaceMethods || {})
              .filter(([, v]) => Array.isArray(v))
              .map(([k, v]) => [k, new Set(v.filter((n) => typeof n === 'string'))])),
          classDecoratorMethods: new Map(
            Object.entries(pack.classDecoratorMethods || {})
              .filter(([, v]) => Array.isArray(v))
              .map(([k, v]) => [k, new Set(v.filter((n) => typeof n === 'string'))])),
          stereotypeConstructors: pack.stereotypeConstructors || [],
          // Languages the pack's symbol keeps apply to. A JVM
          // stereotype (@Component, @Module) or a Python protocol
          // name (save, clean) must not keep a same-named
          // TypeScript decorator or method — Angular's @Component
          // and Nest's @Module are different frameworks, and an
          // unreferenced Angular component is genuinely dead.
          // Absent means every language (the entry-pattern packs).
          languages: Array.isArray(pack.languages) && pack.languages.length
            ? new Set(pack.languages.filter((l) => typeof l === 'string'))
            : null,
          // Constructor -> role for decorator-receiver resolution
          // (batch 47): e.g. fastapi.json maps APIRouter -> router, so
          // `@api.post` with `api = APIRouter()` in the same file
          // resolves to the pack's `router.post` entry.
          receiverConstructors: pack.receiverConstructors || {},
        },
      });
    } catch (_) {
      /* bad pack — skip, do not crash */
      packs.splice(i, 1);
    }
  }
  return packs;
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Config-directory entry pattern (batch 79): a regex over the
// repo-relative path matching the files a config directory makes
// entries — directly in it, or at any depth for the recursive
// (Wrangler) shape. The same set the discover.js file rule marks,
// so a file and its symbols never split. Root-anchored on purpose:
// the relative dir is the full path from the scan root, so a
// `functions/` pattern must not also match `src/functions/` —
// Cloudflare Pages only loads the root functions/ directory.
function configEntryPattern(relDir, recursive) {
  const esc = escapeRegExp(toPosix(relDir));
  return recursive ? `^${esc}/` : `^${esc}/[^/]+$`;
}

// Config-directory nested entry patterns (batch 85): the three
// Netlify directory-per-function shapes over the repo-relative path
// — a direct child, a first-level subdirectory's `index` file, and a
// first-level subdirectory's same-named file (the `([^/]+)/\1`
// backreference matches `<subdir>/<subdir>.js` without matching a
// sibling helper like `<subdir>/util.js`). The same set the
// discover.js file rule marks (isNetlifyNestedEntry), so a file and
// its symbols never split. The extension part is `[^/.]+`, not
// `[^/]+`: the file rule strips one extension, so `index.d.ts` is
// not the `index` entry (its base is `index.d`) and the pattern must
// not match it either. A helper inside a subdirectory or a file
// two levels down matches none of the three.
function configEntryNestedPatterns(relDir) {
  const esc = escapeRegExp(toPosix(relDir));
  return [
    `^${esc}/[^/]+$`,
    `^${esc}/[^/]+/index\\.[^/.]+$`,
    `^${esc}/([^/]+)/\\1\\.[^/.]+$`,
  ];
}

// Config-file entry pattern (batch 80): a regex over the
// repo-relative path matching exactly the one file a config names —
// an Astro image-service entrypoint, for example. Anchored at both
// ends on purpose: the pattern must not also match a sibling file
// (`service.ts.bak`) or the same path under another package.
function configEntryFilePattern(relFile) {
  return `^${escapeRegExp(toPosix(relFile))}$`;
}

// Config-directory entry patterns (batch 79): the netlify / wrangler /
// drizzle packs keep their files' symbols via entryPatterns, but the
// directory is a config value, not a fixed path — so the patterns are
// computed from the discovery's configEntryDirs and appended to the
// matching pack before its regexes compile. A pack loaded without
// them keeps only its static default patterns (netlify's default dir,
// wrangler's root functions/). A directory at or above the scan root
// is never injected: it would match nothing (outside) or everything
// (the root itself). Duplicate patterns are not appended twice.
// Config-file entries (batch 80) work the same way for the astro
// pack: the entrypoint is always a config value, so the pack has no
// static pattern at all and keeps only what the discovery names.
function applyConfigEntryPatterns(packs, configEntryDirs, root, configEntryFiles) {
  if (!root) return;
  const byFile = { 'netlify.json': 'netlify', 'netlify-server.json': 'netlify-server', 'netlify-included.json': 'netlify-included', 'netlify-plugin.json': 'netlify-plugin', 'wrangler.json': 'wrangler', 'drizzle.json': 'drizzle', 'astro.json': 'astro', 'function-handlers.json': 'function-handler', 'nuxt.json': 'nuxt', 'angular.json': 'angular' };
  for (const pack of packs || []) {
    const kind = byFile[pack && pack._file];
    if (!kind) continue;
    pack.entryPatterns = pack.entryPatterns || [];
    if (Array.isArray(configEntryDirs) && configEntryDirs.length) {
      for (const e of configEntryDirs) {
        if (e.kind !== kind) continue;
        const rel = path.relative(root, e.dir);
        if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) continue;
        const pats = e.nested ? configEntryNestedPatterns(rel) : [configEntryPattern(rel, Boolean(e.recursive))];
        for (const pat of pats) {
          if (!pack.entryPatterns.includes(pat)) pack.entryPatterns.push(pat);
        }
      }
    }
    if (Array.isArray(configEntryFiles) && configEntryFiles.length) {
      for (const e of configEntryFiles) {
        if (e.kind !== kind) continue;
        const rel = path.relative(root, e.file);
        if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) continue;
        const pat = configEntryFilePattern(rel);
        if (!pack.entryPatterns.includes(pat)) pack.entryPatterns.push(pat);
      }
    }
  }
}

// A pack may declare `requires`: detection signals that must hold for
// the pack to apply at all. A pack with no `requires` always applies.
// Each declared condition is an alternative (OR): the pack applies
// when ANY of its signals is present in the repo. Five packs declare
// requires today: next.json, sveltekit.json, remix.json and ember.json
// (packageDependency) and ember-addon.json (packageKeyword). Their
// entryPatterns (`app/`, `pages/`, `routes/`, `addon/`) and keepExports
// (`default`, `middleware`, `config`, `load`, `GET`, `loader`, ...)
// match real code in repos without the framework, so applying them
// unconditionally hid dead code as KEEP. The signals are the two facts that actually identify
// a Next.js repo: a `next` entry in a package.json dependency block,
// or a `next.config.*` file. A `.tsx` file under `app/` / `pages/` is
// deliberately NOT a signal: Vite, Gatsby and Remix apps have those
// too, and the gate exists to stop hiding their dead code.
// (Audit 2026-12-04 §2.2; batch 54.)
function packApplies(pack, signals) {
  const req = pack && pack.requires;
  if (!req || typeof req !== 'object') return true;
  let gated = false;
  // packageDependency may be one name or a list of alternatives
  // (batch 56: Remix is identified by @remix-run/node OR
  // @remix-run/react — either one is enough). A name that is not a
  // string is ignored, never a match.
  const depNames = Array.isArray(req.packageDependency)
    ? req.packageDependency.filter((d) => typeof d === 'string')
    : (typeof req.packageDependency === 'string' ? [req.packageDependency] : []);
  if (depNames.length > 0) {
    gated = true;
    if (signals && signals.deps) {
      for (const name of depNames) {
        if (signals.deps.has(name)) return true;
      }
    }
  }
  // packageKeyword may be one keyword or a list of alternatives
  // (batch 65: an Ember addon declares the `ember-addon` keyword in
  // package.json — Knip's isAddon test. A dependency alone cannot
  // tell an addon from an app, so the addon pack is keyword-gated
  // while ember.json stays dep-gated). A keyword that is not a
  // string is ignored, never a match.
  const keywordNames = Array.isArray(req.packageKeyword)
    ? req.packageKeyword.filter((k) => typeof k === 'string')
    : (typeof req.packageKeyword === 'string' ? [req.packageKeyword] : []);
  if (keywordNames.length > 0) {
    gated = true;
    if (signals && signals.keywords) {
      for (const name of keywordNames) {
        if (signals.keywords.has(name)) return true;
      }
    }
  }
  if (typeof req.configFile === 'string') {
    gated = true;
    try {
      const re = new RegExp(req.configFile);
      if (signals && signals.configFiles) {
        for (const base of signals.configFiles) {
          if (re.test(base)) return true;
        }
      }
    } catch (_) { /* malformed regex — treat as no match */ }
  }
  // No recognised condition: treat as undeclared, so a typo cannot
  // silently disable a pack.
  return !gated;
}

// Detection signals for the packs' `requires` fields, computed from
// the discovery of one scan. `deps` is every dependency name in every
// package.json found in the walk (dependencies + devDependencies —
// the same merge discover.js uses for its app-framework signal, so a
// `next` devDependency counts); `keywords` is every package.json
// `keywords` entry found the same way (batch 65: the `ember-addon`
// keyword identifies an Ember addon package); `configFiles` is every file basename
// in the walk, so a pack's configFile regex can match `next.config.ts`
// at any depth. The root manifest (discovery.pkg) is read too, so a
// scan still detects the framework when the walk itself found no
// package.json. A discovery without allFiles (a hand-built grading
// context) yields no signals, so gated packs do not apply there.
//
// Repo-wide on purpose, and kept for callers that ask about the repo
// as a whole (tests, tooling). Grading does NOT use it: a sibling
// package's `next` dependency must not gate packs for an unrelated
// package in the same monorepo, so grading uses the per-package
// buildPackageSignalIndex below (batch 55).
function detectFrameworkSignals(discovery) {
  const deps = new Set();
  const keywords = new Set();
  const configFiles = new Set();
  const addDeps = (manifest) => {
    if (!manifest || typeof manifest !== 'object') return;
    for (const block of [manifest.dependencies, manifest.devDependencies]) {
      if (block && typeof block === 'object') {
        for (const name of Object.keys(block)) deps.add(name);
      }
    }
    if (Array.isArray(manifest.keywords)) {
      for (const k of manifest.keywords) if (typeof k === 'string') keywords.add(k);
    }
  };
  addDeps(discovery && discovery.pkg);
  const allFiles = (discovery && discovery.allFiles) || [];
  for (const f of allFiles) {
    const base = path.basename(f);
    configFiles.add(base);
    if (base === 'package.json') {
      try { addDeps(JSON.parse(fs.readFileSync(f, 'utf8'))); } catch (_) { /* unreadable manifest — skip it */ }
    }
  }
  return { deps, keywords, configFiles };
}

// The packs that apply to this repo: every pack whose `requires`
// (if any) is satisfied by the repo's detection signals. Packs with
// no `requires` always apply. This is the repo-wide answer, kept for
// callers that ask about the repo as a whole. Grading uses
// activePacksForFile below instead: the same question, answered per
// file from that file's nearest package, so a gated pack's entry
// patterns, keepExports, keepNames, keepDecorators and app-object
// roles never fire in a package that does not show the framework —
// file, symbol, decorator and seeding paths all see the same
// per-file active set.
function activePacks(packs, discovery) {
  const signals = detectFrameworkSignals(discovery);
  return (packs || []).filter((p) => packApplies(p, signals));
}

// Per-package detection signals (batch 55). A monorepo holds several
// packages, and the framework gate must be answered per package: the
// nearest manifest decides. The index maps each directory that holds
// a package.json (its dependency names) or a pack config file (its
// basename) to that directory's signals, then signalsForFile walks up
// from a file and returns the FIRST such directory — the nearest
// package boundary. A file with no package boundary above it (up to
// the scan root) gets empty signals, so a gated pack does not apply
// to it: with no manifest to attribute the framework to, hiding dead
// code would be a guess. A next.config.* file alone marks its
// directory (batch 54's config-only control still holds — a Next.js
// app with no package.json keeps its pages). A package.json dir wins
// over a config file in a higher directory: the nearer package is
// the file's package, so a plain lib inside a Next.js monorepo is
// scanned as ordinary code even when the repo root carries a
// next.config.*. The root manifest (discovery.pkg) counts for the
// scan root, so a single-package repo behaves exactly as before.
function buildPackageSignalIndex(packs, discovery) {
  const configRes = [];
  for (const pack of packs || []) {
    const req = pack && pack.requires;
    if (req && typeof req.configFile === 'string') {
      try { configRes.push(new RegExp(req.configFile)); } catch (_) { /* malformed regex — never a signal */ }
    }
  }
  const pkgDirs = new Map(); // dir -> { deps: Set, keywords: Set, configFiles: Set }
  const entryFor = (dir) => {
    let entry = pkgDirs.get(dir);
    if (!entry) {
      entry = { deps: new Set(), keywords: new Set(), configFiles: new Set() };
      pkgDirs.set(dir, entry);
    }
    return entry;
  };
  const addDeps = (entry, manifest) => {
    if (!manifest || typeof manifest !== 'object') return;
    for (const block of [manifest.dependencies, manifest.devDependencies]) {
      if (block && typeof block === 'object') {
        for (const name of Object.keys(block)) entry.deps.add(name);
      }
    }
    if (Array.isArray(manifest.keywords)) {
      for (const k of manifest.keywords) if (typeof k === 'string') entry.keywords.add(k);
    }
  };
  const root = (discovery && discovery.root) || null;
  if (discovery && discovery.pkg && root) addDeps(entryFor(root), discovery.pkg);
  for (const f of (discovery && discovery.allFiles) || []) {
    const base = path.basename(f);
    if (base === 'package.json') {
      try { addDeps(entryFor(path.dirname(f)), JSON.parse(fs.readFileSync(f, 'utf8'))); } catch (_) { /* unreadable manifest — skip it */ }
    } else if (configRes.length > 0) {
      for (const re of configRes) {
        if (re.test(base)) { entryFor(path.dirname(f)).configFiles.add(base); break; }
      }
    }
  }
  // Plain data only — no methods on the index object. A method here
  // would be a `local` definition used only through member access
  // (`idx.signalsForFile(...)`), and the local rule counts bare uses
  // only, so the tool would flag its own method REVIEW. The lookup
  // below is a module-level function called bare instead.
  return { pkgDirs, root };
}

const EMPTY_SIGNALS = { deps: new Set(), keywords: new Set(), configFiles: new Set() };

// The detection signals for one file: the signals of its nearest
// package directory (see buildPackageSignalIndex), or empty signals
// when the file has no package boundary above it.
function packageSignalsForFile(index, absFile) {
  const pkgDirs = (index && index.pkgDirs) || new Map();
  const root = (index && index.root) || null;
  let dir = path.dirname(absFile);
  for (;;) {
    const entry = pkgDirs.get(dir);
    if (entry) return entry;
    if (!root || dir === root || path.dirname(dir) === dir) return EMPTY_SIGNALS;
    dir = path.dirname(dir);
  }
}

// The packs that apply to one file: every pack whose `requires` (if
// any) is satisfied by that file's nearest-package signals. Packs
// with no `requires` always apply. Pass a prebuilt index (from
// buildPackageSignalIndex) when grading many files; without one an
// index is built for this single call.
function activePacksForFile(packs, discovery, absFile, index) {
  const idx = index || buildPackageSignalIndex(packs, discovery);
  return (packs || []).filter((p) => packApplies(p, packageSignalsForFile(idx, absFile)));
}

function frameworkKeepFile(rel, packs) {
  const posixRel = toPosix(rel);
  const reasons = [];
  for (const pack of packs || []) {
    const compiled = pack._compiled;
    if (compiled) {
      for (const { raw, re } of compiled.entryPatterns) {
        if (re.test(posixRel)) reasons.push(`framework pack ${pack._file}: matches ${raw}`);
      }
      for (const { raw, re } of compiled.keepFiles) {
        if (re.test(posixRel)) reasons.push(`framework pack ${pack._file}: matches ${raw}`);
      }
    } else {
      for (const pat of [...(pack.entryPatterns || []), ...(pack.keepFiles || [])]) {
        try { if (new RegExp(pat).test(posixRel)) reasons.push(`framework pack ${pack._file}: matches ${pat}`); } catch (_) {}
      }
    }
  }
  return reasons;
}

// Boundary-aware decorator match (batch 130): the pack entry must
// occur at a name boundary — preceded by '@' or '.' (or the string
// start) and followed by the end, '.' or '('. Dotted spellings
// keep working ("@admin.register" matches "register",
// "@pytest.fixture" matches "pytest.fixture"), while a pack entry
// that is merely a substring of a longer annotation name no
// longer matches: Spring's "Primary" must not keep Room's
// "@PrimaryKey", and "Scope" must not keep "@ApplicationScoped".
function decoratorMatches(decorator, kd) {
  if (!kd) return false;
  let idx = decorator.indexOf(kd);
  while (idx !== -1) {
    const before = idx === 0 ? '' : decorator[idx - 1];
    const afterIdx = idx + kd.length;
    const after = afterIdx >= decorator.length ? '' : decorator[afterIdx];
    if ((before === '' || before === '@' || before === '.')
      && (after === '' || after === '.' || after === '(')) return true;
    idx = decorator.indexOf(kd, idx + 1);
  }
  return false;
}

function frameworkKeepSymbol(rel, name, decorators, packs, receiverAssignments, context) {
  const reasons = [];
  // Same-file framework receivers (batch 47): variable name -> the
  // constructor it was assigned from, e.g. { api: 'APIRouter' }.
  const receivers = receiverAssignments || {};
  for (const pack of packs || []) {
    const c = pack._compiled;
    // Language-scoped pack: its symbol keeps fire only in its own
    // languages (see the compiled `languages` note). A caller
    // without a language in context keeps the old behaviour.
    if (c && c.languages && context && context.language && !c.languages.has(context.language)) continue;
    if (name && (c ? c.keepExports.has(name) : (pack.keepExports || []).includes(name))) {
      reasons.push(`framework pack ${pack._file}: export "${name}" is framework-resolved`);
    }
    if (name && (c ? c.keepNames.has(name) : (pack.keepNames || []).includes(name))) {
      reasons.push(`framework pack ${pack._file}: name "${name}" is framework-resolved`);
    }
    // Boundary-aware match (batch 130, see decoratorMatches): a
    // decorator string contains the pack entry at a name boundary
    // (e.g. "@admin.register" contains "register").
    const keepDecs = c ? c.keepDecorators : (pack.keepDecorators || []);
    // Constructor -> role for this pack, e.g. fastapi.json maps
    // APIRouter -> router, so `@api.post` with `api = APIRouter()`
    // in the same file is the pack's `router.post` entry.
    const ctorMap = c ? c.receiverConstructors : (pack.receiverConstructors || {});
    for (const d of decorators || []) {
      for (const kd of keepDecs) {
        if (decoratorMatches(d, kd)) reasons.push(`framework pack ${pack._file}: decorator "${kd}"`);
      }
      // Receiver resolution: only the resolved text is tested here —
      // the raw text above keeps the canonical `@router.post` /
      // `@app.route` spellings working. A bare method name is never
      // added to a pack (that would keep every `x.get()` decorator
      // everywhere); the receiver must resolve through a constructor
      // this pack names. An unresolvable or ambiguous receiver leaves
      // the decorator unmatched, exactly as before.
      const m = /^@([A-Za-z_][A-Za-z0-9_]*)\.(.+)$/.exec(d);
      if (m) {
        const ctor = receivers[m[1]];
        const role = ctor && ctorMap[ctor];
        if (role) {
          const resolved = `@${role}.${m[2]}`;
          for (const kd of keepDecs) {
            if (decoratorMatches(resolved, kd)) reasons.push(`framework pack ${pack._file}: decorator "${kd}" (via ${m[1]} = ${ctor}(...))`);
          }
        }
      }
    }
    // Class-context keeps (methods only): the framework invokes
    // the method because of the enclosing class, not the method's
    // own decorators — an implemented interface names the role
    // (PipeTransform -> transform), a class stereotype decorator
    // names the registration (@WebSocketGateway -> afterInit,
    // @Injectable -> lifecycle hooks, and the constructor the DI
    // container calls). Context comes from the definition record
    // (classDecorators / classImplements); without it — an
    // object-literal method, a stale cache entry — nothing here
    // fires and the method grades as before.
    if (context && context.kind === 'method' && name) {
      const ifaceMethods = c ? c.interfaceMethods : null;
      if (ifaceMethods) {
        for (const iface of context.classImplements || []) {
          const methods = ifaceMethods.get(iface);
          if (methods && methods.has(name)) {
            reasons.push(`framework pack ${pack._file}: ${name} is the ${iface} method the framework calls on an implementing class`);
          }
        }
      }
      const classDecMethods = c ? c.classDecoratorMethods : null;
      const stereotypeCtors = c ? c.stereotypeConstructors : (pack.stereotypeConstructors || []);
      for (const d of context.classDecorators || []) {
        if (classDecMethods) {
          for (const [decName, methods] of classDecMethods) {
            if (methods.has(name) && decoratorMatches(d, decName)) {
              reasons.push(`framework pack ${pack._file}: ${name} is called by the framework on a @${decName} class`);
            }
          }
        }
        if (name === 'constructor') {
          for (const decName of stereotypeCtors) {
            if (decoratorMatches(d, decName)) {
              reasons.push(`framework pack ${pack._file}: constructor of a @${decName} class — the framework instantiates it, so the constructor is framework-called`);
            }
          }
        }
      }
    }
  }
  return reasons;
}

// Entry-kind-scoped export keep (batch 119): discovery registers
// a framework-loaded file under a kind (a Gatsby page, a
// gatsby-node file, a theme shadow); the pack names the exports
// the framework resolves in that kind. Only an exported
// definition can match — a local sharing an API name is a
// coincidence. `default` in the set matches a default export
// whatever its local name. A `graphql`-tagged export keeps in
// the pack's graphqlTagKinds (the page-query name is arbitrary).
// Shadow files (kind 'gatsby-shadow') keep by the shadowed
// theme file's export names, which discovery computes:
// shadowExports is 'all' when the theme source is not on disk
// (the names cannot be distinguished, so every export keeps —
// the documented over-keep), a Set of names when the
// counterpart file is on disk, or undefined for other kinds.
// Returns a reason string, or null.
function frameworkEntryKindKeep(kind, def, packs, shadowExports) {
  if (!kind || !def || !def.exported) return null;
  if (kind === 'gatsby-shadow') {
    if (shadowExports === 'all') {
      return 'framework pack gatsby.json: export of a theme shadow file — the theme source is not on disk, so its importers cannot be distinguished from dead exports';
    }
    if (shadowExports instanceof Set
      && ((def.isDefault && shadowExports.has('default')) || shadowExports.has(def.name))) {
      return 'framework pack gatsby.json: export of a theme shadow file — the shadowed theme file exports this name, so theme importers resolve to the shadow';
    }
    return null;
  }
  for (const pack of packs || []) {
    const c = pack._compiled;
    const names = c ? c.entryKindExports.get(kind) : null;
    if (names && ((def.isDefault && names.has('default')) || names.has(def.name))) {
      return `framework pack ${pack._file}: export "${def.isDefault ? 'default' : def.name}" is framework-resolved in a ${kind} file`;
    }
    const tagKinds = c ? c.graphqlTagKinds : new Set(pack.graphqlTagKinds || []);
    if (def.graphqlTag && tagKinds.has(kind)) {
      return `framework pack ${pack._file}: graphql-tagged export in a ${kind} file — the framework extracts it as the page query whatever its name`;
    }
  }
  return null;
}

function collectFrameworkClassAnnotations(packs, fallbackSet) {
  const out = new Set(fallbackSet || []);
  for (const pack of packs || []) {
    const list = pack._compiled ? pack._compiled.keepClassAnnotations : (pack.keepClassAnnotations || []);
    for (const ann of list) out.add(ann);
  }
  return out;
}

// Framework app object (batch 48, research 2026-12-05 step 2): a
// module-level variable bound to a constructor the pack maps to the
// 'app' role (FastAPI / Flask / Typer) is the server entry point —
// uvicorn / gunicorn / the CLI runner loads it by the
// "module:name" string, which lives outside the repo, so nothing in
// the repo imports it and it must never be auto-deleted. Returns a
// reason string, or null. Name-independent on purpose (an app called
// `application`, `subapi` or `cli` is the same entry point), and
// constructor-based on purpose: only the pack's own receiver
// constructors count, so `plain = object()` never keeps. An ambiguous
// receiver (one name bound to two constructors) is absent from the
// map — batch 47 deletes it — so it resolves to nothing here too.
// The role check is what makes this safe to extend: a pack that maps
// a constructor to another role (APIRouter -> router, Blueprint ->
// blueprint) never keeps its variable, because a router / blueprint
// is included into an app, not served by itself.
function frameworkAppObject(name, receiverAssignments, packs) {
  const receivers = receiverAssignments || {};
  const ctor = receivers[name];
  if (!ctor) return null;
  for (const pack of packs || []) {
    const ctorMap = pack._compiled ? pack._compiled.receiverConstructors : (pack.receiverConstructors || {});
    if (ctorMap[ctor] === 'app') {
      return `framework pack ${pack._file}: "${name}" is the framework app entry point (${name} = ${ctor}(...)) — the server loads it by the "module:${name}" string outside the repo, so it is never auto-deleted`;
    }
  }
  return null;
}

// File-level form: the reason for the first module-level variable in
// the file that is a framework app object, or null. Only module-level
// variables count — a local of a function (`def make(): app =
// FastAPI()`) and a class attribute are coincidences, not entry
// points, and are excluded by the caller passing the definition.
function frameworkAppObjectReason(definitions, receiverAssignments, packs) {
  for (const d of definitions || []) {
    if (d.kind !== 'variable' || d.local || d.className) continue;
    const reason = frameworkAppObject(d.name, receiverAssignments, packs);
    if (reason) return reason;
  }
  return null;
}

// A dependency an active pack declares framework-consumed (batch
// 114): the framework runtime or its compiler imports it, so app
// code never names it and the dead-dependency check must not report
// it. Returns the pack file that credits it, or null. The caller
// passes the packs active for the manifest's own package, so the
// credit never leaks into a package without the framework.
function frameworkKeepsDependency(packs, dep) {
  for (const pack of packs || []) {
    const kept = pack._compiled ? pack._compiled.keepDependencies : new Set(pack.keepDependencies || []);
    if (kept && kept.has(dep)) return pack._file || 'framework pack';
  }
  return null;
}

module.exports = {
  loadFrameworks,
  frameworkKeepsDependency,
  configEntryPattern,
  configEntryNestedPatterns,
  configEntryFilePattern,
  applyConfigEntryPatterns,
  packApplies,
  detectFrameworkSignals,
  activePacks,
  buildPackageSignalIndex,
  packageSignalsForFile,
  activePacksForFile,
  frameworkKeepFile,
  frameworkKeepSymbol,
  frameworkEntryKindKeep,
  frameworkAppObject,
  frameworkAppObjectReason,
  collectFrameworkClassAnnotations,
};
