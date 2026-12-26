'use strict';

/**
 * Shell script files named by a command surface: a workflow
 * step, Makefile recipe, package.json script, justfile recipe,
 * GitLab script or Dockerfile RUN that runs `bash ci/build.sh`,
 * `./ci/build.sh` or `source ci/env.sh` executes the commands
 * inside that file, but the file itself was never read — a code
 * file only the script runs graded file + symbol SAFE, and a
 * Maven/Gradle/native-image invocation inside it recorded
 * nothing. Measured first on
 * hidden_files/shell-script-follow-measure-2026-12-26/ (26
 * packages): every script-named shape graded exactly like the
 * unreferenced-script control (4 findings, 2 SAFE / 2 REVIEW,
 * no entry), and a native-image command inside a script
 * registered nothing (9 findings, no entry).
 *
 * Only a script in command position is followed: leading env
 * assignments and command prefixes may precede it, an
 * interpreter (`bash -euo pipefail ci/build.sh`) or `source` /
 * `.` names it, and a direct invocation must carry a path
 * (`./ci/build.sh` — a bare `build.sh` is a PATH lookup, not
 * this checkout). An echo, cat, chmod, comment or docker-run
 * argument naming the file executes nothing and follows
 * nothing; a variable or missing file is skipped, not guessed.
 * The script's commands resolve from the invoking command's
 * working directory; a sourced script shares the shell, so a
 * `cd` inside it moves the caller, an executed script's `cd`
 * does not. Inside the script, `$(dirname "$0")` and a variable
 * assigned from it name the script's own directory. Nesting is
 * bounded and include cycles terminate. The web analyzer does
 * not follow script files (web work is deprioritized; the
 * divergence is a missed entry there, never a false SAFE in
 * the CLI).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'shell-script-entries');

// The runner registers and its import is live; only the planted
// dead export in util.js remains, at REVIEW.
const REGISTERED = {
  total: 1, grades: { REVIEW: 1 }, entries: ['ci/runner.js'],
};
// Nothing registers: runner + util grade exactly like the
// unreferenced-script control.
const UNREGISTERED = {
  total: 4, grades: { SAFE: 2, REVIEW: 2 }, entries: [],
};

const PACKAGES = {
  'a-direct-control': { ...REGISTERED },
  'b-workflow-bash': { ...REGISTERED },
  'c-workflow-direct': { ...REGISTERED },
  'd-makefile': { ...REGISTERED },
  'e-package-json': { ...REGISTERED },
  'f-justfile': { ...REGISTERED },
  'g-gitlab': { ...REGISTERED },
  'h-dockerfile': { ...REGISTERED },
  // A script that runs another script: both levels follow.
  'i-nested': { ...REGISTERED },
  'j-source': { ...REGISTERED },
  // `cd app` inside the script: the app runner registers, the
  // same-named root runner stays unregistered.
  'k-cd-inside': {
    total: 5, grades: { REVIEW: 3, SAFE: 2 }, entries: ['app/runner.js'],
  },
  // Controls: naming the file is not executing it.
  'l-echo': { ...UNREGISTERED },
  'm-cat': { ...UNREGISTERED },
  'n-chmod': { ...UNREGISTERED },
  'o-unreferenced': { ...UNREGISTERED },
  'p-variable': { ...UNREGISTERED },
  // Include cycle a.sh <-> b.sh terminates and still registers.
  'q-cycle': { ...REGISTERED },
  'r-docker-run-arg': { ...UNREGISTERED },
  's-sh-c': { ...REGISTERED },
  // A bare name is a PATH lookup, not this checkout.
  't-bare-direct': { ...UNREGISTERED },
  'u-extensionless': { ...REGISTERED },
  'v-dirname-cd': { ...REGISTERED },
  'w-script-dir-var': { ...REGISTERED },
  // A native-image invocation inside the script records like
  // one on the surface itself.
  'x-native-image-in-script': {
    total: 6, grades: { SAFE: 3, REVIEW: 3 },
    entries: ['src/main/java/com/example/MyDto.java'],
  },
  'y-flags': { ...REGISTERED },
  // A sourced script shares the shell: its `cd app` moves the
  // caller's next command.
  'z-source-cd': {
    total: 1, grades: { REVIEW: 1 }, entries: ['app/runner.js'],
  },
  // `cd app` before invoking: the script and its relative
  // commands resolve under app/, not the root namesakes.
  'aa-cd-before': {
    total: 5, grades: { REVIEW: 3, SAFE: 2 }, entries: ['app/ci/runner.js'],
  },
  'ab-env-prefix': { ...REGISTERED },
  'ac-missing': { ...UNREGISTERED },
  'ad-comment': { ...UNREGISTERED },
  'ae-function': { ...REGISTERED },
  'af-bash-bare-name': { ...REGISTERED },
  'ag-dot-source': { ...REGISTERED },
  'ah-python-in-script': {
    total: 2, grades: { REVIEW: 2 }, entries: ['ci/runner.py'],
  },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`shell-script-entries ${pkg}: a named script file is followed`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const entries = [...result.discovery.entries.keys()]
      .map((f) => path.relative(dir, f).split(path.sep).join('/'))
      .sort();
    assert.deepEqual(entries, [...spec.entries].sort(), `${pkg} entries`);
  });
}

test('shell-script-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});
