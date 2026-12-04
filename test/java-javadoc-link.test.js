'use strict';

/**
 * Batch 41: a private Java method or field named only by a Javadoc
 * {@link #member} / {@linkplain #member} / @see #member is not dead —
 * the documentation references it by name, so deleting it breaks the
 * Javadoc reference (the member analog of FJ-1, which keeps doc-only
 * imports live). It grades REVIEW, never SAFE: the link is a
 * documentation reference, not a runtime call, so a human decides
 * whether the member or the doc goes.
 *
 * Research 2026-12-04 (Java recall, false SAFE 1): the probe file
 * JavadocLink.java graded linkedOnly() SAFE on batch-39 HEAD although
 * its only mention was {@link #linkedOnly()}.
 *
 * These tests run with javaSafe: true — they measure the Java grading
 * engine itself. Java SAFE is OFF by default (batch 9 gate).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scan } = require('../src/index');
const { parseJava } = require('../src/parse-java');

function bySymbol(findings, file, symbol) {
  return findings.find((f) => f.file.endsWith(file) && f.symbol === symbol);
}

function writeTemp(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-java-javadoc-link-'));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return dir;
}

function parseTemp(dir, rel) {
  return parseJava(path.join(dir, rel), fs.readFileSync(path.join(dir, rel), 'utf8'));
}

test('javadoc-link: a method named only by {@link #member} is REVIEW, never SAFE', () => {
  const dir = writeTemp({
    'DocLinked.java': `package com.example;

import java.util.List;

/**
 * Uses {@link #linkedOnly()} and {@link List} for docs only.
 */
public class DocLinked {
  public void documented() { System.out.println("doc"); }

  private void linkedOnly() { System.out.println("linked"); }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  const linked = bySymbol(f, 'DocLinked.java', 'linkedOnly');
  assert.equal(linked.grade, 'REVIEW', 'a method named only by {@link #member} must be REVIEW, not SAFE');
  assert.match(linked.reason, /Javadoc/, 'the reason must name the Javadoc reference');
  assert.equal(bySymbol(f, 'DocLinked.java', 'deadHelper').grade, 'SAFE', 'a genuinely unlinked dead method in the same file must still be SAFE');
  // Parser shape: the member name is a documentation reference, not a
  // code reference — it must not join `references` (FJ-1 pins this)
  // and must not become a top-level use / live root.
  const parsed = parseTemp(dir, 'DocLinked.java');
  assert.ok(!parsed.references.has('linkedOnly'), 'a #member link must not add a reference');
  assert.ok(!parsed.topLevelUses.includes('linkedOnly'), 'a #member link must not become a top-level use');
  const linkedDef = parsed.definitions.find((d) => d.name === 'linkedOnly');
  assert.equal(linkedDef.javadocMention, true, 'the linked method must carry javadocMention');
  const deadDef = parsed.definitions.find((d) => d.name === 'deadHelper');
  assert.equal(deadDef.javadocMention, false, 'an unlinked method must not carry javadocMention');
});

test('javadoc-link: {@linkplain} and @see name a member too; a field counts as well', () => {
  const dir = writeTemp({
    'DocLinked2.java': `package com.example;

/**
 * See {@linkplain #seenOnly()} for the plain variant.
 *
 * @see #linkedField
 */
public class DocLinked2 {
  public void documented() { System.out.println("doc"); }

  private void seenOnly() { System.out.println("seen"); }

  private String linkedField = "linked";

  private int deadCount = 0;
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  assert.equal(bySymbol(f, 'DocLinked2.java', 'seenOnly').grade, 'REVIEW', 'a method named only by {@linkplain #member} must be REVIEW');
  assert.equal(bySymbol(f, 'DocLinked2.java', 'linkedField').grade, 'REVIEW', 'a field named only by @see #member must be REVIEW');
  assert.equal(bySymbol(f, 'DocLinked2.java', 'deadCount').grade, 'SAFE', 'a genuinely unlinked dead field in the same file must still be SAFE');
});

test('javadoc-link: a member of another type ({@link Type#member}) names the member', () => {
  const dir = writeTemp({
    'DocLinked3.java': `package com.example;

/**
 * See {@link Helper#combine(java.util.Map, java.util.Set)} for the merge.
 */
public class DocLinked3 {
  public void documented() { System.out.println("doc"); }

  private void combine() { System.out.println("merged"); }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  assert.equal(bySymbol(f, 'DocLinked3.java', 'combine').grade, 'REVIEW', 'a member named by {@link Type#member} must be REVIEW');
  assert.equal(bySymbol(f, 'DocLinked3.java', 'deadHelper').grade, 'SAFE', 'an unlinked dead method in the same file must still be SAFE');
});

test('javadoc-link: plain prose and {@code} never demote a member', () => {
  const dir = writeTemp({
    'DocLinked4.java': `package com.example;

/**
 * The proseOnly helper formats output. The {@code codeOnly} token is code.
 * See {@link #linkedOnly()} for the linked one.
 */
public class DocLinked4 {
  public void documented() { System.out.println("doc"); }

  private void linkedOnly() { System.out.println("linked"); }

  private void proseOnly() { System.out.println("prose"); }

  private void codeOnly() { System.out.println("code"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  assert.equal(bySymbol(f, 'DocLinked4.java', 'linkedOnly').grade, 'REVIEW', 'the {@link #member} method must be REVIEW');
  assert.equal(bySymbol(f, 'DocLinked4.java', 'proseOnly').grade, 'SAFE', 'a method named only in plain prose must stay SAFE');
  assert.equal(bySymbol(f, 'DocLinked4.java', 'codeOnly').grade, 'SAFE', 'a method named only by a {@code} token must stay SAFE');
});

test('javadoc-link: a Javadoc-linked method called from live code is live — no finding', () => {
  const dir = writeTemp({
    'DocLinked6.java': `package com.example;

/**
 * See {@link #helper()} for the work.
 */
public class DocLinked6 {
  public void documented() { helper(); }

  private void helper() { System.out.println("help"); }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  assert.equal(bySymbol(f, 'DocLinked6.java', 'helper'), undefined, 'a Javadoc-linked method called from live code must have no finding — the link alone does not make a called method dead');
  assert.equal(bySymbol(f, 'DocLinked6.java', 'deadHelper').grade, 'SAFE', 'an unlinked, uncalled dead method in the same file must still be SAFE');
});

test('javadoc-link: a malformed #member target names nothing', () => {
  const dir = writeTemp({
    'DocLinked5.java': `package com.example;

/**
 * See {@link #123} and {@link #bad-name} and {@link #} for nothing.
 */
public class DocLinked5 {
  public void documented() { System.out.println("doc"); }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  assert.equal(bySymbol(f, 'DocLinked5.java', 'deadHelper').grade, 'SAFE', 'a dead method stays SAFE when no valid #member names it');
  const parsed = parseTemp(dir, 'DocLinked5.java');
  assert.equal(parsed.definitions.find((d) => d.name === 'deadHelper').javadocMention, false);
});
