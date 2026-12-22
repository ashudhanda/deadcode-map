'use strict';

/**
 * OSGi Declarative Services component registration.
 * @Component (org.osgi.service.component.annotations) is
 * processed at build time into an OSGI-INF component
 * descriptor the Service Component Runtime reads; the
 * legacy Apache Felix SCR annotations
 * (org.apache.felix.scr.annotations, service declared by a
 * separate @Service) and bnd's own
 * (aQute.bnd.annotation.component, provide=) generate the
 * same descriptor. No checked-in file names the component.
 *
 * Measured first on
 * hidden_files/osgi-component-2026-12-23/ (27 packages at
 * HEAD fe049b2): the @Component name already earns a
 * Spring-stereotype KEEP for the class, but no entry —
 * every registering shape reported 8 findings (run /
 * unusedPublic / deadPrivate false REVIEW, the class a
 * KEEP with the wrong framework's name on it) against the
 * 7-finding registered shape, 0 false SAFE. The private
 * @Activate / @Reference members already graded KEEP by
 * name; registration clears those findings too, since the
 * runtime invokes them reflectively.
 *
 * Gates, mirroring the provider annotations' provenance
 * discipline: the real annotation (fully qualified,
 * single-type, wildcard or aliased import — a same-named
 * local annotation type or another package's import
 * registers nothing; @Component is also Spring's and
 * Dagger's name, and those imports register nothing here;
 * a bare name no local annotation type claims registers
 * generically); each framework's validity rule (service
 * types default to the directly implemented interfaces
 * and a component with no service is still activated, so
 * no supertype is required, but an explicit service= /
 * provide= / Felix @Service naming a type the class does
 * not provide registers nothing); a concrete public class
 * (nested only when static / non-inner); not test,
 * custom-set or not-compiled code. enabled=false still
 * registers — the descriptor names the component and
 * another component can enable it by name. The dead
 * private method stays REVIEW, not SAFE: the @Component
 * name carries the framework-managed ceiling. The web
 * analyzer registers no DS components (pinned in
 * test/web-batch15.test.js, not ported — web work is
 * deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'osgi-entries');

const OSGI = /@Component OSGi Declarative Services component \(build generates its OSGI-INF descriptor\)/;
const FELIX = /@Component Apache Felix SCR component \(build generates its OSGI-INF descriptor\)/;
const BND = /@Component bnd Declarative Services component \(build generates its OSGI-INF descriptor\)/;

// entry: Provider registers with the named reason.
// control: nothing registers Provider; the @Component name
// still earns the Spring-stereotype KEEP, so the class
// grades KEEP and its helper stays live — but no entry
// evidence names the real framework.
const REG = { total: 7, grades: { REVIEW: 5, SAFE: 2 } };
const CONTROL = { total: 8, grades: { REVIEW: 5, SAFE: 2, KEEP: 1 }, control: true };

const PACKAGES = {
  'a-control': { total: 11, grades: { REVIEW: 8, SAFE: 3 }, bareControl: true },
  'b-osgi': { ...REG, entry: OSGI },
  'c-osgi-service': { ...REG, entry: OSGI },
  'd-osgi-fq': { ...REG, entry: OSGI },
  'e-osgi-wildcard': { ...REG, entry: OSGI },
  'f-osgi-unrelated': { ...CONTROL },
  'g-osgi-plain': { total: 8, grades: { REVIEW: 6, SAFE: 2 }, entry: OSGI },
  'h-fake-local': { ...CONTROL },
  'i-spring': { ...CONTROL },
  'j-other-package': { ...CONTROL },
  'k-abstract': { ...CONTROL },
  'l-package-private': { ...CONTROL },
  'm-felix-service': { ...REG, entry: FELIX },
  'n-felix-only': { ...REG, entry: FELIX },
  'o-bnd': { ...REG, entry: BND },
  'p-bare': { ...REG, entry: OSGI },
  'q-lifecycle': { ...REG, entry: OSGI, members: ['activate', 'api'] },
  'qa-lifecycle-cascade': { ...REG, entry: OSGI, members: ['activate'] },
  'r-test': { total: 8, grades: { REVIEW: 2, SAFE: 2, KEEP: 4 }, noEntry: true },
  's-kotlin': { ...REG, entry: OSGI, kotlin: true },
  't-enabled-false': { ...REG, entry: OSGI },
  'u-service-empty': { ...REG, entry: OSGI },
  'v-nested-static': { total: 8, grades: { REVIEW: 6, SAFE: 2 }, entry: OSGI, nested: true },
  'w-nested-nonstatic': { total: 9, grades: { REVIEW: 6, SAFE: 2, KEEP: 1 }, control: true, nested: true },
  'x-spring-wildcard': { ...CONTROL },
  'y-felix-unrelated': { ...CONTROL },
  'z-bnd-unrelated': { ...CONTROL },
};

function symbolFinding(findings, file, symbol) {
  return findings.find((f) => f.file === file && f.symbol === symbol);
}

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`osgi-entries ${pkg}: registration follows the framework`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const providerFile = spec.kotlin
      ? 'src/main/kotlin/com/example/Provider.kt'
      : spec.nested
        ? 'src/main/java/com/example/Outer.java'
        : 'src/main/java/com/example/Provider.java';
    const providerEntries = [...result.discovery.entries.entries()]
      .filter(([f]) => f.endsWith(spec.kotlin ? 'Provider.kt' : spec.nested ? 'Outer.java' : 'Provider.java'))
      .map(([, reason]) => reason);
    if (spec.entry) {
      assert.ok(providerEntries.some((r) => spec.entry.test(r)),
        `${pkg}: Provider must register, got ${providerEntries.join(' | ') || '(none)'}`);
      assert.equal(symbolFinding(result.findings, providerFile, 'Provider'), undefined,
        `${pkg}: the runtime instantiates the component by name — never a class finding`);
      assert.equal(symbolFinding(result.findings, 'src/main/java/com/example/Helper.java', 'help'), undefined,
        `${pkg}: what the component's methods call stays live`);
      for (const member of spec.members || []) {
        assert.equal(symbolFinding(result.findings, providerFile, member), undefined,
          `${pkg}: the DS ${member} member is framework-invoked — never a finding`);
      }
      const dead = symbolFinding(result.findings, providerFile, 'deadPrivate');
      assert.ok(dead && dead.grade === 'REVIEW',
        `${pkg}: component status keeps the class; the @Component ceiling caps its dead private methods at REVIEW`);
    }
    if (spec.control) {
      assert.deepEqual(providerEntries, [], `${pkg}: nothing registers Provider`);
      const provider = symbolFinding(result.findings, providerFile, 'Provider');
      assert.ok(provider && provider.grade === 'KEEP',
        `${pkg}: the unregistered @Component keeps only the name-based stereotype KEEP`);
    }
    if (spec.bareControl) {
      assert.deepEqual(providerEntries, [], `${pkg}: nothing registers Provider`);
      const provider = symbolFinding(result.findings, providerFile, 'Provider');
      assert.ok(provider && provider.grade === 'REVIEW',
        `${pkg}: the unannotated class stays REVIEW`);
      const helper = symbolFinding(result.findings, 'src/main/java/com/example/Helper.java', 'help');
      assert.ok(helper && helper.grade === 'REVIEW'
        && /only used by definitions no live code reaches/.test(helper.reason),
      `${pkg}: the unregistered component's helper cascades REVIEW`);
    }
    if (spec.noEntry) {
      assert.deepEqual(providerEntries, [], `${pkg}: nothing registers Provider`);
    }
  });
}
