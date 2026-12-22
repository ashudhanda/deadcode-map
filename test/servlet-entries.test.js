'use strict';

/**
 * Batch 149: servlet annotation registration and shipped
 * web-fragment.xml reading. The container scans
 * WEB-INF/classes and WEB-INF/lib jars for @WebServlet /
 * @WebFilter / @WebListener classes and instantiates them
 * by annotation, exactly like the web.xml classes batch 147
 * registers — but no reader looked at the annotations, and
 * a shipped META-INF/web-fragment.xml registered nothing.
 *
 * Measured first on
 * hidden_files/servlet-annotations-measure-2026-12-22/ (17
 * packages at HEAD 5b70169): every annotated component
 * graded +3 false REVIEW (the class finding plus the
 * Helper class/help cascade), 0 false SAFE, identically in
 * war, jar, no-build, Spring Boot with and without
 * @ServletComponentScan, fully-qualified and Gradle
 * shapes; the web-fragment package reported the same 12
 * against the 9-finding web.xml control. After: b/e/g/n/
 * p/q 12 -> 9, c 13 -> 10, d 11 -> 8, h/i 13 -> 10 (the
 * SpringBootApplication KEEP stays), o 12 -> 9;
 * f (metadata-complete), j (local fake annotation),
 * k (name-only, no URL pattern), l (test root) and
 * m (abstract) unchanged.
 *
 * Registration is main-class-shaped (class finding
 * suppressed, non-private methods cascade roots, private
 * members grade normally — deadPrivate stays SAFE) and
 * packaging-blind: a jar may land in WEB-INF/lib and an
 * embedded container is unprovable statically, so
 * over-credit only hides REVIEWs (the batch-142
 * precedent). It is gated on what the source proves:
 * jakarta/javax servlet.annotation provenance (single-type,
 * wildcard or fully-qualified; a same-named local
 * annotation type or another package's import registers
 * nothing), a URL mapping for servlet/filter, a concrete
 * top-level class, not test/custom-set/not-compiled code,
 * and no proven metadata-complete="true" on the module's
 * effective web.xml or a shipped web fragment.
 * Descriptor-declared classes still register under
 * metadata-complete — it stops scanning, not the
 * descriptor. A shipped fragment (effective resource
 * roots, module-root META-INF, no-build
 * src/main/resources, an assembly descriptor shipping it
 * to META-INF) registers its classes like a web.xml; an
 * unshipped fragment (docs, a replaced resource root)
 * registers nothing. The web analyzer reads no build
 * files and no annotations for this (batch149 pin in
 * test/web-batch15.test.js, not ported — web work is
 * deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'servlet-entries');

// entry: Boot registers with a reason matching the regex.
// control: nothing registers Boot; the Helper chain
// cascades exactly like an unregistered component.
const SERVLET = { total: 9, grades: { REVIEW: 6, SAFE: 3 }, entry: /@WebServlet servlet component/ };
const FILTER = { total: 10, grades: { REVIEW: 7, SAFE: 3 }, entry: /@WebFilter servlet component/ };
const CONTROL = { total: 12, grades: { REVIEW: 9, SAFE: 3 }, control: true };

const PACKAGES = {
  'a-webxml-control': { total: 9, grades: { REVIEW: 6, SAFE: 3 }, entry: /web\.xml \(src\/main\/webapp\) <servlet-class>/ },
  'b-webservlet-war': { ...SERVLET },
  'c-webfilter-war': { ...FILTER },
  'd-weblistener-war': { total: 8, grades: { REVIEW: 5, SAFE: 3 }, entry: /@WebListener servlet component/ },
  'e-webservlet-jar': { ...SERVLET },
  'f-webservlet-metadata-complete': { ...CONTROL },
  'g-webservlet-nobuild': { ...SERVLET },
  'h-webservlet-spring-scan': { total: 10, grades: { REVIEW: 6, SAFE: 3, KEEP: 1 }, entry: SERVLET.entry },
  'i-webservlet-spring-noscan': { total: 10, grades: { REVIEW: 6, SAFE: 3, KEEP: 1 }, entry: SERVLET.entry },
  'j-fake-webservlet-annotation': { total: 13, grades: { REVIEW: 10, SAFE: 3 }, control: true },
  'k-webservlet-no-urlpattern': { ...CONTROL },
  'l-webservlet-test': { total: 10, grades: { REVIEW: 4, SAFE: 2, KEEP: 4 }, testRoot: true },
  'm-webservlet-abstract': { ...CONTROL },
  'n-webservlet-fully-qualified': { ...SERVLET },
  'o-webfragment-declares': { total: 9, grades: { REVIEW: 6, SAFE: 3 }, entry: /web-fragment\.xml \(<servlet-class> in src\/main\/resources\)/ },
  'p-webservlet-gradle-war': { ...SERVLET },
  'q-webservlet-gradle-nowar': { ...SERVLET },
  'r-javax-webservlet': { ...SERVLET },
  's-wildcard-import': { ...SERVLET },
  't-urlpatterns-array': { ...SERVLET },
  'u-filter-servletnames': { ...FILTER },
  'v-empty-value': { ...CONTROL },
  'w-fake-imported-annotation': { total: 13, grades: { REVIEW: 10, SAFE: 3 }, control: true },
  'x-metadata-complete-declared': { total: 9, grades: { REVIEW: 6, SAFE: 3 }, entry: /web\.xml \(src\/main\/webapp\) <servlet-class>/ },
  'y-fragment-gradle': { total: 9, grades: { REVIEW: 6, SAFE: 3 }, entry: /web-fragment\.xml \(<servlet-class> in src\/main\/resources\)/ },
  'z-fragment-nobuild': { total: 9, grades: { REVIEW: 6, SAFE: 3 }, entry: /web-fragment\.xml \(<servlet-class> in src\/main\/resources\)/ },
  'aa-fragment-module-root': { total: 9, grades: { REVIEW: 6, SAFE: 3 }, entry: /web-fragment\.xml \(<servlet-class> in module root\)/ },
  'ab-fragment-docs-control': { ...CONTROL },
  'ac-fragment-replaced-resources': { ...CONTROL },
  'ad-fragment-metadata-complete': { ...CONTROL },
  'ae-fragment-declares-and-annotation': { total: 9, grades: { REVIEW: 6, SAFE: 3 }, entry: /web-fragment\.xml \(<servlet-class> in src\/main\/resources\)/ },
  'af-nested-servlet': { total: 16, grades: { REVIEW: 13, SAFE: 3 }, control: true },
  'ag-custom-set-servlet': { total: 13, grades: { REVIEW: 6, SAFE: 7 }, noEntry: true },
  'ah-excluded-servlet': { total: 13, grades: { REVIEW: 6, SAFE: 7 }, noEntry: true },
  'ai-gradle-metadata-complete': { ...CONTROL },
  'aj-ant-metadata-complete': { ...CONTROL },
  'ak-assembly-fragment': { total: 9, grades: { REVIEW: 6, SAFE: 3 }, entry: /web-fragment\.xml \(<servlet-class>\) via assembly descriptor <file>/ },
};

function symbolFinding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`servlet-entries ${pkg}: registration follows the container`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const bootEntries = [...result.discovery.entries.entries()]
      .filter(([f]) => f.endsWith('Boot.java'))
      .map(([, reason]) => reason);
    if (spec.entry) {
      assert.ok(bootEntries.some((r) => spec.entry.test(r)),
        `${pkg}: Boot must register, got ${bootEntries.join(' | ') || '(none)'}`);
      assert.equal(symbolFinding(result.findings, 'src/main/java/com/example/Boot.java', 'Boot'), undefined,
        `${pkg}: the container instantiates Boot by name — never a class finding`);
      assert.equal(symbolFinding(result.findings, 'src/main/java/com/example/Helper.java', 'help'), undefined,
        `${pkg}: what the lifecycle method calls stays live`);
      const dead = symbolFinding(result.findings, 'src/main/java/com/example/Boot.java', 'deadPrivate');
      assert.ok(dead && dead.grade === 'SAFE',
        `${pkg}: component status keeps the class, never its dead private methods`);
    }
    if (spec.control) {
      assert.deepEqual(bootEntries, [], `${pkg}: nothing registers Boot`);
      const boot = symbolFinding(result.findings, 'src/main/java/com/example/Boot.java', 'Boot');
      assert.ok(boot && boot.grade === 'REVIEW',
        `${pkg}: the unregistered component class stays REVIEW`);
      const helper = symbolFinding(result.findings, 'src/main/java/com/example/Helper.java', 'help');
      assert.ok(helper && helper.grade === 'REVIEW'
        && /only used by definitions no live code reaches/.test(helper.reason),
      `${pkg}: the unregistered component's helper cascades REVIEW`);
    }
    if (spec.noEntry || spec.testRoot) {
      assert.deepEqual(bootEntries, [], `${pkg}: nothing registers Boot`);
    }
  });
}
