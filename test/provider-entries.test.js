'use strict';

/**
 * Batch 150: ServiceLoader provider registration beyond the
 * checked-in services file. Batch 148 registers providers a
 * shipped META-INF/services file names, but the two other
 * ways a provider is registered name it nowhere a file
 * reader looks:
 *
 * - @AutoService (Google Auto) and @MetaInfServices
 *   (metainf-services) annotation processors GENERATE the
 *   META-INF/services/<service> file at compile time; the
 *   generated file is build output, never checked in.
 * - A JPMS module-info `provides <service> with <provider>`
 *   directive is the module system's services file;
 *   ServiceLoader instantiates the provider from the module
 *   descriptor (junit5's engine/console/launcher modules
 *   declare provides directives; moshi's KSP provider is a
 *   Kotlin @AutoService class).
 *
 * Measured first on
 * hidden_files/provider-registration-2026-12-22/ (28
 * packages at HEAD ffb358d): every annotated or
 * provides-named provider reported 11 findings against the
 * 7-finding shipped-services control (+4 false REVIEW:
 * provider class, service interface, Helper cascade), 0
 * false SAFE. After: registering packages match the
 * services control, controls are unchanged.
 *
 * Gates, mirroring batch 149's provenance discipline: the
 * real annotation (fully qualified, single-type, wildcard
 * or aliased import — a same-named local annotation type
 * or another package's import registers nothing);
 * @AutoService's required value must name a service the
 * class provides through its supertype chain (the
 * processor errors otherwise; an unknown external
 * supertype fails open), @MetaInfServices without a value
 * needs a supertype to infer from; a concrete public class
 * (nested only when static / non-inner); not test,
 * custom-set or not-compiled code. JPMS: only a descriptor
 * the build compiles (declared main root, src/main layout,
 * src/ or module root) registers, providers resolve inside
 * its module, `uses` and docs/test descriptors register
 * nothing. The web analyzer registers no providers (pinned
 * in test/web-batch15.test.js, not ported — web work is
 * deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'provider-entries');

const AUTO = /@AutoService service provider \(annotation processor generates META-INF\/services\/Api\)/;
const META = /@MetaInfServices service provider \(annotation processor generates META-INF\/services\/Api\)/;
const JPMS = /JPMS service provider \(module-info provides com\.example\.Api with com\.example\.Provider\)/;

// entry: Provider registers with the named reason.
// control: nothing registers Provider; the provider chain
// cascades like a-control.
const REG = { total: 7, grades: { REVIEW: 4, SAFE: 3 } };
const CONTROL = { total: 11, grades: { REVIEW: 8, SAFE: 3 }, control: true };

const PACKAGES = {
  'a-control': { ...CONTROL },
  'b-autoservice': { ...REG, entry: AUTO },
  'c-autoservice-fq': { ...REG, entry: AUTO },
  'd-autoservice-value-array': { ...REG, entry: AUTO },
  'e-autoservice-no-value': { ...CONTROL },
  'f-fake-local-autoservice': { total: 12, grades: { REVIEW: 9, SAFE: 3 }, control: true },
  'g-other-package-autoservice': { ...CONTROL },
  'h-autoservice-abstract': { ...CONTROL },
  'i-metainf-services': { ...REG, entry: META },
  'j-metainf-value': { ...REG, entry: META },
  'k-jpms-provides': { ...REG, entry: JPMS },
  'l-jpms-uses-only': { ...CONTROL },
  'm-jpms-docs': { ...CONTROL },
  'n-jpms-multi': { total: 6, grades: { REVIEW: 3, SAFE: 3 }, entry: JPMS },
  'o-autoservice-nobuild': { ...REG, entry: AUTO },
  'p-autoservice-gradle': { ...REG, entry: AUTO },
  'q-autoservice-wildcard': { ...REG, entry: AUTO },
  'r-services-control': {
    ...REG,
    entry: /ServiceLoader provider \(META-INF\/services\/com\.example\.Api in src\/main\/resources\)/,
  },
  's-autoservice-test': { total: 8, grades: { REVIEW: 2, SAFE: 2, KEEP: 4 }, noEntry: true },
  't-autoservice-nested': { total: 8, grades: { REVIEW: 4, SAFE: 4 }, entry: AUTO, nested: true },
  'u-jpms-test-moduleinfo': { ...CONTROL },
  'v-autoservice-unrelated-value': { ...CONTROL },
  'w-kotlin-autoservice': {
    total: 7, grades: { REVIEW: 5, SAFE: 2 }, entry: AUTO, kotlin: true,
  },
  'x-autoservice-indirect': { ...REG, entry: AUTO },
  'y-kotlin-alias': {
    total: 7, grades: { REVIEW: 5, SAFE: 2 }, entry: AUTO, kotlin: true,
  },
  'z-jpms-nested': {
    total: 8,
    grades: { REVIEW: 4, SAFE: 4 },
    entry: /JPMS service provider \(module-info provides com\.example\.Api with com\.example\.Provider\.Inner\)/,
    nested: true,
  },
  'aa-jpms-src-moduleinfo': { ...REG, entry: JPMS },
  'ab-kotlin-fake': { total: 13, grades: { REVIEW: 11, SAFE: 2 }, control: true, kotlin: true },
  // A subproject descriptor with no build file of its own
  // (junit5's renamed-build-file shape): the layout names
  // the module.
  'ac-jpms-subproject': {
    ...REG, entry: JPMS, file: 'sub/src/main/java/com/example/Provider.java',
    helper: 'sub/src/main/java/com/example/Helper.java',
    api: 'sub/src/main/java/com/example/Api.java',
  },
};

function symbolFinding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`provider-entries ${pkg}: registration follows the platform`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const providerFile = spec.file || (spec.kotlin
      ? 'src/main/kotlin/com/example/Provider.kt'
      : 'src/main/java/com/example/Provider.java');
    const providerEntries = [...result.discovery.entries.entries()]
      .filter(([f]) => f.endsWith(spec.kotlin ? 'Provider.kt' : 'Provider.java'))
      .map(([, reason]) => reason);
    if (spec.entry) {
      assert.ok(providerEntries.some((r) => spec.entry.test(r)),
        `${pkg}: Provider must register, got ${providerEntries.join(' | ') || '(none)'}`);
      const providerSymbol = spec.nested ? 'Inner' : 'Provider';
      assert.equal(symbolFinding(result.findings, providerFile, providerSymbol), undefined,
        `${pkg}: the platform instantiates the provider by name — never a class finding`);
      assert.equal(symbolFinding(result.findings, spec.helper || 'src/main/java/com/example/Helper.java', 'help'), undefined,
        `${pkg}: what the provider's service method calls stays live`);
      assert.equal(symbolFinding(result.findings, spec.api || 'src/main/java/com/example/Api.java', 'Api'), undefined,
        `${pkg}: the service interface stays live through the provider`);
      const dead = symbolFinding(result.findings, providerFile, 'deadPrivate');
      assert.ok(dead && (spec.kotlin ? dead.grade === 'REVIEW' : dead.grade === 'SAFE'),
        `${pkg}: provider status keeps the class, never its dead private methods`);
    }
    if (spec.control) {
      assert.deepEqual(providerEntries, [], `${pkg}: nothing registers Provider`);
      const provider = symbolFinding(result.findings, providerFile, 'Provider');
      assert.ok(provider && provider.grade === 'REVIEW',
        `${pkg}: the unregistered provider class stays REVIEW`);
      const helper = symbolFinding(result.findings, 'src/main/java/com/example/Helper.java', 'help');
      assert.ok(helper && helper.grade === 'REVIEW'
        && /only used by definitions no live code reaches/.test(helper.reason),
      `${pkg}: the unregistered provider's helper cascades REVIEW`);
    }
    if (spec.noEntry) {
      assert.deepEqual(providerEntries, [], `${pkg}: nothing registers Provider`);
    }
  });
}
