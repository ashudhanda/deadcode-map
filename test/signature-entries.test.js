'use strict';

/**
 * Signature-only TypeScript method declarations: an interface or
 * object-type method (`transform(value: string): string;`), a
 * class overload signature, and a `declare class` method in a
 * .d.ts have no body — they are type contract, not code that can
 * be dead. Found on the 2026-12-30 REVIEW hand-check: 276 of
 * nestjs's REVIEW findings were methods in .interface. files and
 * umami's api-client overloads each reported three times (two
 * signatures plus the implementation). A signature now carries
 * no finding of its own, like a Java abstract/interface method
 * and a TypeScript abstract method; the interface/type finding
 * and the overload implementation finding still report. A real
 * method body — class, private, or object-literal — still flags.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'signature-entries');

const PACKAGES = {
  'a-interface-unused': { total: 2, grades: { SAFE: 1, REVIEW: 1 } },
  'b-interface-used': { total: 0, grades: {} },
  'c-type-literal-unused': { total: 2, grades: { SAFE: 1, REVIEW: 1 } },
  'd-class-overloads-unused': { total: 1, grades: { REVIEW: 1 } },
  'e-class-overloads-used': { total: 0, grades: {} },
  'f-private-overloads-unused': { total: 1, grades: { REVIEW: 1 } },
  'g-declare-class': { total: 2, grades: { KEEP: 2 } },
  'h-interface-getter-unused': { total: 2, grades: { SAFE: 1, REVIEW: 1 } },
  'i-interface-impl-unused': { total: 1, grades: { REVIEW: 1 } },
  'j-abstract-method-used': { total: 0, grades: {} },
  'k-function-overloads-unused': { total: 1, grades: { SAFE: 1 } },
  'l-dead-class-method': { total: 3, grades: { SAFE: 1, REVIEW: 2 } },
  'm-private-method-unused': { total: 1, grades: { REVIEW: 1 } },
  'n-object-literal-method-unused': { total: 1, grades: { REVIEW: 1 } },
  'o-interface-in-live-file': { total: 1, grades: { REVIEW: 1 } },
  'p-overloads-in-dead-file': { total: 3, grades: { SAFE: 1, REVIEW: 2 } },
  'q-constructor-signature-interface': { total: 2, grades: { SAFE: 1, REVIEW: 1 } },
  'r-call-signature-type': { total: 2, grades: { SAFE: 1, REVIEW: 1 } },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`signature-entries ${pkg}`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
  });
}

test('signature-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});

test('signature-entries: the overload implementation is the one finding', () => {
  const dir = path.join(FIXTURE, 'd-class-overloads-unused');
  const result = scan(dir, {});
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].symbol, 'get');
  assert.equal(result.findings[0].startLine, 4);
});
