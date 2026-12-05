'use strict';

/**
 * Framework rule-pack loader and matcher.
 * Pre-compiles regexes and Sets once at load time instead of recompiling
 * on every file / symbol during grading.
 *
 * Behaviour is identical to the inline helpers this replaces: decorator
 * matching stays a substring check (`d.includes(kd)`) with the same
 * reason strings — the web-batch15 tests pin
 * `decorator "register"` etc. exactly, and the substring rule is
 * documented there. Only the regex compilation is hoisted.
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

function loadFrameworks(dir) {
  const packs = [];
  if (!fs.existsSync(dir)) return packs;
  for (const f of fs.readdirSync(dir).sort()) {
    if (!f.endsWith('.json')) continue;
    try {
      const pack = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      pack._file = f;
      // Non-enumerable compiled indexes so JSON.stringify(packs) for the
      // cache config hash stays deterministic and identical to raw JSON.
      Object.defineProperty(pack, '_compiled', {
        enumerable: false,
        value: {
          entryPatterns: compilePatterns(pack.entryPatterns),
          keepFiles: compilePatterns(pack.keepFiles),
          keepExports: new Set(pack.keepExports || []),
          keepNames: new Set(pack.keepNames || []),
          keepDecorators: pack.keepDecorators || [],
          keepClassAnnotations: new Set(pack.keepClassAnnotations || []),
          // Constructor -> role for decorator-receiver resolution
          // (batch 47): e.g. fastapi.json maps APIRouter -> router, so
          // `@api.post` with `api = APIRouter()` in the same file
          // resolves to the pack's `router.post` entry.
          receiverConstructors: pack.receiverConstructors || {},
        },
      });
      packs.push(pack);
    } catch (_) {
      /* bad pack — skip, do not crash */
    }
  }
  return packs;
}

// A pack may declare `requires`: detection signals that must hold for
// the pack to apply at all. A pack with no `requires` always applies.
// Each declared condition is an alternative (OR): the pack applies
// when ANY of its signals is present in the repo. Today only next.json
// declares requires — its entryPatterns (`app/`, `pages/`) and its
// keepExports (`default`, `middleware`, `config`) match real code in
// non-Next.js repos (a FastAPI `app/` package, a NestJS
// `*.middleware.ts` file), so applying it unconditionally hid dead
// code as KEEP. The signals are the two facts that actually identify
// a Next.js repo: a `next` entry in a package.json dependency block,
// or a `next.config.*` file. A `.tsx` file under `app/` / `pages/` is
// deliberately NOT a signal: Vite, Gatsby and Remix apps have those
// too, and the gate exists to stop hiding their dead code.
// (Audit 2026-12-04 §2.2; batch 54.)
function packApplies(pack, signals) {
  const req = pack && pack.requires;
  if (!req || typeof req !== 'object') return true;
  let gated = false;
  if (typeof req.packageDependency === 'string') {
    gated = true;
    if (signals && signals.deps && signals.deps.has(req.packageDependency)) return true;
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
// `next` devDependency counts); `configFiles` is every file basename
// in the walk, so a pack's configFile regex can match `next.config.ts`
// at any depth. The root manifest (discovery.pkg) is read too, so a
// scan still detects the framework when the walk itself found no
// package.json. A discovery without allFiles (a hand-built grading
// context) yields no signals, so gated packs do not apply there.
function detectFrameworkSignals(discovery) {
  const deps = new Set();
  const configFiles = new Set();
  const addDeps = (manifest) => {
    if (!manifest || typeof manifest !== 'object') return;
    for (const block of [manifest.dependencies, manifest.devDependencies]) {
      if (block && typeof block === 'object') {
        for (const name of Object.keys(block)) deps.add(name);
      }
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
  return { deps, configFiles };
}

// The packs that apply to this repo: every pack whose `requires`
// (if any) is satisfied by the repo's detection signals. Packs with
// no `requires` always apply. Grading calls this once per scan, so a
// gated pack's entry patterns, keepExports, keepNames, keepDecorators
// and app-object roles never fire in a repo that does not show the
// framework — file, symbol, decorator and seeding paths all see the
// same active set.
function activePacks(packs, discovery) {
  const signals = detectFrameworkSignals(discovery);
  return (packs || []).filter((p) => packApplies(p, signals));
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

function frameworkKeepSymbol(rel, name, decorators, packs, receiverAssignments) {
  const reasons = [];
  // Same-file framework receivers (batch 47): variable name -> the
  // constructor it was assigned from, e.g. { api: 'APIRouter' }.
  const receivers = receiverAssignments || {};
  for (const pack of packs || []) {
    const c = pack._compiled;
    if (name && (c ? c.keepExports.has(name) : (pack.keepExports || []).includes(name))) {
      reasons.push(`framework pack ${pack._file}: export "${name}" is framework-resolved`);
    }
    if (name && (c ? c.keepNames.has(name) : (pack.keepNames || []).includes(name))) {
      reasons.push(`framework pack ${pack._file}: name "${name}" is framework-resolved`);
    }
    // Substring match, as before: a decorator string contains the pack
    // entry (e.g. "@admin.register" contains "register").
    const keepDecs = c ? c.keepDecorators : (pack.keepDecorators || []);
    // Constructor -> role for this pack, e.g. fastapi.json maps
    // APIRouter -> router, so `@api.post` with `api = APIRouter()`
    // in the same file is the pack's `router.post` entry.
    const ctorMap = c ? c.receiverConstructors : (pack.receiverConstructors || {});
    for (const d of decorators || []) {
      for (const kd of keepDecs) {
        if (d.includes(kd)) reasons.push(`framework pack ${pack._file}: decorator "${kd}"`);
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
            if (resolved.includes(kd)) reasons.push(`framework pack ${pack._file}: decorator "${kd}" (via ${m[1]} = ${ctor}(...))`);
          }
        }
      }
    }
  }
  return reasons;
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

module.exports = {
  loadFrameworks,
  packApplies,
  detectFrameworkSignals,
  activePacks,
  frameworkKeepFile,
  frameworkKeepSymbol,
  frameworkAppObject,
  frameworkAppObjectReason,
  collectFrameworkClassAnnotations,
};
