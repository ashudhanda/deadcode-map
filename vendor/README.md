# Vendored dependencies

## tree-sitter-kotlin/

Vendored snapshot of the Kotlin grammar for tree-sitter, used by the Kotlin
parser (`src/parse-kotlin.js`, batch 126). It is vendored instead of taken
from npm because the published npm releases lag the upstream grammar by
years and mis-parse current Kotlin (see "Why not npm" below).

### Provenance

- Upstream: https://github.com/fwcd/tree-sitter-kotlin (MIT, see
  `tree-sitter-kotlin/LICENSE`)
- Snapshot: git HEAD `d6af96d2e23ef0a8ff5ab512864378cf08fba311`
  (2026-10-31, "fix(scanner): attach a decorated lambda after a completed
  call (#327)"), package version 0.4.0
- Vendored: 2026-12-18
- Parser ABI: `LANGUAGE_VERSION 14` in `src/parser.c`; loads with the
  repo's pinned `tree-sitter` 0.21.1 (upstream HEAD declares
  `peerDependencies: tree-sitter ^0.21.1`)
- Kept files: `LICENSE`, `binding.gyp`, `bindings/node/binding.cc`,
  `bindings/node/index.js` (rewritten, see below), `grammar.js`,
  `src/parser.c`, `src/scanner.c`, `src/node-types.json`,
  `src/tree_sitter/*.h`, a trimmed `package.json`, and
  `prebuilds/linux-x64/node.napi.node`. Everything else from upstream
  (tests, queries, other language bindings, `src/grammar.json`, playground
  assets) was dropped.
- `bindings/node/index.js` is a small local loader written for this vendor
  copy: it requires the committed prebuild for the current platform/arch and
  falls back to `build/Release/tree_sitter_kotlin_binding.node`. Upstream
  uses `node-gyp-build`; the local loader avoids that extra runtime
  dependency. It also attaches `nodeTypeInfo` from `src/node-types.json`,
  like upstream.

### Why not npm

Measured 2026-12-18 against the vendored HEAD build, all with
`tree-sitter` 0.21.1:

| Input | npm 0.3.2 (2024-03-13) | npm 0.3.8 (2024-08-03, latest) | HEAD 0.4.0 d6af96d |
| --- | --- | --- | --- |
| `when` guard: `is String if x.length > 3 ->` | ERROR | no guard support in grammar | parses clean |
| Context parameters: `context(logger: Logger)` | ERROR | not in grammar | parses clean |
| Context receivers (older form) | ERROR | not in grammar | parses clean |
| Explicit backing fields | ERROR | not in grammar | parses clean |
| `binding.gyp` lists `src/scanner.c` | **no** (builds a broken parser: the external scanner is required for automatic semicolon insertion) | yes | yes |

The npm 0.3.2 tarball's `binding.gyp` omits `src/scanner.c` even though the
grammar has an external scanner; a naive `node-gyp rebuild` of 0.3.2
produces a binding that cannot parse real Kotlin files correctly. 0.3.8
fixed the `binding.gyp` omission, but its grammar still predates `when`
guards and context parameters (upstream added context parameters in
`cc87349` and `when`-guard fixes in `a806574`, both Oct 2026). HEAD's
`binding.gyp` already lists `src/scanner.c`, so the vendored copy needs no
patch.

### Prebuilds

`tree-sitter-kotlin/prebuilds/linux-x64/node.napi.node` is an N-API build
(stripped) of the vendored sources, built 2026-12-18 on linux-x64 with
Node 24.22.1 headers, `node-addon-api` 8.9.2 and `node-gyp`. Because it is
N-API, it is not tied to a specific Node version, but it is tied to
linux-x64. Other platforms must build from source (below) and drop the
result in `prebuilds/<platform>-<arch>/node.napi.node`.

Rebuild a prebuild:

```sh
cd vendor/tree-sitter-kotlin
npm install --no-save node-addon-api@^8.2.2   # or reuse an existing copy
node-gyp rebuild                              # needs Python 3 + a C/C++ compiler
mkdir -p prebuilds/$(node -p "process.platform + '-' + process.arch")
cp build/Release/tree_sitter_kotlin_binding.node \
   prebuilds/$(node -p "process.platform + '-' + process.arch")/node.napi.node
strip prebuilds/*/node.napi.node              # optional, matches the committed build
```

Verify a build loads and parses:

```sh
node -e "const P=require('tree-sitter');const K=require('./vendor/tree-sitter-kotlin');const p=new P();p.setLanguage(K);const t=p.parse('fun main() {}');console.log(t.rootNode.hasError)"
# expected: false
```

### Updating the snapshot

Clone upstream, check out the new HEAD, copy the kept files listed above
over this directory, rebuild the prebuild, re-run the parse checks (at
minimum: basic file, `when` guard, context parameters, a `.kts` script),
and update the commit/date in this file. Re-check `src/node-types.json`
diffs before updating: node type renames break `src/parse-kotlin.js`.
