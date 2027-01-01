'use strict';

/**
 * ORM entries: TypeORM and MikroORM load entity, migration,
 * subscriber and seeder classes by glob or folder, so nothing
 * imports them. Measured first on a 16-package probe: an
 * ormconfig.json/.js/.yml entities glob, a DataSource
 * entities glob, a Nest TypeOrmModule.forRoot glob, a
 * mikro-orm.config entitiesTs folder with migrations/seeder
 * pathTs folders, a defineConfig entitiesTs folder and a
 * package.json mikro-orm configPaths file all graded false
 * SAFE (the entity/migration/seeder file and its helper),
 * exactly like the unreferenced control, and ormconfig.js
 * itself graded file SAFE.
 *
 * TypeORM loads the string values of `entities` /
 * `migrations` / `subscribers` as glob patterns (directory
 * paths, globs supported, __dirname + glob the documented
 * spelling); `cli.entitiesDir` only names where the CLI
 * generates files. MikroORM folder discovery reads
 * `entities` / `entitiesTs` folders or globs and
 * `migrations.path` / `pathTs` / `seeder.path` / `pathTs`
 * folders filtered by their `glob`. The gate is the config
 * filename (ormconfig.*, mikro-orm.config.*) or, in any
 * other file, an import of the ORM plus the call that
 * consumes the options. Registered files' exports grade
 * KEEP — the ORM resolves the exported classes itself —
 * while a dead local inside one still grades normally and
 * a method of the exported class grades like a method of
 * any imported class. graph.js suppresses ormconfig.* and
 * mikro-orm.config.* in the generic string-mention index so
 * a comment registers nothing; package.json is not
 * suppressed, so a description mention stays REVIEW.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const { ormEntries, ormObjectEntries, ormKindForText } = require('../src/discover');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'orm-entries');

const CONTROL = { total: 5, grades: { REVIEW: 3, SAFE: 2 } };
const ENTITY = { total: 2, grades: { KEEP: 1, REVIEW: 1 } };
const ENT = ['src/entities/helper.js', 'src/entities/user.js', 'src/index.js'];

const PACKAGES = {
  'a-unreferenced': { ...CONTROL, entries: ['src/index.js'] },
  'b-ormconfig-json': { ...ENTITY, entries: ENT },
  'c-ormconfig-js': {
    total: 6, grades: { KEEP: 3, REVIEW: 3 },
    entries: [
      'db/migrate-data/helper.js', 'db/migrate-data/runner.js',
      'ormconfig.js', ...ENT,
      'src/subscribers/audit.js', 'src/subscribers/helper.js',
    ],
  },
  'd-data-source': { ...ENTITY, entries: ENT },
  'e-nest-typeorm': { ...ENTITY, entries: ENT },
  'f-mikro-config': {
    total: 6, grades: { KEEP: 3, REVIEW: 3 },
    entries: [
      'db/migrate-data/helper.js', 'db/migrate-data/runner.js',
      'db/seed-data/helper.js', 'db/seed-data/runner.js',
      'mikro-orm.config.js', ...ENT,
    ],
  },
  'g-mikro-define-config': { ...ENTITY, entries: ENT },
  'h-comment-control': {
    ...CONTROL, entries: ['ormconfig.js', 'src/index.js'],
  },
  'i-description-control': {
    total: 4, grades: { REVIEW: 4 }, entries: ['src/index.js'],
  },
  'j-ormconfig-cli-dir-control': { ...CONTROL, entries: ['src/index.js'] },
  'k-mikro-seeder-glob': {
    total: 5, grades: { KEEP: 1, REVIEW: 3, SAFE: 1 },
    entries: [
      'db/seed-data/main.seeder.js', 'mikro-orm.config.js', 'src/index.js',
    ],
  },
  'l-typeorm-class-import': {
    total: 1, grades: { REVIEW: 1 }, entries: ['src/index.js'],
  },
  'm-mikro-config-paths': {
    ...ENTITY, entries: [...ENT, 'src/orm-options.js'],
  },
  'n-ormconfig-yaml': { ...ENTITY, entries: ENT },
  'o-typeorm-brace-glob': { ...ENTITY, entries: ENT },
  'p-mikro-entities-glob': {
    ...ENTITY, entries: ['mikro-orm.config.js', ...ENT],
  },
  'q-dead-local-in-entity': {
    total: 3, grades: { KEEP: 1, REVIEW: 1, SAFE: 1 }, entries: ENT,
  },
  'r-ormconfig-nested': {
    ...ENTITY,
    entries: [
      'app/src/entities/helper.js', 'app/src/entities/user.js',
      'app/src/index.js', 'src/index.js',
    ],
  },
  's-typeorm-constant-and-join': { ...ENTITY, entries: ENT },
  't-mikro-entities-recursive': {
    ...ENTITY,
    entries: [
      'mikro-orm.config.js', 'src/entities/helper.js',
      'src/entities/nested/user.js', 'src/index.js',
    ],
  },
  'u-fake-datasource-control': { ...CONTROL, entries: ['src/index.js'] },
  'v-mikro-options-object-control': { ...CONTROL, entries: ['src/index.js'] },
  'w-typeorm-entities-directory': { ...ENTITY, entries: ENT },
  'x-mikro-seeder-default-glob': {
    total: 4, grades: { KEEP: 2, REVIEW: 2 },
    entries: [
      'db/seed-data/helper.js', 'db/seed-data/main.js',
      'db/seed-data/notes.js', 'mikro-orm.config.js', 'src/index.js',
    ],
  },
  'y-data-source-cwd-relative': { ...ENTITY, entries: ENT },
  'z-ormconfig-ts': {
    total: 3, grades: { KEEP: 2, REVIEW: 1 },
    entries: ['ormconfig.ts', ...ENT],
  },
  'za-mikro-nest-for-root': { ...ENTITY, entries: ENT },
  'zb-typeorm-options-type': { ...ENTITY, entries: ENT },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`orm-entries ${pkg}: ORM-loaded files are entries`, () => {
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

test('orm-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});

test('orm-entries: readers label what they register and gate on the ORM', () => {
  const dir = path.join(FIXTURE, 'b-ormconfig-json');
  const config = JSON.parse(
    fs.readFileSync(path.join(dir, 'ormconfig.json'), 'utf8'));
  assert.deepEqual(
    [...ormObjectEntries([dir], config, [
      path.join(dir, 'src/entities/user.js'),
    ]).values()],
    ['TypeORM entity file (entities)'],
    'an entities glob registers with its label');
  assert.deepEqual(
    [...ormObjectEntries([dir], { cli: { entitiesDir: 'src/entities' } }, [
      path.join(dir, 'src/entities/user.js'),
    ]).keys()],
    [],
    'a cli generation directory registers nothing');
  const mikroDir = path.join(FIXTURE, 'f-mikro-config');
  const mikroText = fs.readFileSync(
    path.join(mikroDir, 'mikro-orm.config.js'), 'utf8');
  assert.deepEqual(
    [...ormEntries([mikroDir], 'mikro', mikroText, [
      path.join(mikroDir, 'db/seed-data/runner.js'),
    ]).values()],
    ['MikroORM seeder file (seeder.pathTs)'],
    'a seeder pathTs folder registers with its label');
  assert.equal(
    ormKindForText("import { DataSource } from 'typeorm';\n"
      + 'export const ds = new DataSource({ entities: [] });'),
    'typeorm');
  assert.equal(
    ormKindForText('class DataSource {}\n'
      + 'export const ds = new DataSource({ entities: [] });'),
    null,
    'a same-named local class is not TypeORM');
  assert.equal(
    ormKindForText("import { defineConfig } from '@mikro-orm/postgresql';\n"
      + 'export default defineConfig({ entitiesTs: [] });'),
    'mikro');
});
