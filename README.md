# deadcode-map

Find dead code, **prove** it is dead, and **see it on a map**.

deadcode-map scans a repo and grades every finding `SAFE` / `REVIEW` / `KEEP`, with evidence for each one: importers, callers, string mentions, git age, test coverage. `SAFE` means nothing in the repo uses it. `--fix` deletes SAFE findings only. `--prove` deletes them in a scratch git worktree and runs your tests first. The map is a single self-contained HTML file: a mind map, left to right, root → folders → files. Red nodes hold SAFE dead code, amber hold REVIEW, grey files are clean.

JavaScript / TypeScript, Python, Java and Kotlin (JVM private-only SAFE, plus Kotlin `internal` in a proven-complete module, opt in with `--java-safe` / `--kotlin-safe`). Node.js 18+. Source is parsed with tree-sitter, never executed.

![The mind-map view: project root on the left, folders branching out, files at the ends. Red nodes hold SAFE dead code.](docs/demo-map-tree.png)

## Watch it work

- [Terminal: scan, then `--fix`, then a clean re-scan](docs/demo-cli.mp4) (12 s, real run)
- [Map: expand a folder, open a file, delete from the UI in serve mode](docs/demo-map.mp4) (15 s, real run)

## Install

```sh
npm install -g deadcode-map
```

Global install — the `deadcode-map` command works anywhere in the terminal. This is the recommended way for a CLI tool.

```sh
npm i deadcode-map   # local install into the current project, run it with `npx deadcode-map`
```

`npm i deadcode-map` is what the Install box on npmjs.com shows by default for every package — it is the local form, not a correction to `-g`.

```sh
npx deadcode-map     # try it without installing
```

## Quick start

Run it with no path, inside your project. It scans the current directory:

```sh
deadcode-map           # list findings, graded SAFE / REVIEW / KEEP
deadcode-map --fix     # delete SAFE findings only (git-backed: refuses outside a git repo unless --force; review with git diff; every edit is re-parsed — an edit that would break the file is rolled back, and a file holding live code is never deleted)
```

One file only — the whole project is still scanned (a function can be called from another file), but only that file's findings are reported, fixed, or mapped:

```sh
deadcode-map src/utils.js
deadcode-map src/utils.js --fix
```

### Inside the project, or somewhere else

If your terminal is already inside the project directory, use the bare commands above — no path needed. A bare `deadcode-map` always scans the directory your terminal is in right now.

If you are in a different terminal or directory, pass the project path instead, or `cd` into it first:

```sh
deadcode-map ./my-app          # ./ means "a folder inside the current directory"
deadcode-map /home/ashu/my-app # an absolute path works too
deadcode-map ./my-app --fix
cd ./my-app && deadcode-map --fix
```

`./my-app` is just an example path — replace it with your project's folder name.

The map:

```sh
deadcode-map --map deadcode-map.html   # open it by double-clicking, no server needed
```

Click a file to see everything removable inside it — each SAFE item with its evidence, the exact delete diff, and a copyable fix command. A Files button opens a searchable file list, worst first.

![Click a file to see its removable code: evidence, delete diff, copyable fix command.](docs/demo-file-panel.png)

### Delete from the UI with `serve`

A static HTML file cannot edit files, so the static map offers a copyable fix command instead of a delete button. For real in-UI deletion, run the live map:

```sh
deadcode-map serve                       # http://127.0.0.1:8123/
deadcode-map serve ./my-app --port 8123  # localhost only, never a public address
```

It serves the same map and adds a Delete button to every SAFE item and to every file's SAFE findings. The UI asks for confirmation before deleting, then re-scans and shows the file clean. Only SAFE findings are deletable, never REVIEW or KEEP, and only inside the scanned project. Ctrl+C stops the server. (`--serve` works as a flag too.) In-UI deletes are git-backed like `--fix`: on a project that is not a git repository the server refuses deletes and the page hides the Delete buttons, because there is no git history to review or undo — run `git init` first, or start serve with `--force`.

![Serve mode: Delete buttons on SAFE items, with confirmation before anything is removed.](docs/demo-serve.png)

## Commands

| Command | What it does |
|---|---|
| `deadcode-map [path]` | Scan a directory (default: current directory) or a single file |
| `deadcode-map --fix` | Delete SAFE findings only |
| `deadcode-map --prove` | Prove SAFE deletions: delete in a scratch git worktree, run your tests, report proven / breaks / skipped |
| `deadcode-map --map <file>` | Write the single-file offline HTML map |
| `deadcode-map --json <file>` | Write the full JSON report (`--json -` writes it to stdout) |
| `deadcode-map serve [path] [--port N] [--force]` | Live map with in-UI deletion (localhost only, default port 8123; refuses deletes outside a git repo unless `--force`) |
| `deadcode-map --fail-on safe` | CI: exit 1 when new SAFE dead code exists |
| `deadcode-map --baseline` / `--update-baseline` | Hide / record grandfathered findings in `.deadcode-map.json` |
| `deadcode-map --diff <baseRef>` | Only findings in files changed vs a git ref (e.g. `origin/main`) |
| `deadcode-map --sarif <file>` | SARIF 2.1.0 report for GitHub Code Scanning |
| `deadcode-map --cache` | Cache per-file parses; repeat scans are several times faster |
| `deadcode-map --coverage <file>` | Cobertura/JaCoCo/Kover XML or lcov as a confidence signal (auto-detected when present) |
| `deadcode-map --java-safe` | Opt in to SAFE grades for Java (private-only) |
| `deadcode-map --kotlin-safe` | Opt in to SAFE grades for Kotlin (private, plus `internal` in a proven-complete module) |
| `deadcode-map mcp` | Start the MCP server on stdio (for AI tools) |

A `--json` report or `--map` file written inside the scanned repo is excluded from the scan itself, so repeat runs report identical findings. Exit codes: 0 ok, 1 `--fail-on` triggered, 2 usage error / no such directory.

## What counts as dead

| Category | Definition |
|---|---|
| Dead file | No importer, not an entry point, not referenced by name anywhere |
| Dead export / function / class | Defined/exported, 0 importers/callers in the repo |
| Dead import / variable | Imported/declared, never referenced in its scope |
| Unreachable code | Code after `return` / `throw` / `break` / `continue`, `if (false)` branches |
| Dead dependency (JS) | In `package.json`, never imported, required, named in a script, or referenced by a code/config string |

## What is never flagged SAFE

Entry points (`package.json` main/bin/exports, `src/index`, `__main__` scripts, framework routes, tests, stories, config, migrations); framework-invoked code (route handlers, decorators, dunder/protocol methods, Pydantic/dataclass model fields, `@overload` groups); re-exports (`export { X }`, `# noqa: F401`); public API of a published library (REVIEW at most); type stubs (`.pyi`) describing a compiled module — their symbols floor at REVIEW, never SAFE, and a stub file is never a dead-file candidate; methods with 0 in-repo callers (REVIEW at most — they could be called via an object or a framework); anything in a file using dynamic `import()`, `require(variable)`, `importlib`, or `getattr` (REVIEW at most); test code and intentional dead code (`# pragma: no cover`, `/* istanbul ignore next */`). A symbol used in its own file is never flagged. Fixture/test-data directories are excluded by default (`--include-fixtures` to scan them). Framework route directories (`app/`, `pages/`) only count as routes when the file's own package shows that framework — a `next` dependency or a `next.config.*` file in its nearest package — so a FastAPI `app/` package, or a plain package sharing a monorepo with a Next.js app, is scanned as ordinary code. The same gate applies to `routes/`: it only counts as routes when the file's own package declares `@sveltejs/kit`, `@remix-run/node` / `@remix-run/react`, or `ember-source` (packs `sveltekit.json`, `remix.json`, `ember.json` keep the route files' symbols too). In a SvelteKit app only `+`-prefixed files under `routes/` (`+page.js`, `+layout.js`, `+server.js`, ...) are route modules — a plain helper there (`helpers.js`, `data.remote.js`) is an ordinary module imported by route code, so it is scanned normally. Remix and Ember resolve every file under `routes/` by path, so the whole-directory rule stays for them. A Remix app's shell files — `app/root.tsx` and `app/entry.client.tsx` / `app/entry.server.tsx`, loaded by the framework by path — are entries only under the same Remix gate, so the same paths in a plain package are scanned as ordinary code. `views/` is not an entry pattern at all — no framework invokes files under a `views/` directory by path, so Django, Vue, Flask, NestJS and Express view modules are scanned as ordinary imported code. A SvelteKit app's framework-loaded files — `src/hooks.server.js` / `src/hooks.client.js` / `src/hooks.js` (`handle`, `handleFetch`, `handleError`, `init`, `reroute`, `transport`), `src/params/*.{js,ts}` (SvelteKit 2 matchers) and `src/params.{js,ts}` (SvelteKit 3, `defineParams`), and `src/instrumentation.server.{js,ts}` (`register`) — are entries only under the `@sveltejs/kit` gate, so the same filenames in a plain package are scanned as ordinary code. A Nuxt app's framework-resolved files — route middleware and plugins (top-level and `*/index` only), local modules (`modules/*.ts`, `modules/*/index.ts`), `router.options`, `components/global/`, and the Nitro server directories (`server/api`, `server/routes`, `server/middleware`, `server/plugins`, `server/tasks`) — are entries only when the file's own package shows Nuxt (a `nuxt` / `nuxt-nightly` dependency or a `nuxt.config.*` file; pack `nuxt.json` keeps their symbols too), resolved from the package's srcDir (`app/` in Nuxt 4, the package root in Nuxt 3), so the same shapes in a plain package are scanned as ordinary code and a nested non-index middleware or plugin still surfaces; the `vue` dependency is credited in a Nuxt package, since Nuxt consumes it through its runtime and the SFC compiler. Nuxt auto-imports are credited by name, not by directory: an export of a top-level or `*/index` file in `composables/`, `utils/` or `server/utils/` (a default export under its camelCase filename) and a `components/` file under its path-prefixed PascalCase name count as used when live app or server code references the name without importing it — including references from live `.vue` files (script identifiers, template expressions and tags, `Lazy` prefixes included) — while an unreferenced candidate, a nested non-index candidate, a name shadowed by a local binding, and a server name named only from app code (or the reverse) still surface. The `nuxt.config` file itself is read: `srcDir` / `serverDir` / `dir.*` overrides move the framework directories, local `modules`, `plugins` and `serverHandlers` entries name entry files, `imports.dirs` / `nitro.imports.dirs` add scan directories, `imports.autoImport: false` turns the implicit credit off (explicit `#imports` / `#components` imports still resolve through the registry), `components.dirs` replaces the components directory (an empty list disables registration), and the `~/`, `@/`, `~~/`, `@@/`, `#shared` and `#server` aliases — plus any custom `alias` entries — resolve in import specifiers. `shared/utils/` and `shared/types/` exports are credited in both app and server code (on Nuxt 3, only with `future.compatibilityVersion: 4`). A `.vue` single-file component is parsed — its `<script>` imports edge like JS imports, its template tags and expressions count as references, and a component nobody renders or imports surfaces as a dead file whose imports cascade with it; Nuxt pages, layouts, `app.vue` / `error.vue` and global components are framework entries, so only genuinely unrendered components surface. Layers merge the same way Nuxt merges them: `layers/*` subdirectories with a `nuxt.config` and `extends` targets (local paths, `[spec, options]` pairs, workspace package names; layers extend layers) register their framework files and auto-import names into the consuming project, so app code credits a layer composable or component and layer code credits an app one, `~/` in a layer file resolves to the project's srcDir, and `#layers/<name>` resolves to the layer's — while a config-less `layers/*` directory is not a layer and its files surface normally. Nuxt modules register their runtime through `@nuxt/kit` calls in the module file, and those registrations are read too: `addPlugin`, `addServerHandler`, `addServerPlugin`, `addRouteMiddleware`, template sources and `addServerScanDir` directories name entry files, while `addImports` / `addImportsDir`, `addServerImports` / `addServerImportsDir`, `addComponent` and `addComponentsDir` register names into the consuming app (paths resolve through `createResolver(import.meta.url)`, anchored at the module file); a local module's unused registration still surfaces, and a separate module package's registered files are its public runtime surface. An Angular workspace's config-named files — a build target's `browser`/`main` entry, the SSR `server` and `ssr.entry` entries, `polyfills`, global `scripts`, `fileReplacements` targets (an `environment.prod.ts` swapped in at build time), unit-test `setupFiles` and `providersFile`, the Karma test `main` and `karmaConfig`, and `assets` files and directories copied to the output — are entries when the target's builder is an Angular builder (`@angular-devkit/build-angular`, `@angular/build`, `@nx/angular`, `@nrwl/angular`), read from `angular.json` and Nx `project.json` targets with every configuration, paths resolved from the workspace root; the application builder's default `<sourceRoot>/main.ts` entry registers when no `browser` option is given, and an ng-packagr library's `lib.entryFile` (default `src/public_api.ts`) plus its copied assets register the same way (pack `angular.json` keeps their symbols). The same option names on a custom builder register nothing, and decorated classes get no blanket keep — Angular loads components and services through imports and route configs, so an unreferenced `@Component` still surfaces. A Gatsby package's framework-loaded files — the root `gatsby-config` / `gatsby-node` / `gatsby-browser` / `gatsby-ssr` files, every `src/pages/` route (including `{Type.field}` File System Routes and `[...]` client-only routes), `src/api/` Functions, `src/html`, and the templates a `createPage` / `createSlice` call names through `component:` (`require.resolve`, `path.resolve`, `path.join(__dirname, ...)`, a string literal, or a variable bound to one of those) — are entries only when the file's own package shows Gatsby (a `gatsby` / `gatsby-cli` dependency or a `gatsby-config.*` file; a `gatsby-node` file alone is not a signal). Plugins register only through the exported `gatsby-config` `plugins` array — a name string resolves to `plugins/<name>` or a workspace package, `{ resolve }` and `require.resolve(...)` the same way, recursing into each plugin's own config — so an unregistered plugin directory and an unreferenced template still surface, where a blanket templates/plugins pattern would hide them; a registered plugin's `gatsby-*` files, its own `createPage` components, its `gatsby-plugin-page-creator` directories (ignore globs excluded) and its `src/api/<plugin-name>/` Functions register the same way. Only the exports Gatsby resolves keep — the Node/browser/SSR APIs in their files, a page or template's default export, `Head`, `getServerData`, `config`, and any export initialized by a `graphql` tag (the page-query name is arbitrary) — so a dead export inside a live page or `gatsby-node` file still surfaces. Theme shadows under `src/<theme-name>/` replace the theme's file: with the theme source on disk the counterpart must exist and the shadow keeps only the counterpart's export names, while a shadow with no counterpart still surfaces; without the theme source every shadow export keeps. `gatsby`, `react` and `react-dom` are credited in a Gatsby package, since the runtime and its JSX transform consume them. A `.mdx` file is parsed — its ESM imports edge like JS imports, its JSX tags and `{...}` expressions count as references, and every imported name credits its target (the MDX module scope is the JSX runtime's scope) — so a component imported only from an MDX page is live; an `.mdx` file itself never gets a file finding, since MDX content is rendered through GraphQL by templates that never import it, and `.mdx` files under page directories are Gatsby pages when `gatsby-plugin-mdx` is in the composition. A `.svelte` component's `<script>` imports are followed like any JS import, so a module imported only from a component (a `*.remote.js` remote-function file, a plain helper) is live — but a component file itself never gets a finding, since it can also be loaded dynamically. A `.gjs` / `.gts` template-tag component's imports are followed the same way, so a module imported only from a component is live — and the component itself is fully graded too: each `<template>...</template>` is replaced in place by a placeholder valid in that position (`static {}` in a class body, `0` in an expression, `export default 0` at the top level), so a dead component surfaces (REVIEW in a published library, KEEP in an Ember app, SAFE in a plain package), while an import used only in the template markup is never a dead import and a method used only in markup grades REVIEW at most; a `.gjs` / `.gts` file with no `<template>` tag is plain JS/TS and is scanned normally, so a dead helper in a template-less `.gts` file still surfaces. An Ember app's resolver-loaded modules — every file under `app/adapters/`, `app/components/`, `app/controllers/`, `app/helpers/`, `app/initializers/`, `app/instance-initializers/`, `app/locations/`, `app/models/`, `app/modifiers/`, `app/serializers/`, `app/services/`, `app/transforms/`, plus `app/app.js`, `app/router.js` and `app/resolver.js` — are entries only under the `ember-source` / `ember-cli` gate; `app/utils/` is deliberately not covered, because utils are imported by app code, not resolver-loaded, so a dead util still surfaces. An Ember addon's own code — every file under `addon/` and `addon-test-support/`, imported by host apps and their tests through the addon namespace — is an entry only when the file's own package declares the `ember-addon` keyword in `package.json`, so the same directories in a plain package or an Ember app are scanned as ordinary code. A workspace package's subpath imports (`my-addon/components/badge`) resolve through the package's `exports` map to the authoring source under `src/` — the map points at the `dist/` build output, which is skipped from scans and absent in a fresh checkout — so a v2 Ember addon (or any library authoring in `src/` and building to `dist/`, like date-fns's `fp/` functions) is not misread as unimported; the flat `<pkg>/<subpath>` file still wins, the map must actually cover the subpath, and a package with no `exports` map gets no `src/` fallback. Files a Java build executes by path are entries too: a `pom.xml`'s exec-maven-plugin commands (executable + arguments or `commandlineArgs`, `workingDirectory`, `${property}` substitution against `<properties>` and `${project.basedir}`), antrun `<exec>` / `<java>` tasks, and frontend-maven-plugin goal arguments, and a `build.gradle` / `build.gradle.kts`'s Exec tasks (every definition form — `register` / `create` / `named` with `Exec`, `task name(type: Exec)`, `withType`), `exec {}` blocks, `ant.exec` and NodeTask scripts — resolved from the build file's directory or the working directory it declares, through the same shell scan as CI commands, with `def` / `val` / `ext` string variables and `$projectDir` substituted; a plugin declared only in `<pluginManagement>`, a `<skip>true</skip>` execution, a disabled or `onlyIf { false }` Gradle task, and echo or comment mentions register nothing. The build's main classes — a jar manifest or spring-boot `<mainClass>`, exec:java, an antrun `<java classname>`, the Gradle application and JavaExec `mainClass`, a jar `Main-Class`, `ant.java` — register as entries by package-path resolution, covering the launch shapes the `main(String[])` signature pattern misses (varargs, `final` parameters, instance mains). In a Gradle multi-project build, `settings.gradle` is read too — `include`, `projectDir` and `buildFileName` name each subproject — so a task or main class a root build file declares inside `project(':app') {}`, `subprojects {}` or `allprojects {}` resolves from that subproject's directory (its script paths, `workingDir` and `$projectDir`), and a build file loaded under a custom `buildFileName` is read like `build.gradle`. A Maven project's `.mvn/` directory is read the same way: `maven.config` arguments apply to every invocation, so a `-D` user property there overrides the pom's own `<properties>` when `${...}` values resolve (settings-profile properties sit between the two, `jvm.config` `-D` system properties fill only names nothing else defines), `-f` / `--file` names an alternate POM Maven builds instead of `./pom.xml` (a file not named `pom.xml` is read only when named this way), a pom under several `.mvn/` directories is read under each invocation mode (standalone and reactor builds are both real), `.mvn/settings.xml` project settings count only when the wrapper's pinned Maven is 4 (or unpinned), and the source wrapper's `.mvn/wrapper/MavenWrapperDownloader.java` — compiled and run by `mvnw` when the wrapper jar is missing — is an entry, while a commented-out `-D`, a `maven.config` outside `.mvn/`, and an inactive settings profile register nothing.

Kotlin is graded like Java — private-only SAFE, opt in with `--kotlin-safe` — with Kotlin's own visibility model: `private` top-level declarations are file-scoped and provable, `public` / `protected` are REVIEW at most, and `internal` is module-scoped: it grades SAFE only when the scan proves the whole Gradle/Maven module is in view (the build applies the Kotlin plugin, declares no friend paths (`-Xfriend-paths`) and no code generation (KSP/KAPT, protobuf, SQLDelight, kotlinx-serialization), every declared source directory sits inside the scanned root in a standard `src/<set>/kotlin|java` layout or a declared custom `srcDir`, and no file in the module fails to parse or uses reflective lookup) — the same proof shape as a private member in one file, one level up. An internal member of a private class is effectively private and needs no module proof; `open` and overriding internal members, `external` (JNI) functions, annotations, string mentions, effectful initializers, data-class properties and coverage keep their REVIEW/KEEP grades, and an unproven boundary names its blocker in the finding. Calls are matched by (name, arity) with default-argument ranges and then resolved like the compiler resolves them: argument types against declared parameter types (named arguments by name, Java widening/boxing for Java callers), most-specific selection across receiver and parameters, member-before-extension-before-top-level precedence (a same-file member shadows a cross-file extension; a member extension needs its dispatch receiver in scope), implicit-receiver contexts (enclosing class, extension receivers, and scope-function lambda receivers — `sequence { }`, `with(x) { }`, `x.run { }` — stacked, so a bare call inside `Service` never credits `OtherService`'s same-name method and a bare use inside an extension binds the receiver's members), call-result receivers typed through the inner call's declared return type, operator/infix/extension uses, string templates, callable references, destructuring (`componentN`), delegated properties (`getValue`/`setValue`), and `expect`/`actual` pairing across source sets (members of an expect class, nested expect classes included, pair with their actuals for calls, reads and constructions; neither side grades SAFE). Data-class properties, overrides, abstract declarations and annotated members are never SAFE; `@Suppress("unused")` is honoured like Java's `@SuppressWarnings`. Java↔Kotlin interop is credited both ways: a call credits a same-package or imported JVM definition when the resolved candidate is unique (or a dispatch family through a known receiver type), including Kotlin file facades (`MainKt`, `@file:JvmName`) and Gradle `mainClass` entries. Cross-file member reads and writes credit the same way (receiver-typed, extension properties included, `super` reads bind the supertype member, statically imported fields bind by import), Java accessor calls credit the Kotlin property behind them (`getX()` / `setX(v)` / `isX()`, facade and companion forms included), a Kotlin synthetic-property read credits the Java getter, and constructor calls credit the invoked constructor (`new`, Kotlin construction, `super(...)`, `::new`; exact arity beats varargs/default widening, argument types break remaining ties). `.kts` scripts are scanned as code (a `.main.kts` is an entry); `build.gradle.kts` / `settings.gradle.kts` stay build configuration. Known limits in this step: Kotlin files never get file-level findings; implicit `super()` constructor calls (no explicit `super`/`this` in a Java subclass constructor) earn no credit; cross-file credit is file-level, so a member used only by dead code in another live file is not cascaded dead; a Kotlin plugin applied only through a convention plugin (`buildSrc` / `build-logic`) may read as unproven; a declared friend path blocks the module proof even when the friend consumer is inside the scan; and a deliberate mangled-name Java call from outside the repo is a residual risk of the same class as private-member reflection (in-repo string mentions demote those). The Kotlin grammar is vendored (`vendor/tree-sitter-kotlin`, fwcd 0.4.0) with prebuilds; on a platform without one, Kotlin files fail open (no findings) instead of breaking the scan.

False-positive defences, in order: a real import/call graph built from entry points (no flat name-matching) — Python absolute imports resolve from the importing file's own package root (nearest `package.json`, named `pyproject.toml` / `setup.py` / `setup.cfg`, or Django `manage.py`), not only from the scan root, so a nested package's modules are not misread as unimported, and each package root is also tried as a `src/`-layout root (`<root>/src/<pkg>`, flat layout first), so `src/`-layout packages like Flask and Click resolve too, and as any package dir the package's own config declares (maturin `python-source`, setuptools `packages.find where` / `package-dir`, hatch `packages`, poetry `packages ... from`, setup.cfg `package_dir`), so a `python/`-layout package like pydantic-core resolves too, and `.pyi` type stubs resolve like `.py` files — `base.pyi` / `base/__init__.pyi` after the `.py` candidates, for absolute and relative imports alike — so a compiled extension's imports resolve to its stub (a `.py` file always wins over a same-stem `.pyi`); and a sibling package's modules resolve through the workspace-package index (a manifest's top-level packages, flat / config-declared / `src/`), so a package imported by another package in the same repo — `pydantic/` importing `pydantic_core` — resolves too — and a workspace package's subpath imports resolve through its `exports` map to the authoring source under `src/` (`<pkg>/src/<subpath>`, flat layout first, only when the map covers the subpath), so a v2 Ember addon or any `src/`-authored library consumed by package-name subpath imports — `date-fns/fp/addDays` in date-fns's own examples — resolves too, and extensionless imports resolve to `.gjs` / `.gts` targets as well as `.js` / `.ts` ones; an undeclared `python/` or `lib/` directory is never an import root; a string-reference pass across the repo (only code-like mentions count — README prose and `.md` files never do); coverage evidence demotes would-be SAFE to REVIEW (Cobertura, JaCoCo, Kover and lcov reports are read when present — including the Maven `target/site/jacoco/jacoco.xml`, Gradle `build/reports/jacoco/test/jacocoTestReport.xml` and Kover `build/reports/kover/report.xml` (plus per-variant `report<Variant>.xml` and Maven `target/site/kover/report.xml`) locations and the same layouts under every module of a multi-module build (measured on gson: its per-module report attached coverage to 631 findings once discovered, 0 before), with per-function records matched by name, line range and the descriptor's parameter types so an executed Java overload or reflectively-constructed private constructor demotes while its dead overload stays SAFE — Kover methods carry no line number, so they match by name and descriptor shape instead, with Kotlin shapes accounting for the hidden Continuation of `suspend` functions, extension receivers, Kover's merged `$default` records, internal name mangling (`name$module`) and local-function host names, and Kotlin properties matched through their `getX`/`setX`/`isX` accessor records — and a SAFE whose body 0%-ran is marked `coverageCorroborated` as evidence only, never a grade change; a report never counts as a string reference to the code it measured); dynamic-import and reflection detection downgrade to REVIEW; framework rule packs (`frameworks/*.json`); confidence grading; baselines; `--prove` as the final arbiter.

## Measured results

Fixtures in `fixtures/` plant dead items next to known live items. Every live symbol is never flagged SAFE, and every planted dead item is found at SAFE or REVIEW — except dead items inside framework-gated files, which the gate keeps by design (a live and a dead module in the same gated file cannot be told apart) — **0% SAFE false positives on the fixtures**, enforced by `npm test` (1020 tests, 1019 pass, 1 skipped). The Kotlin fixture (`fixtures/kotlin-basic`, six packages) plants 89 findings across visibility, overload, operator, interop, Spring, multiplatform and script cases, the JVM interop fixture (`fixtures/jvm-interop`, five packages) plants 49 across cross-file member reads, accessor credit, synthetic properties and constructor credit, the Kotlin internal fixture (`fixtures/kotlin-internal`, eleven packages) plants the module-proof cases: proven Gradle/Maven modules grade dead `internal` members SAFE, friend paths, code generation, out-of-root source dirs, a missing Kotlin plugin and a parse error each block the proof with the blocker named, expect/actual pairs never grade SAFE, and extension-receiver, overload-type and precedence resolution credit the live shapes, and the Kotlin coverage fixture (`fixtures/kotlin-kover`, three packages with real Kover and JaCoCo reports generated from the planted sources) plants the coverage-identity cases: reflectively executed `suspend`, extension, default-argument, internal and property members demote through their coverage records while their dead twins corroborate. On square/okio (313 Kotlin files) the first measurement found and fixed five false-SAFE classes (object-literal members, companion scope, property invocation, accessor roots, nested-class scope), after which okio reports 0 SAFE findings with private-only grading; with the internal tier enabled (`--kotlin-safe`), okio's 33 internal SAFEs were hand-verified true (unused WASI preview1 constants and one unused compression constant — their used siblings earn no finding), and the compiler-shaped credit resolution removed 942 findings that name-and-arity matching had left uncredited.

On real repos the SAFE count fell as the defences landed: umami went from 1,044 SAFE findings to 53, date-fns from 100 to 2, fastapi from 71 to 0. SAFE precision is hand-sampled per repo, not asserted from the count — the 38 umami SAFEs found in batch 3 were all verified true by hand.

## Use with AI tools

An MCP server (stdio) exposes six tools — `scan_repo`, `explain_finding`, `prove_safe`, `fix_safe`, `get_map`, `status` — plus a `cleanup-dead-code` prompt and a `deadcode://map/{path}` resource. Pass absolute repo paths to the tools: relative paths resolve against the server working directory, which is usually not your project directory, so a relative path can scan the wrong repo or fail. `fix_safe` deletes SAFE findings only and refuses unless you pass `confirm: true`. Both `--fix` and `fix_safe` refuse when the project is not a git repository (`--force` / `allowNoGit: true` opts out) — without git there is no diff to review and no undo. `scan_repo` pages through findings with `offset` / `limit` (100 per page by default, max 500), so an MCP-only client can reach every finding on a large repo. A `prove_safe` `breaks` result names the failing test and assertion.

```sh
/plugin marketplace add ashudhanda/deadcode-map
/plugin install deadcode-map@deadcode-map
```

Or wire the server by hand in any MCP client config:

```json
{
  "mcpServers": {
    "deadcode-map": {
      "command": "npx",
      "args": ["-y", "deadcode-map", "mcp"]
    }
  }
}
```

Any agent that can run shell commands can also use the CLI directly — no MCP setup needed. A repo guide for agents lives in [AGENTS.md](AGENTS.md).

## Try it in the browser (no install)

Paste a public GitHub repo link at **https://ashudhanda.github.io/deadcode-map/** and check dead code in the browser: summary counts, per-file findings, and a visual map. Your repo is fetched straight from GitHub in your browser — nothing is uploaded anywhere. An optional GitHub token raises the API rate limit from 60 to 5,000 requests/hour; it is kept only in memory and never stored.

Honest limit: the web checker is a lightweight regex-based analyzer, not the full tree-sitter CLI. It covers JS/TS and Python, caps at 500 files / 5 MB, and handles public repos only. For full accuracy, `--prove`, and `--fix`, use the CLI above.

## How it works

```
discover → parse (tree-sitter) → import/call graph → confidence + evidence
    ↑ git age / churn                    ↑ string-reference pass
    ↑ coverage report (if present)       ↑ framework packs
    └─→ CLI / JSON / --fail-on / baseline ─→ HTML map ─→ --fix ─→ --prove
```

## License

MIT. See [LICENSE](LICENSE).
