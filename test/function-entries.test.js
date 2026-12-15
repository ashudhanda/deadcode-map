'use strict';

/**
 * Batch 107: function-handler configs register the files a
 * platform loads by name — Serverless Framework
 * `functions.<name>.handler`, AWS SAM `CodeUri` + `Handler`,
 * Azure Functions `function.json` `scriptFile`, and the Firebase
 * functions source entry plus its predeploy commands.
 *
 * Measured before this batch (probe at
 * hidden_files/serverless-measure-2026-12-15/, each package
 * scanned as its own root): 31 findings, 19 SAFE — the Serverless
 * JS handlers and the util only one imports, the SAM handler and
 * its util, the SAM Globals JS handler, the Firebase predeploy
 * root script and serverless.ts itself graded file SAFE; Python
 * handlers and the Azure scriptFile only reached REVIEW through
 * the string-mention net. A --fix would delete a deployed
 * function. After: 18 findings, SAFE 19 -> 8 (exactly the
 * controls).
 *
 * The readers (src/discover.js serverlessHandlerValues,
 * samHandlerEntries, azureFunctionEntries, firebaseConfigEntries)
 * register exact files through configEntryFiles, and the
 * frameworks/function-handlers.json pack keeps their symbols the
 * same way. Handler resolution tries every dot split against the
 * filesystem (Node slash paths, Python dotted paths), literal
 * prefix before dotted, runtime ordering the extensions; only an
 * existing code file registers. Serverless variables resolve
 * through self: lookups, file() references and env:/opt:
 * fallbacks. SAM requires the SAM Transform (a plain
 * CloudFormation inline-ZipFile Lambda keeps nothing), Azure
 * requires a bindings array, and a JS/TS serverless config
 * registers itself only when it declares a handler (adapter
 * templates named serverless.js stay ordinary code). The web
 * analyzer reads none of these configs (pinned in
 * test/web-batch15.test.js, not ported — web work is
 * deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { scan } = require('../src/index');
const {
  serverlessHandlerValues, samHandlerEntries,
  azureFunctionEntries, firebaseConfigEntries,
  terraformHandlerEntries, cdkFunctionEntries,
  sstFunctionEntries, pulumiFunctionEntries, pulumiYamlFunctionEntries,
} = require('../src/discover');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'function-entries');

function byFile(findings, file, grade) {
  return findings.find((f) => f.file === file && f.category === 'file' && !f.symbol && (!grade || f.grade === grade));
}

const PACKAGES = {
  serverless: {
    total: 6, grades: { SAFE: 4, KEEP: 2 },
    live: ['src/hello.js', 'src/util.js', 'src/api/users.js', 'src/pyfunc.py',
      'src/varhello.js', 'src/fallback.js'],
    controls: ['src/commented.js', 'src/customonly.js', 'src/envonly.js',
      'src/plaindead.js'],
  },
  'serverless-file': {
    total: 1, grades: { SAFE: 1 },
    live: ['src/hello.js', 'src/other.js'],
    controls: ['src/plaindead.js'],
  },
  'serverless-ts': {
    total: 7, grades: { KEEP: 3, REVIEW: 4 },
    live: ['serverless.ts', 'src/hello.ts', 'src/other.ts'],
    controls: [],
  },
  'serverless-json': {
    total: 1, grades: { SAFE: 1 },
    live: ['src/hello.js'],
    controls: ['src/plaindead.js'],
  },
  sam: {
    total: 6, grades: { SAFE: 1, KEEP: 3, REVIEW: 2 },
    live: ['hello/hello.js', 'hello/util.js', 'src/main.py', 'src/other.py',
      'src/bundled.ts'],
    controls: ['plaindead.js'],
  },
  'sam-json': {
    total: 1, grades: { SAFE: 1 },
    live: ['src/hello.js'],
    controls: ['src/plaindead.js'],
  },
  firebase: {
    total: 3, grades: { SAFE: 2, KEEP: 1 },
    live: ['functions/src/index.ts', 'functions/src/util.ts', 'check.js',
      'hosting-check.js', 'functions/tools/pre.js'],
    controls: ['echoonly.js', 'plaindead.js'],
  },
  azure: {
    total: 2, grades: { KEEP: 1, SAFE: 1 },
    live: ['src/hello.js', 'src/util.js', 'src/main.py'],
    controls: ['src/plaindead.js'],
  },
  plain: {
    total: 3, grades: { SAFE: 2, REVIEW: 1 },
    live: [],
    controls: ['src/dead.js', 'src/inline.js'],
  },
  // Batch 109: Terraform + CDK handler configs.
  terraform: {
    total: 8, grades: { SAFE: 7, KEEP: 1 },
    live: ['lambda/hello.js', 'lambda/hello-util.js', 'pyfunc/app.py',
      'pyfunc/helper.py', 'modfunc/worker.js', 'beside.js', 'varlive.js',
      'localive.js'],
    controls: ['commentctrl.js', 'envctrl.js', 'heredocctrl.js',
      'imagectrl.js', 'localctrl.js', 'plaindead.js', 's3ctrl.js'],
  },
  'terraform-json': {
    total: 1, grades: { SAFE: 1 },
    live: ['jfunc.js'],
    controls: ['plaindead.js'],
  },
  cdk: {
    total: 5, grades: { SAFE: 2, KEEP: 2, REVIEW: 1 },
    live: ['lambda/hello.js', 'lambda/util.js', 'src/api.ts',
      'src/api-util.ts', 'py/main.py', 'py/helper.py',
      'propsfn/propslive.js'],
    controls: ['ctrl.js', 'plaindead.js'],
  },
  'cdk-py': {
    total: 4, grades: { SAFE: 2, KEEP: 2 },
    live: ['lambda/hello.js', 'py/main.py'],
    controls: ['ctrl.js', 'plaindead.js'],
  },
  'cdk-plain': {
    total: 4, grades: { SAFE: 3, REVIEW: 1 },
    live: [],
    controls: ['lambda/ghost.js', 'plaindead.js'],
  },
  // Batch 111: SST + Pulumi handler configs. Batch 112: the infra
  // export (`extra.extra` in sst.config.ts) is member-read, so the
  // one SAFE is gone.
  sst: {
    total: 21, grades: { REVIEW: 9, KEEP: 12 },
    live: ['src/api.ts', 'src/apiutil.ts', 'functions/pyapi.py',
      'src/worker.ts', 'src/worker2.ts', 'subscriber.ts',
      'src/nightly.ts', 'src/legacy.ts', 'src/get.ts', 'src/post.ts',
      'src/extra.ts', 'infra/extra.ts'],
    controls: [],
  },
  pulumi: {
    total: 12, grades: { SAFE: 7, REVIEW: 4, KEEP: 1 },
    live: ['lambda/index.js', 'lambda/helper.js', 'lambda/worker.js',
      'pyfunc/app.py'],
    controls: ['lambda/commentctrl.js', 'lambda/envctrl.js',
      'lambda/plainctrl.js', 'lambda/plaindead.js', 'lambda/s3ctrl.js'],
  },
  'pulumi-py': {
    total: 8, grades: { REVIEW: 7, KEEP: 1 },
    live: ['function/handler.py', 'function/helper.py'],
    controls: [],
  },
  'pulumi-yaml': {
    total: 4, grades: { SAFE: 3, KEEP: 1 },
    live: ['function/handler.py', 'lambda/index.js'],
    controls: ['lambda/plainctrl.js', 'lambda/plaindead.js',
      'lambda/s3ctrl.js'],
  },
  'sst-pulumi-plain': {
    total: 9, grades: { SAFE: 9 },
    live: [],
    controls: ['src/ghost.ts', 'src/ghost2.ts', 'src/plaindead.ts'],
  },
};

test('function-entries: handler files are entries, controls stay SAFE (batches 107+109+111)', () => {
  for (const [pkg, expected] of Object.entries(PACKAGES)) {
    const { findings } = scan(path.join(FIXTURE, pkg));
    assert.equal(findings.length, expected.total,
      `${pkg}: exactly ${expected.total} findings, got: ${JSON.stringify(findings.map((f) => `${f.grade} ${f.file}::${f.symbol || '(file)'}`))}`);
    const byGrade = {};
    for (const f of findings) byGrade[f.grade] = (byGrade[f.grade] || 0) + 1;
    assert.deepEqual(byGrade, expected.grades, `${pkg}: grade split`);
    for (const file of expected.live) {
      assert.equal(byFile(findings, file), undefined,
        `${pkg}/${file}: no file finding (live handler entry)`);
    }
    for (const file of expected.controls) {
      assert.ok(byFile(findings, file, 'SAFE'),
        `${pkg}/${file}: file SAFE (precision control)`);
    }
  }
  // The custom-only handler in serverless.ts and the bindings-less
  // function.json target stay visible (REVIEW via the string net),
  // never registered.
  const ts = scan(path.join(FIXTURE, 'serverless-ts')).findings;
  assert.ok(byFile(ts, 'src/customonly.ts', 'REVIEW'),
    'serverless-ts/src/customonly.ts: REVIEW, not registered');
  const plain = scan(path.join(FIXTURE, 'plain')).findings;
  assert.ok(byFile(plain, 'src/notafunction.js', 'REVIEW'),
    'plain/src/notafunction.js: REVIEW, not registered');
  // Batch 111 controls named by handler-shaped strings stay
  // visible (REVIEW via the string net), never registered:
  // environment / plain-object / commented SST handlers and the
  // Pulumi Python environment / plain-object handlers.
  const sst = scan(path.join(FIXTURE, 'sst')).findings;
  for (const file of ['src/envctrl.ts', 'src/plainctrl.ts', 'src/commentctrl.ts']) {
    assert.ok(byFile(sst, file, 'REVIEW'),
      `sst/${file}: REVIEW, not registered`);
  }
  const pulumiPy = scan(path.join(FIXTURE, 'pulumi-py')).findings;
  for (const file of ['function/envctrl.py', 'function/plainctrl.py']) {
    assert.ok(byFile(pulumiPy, file, 'REVIEW'),
      `pulumi-py/${file}: REVIEW, not registered`);
  }
});

test('function-entries: readers read handler values only (batch 107)', () => {
  const dir = path.join(FIXTURE, 'serverless');
  const handlers = serverlessHandlerValues(
    dir, fs.readFileSync(path.join(dir, 'serverless.yml'), 'utf8'), 'serverless.yml');
  assert.deepEqual(handlers.map((h) => h.handler).sort(), [
    'src.pyfunc.run', 'src/api/users.list', 'src/fallback.handler',
    'src/hello.handler', 'src/varhello.handler',
  ], 'serverless: functions handlers only, env/custom/comment/image out');

  const samDir = path.join(FIXTURE, 'sam');
  const sam = samHandlerEntries(
    samDir, fs.readFileSync(path.join(samDir, 'template.yaml'), 'utf8'), 'template.yaml');
  assert.deepEqual(sam.map((h) => path.relative(samDir, h.file)).sort(), [
    'hello/hello.js', 'src/bundled.ts', 'src/main.py', 'src/other.py',
  ], 'sam: CodeUri handlers + Globals + EntryPoints, image/bucket out');
  // No SAM Transform: an inline-ZipFile Lambda names no local file.
  const plainDir = path.join(FIXTURE, 'plain');
  assert.deepEqual(samHandlerEntries(
    plainDir, fs.readFileSync(path.join(plainDir, 'template.yaml'), 'utf8'),
    'template.yaml'), [], 'sam: no Transform registers nothing');

  const azureDir = path.join(FIXTURE, 'azure', 'hello');
  const azure = azureFunctionEntries(
    azureDir, fs.readFileSync(path.join(azureDir, 'function.json'), 'utf8'));
  assert.deepEqual(azure.map((h) => h.handler), ['../src/hello.js'],
    'azure: scriptFile read');
  assert.deepEqual(azureFunctionEntries(azureDir, '{"scriptFile":"../src/hello.js"}'),
    [], 'azure: no bindings registers nothing');

  const firebaseDir = path.join(FIXTURE, 'firebase');
  const firebase = firebaseConfigEntries(
    firebaseDir, fs.readFileSync(path.join(firebaseDir, 'firebase.json'), 'utf8'));
  assert.deepEqual(firebase.commands.map((c) => c.command), [
    'node check.js', 'node functions/tools/pre.js', 'echo node echoonly.js',
    'node hosting-check.js',
  ], 'firebase: predeploy commands with $RESOURCE_DIR substituted');
  assert.deepEqual(
    firebase.entries.map((e) => path.relative(firebaseDir, e.file)),
    ['functions/src/index.ts'],
    'firebase: TS source entry behind a compiled main');

  // Batch 109 readers: Terraform directory-as-unit (variables.tf
  // default, locals reference, archive source_file/source_dir,
  // module source_path, beside-the-.tf filename; comment / env /
  // heredoc / image / S3 / unreferenced-local controls out) and
  // CDK constructs (fromAsset, NodejsFunction entry,
  // PythonFunction entry+index, props variable; plain-object
  // handler control out, no-import file out).
  const tfDir = path.join(FIXTURE, 'terraform');
  assert.deepEqual(
    terraformHandlerEntries(tfDir).map((h) => path.relative(tfDir, h.file)).sort(),
    ['beside.js', 'lambda/hello.js', 'localive.js', 'modfunc/worker.js',
      'pyfunc/app.py', 'varlive.js'],
    'terraform: archive/module/beside/var/local handlers only');
  const tfJsonDir = path.join(FIXTURE, 'terraform-json');
  assert.deepEqual(
    terraformHandlerEntries(tfJsonDir).map((h) => path.relative(tfJsonDir, h.file)),
    ['jfunc.js'], 'terraform-json: .tf.json handler read');

  const cdkDir = path.join(FIXTURE, 'cdk');
  const stackText = fs.readFileSync(path.join(cdkDir, 'lib', 'stack.ts'), 'utf8');
  assert.deepEqual(
    cdkFunctionEntries(path.join(cdkDir, 'lib'), cdkDir, stackText, 'stack.ts')
      .map((h) => path.relative(cdkDir, h.file)).sort(),
    ['lambda/hello.js', 'propsfn/propslive.js', 'py/main.py', 'src/api.ts'],
    'cdk: Function/NodejsFunction/PythonFunction/props-variable entries');
  const cdkPyDir = path.join(FIXTURE, 'cdk-py');
  const pyStackText = fs.readFileSync(path.join(cdkPyDir, 'lib', 'stack.py'), 'utf8');
  assert.deepEqual(
    cdkFunctionEntries(path.join(cdkPyDir, 'lib'), cdkPyDir, pyStackText, 'stack.py')
      .map((h) => path.relative(cdkPyDir, h.file)).sort(),
    ['lambda/hello.js', 'py/main.py'],
    'cdk-py: from_asset + PythonFunction entries');
  assert.deepEqual(
    cdkFunctionEntries(cdkDir, cdkDir,
      "new Function('x', { handler: 'ghost.handler', code: Code.fromAsset('lambda') });",
      'stack.ts'),
    [], 'cdk: no CDK import registers nothing');

  // Batch 111 readers: SST components (Function JS+Python, Queue
  // subscribe string/object/bare, CronV2 function, Cron job,
  // ApiGatewayV2 route string/object; environment/plain/comment/
  // ARN controls out; an infra/ file resolves handlers from the
  // project root) and Pulumi (FileArchive + AssetArchive handlers
  // in TS and Python, fn::fileArchive in YAML; inline StringAsset,
  // S3, environment/plain/comment and no-gate controls out).
  const sstDir = path.join(FIXTURE, 'sst');
  const sstText = fs.readFileSync(path.join(sstDir, 'sst.config.ts'), 'utf8');
  assert.deepEqual(
    sstFunctionEntries(sstDir, sstDir, sstText, 'sst.config.ts')
      .map((h) => path.relative(sstDir, h.file)).sort(),
    ['functions/pyapi.py', 'src/api.ts', 'src/get.ts', 'src/legacy.ts',
      'src/nightly.ts', 'src/post.ts', 'src/worker.ts', 'src/worker2.ts',
      'subscriber.ts'],
    'sst: Function/subscribe/Cron/route handlers only');
  const infraText = fs.readFileSync(path.join(sstDir, 'infra', 'extra.ts'), 'utf8');
  assert.deepEqual(
    sstFunctionEntries(path.join(sstDir, 'infra'), sstDir, infraText, 'extra.ts')
      .map((h) => path.relative(sstDir, h.file)),
    ['src/extra.ts'], 'sst: infra file handler resolves from project root');
  assert.deepEqual(
    sstFunctionEntries(sstDir, sstDir,
      'const x = { handler: "src/api.handler" };', 'plain.ts'),
    [], 'sst: no sst.aws/$config gate registers nothing');

  const pulumiDir = path.join(FIXTURE, 'pulumi');
  const pulumiText = fs.readFileSync(path.join(pulumiDir, 'index.ts'), 'utf8');
  assert.deepEqual(
    pulumiFunctionEntries(pulumiDir, pulumiDir, pulumiText, 'index.ts')
      .map((h) => path.relative(pulumiDir, h.file)).sort(),
    ['lambda/index.js', 'lambda/worker.js', 'pyfunc/app.py'],
    'pulumi: FileArchive/AssetArchive handlers only');
  const pulumiPyDir = path.join(FIXTURE, 'pulumi-py');
  const pulumiPyText = fs.readFileSync(path.join(pulumiPyDir, '__main__.py'), 'utf8');
  assert.deepEqual(
    pulumiFunctionEntries(pulumiPyDir, pulumiPyDir, pulumiPyText, '__main__.py')
      .map((h) => path.relative(pulumiPyDir, h.file)),
    ['function/handler.py'], 'pulumi-py: FileArchive handler only');
  assert.deepEqual(
    pulumiFunctionEntries(pulumiDir, pulumiDir,
      "new aws.lambda.Function('x', { handler: 'worker.handler', code: new pulumi.asset.FileArchive('./lambda') });",
      'index.ts'),
    [], 'pulumi: no @pulumi import registers nothing');

  const pulumiYamlDir = path.join(FIXTURE, 'pulumi-yaml');
  assert.deepEqual(
    pulumiYamlFunctionEntries(pulumiYamlDir,
      fs.readFileSync(path.join(pulumiYamlDir, 'Pulumi.yaml'), 'utf8'))
      .map((h) => path.relative(pulumiYamlDir, h.file)).sort(),
    ['function/handler.py', 'lambda/index.js'],
    'pulumi-yaml: fn::fileArchive handlers only, S3/non-Lambda out');
});
