'use strict';

/**
 * Stapler databinding and web methods. Jenkins constructs
 * a Describable through its single public
 * @DataBoundConstructor (org.kohsuke.stapler) and then
 * calls its public @DataBoundSetter methods for the
 * optional fields — form submission, Pipeline steps and
 * Configuration-as-Code all reach them reflectively. A
 * public @WebMethod is bound to HTTP by name and a public
 * @JavaScriptMethod (org.kohsuke.stapler.bind) is callable
 * from client-side JavaScript proxies.
 *
 * Measured first on
 * hidden_files/stapler-databound-2026-12-23/ (9 packages
 * at HEAD ca0af83): the databound class reported the
 * 11-finding unannotated control, the web-method shapes
 * kept their method and Helper cascade REVIEW, and a
 * nested @Extension DescriptorImpl registered the file
 * without rooting the outer class's databound members,
 * 0 false SAFE.
 *
 * Gates mirror the provider annotations' provenance
 * discipline (fully qualified, single-type, wildcard or
 * bare; a same-named local annotation, javax.jws
 * @WebMethod or JavaScriptMethod imported from
 * org.kohsuke.stapler instead of .bind registers
 * nothing). Databinding registers main-class-shaped only
 * on a concrete public class (nested only static) with a
 * public constructor; a lone @DataBoundSetter registers
 * nothing. A web method must be public and non-static;
 * its owner is reached by URL traversal, so it need not
 * be instantiable by name. The bare doXxx convention and
 * @RequirePOST alone register nothing — dispatch needs a
 * URL-reachable object plus routability rules a scan
 * cannot prove. Framework-invoked parameters are form
 * fields bound by name, never unused-parameter findings.
 * The web analyzer registers none of these (pinned in
 * test/web-batch15.test.js, not ported — web work is
 * deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'stapler-entries');

const DATABOUND = /@DataBoundConstructor Stapler databinding \(Jenkins constructs it from form and Pipeline data\)/;
const WEB_METHOD = /@WebMethod Stapler web method \(bound to HTTP by name\)/;
const EXTENSION = /@Extension Jenkins extension \(SezPoz index registers it for automatic discovery\)/;
const JS_METHOD = /@JavaScriptMethod Stapler JavaScript method \(callable from client-side proxies\)/;

// entry: Provider registers with the named reason, the
// annotated members are framework-invoked, Helper stays
// live. control: nothing registers Provider.
const REG = { total: 6, grades: { REVIEW: 3, SAFE: 3 } };
const CONTROL = { total: 13, grades: { REVIEW: 10, SAFE: 3 }, control: true };
const WEB_CONTROL = { total: 10, grades: { REVIEW: 7, SAFE: 3 }, control: true };

const PACKAGES = {
  'a-control': { ...CONTROL },
  'b-databound': { ...REG, entry: DATABOUND, methods: ['constructor', 'setTimeout', 'name', 't'] },
  'c-databound-fq': { ...REG, entry: DATABOUND, methods: ['constructor', 'setTimeout'] },
  'd-databound-wildcard': { ...REG, entry: DATABOUND, methods: ['constructor', 'setTimeout'] },
  'e-databound-bare': { ...REG, entry: DATABOUND, methods: ['constructor', 'setTimeout'] },
  'f-fake-local': { total: 15, grades: { REVIEW: 12, SAFE: 3 }, control: true },
  'g-other-package': { ...CONTROL },
  'h-setter-only': { total: 14, grades: { REVIEW: 10, SAFE: 4 }, control: true },
  'i-private-ctor': { total: 11, grades: { REVIEW: 7, SAFE: 3, KEEP: 1 }, control: true },
  'j-abstract': { ...CONTROL },
  'k-package-private': { ...CONTROL },
  'l-nested-static': { total: 8, grades: { REVIEW: 4, SAFE: 4 }, entry: DATABOUND, methods: ['constructor', 'setTimeout'], nested: true },
  'm-nested-inner': { total: 15, grades: { REVIEW: 11, SAFE: 4 }, control: true },
  'n-descriptor-extension': { ...REG, entry: EXTENSION, methods: ['constructor', 'setTimeout'] },
  'o-webmethod': { ...REG, entry: WEB_METHOD, methods: ['doConfigDotXml'] },
  'p-webmethod-fq': { ...REG, entry: WEB_METHOD, methods: ['doIndex'] },
  'q-javascript-method': { ...REG, entry: JS_METHOD, methods: ['checkName'] },
  'r-javascript-wrong-package': { ...WEB_CONTROL },
  's-webmethod-jaxws': { ...WEB_CONTROL },
  't-webmethod-private': { total: 8, grades: { REVIEW: 4, SAFE: 3, KEEP: 1 }, control: true },
  'u-databound-test': { total: 11, grades: { REVIEW: 4, SAFE: 2, KEEP: 5 }, noEntry: true },
  'v-setter-private': { total: 8, grades: { REVIEW: 4, SAFE: 3, KEEP: 1 }, entry: DATABOUND, methods: ['constructor'] },
  'w-do-convention': { ...WEB_CONTROL },
  'x-require-post': { ...WEB_CONTROL },
  'y-webmethod-bare': { ...REG, entry: WEB_METHOD, methods: ['doIndex'] },
  'z-databound-unused-params': { ...REG, entry: DATABOUND, methods: ['constructor', 'setTimeout', 'name', 't'] },
};

function symbolFinding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`stapler-entries ${pkg}: registration follows Stapler`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const providerFile = 'src/main/java/com/example/Provider.java';
    const providerEntries = [...result.discovery.entries.entries()]
      .filter(([f]) => f.endsWith('Provider.java'))
      .map(([, reason]) => reason);
    if (spec.entry) {
      assert.ok(providerEntries.some((r) => spec.entry.test(r)),
        `${pkg}: Provider must register, got ${providerEntries.join(' | ') || '(none)'}`);
      assert.equal(symbolFinding(result.findings, providerFile, spec.nested ? 'Inner' : 'Provider'),
        undefined, `${pkg}: Stapler reaches the class by name — never a class finding`);
      assert.equal(symbolFinding(result.findings, 'src/main/java/com/example/Helper.java', 'help'),
        undefined, `${pkg}: what the registered members call stays live`);
      for (const method of spec.methods || []) {
        assert.equal(symbolFinding(result.findings, providerFile, method), undefined,
          `${pkg}: the framework-invoked ${method} is never a finding`);
      }
      const dead = symbolFinding(result.findings, providerFile, 'deadPrivate');
      assert.ok(dead && dead.grade === 'SAFE',
        `${pkg}: registration does not hide the dead private method`);
    }
    if (spec.control) {
      assert.deepEqual(providerEntries, [], `${pkg}: nothing registers Provider`);
      const provider = symbolFinding(result.findings, providerFile, 'Provider');
      assert.ok(provider && provider.grade === 'REVIEW',
        `${pkg}: the unregistered class stays REVIEW`);
    }
    if (spec.noEntry) {
      assert.deepEqual(providerEntries, [], `${pkg}: nothing registers Provider`);
    }
  });
}
