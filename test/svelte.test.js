'use strict';

/**
 * Batch 64: `.svelte` `<script>` imports are followed, so a module
 * imported only from a component stops false-SAFEing.
 *
 * Measured before the fix (research 2026-12-07, production-shaped
 * probe at hidden_files/… — probe-remote in batch64-work): in a
 * SvelteKit app a `*.remote.js` file imported only from `+page.svelte`
 * graded file SAFE with every export SAFE — `getPosts` / `createPost`
 * / `deletePost` live, indistinguishable from the planted dead
 * `deadRemote`. The same file imported from `+page.server.js` was
 * live, and an extensionless `./stats.remote` import from `+page.js`
 * resolved fine, so the gap was exactly the `.svelte` file: it was
 * not a code file at all (no import edge, no string mention).
 *
 * The fix is a new import-only parser (src/parse-svelte.js): each
 * `<script>` block is parsed with the JS/TS tree-sitter parser and
 * the results are merged — imports, dynamic imports, strings,
 * references and calls, with ranges rebased onto the file — while
 * definitions and exports are dropped. A component file therefore
 * contributes no finding of its own: no file finding (a component
 * can be loaded dynamically via `<svelte:component>` or a variable
 * dynamic import, which the graph cannot rule out) and no dead-import
 * finding (an import may be used in the markup, which is not
 * parsed). The import edge itself still counts, so the target's
 * exports go live. Markup-only text never counts as a string
 * mention. The web analyzer does not parse `.svelte` — the CLI/web
 * divergence on the fixture is pinned in test/web-batch15.test.js,
 * not ported (web work deprioritized 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scan } = require('../src/index');
const { parseSvelte } = require('../src/parse-svelte');

function mkRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-b64-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return dir;
}

// --- Unit: parseSvelte ----------------------------------------------------

test('batch64: parseSvelte merges instance + module script imports with file-relative ranges', () => {
  const src = [
    '<div>before</div>',
    '<script>',
    "import { a } from './a.js';",
    'const x = a();',
    '</script>',
    '<script context="module">',
    "import { b } from './b.js';",
    'export const y = b();',
    '</script>',
    '',
  ].join('\n');
  const p = parseSvelte('Widget.svelte', src);
  assert.equal(p.language, 'js');
  assert.equal(p.isSvelteFile, true);
  assert.equal(p.hasModuleSyntax, true);
  assert.equal(p.hasErrors, false);
  assert.deepEqual(p.definitions, [], 'a component contributes no definitions');
  assert.deepEqual(p.exports, [], 'a component contributes no exports');
  assert.deepEqual(p.imports.map((i) => i.source), ['./a.js', './b.js']);
  assert.deepEqual(p.imports.map((i) => i.range.startLine), [3, 7], 'import ranges are rebased onto the file');
  assert.ok(p.references.has('a') && p.references.has('b'), 'script references are kept');
  assert.deepEqual(p.calls.map((c) => [c.name, c.line]), [['a', 4], ['b', 8]], 'call lines are rebased onto the file');
  assert.ok(p.strings.some((s) => s.includes('./a.js')), 'import specifiers are kept as strings');
});

test('batch64: parseSvelte parses <script lang="ts"> as TypeScript and Svelte 5 runes as calls', () => {
  const ts = parseSvelte('Ts.svelte', '<script lang="ts">\nimport { t } from \'./t.js\';\nconst v: number = t();\n</script>\n');
  assert.equal(ts.hasErrors, false, 'a type annotation must not error the TS block');
  assert.deepEqual(ts.imports.map((i) => i.source), ['./t.js']);
  const runes = parseSvelte('Runes.svelte', '<script>\nimport { a } from \'./a.js\';\nlet x = $state(a());\nlet d = $derived(x + 1);\n</script>\n');
  assert.equal(runes.hasErrors, false, '$state / $derived must parse as calls');
  assert.deepEqual(runes.imports.map((i) => i.source), ['./a.js']);
  assert.ok(runes.calls.some((c) => c.name === '$state'), '$state is recorded as a call');
});

test('batch64: parseSvelte with no script block is empty, and a broken script keeps strings but drops imports', () => {
  const empty = parseSvelte('Plain.svelte', '<p>No script block at all — markup only.</p>\n');
  assert.equal(empty.hasErrors, false);
  assert.deepEqual(empty.imports, []);
  assert.deepEqual(empty.strings, []);
  const broken = parseSvelte('Broken.svelte', "<script>\nimport { a } from './a.js';\nconst broken = (;\n</script>\n");
  assert.equal(broken.hasErrors, true);
  assert.deepEqual(broken.imports, [], 'a block with syntax errors contributes no imports');
  assert.ok(broken.strings.some((s) => s.includes('./a.js')), 'its string literals are still indexed');
});

// --- Scan: the probe, verbatim --------------------------------------------

test('batch64: remote-function exports imported only from a .svelte component stay live', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({ dependencies: { '@sveltejs/kit': '^2.0.0', svelte: '^5.0.0' } }),
    'src/routes/data.remote.js': "import { query, form, command } from '$app/server';\n\nexport const getPosts = query(async () => { return []; });\n\nexport const createPost = form(async () => {});\n\nexport const deletePost = command(async () => {});\n\nexport const deadRemote = query(async () => { return 1; });\n",
    'src/routes/+page.svelte': "<script>\n  import { getPosts, createPost, deletePost } from './data.remote.js';\n\n  const posts = await getPosts();\n</script>\n\n<button onclick={() => createPost({})}>Create</button>\n<button onclick={() => deletePost({ id: 1 })}>Delete</button>\n{#each posts as post}\n  <p>{post.title}</p>\n{/each}\n",
    'src/routes/users.remote.js': "import { query } from '$app/server';\n\nexport const getUsers = query(async () => { return []; });\n\nexport const deadUserFn = query(async () => { return 1; });\n",
    'src/routes/+page.server.js': "import { getUsers } from './users.remote.js';\n\nexport async function load() { return { users: await getUsers() }; }\n",
    'src/routes/stats.remote.js': "import { query } from '$app/server';\n\nexport const getStats = query(async () => { return {}; });\n\nexport const deadStats = query(async () => { return 1; });\n",
    'src/routes/+page.js': "import { getStats } from './stats.remote';\n\nexport async function load() { return { stats: await getStats() }; }\n",
    'src/lib/deadLib.js': 'export function deadLib() { return 1; }\n',
  });
  const findings = scan(dir).findings;
  // Live remote exports: imported from the component, from route code,
  // and via an extensionless specifier — none may be flagged.
  for (const symbol of ['getPosts', 'createPost', 'deletePost', 'getUsers', 'getStats']) {
    assert.equal(findings.find((f) => f.symbol === symbol), undefined, `${symbol} is live and must have no finding`);
  }
  // Planted dead items still surface as SAFE.
  for (const symbol of ['deadRemote', 'deadUserFn', 'deadStats', 'deadLib']) {
    const f = findings.find((x) => x.symbol === symbol);
    assert.ok(f, `${symbol} must have a finding`);
    assert.equal(f.grade, 'SAFE', `${symbol} must surface as SAFE, got ${f.grade}`);
  }
  // No .svelte file may produce a finding of its own: +page.svelte is
  // a route entry, and a component's imports may be used in markup.
  assert.equal(findings.filter((f) => f.file.endsWith('.svelte')).length, 0,
    'no finding may name a .svelte file');
  assert.equal(findings.find((f) => f.category === 'file' && f.file.endsWith('data.remote.js')), undefined,
    'data.remote.js has a live importer, so it gets no file finding');
});

// --- Scan: namespace, TypeScript, module script, orphan -------------------

test('batch64: namespace, lang=ts and module-script imports from components keep targets live; an orphan component gets no finding', () => {
  const dir = mkRepo({
    'package.json': JSON.stringify({ dependencies: { '@sveltejs/kit': '^2.0.0', svelte: '^5.0.0' } }),
    'src/routes/+page.svelte': "<script>\n  import NsWidget from '../lib/NsWidget.svelte';\n  import TsWidget from '../lib/TsWidget.svelte';\n  import ModuleWidget from '../lib/ModuleWidget.svelte';\n</script>\n<NsWidget />\n<TsWidget />\n<ModuleWidget />\n",
    'src/routes/ns.remote.js': "import { query } from '$app/server';\n\nexport const getX = query(async () => { return {}; });\n",
    'src/lib/NsWidget.svelte': "<script>\n  import * as remote from '../routes/ns.remote.js';\n\n  const x = await remote.getX();\n</script>\n\n<p>{x.title}</p>\n",
    'src/routes/typed.remote.js': "import { query } from '$app/server';\n\nexport const getTyped = query(async () => { return {}; });\n\nexport const deadTyped = query(async () => { return 1; });\n",
    'src/lib/TsWidget.svelte': "<script lang=\"ts\">\n  import { getTyped } from '../routes/typed.remote.js';\n\n  const typed: unknown = await getTyped();\n</script>\n\n<p>{typed}</p>\n",
    'src/lib/moduleHelper.js': 'export function moduleHelper() { return 1; }\n\nexport function deadModuleHelper() { return 2; }\n',
    'src/lib/ModuleWidget.svelte': "<script context=\"module\">\n  import { moduleHelper } from './moduleHelper.js';\n\n  export const shared = moduleHelper();\n</script>\n\n<p>{shared}</p>\n",
    // Imported by nothing, imports nothing live — a component file
    // never gets a file finding (dynamic <svelte:component> loading
    // cannot be ruled out), so this must stay silent.
    'src/lib/Orphan.svelte': '<p>Orphan — imported by nothing.</p>\n',
  });
  const findings = scan(dir).findings;
  for (const symbol of ['getX', 'getTyped', 'moduleHelper']) {
    assert.equal(findings.find((f) => f.symbol === symbol), undefined, `${symbol} is live and must have no finding`);
  }
  for (const symbol of ['deadTyped', 'deadModuleHelper']) {
    const f = findings.find((x) => x.symbol === symbol);
    assert.ok(f, `${symbol} must have a finding`);
    assert.equal(f.grade, 'SAFE', `${symbol} must surface as SAFE, got ${f.grade}`);
  }
  assert.equal(findings.filter((f) => f.file.endsWith('.svelte')).length, 0,
    'no finding may name a .svelte file — not even the orphan component');
});
