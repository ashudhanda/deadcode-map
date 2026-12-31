'use strict';

/**
 * Batch 119: Gatsby framework entries and MDX parsing. Gatsby
 * loads its root gatsby-* files, src/pages routes, src/api
 * Functions, src/html, createPage/createSlice component
 * templates and registered plugins' gatsby-* files by path,
 * never by in-repo imports. Measured before gating (probe at
 * hidden_files/gatsby-measure-2026-12-17/, 4 packages scanned
 * as separate roots): 119 findings, 109 SAFE — 25 live files
 * in the Gatsby package graded file SAFE (the four root
 * files, five pages including a File System Route and a
 * client-only [...] route, two Functions, two templates,
 * src/html, a theme shadow, five local-plugin files and five
 * cascades), the index page's IndexPage/Head/query exports
 * SAFE, and .mdx invisible (an MDX page's import created no
 * edge, so the component only it imports graded SAFE). After:
 * 77 findings, 34 SAFE, every remaining SAFE a control.
 *
 * The reader (src/discover.js gatsbyConfigPlugins /
 * gatsbyNodeComponentFiles) resolves precisely where Knip's
 * Gatsby plugin is blanket: templates only through
 * createPage/createSlice component: values (require.resolve,
 * path.resolve, path.join(__dirname, ...), string literals,
 * bound variables), plugins only through the exported
 * gatsby-config plugins array (name string to plugins/<name>
 * or a workspace package, { resolve }, require.resolve) —
 * Knip's blanket templates and plugin gatsby-node patterns hide
 * the unreferenced template and the unregistered plugin the
 * probe proved dead (Gatsby has no local-plugin
 * auto-detection). Page-creator path options add page
 * directories (ignore globs exclude), gatsby-plugin-mdx
 * makes .mdx page files pages, plugin Functions route under
 * src/api/<plugin-name>/, and theme shadows under
 * src/<theme-name>/ replace the theme's file — with the
 * theme source on disk the counterpart must exist and the
 * shadow keeps only the counterpart's export names; without
 * it every shadow export keeps (the documented over-keep).
 * The gate is per package: a gatsby/gatsby-cli dependency or
 * a gatsby-config.* file; a gatsby-node file alone is not a
 * signal. Registrations are exact config-entry files with a
 * kind, and frameworks/gatsby.json keeps only the exports
 * the framework resolves in that kind (Node/browser/SSR
 * APIs, page Head/getServerData/config, graphql-tagged page
 * queries whatever their name) — a dead export inside a live
 * entry file still surfaces, unlike the entryPatterns packs.
 *
 * .mdx files parse as code (src/parse-mdx.js): ESM imports
 * edge, JSX tags and {...} expressions are references, and
 * every imported name credits its target (the MDX module
 * scope is the JSX runtime's scope; MDXProvider component
 * maps resolve against it). An .mdx file itself never gets a
 * file finding — content rendered through GraphQL cannot be
 * proven dead from the import graph. Cache FORMAT_VERSION 18
 * (the .mdx parse and the graphqlTag definition flag).
 *
 * The fixture `fixtures/framework-gatsby-gate/` holds a full
 * site (four root files, pages incl. File System Route and
 * client-only shapes, Functions, templates via
 * require.resolve/path.resolve/path.join/createSlice, a
 * page-creator directory with an ignored draft, local
 * plugins by name and by require.resolve, a decoy-object
 * plugin control, an unregistered plugin control, plugin
 * Functions in and out of namespace, theme shadows with the
 * theme resolved through the workspace), a plain package
 * with the same shapes, a config-only package, a TypeScript
 * package, a theme site with its workspace theme, and an
 * MDX site, sharing one scan root. The web analyzer reads no
 * Gatsby config and parses no MDX — the CLI/web divergence
 * is pinned in test/web-batch15.test.js, not ported.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scan } = require('../src/index');
const { gatsbyConfigPlugins, gatsbyNodeComponentFiles, gatsbyExportNames } = require('../src/discover');
const { loadFrameworks, packApplies } = require('../src/rules/frameworks');
const { parseMdx } = require('../src/parse-mdx');

const ROOT = path.join(__dirname, '..');
const PACKS = loadFrameworks(path.join(ROOT, 'frameworks'));
const GATSBY_PACK = PACKS.find((p) => p._file === 'gatsby.json');
assert.ok(GATSBY_PACK, 'gatsby.json pack must load');

function mkRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-b119-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return dir;
}

function key(f) {
  return `${f.grade}|${f.category}|${f.file}|${f.symbol || ''}`;
}

function keysOf(result) {
  return new Set(result.findings.map(key));
}

// --- Unit: packApplies for gatsby.json --------------------------------

test('batch119: gatsby.json applies on a gatsby dependency or a gatsby-config file', () => {
  const noSignal = { deps: new Set(), keywords: new Set(), configFiles: new Set() };
  assert.equal(packApplies(GATSBY_PACK, noSignal), false);
  assert.equal(packApplies(GATSBY_PACK, { deps: new Set(['gatsby']), keywords: new Set(), configFiles: new Set() }), true);
  assert.equal(packApplies(GATSBY_PACK, { deps: new Set(['gatsby-cli']), keywords: new Set(), configFiles: new Set() }), true,
    'the CLI dependency identifies a site before its config is read');
  assert.equal(packApplies(GATSBY_PACK, { deps: new Set(), keywords: new Set(), configFiles: new Set(['gatsby-config.ts']) }), true,
    'a gatsby-config file alone identifies the package (the config-only control)');
  assert.equal(packApplies(GATSBY_PACK, { deps: new Set(), keywords: new Set(), configFiles: new Set(['gatsby-node.js']) }), false,
    'a gatsby-node file alone is not a Gatsby signal — the plain package keeps its shapes');
  assert.equal(packApplies(GATSBY_PACK, { deps: new Set(['react']), keywords: new Set(), configFiles: new Set() }), false,
    'react alone is not Gatsby — a plain React package must not inherit the gate');
});

// --- Unit: the config readers ------------------------------------------

test('batch119: gatsbyConfigPlugins reads only the exported config plugins array', () => {
  const dir = mkRepo({});
  const plugins = gatsbyConfigPlugins(`
    const decoy = { plugins: ['decoy-plugin'] };
    // plugins: ['comment-plugin']
    module.exports = {
      plugins: [
        'gatsby-plugin-local',
        { resolve: 'gatsby-source-filesystem', options: { path: \`\${__dirname}/src/pages\` } },
        { resolve: require.resolve('./plugins/extra'), options: {} },
        { resolve: './plugins/by-path' },
      ],
    };
  `, dir);
  assert.deepEqual(plugins.map((p) => p.resolve), [
    { form: 'name', value: 'gatsby-plugin-local' },
    { form: 'name', value: 'gatsby-source-filesystem' },
    { form: 'requireResolve', value: './plugins/extra' },
    { form: 'path', value: './plugins/by-path' },
  ], 'the decoy object and the comment register nothing');
  assert.ok(plugins[1].options && plugins[1].options.has('path'), 'options entries are read');
  assert.deepEqual(gatsbyConfigPlugins('module.exports = () => ({ plugins: ["x"] });', dir), [],
    'a function-form config is not read — the recorded limit');
  assert.deepEqual(gatsbyConfigPlugins('export default { plugins: [] };', dir), []);
  const tsPlugins = gatsbyConfigPlugins(`
    const config = { plugins: ['gatsby-theme-blog'] };
    export default config;
  `, dir);
  assert.deepEqual(tsPlugins.map((p) => p.resolve), [{ form: 'name', value: 'gatsby-theme-blog' }],
    'an identifier-bound default export is read');
});

test('batch119: gatsbyNodeComponentFiles resolves createPage/createSlice components precisely', () => {
  const dir = mkRepo({
    'src/templates/a.js': 'export default function A() { return null; }\n',
    'src/templates/b.js': 'export default function B() { return null; }\n',
    'src/templates/c.js': 'export default function C() { return null; }\n',
    'src/components/slice.js': 'export default function S() { return null; }\n',
    'src/templates/unused.js': 'export default function U() { return null; }\n',
    'src/templates/commented.js': 'export default function X() { return null; }\n',
  });
  const files = gatsbyNodeComponentFiles(`
    const path = require('path');
    const Slice = path.resolve('src/components/slice.js');
    exports.createPages = async ({ actions }) => {
      actions.createPage({ path: '/a', component: require.resolve('./src/templates/a.js'), context: {} });
      actions.createPage({ path: '/b', component: path.resolve('src/templates/b') });
      actions.createPage({ path: '/c', component: path.join(__dirname, 'src', 'templates', 'c.js') });
      actions.createSlice({ id: 's', component: Slice });
      // actions.createPage({ path: '/x', component: require.resolve('./src/templates/commented.js') });
      const notAPage = { component: require.resolve('./src/templates/unused.js') };
    };
  `, dir, dir, null);
  assert.deepEqual(files.sort(), [
    path.join(dir, 'src/components/slice.js'),
    path.join(dir, 'src/templates/a.js'),
    path.join(dir, 'src/templates/b.js'),
    path.join(dir, 'src/templates/c.js'),
  ], 'require.resolve, path.resolve with extension completion, path.join(__dirname) and a bound variable resolve; the comment and the non-createPage object register nothing');
});

test('batch119: gatsbyExportNames reads ESM and CJS export names', () => {
  const names = gatsbyExportNames(`
    export const Bio = () => null;
    export function helper() {}
    export { local as Renamed };
    export default function Page() {}
    // export const commented = 1;
  `);
  assert.deepEqual([...names].sort(), ['Bio', 'Renamed', 'default', 'helper']);
  const cjs = gatsbyExportNames('exports.sourceNodes = () => {};\nmodule.exports = {};\n');
  assert.deepEqual([...cjs].sort(), ['default', 'sourceNodes']);
});

test('batch119: parseMdx edges imports and credits imported names', () => {
  const parsed = parseMdx('post.mdx', [
    "import { Widget } from '../components/widget';",
    "import Plain from '../components/plain';",
    '',
    '# Post',
    '',
    '<Widget />',
    '',
    '```js',
    "import { Fenced } from './fenced';",
    '```',
    '',
    'Prose mentions Plain and Widget by name.',
    '',
  ].join('\n'));
  assert.equal(parsed.isMdxFile, true);
  assert.deepEqual(parsed.definitions, [], 'an MDX file contributes no symbol findings of its own');
  const sources = parsed.imports.map((i) => i.source);
  assert.deepEqual(sources.sort(), ['../components/plain', '../components/widget'],
    'the fenced import is documentation, not an edge');
  assert.ok(parsed.references.has('Widget'), 'the JSX tag credits the import');
  assert.ok(parsed.references.has('Plain'),
    'an imported name credits its target even when the prose never renders it (MDXProvider scope)');
  assert.ok(!parsed.references.has('Fenced'), 'fenced code credits nothing');
});

// --- Fixture scan -------------------------------------------------------

const EXPECTED_SAFE = new Set([
  'SAFE|file|config-only/src/plain-dead.js|',
  'SAFE|file|mdx-site/src/components/dead-mdx-comp.js|',
  'SAFE|file|plain/gatsby-browser.js|',
  'SAFE|file|plain/gatsby-node.js|',
  'SAFE|file|plain/src/api/hello.js|',
  'SAFE|file|plain/src/html.js|',
  'SAFE|file|plain/src/plain-dead.js|',
  'SAFE|file|plain/src/templates/tpl.js|',
  'SAFE|file|site/lib/plain-dead.js|',
  'SAFE|file|site/plugins/decoy-plugin/gatsby-node.js|',
  'SAFE|file|site/plugins/gatsby-plugin-local/dead-plugin-file.js|',
  'SAFE|file|site/plugins/gatsby-plugin-local/src/api/other/outside.js|',
  'SAFE|file|site/plugins/unused-plugin/gatsby-node.js|',
  'SAFE|file|site/src/admin-pages/drafts/draft.js|',
  'SAFE|file|site/src/components/dead-component.js|',
  'SAFE|file|site/src/gatsby-theme-blog/components/shadow-dead-helper.js|',
  'SAFE|file|site/src/templates/comment-template.js|',
  'SAFE|file|site/src/templates/unused-template.js|',
  'SAFE|file|theme-site/src/dead-site.js|',
  'SAFE|file|theme-site/src/gatsby-theme-blog/components/typo.js|',
  'SAFE|file|themes/gatsby-theme-blog/src/components/header.js|',
  'SAFE|file|ts/src/plain-dead.ts|',
  'SAFE|function|config-only/src/plain-dead.js|plainDeadC',
  'SAFE|function|mdx-site/src/components/dead-mdx-comp.js|DeadMdxComp',
  'SAFE|function|mdx-site/src/components/dead-mdx-comp.js|deadMdxHelper',
  'SAFE|function|plain/gatsby-browser.js|wrapRootElement',
  'SAFE|function|plain/src/api/hello.js|plainHandler',
  'SAFE|function|plain/src/html.js|PlainHtml',
  'SAFE|function|plain/src/pages/index.js|Head',
  'SAFE|function|plain/src/pages/index.js|PlainIndex',
  'SAFE|function|plain/src/plain-dead.js|plainDeadB',
  'SAFE|function|plain/src/templates/tpl.js|PlainTpl',
  'SAFE|variable|site/gatsby-config.js|decoy',
  'SAFE|function|site/gatsby-browser.js|deadBrowserExport',
  'SAFE|function|site/gatsby-ssr.js|deadSsrExport',
  'SAFE|function|site/lib/browser-helper.js|deadBrowserHelper',
  'SAFE|function|site/lib/plain-dead.js|plainDead',
  'SAFE|function|site/src/admin-pages/drafts/draft.js|DraftPage',
  'SAFE|function|site/src/api/hello.js|deadApiExport',
  'SAFE|function|site/src/components/dead-component.js|DeadComponent',
  'SAFE|function|site/src/components/seo.js|deadSeoExport',
  'SAFE|function|site/src/gatsby-theme-blog/components/bio.js|deadBioExport',
  'SAFE|function|site/src/gatsby-theme-blog/components/shadow-dead-helper.js|shadowDeadHelper',
  'SAFE|function|site/src/html.js|deadHtmlExport',
  'SAFE|function|site/src/pages/index.js|deadPageExport',
  'SAFE|function|site/src/templates/blog-post.js|deadTemplateExport',
  'SAFE|function|site/src/templates/comment-template.js|CommentTemplate',
  'SAFE|function|site/src/templates/unused-template.js|UnusedTemplate',
  'SAFE|function|theme-site/src/dead-site.js|deadSite',
  'SAFE|function|theme-site/src/gatsby-theme-blog/components/bio.js|deadBioExport',
  'SAFE|function|theme-site/src/gatsby-theme-blog/components/typo.js|Typo',
  'SAFE|function|themes/gatsby-theme-blog/src/components/bio.js|Bio',
  'SAFE|function|themes/gatsby-theme-blog/src/components/bio.js|themeBioHelper',
  'SAFE|function|themes/gatsby-theme-blog/src/components/header.js|Header',
  'SAFE|function|ts/gatsby-node.ts|deadTsNodeExport',
  'SAFE|function|ts/src/plain-dead.ts|plainDeadD',
]);

const EXPECTED_KEEP = new Set([
  'KEEP|function|config-only/gatsby-browser.js|wrapRootElement',
  'KEEP|function|config-only/src/api/hello.js|cfgHandler',
  'KEEP|function|config-only/src/pages/index.js|CfgIndex',
  'KEEP|function|site/gatsby-browser.js|onRouteUpdate',
  'KEEP|function|site/gatsby-browser.js|wrapRootElement',
  'KEEP|function|site/gatsby-ssr.js|onRenderBody',
  'KEEP|function|site/gatsby-ssr.js|wrapRootElement',
  'KEEP|function|site/plugins/extra-plugin/gatsby-browser.js|onClientEntry',
  'KEEP|function|site/plugins/gatsby-plugin-local/gatsby-browser.js|wrapPageElement',
  'KEEP|function|site/plugins/gatsby-plugin-local/gatsby-ssr.js|onRenderBody',
  'KEEP|function|site/plugins/gatsby-plugin-local/src/api/gatsby-plugin-local/fn.js|pluginFn',
  'KEEP|function|site/src/admin-pages/dashboard.js|DashboardPage',
  'KEEP|function|site/src/api/hello.js|handler',
  'KEEP|function|site/src/api/hello.test.js|helloTestMarker',
  'KEEP|function|site/src/api/users/[id].js|userHandler',
  'KEEP|function|site/src/components/slice-header.js|SliceHeader',
  'KEEP|function|site/src/gatsby-theme-blog/components/bio.js|Bio',
  'KEEP|function|site/src/html.js|HTML',
  'KEEP|function|site/src/pages/404.js|NotFoundPage',
  'KEEP|function|site/src/pages/about.tsx|AboutPage',
  'KEEP|function|site/src/pages/about.tsx|Head',
  'KEEP|function|site/src/pages/app/[...].js|ClientRoute',
  'KEEP|function|site/src/pages/blog/{MarkdownRemark.frontmatter__slug}.js|BlogPostRoute',
  'KEEP|function|site/src/pages/index.js|Head',
  'KEEP|function|site/src/pages/index.js|IndexPage',
  'KEEP|function|site/src/pages/ssr-page.js|SsrPage',
  'KEEP|function|site/src/pages/ssr-page.js|config',
  'KEEP|function|site/src/pages/ssr-page.js|getServerData',
  'KEEP|function|site/src/templates/blog-post.js|BlogPost',
  'KEEP|function|site/src/templates/blog-post.js|Head',
  'KEEP|function|site/src/templates/join-page.js|JoinPage',
  'KEEP|function|site/src/templates/tag-page.js|TagPage',
  'KEEP|function|theme-site/src/gatsby-theme-blog/components/bio.js|Bio',
  'KEEP|function|theme-site/src/pages/index.js|ThemeSiteIndex',
  'KEEP|function|themes/gatsby-theme-blog/src/pages/theme-page.js|ThemePage',
  'KEEP|function|ts/gatsby-browser.tsx|wrapRootElement',
  'KEEP|function|ts/gatsby-node.ts|createPages',
  'KEEP|function|ts/gatsby-ssr.tsx|onRenderBody',
  'KEEP|function|ts/src/api/ts-fn.ts|tsHandler',
  'KEEP|function|ts/src/html.tsx|TsHtml',
  'KEEP|function|ts/src/pages/index.tsx|Head',
  'KEEP|function|ts/src/pages/index.tsx|TsIndex',
  'KEEP|variable|site/src/api/hello.js|config',
  'KEEP|variable|site/src/pages/blog/{MarkdownRemark.frontmatter__slug}.js|query',
  'KEEP|variable|site/src/pages/index.js|query',
  'KEEP|variable|site/src/templates/blog-post.js|query',
  'KEEP|variable|ts/src/pages/index.tsx|query',
]);

test('batch119: the Gatsby gate fixture grades exactly', () => {
  const result = scan(path.join(ROOT, 'fixtures', 'framework-gatsby-gate'), {});
  const keys = keysOf(result);
  assert.equal(result.findings.length, 104, 'exactly 104 findings');
  assert.deepEqual(new Set([...keys].filter((k) => k.startsWith('SAFE|'))), EXPECTED_SAFE,
    'the SAFE set is exactly the planted dead code, the dead exports inside live entry files, and the gated controls');
  assert.deepEqual(new Set([...keys].filter((k) => k.startsWith('KEEP|'))), EXPECTED_KEEP,
    'every framework-resolved export grades KEEP and no other symbol does');
  // The decoy object in gatsby-config.js is module-private, so
  // the 'decoy' strings elsewhere cannot reference it: it grades
  // SAFE with the planted dead code above, not REVIEW.
  assert.deepEqual(new Set([...keys].filter((k) => k.startsWith('REVIEW|'))), new Set([
    'REVIEW|function|site/plugins/gatsby-plugin-local/src/api/other/outside.js|outsideFn',
  ]), 'only the string-net REVIEW remains');
  // Live files with no finding at all: the registered entry
  // files, the cascades they rescue, and the MDX-imported
  // components.
  for (const absent of [
    'site/gatsby-config.js', 'site/gatsby-node.js', 'site/config-helper.js',
    'site/lib/node-helper.js', 'site/lib/browser-helper.js',
    'site/plugins/gatsby-plugin-local/gatsby-node.js',
    'site/plugins/gatsby-plugin-local/lib/plugin-helper.js',
    'site/plugins/extra-plugin/gatsby-node.js',
    'site/src/components/header.js', 'site/src/components/seo.js',
    'site/src/components/mdx-only.js', 'site/src/pages/mdx-page.mdx',
    'site/src/pages/dead-mdx-page.mdx',
    'themes/gatsby-theme-blog/src/components/bio.js',
    'mdx-site/src/components/widget.js', 'mdx-site/src/components/plain-only.js',
    'mdx-site/src/components/note-only.js', 'mdx-site/src/pages/post.mdx',
    'mdx-site/src/pages/plain.mdx', 'mdx-site/content/note.mdx',
    'mdx-site/src/pages/dead-page.mdx',
  ]) {
    assert.equal(result.findings.find((f) => f.file === absent && f.category === 'file'), undefined,
      `${absent}: live entry or entry-reached file, no file finding`);
  }
  for (const [file, symbol] of [
    ['site/src/components/mdx-only.js', 'MdxOnly'],
    ['mdx-site/src/components/widget.js', 'Widget'],
    ['mdx-site/src/components/plain-only.js', 'PlainOnly'],
    ['mdx-site/src/components/note-only.js', 'NoteOnly'],
    ['site/lib/browser-helper.js', 'browserHelper'],
    ['site/src/components/header.js', 'Header'],
    ['site/src/components/seo.js', 'Seo'],
  ]) {
    assert.equal(result.findings.find((f) => f.file === file && f.symbol === symbol), undefined,
      `${file} ${symbol}: live through the entry/MDX graph, no finding`);
  }
  assert.equal(result.findings.find((f) => f.file.endsWith('.mdx')), undefined,
    'no finding names an .mdx file — content cannot be proven dead from the import graph');
});

test('batch119: the plain package shapes surface SAFE when scanned alone', () => {
  const result = scan(path.join(ROOT, 'fixtures', 'framework-gatsby-gate', 'plain'), {});
  const keys = keysOf(result);
  assert.deepEqual(keys, new Set([
    'REVIEW|dependency|package.json|react',
    'SAFE|file|gatsby-browser.js|',
    'SAFE|file|gatsby-node.js|',
    'SAFE|file|src/api/hello.js|',
    'SAFE|file|src/html.js|',
    'SAFE|file|src/plain-dead.js|',
    'SAFE|file|src/templates/tpl.js|',
    'SAFE|function|gatsby-browser.js|wrapRootElement',
    'SAFE|function|src/api/hello.js|plainHandler',
    'SAFE|function|src/html.js|PlainHtml',
    'SAFE|function|src/pages/index.js|Head',
    'SAFE|function|src/pages/index.js|PlainIndex',
    'SAFE|function|src/plain-dead.js|plainDeadB',
    'SAFE|function|src/templates/tpl.js|PlainTpl',
  ]), 'without a Gatsby signal the same shapes are ordinary dead code, and react is not credited');
});
