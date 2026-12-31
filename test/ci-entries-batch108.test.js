'use strict';

/**
 * Batch 108: Jenkins, Buildkite, Drone and Woodpecker register
 * the files they execute as entry points — the last unread CI
 * family after GitHub Actions (93), GitLab CI (96), composite
 * actions (97) and CircleCI/Azure/Bitbucket/Travis/AppVeyor
 * (106).
 *
 * Measured before this batch (probe at
 * hidden_files/jenkins-buildkite-drone-measure-2026-12-15/, each
 * package scanned as its own root): 134 findings, 66 SAFE, 28 of
 * them live files — Jenkins sh/bat/powershell scripts and their
 * utils, Buildkite command/group scripts, Drone pipeline and
 * service scripts from both documents of a multi-pipeline file,
 * and Woodpecker map-form and directory-form scripts. A --fix
 * would delete live CI scripts. After: 92 findings, SAFE 66 ->
 * 38 (the controls and their utils).
 *
 * The readers (src/discover.js jenkinsEntries, buildkiteEntries,
 * droneEntries) run only command values through the shared shell
 * scan: a filename in a Jenkins echo step, environment value,
 * variable assignment or comment, a Buildkite label/env/plugin
 * setting, or a Drone/Woodpecker settings/environment value
 * registers nothing, and tokens resolve as paths from the step's
 * working directory, never by basename search — a bare
 * `node sub-tool.js` inside Jenkins dir('sub') keeps the sub
 * copy, not the same-named root file. Jenkinsfile counts
 * anywhere (a job's script path can point at it) and resolves
 * from the scan root; .buildkite/pipeline.*, .drone.yml and
 * .woodpecker.yml / .woodpecker/*.yml count only at the repo
 * root, and a Drone document counts only with kind: pipeline.
 * The web analyzer reads none of these configs (not ported —
 * web work is deprioritized, 1 Dec 2026).
 *
 * Fixture `fixtures/ci-entries/`: one package per system, each
 * scanned as its own root — the probe shapes. Exact sets:
 * jenkins 27 (10 SAFE / 17 REVIEW), buildkite 24 (10 / 14)
 * (batch 132: jenkins 33, buildkite 28, drone 26, woodpecker 20
 * — each live tool's util surfaces REVIEW through the cascade),
 * drone 23 (10 / 13), woodpecker 18 (8 / 10).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scan } = require('../src/index');
const { jenkinsEntries, buildkiteEntries, droneEntries } = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'ci-entries');

function byFile(findings, file, grade) {
  return findings.find((f) => f.file === file && f.category === 'file' && !f.symbol && (!grade || f.grade === grade));
}

// Batch 132: each live tool's util now surfaces REVIEW through
// the def-level cascade — the tool's exported function is itself
// unimported (REVIEW), so its util has no live caller and caps
// at REVIEW. Totals grew by the live-tool count per package
// (jenkins +6, buildkite +4, drone +3, woodpecker +2); the
// dead controls' utils already graded REVIEW before.
const PACKAGES = {
  jenkins: {
    total: 34, grades: { SAFE: 11, REVIEW: 23 },
    live: ['plain-tool.js', 'named-tool.js', 'block-tool.js', 'bat-tool.js',
      'ps-tool.js', 'sub/sub-tool.js'],
    controls: ['comment-tool.js', 'echo-tool.js', 'env-tool.js', 'plain-dead.js',
      'var-tool.js'],
  },
  buildkite: {
    total: 28, grades: { SAFE: 10, REVIEW: 18 },
    live: ['plain-tool.js', 'list-tool.js', 'block-tool.js', 'group-tool.js'],
    controls: ['echo-tool.js', 'env-tool.js', 'label-tool.js', 'plain-dead.js',
      'plugin-tool.js'],
  },
  drone: {
    total: 26, grades: { SAFE: 10, REVIEW: 16 },
    live: ['plain-tool.js', 'second-tool.js', 'service-tool.js'],
    controls: ['echo-tool.js', 'env-tool.js', 'plain-dead.js', 'secret-tool.js',
      'settings-tool.js'],
  },
  woodpecker: {
    total: 20, grades: { SAFE: 8, REVIEW: 12 },
    live: ['plain-tool.js', 'dir-tool.js'],
    controls: ['echo-tool.js', 'env-tool.js', 'list-tool.js', 'plain-dead.js'],
  },
};

test('ci-entries batch 108: CI-executed scripts are entries, controls stay SAFE', () => {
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
    const util = findings.find((f) => f.file === 'plain_toolUtil.js' && f.symbol === 'plain_toolUtil');
    assert.equal(util.grade, 'REVIEW',
      `${pkg}/plain_toolUtil.js: REVIEW through the def-level cascade (its only caller plain_tool is itself unimported)`);
    assert.deepEqual(util.evidence.cascade.via, ['plain-tool.js:plain_tool'],
      `${pkg}/plain_toolUtil.js: cascade names plain_tool as the only caller`);
    assert.equal(byFile(findings, 'plain_toolUtil.js'), undefined,
      `${pkg}/plain_toolUtil.js: no file finding (imported by a live entry)`);
  }
  // The same-named root file a dir('sub') step never touches is
  // not kept as an entry. It grades SAFE: the only string naming
  // anything in it names its module-private import binding, which
  // no string can reference. Its util then surfaces as a REVIEW
  // file through the exported name in the same string.
  const { findings } = scan(path.join(FIXTURE, 'jenkins'));
  assert.ok(byFile(findings, 'sub-tool.js', 'SAFE'),
    'jenkins/sub-tool.js: root copy not an entry');
  assert.ok(byFile(findings, 'sub_toolUtil.js', 'REVIEW'),
    'jenkins/sub_toolUtil.js: util file surfaces once its importer is dead');
});

test('jenkinsEntries: pwsh, nested dir, interpolated dir, variable command', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jenkins-entries-'));
  try {
    for (const rel of ['a.js', 'sub/b.js', 'sub/inner/c.js', 'd.js', 'e.js']) {
      const file = path.join(dir, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'module.exports = {};\n');
    }
    const text = [
      "pwsh 'node a.js'",
      "dir('sub') { dir('inner') { sh 'node c.js' } sh 'node b.js' }",
      'dir("${env.WORKSPACE}/sub") { sh \'node d.js\' }',
      'sh cmd',
      "foo.sh 'node e.js'",
    ].join('\n');
    const entries = [...jenkinsEntries(dir, text)]
      .map((p) => path.relative(dir, p)).sort();
    assert.deepEqual(entries, ['a.js', 'sub/b.js', 'sub/inner/c.js']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildkiteEntries: pipeline.json steps and groups', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buildkite-entries-'));
  try {
    for (const rel of ['a.js', 'b.js', 'c.js']) {
      fs.writeFileSync(path.join(dir, rel), 'module.exports = {};\n');
    }
    const text = JSON.stringify({
      env: { TOOL: 'node c.js' },
      steps: [
        { command: 'node a.js' },
        { group: 'G', steps: [{ commands: ['node b.js'] }] },
      ],
    });
    const entries = [...buildkiteEntries(dir, text, 'pipeline.json')]
      .map((p) => path.relative(dir, p)).sort();
    assert.deepEqual(entries, ['a.js', 'b.js']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('droneEntries: kind gate only when required', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drone-entries-'));
  try {
    fs.writeFileSync(path.join(dir, 'a.js'), 'module.exports = {};\n');
    const noKind = 'steps:\n  - name: test\n    commands:\n      - node a.js\n';
    assert.equal(droneEntries(dir, noKind, true).size, 0,
      'Drone: a document without kind: pipeline registers nothing');
    assert.equal(droneEntries(dir, noKind, false).size, 1,
      'Woodpecker: no kind header needed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
