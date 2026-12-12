'use strict';

/**
 * Batch 93: GitHub Actions workflow `run:` steps register the files
 * they execute as entry points.
 *
 * Measured before this batch (probe at
 * hidden_files/workflow-measure-2026-12-12/): 24 findings,
 * 20 SAFE / 4 REVIEW. A plain script run only from CI
 * (`npx tsx plain-live.ts`) graded file SAFE and its imported util
 * cascaded file+symbol SAFE; a working-directory script
 * (`packages/app/tool.ts`) graded file SAFE; path-shaped references
 * (`python ci/check.py`, `cd sub && node inner.js`,
 * `node $GITHUB_WORKSPACE/ci/ws.js`) only reached REVIEW through the
 * string-mention net. A `--fix` would delete a live CI script and
 * the util only it imports. Knip's GitHub Actions plugin parses
 * workflow run scripts and adds referenced files as entries.
 *
 * The reader (src/discover.js workflowEntries) parses only `run:`
 * values (inline, quoted, block scalars, dash-line), resolves tokens
 * as paths from the step's effective working directory (step, else
 * job defaults, else workflow defaults, else repo root; `cd` inside
 * the script moves it), and never by basename — so the same-named
 * controls (`tool.ts`, `other/tool.ts`) stay SAFE. A filename in a
 * step name, an env value, a `with:` input, a YAML or shell comment,
 * or an echo/printf segment registers nothing. Entry semantics are
 * the package.json-script ones: the file is kept and its imports are
 * live, but a dead export inside it still surfaces
 * (deadExportInLive).
 *
 * Fixture `fixtures/workflow-entries/`: the probe shapes plus
 * workflow/job defaults, `python -m`, an extensionless Node path, a
 * `--loader=` flag value, folded/quoted/dash-line run values, an
 * expression working-directory control, and a nested
 * `.github/workflows` control (GitHub only reads the repo root).
 * Exact set: 21 findings, 20 SAFE / 1 REVIEW / 0 KEEP. Probe after:
 * 24 -> 17 findings, SAFE 20 -> 16, REVIEW 4 -> 1.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const { workflowEntries, parseWorkflowSteps } = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'workflow-entries');

function bySymbol(findings, file, symbol, grade) {
  return findings.find((f) => f.file === file && f.symbol === symbol && (!grade || f.grade === grade));
}

function byFile(findings, file, grade) {
  return findings.find((f) => f.file === file && f.category === 'file' && !f.symbol && (!grade || f.grade === grade));
}

test('workflow-entries: run-step files are entries, controls stay SAFE (batch 93)', () => {
  const { findings } = scan(FIXTURE);
  assert.equal(findings.length, 21, `exactly 21 findings, got: ${JSON.stringify(findings.map((f) => `${f.grade} ${f.file}::${f.symbol || '(file)'}`))}`);
  const byGrade = {};
  for (const f of findings) byGrade[f.grade] = (byGrade[f.grade] || 0) + 1;
  assert.deepEqual(byGrade, { SAFE: 20, REVIEW: 1 }, '20 SAFE / 1 REVIEW / 0 KEEP');

  // Every live CI-executed file, and the modules only they import,
  // produce no finding at all.
  assert.equal(byFile(findings, 'plain-live.ts'), undefined, 'plain-live.ts: no file finding');
  for (const file of [
    'plain-util.ts',
    'ci/check.py', 'ci/helper.py', 'ci/ws.js', 'ci/mod.py',
    'ci/extless.js', 'ci/flag-loader.js', 'ci/folded.js',
    'ci/quoted.js', 'ci/dash.js', 'ci/after-echo.js', 'ci/back.js',
    'packages/app/tool.ts', 'defaults-app/wf-tool.ts',
    'job-app/job-tool.ts', 'sub/inner.js',
  ]) {
    assert.equal(findings.find((f) => f.file === file), undefined, `${file}: no finding (live CI entry)`);
  }

  // Entry is not a blanket keep: a dead export inside a live CI
  // script still surfaces SAFE.
  assert.ok(bySymbol(findings, 'plain-live.ts', 'deadExportInLive', 'SAFE'),
    'deadExportInLive: SAFE inside a live entry file');

  // Precision controls: named only in a comment / echo / env / with /
  // step name, same-named files the working directory does not point
  // at, an expression working directory, a nested workflow copy, and
  // a planted dead module — all surface, file and symbol.
  for (const [file, symbol] of [
    ['comment-only.ts', 'commentonly'],
    ['env-only.ts', 'envonly'],
    ['with-only.ts', 'withonly'],
    ['name-only.ts', 'nameonly'],
    ['tool.ts', 'rootTool'],
    ['other/tool.ts', 'otherTool'],
    ['expr-tool.ts', 'exprTool'],
    ['nested-live.ts', 'nestedLive'],
    ['dead.ts', 'dead'],
  ]) {
    assert.ok(byFile(findings, file, 'SAFE'), `${file}: file SAFE`);
    assert.ok(bySymbol(findings, file, symbol, 'SAFE'), `${file}: ${symbol} SAFE`);
  }
  // The echo control's file reads REVIEW through the string-mention
  // net (the echo names it by path shape in the block scalar); its
  // symbol is SAFE — the echo registered no entry.
  assert.ok(byFile(findings, 'echo-only.ts', 'REVIEW'), 'echo-only.ts: file REVIEW (string mention only)');
  assert.ok(bySymbol(findings, 'echo-only.ts', 'echoonly', 'SAFE'), 'echo-only.ts: symbol SAFE');
});

test('workflow-entries: parser reads defaults, block scalars and step key order (batch 93)', () => {
  const text = fs.readFileSync(path.join(FIXTURE, '.github', 'workflows', 'extra.yaml'), 'utf8');
  const { steps, workflowWd } = parseWorkflowSteps(text);
  assert.equal(workflowWd, 'defaults-app', 'workflow defaults working directory');
  const runs = steps.map((s) => s.run);
  assert.ok(runs.includes('node wf-tool.ts'), 'dash-line run read');
  assert.ok(runs.includes('node job-tool.ts'), 'job-default run read');
  assert.ok(runs.some((r) => r.includes('node ci/after-echo.js')), 'block scalar run read');
  const jobStep = steps.find((s) => s.run === 'node job-tool.ts');
  assert.equal(jobStep.jobWd, 'job-app', 'job defaults working directory');
  const exprStep = steps.find((s) => s.run === 'node expr-tool.ts');
  assert.equal(exprStep.wd, '${{ matrix.dir }}', 'expression working directory read verbatim');

  // The entry set resolves each token from its working directory:
  // the app tool is in, the same-named root/other copies are out.
  const ci = fs.readFileSync(path.join(FIXTURE, '.github', 'workflows', 'ci.yml'), 'utf8');
  const entries = [...workflowEntries(FIXTURE, ci)].map((p) => path.relative(FIXTURE, p).split(path.sep).join('/'));
  assert.deepEqual(entries.sort(), [
    'ci/check.py', 'ci/ws.js', 'packages/app/tool.ts', 'plain-live.ts', 'sub/inner.js',
  ], 'ci.yml entries resolve by path from the effective working directory');
});
