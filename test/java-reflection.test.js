'use strict';

/**
 * Batch 45: a class that looks a member up by reflection with a
 * computed name — getDeclaredMethod / getMethod / getDeclaredField
 * with a non-literal first argument ("by" + "NameOnly", a variable,
 * a computed expression) — may invoke ANY of its private members by
 * name at runtime, so none of them is provably dead. They grade
 * REVIEW at most, never SAFE.
 *
 * Research 2026-12-04 (Java recall, false SAFE 2): the probe file
 * ReflectConcat.java graded its byNameOnly() method SAFE on
 * batch-44 HEAD although its only use was getDeclaredMethod("by" +
 * "NameOnly") — the name is not in source as a literal, so no string
 * mention protected it.
 *
 * A literal first argument names exactly one member, and that member
 * is already REVIEW via its own string mention — so literal lookups
 * do not flag the class, and a member of a reflective class that
 * live code also calls gets no finding at all (batch 41's placement
 * trap). The flag is per class, not per file: a plain class in the
 * same file keeps its dead members SAFE.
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-java-reflection-'));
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

test('reflection: a concatenated getDeclaredMethod name demotes every private member of the class to REVIEW', () => {
  const dir = writeTemp({
    'ReflectConcat.java': `package com.example;

import java.lang.reflect.Method;

public class ReflectConcat {
  public void invoke() throws Exception {
    Method m = getClass().getDeclaredMethod("by" + "NameOnly");
    m.invoke(this);
  }

  private void byNameOnly() { System.out.println("reflect"); }

  private void deadHelper() { System.out.println("dead"); }

  private int deadCount = 0;
}
`,
    'Plain.java': `package com.example;

public class Plain {
  public void run() { System.out.println("run"); }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  const byName = bySymbol(f, 'ReflectConcat.java', 'byNameOnly');
  assert.equal(byName.grade, 'REVIEW', 'the reflectively invoked method must be REVIEW, never SAFE');
  assert.match(byName.reason, /reflection with a computed name/, 'the reason must name the computed reflective lookup');
  // Class-wide: the lookup may invoke ANY private member, so the
  // unrelated dead helper and the dead field demote too.
  assert.equal(bySymbol(f, 'ReflectConcat.java', 'deadHelper').grade, 'REVIEW', 'an unrelated dead method in the reflective class must be REVIEW too');
  assert.match(bySymbol(f, 'ReflectConcat.java', 'deadHelper').reason, /reflection with a computed name/);
  assert.equal(bySymbol(f, 'ReflectConcat.java', 'deadCount').grade, 'REVIEW', 'an unrelated dead field in the reflective class must be REVIEW too');
  assert.match(bySymbol(f, 'ReflectConcat.java', 'deadCount').reason, /reflection with a computed name/);
  // Another class in the same scan, without any reflective lookup,
  // keeps its dead member SAFE — the flag is per class, not per file.
  assert.equal(bySymbol(f, 'Plain.java', 'deadHelper').grade, 'SAFE', 'a dead method in a class with no reflective lookup must still be SAFE');
  // Parser shape: every member of the reflective class carries the
  // flag; the plain class carries none.
  const parsed = parseTemp(dir, 'ReflectConcat.java');
  assert.equal(parsed.definitions.find((d) => d.name === 'byNameOnly').reflectiveLookup, true, 'the reflectively invoked method must carry reflectiveLookup');
  assert.equal(parsed.definitions.find((d) => d.name === 'deadHelper').reflectiveLookup, true, 'an unrelated dead method in the same class must carry reflectiveLookup');
  assert.equal(parsed.definitions.find((d) => d.name === 'deadCount').reflectiveLookup, true, 'a dead field in the same class must carry reflectiveLookup');
  const plain = parseTemp(dir, 'Plain.java');
  assert.equal(plain.definitions.find((d) => d.name === 'deadHelper').reflectiveLookup, false, 'a member of a class with no reflective lookup must not carry reflectiveLookup');
});

test('reflection: a literal getDeclaredMethod argument does NOT flag the class', () => {
  const dir = writeTemp({
    'LiteralLookup.java': `package com.example;

import java.lang.reflect.Method;

public class LiteralLookup {
  public void invoke() throws Exception {
    Method m = getClass().getDeclaredMethod("byNameOnly");
    m.invoke(this);
  }

  private void byNameOnly() { System.out.println("reflect"); }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  // The literal names exactly one member, and that member is already
  // REVIEW via its own string mention — the class is not flagged.
  const byName = bySymbol(f, 'LiteralLookup.java', 'byNameOnly');
  assert.equal(byName.grade, 'REVIEW', 'the literally named method must be REVIEW via its string mention');
  assert.match(byName.reason, /string literal/, 'the reason must be the string-mention rule, not the reflective-lookup rule');
  assert.equal(bySymbol(f, 'LiteralLookup.java', 'deadHelper').grade, 'SAFE', 'an unrelated dead method in a literal-lookup class must still be SAFE');
  const parsed = parseTemp(dir, 'LiteralLookup.java');
  assert.equal(parsed.definitions.find((d) => d.name === 'byNameOnly').reflectiveLookup, false, 'a literal lookup must not set reflectiveLookup');
  assert.equal(parsed.definitions.find((d) => d.name === 'deadHelper').reflectiveLookup, false, 'an unrelated dead method must not carry reflectiveLookup either');
});

test('reflection: a variable as the lookup name flags the class', () => {
  const dir = writeTemp({
    'ByParam.java': `package com.example;

import java.lang.reflect.Method;

public class ByParam {
  public void invoke(String methodName) throws Exception {
    Method m = getClass().getDeclaredMethod(methodName);
    m.invoke(this);
  }

  private void byParam() { System.out.println("reflect"); }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  assert.equal(bySymbol(f, 'ByParam.java', 'byParam').grade, 'REVIEW', 'a method looked up through a variable name must be REVIEW');
  assert.match(bySymbol(f, 'ByParam.java', 'byParam').reason, /reflection with a computed name/);
  assert.equal(bySymbol(f, 'ByParam.java', 'deadHelper').grade, 'REVIEW', 'the class-wide demotion applies to a variable lookup too');
  const parsed = parseTemp(dir, 'ByParam.java');
  assert.equal(parsed.definitions.find((d) => d.name === 'byParam').reflectiveLookup, true, 'a variable first argument must set reflectiveLookup');
});

test('reflection: getMethod and getDeclaredField with computed names flag the class', () => {
  const dir = writeTemp({
    'MultiLookup.java': `package com.example;

import java.lang.reflect.Field;
import java.lang.reflect.Method;

public class MultiLookup {
  public void invoke() throws Exception {
    Method m = getClass().getMethod("get" + "Name");
    Field fld = getClass().getDeclaredField("field" + "Name");
    System.out.println(m);
    System.out.println(fld);
  }

  private String getName() { return "x"; }

  private String fieldName = "x";

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  assert.equal(bySymbol(f, 'MultiLookup.java', 'getName').grade, 'REVIEW', 'a method looked up via a concatenated getMethod name must be REVIEW');
  assert.match(bySymbol(f, 'MultiLookup.java', 'getName').reason, /reflection with a computed name/);
  assert.equal(bySymbol(f, 'MultiLookup.java', 'fieldName').grade, 'REVIEW', 'a field looked up via a concatenated getDeclaredField name must be REVIEW');
  assert.match(bySymbol(f, 'MultiLookup.java', 'fieldName').reason, /reflection with a computed name/);
  assert.equal(bySymbol(f, 'MultiLookup.java', 'deadHelper').grade, 'REVIEW', 'the class-wide demotion applies to getMethod / getDeclaredField too');
  const parsed = parseTemp(dir, 'MultiLookup.java');
  assert.equal(parsed.definitions.find((d) => d.name === 'getName').reflectiveLookup, true, 'getMethod with a computed name must set reflectiveLookup');
  assert.equal(parsed.definitions.find((d) => d.name === 'fieldName').reflectiveLookup, true, 'getDeclaredField with a computed name must set reflectiveLookup');
});

test('reflection: the flag is per class, not per file', () => {
  const dir = writeTemp({
    'TwoClasses.java': `package com.example;

import java.lang.reflect.Method;

public class TwoClasses {
  public void invoke() throws Exception {
    Method m = getClass().getDeclaredMethod("by" + "NameOnly");
    m.invoke(this);
  }

  private void byNameOnly() { System.out.println("reflect"); }

  private void deadHelper() { System.out.println("dead"); }
}

class Plain {
  private void deadPlain() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  assert.equal(bySymbol(f, 'TwoClasses.java', 'byNameOnly').grade, 'REVIEW', 'the reflective class member must be REVIEW');
  assert.equal(bySymbol(f, 'TwoClasses.java', 'deadHelper').grade, 'REVIEW', 'the class-wide demotion applies inside the reflective class');
  assert.equal(bySymbol(f, 'TwoClasses.java', 'deadPlain').grade, 'SAFE', 'a dead method in the plain class in the same file must still be SAFE');
  const parsed = parseTemp(dir, 'TwoClasses.java');
  assert.equal(parsed.definitions.find((d) => d.name === 'deadHelper').reflectiveLookup, true);
  assert.equal(parsed.definitions.find((d) => d.name === 'deadPlain').reflectiveLookup, false, 'the plain class in the same file must not carry reflectiveLookup');
});

test('reflection: a member of a reflective class that live code also calls has no finding', () => {
  const dir = writeTemp({
    'CalledReflective.java': `package com.example;

import java.lang.reflect.Method;

public class CalledReflective {
  public void run() throws Exception {
    Method m = getClass().getDeclaredMethod("by" + "NameOnly");
    m.invoke(this);
    byNameOnly();
  }

  private void byNameOnly() { System.out.println("reflect"); }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  assert.equal(bySymbol(f, 'CalledReflective.java', 'byNameOnly'), undefined, 'a reflectively looked-up method called from live code must have no finding — the REVIEW demotion must not fire for a live method');
  assert.equal(bySymbol(f, 'CalledReflective.java', 'deadHelper').grade, 'REVIEW', 'a genuinely dead method in the same reflective class must still be REVIEW');
});

test('reflection: a parenthesized literal argument does NOT flag the class', () => {
  const dir = writeTemp({
    'ParenLiteral.java': `package com.example;

import java.lang.reflect.Method;

public class ParenLiteral {
  public void invoke() throws Exception {
    Method m = getClass().getDeclaredMethod(("byNameOnly"));
    m.invoke(this);
  }

  private void byNameOnly() { System.out.println("reflect"); }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  const byName = bySymbol(f, 'ParenLiteral.java', 'byNameOnly');
  assert.equal(byName.grade, 'REVIEW', 'a parenthesized literal still names the member, so it must be REVIEW via its string mention');
  assert.match(byName.reason, /string literal/, 'the reason must be the string-mention rule, not the reflective-lookup rule');
  assert.equal(bySymbol(f, 'ParenLiteral.java', 'deadHelper').grade, 'SAFE', 'a parenthesized literal lookup must not flag the class, so an unrelated dead method stays SAFE');
  const parsed = parseTemp(dir, 'ParenLiteral.java');
  assert.equal(parsed.definitions.find((d) => d.name === 'byNameOnly').reflectiveLookup, false, 'a parenthesized literal must not set reflectiveLookup');
});
