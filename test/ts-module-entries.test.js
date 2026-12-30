'use strict';

/**
 * TypeScript module syntax the bundled tree-sitter grammar or the
 * resolver used to miss:
 *
 * - `export type * from './x.js'` / `export type * as ns from './x.js'`
 *   — the grammar turns `type` into an ERROR node, so the whole barrel
 *   file failed open and every import/export in it vanished (nestjs
 *   ships 132 such lines in its interface barrels). A same-length
 *   rewrite blanks the keyword on a failed parse, kept only when the
 *   re-parse is error-free, like the import-type rewrite.
 * - `import x = require('./x.js')` — the import-equals form bound no
 *   names and its specifier nested where the reader never looked, so
 *   the target graded unreferenced while x.foo was called.
 * - `export = foo` — recorded as the default export of foo, so a
 *   default import of the module credits it.
 * - `./Button.jsx` resolving to Button.tsx on disk, the JSX twin of
 *   the `.js` -> `.ts` rewrite; a literal .jsx file still wins.
 *
 * Controls: a dead type-star barrel still cascades, the same text in
 * a string registers nothing, an import-equals alias of a namespace
 * member imports no module, and a dead importer of a .jsx specifier
 * still grades its .tsx target SAFE.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const { rewriteExportTypeStar } = require('../src/parse-js');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'ts-module-entries');

const PACKAGES = {
  'a-type-star-used': { total: 1, grades: { REVIEW: 1 } },
  'b-type-star-as-ns': { total: 0, grades: {} },
  'c-type-star-dead-barrel': { total: 3, grades: { SAFE: 2, REVIEW: 1 } },
  'd-type-star-value-exports': { total: 3, grades: { REVIEW: 3 } },
  'e-plain-star-control': { total: 1, grades: { REVIEW: 1 } },
  'f-jsx-to-tsx': { total: 1, grades: { REVIEW: 1 } },
  'g-jsx-literal-wins': { total: 2, grades: { REVIEW: 2 } },
  'h-import-equals-used': { total: 0, grades: {} },
  'i-import-equals-unused': { total: 0, grades: {} },
  'j-import-equals-type-only': { total: 0, grades: {} },
  'k-export-assign-local-used': { total: 1, grades: { SAFE: 1 } },
  'l-export-assign-unused': { total: 1, grades: { SAFE: 1 } },
  'm-export-assign-reexport': { total: 1, grades: { REVIEW: 1 } },
  'n-type-star-multiline': { total: 1, grades: { REVIEW: 1 } },
  'o-type-star-barrel-other-exports': { total: 2, grades: { REVIEW: 2 } },
  'p-type-star-in-string': { total: 2, grades: { SAFE: 1, REVIEW: 1 } },
  'q-import-equals-alias': { total: 2, grades: { SAFE: 1, REVIEW: 1 } },
  'r-jsx-dead-importer': { total: 3, grades: { SAFE: 2, REVIEW: 1 } },
  's-type-star-from-dts': { total: 1, grades: { KEEP: 1 } },
  't-export-assign-object': { total: 0, grades: {} },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`ts-module-entries ${pkg}`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
  });
}

test('ts-module-entries: every fixture package has a spec', () => {
  const onDisk = fs.readdirSync(FIXTURE).sort();
  assert.deepEqual(onDisk, Object.keys(PACKAGES).sort());
});

test('ts-module-entries: the type-star rewrite keeps every offset', () => {
  const src = "export type * from './x.js';\nexport type * as ns from './y.js';\n";
  const out = rewriteExportTypeStar(src);
  assert.equal(out.length, src.length);
  assert.equal(out, "export      * from './x.js';\nexport      * as ns from './y.js';\n");
  assert.equal(rewriteExportTypeStar("export * from './x.js';\n"), null);
  assert.equal(rewriteExportTypeStar("export type { Foo } from './x.js';\n"), null);
});
