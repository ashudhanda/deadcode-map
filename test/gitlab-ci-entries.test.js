'use strict';

/**
 * Batch 96: GitLab CI job scripts register the files they execute
 * as entry points.
 *
 * Measured before this batch (probe at
 * hidden_files/gitlab-ci-measure-2026-12-13/): 46 findings,
 * 20 SAFE / 26 REVIEW, 6 of the SAFEs false. A plain script run
 * only from CI (`node plain-live.js`) graded file SAFE and the
 * util only it imports cascaded file+symbol SAFE; the symbols of
 * scripts named only through a variable or a `default:`
 * before_script graded SAFE. Path-shaped references
 * (`python ci/check.py`) only reached REVIEW through the
 * string-mention net. A `--fix` would delete live CI scripts.
 *
 * The reader (src/discover.js gitlabCiEntries) reads only the
 * repo-root `.gitlab-ci.yml` / `.gitlab-ci.yaml`, follows
 * `include: - local:` files (list, glob and child-pipeline
 * `trigger: include:` forms), concatenates before_script with
 * script into one shell (a `cd` carries), runs after_script and
 * hooks in a separate shell from the root, applies `default:`
 * scripts to jobs that do not define their own, inherits hidden
 * templates only through `extends:` / `!reference` (an unused
 * template keeps nothing), reads YAML anchors on script lists,
 * and expands global/job variables (`$VAR`, `${VAR}`,
 * `${VAR:-default}`, `$CI_PROJECT_DIR` is the root) in script
 * lines. A filename in a comment, echo, rm, artifacts list or
 * unexpanded variable registers nothing. Entry semantics are the
 * package.json-script ones: the file is kept and its imports are
 * live, but a dead export inside it still surfaces.
 *
 * Fixture `fixtures/gitlab-ci-entries/`: the probe shapes plus
 * !reference, an unused hidden template, hooks, a cd carried from
 * before_script into script (and not into after_script), a job
 * variable overriding a global one, a mapped variable value, a
 * `${VAR:-default}` fallback, a flow-list script, local-list /
 * glob / child-pipeline includes, and a nested config copy that
 * registers nothing. Exact set: 52 findings, 31 SAFE / 21 REVIEW
 * / 0 KEEP. Probe after: 46 -> 29 findings, SAFE 20 -> 17.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const { gitlabCiEntries } = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'gitlab-ci-entries');

function bySymbol(findings, file, symbol, grade) {
  return findings.find((f) => f.file === file && f.symbol === symbol && (!grade || f.grade === grade));
}

function byFile(findings, file, grade) {
  return findings.find((f) => f.file === file && f.category === 'file' && !f.symbol && (!grade || f.grade === grade));
}

test('gitlab-ci-entries: job script files are entries, controls stay SAFE (batch 96)', () => {
  const { findings } = scan(FIXTURE);
  assert.equal(findings.length, 52, `exactly 52 findings, got: ${JSON.stringify(findings.map((f) => `${f.grade} ${f.file}::${f.symbol || '(file)'}`))}`);
  const byGrade = {};
  for (const f of findings) byGrade[f.grade] = (byGrade[f.grade] || 0) + 1;
  assert.deepEqual(byGrade, { SAFE: 31, REVIEW: 21 }, '31 SAFE / 21 REVIEW / 0 KEEP');

  // Every live CI-executed file produces no file finding, and the
  // module only plain-live.js imports produces no finding.
  for (const file of [
    'plain-live.js', 'ci/check.py', 'ci/mod.py', 'ci/var-check.js',
    'ci/job-var.js', 'ci/proj.js', 'sub/inner.js', 'ci/before.js',
    'ci/after.js', 'ci/default-before.js', 'ci/hidden.js',
    'ci/anchored.js', 'ci/string.js', 'ci/block.js', 'ci/included.js',
    'ci/ref-own.js', 'ci/extends-own.js', 'ci/hooks.js',
    'ci/hooks-main.js', 'sub/carried.js', 'after-root.js',
    'ci/override-job.js', 'ci/mapped.js', 'ci/fallback.js',
    'ci/flow.js', 'ci/extra.js', 'ci/glob.js', 'ci/child.js',
  ]) {
    assert.equal(byFile(findings, file), undefined, `${file}: no file finding (live CI entry)`);
  }
  assert.equal(findings.find((f) => f.file === 'plain-util.js'), undefined,
    'plain-util.js: no finding (imported by a live entry)');

  // Entry is not a blanket keep: a dead export inside a live
  // CI script still surfaces SAFE.
  assert.ok(bySymbol(findings, 'plain-live.js', 'deadExportInLive', 'SAFE'),
    'deadExportInLive: SAFE inside a live entry file');
  assert.ok(bySymbol(findings, 'ci/var-check.js', 'var_check', 'SAFE'),
    'var_check: dead export in a variable-named entry still surfaces');

  // Precision controls: named only in a comment / echo / rm /
  // artifacts list / unexpanded variable / unused hidden template,
  // the global variable a job value overrides, same-named files
  // the cd does not point at, the nested config's script, and a
  // planted dead module — all surface, file and symbol. (The echo
  // and nested files read REVIEW through the string-mention net;
  // their symbols still surface SAFE.)
  for (const [file, symbol] of [
    ['comment-only.js', 'commentonly'],
    ['echo-only.js', 'echoonly'],
    ['rm-only.js', 'rmonly'],
    ['artifact-only.js', 'artifactonly'],
    ['var-only.js', 'varonly'],
    ['unused-template.js', 'unusedtemplate'],
    ['override-global.js', 'overrideglobal'],
    ['carried.js', 'rootcarried'],
    ['sub/after-root.js', 'subafterroot'],
    ['other/inner.js', 'otherInner'],
    ['nested/nested-live.js', 'nestedlive'],
    ['dead.js', 'dead'],
  ]) {
    assert.ok(byFile(findings, file), `${file}: file finding (not an entry)`);
    assert.ok(bySymbol(findings, file, symbol, 'SAFE'), `${file}: ${symbol} SAFE`);
  }
});

test('gitlab-ci-entries: reader applies defaults, templates and variables precisely (batch 96)', () => {
  const entriesOf = (yaml) => [...gitlabCiEntries(FIXTURE, yaml)]
    .map((p) => path.relative(FIXTURE, p).split(path.sep).join('/')).sort();

  // The fixture config itself: exactly the live files, no controls.
  const fixtureYaml = fs.readFileSync(path.join(FIXTURE, '.gitlab-ci.yml'), 'utf8');
  assert.deepEqual(entriesOf(fixtureYaml), [
    'after-root.js', 'ci/__init__.py', 'ci/after.js', 'ci/anchored.js',
    'ci/before.js',
    'ci/block.js', 'ci/check.py', 'ci/child.js', 'ci/default-before.js',
    'ci/extends-own.js', 'ci/extra.js', 'ci/fallback.js', 'ci/flow.js',
    'ci/glob.js', 'ci/hidden.js', 'ci/hooks-main.js', 'ci/hooks.js',
    'ci/included.js', 'ci/job-var.js', 'ci/mapped.js', 'ci/mod.py',
    'ci/override-job.js', 'ci/proj.js', 'ci/ref-own.js', 'ci/string.js',
    'ci/var-check.js', 'plain-live.js', 'sub/carried.js', 'sub/inner.js',
  ], 'fixture entries: job scripts only, controls out');

  // A default after_script a job overrides registers nothing; the
  // same default applies to a job that defines none.
  assert.deepEqual(entriesOf([
    'default:',
    '  after_script:',
    '    - node ci/default-before.js',
    'job:',
    '  script: node plain-live.js',
    '  after_script:',
    '    - node ci/after.js',
    '',
  ].join('\n')), ['ci/after.js', 'plain-live.js'],
  'default after_script overridden by the job: not registered');
  assert.deepEqual(entriesOf([
    'default:',
    '  after_script:',
    '    - node ci/default-before.js',
    'job:',
    '  script: node plain-live.js',
    '',
  ].join('\n')), ['ci/default-before.js', 'plain-live.js'],
  'default after_script inherited by the job: registered');

  // An unused hidden template and a trigger-only job register
  // nothing; a deprecated global before_script acts as the default.
  assert.deepEqual(entriesOf([
    '.unused:',
    '  script:',
    '    - node unused-template.js',
    'trigger-job:',
    '  trigger:',
    '    strategy: depend',
    '',
  ].join('\n')), [], 'unused template + trigger job: nothing registered');
  assert.deepEqual(entriesOf([
    'before_script:',
    '  - node ci/before.js',
    'job:',
    '  script: node plain-live.js',
    '',
  ].join('\n')), ['ci/before.js', 'plain-live.js'],
  'global before_script: registered as the default');

  // An unknown variable (defined outside the repo) is skipped, not
  // guessed; a same-named file elsewhere is not kept by a bare token.
  assert.deepEqual(entriesOf([
    'job:',
    '  script:',
    '    - node $EXTERNAL_SCRIPT',
    '    - node inner.js',
    '',
  ].join('\n')), [], 'unknown variable + bare token with no root file: nothing registered');
});
