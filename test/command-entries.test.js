'use strict';

/**
 * Batch 100: command files register the files they execute as
 * entry points — vercel.json command keys, Procfile process
 * lines, justfile recipes, and Netlify's [dev] command + local
 * [[plugins]] packages (the last three surfaces batch 99 left
 * unread, plus Vercel's analogue of the Netlify build command).
 *
 * Measured before this batch (probe at
 * hidden_files/command-files-measure-2026-12-13/): 69 findings,
 * 60 SAFE / 9 REVIEW. The root build/dev/install/ignore scripts
 * in vercel.json, the Procfile worker/release scripts, the
 * justfile recipe scripts and the Netlify [dev] command script
 * graded file + symbol SAFE; the local plugin's lifecycle
 * exports (onPreBuild / onSuccess, called by Netlify by name)
 * graded SAFE. A `--fix` would delete live entry scripts.
 *
 * The readers (src/discover.js vercelCommands, procfileEntries,
 * justfileEntries, netlifyDevCommands, netlifyLocalPlugins) run
 * only the command values through the shared shell scan
 * (echo/printf/rm segments and shell comments register
 * nothing). A filename in a comment, an env value, a rewrite
 * destination, a [plugins.inputs] value or an unexpanded
 * variable registers nothing; a registry plugin name names no
 * local file. A local plugin's entry file (package.json main,
 * else index.js) registers as an exact-file entry under the
 * netlify-plugin kind — its own ungated pack, because a local
 * plugin commonly carries its own package.json and sits in a
 * nested package the netlify.toml gate would not reach
 * (measured: with the netlify kind it graded REVIEW through
 * the string mention instead of KEEP). Entry semantics are the
 * package.json-script ones: the file is kept and its imports
 * are live, but a dead export inside it still surfaces.
 *
 * Fixture `fixtures/command-entries/`: the probe shapes plus a
 * null + echo vercel command, Procfile.dev, just variable
 * interpolation / @ prefix / backtick assignment / extra.just /
 * set working-directory with a same-named root control, and a
 * main-declaring local plugin with registry + inputs controls.
 * Exact set: 79 findings, 67 SAFE / 7 REVIEW / 5 KEEP. Probe
 * after: 69 -> 57 findings, SAFE 60 -> 47.
 *
 * Batch 101 adds Taskfile.yml (go-task) and Deno tasks
 * (deno.json / deno.jsonc) to the same fixture — measured first
 * (probe at hidden_files/task-deno-measure-2026-12-14/): 57
 * findings, 16 SAFE, 11 of them live task scripts (cmds/cmd/
 * string/array forms, {{.VAR}} interpolation, task dir:, defer,
 * include dir:, deno string + object forms, deno.jsonc). After:
 * 42 findings, SAFE 16 -> 5 (the controls). Fixture exact set
 * with the batch-101 shapes: 132 findings, 72 SAFE / 55 REVIEW /
 * 5 KEEP.
 *
 * Batch 102 adds Vercel config-as-code (vercel.ts / .js / .mjs /
 * .cjs), just recipe attributes ([working-directory], [no-cd],
 * [script] / shebang bodies) and container files (Dockerfile /
 * Earthfile RUN / CMD / ENTRYPOINT resolved through the COPY
 * mapping) — measured first (probe at
 * hidden_files/command-config-measure-2026-12-14/): 132 findings,
 * all SAFE, the live command scripts and vercel.ts itself among
 * them, and the just working-directory recipes keeping the
 * same-named root file instead of the sub one. After: 106
 * findings, SAFE 132 -> 99. Fixture exact set with the batch-102
 * shapes: 267 findings, 198 SAFE / 62 REVIEW / 7 KEEP.
 *
 * Batch 103 adds Docker Compose service commands (compose.yml /
 * docker-compose.yml + override and named variants) — measured
 * first (probe at hidden_files/compose-measure-2026-12-14/): 63
 * findings, 20 SAFE, 13 of them live service scripts (relative
 * and list-form commands, entrypoint + command, sh -c,
 * healthcheck, interpolation default, volume-mapped absolute
 * container paths, working_dir, long-syntax bind mounts,
 * anchor/extends/override, build-context commands). After: 44
 * findings, SAFE 20 -> 7 (the controls). Fixture exact set with
 * the batch-103 shapes: 318 findings, 206 SAFE / 105 REVIEW /
 * 7 KEEP.
 *
 * Batch 105 adds Render Blueprints (render.yaml service
 * build/start/pre-deploy/docker commands, rootDir, nested
 * projects/environments), Fly.io (fly.toml [processes] /
 * release_command / console_command) and the Procfile variants
 * beyond .dev — measured first (probe at
 * hidden_files/deploy-measure-2026-12-14/): 91 findings, 73
 * SAFE, the rootDir build, docker, cron, nested-environment,
 * console and variant-Procfile scripts graded file + symbol
 * SAFE. After: 75 findings, SAFE 73 -> 63 (controls). Fixture
 * exact set with the batch-104 + batch-105 shapes: 440
 * findings, 316 SAFE / 117 REVIEW / 7 KEEP.
 *
 * Batch 110 adds vercel.toml, Vercel Services (json / toml / ts)
 * and composed vercel.ts config objects (same-file and imported
 * spread, imported constants, member access) — measured first
 * (probe at hidden_files/vercel-config-measure-2026-12-15/):
 * 134 findings, 115 SAFE, 15 live files false-SAFE file-level
 * and service entrypoint symbols SAFE. After: 114 findings,
 * SAFE 115 -> 92, the remaining file-level SAFEs exactly the
 * controls. Fixture exact set with the batch-110 shapes: 554
 * findings, 408 SAFE / 120 REVIEW / 26 KEEP.
 *
 * Batch 113 adds experimentalServices entrypoints (json / toml /
 * ts, directory entrypoints resolving to conventional entry
 * files), container service commands (string + array, gated on
 * runtime "container" or a Dockerfile entrypoint), the
 * services-mode top-level command skip, and the unofficial
 * defineConfig control — measured first (probe at
 * hidden_files/vercel-experimental-measure-2026-12-16/): 35
 * findings, 29 SAFE; after: 30 findings, 21 SAFE, every live
 * entrypoint KEEP and every control SAFE. Fixture exact set:
 * 600 findings, 444 SAFE / 122 REVIEW / 34 KEEP (batch 132: 601,
 * 445 SAFE — workerUtil surfaces through the def-level cascade).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const {
  vercelCommands, procfileEntries, renderEntries, flyEntries, justfileEntries,
  netlifyDevCommands, netlifyLocalPlugins, netlifyLocalPluginEntry,
  taskfileEntries, denoTaskCommands,
  vercelConfigCommands, containerFileEntries, composeEntries,
  earthfileDockerfileRefs,
} = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'command-entries');

function bySymbol(findings, file, symbol, grade) {
  return findings.find((f) => f.file === file && f.symbol === symbol && (!grade || f.grade === grade));
}

function byFile(findings, file, grade) {
  return findings.find((f) => f.file === file && f.category === 'file' && !f.symbol && (!grade || f.grade === grade));
}

test('command-entries: command files are entries, controls stay SAFE (batch 100)', () => {
  const { findings } = scan(FIXTURE);
  // Batch 132: +1 — workerUtil (vercel-services-command) surfaces
  // SAFE through the def-level cascade: its only caller workerMain
  // is a proven-dead export in the live worker entry file.
  assert.equal(findings.length, 601, `exactly 601 findings, got: ${JSON.stringify(findings.map((f) => `${f.grade} ${f.file}::${f.symbol || '(file)'}`))}`);
  const byGrade = {};
  for (const f of findings) byGrade[f.grade] = (byGrade[f.grade] || 0) + 1;
  assert.deepEqual(byGrade, { SAFE: 445, REVIEW: 122, KEEP: 34 }, '445 SAFE / 122 REVIEW / 34 KEEP');

  // Every live command-executed file produces no file finding,
  // and the module only vercel/ci/gen.js imports produces no
  // finding.
  for (const file of [
    'vercel/build-root.mjs', 'vercel/ci/gen.js', 'vercel/dev-server.js',
    'vercel/install-check.js', 'vercel/ignore-check.js', 'vercel/fn-install.js',
    'procfile/server.js', 'procfile/worker.py', 'procfile/ci/release.js',
    'procfile/dev-tool.js',
    'just/build-root.js', 'just/ci/gen.js', 'just/var-tool.js',
    'just/stamp-tool.js', 'just/quiet-tool.js', 'just/extra-tool.js',
    'just/serve.py', 'just-wd/sub/tool.js',
    'netlify/dev-server.js',
    'netlify/plugins/local-plugin/index.js',
    'netlify/plugins/main-plugin/lib/entry.js',
  ]) {
    assert.equal(byFile(findings, file), undefined, `${file}: no file finding (live command entry)`);
  }
  assert.equal(findings.find((f) => f.file === 'vercel/ci/util.js' && f.symbol === 'util'), undefined,
    'vercel/ci/util.js util: no finding (imported by a live entry)');

  // Entry is not a blanket keep: a dead export inside a live
  // command script still surfaces SAFE.
  assert.ok(bySymbol(findings, 'vercel/build-root.mjs', 'deadInBuildRoot', 'SAFE'),
    'deadInBuildRoot: SAFE inside a live entry file');
  assert.ok(bySymbol(findings, 'just/build-root.js', 'deadInBuildRoot', 'SAFE'),
    'just deadInBuildRoot: SAFE inside a live entry file');

  // Local plugin lifecycle exports are KEEP — Netlify calls
  // them by name; the dead export beside them is hidden by the
  // same gate (the accepted trade-off).
  for (const [file, symbol] of [
    ['netlify/plugins/local-plugin/index.js', 'onPreBuild'],
    ['netlify/plugins/local-plugin/index.js', 'onSuccess'],
    ['netlify/plugins/local-plugin/index.js', 'deadInPlugin'],
    ['netlify/plugins/main-plugin/lib/entry.js', 'onBuild'],
    ['netlify/plugins/main-plugin/lib/entry.js', 'deadInMainPlugin'],
  ]) {
    assert.ok(bySymbol(findings, file, symbol, 'KEEP'), `${file}: ${symbol} KEEP`);
  }

  // Precision controls: named only in an env value / rewrite
  // destination / echo command / comment / unexpanded variable,
  // the same-named file outside the just working directory, the
  // [plugins.inputs] package, and planted dead modules — all
  // surface.
  for (const [file, symbol] of [
    ['vercel/envctl.js', 'envCtl'],
    ['vercel/rewritectl.js', 'rewriteCtl'],
    ['vercel-controls/echoctl.js', 'echoCtl'],
    ['vercel/plain-dead.js', 'plainDead'],
    ['procfile/commentctl.js', 'commentCtl'],
    ['procfile/plain-dead.js', 'plainDead'],
    ['just/commentctl.js', 'commentCtl'],
    ['just/varctl.js', 'varCtl'],
    ['just/plain-dead.js', 'plainDead'],
    ['just-wd/tool.js', 'rootTool'],
    ['netlify/plain-dead.js', 'plainDead'],
  ]) {
    assert.ok(byFile(findings, file, 'SAFE'), `${file}: file SAFE`);
    assert.ok(bySymbol(findings, file, symbol, 'SAFE'), `${file}: ${symbol} SAFE`);
  }
  assert.ok(bySymbol(findings, 'netlify/plugins/inputsctl/index.js', 'onPreBuild', 'SAFE'),
    'inputsctl onPreBuild: SAFE (a [plugins.inputs] package registers nothing)');
});

test('command-entries: readers read command values only (batch 100)', () => {
  const vercel = vercelCommands(fs.readFileSync(path.join(FIXTURE, 'vercel', 'vercel.json'), 'utf8'));
  assert.deepEqual(vercel.map((c) => c.source), [
    'vercel.json buildCommand', 'vercel.json devCommand',
    'vercel.json installCommand', 'vercel.json ignoreCommand',
    'vercel.json functions["api/task.js"].installCommand',
  ], 'vercel: four command keys + functions installCommand, env/rewrites out');
  assert.deepEqual(vercelCommands('{"buildCommand": null}'), [], 'vercel: null command registers nothing');
  assert.deepEqual(vercelCommands('not json'), [], 'vercel: invalid JSON registers nothing');

  const procDir = path.join(FIXTURE, 'procfile');
  const proc = [...procfileEntries(procDir, fs.readFileSync(path.join(procDir, 'Procfile'), 'utf8'))]
    .map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(proc.sort(), ['procfile/ci/release.js', 'procfile/server.js', 'procfile/worker.py'],
    'procfile: process commands only, comment out');

  const justDir = path.join(FIXTURE, 'just');
  const just = [...justfileEntries(justDir, fs.readFileSync(path.join(justDir, 'justfile'), 'utf8'))]
    .map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(just.sort(), [
    'just/build-root.js', 'just/ci/gen.js', 'just/quiet-tool.js',
    'just/serve.py', 'just/stamp-tool.js', 'just/var-tool.js',
  ], 'justfile: recipe bodies + interpolated variable + backtick, controls out');

  const wdDir = path.join(FIXTURE, 'just-wd');
  const wd = [...justfileEntries(wdDir, fs.readFileSync(path.join(wdDir, 'justfile'), 'utf8'))]
    .map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(wd, ['just-wd/sub/tool.js'], 'justfile: set working-directory resolves recipes');

  const toml = fs.readFileSync(path.join(FIXTURE, 'netlify', 'netlify.toml'), 'utf8');
  assert.deepEqual(netlifyDevCommands(toml), [{ command: 'node dev-server.js', source: '[dev] command' }],
    'netlify: [dev] command read');
  assert.deepEqual(netlifyLocalPlugins(toml), ['./plugins/local-plugin', './plugins/main-plugin'],
    'netlify: local plugins only, registry + inputs out');
  const netlifyDir = path.join(FIXTURE, 'netlify');
  assert.equal(
    path.relative(FIXTURE, netlifyLocalPluginEntry(netlifyDir, './plugins/main-plugin')).split(path.sep).join('/'),
    'netlify/plugins/main-plugin/lib/entry.js',
    'netlify: plugin entry resolves through package.json main');
});

test('command-entries: Taskfile and Deno task commands are entries (batch 101)', () => {
  const { findings } = scan(FIXTURE);
  // Every live task-executed file produces no file finding: the
  // cmds/cmd/string/array forms, vars interpolation, task dir:,
  // defer, status, preconditions sh:, env $VAR, a referenced
  // dynamic var's sh:, {{.ROOT_DIR}}, a block-scalar cmd, both
  // include shapes (caller dir by default, include dir: forces),
  // Taskfile.dist.yml, lowercase taskfile.yaml, and the Deno
  // string/object/jsonc task forms.
  for (const file of [
    'task/build-root.js', 'task/ci/gen.js', 'task/var-tool.js',
    'task/serve.py', 'task/shorthand-tool.js', 'task/mapped-tool.js',
    'task/sub/tool.js', 'task/cleanup-tool.js', 'task/main-tool.js',
    'task/included/extra-tool.js', 'task/sub2/tool2.js',
    'task/env-tool.js', 'task/stamp-tool.js', 'task/status-tool.js',
    'task/precond-tool.js', 'task/checked-tool.js',
    'task/rooted-tool.js', 'task/block-tool.js',
    'task-dist/dist-tool.js', 'task-lower/lower-tool.js',
    'deno/dev-server.js', 'deno/ci/gen.js', 'deno/obj-tool.js',
    'deno-jsonc/dev-server.js',
  ]) {
    assert.equal(byFile(findings, file), undefined, `${file}: no file finding (live task entry)`);
  }
  assert.equal(findings.find((f) => f.file === 'task/ci/util.js' && f.symbol === 'util'), undefined,
    'task/ci/util.js util: no finding (imported by a live entry)');
  assert.equal(findings.find((f) => f.file === 'deno/ci/util.js' && f.symbol === 'util'), undefined,
    'deno/ci/util.js util: no finding (imported by a live entry)');

  // Precision controls surface: comment / desc / sources / echo /
  // unused var / unreferenced sh: var / imports map / task
  // description names, and the same-named root files outside the
  // task dir: and the include dir:.
  for (const file of ['task/tool.js', 'task/tool2.js', 'task/plain-dead.js',
    'deno/plain-dead.js', 'deno-jsonc/commentctl.js']) {
    assert.ok(byFile(findings, file, 'SAFE'), `${file}: file SAFE`);
  }
  for (const file of ['task/commentctl.js', 'task/descctl.js',
    'task/sourcesctl.js', 'task/echoctl.js', 'task/varctl.js',
    'task/shctl.js', 'deno/echoctl.js', 'deno/mappedctl.js',
    'deno/objctl.js']) {
    assert.ok(byFile(findings, file), `${file}: file finding (control, not an entry)`);
  }
});

test('command-entries: Taskfile/Deno readers read command values only (batch 101)', () => {
  const taskDir = path.join(FIXTURE, 'task');
  const entries = [...taskfileEntries(taskDir,
    fs.readFileSync(path.join(taskDir, 'Taskfile.yml'), 'utf8'))]
    .map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(entries.sort(), [
    'task/block-tool.js', 'task/build-root.js', 'task/checked-tool.js',
    'task/ci/gen.js', 'task/cleanup-tool.js', 'task/env-tool.js',
    'task/included/extra-tool.js', 'task/main-tool.js',
    'task/mapped-tool.js', 'task/precond-tool.js',
    'task/rooted-tool.js', 'task/serve.py', 'task/shorthand-tool.js',
    'task/stamp-tool.js', 'task/status-tool.js', 'task/sub/tool.js',
    'task/sub2/tool2.js', 'task/var-tool.js',
  ], 'taskfile: command forms + vars + dir + includes, controls out');

  const deno = denoTaskCommands(fs.readFileSync(path.join(FIXTURE, 'deno', 'deno.json'), 'utf8'));
  assert.deepEqual(deno.map((c) => c.source),
    ['deno task "dev"', 'deno task "gen"', 'deno task "obj"', 'deno task "echo"'],
    'deno: string + object task commands, imports out');
  assert.deepEqual(denoTaskCommands('not json'), [], 'deno: invalid JSON registers nothing');
  assert.deepEqual(denoTaskCommands('{"tasks": {"x": {"description": "node x.js"}}}'), [],
    'deno: a description-only task registers nothing');
});

test('command-entries: vercel config-as-code, just attributes, container files are entries (batch 102)', () => {
  const { findings } = scan(FIXTURE);
  // Every live command-executed file produces no file finding:
  // the vercel.ts build/dev/install/ignore + functions install
  // commands, the vercel.mjs constant / ternary / concatenation
  // commands, vercel.cjs exports.config, vercel.js default
  // export, the just [working-directory] (colon, parenthesis and
  // stacked-attribute forms), [no-cd] and shell [script] /
  // shebang recipes, and the Dockerfile / Earthfile RUN / CMD /
  // ENTRYPOINT / LOCALLY / heredoc / ARG / glob-COPY /
  // multi-stage COPY --from / python -m commands.
  for (const file of [
    'vercel-ts/build-root.mjs', 'vercel-ts/ci/gen.js', 'vercel-ts/dev-server.js',
    'vercel-ts/install-check.js', 'vercel-ts/ignore-check.js', 'vercel-ts/fn-install.js',
    'vercel-ts/vercel.ts',
    'vercel-mjs/var-tool.js', 'vercel-mjs/ci-tool.js', 'vercel-mjs/local-tool.js',
    'vercel-mjs/concat-tool.js', 'vercel-mjs/vercel.mjs',
    'vercel-cjs/cjs-tool.js', 'vercel-cjs/vercel.cjs',
    'vercel-default/default-tool.js', 'vercel-default/vercel.js',
    'just-attr/sub/tool.js', 'just-attr/sub2/tool2.js', 'just-attr/sub/multi.js',
    'just-attr/nocd-tool.js', 'just-attr/plain-tool.js',
    'just-attr/sub/bash-tool.js', 'just-attr/sub2/shebang-tool.js',
    'just-set/root-tool.js', 'just-set/sub/sub-tool.js',
    'earth/build-root.js', 'earth/ci/gen.js', 'earth/local-tool.js', 'earth/server.js',
    'docker/build-root.js', 'docker/ci/gen.js', 'docker/server.js',
    'docker/stage-tool.js', 'docker/gen-one.js', 'docker/heredoc-tool.js',
    'docker/pkg/mod.py',
  ]) {
    assert.equal(byFile(findings, file), undefined, `${file}: no file finding (live command entry)`);
  }
  assert.equal(findings.find((f) => f.file === 'earth/ci/util.js' && f.symbol === 'util'), undefined,
    'earth/ci/util.js util: no finding (imported by a live entry)');
  assert.equal(findings.find((f) => f.file === 'docker/ci/util.js' && f.symbol === 'util'), undefined,
    'docker/ci/util.js util: no finding (imported by a live entry)');

  // The exported config struct is consumed by Vercel by name.
  assert.ok(bySymbol(findings, 'vercel-ts/vercel.ts', 'config', 'KEEP'), 'vercel.ts config KEEP');
  assert.ok(bySymbol(findings, 'vercel-mjs/vercel.mjs', 'config', 'KEEP'), 'vercel.mjs config KEEP');

  // Precision controls surface file SAFE: a commented / env /
  // rewrite / nested-env command name, the same-named root files
  // outside a just working directory (and inside the cancelled
  // set working-directory), a [script('python3')] body naming a
  // file, a COPYed-but-never-run file (COPY alone is no entry),
  // and comment / echo / rm container commands.
  for (const file of [
    'vercel-ts/commentctl.js', 'vercel-ts/envctl.js', 'vercel-ts/rewritectl.js',
    'vercel-default/nestedctl.js',
    'just-attr/tool.js', 'just-attr/tool2.js', 'just-attr/scriptctl.js',
    'just-attr/bash-tool.js', 'just-attr/shebang-tool.js',
    'just-set/sub/root-tool.js', 'just-set/sub-tool.js',
    'docker/gen-two.js', 'docker/commentctl.js', 'docker/echoctl.js',
    'earth/commentctl.js', 'earth/echoctl.js', 'earth/plain-dead.js',
  ]) {
    assert.ok(byFile(findings, file, 'SAFE'), `${file}: file SAFE (control, not an entry)`);
  }
});

test('command-entries: batch-102 readers read command values only', () => {
  const ts = vercelConfigCommands(
    fs.readFileSync(path.join(FIXTURE, 'vercel-ts', 'vercel.ts'), 'utf8'), 'vercel.ts');
  assert.deepEqual(ts.map((c) => c.source), [
    'vercel.ts buildCommand', 'vercel.ts devCommand',
    'vercel.ts installCommand', 'vercel.ts ignoreCommand',
    'vercel.ts functions installCommand',
  ], 'vercel.ts: four command keys + functions installCommand, env/rewrites/comment out');
  assert.deepEqual(vercelConfigCommands('const x = { buildCommand: "node x.js" };', 'vercel.ts'), [],
    'vercel.ts: an unexported object registers nothing');
  assert.deepEqual(vercelConfigCommands(
    'export const config = { buildCommand: makeCommand() };', 'vercel.ts'), [],
    'vercel.ts: a function-call command is not guessed');
  assert.deepEqual(vercelConfigCommands(
    'export const config = { buildCommand: null };', 'vercel.ts'), [],
    'vercel.ts: a null command registers nothing');

  const justDir = path.join(FIXTURE, 'just-attr');
  const just = [...justfileEntries(justDir, fs.readFileSync(path.join(justDir, 'justfile'), 'utf8'))]
    .map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(just.sort(), [
    'just-attr/nocd-tool.js', 'just-attr/plain-tool.js',
    'just-attr/sub/bash-tool.js', 'just-attr/sub/multi.js',
    'just-attr/sub/tool.js', 'just-attr/sub2/shebang-tool.js',
    'just-attr/sub2/tool2.js',
  ], 'justfile: attribute working directories + shell script bodies, controls out');

  const dockerDir = path.join(FIXTURE, 'docker');
  const docker = [...containerFileEntries(dockerDir,
    fs.readFileSync(path.join(dockerDir, 'Dockerfile'), 'utf8'), 'dockerfile')]
    .map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(docker.sort(), [
    'docker/build-root.js', 'docker/ci/gen.js', 'docker/server.js',
  ], 'dockerfile: RUN + CMD through the COPY mapping, comment/echo out');
  const earthDir = path.join(FIXTURE, 'earth');
  const earth = [...containerFileEntries(earthDir,
    fs.readFileSync(path.join(earthDir, 'Earthfile'), 'utf8'), 'earthfile')]
    .map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(earth.sort(), [
    'earth/build-root.js', 'earth/ci/gen.js', 'earth/local-tool.js', 'earth/server.js',
  ], 'earthfile: target RUN / LOCALLY / ENTRYPOINT, comment/echo/rm out');
});

test('command-entries: compose service commands are entries (batch 103)', () => {
  const { findings } = scan(FIXTURE);
  // Every live compose-executed file produces no file finding:
  // relative / list / block-list / block-scalar commands,
  // entrypoint + command, entrypoint string, sh -c, healthcheck,
  // interpolation default, volume-mapped absolute paths,
  // working_dir through a bind mount, long-syntax bind mounts,
  // anchor merge, same-file and cross-file extends, override
  // file, include file and build-context commands.
  for (const file of [
    'compose-app/server.js', 'compose-app/worker.py', 'compose-app/api.js',
    'compose-app/entry-string.js', 'compose-app/shc-tool.js',
    'compose-app/shc-two.js', 'compose-app/ci/gen.js',
    'compose-app/healthy-server.js', 'compose-app/health.js',
    'compose-app/default-tool.js', 'compose-app/block-tool.js',
    'compose-app/block-scalar.js',
    'compose-vol/vol-server.js', 'compose-vol/src/deep.js',
    'compose-vol/src/wd-tool.js', 'compose-vol/long/long-tool.js',
    'compose-anchor/anchored.js', 'compose-anchor/base-tool.js',
    'compose-anchor/main-tool.js', 'compose-anchor/override-tool.js',
    'compose-anchor/remote-tool.js',
    'compose-include/include-main.js', 'compose-include/included-tool.js',
    'compose-ctx/backend/backend-server.js', 'compose-ctx/backend/ctx-tool.js',
  ]) {
    assert.equal(byFile(findings, file), undefined, `${file}: no file finding (live compose entry)`);
  }
  // Precision controls surface file SAFE: comment / environment /
  // labels / echo names, an unused x- extension command, an
  // unmapped absolute container path, and the same-named root
  // files outside the working_dir mount / build context.
  for (const file of [
    'compose-anchor/plain-dead.js', 'compose-anchor/x-unused.js',
    'compose-app/plain-dead.js', 'compose-ctx/backend-server.js',
    'compose-ctx/plain-dead.js', 'compose-include/plain-dead.js',
    'compose-vol/plain-dead.js', 'compose-vol/wd-tool.js',
  ]) {
    assert.ok(byFile(findings, file, 'SAFE'), `${file}: file SAFE (control, not an entry)`);
  }
});

test('command-entries: compose reader reads command values only (batch 103)', () => {
  const appDir = path.join(FIXTURE, 'compose-app');
  const app = [...composeEntries(appDir,
    fs.readFileSync(path.join(appDir, 'docker-compose.yml'), 'utf8'))]
    .map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(app.sort(), [
    'compose-app/api.js', 'compose-app/block-scalar.js',
    'compose-app/block-tool.js', 'compose-app/ci/gen.js',
    'compose-app/default-tool.js', 'compose-app/entry-string.js',
    'compose-app/health.js', 'compose-app/healthy-server.js',
    'compose-app/server.js', 'compose-app/shc-tool.js',
    'compose-app/shc-two.js', 'compose-app/worker.py',
  ], 'compose: command/entrypoint/healthcheck forms, comment/env/labels/echo/unexpanded out');
  assert.deepEqual([...composeEntries(appDir, 'services:\n  web:\n    image: node\n')], [],
    'compose: an image-only service registers nothing');
  assert.deepEqual([...composeEntries(appDir,
    'x-tool:\n  command: node server.js\n')], [],
    'compose: an x- extension block alone registers nothing');
  assert.deepEqual([...composeEntries(appDir,
    'services:\n  web:\n    volumes:\n      - data:/app\n    command: node /app/server.js\n')], [],
    'compose: a named volume does not map a container path');
});

test('command-entries: Earthfile invocation graph is entries (batch 104)', () => {
  const { findings } = scan(FIXTURE);
  // Every live Earthfile-invoked file produces no file finding:
  // SET / LET+ARG dynamic values / FOR items / IF + ELSE IF
  // conditions, DO function bindings + the function ARG default,
  // BUILD / FROM / COPY --arg overrides beside the ARG default,
  // an imported function (caller context) and imported target,
  // and FROM DOCKERFILE reading its Dockerfile from the named
  // context with the --build-arg override.
  for (const file of [
    'earth-vars/set-live-choice.js', 'earth-vars/gen-out.js',
    'earth-vars/arg-stamp.js', 'earth-vars/for-a.js', 'earth-vars/for-b.js',
    'earth-vars/if-check.js', 'earth-vars/if-body.js', 'earth-vars/else-check.js',
    'earth-do/fn-runner.js', 'earth-do/fn-default.js',
    'earth-build/build-default.js', 'earth-build/build-override.js',
    'earth-build/from-tool.js', 'earth-build/copy-tool.js',
    'earth-import/imported-runner.js', 'earth-import/lib/imported-tool.js',
    'earth-import/lib/lib-default.js',
    'earth-dockerfile/ctx/ctx-tool.js', 'earth-dockerfile/ctx/ctx-runner.js',
  ]) {
    assert.equal(byFile(findings, file), undefined, `${file}: no file finding (live Earthfile entry)`);
  }
  // Precision controls surface file SAFE: the pre-SET value, a
  // dynamic FOR expression binding nothing, an unused function,
  // a remote-import DO naming a local file, the Dockerfile ARG
  // default a --build-arg replaced, and the same-named files in
  // the Dockerfile's own directory (never copied from there).
  for (const file of [
    'earth-vars/set-dead-choice.js', 'earth-vars/globctl.js',
    'earth-vars/plain-dead.js',
    'earth-do/unused-fn.js', 'earth-do/remote-ctl.js', 'earth-do/plain-dead.js',
    'earth-build/plain-dead.js',
    'earth-import/plain-dead.js', 'earth-import/lib/lib-dead.js',
    'earth-dockerfile/ctx/default-tool.js',
    'earth-dockerfile/sub/ctx-tool.js', 'earth-dockerfile/sub/ctx-runner.js',
    'earth-dockerfile/sub/default-tool.js', 'earth-dockerfile/plain-dead.js',
  ]) {
    assert.ok(byFile(findings, file, 'SAFE'), `${file}: file SAFE (control, not an entry)`);
  }
});

test('command-entries: Earthfile reader reads invocation values only (batch 104)', () => {
  const doDir = path.join(FIXTURE, 'earth-do');
  const entries = [...containerFileEntries(doDir,
    fs.readFileSync(path.join(doDir, 'Earthfile'), 'utf8'), 'earthfile')]
    .map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(entries.sort(), ['earth-do/fn-default.js', 'earth-do/fn-runner.js'],
    'earthfile: DO bindings + function default, unused/remote out');
  const varsDir = path.join(FIXTURE, 'earth-vars');
  const vars = [...containerFileEntries(varsDir,
    fs.readFileSync(path.join(varsDir, 'Earthfile'), 'utf8'), 'earthfile')]
    .map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(vars.sort(), [
    'earth-vars/arg-stamp.js', 'earth-vars/else-check.js',
    'earth-vars/for-a.js', 'earth-vars/for-b.js', 'earth-vars/gen-out.js',
    'earth-vars/if-body.js', 'earth-vars/if-check.js',
    'earth-vars/set-live-choice.js',
  ], 'earthfile: SET / dynamic / FOR / IF values, pre-SET + dynamic FOR out');
  const dockerDir = path.join(FIXTURE, 'earth-dockerfile');
  const refs = earthfileDockerfileRefs(dockerDir,
    fs.readFileSync(path.join(dockerDir, 'Earthfile'), 'utf8'));
  assert.equal(refs.length, 1, 'earthfile: one FROM DOCKERFILE reference');
  assert.equal(path.relative(FIXTURE, refs[0].dockerfile).split(path.sep).join('/'),
    'earth-dockerfile/sub/Dockerfile', 'earthfile: -f resolves from the Earthfile');
  assert.equal(path.relative(FIXTURE, refs[0].context).split(path.sep).join('/'),
    'earth-dockerfile/ctx', 'earthfile: context is the positional path');
  assert.deepEqual([...refs[0].buildArgs], [['tool', 'ctx-tool.js']],
    'earthfile: --build-arg read');
  assert.deepEqual(earthfileDockerfileRefs(dockerDir,
    'build:\n    FROM DOCKERFILE +ctx/dir\n'), [],
    'earthfile: an artifact context registers nothing');
});

test('command-entries: Render / Fly / Procfile-variant commands are entries (batch 105)', () => {
  const { findings } = scan(FIXTURE);
  // Every live deploy-command file produces no file finding:
  // Render rootDir build/pre-deploy/start, worker, dockerCommand,
  // cron, nested projects/environments, Fly console/release/
  // processes, and the Procfile.local/.windows/.staging variants.
  for (const file of [
    'render/app/build-root.js', 'render/app/ci/gen.js',
    'render/app/migrate.js', 'render/app/server.js',
    'render/build.py', 'render/worker.py',
    'render/docker-server.js', 'render/cron-build.js',
    'render/cron-job.js',
    'render-nested/svc/nested-build.js',
    'render-nested/svc/nested-server.js',
    'fly/console-tool.js', 'fly/migrate.js', 'fly/server.js',
    'fly/worker.py',
    'procfile-variants/local-tool.js',
    'procfile-variants/windows-tool.js',
    'procfile-variants/staging-tool.js',
  ]) {
    assert.equal(byFile(findings, file), undefined, `${file}: no file finding (live deploy entry)`);
  }
  assert.equal(findings.find((f) => f.file === 'render/app/ci/util.js' && f.symbol === 'util'), undefined,
    'render/app/ci/util.js util: no finding (imported by a live entry)');

  // Precision controls: env values, buildFilter paths, [env] /
  // [build.args] values, comments, Procfile.txt / .bak, the
  // same-named files outside the Render rootDir, and planted dead
  // modules all surface.
  for (const [file, symbol] of [
    ['render/app/envctl.js', 'envCtl'],
    ['render/build-root.js', 'rootBuildRoot'],
    ['render-nested/nested-server.js', 'rootNestedServer'],
    ['render/commentctl.js', 'commentCtl'],
    ['render/plain-dead.js', 'plainDead'],
    ['fly/envctl.js', 'envCtl'],
    ['fly/argsctl.js', 'argsCtl'],
    ['fly/commentctl.js', 'commentCtl'],
    ['fly/plain-dead.js', 'plainDead'],
    ['procfile-variants/txtctl.js', 'txtCtl'],
    ['procfile-variants/bakctl.js', 'bakCtl'],
  ]) {
    assert.ok(byFile(findings, file, 'SAFE'), `${file}: file SAFE`);
    assert.ok(bySymbol(findings, file, symbol, 'SAFE'), `${file}: ${symbol} SAFE`);
  }
  assert.ok(bySymbol(findings, 'render/app/filterctl.js', 'filterCtl', 'SAFE'),
    'filterctl: SAFE (a buildFilter path executes nothing)');
  assert.ok(bySymbol(findings, 'render/server.js', 'rootServer', 'SAFE'),
    'render/server.js rootServer: SAFE (outside the rootDir)');
  // Entry is not a blanket keep: dead exports inside live deploy
  // entries (and beside the controls) still surface SAFE.
  for (const [file, symbol] of [
    ['render/app/build-root.js', 'buildRoot'],
    ['render/app/ci/gen.js', 'deadInGen'],
    ['render/app/ci/util.js', 'deadInUtil'],
    ['render/app/envctl.js', 'deadInEnvCtl'],
    ['render/app/filterctl.js', 'deadInFilterCtl'],
    ['render/app/migrate.js', 'deadInMigrate'],
    ['render/app/server.js', 'deadInServer'],
    ['render/build-root.js', 'deadInRootBuildRoot'],
    ['render/commentctl.js', 'deadInCommentCtl'],
    ['render/cron-build.js', 'cronBuild'],
    ['render/cron-build.js', 'deadInCronBuild'],
    ['render/cron-job.js', 'cronJob'],
    ['render/cron-job.js', 'deadInCronJob'],
    ['render/docker-server.js', 'dockerServer'],
    ['render/docker-server.js', 'deadInDockerServer'],
    ['render/plain-dead.js', 'deadInPlainDead'],
    ['render/server.js', 'deadInRootServer'],
  ]) {
    assert.ok(bySymbol(findings, file, symbol, 'SAFE'), `${file}: ${symbol} SAFE`);
  }
});

test('command-entries: Render/Fly readers read command values only (batch 105)', () => {
  const renderDir = path.join(FIXTURE, 'render');
  const render = [...renderEntries(renderDir,
    fs.readFileSync(path.join(renderDir, 'render.yaml'), 'utf8'))]
    .map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(render.sort(), [
    'render/app/build-root.js', 'render/app/ci/gen.js',
    'render/app/migrate.js', 'render/app/server.js',
    'render/build.py', 'render/cron-build.js', 'render/cron-job.js',
    'render/docker-server.js', 'render/worker.py',
  ], 'render: service commands only, env/buildFilter/comment out');

  // Anchors + merge keys fill a service's fields; an own key wins.
  const anchored = [...renderEntries(renderDir, [
    'x-base: &base',
    '  rootDir: app',
    '  buildCommand: node build-root.js',
    'services:',
    '  - <<: *base',
    '    type: web',
    '    name: api',
    '    startCommand: node server.js',
    '',
  ].join('\n'))].map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(anchored.sort(), ['render/app/build-root.js', 'render/app/server.js'],
    'render: merge-key anchor supplies rootDir + buildCommand');

  const flyDir = path.join(FIXTURE, 'fly');
  const fly = [...flyEntries(flyDir,
    fs.readFileSync(path.join(flyDir, 'fly.toml'), 'utf8'))]
    .map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(fly.sort(), [
    'fly/console-tool.js', 'fly/migrate.js', 'fly/server.js', 'fly/worker.py',
  ], 'fly: console/release/processes only, env/build.args/comment out');

  const dotted = [...flyEntries(flyDir, [
    'deploy.release_command = "node migrate.js"',
    'processes = { web = "node server.js" }',
    '[env]',
    '  SCRIPT_NAME = "node envctl.js"',
    '',
  ].join('\n'))].map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(dotted.sort(), ['fly/migrate.js', 'fly/server.js'],
    'fly: dotted release_command + inline processes table, [env] out');
});

test('command-entries: vercel.toml, Services, composed config are entries (batch 110)', () => {
  const { findings } = scan(FIXTURE);
  // Every live file named only through vercel.toml, a service
  // root/entrypoint/command, or a spread / imported / member
  // composed vercel.ts produces no file finding.
  for (const file of [
    'vercel-toml/toml-build.js', 'vercel-toml/toml-dev.js',
    'vercel-toml/toml-install.js', 'vercel-toml/toml-ignore.js',
    'vercel-toml/toml-fn-install.js', 'vercel-toml/ci/gen.js',
    'vercel-services/apps/web/ci/build-web.js',
    'vercel-services/apps/web/ci/install-web.js',
    'vercel-services/apps/server/ci/build-server.js',
    'vercel-services/apps/web/src/index.ts',
    'vercel-services/apps/server/src/index.ts',
    'vercel-services/backend/main.py',
    'vercel-spread/spread-build.js', 'vercel-spread/spread-install.js',
    'vercel-spread/spread-fn.js', 'vercel-spread/spread-dev.js',
    'vercel-spread/live-ignore.js',
    'vercel-import/imported-build.js', 'vercel-import/imported-fn.js',
    'vercel-import/imported-const.js', 'vercel-import/local-dev.js',
    'vercel-member/member-build.js', 'vercel-member/member-dev.js',
    'vercel-member/member-fn.js',
    'vercel-services-ts/apps/api/ci/build-api.js',
    'vercel-services-ts/apps/api/src/main.ts',
    'vercel-services-ts/backend/main.py',
    'vercel-toml-services/backend/ci/build-backend.js',
    'vercel-toml-services/backend/main.py',
    'vercel-toml-services/apps/web/src/index.ts',
  ]) {
    assert.equal(byFile(findings, file), undefined, `${file}: no file finding (live Vercel entry)`);
  }
  // Service entrypoint symbols grade with their file.
  for (const [file, symbol] of [
    ['vercel-services/apps/web/src/index.ts', 'webMain'],
    ['vercel-services/apps/server/src/index.ts', 'serverMain'],
    ['vercel-services/backend/main.py', 'app'],
    ['vercel-services-ts/apps/api/src/main.ts', 'apiMain'],
    ['vercel-toml-services/apps/web/src/index.ts', 'webMain'],
    ['vercel-toml-services/backend/main.py', 'app'],
  ]) {
    assert.ok(bySymbol(findings, file, symbol, 'KEEP'), `${file} ${symbol} KEEP`);
  }
  // Precision controls surface file SAFE: comment / env / rewrite
  // names, the same-named root copy outside the service root, the
  // overridden spread key, and unused same-file / imported
  // objects.
  for (const file of [
    'vercel-toml/commentctl.js', 'vercel-toml/envctl.js',
    'vercel-toml/rewritectl.js', 'vercel-toml/plain-dead.js',
    'vercel-services/envctl.js',
    'vercel-spread/overridden.js', 'vercel-spread/unused-base.js',
    'vercel-import/unused-imported.js',
  ]) {
    assert.ok(byFile(findings, file, 'SAFE'), `${file}: file SAFE (control, not an entry)`);
  }
  // The same-named root copy is not the service's build script:
  // standalone it grades file SAFE; in the whole-fixture scan the
  // string net lifts the file to REVIEW, but its symbols stay
  // SAFE and it is never an entry.
  assert.ok(bySymbol(findings, 'vercel-services/ci/build-web.js', 'rootBuildWebCopy', 'SAFE'),
    'vercel-services/ci/build-web.js rootBuildWebCopy SAFE (outside the service root)');
});

test('command-entries: batch-110 readers read command values only', () => {
  const { vercelTomlCommands, vercelTomlServices, vercelJsonServices, vercelConfigServices } =
    require('../src/discover');
  const toml = vercelTomlCommands(fs.readFileSync(
    path.join(FIXTURE, 'vercel-toml', 'vercel.toml'), 'utf8'));
  assert.deepEqual(toml.map((c) => c.source), [
    'vercel.toml buildCommand', 'vercel.toml devCommand',
    'vercel.toml installCommand', 'vercel.toml ignoreCommand',
    'vercel.toml functions["api/task.js"].installCommand',
  ], 'vercel.toml: four command keys + functions installCommand, env/rewrites/comment out');
  // Dotted keys and inline tables name the same values.
  const dotted = vercelTomlCommands([
    'services.web.root = "apps/web"',
    'services.web.buildCommand = "node ci/build.js"',
    'functions = { "api/x.js" = { installCommand = "node fn.js" } }',
    '[env]',
    'SCRIPT_NAME = "node envctl.js"',
    '',
  ].join('\n'));
  // Batch 113: beside a services block the top-level functions
  // table is invalid in services mode and registers nothing.
  assert.deepEqual(dotted.map((c) => [c.source, c.root, c.command]), [
    ['vercel.toml services.web buildCommand', 'apps/web', 'node ci/build.js'],
  ], 'vercel.toml: dotted service keys, [env] + services-mode top-level functions out');
  const inlineFunctions = vercelTomlCommands([
    'functions = { "api/x.js" = { installCommand = "node fn.js" } }',
    '',
  ].join('\n'));
  assert.deepEqual(inlineFunctions.map((c) => [c.source, c.root, c.command]), [
    ['vercel.toml functions["api/x.js"].installCommand', '', 'node fn.js'],
  ], 'vercel.toml: inline functions table');
  assert.deepEqual(vercelTomlServices(fs.readFileSync(
    path.join(FIXTURE, 'vercel-toml-services', 'vercel.toml'), 'utf8'))
    .map((s) => [s.name, s.root, s.entrypoint]),
  [['backend', 'backend/', 'main:app'], ['web', 'apps/web', 'src/index.ts']],
  'vercel.toml services: root + entrypoint per service');
  assert.deepEqual(vercelJsonServices('{"services":{"web":{"root":"apps/web"}}}'), [],
    'vercel.json: a service with no entrypoint registers no entry file');
  assert.deepEqual(vercelConfigServices(
    'export const config = { services: { web: { root: "apps/web", entrypoint: "src/index.ts" } } };',
    'vercel.ts', FIXTURE).map((s) => [s.name, s.root, s.entrypoint]),
  [['web', 'apps/web', 'src/index.ts']], 'vercel.ts services: root + entrypoint');
  // An unexported composed object and a function-call spread
  // register nothing.
  assert.deepEqual(vercelConfigCommands(
    'const base = { buildCommand: "node x.js" }; const config = { ...base };', 'vercel.ts'), [],
    'vercel.ts: an unexported composed config registers nothing');
  assert.deepEqual(vercelConfigCommands(
    'export const config = { ...makeBase() };', 'vercel.ts'), [],
    'vercel.ts: a function-call spread is not guessed');
});

test('command-entries: experimentalServices + container command are entries (batch 113)', () => {
  const { findings } = scan(FIXTURE);
  // Experimental entrypoints register as exact files: a
  // directory entrypoint resolves to its conventional entry
  // file, a Python file path and a JS file path register
  // as-is, in json, toml and ts configs alike.
  for (const [file, symbol] of [
    ['vercel-exp-json/apps/web/server.js', 'webMain'],
    ['vercel-exp-json/backend/main.py', 'app'],
    ['vercel-exp-json/services/node/server.js', 'nodeMain'],
    ['vercel-exp-json/main.py', 'root_app'],
    ['vercel-exp-ts/api/server.js', 'apiMain'],
    ['vercel-exp-toml/api/server.js', 'apiMain'],
  ]) {
    assert.ok(bySymbol(findings, file, symbol, 'KEEP'), `${file} ${symbol} KEEP`);
    assert.equal(byFile(findings, file), undefined, `${file}: no file finding`);
  }
  // The config-relative entrypoint wins over the root copy:
  // svc/main.py is named only by the string net.
  assert.ok(bySymbol(findings, 'vercel-exp-json/svc/main.py', 'app', 'REVIEW'),
    'vercel-exp-json/svc/main.py app REVIEW (root fallback unused)');
  assert.ok(bySymbol(findings, 'vercel-exp-json/pyapp/main.py', 'app', 'REVIEW'),
    'vercel-exp-json/pyapp/main.py app REVIEW (colon-with-path not resolved)');
  // Container service commands keep their files (string, array
  // and Dockerfile-entrypoint forms, json/ts/toml).
  for (const file of [
    'vercel-services-command/apps/worker/worker.js',
    'vercel-services-command/apps/worker/worker-util.js',
    'vercel-services-command/apps/runner/runner.js',
    'vercel-services-command/apps/docker/docker-main.js',
    'vercel-services-command-ts/apps/worker/worker.js',
    'vercel-services-command-ts/apps/runner/runner.js',
    'vercel-services-command-toml/apps/worker/worker.js',
  ]) {
    assert.equal(byFile(findings, file), undefined, `${file}: no file finding (container command entry)`);
  }
  // Precision controls surface file SAFE: a plain service's
  // command (Vercel ignores it), a top-level command beside a
  // services block (invalid in services mode), an env-named
  // file, a dead file inside a directory entrypoint, and the
  // unofficial defineConfig wrapper (no such export in
  // @vercel/config — verified against the registry exports
  // map and the vercel.ts docs this batch).
  for (const file of [
    'vercel-services-command/apps/plain/ignored.js',
    'vercel-services-command/top-build.js',
    'vercel-services-command-ts/apps/plain/ignored.js',
    'vercel-services-command-ts/top-build.js',
    'vercel-services-command-toml/apps/plain/ignored.js',
    'vercel-exp-json/env-named.js',
    'vercel-exp-json/apps/web/dead-in-web.js',
    'vercel-defineconfig/dc-build.js',
  ]) {
    assert.ok(byFile(findings, file, 'SAFE'), `${file}: file SAFE (control, not an entry)`);
  }
});

test('command-entries: batch-113 readers gate command + experimental entrypoints', () => {
  const { vercelCommands, vercelJsonServices, vercelConfigCommands, vercelTomlCommands } =
    require('../src/discover');
  assert.deepEqual(vercelJsonServices(JSON.stringify({
    experimentalServices: { api: { entrypoint: 'backend/main.py', routePrefix: '/server' } },
  })).map((s) => [s.name, s.root, s.entrypoint, s.experimental, s.source]),
  [['api', '', 'backend/main.py', true, 'vercel.json experimentalServices.api']],
  'vercel.json experimentalServices: entrypoint per service');
  // Container gate + services-mode top-level skip.
  assert.deepEqual(vercelCommands(JSON.stringify({
    buildCommand: 'node top.js',
    services: {
      worker: { root: 'apps/worker', runtime: 'container', command: ['node', 'worker.js'] },
      plain: { root: 'apps/plain', command: 'node ignored.js' },
    },
  })).map((c) => [c.source, c.root, c.command]),
  [['vercel.json services.worker command', 'apps/worker', 'node worker.js']],
  'vercel.json: container command only; plain command + top-level buildCommand out');
  assert.deepEqual(vercelConfigCommands(
    'export const config = { services: { w: { root: "apps/w", runtime: "container", command: ["node", "w.js"] } } };',
    'vercel.ts', FIXTURE).map((c) => [c.source, c.root, c.command]),
  [['vercel.ts services.w command', 'apps/w', 'node w.js']],
  'vercel.ts: container command array joins to one command');
  assert.deepEqual(vercelTomlCommands([
    '[services.worker]',
    'root = "apps/worker"',
    'runtime = "container"',
    'command = ["node", "worker.js"]',
    '',
  ].join('\n')).map((c) => [c.source, c.root, c.command]),
  [['vercel.toml services.worker command', 'apps/worker', 'node worker.js']],
  'vercel.toml: container command array');
});
