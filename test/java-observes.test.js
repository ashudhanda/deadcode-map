'use strict';

/**
 * Batch 44: a private Java method with a parameter annotated
 * @Observes is a CDI observer — the container invokes it when the
 * event fires, so no call exists in source (the Sonar S1144 CDI
 * shape: even full semantic analysis misses the implicit
 * reference). It grades KEEP, like the serialization callbacks and
 * the @MethodSource provider.
 *
 * Research 2026-12-04 (Java recall, false SAFE 4): the probe file
 * CdiObserver.java graded its onStart() observer SAFE on batch-43
 * HEAD although its only use was the @Observes parameter.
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-java-observes-'));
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

test('observes: a private method with an @Observes parameter is KEEP, never SAFE', () => {
  const dir = writeTemp({
    'Observer.java': `package com.example;

import jakarta.enterprise.event.Observes;

public class Observer {
  public void run() { System.out.println("run"); }

  private void onStart(@Observes StartupEvent ev) { System.out.println("started"); }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  const observer = bySymbol(f, 'Observer.java', 'onStart');
  assert.equal(observer.grade, 'KEEP', 'the observer method must be KEEP');
  assert.match(observer.reason, /Observes/, 'the reason must name the @Observes parameter');
  assert.equal(bySymbol(f, 'Observer.java', 'deadHelper').grade, 'SAFE', 'a genuinely dead method in the same file must still be SAFE');
  // Parser shape: the observer carries the flag; the dead helper
  // does not.
  const parsed = parseTemp(dir, 'Observer.java');
  assert.equal(parsed.definitions.find((d) => d.name === 'onStart').observesParameter, true, 'the observer must carry observesParameter');
  assert.equal(parsed.definitions.find((d) => d.name === 'deadHelper').observesParameter, false, 'an unrelated dead method must not carry observesParameter');
  assert.equal(parsed.definitions.find((d) => d.name === 'run').observesParameter, false, 'a public method with no annotated parameter must not carry observesParameter');
});

test('observes: @Observes with arguments still marks the observer', () => {
  const dir = writeTemp({
    'ObservesArgs.java': `package com.example;

import jakarta.enterprise.event.Observes;
import jakarta.enterprise.event.Reception;

public class ObservesArgs {
  public void run() { System.out.println("run"); }

  private void onEvent(@Observes(notifyObserver = Reception.IF_EXISTS) StartupEvent ev) { System.out.println("event"); }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  assert.equal(bySymbol(f, 'ObservesArgs.java', 'onEvent').grade, 'KEEP', 'an @Observes with arguments is still an observer — the annotation may carry arguments, unlike @MethodSource');
  assert.equal(bySymbol(f, 'ObservesArgs.java', 'deadHelper').grade, 'SAFE');
  const parsed = parseTemp(dir, 'ObservesArgs.java');
  assert.equal(parsed.definitions.find((d) => d.name === 'onEvent').observesParameter, true);
});

test('observes: a fully qualified @jakarta.enterprise.event.Observes counts', () => {
  const dir = writeTemp({
    'QualifiedObserves.java': `package com.example;

public class QualifiedObserves {
  public void run() { System.out.println("run"); }

  private void onStart(@jakarta.enterprise.event.Observes StartupEvent ev) { System.out.println("started"); }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  assert.equal(bySymbol(f, 'QualifiedObserves.java', 'onStart').grade, 'KEEP', 'the qualified annotation name must count — only the simple name is checked');
  assert.equal(bySymbol(f, 'QualifiedObserves.java', 'deadHelper').grade, 'SAFE');
  const parsed = parseTemp(dir, 'QualifiedObserves.java');
  assert.equal(parsed.definitions.find((d) => d.name === 'onStart').observesParameter, true);
});

test('observes: @Observes on a later parameter counts, not just the first', () => {
  const dir = writeTemp({
    'SecondParam.java': `package com.example;

import jakarta.enterprise.event.Observes;

public class SecondParam {
  public void run() { System.out.println("run"); }

  private void onEvent(String name, @Observes StartupEvent ev) { System.out.println(name); }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  assert.equal(bySymbol(f, 'SecondParam.java', 'onEvent').grade, 'KEEP', 'every formal parameter is scanned, not just the first');
  assert.equal(bySymbol(f, 'SecondParam.java', 'deadHelper').grade, 'SAFE');
  const parsed = parseTemp(dir, 'SecondParam.java');
  assert.equal(parsed.definitions.find((d) => d.name === 'onEvent').observesParameter, true);
});

test('observes: any other annotated parameter does NOT keep the method (Sonar warning)', () => {
  const dir = writeTemp({
    'NonNullParam.java': `package com.example;

import javax.annotation.Nonnull;

public class NonNullParam {
  public void run() { System.out.println("run"); }

  private void checked(@Nonnull String name) { System.out.println(name); }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  assert.equal(bySymbol(f, 'NonNullParam.java', 'checked').grade, 'SAFE', 'a @NonNull parameter implies no use — Sonar warns against blanket-keeping methods with any annotated parameter');
  assert.equal(bySymbol(f, 'NonNullParam.java', 'deadHelper').grade, 'SAFE');
  const parsed = parseTemp(dir, 'NonNullParam.java');
  assert.equal(parsed.definitions.find((d) => d.name === 'checked').observesParameter, false, 'a @NonNull parameter must not set observesParameter');
});

test('observes: an observer live code also calls has no finding', () => {
  const dir = writeTemp({
    'CalledObserver.java': `package com.example;

import jakarta.enterprise.event.Observes;

public class CalledObserver {
  public void run() { onStart(new StartupEvent()); }

  private void onStart(@Observes StartupEvent ev) { System.out.println("started"); }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  assert.equal(bySymbol(f, 'CalledObserver.java', 'onStart'), undefined, 'an observer called from live code must have no finding — the observer KEEP must not fire for a live method');
  assert.equal(bySymbol(f, 'CalledObserver.java', 'deadHelper').grade, 'SAFE', 'a genuinely dead method in the same file must still be SAFE');
});

test('observes: @Observes on the method itself is not the parameter flag', () => {
  const dir = writeTemp({
    'MethodAnnotated.java': `package com.example;

import jakarta.enterprise.event.Observes;

public class MethodAnnotated {
  public void run() { System.out.println("run"); }

  @Observes
  private void onStart(StartupEvent ev) { System.out.println("started"); }

  private void deadHelper() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  // The method-level annotation already keeps it KEEP via the
  // framework-invoked rule — but the parameter flag must be false,
  // so the two rules stay distinct.
  assert.equal(bySymbol(f, 'MethodAnnotated.java', 'onStart').grade, 'KEEP', 'a method annotated @Observes is KEEP via the framework-invoked rule');
  assert.match(bySymbol(f, 'MethodAnnotated.java', 'onStart').reason, /framework-invoked/, 'the reason must be the method-annotation rule, not the observer rule');
  assert.equal(bySymbol(f, 'MethodAnnotated.java', 'deadHelper').grade, 'SAFE');
  const parsed = parseTemp(dir, 'MethodAnnotated.java');
  assert.equal(parsed.definitions.find((d) => d.name === 'onStart').observesParameter, false, 'an annotation on the method itself must not set observesParameter');
});
