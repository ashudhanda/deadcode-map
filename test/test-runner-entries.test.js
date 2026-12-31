'use strict';

/**
 * Test-runner config entries: Cypress, Playwright, Jest and
 * Vitest load setup, support and spec files by path or glob from
 * their config file, so nothing imports them. Measured first on
 * a 14-package probe: a Cypress spec matched by the default
 * the default e2e spec glob pattern and the default support file
 * graded file SAFE with the helper only they import cascading,
 * a component spec and support file the same, a Playwright
 * globalSetup/globalTeardown and a Jest setup file outside a
 * test directory graded REVIEW only through the generic string
 * mention, and a Playwright setup project matched by a testMatch
 * regex graded SAFE.
 *
 * The config is read, never executed: comments are blanked and
 * only the named keys' literal values count (a string, an array
 * of strings, a same-file constant, a `require.resolve('./x')`
 * wrapper, Jest's `<rootDir>` prefix). Cypress `e2e` and
 * `component` blocks register separately, each with its default
 * support file and spec pattern; `supportFile: false` disables
 * the support file and `excludeSpecPattern` subtracts specs.
 * Playwright registers globalSetup/globalTeardown and testMatch
 * matches under testDir; Jest registers setupFiles,
 * setupFilesAfterEnv, globalSetup, globalTeardown and testMatch
 * globs, from jest.config.* or a package.json `jest` block;
 * Vitest registers test.setupFiles, test.globalSetup and
 * test.include globs — but not a nested coverage.include, which
 * names files to instrument, not tests to run. A baseUrl,
 * reporter or comment string naming a file registers nothing:
 * these config files are suppressed in the generic
 * string-mention index. The gate is the config file existing,
 * not a runner dependency. A dead local inside a spec still
 * grades normally, like a dead helper in any other entry file.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const { testRunnerEntries } = require('../src/discover');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'test-runner-entries');

const UNREG = { total: 3, grades: { SAFE: 2, REVIEW: 1 } };

const PACKAGES = {
  'a-unreferenced': { ...UNREG, entries: ['src/index.js'] },
  'b-cypress-default': {
    total: 0, grades: {},
    entries: [
      'cypress.config.js', 'cypress/e2e/login.cy.js',
      'cypress/support/e2e.js', 'src/index.js',
    ],
  },
  'c-cypress-custom': {
    // The excluded spec stays SAFE; the helper is credited
    // through the registered spec and support file.
    total: 1, grades: { SAFE: 1 },
    entries: [
      'checks/login.check.js', 'cypress.config.ts',
      'cypress/support/custom.js', 'src/index.js',
    ],
  },
  'd-cypress-component': {
    total: 0, grades: {},
    entries: [
      'cypress.config.js', 'cypress/support/component.js',
      'src/index.js', 'src/widget.cy.js',
    ],
  },
  'e-cypress-support-false': {
    ...UNREG, entries: ['cypress.config.js', 'src/index.js'],
  },
  'f-cypress-mention-control': {
    ...UNREG, entries: ['cypress.config.js', 'src/index.js'],
  },
  'g-cypress-nested': {
    total: 0, grades: {},
    entries: [
      'app/cypress.config.js', 'app/cypress/e2e/login.cy.js',
      'app/cypress/support/e2e.js', 'app/src/index.js', 'src/index.js',
    ],
  },
  'h-playwright-global': {
    total: 0, grades: {},
    entries: [
      'e2e/global-setup.js', 'e2e/global-teardown.js',
      'playwright.config.js', 'src/index.js',
    ],
  },
  'i-playwright-testmatch-regex': {
    total: 0, grades: {},
    entries: ['e2e/auth.setup.js', 'playwright.config.ts', 'src/index.js'],
  },
  'j-playwright-testmatch-glob': {
    total: 0, grades: {},
    entries: ['e2e/login.check.js', 'playwright.config.js', 'src/index.js'],
  },
  'k-jest-setup': {
    total: 0, grades: {},
    entries: [
      'jest.after.js', 'jest.config.js', 'jest.global.js',
      'jest.setup.js', 'jest.teardown.js', 'src/index.js',
    ],
  },
  'l-jest-package-json': {
    total: 0, grades: {},
    entries: ['jest.global.js', 'jest.setup.js', 'src/index.js'],
  },
  'm-jest-testmatch': {
    total: 0, grades: {},
    entries: ['checks/login.check.js', 'jest.config.js', 'src/index.js'],
  },
  'n-vitest-setup': {
    total: 0, grades: {},
    entries: [
      'src/index.js', 'vitest.config.js',
      'vitest.global.js', 'vitest.setup.js',
    ],
  },
  'o-vitest-include': {
    total: 0, grades: {},
    entries: ['checks/login.check.js', 'src/index.js', 'vitest.config.ts'],
  },
  'p-vitest-coverage-control': {
    total: 4, grades: { SAFE: 2, REVIEW: 2 },
    entries: ['src/index.js', 'vitest.config.js'],
  },
  'q-jest-mention-control': {
    ...UNREG, entries: ['jest.config.js', 'src/index.js'],
  },
  'r-variable-config': {
    total: 0, grades: {},
    entries: ['jest.config.js', 'jest.setup.js', 'src/index.js'],
  },
  's-no-dependency': {
    total: 0, grades: {},
    entries: [
      'cypress.config.js', 'cypress/e2e/login.cy.js',
      'cypress/support/e2e.js', 'src/index.js',
    ],
  },
  't-dead-local-in-spec': {
    total: 3, grades: { SAFE: 2, REVIEW: 1 },
    entries: ['cypress.config.js', 'cypress/e2e/login.cy.js', 'src/index.js'],
  },
  'u-playwright-mention-control': {
    ...UNREG, entries: ['playwright.config.js', 'src/index.js'],
  },
  'v-cypress-both-blocks': {
    total: 0, grades: {},
    entries: [
      'cypress.config.js', 'cypress/e2e/login.cy.js',
      'cypress/support/component.js', 'cypress/support/e2e.js',
      'src/index.js', 'src/widget.cy.js',
    ],
  },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`test-runner-entries ${pkg}: config-loaded files are entries`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const entries = [...result.discovery.entries.keys()]
      .map((f) => path.relative(dir, f).split(path.sep).join('/'))
      .sort();
    assert.deepEqual(entries, [...spec.entries].sort(), `${pkg} entries`);
  });
}

test('test-runner-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});

test('test-runner-entries: reader keeps loaded files and mentions apart', () => {
  const control = path.join(FIXTURE, 'f-cypress-mention-control');
  const controlText = fs.readFileSync(
    path.join(control, 'cypress.config.js'), 'utf8');
  assert.deepEqual(
    [...testRunnerEntries(control, 'cypress', controlText, [
      path.join(control, 'cypress', 'support', 'custom.js'),
    ]).keys()],
    [],
    'a baseUrl/comment mention with supportFile: false registers nothing');
  const live = path.join(FIXTURE, 'b-cypress-default');
  const liveText = fs.readFileSync(
    path.join(live, 'cypress.config.js'), 'utf8');
  const labels = [...testRunnerEntries(live, 'cypress', liveText, [
    path.join(live, 'cypress', 'support', 'e2e.js'),
    path.join(live, 'cypress', 'e2e', 'login.cy.js'),
  ]).values()].sort();
  assert.deepEqual(labels,
    ['Cypress e2e spec file', 'Cypress e2e support file'],
    'the defaults register with their labels');
});
