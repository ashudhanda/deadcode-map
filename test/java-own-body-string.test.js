'use strict';

/**
 * Batch 46: a definition's own body does not count as a string
 * mention of itself.
 *
 * Research 2026-12-04 (Java recall, minor recall quirk): a method
 * whose own body contains its own name as a string literal was kept
 * REVIEW by its own string — CustomAnnotation.helper prints
 * "helper" — although nothing outside the method ever names it.
 * The string-mention check is a possible-reflective-use signal, and
 * a body can only invoke itself by a real call, never by naming
 * itself in a string. So a string literal inside the definition's
 * own range is excluded from that definition's stringMention; a
 * string anywhere else in the file still counts.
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcm-java-own-string-'));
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

test('own-body string: a method that prints its own name is SAFE, never REVIEW', () => {
  const dir = writeTemp({
    'SelfNamed.java': `package com.example;

public class SelfNamed {
  private void helper() { System.out.println("helper"); }

  private void deadPlain() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  const helper = bySymbol(f, 'SelfNamed.java', 'helper');
  assert.equal(helper.grade, 'SAFE', 'a method named only by a string in its own body must be SAFE');
  assert.match(helper.reason, /0 string mentions/, 'the reason must show no string mentions');
  assert.equal(bySymbol(f, 'SelfNamed.java', 'deadPlain').grade, 'SAFE', 'the control method must still be SAFE');
  const parsed = parseTemp(dir, 'SelfNamed.java');
  assert.equal(parsed.definitions.find((d) => d.name === 'helper').stringMention, false, 'the own-body string must not set stringMention');
  assert.equal(parsed.definitions.find((d) => d.name === 'deadPlain').stringMention, false, 'the control method must not carry stringMention either');
});

test('own-body string: a string in another method body naming the method still keeps it REVIEW', () => {
  const dir = writeTemp({
    'NamedElsewhere.java': `package com.example;

public class NamedElsewhere {
  public void run() { System.out.println("helper"); }

  private void helper() { System.out.println("work"); }

  private void deadPlain() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  const helper = bySymbol(f, 'NamedElsewhere.java', 'helper');
  assert.equal(helper.grade, 'REVIEW', 'a method named by a string outside its own body must be REVIEW');
  assert.match(helper.reason, /string literal/, 'the reason must be the string-mention rule');
  assert.equal(bySymbol(f, 'NamedElsewhere.java', 'deadPlain').grade, 'SAFE', 'a genuinely unmentioned dead method must still be SAFE');
  const parsed = parseTemp(dir, 'NamedElsewhere.java');
  assert.equal(parsed.definitions.find((d) => d.name === 'helper').stringMention, true, 'a string outside the body must set stringMention');
});

test('own-body string: a field whose initializer names itself is SAFE', () => {
  const dir = writeTemp({
    'SelfField.java': `package com.example;

public class SelfField {
  private String tag = "tag";

  private String live = "live";

  public String getLive() { return live; }

  private void deadPlain() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  assert.equal(bySymbol(f, 'SelfField.java', 'tag').grade, 'SAFE', 'a field named only by a string in its own initializer must be SAFE');
  assert.equal(bySymbol(f, 'SelfField.java', 'live'), undefined, 'a field read from live code must have no finding');
  assert.equal(bySymbol(f, 'SelfField.java', 'deadPlain').grade, 'SAFE', 'the control method must still be SAFE');
  const parsed = parseTemp(dir, 'SelfField.java');
  assert.equal(parsed.definitions.find((d) => d.name === 'tag').stringMention, false, 'the initializer string must not set stringMention for its own field');
});

test('own-body string: a string at class level naming the method keeps it REVIEW', () => {
  const dir = writeTemp({
    'ClassLevelString.java': `package com.example;

public class ClassLevelString {
  private String label = "helper";

  private void helper() { System.out.println("work"); }

  private void deadPlain() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  assert.equal(bySymbol(f, 'ClassLevelString.java', 'helper').grade, 'REVIEW', 'a method named by a string in another field initializer must be REVIEW');
  assert.match(bySymbol(f, 'ClassLevelString.java', 'helper').reason, /string literal/);
  assert.equal(bySymbol(f, 'ClassLevelString.java', 'label').grade, 'SAFE', 'the naming field itself is never read, so it must still be SAFE');
  assert.equal(bySymbol(f, 'ClassLevelString.java', 'deadPlain').grade, 'SAFE', 'a genuinely unmentioned dead method must still be SAFE');
});

test('own-body string: two methods naming each other from their own bodies are both REVIEW', () => {
  const dir = writeTemp({
    'CrossNamed.java': `package com.example;

public class CrossNamed {
  private void ping() { System.out.println("pong"); }

  private void pong() { System.out.println("ping"); }

  private void deadPlain() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  // Each name is mentioned from outside its own body, so the
  // exclusion is per definition, not per file.
  assert.equal(bySymbol(f, 'CrossNamed.java', 'ping').grade, 'REVIEW', 'a method named by a string in another method body must be REVIEW');
  assert.equal(bySymbol(f, 'CrossNamed.java', 'pong').grade, 'REVIEW', 'the other method must be REVIEW for the same reason');
  assert.equal(bySymbol(f, 'CrossNamed.java', 'deadPlain').grade, 'SAFE', 'a genuinely unmentioned dead method must still be SAFE');
  const parsed = parseTemp(dir, 'CrossNamed.java');
  assert.equal(parsed.definitions.find((d) => d.name === 'ping').stringMention, true, 'ping must be mentioned outside its own body');
  assert.equal(parsed.definitions.find((d) => d.name === 'pong').stringMention, true, 'pong must be mentioned outside its own body');
});

test('own-body string: a method named in its own body that live code also calls has no finding', () => {
  const dir = writeTemp({
    'CalledSelfNamed.java': `package com.example;

public class CalledSelfNamed {
  public void run() { helper(); }

  private void helper() { System.out.println("helper"); }

  private void deadPlain() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  assert.equal(bySymbol(f, 'CalledSelfNamed.java', 'helper'), undefined, 'a self-named method called from live code must have no finding — the exclusion must not surface a live method');
  assert.equal(bySymbol(f, 'CalledSelfNamed.java', 'deadPlain').grade, 'SAFE', 'a genuinely dead method must still be SAFE');
});

test('own-body string: a string in a lambda inside the method body does not keep it REVIEW', () => {
  const dir = writeTemp({
    'LambdaSelfNamed.java': `package com.example;

public class LambdaSelfNamed {
  private void helper() {
    Runnable r = () -> System.out.println("helper");
    System.out.println(r);
  }

  private void deadPlain() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  assert.equal(bySymbol(f, 'LambdaSelfNamed.java', 'helper').grade, 'SAFE', 'a string in a lambda inside the method body is still the method own body, so it must be SAFE');
  assert.equal(bySymbol(f, 'LambdaSelfNamed.java', 'deadPlain').grade, 'SAFE', 'the control method must still be SAFE');
  const parsed = parseTemp(dir, 'LambdaSelfNamed.java');
  assert.equal(parsed.definitions.find((d) => d.name === 'helper').stringMention, false, 'the lambda string must not set stringMention');
});

test('placement trap: a live-called method named by a string outside its body has no finding', () => {
  const dir = writeTemp({
    'CalledAndNamed.java': `package com.example;

public class CalledAndNamed {
  public void run() {
    System.out.println("helper");
    helper();
  }

  private void helper() { System.out.println("work"); }

  private void deadPlain() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  // The stringMention demotion sits before the arity liveness check
  // in the method tail (batch 41's placement trap): without the
  // arity guard the live-called helper grades REVIEW on the strength
  // of a string in its caller's body. A live-called method gets no
  // finding at all, however it is named.
  assert.equal(bySymbol(f, 'CalledAndNamed.java', 'helper'), undefined, 'a method live code calls must have no finding even when a string outside its body names it');
  assert.equal(bySymbol(f, 'CalledAndNamed.java', 'deadPlain').grade, 'SAFE', 'a genuinely unmentioned dead method must still be SAFE');
});

test('placement trap: a live-called method named by a string in another file has no finding', () => {
  const dir = writeTemp({
    'CrossNamed.java': `package com.example;

public class CrossNamed {
  public void run() { helper(); }

  private void helper() { System.out.println("work"); }

  private void deadPlain() { System.out.println("dead"); }
}
`,
    'other/Other.java': `package com.example;

public class Other {
  public void run() { System.out.println("helper"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  // The cross-file string mention (stringElsewhere) is the same trap
  // in the same tail: it fires before the arity check, so a
  // live-called helper grades REVIEW on a string in another file.
  assert.equal(bySymbol(f, 'CrossNamed.java', 'helper'), undefined, 'a method live code calls must have no finding even when another file names it in a string');
  assert.equal(bySymbol(f, 'CrossNamed.java', 'deadPlain').grade, 'SAFE', 'a genuinely unmentioned dead method must still be SAFE');
});

test('placement trap: a live-called method in a framework-annotated class has no finding', () => {
  const dir = writeTemp({
    'FwCalled.java': `package com.example;

@Service
public class FwCalled {
  public void run() { helper(); }

  private void helper() { System.out.println("work"); }

  private void deadPlain() { System.out.println("dead"); }
}
`,
  });
  const f = scan(dir, { javaSafe: true }).findings;
  // The framework-class demotion is the third instance of the same
  // trap: it fires before the arity check, so a live-called helper
  // in a @Service class grades REVIEW. A live-called method gets no
  // finding at all; the annotation still demotes a genuinely dead
  // member (pinned by the framework-pack tests).
  assert.equal(bySymbol(f, 'FwCalled.java', 'helper'), undefined, 'a method live code calls must have no finding even in a framework-annotated class');
  assert.equal(bySymbol(f, 'FwCalled.java', 'deadPlain').grade, 'REVIEW', 'a genuinely dead method in the annotated class must still be REVIEW');
  assert.match(bySymbol(f, 'FwCalled.java', 'deadPlain').reason, /@Service/, 'the dead method must still be demoted by the framework-class rule');
});
