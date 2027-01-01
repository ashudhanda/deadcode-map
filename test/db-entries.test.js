'use strict';

/**
 * Database tooling entries: Prisma, Knex and Sequelize run code
 * by path or by directory, so nothing imports it. Measured first
 * on an 18-package probe: a package.json `prisma.seed` command
 * graded REVIEW only through the generic string mention, exactly
 * like a description naming the file, while a prisma.config.ts
 * `migrations.seed` command, every Knex seeds/migrations
 * directory (custom and default, and the knexfile itself), and
 * every Sequelize .sequelizerc path (seeders-path,
 * migrations-path, config, and the default seeders/ directory)
 * graded false SAFE.
 *
 * Prisma runs the `seed` command from package.json
 * `prisma.seed` or from `migrations.seed` in prisma.config.*
 * on `prisma db seed`. Knex loads its knexfile by name and runs
 * every file directly inside `seeds.directory` /
 * `migrations.directory` (defaults ./seeds and ./migrations),
 * honouring `loadExtensions`; a nested file is not loaded.
 * Sequelize CLI reads .sequelizerc for `seeders-path` /
 * `migrations-path` directories and the `config` file it loads;
 * `url` and `models-path` run no file. The configs are read,
 * never executed: comments are blanked and only literal values
 * count. graph.js suppresses these config files in the generic
 * string-mention index so a comment or url mention registers
 * nothing; package.json is not suppressed, so a mention there
 * stays REVIEW, as with the hook configs. A dead local inside
 * an entry file still grades normally.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const {
  prismaSeedEntries, knexEntries, sequelizeRcEntries,
} = require('../src/discover');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'db-entries');

const LIVE = { total: 0, grades: {} };
const CONTROL = { total: 3, grades: { SAFE: 2, REVIEW: 1 } };
const PLAIN = ['src/index.js', 'src/runner.js'];
const SEED_DATA = [
  'db/seed-data/helper.js', 'db/seed-data/runner.js', 'src/index.js',
];
const MIGRATE_DATA = [
  'db/migrate-data/helper.js', 'db/migrate-data/runner.js', 'src/index.js',
];

const PACKAGES = {
  'a-unreferenced': { ...CONTROL, entries: ['src/index.js'] },
  'b-prisma-pkg-seed': { ...LIVE, entries: PLAIN },
  'c-prisma-config-ts': {
    ...LIVE, entries: ['prisma.config.ts', ...PLAIN],
  },
  'd-prisma-config-js': {
    ...LIVE, entries: ['prisma.config.js', ...PLAIN],
  },
  'e-prisma-nested': { ...LIVE, entries: ['app/src/runner.js', 'src/index.js'] },
  'f-prisma-desc-control': {
    total: 1, grades: { REVIEW: 1 }, entries: ['src/index.js'],
  },
  'g-prisma-echo-control': {
    total: 1, grades: { REVIEW: 1 }, entries: ['src/index.js'],
  },
  'h-prisma-comment-control': {
    ...CONTROL, entries: ['prisma.config.ts', 'src/index.js'],
  },
  'i-knex-seeds-dir': { ...LIVE, entries: [...SEED_DATA, 'knexfile.js'] },
  'j-knex-migrations-dir': {
    ...LIVE, entries: [...MIGRATE_DATA, 'knexfile.ts'],
  },
  'k-knex-default-seeds': {
    ...LIVE,
    entries: ['knexfile.js', 'seeds/helper.js', 'seeds/runner.js', 'src/index.js'],
  },
  'l-knex-array-dir': { ...LIVE, entries: [...SEED_DATA, 'knexfile.cjs'] },
  'm-knex-load-extensions': {
    total: 2,
    grades: { SAFE: 1, REVIEW: 1 },
    entries: [
      'db/seed-data/helper.ts', 'db/seed-data/runner.ts',
      'knexfile.js', 'src/index.js',
    ],
  },
  'n-knex-comment-control': {
    ...CONTROL, entries: ['knexfile.js', 'src/index.js'],
  },
  'o-knex-nested': {
    ...LIVE,
    entries: [
      'app/db/seed-data/helper.js', 'app/db/seed-data/runner.js',
      'app/knexfile.js', 'src/index.js',
    ],
  },
  'p-knex-constant-dir': { ...LIVE, entries: [...SEED_DATA, 'knexfile.js'] },
  'q-sequelize-seeders-path': { ...LIVE, entries: SEED_DATA },
  'r-sequelize-migrations-path': { ...LIVE, entries: MIGRATE_DATA },
  's-sequelize-config': {
    ...LIVE, entries: ['config/database.js', 'src/index.js'],
  },
  't-sequelize-default-seeders': {
    ...LIVE,
    entries: ['seeders/helper.js', 'seeders/runner.js', 'src/index.js'],
  },
  'u-sequelize-url-control': { ...CONTROL, entries: ['src/index.js'] },
  'v-sequelize-models-control': { ...CONTROL, entries: ['src/index.js'] },
  'w-sequelize-nested': {
    ...LIVE,
    entries: [
      'app/db/seed-data/helper.js', 'app/db/seed-data/runner.js',
      'src/index.js',
    ],
  },
  'x-dead-local-in-entry': {
    total: 1, grades: { SAFE: 1 }, entries: PLAIN,
  },
  'y-knex-subdir-not-loaded': {
    ...CONTROL, entries: ['knexfile.js', 'src/index.js'],
  },
  'z-prisma-seed-tsx': { ...LIVE, entries: ['prisma/seed.ts', 'src/index.js'] },
  'za-knex-two-envs': {
    ...LIVE,
    entries: [
      'db/dev-seeds/helper.js', 'db/dev-seeds/runner.js',
      'db/prod-seeds/helper.js', 'db/prod-seeds/runner.js',
      'knexfile.js', 'src/index.js',
    ],
  },
  'zb-sequelize-config-extensionless': {
    ...LIVE, entries: ['config/database.js', 'src/index.js'],
  },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`db-entries ${pkg}: database config files are entries`, () => {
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

test('db-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});

test('db-entries: readers label what they register', () => {
  const prismaDir = path.join(FIXTURE, 'c-prisma-config-ts');
  const prismaText = fs.readFileSync(
    path.join(prismaDir, 'prisma.config.ts'), 'utf8');
  assert.deepEqual(
    [...prismaSeedEntries(prismaDir, prismaText).values()],
    ['Prisma seed command'],
    'a migrations.seed command registers with its label');
  const knexDir = path.join(FIXTURE, 'i-knex-seeds-dir');
  const knexText = fs.readFileSync(path.join(knexDir, 'knexfile.js'), 'utf8');
  assert.deepEqual(
    [...knexEntries(knexDir, knexText, [
      path.join(knexDir, 'db', 'seed-data', 'runner.js'),
    ]).values()],
    ['Knex seed file'],
    'a seeds.directory file registers with its label');
  const rcDir = path.join(FIXTURE, 'u-sequelize-url-control');
  const rcText = fs.readFileSync(path.join(rcDir, '.sequelizerc'), 'utf8');
  assert.deepEqual(
    [...sequelizeRcEntries(rcDir, rcText, [
      path.join(rcDir, 'db', 'seed-data', 'runner.js'),
    ]).keys()],
    [],
    'a url value registers nothing');
});
