'use strict';

/**
 * Batch 106: the other CI systems register the files they execute
 * as entry points — CircleCI, Azure Pipelines, Bitbucket
 * Pipelines, Travis CI and AppVeyor. GitHub Actions (batch 93),
 * GitLab CI (96) and composite actions (97) already did; these
 * five did not, and the walk did not even descend into .circleci.
 *
 * Measured before this batch (probe at
 * hidden_files/ci-measure-2026-12-14/, each package scanned as
 * its own root): 140 findings, 70 SAFE, 54 of them live files —
 * the CI-executed scripts and the utils only they import, in all
 * five systems. A `--fix` would delete live CI scripts. After:
 * 59 findings, SAFE 70 -> 16 (exactly the controls).
 *
 * The readers (src/discover.js circleCiEntries,
 * azurePipelinesEntries, bitbucketPipelinesEntries, travisEntries,
 * appveyorEntries) share the compose YAML node parser (anchors
 * and aliases included) and run only command values through the
 * shared shell scan: a filename in a step name, an env/variables
 * value, a comment or an echo segment registers nothing, and
 * tokens resolve as paths from the step's working directory,
 * never by basename search. CircleCI / Bitbucket / Travis /
 * AppVeyor configs count only at the repo root (the only place
 * those systems read them); azure-pipelines.yml counts anywhere
 * (Azure lets a pipeline point at any path). A CircleCI reusable
 * command registers only when invoked, a Bitbucket definitions
 * anchor only through its alias, an Azure template only when it
 * is a local file — the unused/external controls stay SAFE.
 *
 * Fixture `fixtures/ci-entries/`: one package per system, each
 * scanned as its own root (the configs are root-anchored) — the
 * probe shapes plus an unused CircleCI command, a checkout-dir
 * (`~/repo`) job, an expression working-directory and orb-step
 * control, Azure variables/external-template controls and a
 * PythonScript task, an unused Bitbucket definition, a pipe
 * control, branch pipeline and after-script, Travis matrix
 * include + notifications control, and an AppVeyor `for:` matrix
 * override + notifications control. Exact sets: circle 21
 * (7 SAFE / 14 REVIEW), azure 19 (6 / 13), bitbucket 14 (4 / 10),
 * travis 15 (4 / 11), appveyor 14 (4 / 10). The web analyzer
 * reads none of these configs (pinned in test/web-batch15.test.js,
 * not ported — web work is deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const {
  circleCiEntries, azurePipelinesEntries, bitbucketPipelinesEntries,
  travisEntries, appveyorEntries,
} = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'ci-entries');

function byFile(findings, file, grade) {
  return findings.find((f) => f.file === file && f.category === 'file' && !f.symbol && (!grade || f.grade === grade));
}

const PACKAGES = {
  circle: {
    total: 21, grades: { SAFE: 7, REVIEW: 14 },
    live: ['plain-tool.js', 'block-tool.js', 'reusable-tool.js', 'anchored-tool.js',
      'when-tool.js', 'sub/sub-tool.js', 'wd-tool.js'],
    controls: ['echo-tool.js', 'env-tool.js', 'expr-tool.js', 'orb-tool.js',
      'plain-dead.js', 'sub-tool.js', 'unused-tool.js'],
  },
  azure: {
    total: 19, grades: { SAFE: 6, REVIEW: 13 },
    live: ['plain-tool.js', 'block-tool.js', 'pwsh-tool.js', 'sub/sub-tool.js',
      'task-tool.js', 'template-tool.js', 'py-tool.py'],
    controls: ['echo-tool.js', 'env-tool.js', 'ext-tool.js', 'plain-dead.js',
      'sub-tool.js', 'var-tool.js'],
  },
  bitbucket: {
    total: 14, grades: { SAFE: 4, REVIEW: 10 },
    live: ['plain-tool.js', 'parallel-tool.js', 'stage-tool.js', 'anchored-tool.js',
      'after-tool.js', 'branch-tool.js'],
    controls: ['echo-tool.js', 'pipe-tool.js', 'plain-dead.js', 'unused-tool.js'],
  },
  travis: {
    total: 15, grades: { SAFE: 4, REVIEW: 11 },
    live: ['install-tool.js', 'before-tool.js', 'plain-tool.js', 'after-tool.js',
      'job-tool.js', 'matrix-tool.js', 'deploy-tool.js'],
    controls: ['echo-tool.js', 'env-tool.js', 'notify-tool.js', 'plain-dead.js'],
  },
  appveyor: {
    total: 14, grades: { SAFE: 4, REVIEW: 10 },
    live: ['install-tool.js', 'sh-tool.js', 'plain-tool.js', 'test-tool.js',
      'success-tool.js', 'for-tool.js'],
    controls: ['echo-tool.js', 'env-tool.js', 'notify-tool.js', 'plain-dead.js'],
  },
};

test('ci-entries: CI-executed scripts are entries, controls stay SAFE (batch 106)', () => {
  for (const [pkg, expected] of Object.entries(PACKAGES)) {
    const { findings } = scan(path.join(FIXTURE, pkg));
    assert.equal(findings.length, expected.total,
      `${pkg}: exactly ${expected.total} findings, got: ${JSON.stringify(findings.map((f) => `${f.grade} ${f.file}::${f.symbol || '(file)'}`))}`);
    const byGrade = {};
    for (const f of findings) byGrade[f.grade] = (byGrade[f.grade] || 0) + 1;
    assert.deepEqual(byGrade, expected.grades, `${pkg}: grade split`);
    for (const file of expected.live) {
      assert.equal(byFile(findings, file), undefined,
        `${pkg}/${file}: no file finding (live CI entry)`);
    }
    for (const file of expected.controls) {
      assert.ok(byFile(findings, file, 'SAFE'),
        `${pkg}/${file}: file SAFE (precision control)`);
    }
    // The util only a live CI script imports produces no finding.
    assert.equal(findings.find((f) => f.file === 'plainUtil.js'), undefined,
      `${pkg}/plainUtil.js: no finding (imported by a live entry)`);
  }
});

test('ci-entries: readers read command values only (batch 106)', () => {
  const dir = path.join(FIXTURE, 'circle');
  const circle = circleCiEntries(dir, fs.readFileSync(path.join(dir, '.circleci', 'config.yml'), 'utf8'));
  const circleNames = [...circle].map((p) => path.relative(dir, p)).sort();
  assert.deepEqual(circleNames, [
    'anchored-tool.js', 'block-tool.js', 'plain-tool.js', 'reusable-tool.js',
    'sub/sub-tool.js', 'wd-tool.js', 'when-tool.js',
  ], 'circle: invoked commands only, unused/expression/orb controls out');

  const azureDir = path.join(FIXTURE, 'azure');
  const azure = azurePipelinesEntries(azureDir,
    fs.readFileSync(path.join(azureDir, 'azure-pipelines.yml'), 'utf8'));
  const azureNames = [...azure].map((p) => path.relative(azureDir, p)).sort();
  assert.deepEqual(azureNames, [
    'block-tool.js', 'plain-tool.js', 'pwsh-tool.js', 'py-tool.py',
    'sub/sub-tool.js', 'task-tool.js', 'template-tool.js',
  ], 'azure: local template followed, external/variables controls out');

  const bbDir = path.join(FIXTURE, 'bitbucket');
  const bitbucket = bitbucketPipelinesEntries(bbDir,
    fs.readFileSync(path.join(bbDir, 'bitbucket-pipelines.yml'), 'utf8'));
  const bbNames = [...bitbucket].map((p) => path.relative(bbDir, p)).sort();
  assert.deepEqual(bbNames, [
    'after-tool.js', 'anchored-tool.js', 'branch-tool.js', 'parallel-tool.js',
    'plain-tool.js', 'stage-tool.js',
  ], 'bitbucket: definitions anchor only via alias, pipe control out');

  const travisDir = path.join(FIXTURE, 'travis');
  const travis = travisEntries(travisDir,
    fs.readFileSync(path.join(travisDir, '.travis.yml'), 'utf8'));
  const travisNames = [...travis].map((p) => path.relative(travisDir, p)).sort();
  assert.deepEqual(travisNames, [
    'after-tool.js', 'before-tool.js', 'deploy-tool.js', 'install-tool.js',
    'job-tool.js', 'matrix-tool.js', 'plain-tool.js',
  ], 'travis: lifecycle + include + script deploy, env/notifications out');
  // A non-script deploy provider executes no local script.
  assert.equal(travisEntries(travisDir,
    'deploy:\n  provider: heroku\n  script: node plain-tool.js\n').size, 0,
  'travis: heroku deploy script registers nothing');

  const appveyorDir = path.join(FIXTURE, 'appveyor');
  const appveyor = appveyorEntries(appveyorDir,
    fs.readFileSync(path.join(appveyorDir, 'appveyor.yml'), 'utf8'));
  const appveyorNames = [...appveyor].map((p) => path.relative(appveyorDir, p)).sort();
  assert.deepEqual(appveyorNames, [
    'for-tool.js', 'install-tool.js', 'plain-tool.js', 'sh-tool.js',
    'success-tool.js', 'test-tool.js',
  ], 'appveyor: lifecycle + for override, environment/notifications out');
});
