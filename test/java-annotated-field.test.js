'use strict';

/**
 * Batch 42: PMD 6.50 rule for Java fields — a private field in a class
 * carrying ANY annotation, or with any annotation itself, is REVIEW at
 * most, never SAFE. Annotations often enable a framework (dependency
 * injection, mocking, Lombok) that uses the field by reflection or
 * other means static analysis cannot see, and a denylist cannot cover
 * unknown frameworks: a @CustomBean class's unused field graded SAFE
 * on batch-41 HEAD although the annotation may mean a framework owns
 * it (research 2026-12-04, Java recall, false SAFE 5).
 *
 * Field-specific on purpose: the blanket is NOT extended to methods —
 * a @Service class's dead private helper is the most common real Java
 * dead code, and an annotated method is already base-kept when the
 * annotation is on the method itself.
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-java-ann-field-'));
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

test('annotated-field: a field in a class with an unknown annotation is REVIEW, never SAFE', () => {
  const dir = writeTemp({
    'CustomBeanField.java': `package com.example;

@CustomBean
public class CustomBeanField {
  private String cfgValue = "x";

  public void run() { System.out.println("run"); }
}
`,
    'PlainField.java': `package com.example;

public class PlainField {
  private String plainValue = "x";

  public void run() { System.out.println("run"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  const annotated = bySymbol(f, 'CustomBeanField.java', 'cfgValue');
  assert.equal(annotated.grade, 'REVIEW', 'a field in an annotated class must be REVIEW, not SAFE');
  assert.match(annotated.reason, /@CustomBean/, 'the reason must name the class annotation');
  assert.match(annotated.reason, /PMD 6\.50/, 'the reason must cite the PMD 6.50 rule');
  assert.equal(bySymbol(f, 'PlainField.java', 'plainValue').grade, 'SAFE', 'the same field in an unannotated class must still be SAFE');
  // Parser shape: the field def carries the enclosing class's
  // annotations, and the control field carries none.
  const parsed = parseTemp(dir, 'CustomBeanField.java');
  const fieldDef = parsed.definitions.find((d) => d.name === 'cfgValue');
  assert.deepEqual(fieldDef.classAnnotations, ['CustomBean'], 'the field must carry its enclosing class annotations');
  assert.deepEqual(fieldDef.annotations, [], 'the field itself carries no annotation here');
  const plainParsed = parseTemp(dir, 'PlainField.java');
  assert.deepEqual(plainParsed.definitions.find((d) => d.name === 'plainValue').classAnnotations, [], 'the control field must carry no class annotations');
});

test('annotated-field: a field carrying its own annotation is KEEP — the own-annotation half is already covered', () => {
  const dir = writeTemp({
    'OwnAnnotationField.java': `package com.example;

public class OwnAnnotationField {
  @CustomInject
  private String injectedValue = "x";

  private String bareValue = "x";

  public void run() { System.out.println("run"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  const injected = bySymbol(f, 'OwnAnnotationField.java', 'injectedValue');
  // PMD 6.50's own-annotation half needs no new code: any annotated
  // private member is already KEEP ("framework-invoked") before the
  // field branch is reached — stronger than the REVIEW the rule asks
  // for. This test pins that the half stays covered.
  assert.equal(injected.grade, 'KEEP', 'a field with its own annotation must be KEEP, not SAFE');
  assert.match(injected.reason, /@CustomInject/, 'the reason must name the field annotation');
  assert.equal(bySymbol(f, 'OwnAnnotationField.java', 'bareValue').grade, 'SAFE', 'an unannotated field in the same unannotated class must still be SAFE');
  const parsed = parseTemp(dir, 'OwnAnnotationField.java');
  assert.deepEqual(parsed.definitions.find((d) => d.name === 'injectedValue').annotations, ['CustomInject'], 'the field must carry its own annotation');
});

test('annotated-field: a known-framework class keeps its framework reason, not the PMD one', () => {
  const dir = writeTemp({
    'ServiceField.java': `package com.example;

@Service
public class ServiceField {
  private String repoValue = "unused";

  public void run() { System.out.println("run"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  const field = bySymbol(f, 'ServiceField.java', 'repoValue');
  assert.equal(field.grade, 'REVIEW', 'a field in a @Service class must be REVIEW');
  assert.match(field.reason, /@Service/, 'the reason must name the framework stereotype');
  assert.doesNotMatch(field.reason, /PMD 6\.50/, 'the framework check fires first, so the PMD reason must not replace it');
});

test('annotated-field: the rule is field-specific — a dead private method in an annotated class stays SAFE', () => {
  const dir = writeTemp({
    'CustomBeanMethod.java': `package com.example;

@CustomBean
public class CustomBeanMethod {
  public void run() { System.out.println("run"); }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  assert.equal(bySymbol(f, 'CustomBeanMethod.java', 'deadHelper').grade, 'SAFE', 'a dead private helper in an annotated class must stay SAFE — the PMD blanket is field-specific');
});

test('annotated-field: a written-but-never-read field in an annotated class keeps the more specific reason', () => {
  const dir = writeTemp({
    'AnnotatedWrittenField.java': `package com.example;

@CustomBean
public class AnnotatedWrittenField {
  private String writtenValue = "x";

  public void setValue(String v) { writtenValue = v; }

  public void run() { System.out.println("run"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  const field = bySymbol(f, 'AnnotatedWrittenField.java', 'writtenValue');
  assert.equal(field.grade, 'REVIEW', 'a written-but-never-read field must be REVIEW');
  assert.match(field.reason, /written but never read/, 'the more specific write reason must win over the annotation reason');
});
