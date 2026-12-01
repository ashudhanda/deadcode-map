'use strict';

/**
 * Root-containment tests for --fix (batch 20, backlog item 1).
 *
 * Defence in depth against the workspace-traversal class behind Knip
 * CVE-2026-120325: applyFix must never delete or edit a file outside the
 * scanned root, even if a finding somehow carries an escaping path.
 * A file literally named `..evil` inside the root must still fix.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scan } = require('../src/index');
const { applyFix, isWithinRoot } = require('../src/fix');

test('isWithinRoot: separator-aware, refuses escapes and sibling prefixes', () => {
  const root = path.join(os.tmpdir(), 'dcm-root');
  assert.equal(isWithinRoot(root, path.join(root, 'src', 'a.js')), true);
  assert.equal(isWithinRoot(root, root), true);
  // A file named `..evil` inside the root is inside.
  assert.equal(isWithinRoot(root, path.join(root, '..evil.js')), true);
  // A path escaping the root is refused.
  assert.equal(isWithinRoot(root, path.join(root, '..', 'victim.js')), false);
  assert.equal(isWithinRoot(root, path.join(root, '..', '..', 'victim.js')), false);
  // The sibling-prefix trap: a bare startsWith(root) would admit this.
  assert.equal(isWithinRoot(root, `${root}-evil${path.sep}victim.js`), false);
  assert.equal(isWithinRoot(root, `${root}-evil`), false);
});

test('applyFix refuses a finding whose file escapes the root', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-contain-parent-'));
  const root = path.join(parent, 'repo');
  fs.mkdirSync(root);
  const victim = path.join(parent, 'victim.js');
  fs.writeFileSync(victim, 'function victim() { return 1; }\n');
  // A file-category finding is the dangerous shape: it unlinks the file.
  const result = applyFix(root, { files: new Map() }, [
    { file: '../victim.js', category: 'file', grade: 'SAFE', symbol: '', startLine: 1 },
  ]);
  assert.equal(fs.existsSync(victim), true, 'the file outside the root must survive');
  assert.equal(result.appliedCount, 0, 'nothing must be applied');
  assert.equal(result.deletedFiles.length, 0, 'no file must be deleted');
  assert.equal(result.changed.length, 1, 'the refusal must be reported');
  assert.match(result.changed[0].error, /outside the scanned root/, 'the refusal must say why');
});

test('applyFix still fixes a file named ..evil.js inside the root', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-contain-evil-'));
  fs.writeFileSync(path.join(dir, '..evil.js'),
    'function deadHelper() { return 1; }\nfunction liveHelper() { return 2; }\nmodule.exports = { liveHelper };\n');
  fs.writeFileSync(path.join(dir, 'main.js'),
    "const { liveHelper } = require('./..evil');\nconsole.log(liveHelper());\n");
  const before = scan(dir);
  const safe = before.findings.filter((x) => x.grade === 'SAFE');
  assert.ok(safe.some((x) => x.file === '..evil.js' && x.symbol === 'deadHelper'),
    'deadHelper in ..evil.js must be flagged SAFE');
  const result = applyFix(dir, before.graph, safe);
  assert.equal(result.appliedCount, 1, 'the dead helper must be removed');
  const src = fs.readFileSync(path.join(dir, '..evil.js'), 'utf8');
  assert.ok(!src.includes('deadHelper'), 'deadHelper must be gone');
  assert.ok(src.includes('liveHelper'), 'liveHelper must stay');
});
