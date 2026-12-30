'use strict';

/**
 * Path mentions behind a variable segment: a file named only by
 * `${location.origin}/src/runner` in a template literal graded
 * file + symbol SAFE, exactly like the unreferenced control, so a
 * --fix would delete a live file. Found on the bench re-run
 * (2026-12-30): vue-core's sfc-playground loads
 * src/vue-dev-proxy-prod.ts and src/vue-server-renderer-dev-proxy.ts
 * through exactly that shape in App.vue, and both graded SAFE while
 * the plain '/src/runner' and concatenation shapes already reached
 * REVIEW through the path-mention net.
 *
 * A whole leading variable segment is not part of the path:
 * a JS template interpolation (braces balance, so an object
 * literal inside still strips whole), a Python f-string brace, and
 * shell / Windows env vars ($ORIGIN, ${ORIGIN}, %ORIGIN%) in a
 * config all strip, as does a trailing variable segment
 * (/src/runner/${name}). A real directory segment in front
 * (/vendor/src/runner), a variable in the middle
 * (src/${name}/runner or a dynamic filename), an external URL and
 * a sentence naming the path still match nothing.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'path-mention-entries');

// The runner file is mentioned by path (REVIEW, citing the
// referrer) and its exported symbol is that reference's surface,
// so it is REVIEW too — deleting it would empty a named file.
// An unexported symbol in the same file is not that surface and
// stays SAFE (x-unexported-in-mentioned).
const MENTION = (via, file = 'src/runner.js') => ({
  total: 2, grades: { REVIEW: 2 }, file, grade: 'REVIEW', via,
});
// A config naming the file runs it as a script, not a module:
// the file is REVIEW, its export stays SAFE.
const MENTION_CONFIG = (via) => ({
  total: 2, grades: { SAFE: 1, REVIEW: 1 },
  file: 'src/runner.js', grade: 'REVIEW', via,
});
const UNMENTIONED = {
  total: 2, grades: { SAFE: 2 }, file: 'src/runner.js', grade: 'SAFE', via: null,
};

const PACKAGES = {
  'a-template-origin': MENTION('src/index.js'),
  'b-template-ext': MENTION('src/index.js'),
  'c-plain-abs': MENTION('src/index.js'),
  'd-concat': MENTION('src/index.js'),
  'e-external-url': { ...UNMENTIONED },
  'f-sentence': { ...UNMENTIONED },
  'g-other-dir': { ...UNMENTIONED },
  'h-template-tail': MENTION('src/index.js'),
  'i-template-query': MENTION('src/index.js'),
  'j-vue': MENTION('src/App.vue'),
  'k-config-shell-var': MENTION_CONFIG('config.json'),
  'l-config-brace-var': MENTION_CONFIG('config.json'),
  'm-config-yaml-var': MENTION_CONFIG('config.yaml'),
  'n-python-fstring': {
    total: 3, grades: { REVIEW: 3 },
    file: 'src/runner.py', grade: 'REVIEW', via: 'main.py',
  },
  'o-template-relative': MENTION('src/index.js'),
  'p-template-nested-braces': MENTION('src/index.js'),
  'q-template-vendor': { ...UNMENTIONED },
  'r-template-tail-extra': { ...UNMENTIONED },
  's-template-dynamic-name': { ...UNMENTIONED },
  't-svelte': MENTION('src/App.svelte'),
  'u-config-percent-var': MENTION_CONFIG('config.json'),
  'v-template-no-slash': MENTION('src/index.js'),
  'w-unreferenced': { ...UNMENTIONED },
  'y-dead-export-in-imported': {
    total: 1, grades: { SAFE: 1 }, file: null, grade: null, via: null,
  },
  'x-unexported-in-mentioned': {
    total: 3, grades: { SAFE: 1, REVIEW: 2 },
    file: 'src/runner.js', grade: 'REVIEW', via: 'src/index.js',
  },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`path-mention-entries ${pkg}: variable-prefixed path mention`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    if (spec.file) {
      const file = result.findings.find(
        (f) => f.category === 'file' && f.file === spec.file);
      assert.ok(file, `${pkg} file finding`);
      assert.equal(file.grade, spec.grade, `${pkg} file grade`);
      assert.deepEqual(
        file.evidence.stringRefs, spec.via ? [spec.via] : [],
        `${pkg} stringRefs`);
    }
  });
}

test('path-mention-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});
