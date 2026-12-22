'use strict';

/**
 * Plugin-framework registration annotations.
 * The provider-annotation work registers providers a generated
 * META-INF/services file names; the plugin frameworks
 * register the same way through generated indexes no
 * checked-in file names:
 *
 * - PF4J @Extension (org.pf4j.Extension): the annotation
 *   processor publishes the class in
 *   META-INF/extensions.idx.
 * - NetBeans @ServiceProvider / @ServiceProviders
 *   (org.openide.util.lookup.*): the processor generates
 *   META-INF/services/<service>.
 * - Jenkins @Extension (hudson.Extension) and the variant
 *   plugin's @OptionalExtension: SezPoz indexes the
 *   class (or a static factory method / static field)
 *   under META-INF/annotations for automatic discovery.
 *
 * Measured first on
 * hidden_files/plugin-annotations-2026-12-22/ (31
 * packages at HEAD 4d6f136): every registering shape
 * reported the 11-finding no-annotation control against
 * the 7-finding registered shape (+4 false REVIEW:
 * provider class, interface, Helper cascade), 0 false
 * SAFE. After: registering packages match the registered
 * shape, controls are unchanged.
 *
 * Gates, mirroring the provider annotations' provenance discipline:
 * the real annotation (fully qualified, single-type,
 * wildcard or aliased import — a same-named local
 * annotation type or another package's import registers
 * nothing; a bare @Extension registers generically,
 * since PF4J and Jenkins share the name and register it
 * the same way); each framework's validity rule
 * (NetBeans' required service= naming a type the class
 * provides; a PF4J/Jenkins extension reaching an
 * ExtensionPoint through its supertype chain — an
 * unknown external supertype fails open, a chain visible
 * whole that never reaches one registers nothing — or
 * PF4J points= naming a provided type); a concrete
 * public class (nested only when static / non-inner);
 * not test, custom-set or not-compiled code. Jenkins
 * factory/field forms must be static and non-private.
 * The web analyzer registers no plugin extensions
 * (pinned in test/web-batch15.test.js, not ported — web
 * work is deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'plugin-entries');

const PF4J = /@Extension PF4J extension \(annotation processor publishes it in META-INF\/extensions\.idx\)/;
const NETBEANS = /@ServiceProviders? service provider \(annotation processor generates META-INF\/services\/Api\)/;
const JENKINS = /@(Optional)?Extension Jenkins extension( factory method| field)? \(SezPoz index registers it for automatic discovery\)/;

// entry: Provider registers with the named reason.
// control: nothing registers Provider; the provider chain
// cascades like a-control.
const REG = { total: 7, grades: { REVIEW: 4, SAFE: 3 } };
const CONTROL = { total: 11, grades: { REVIEW: 8, SAFE: 3 }, control: true };

const PACKAGES = {
  'a-control': { ...CONTROL },
  'b-pf4j': { ...REG, entry: PF4J },
  'c-pf4j-fq': { ...REG, entry: PF4J },
  'd-pf4j-wildcard': { ...REG, entry: PF4J },
  'e-pf4j-ordinal': { ...REG, entry: PF4J },
  'f-pf4j-points': { total: 8, grades: { REVIEW: 5, SAFE: 3 }, entry: PF4J },
  'g-pf4j-points-unrelated': { total: 12, grades: { REVIEW: 9, SAFE: 3 }, control: true },
  'h-pf4j-no-supertype': { ...CONTROL },
  'i-pf4j-fake-local': { total: 12, grades: { REVIEW: 9, SAFE: 3 }, control: true },
  'j-pf4j-other-package': { ...CONTROL },
  'k-pf4j-abstract': { ...CONTROL },
  'l-netbeans': { ...REG, entry: NETBEANS },
  'm-netbeans-providers': { ...REG, entry: NETBEANS },
  'n-netbeans-no-service': { ...CONTROL },
  'o-netbeans-unrelated': { total: 12, grades: { REVIEW: 9, SAFE: 3 }, control: true },
  'p-netbeans-fake-local': { total: 12, grades: { REVIEW: 9, SAFE: 3 }, control: true },
  'q-jenkins': { ...REG, entry: JENKINS },
  'r-jenkins-optional-attr': { ...REG, entry: JENKINS },
  's-jenkins-nested': {
    total: 9, grades: { REVIEW: 5, SAFE: 4 }, entry: JENKINS, nested: true,
  },
  't-jenkins-factory': { ...REG, entry: JENKINS, member: 'create' },
  'u-jenkins-field': { ...REG, entry: JENKINS, member: 'INSTANCE' },
  'v-jenkins-fake-local': { total: 12, grades: { REVIEW: 9, SAFE: 3 }, control: true },
  'w-optional-extension': { ...REG, entry: JENKINS },
  'x-jenkins-no-supertype': { ...CONTROL },
  'y-jenkins-external-base': { total: 8, grades: { REVIEW: 5, SAFE: 3 }, entry: JENKINS },
  'z-pf4j-plain-api': { ...CONTROL },
  'za-jenkins-plain-api': { ...CONTROL },
  'zb-pf4j-package-private': { ...CONTROL },
  'zc-jenkins-nested-nonstatic': {
    total: 13, grades: { REVIEW: 9, SAFE: 4 }, control: true, nested: true,
  },
  'zd-jenkins-factory-nonstatic': { ...CONTROL, classCredited: true },
  'ze-extension-bare': { ...REG, entry: JENKINS },
  'zf-pf4j-test': { total: 8, grades: { REVIEW: 2, SAFE: 2, KEEP: 4 }, noEntry: true },
  'zg-kotlin-pf4j': { ...REG, entry: PF4J, kotlin: true },
};

function symbolFinding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`plugin-entries ${pkg}: registration follows the framework`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const providerFile = spec.kotlin
      ? 'src/main/kotlin/com/example/Provider.kt'
      : 'src/main/java/com/example/Provider.java';
    const providerEntries = [...result.discovery.entries.entries()]
      .filter(([f]) => f.endsWith(spec.kotlin ? 'Provider.kt' : 'Provider.java'))
      .map(([, reason]) => reason);
    if (spec.entry) {
      assert.ok(providerEntries.some((r) => spec.entry.test(r)),
        `${pkg}: Provider must register, got ${providerEntries.join(' | ') || '(none)'}`);
      const providerSymbol = spec.nested ? 'Inner' : 'Provider';
      assert.equal(symbolFinding(result.findings, providerFile, providerSymbol), undefined,
        `${pkg}: the framework instantiates the extension by name — never a class finding`);
      assert.equal(symbolFinding(result.findings, 'src/main/java/com/example/Helper.java', 'help'), undefined,
        `${pkg}: what the extension's service method calls stays live`);
      if (spec.member) {
        assert.equal(symbolFinding(result.findings, providerFile, spec.member), undefined,
          `${pkg}: the registered ${spec.member} is framework-invoked — never a finding`);
      }
      const dead = symbolFinding(result.findings, providerFile, 'deadPrivate');
      assert.ok(dead && dead.grade === 'SAFE',
        `${pkg}: extension status keeps the class, never its dead private methods`);
    }
    if (spec.control) {
      assert.deepEqual(providerEntries, [], `${pkg}: nothing registers Provider`);
      const providerSymbol = spec.nested ? 'Inner' : 'Provider';
      if (!spec.classCredited) {
        const provider = symbolFinding(result.findings, providerFile, providerSymbol);
        assert.ok(provider && provider.grade === 'REVIEW',
          `${pkg}: the unregistered extension class stays REVIEW`);
      }
      const helper = symbolFinding(result.findings, 'src/main/java/com/example/Helper.java', 'help');
      assert.ok(helper && helper.grade === 'REVIEW'
        && /only used by definitions no live code reaches/.test(helper.reason),
      `${pkg}: the unregistered extension's helper cascades REVIEW`);
    }
    if (spec.noEntry) {
      assert.deepEqual(providerEntries, [], `${pkg}: nothing registers Provider`);
    }
  });
}
