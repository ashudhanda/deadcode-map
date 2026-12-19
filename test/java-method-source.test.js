'use strict';

/**
 * Batch 43: a private static Java method that feeds a JUnit 5
 * @ParameterizedTest via a bare @MethodSource (no value) is not dead
 * — JUnit resolves the provider by name at runtime, so no call exists
 * in source (the Sonar S1144 shape: even full semantic analysis
 * misses the implicit reference). It grades KEEP, like the
 * serialization callbacks: the runtime invokes it by reflection.
 *
 * Research 2026-12-04 (Java recall, false SAFE 3): the probe file
 * MethodSource.java graded its testColor() provider SAFE on batch-42
 * HEAD although its only use was the bare @MethodSource on the
 * same-named @ParameterizedTest method.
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-java-method-source-'));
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

test('method-source: a provider named only by a bare @MethodSource is KEEP, never SAFE', () => {
  const dir = writeTemp({
    'MethodSource.java': `package com.example;

import java.util.stream.Stream;

public class MethodSource {
  @ParameterizedTest
  @MethodSource
  void testColor(String color) { System.out.println(color); }

  private static Stream<String> testColor() {
    return Stream.of("red", "blue");
  }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  // Two findings share the symbol and both grade KEEP (batch 130:
  // the junit-platform pack keeps the @ParameterizedTest method
  // itself; before the pack it graded REVIEW as a package-private
  // method). Tell them apart by reason, not by line number: the
  // provider's reason names the @MethodSource provider rule, the
  // test method's names the pack.
  const providerFinding = f.find((x) => x.file.endsWith('MethodSource.java') && x.symbol === 'testColor' && /MethodSource/.test(x.reason));
  assert.ok(providerFinding, 'the provider method must have a finding');
  assert.equal(providerFinding.grade, 'KEEP', 'the provider must be KEEP, never SAFE');
  assert.equal(bySymbol(f, 'MethodSource.java', 'deadHelper').grade, 'SAFE', 'a genuinely dead method in the same file must still be SAFE');
  const testFinding = f.find((x) => x.file.endsWith('MethodSource.java') && x.symbol === 'testColor' && /junit-platform\.json/.test(x.reason));
  assert.ok(testFinding, 'the test method must have a finding');
  assert.equal(testFinding.grade, 'KEEP', 'the @ParameterizedTest method itself keeps via the junit-platform pack');
  // Parser shape: the provider carries the flag; the test method and
  // the dead helper do not.
  const parsed = parseTemp(dir, 'MethodSource.java');
  const defs = parsed.definitions.filter((d) => d.name === 'testColor');
  assert.equal(defs.length, 2, 'the test method and the provider share a name');
  assert.equal(defs.find((d) => d.static).implicitMethodSource, true, 'the provider must carry implicitMethodSource');
  assert.equal(defs.find((d) => !d.static).implicitMethodSource, false, 'the test method itself must not carry implicitMethodSource');
  assert.equal(parsed.definitions.find((d) => d.name === 'deadHelper').implicitMethodSource, false, 'an unrelated dead method must not carry implicitMethodSource');
});

test('method-source: @MethodSource() with empty parens is bare too', () => {
  const dir = writeTemp({
    'EmptyParens.java': `package com.example;

import java.util.stream.Stream;

public class EmptyParens {
  @ParameterizedTest
  @MethodSource()
  void testShape(String shape) { System.out.println(shape); }

  private static Stream<String> testShape() {
    return Stream.of("circle");
  }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  // Both testShape findings grade KEEP (batch 130 pack); the
  // provider is the one whose reason names the provider rule.
  const providerFinding = f.find((x) => x.file.endsWith('EmptyParens.java') && x.symbol === 'testShape' && /MethodSource/.test(x.reason));
  assert.ok(providerFinding, 'the provider method must have a finding');
  assert.equal(providerFinding.grade, 'KEEP', '@MethodSource() is the same as bare @MethodSource — the provider must be KEEP');
  assert.equal(bySymbol(f, 'EmptyParens.java', 'deadHelper').grade, 'SAFE');
});

test('method-source: an explicit @MethodSource("name") is not implicit — the string keeps it REVIEW', () => {
  const dir = writeTemp({
    'ExplicitSource.java': `package com.example;

import java.util.stream.Stream;

public class ExplicitSource {
  @ParameterizedTest
  @MethodSource("named")
  void check(String value) { System.out.println(value); }

  private static Stream<String> named() {
    return Stream.of("one");
  }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  const provider = bySymbol(f, 'ExplicitSource.java', 'named');
  assert.equal(provider.grade, 'REVIEW', 'an explicitly named provider is kept by its string mention, at REVIEW');
  assert.match(provider.reason, /string literal/, 'the reason must name the string mention, not the implicit provider');
  assert.equal(bySymbol(f, 'ExplicitSource.java', 'deadHelper').grade, 'SAFE');
  const parsed = parseTemp(dir, 'ExplicitSource.java');
  assert.equal(parsed.definitions.find((d) => d.name === 'named').implicitMethodSource, false, 'an explicitly named provider must not carry implicitMethodSource');
});

test('method-source: @MethodSource without @ParameterizedTest invokes nothing', () => {
  const dir = writeTemp({
    'NoParam.java': `package com.example;

import java.util.stream.Stream;

public class NoParam {
  @MethodSource
  void testValue(String value) { System.out.println(value); }

  private static Stream<String> testValue() {
    return Stream.of("one");
  }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  const providerFinding = f.find((x) => x.file.endsWith('NoParam.java') && x.symbol === 'testValue' && x.grade === 'SAFE');
  assert.ok(providerFinding, 'the provider method must have a finding');
  assert.match(providerFinding.reason, /no live callers/, 'a bare @MethodSource with no @ParameterizedTest invokes nothing — the provider stays SAFE');
  assert.equal(bySymbol(f, 'NoParam.java', 'deadHelper').grade, 'SAFE');
  const parsed = parseTemp(dir, 'NoParam.java');
  assert.equal(parsed.definitions.find((d) => d.name === 'testValue' && d.static).implicitMethodSource, false);
});

test('method-source: a same-named method in another class is not the provider', () => {
  const dir = writeTemp({
    'OtherClass.java': `package com.example;

import java.util.stream.Stream;

public class OtherClass {
  @ParameterizedTest
  @MethodSource
  void testColor(String color) { System.out.println(color); }

  private static Stream<String> testColor() {
    return Stream.of("red");
  }
}

class Helper {
  private static Stream<String> testColor() {
    return Stream.of("other");
  }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  const providerFinding = f.find((x) => x.file.endsWith('OtherClass.java') && x.symbol === 'testColor' && /MethodSource/.test(x.reason));
  assert.ok(providerFinding, 'the provider method must have a finding');
  assert.equal(providerFinding.grade, 'KEEP', 'the same-class provider must be KEEP');
  const otherFinding = f.find((x) => x.file.endsWith('OtherClass.java') && x.symbol === 'testColor' && x.grade === 'SAFE');
  assert.ok(otherFinding, 'the other-class method must have a finding');
  assert.match(otherFinding.reason, /no live callers/, 'a same-named method in another class is not the provider — it stays SAFE');
});

test('method-source: a provider live code also calls has no finding', () => {
  const dir = writeTemp({
    'CalledProvider.java': `package com.example;

import java.util.stream.Stream;

public class CalledProvider {
  public void run() { testColor(); }

  @ParameterizedTest
  @MethodSource
  void testColor(String color) { System.out.println(color); }

  private static Stream<String> testColor() {
    return Stream.of("red");
  }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  // The test method itself is REVIEW (package-private); the provider
  // must have no finding at all — no KEEP, no SAFE.
  const providerFinding = f.find((x) => x.file.endsWith('CalledProvider.java') && x.symbol === 'testColor' && (x.grade === 'KEEP' || x.grade === 'SAFE'));
  assert.equal(providerFinding, undefined, 'a provider called from live code must have no finding — the implicit-provider KEEP must not fire for a live method');
  assert.equal(bySymbol(f, 'CalledProvider.java', 'deadHelper').grade, 'SAFE', 'a genuinely dead method in the same file must still be SAFE');
});
