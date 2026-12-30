'use strict';

/**
 * NestJS framework-invoked methods: Nest instantiates providers,
 * controllers, gateways, resolvers and modules through its DI
 * container and calls their handler, interface and lifecycle
 * methods itself, so none has an in-repo caller. Found on the
 * 2026-12-30 REVIEW hand-check (197 constructor REVIEW and 103
 * transform/intercept/serialize REVIEW in the nestjs bench).
 *
 * Two pieces: (1) TypeScript decorators now attach to definitions
 * — the TS grammar puts an exported class's and a method's
 * decorators beside the declaration, not inside it, so they
 * previously recorded none and no keepDecorators pack could keep
 * a TS handler; (2) frameworks/nestjs.json, gated on an
 * @nestjs/common dependency in the file's nearest package, keeps
 * handler methods by their own decorator, interface methods by
 * the implements clause (PipeTransform.transform,
 * NestInterceptor.intercept, ...), lifecycle/gateway hooks under
 * a stereotype class decorator, and the constructor of a
 * stereotype class. A helper method, a plain class's transform,
 * and the same shapes without the @nestjs/common gate still
 * grade normally; a decorated class gets no blanket keep, so an
 * unregistered @Injectable still surfaces.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'nest-entries');

const PACKAGES = {
  'a-controller': { total: 3, grades: { KEEP: 2, REVIEW: 1 } },
  'b-pipe': { total: 3, grades: { KEEP: 2, REVIEW: 1 } },
  'c-interceptor': { total: 1, grades: { KEEP: 1 } },
  'd-guard': { total: 1, grades: { KEEP: 1 } },
  'e-filter': { total: 2, grades: { KEEP: 2 } },
  'f-middleware': { total: 1, grades: { KEEP: 1 } },
  'g-lifecycle': { total: 3, grades: { KEEP: 2, REVIEW: 1 } },
  'h-module': { total: 2, grades: { KEEP: 2 } },
  'i-gateway': { total: 5, grades: { KEEP: 4, REVIEW: 1 } },
  'j-resolver': { total: 3, grades: { KEEP: 2, REVIEW: 1 } },
  'k-microservice': { total: 2, grades: { KEEP: 2 } },
  'l-schedule-event': { total: 3, grades: { KEEP: 2, REVIEW: 1 } },
  'm-scalar': { total: 3, grades: { KEEP: 2, REVIEW: 1 } },
  'n-plain-transform': { total: 2, grades: { REVIEW: 2 } },
  'o-no-nest-dep-pipe': { total: 2, grades: { REVIEW: 2 } },
  // Without the gate a @Get handler grades normally: the
  // Micronaut @Get in cdi-jaxrs.json is language-scoped to the
  // JVM, so it no longer leaks into TypeScript.
  'p-no-nest-dep-handler': { total: 1, grades: { REVIEW: 1 } },
  'q-dead-injectable': { total: 4, grades: { SAFE: 1, REVIEW: 2, KEEP: 1 } },
  'r-js-controller': { total: 3, grades: { KEEP: 2, REVIEW: 1 } },
  's-multiple-decorators': { total: 1, grades: { KEEP: 1 } },
  't-generic-implements': { total: 2, grades: { KEEP: 1, REVIEW: 1 } },
  'u-object-literal': { total: 1, grades: { REVIEW: 1 } },
  // The dead controller class surfaces REVIEW (Spring's
  // @Controller stereotype is language-scoped to the JVM, so it
  // earns no blanket keep in TypeScript) and the file grades
  // SAFE; only the handler method keeps.
  'v-dead-controller': { total: 3, grades: { SAFE: 1, REVIEW: 1, KEEP: 1 } },
  'w-abstract-injectable': { total: 2, grades: { KEEP: 1, REVIEW: 1 } },
  'x-query-param': { total: 1, grades: { KEEP: 1 } },
  'y-processor': { total: 2, grades: { KEEP: 2 } },
  'z-grpc': { total: 1, grades: { KEEP: 1 } },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`nest-entries ${pkg}`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
  });
}

test('nest-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});

test('nest-entries: the helper is the one REVIEW in a controller', () => {
  const dir = path.join(FIXTURE, 'a-controller');
  const result = scan(dir, {});
  const review = result.findings.filter((f) => f.grade === 'REVIEW');
  assert.equal(review.length, 1);
  assert.equal(review[0].symbol, 'helper');
  const ctor = result.findings.find((f) => f.symbol === 'constructor');
  assert.equal(ctor.grade, 'KEEP');
  assert.match(ctor.reason, /nestjs\.json/);
});
