'use strict';

/**
 * Batch 97: GitHub Actions `action.yml` files register the files
 * they execute as entry points.
 *
 * Measured before this batch (probe at
 * hidden_files/composite-action-measure-2026-12-13/): 35 findings,
 * 31 SAFE / 4 REVIEW, 12 SAFEs false. A composite action's plain
 * script (`node plain-live.js`) graded file SAFE and its imported
 * util cascaded file+symbol SAFE; its bundled script
 * (`node ${{ github.action_path }}/bundled/composite-live.js`)
 * and util, a local action's bundled script, working-directory
 * scripts, and the workspace `helper.js` a local action runs all
 * graded file SAFE, while path-shaped references
 * (`$GITHUB_ACTION_PATH/bundled/check.py`, a JavaScript action's
 * `pre` / `main` / `post`) only reached REVIEW through the
 * string-mention net. A `--fix` would delete live action scripts.
 *
 * The reader (src/discover.js actionEntries) counts only a real
 * action metadata file: a top-level `runs:` block whose `using:`
 * is `composite` or a Node runtime. Composite steps run in the
 * caller workspace — no `working-directory:` means the scan root,
 * a relative one resolves from the scan root, and only one built
 * from `github.action_path` reaches the action directory — so
 * the `helper.js` beside a local action.yml stays SAFE under a
 * bare `node helper.js` while the workspace copy is kept.
 * `github.action_path` / `$GITHUB_ACTION_PATH` tokens inside a
 * run script resolve from the action directory; the shared shell
 * scan applies, so a filename in an input default, a step name,
 * an env value, a `with:` input or an echo segment registers
 * nothing. A JavaScript action's `main:` / `pre:` / `post:`
 * resolve relative to the action directory. A Docker action
 * registers nothing (its entrypoint is a container path), and
 * neither does an `action.yml` with no `runs:` block. Entry
 * semantics are the package.json-script ones: the file is kept
 * and its imports are live, but a dead export inside it still
 * surfaces (deadExportInLive, innerLive).
 *
 * Fixture `fixtures/action-entries/`: the probe shapes plus a
 * dash-line run, a `cd $GITHUB_ACTION_PATH/...` step, an
 * expression working-directory control, and a quoted
 * `using: 'node20'`. Exact set: 22 findings, 22 SAFE. Probe
 * after: 35 -> 20 findings, SAFE 31 -> 20, REVIEW 4 -> 0.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const { actionEntries, parseAction } = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'action-entries');

function bySymbol(findings, file, symbol, grade) {
  return findings.find((f) => f.file === file && f.symbol === symbol && (!grade || f.grade === grade));
}

function byFile(findings, file, grade) {
  return findings.find((f) => f.file === file && f.category === 'file' && !f.symbol && (!grade || f.grade === grade));
}

test('action-entries: action-executed files are entries, controls stay SAFE (batch 97)', () => {
  const { findings } = scan(FIXTURE);
  assert.equal(findings.length, 22, `exactly 22 findings, got: ${JSON.stringify(findings.map((f) => `${f.grade} ${f.file}::${f.symbol || '(file)'}`))}`);
  assert.ok(findings.every((f) => f.grade === 'SAFE'), '22 SAFE / 0 REVIEW / 0 KEEP');

  // Every live action-executed file, and the modules only they
  // import, produce no file finding.
  for (const file of [
    'plain-live.js', 'plain-util.js', 'helper.js', 'dash.js',
    'after-echo.js',
    'bundled/composite-live.js', 'bundled/comp-util.js',
    'bundled/check.py', 'bundled/cd-live.js',
    'libexec/inner.js', 'libexec/ws-inner.js',
    '.github/actions/local/bundled/local-live.js',
    '.github/actions/js-action/lib/pre.js',
    '.github/actions/js-action/lib/run.js',
    '.github/actions/js-action/lib/post.js',
    '.github/actions/js-action/lib/main-util.js',
  ]) {
    assert.equal(byFile(findings, file), undefined, `${file}: no file finding (live action entry)`);
  }

  // Entry is not a blanket keep: a dead export inside a live
  // action script still surfaces SAFE.
  assert.ok(bySymbol(findings, 'plain-live.js', 'deadExportInLive', 'SAFE'),
    'deadExportInLive: SAFE inside a live entry file');
  assert.ok(bySymbol(findings, 'libexec/inner.js', 'innerLive', 'SAFE'),
    'innerLive: SAFE inside a live entry file');

  // Precision controls: named only in an input default / step
  // name / env / with / echo, the helper beside a local
  // action.yml (a bare relative path runs the workspace copy),
  // an expression working directory, a Docker entrypoint, an
  // action.yml with no runs: block, and a planted dead module —
  // all surface, file and symbol.
  for (const [file, symbol] of [
    ['input-only.js', 'inputonly'],
    ['name-only.js', 'nameonly'],
    ['env-only.js', 'envonly'],
    ['echo-only.js', 'echoonly'],
    ['with-only.js', 'withonly'],
    ['.github/actions/local/helper.js', 'helperBesideAction'],
    ['expr-tool.js', 'exprTool'],
    ['docker/entrypoint.js', 'dockerEntry'],
    ['other/not-live.js', 'notLive'],
    ['dead.js', 'dead'],
  ]) {
    assert.ok(byFile(findings, file, 'SAFE'), `${file}: file SAFE`);
    assert.ok(bySymbol(findings, file, symbol, 'SAFE'), `${file}: ${symbol} SAFE`);
  }
});

test('action-entries: parser reads runs, steps and JavaScript entrypoints (batch 97)', () => {
  const composite = parseAction(fs.readFileSync(path.join(FIXTURE, 'action.yml'), 'utf8'));
  assert.equal(composite.using, 'composite', 'composite using read');
  const runs = composite.steps.map((s) => s.run);
  assert.ok(runs.includes('node plain-live.js'), 'inline run read');
  assert.ok(runs.includes('node dash.js'), 'dash-line run read');
  assert.ok(runs.some((r) => r.includes('echo echo-only.js')), 'block scalar run read');
  const wdStep = composite.steps.find((s) => s.run === 'node inner.js');
  assert.equal(wdStep.wd, '${{ github.action_path }}/libexec', 'action-path working directory read verbatim');
  const exprStep = composite.steps.find((s) => s.run === 'node expr-tool.js');
  assert.equal(exprStep.wd, '${{ matrix.dir }}', 'expression working directory read verbatim');

  const js = parseAction(fs.readFileSync(
    path.join(FIXTURE, '.github', 'actions', 'js-action', 'action.yml'), 'utf8'));
  assert.equal(js.using, 'node20', 'quoted using read');
  assert.equal(js.main, 'lib/run.js', 'main read');
  assert.equal(js.pre, 'lib/pre.js', 'pre read');
  assert.equal(js.post, 'lib/post.js', 'post read');

  // The local action's bare `node helper.js` resolves from the
  // workspace root, not beside its action.yml: the workspace
  // copy is in, the beside-action copy is out.
  const localDir = path.join(FIXTURE, '.github', 'actions', 'local');
  const entries = [...actionEntries(FIXTURE, localDir,
    fs.readFileSync(path.join(localDir, 'action.yaml'), 'utf8'))]
    .map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(entries.sort(), [
    '.github/actions/local/bundled/local-live.js', 'helper.js',
  ], 'local action entries resolve bundled paths from the action dir, bare paths from the workspace');

  // No runs: block, and a Docker action, register nothing.
  assert.equal(actionEntries(FIXTURE, path.join(FIXTURE, 'other'),
    fs.readFileSync(path.join(FIXTURE, 'other', 'action.yml'), 'utf8')).size, 0,
  'action.yml with no runs: registers nothing');
  assert.equal(actionEntries(FIXTURE, path.join(FIXTURE, 'docker'),
    fs.readFileSync(path.join(FIXTURE, 'docker', 'action.yml'), 'utf8')).size, 0,
  'Docker action registers nothing');
});
