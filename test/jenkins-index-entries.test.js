'use strict';

/**
 * Jenkins SezPoz indexes beyond @Extension.
 * @Initializer / @Terminator (hudson.init) are invoked at
 * startup / shutdown, @CLIMethod / @CLIResolver
 * (hudson.cli.declarative) expose a method as a CLI command
 * and resolve the instance it runs on, and
 * @OptionHandlerExtension (hudson.cli.declarative)
 * auto-discovers an OptionHandler class — all discovered
 * from the SezPoz index under META-INF/annotations, so no
 * checked-in file or caller names them.
 *
 * Measured first on
 * hidden_files/jenkins-index-2026-12-23/ (32 packages at
 * HEAD d5d8c9c): every registering shape reported the
 * 12-finding unannotated control (+4 false REVIEW: the
 * class, the annotated method, the Helper cascade), 0
 * false SAFE. @Symbol (org.jenkinsci.Symbol) is not a
 * registration — it names an extension for DSL lookup and
 * discovery stays @Extension's job — and CLICommand is an
 * ExtensionPoint class, not an annotation; both are
 * pinned as controls here.
 *
 * Gates, mirroring the provider annotations' provenance
 * discipline: the real annotation (fully qualified,
 * single-type, wildcard or bare — a same-named local
 * annotation type or another package's import registers
 * nothing); each index's validity rule (an
 * initializer/terminator is static, or an instance method
 * on a class @Extension already registers; a @CLIMethod
 * needs its command name; a @CLIResolver is static and
 * returns the instance it resolves; an option handler
 * reaches OptionHandler through its supertype chain —
 * unknown external supertype fails open, a chain visible
 * whole that never reaches one registers nothing — and
 * may be package-private nested, the shape Jenkins core
 * itself uses); not test code. The web analyzer registers
 * none of these (pinned in test/web-batch15.test.js, not
 * ported — web work is deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'jenkins-index-entries');

const INITIALIZER = /@Initializer Jenkins initializer \(SezPoz index registers it to run at startup\)/;
const TERMINATOR = /@Terminator Jenkins terminator \(SezPoz index registers it to run at shutdown\)/;
const CLI_METHOD = /@CLIMethod Jenkins CLI command \(SezPoz index registers it for automatic discovery\)/;
const CLI_RESOLVER = /@CLIResolver Jenkins CLI resolver \(SezPoz index registers it for automatic discovery\)/;
const OPTION_HANDLER = /@OptionHandlerExtension Jenkins option handler \(SezPoz index registers it for automatic discovery\)/;
const EXTENSION = /@Extension Jenkins extension \(SezPoz index registers it for automatic discovery\)/;

// entry: Provider registers with the named reason, the
// annotated method is framework-invoked, Helper stays live.
// control: nothing registers Provider.
const REG = { total: 8, grades: { REVIEW: 5, SAFE: 3 } };
const CONTROL = { total: 12, grades: { REVIEW: 9, SAFE: 3 }, control: true };

const PACKAGES = {
  'a-control': { ...CONTROL },
  'b-initializer': { ...REG, entry: INITIALIZER, method: 'init' },
  'c-initializer-fq': { ...REG, entry: INITIALIZER, method: 'init' },
  'd-initializer-wildcard': { ...REG, entry: INITIALIZER, method: 'init' },
  'e-initializer-args': { ...REG, entry: INITIALIZER, method: 'init' },
  'f-terminator': { ...REG, entry: TERMINATOR, method: 'init' },
  'g-initializer-instance-extension': { ...REG, entry: EXTENSION, method: 'init' },
  'h-initializer-instance-plain': { ...CONTROL },
  'i-initializer-private': { total: 10, grades: { REVIEW: 6, SAFE: 3, KEEP: 1 }, control: true },
  'j-initializer-fake-local': { total: 13, grades: { REVIEW: 10, SAFE: 3 }, control: true },
  'k-initializer-other-package': { ...CONTROL },
  'l-climethod-static': { ...REG, entry: CLI_METHOD, method: 'runCli' },
  'm-climethod-instance': { ...REG, entry: CLI_METHOD, method: 'runCli' },
  'n-climethod-no-name': { ...CONTROL },
  'o-climethod-empty-name': { ...CONTROL },
  'p-cliresolver': { ...REG, entry: CLI_RESOLVER, method: 'resolve' },
  'q-cliresolver-instance': { total: 11, grades: { REVIEW: 8, SAFE: 3 }, control: true, classLive: true },
  'r-cliresolver-void': { ...CONTROL },
  's-option-handler': { total: 9, grades: { REVIEW: 6, SAFE: 3 }, entry: OPTION_HANDLER },
  't-option-handler-nested': { total: 10, grades: { REVIEW: 7, SAFE: 3 }, entry: OPTION_HANDLER, nested: true },
  'u-option-handler-plain-api': { ...CONTROL },
  'v-option-handler-fake-local': { total: 13, grades: { REVIEW: 10, SAFE: 3 }, control: true },
  'w-symbol-only': { ...CONTROL },
  'x-symbol-extension': { ...REG, entry: EXTENSION },
  'y-initializer-test': { total: 10, grades: { REVIEW: 4, SAFE: 2, KEEP: 4 }, noEntry: true },
  'z-initializer-bare': { ...REG, entry: INITIALIZER, method: 'init' },
  'za-climethod-fq': { ...REG, entry: CLI_METHOD, method: 'runCli' },
  'zb-initializer-abstract-owner': { ...REG, entry: INITIALIZER, method: 'init' },
  'zc-climethod-private': { total: 10, grades: { REVIEW: 6, SAFE: 3, KEEP: 1 }, control: true },
  'zd-option-handler-abstract': { ...CONTROL },
  'ze-terminator-instance-extension': { ...REG, entry: EXTENSION, method: 'init' },
  'zf-cliresolver-fake-local': { ...CONTROL, classLive: true },
};

function symbolFinding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`jenkins-index-entries ${pkg}: registration follows the index`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const providerFile = spec.nested
      ? 'src/main/java/com/example/Outer.java'
      : 'src/main/java/com/example/Provider.java';
    const providerEntries = [...result.discovery.entries.entries()]
      .filter(([f]) => f.endsWith(spec.nested ? 'Outer.java' : 'Provider.java'))
      .map(([, reason]) => reason);
    if (spec.entry) {
      assert.ok(providerEntries.some((r) => spec.entry.test(r)),
        `${pkg}: Provider must register, got ${providerEntries.join(' | ') || '(none)'}`);
      assert.equal(symbolFinding(result.findings, providerFile, 'Provider'), undefined,
        `${pkg}: Jenkins loads the class by name — never a class finding`);
      assert.equal(symbolFinding(result.findings, 'src/main/java/com/example/Helper.java', 'help'), undefined,
        `${pkg}: what the registered method calls stays live`);
      if (spec.method) {
        assert.equal(symbolFinding(result.findings, providerFile, spec.method), undefined,
          `${pkg}: the indexed ${spec.method} method is framework-invoked — never a finding`);
      }
      const dead = symbolFinding(result.findings, providerFile, 'deadPrivate');
      assert.ok(dead && dead.grade === 'SAFE',
        `${pkg}: registration does not hide the dead private method`);
    }
    if (spec.control) {
      assert.deepEqual(providerEntries, [], `${pkg}: nothing registers Provider`);
      if (!spec.classLive) {
        const provider = symbolFinding(result.findings, providerFile, 'Provider');
        assert.ok(provider && provider.grade === 'REVIEW',
          `${pkg}: the unregistered class stays REVIEW`);
      }
    }
    if (spec.noEntry) {
      assert.deepEqual(providerEntries, [], `${pkg}: nothing registers Provider`);
    }
  });
}
