'use strict';

/**
 * File discovery + entry-point detection.
 *
 * Entry points are the roots of the import graph. A file that is never
 * imported is only a dead-file candidate when it is not an entry point,
 * not a test / story / config / migration, and not framework magic.
 */

const fs = require('fs');
const path = require('path');

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', '.next',
  '.nuxt', '.svelte-kit', '.output', '.astro', '.parcel-cache',
  'coverage', '.coverage', '__pycache__', '.venv', 'venv', '.tox',
  '.pytest_cache', '.mypy_cache', '.turbo', 'vendor', 'target',
]);

// Test-data directories: planted dead code lives here on purpose, so
// scanning them as real code is noise — a repo's own fixtures would
// report its own test data as dead. Excluded at any depth by default
// (fixtures/, __fixtures__/, test/fixtures, tests/fixtures, ...);
// --include-fixtures opts back in.
const FIXTURE_DIRS = new Set(['fixtures', '__fixtures__']);

const SKIP_FILES = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml']);

// .mts / .cts are TypeScript's explicit ESM / CJS extensions (batch 90):
// parsed with the TypeScript grammar like .ts. Before this they were
// invisible — a live module imported only from a .mts file false-SAFEd
// and a dead .mts file produced no finding at all.
const CODE_EXTS = new Set(['.js', '.jsx', '.ts', '.tsx', '.mts', '.cts', '.mjs', '.cjs', '.py', '.pyi', '.java', '.kt', '.kts', '.svelte', '.gjs', '.gts', '.vue', '.mdx']);
const ALL_EXTS = new Set([...CODE_EXTS, '.json', '.md', '.txt', '.yaml', '.yml', '.toml', '.html', '.css', '.xml', '.properties']);

/** Normalize OS-specific path separators to POSIX forward slashes. */
function toPosix(p) {
  return String(p || '').replace(/\\/g, '/');
}

// Maven command-line invocations (batch 136): a CI step, Makefile
// recipe, package.json script or Azure Maven task that runs
// `mvn -f ci/pom-ci.xml -Dscript.path=... verify` builds a pom
// under property layers no checked-in file declares. The shell
// readers record each invocation they see here while discover()
// runs; discover applies them after the file dispatch (a workflow
// file may be dispatched after the pom it builds). Outside a
// discover() run the collector is null and recording is a no-op,
// so the exported reader functions keep their pure shape.
let mavenInvocationCollector = null;

function recordMavenInvocation(invocation) {
  if (mavenInvocationCollector) mavenInvocationCollector.push(invocation);
}

// Build one invocation record from parsed Maven arguments.
// `resolvePath(cwd, token)` maps a path token to an absolute
// host path or null when it cannot be resolved (a shell/CI
// expression). A -f the reader cannot resolve drops the whole
// invocation — the pom it builds is unknown; an unresolvable
// -s only drops that settings layer. Property values carrying
// a shell/CI expression ($VAR, ${{ }}) are dropped; a Maven
// ${...} reference stays, for mavenEntries to interpolate.
function mavenInvocationRecord(cwd, parsed, resolvePath) {
  const properties = new Map();
  for (const [name, value] of parsed.properties) {
    if (value.includes('${{') || /\$(?!\{)/.test(value)) continue;
    properties.set(name, value);
  }
  let file = null;
  if (parsed.file) {
    file = resolvePath(cwd, parsed.file);
    if (!file) return null;
  }
  const settingsFile = parsed.settings ? resolvePath(cwd, parsed.settings) : null;
  const globalSettingsFile = parsed.globalSettings ? resolvePath(cwd, parsed.globalSettings) : null;
  return {
    cwd,
    file,
    fileGiven: Boolean(parsed.file),
    properties,
    settingsFile,
    globalSettingsFile,
    goals: parsed.goals || [],
  };
}

// Record a Maven invocation from one shell command's words, if
// the command runs mvn/mvnw. The Maven token must sit in command
// position: leading env assignments and command prefixes (env,
// sudo, sh -c, cmd /c, ...) may precede it, nothing else — a
// later `mvn` word is an argument to some other command.
function mavenInvocationFromWords(words, cwd, resolvePath) {
  if (!mavenInvocationCollector) return;
  const prefixes = new Set(['env', 'sudo', 'command', 'exec', 'time', 'sh', 'bash', 'cmd', '-c', '/c', '/k', 'call', 'pwsh', 'powershell', '-command', 'fish', 'nu', 'elvish', 'xonsh', 'then', 'do', 'else', '(']);
  let idx = -1;
  for (let i = 0; i < words.length; i++) {
    const base = words[i].replace(/^\(+/, '').replace(/^@/, '').split(/[\\/]/).pop().toLowerCase();
    if (/^mvnw?(\.(cmd|bat|exe))?$/i.test(base)) { idx = i; break; }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) continue;
    if (prefixes.has(base)) continue;
    break;
  }
  if (idx === -1) return;
  const invocation = mavenInvocationRecord(cwd, parseMavenArgs(words.slice(idx + 1)), resolvePath);
  if (invocation) recordMavenInvocation(invocation);
}

// Gradle command-line invocations (batch 139), the Gradle twin
// of the Maven recording above: a CI step, Makefile recipe,
// package.json script or Azure Gradle task that runs
// `gradlew -b ci/build-ci.gradle -Pscript.path=... build`
// selects a build file, a settings file, a start directory
// and project properties no checked-in file declares. The
// shell readers record each invocation they see here while
// discover() runs; discover applies them after the file
// dispatch, layered over the gradle.properties chain of the
// build they select. Outside a discover() run the collector
// is null and recording is a no-op.
let gradleInvocationCollector = null;

function recordGradleInvocation(invocation) {
  if (gradleInvocationCollector) gradleInvocationCollector.push(invocation);
}

// Build one invocation record from parsed Gradle arguments.
// `resolvePath(cwd, token)` maps a path token to an absolute
// host path or null when it cannot be resolved (a shell/CI
// expression). A -b, -c or -p the reader cannot resolve
// drops the whole invocation — the build it selects is
// unknown; an unresolvable -I or --include-build drops only
// that script or build. Property values carrying a shell/CI
// expression ($VAR, ${{ }}) are dropped, as for Maven.
function gradleInvocationRecord(cwd, parsed, resolvePath) {
  const cleanProps = (map) => {
    const out = new Map();
    for (const [name, value] of map) {
      if (value.includes('${{') || /\$(?!\{)/.test(value)) continue;
      out.set(name, value);
    }
    return out;
  };
  let buildFile = null;
  if (parsed.buildFile) {
    buildFile = resolvePath(cwd, parsed.buildFile);
    if (!buildFile) return null;
  }
  let settingsFile = null;
  if (parsed.settingsFile) {
    settingsFile = resolvePath(cwd, parsed.settingsFile);
    if (!settingsFile) return null;
  }
  let projectDir = null;
  if (parsed.projectDir) {
    projectDir = resolvePath(cwd, parsed.projectDir);
    if (!projectDir) return null;
  }
  const initScripts = [];
  for (const token of parsed.initScripts) {
    const resolved = resolvePath(cwd, token);
    if (resolved) initScripts.push(resolved);
  }
  const includeBuilds = [];
  for (const token of parsed.includeBuilds) {
    const resolved = resolvePath(cwd, token);
    if (resolved) includeBuilds.push(resolved);
  }
  return {
    cwd,
    buildFile,
    settingsFile,
    projectDir,
    initScripts,
    includeBuilds,
    projectProps: cleanProps(parsed.projectProps),
    systemProps: cleanProps(parsed.systemProps),
    tasks: parsed.tasks || [],
  };
}

// Record a Gradle invocation from one shell command's words,
// if the command runs gradle/gradlew — the same command-
// position rule as the Maven recording: leading env
// assignments and command prefixes may precede the token,
// nothing else.
function gradleInvocationFromWords(words, cwd, resolvePath) {
  if (!gradleInvocationCollector) return;
  const prefixes = new Set(['env', 'sudo', 'command', 'exec', 'time', 'sh', 'bash', 'cmd', '-c', '/c', '/k', 'call', 'pwsh', 'powershell', '-command', 'fish', 'nu', 'elvish', 'xonsh', 'then', 'do', 'else', '(']);
  let idx = -1;
  for (let i = 0; i < words.length; i++) {
    const base = words[i].replace(/^\(+/, '').replace(/^@/, '').split(/[\\/]/).pop().toLowerCase();
    if (/^gradlew?(\.(cmd|bat|exe))?$/i.test(base)) { idx = i; break; }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) continue;
    if (prefixes.has(base)) continue;
    break;
  }
  if (idx === -1) return;
  const invocation = gradleInvocationRecord(cwd, parseGradleArgs(words.slice(idx + 1)), resolvePath);
  if (invocation) recordGradleInvocation(invocation);
}

// Bare native-image command lines: a CI step, Makefile
// recipe, Dockerfile RUN, package.json script or any other
// command surface the shell readers already scan can run
// the GraalVM builder directly — `native-image -cp
// target/classes com.example.Main`, `--shared
// -H:Preserve=package=...`, `@native.args` — naming the
// main class and the kept packages on a command line no
// build file declares. The shell readers record each
// invocation they see here while discover() runs; discover
// applies them after the file dispatch, through the same
// argument readers the Maven/Gradle buildArgs use. Outside
// a discover() run the collector is null and recording is
// a no-op. Measured first on
// hidden_files/native-image-command-measure-2026-12-26/
// (14 packages): every bare-command shape graded exactly
// like the no-file control (9 findings, no entry),
// 0 false SAFE.
let nativeImageInvocationCollector = null;

// Record a native-image invocation from one shell
// command's words, if the command runs the builder — the
// same command-position rule as the Maven/Gradle
// recording: leading env assignments and command prefixes
// may precede the token (a $GRAALVM_HOME/bin/native-image
// path counts by basename), nothing else, so a later
// `native-image` word is an argument to some other command
// and registers nothing. An argument carrying a shell or
// CI expression ($MAIN_CLASS, ${{ inputs.main }}) names a
// value this checkout cannot see and is dropped, never
// taken for a class name; a nested-class '$' after a name
// character (Outer$Inner) is part of the class name and
// stays.
function nativeImageInvocationFromWords(words, cwd) {
  if (!nativeImageInvocationCollector) return;
  const prefixes = new Set(['env', 'sudo', 'command', 'exec', 'time', 'sh', 'bash', 'cmd', '-c', '/c', '/k', 'call', 'pwsh', 'powershell', '-command', 'fish', 'nu', 'elvish', 'xonsh', 'then', 'do', 'else', '(']);
  let idx = -1;
  for (let i = 0; i < words.length; i++) {
    const base = words[i].replace(/^\(+/, '').replace(/^@/, '').split(/[\\/]/).pop().toLowerCase();
    if (/^native-image(\.(cmd|bat|exe))?$/i.test(base)) { idx = i; break; }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) continue;
    if (prefixes.has(base)) continue;
    break;
  }
  if (idx === -1) return;
  const args = [];
  for (const raw of words.slice(idx + 1)) {
    const token = raw.replace(/^[({]+/, '').replace(/[)}`,]+$/, '');
    if (!token) continue;
    if (token.includes('${{') || /(^|[=/:,.])\$/.test(token)) continue;
    args.push(token);
  }
  // --version / --help build no image.
  if (args[0] === '--version' || args[0] === '--help' || args[0] === '-h') return;
  nativeImageInvocationCollector.push({ cwd, args });
}

function isCodeFile(p) {
  // Gradle Kotlin-DSL build scripts (build.gradle.kts,
  // settings.gradle.kts, precompiled script plugins) are build
  // configuration, read as config text by the Gradle entry readers —
  // never parsed as Kotlin code, so no findings are reported inside
  // them (batch 126). Standalone Kotlin scripts (*.main.kts, plain
  // *.kts) are code.
  if (/\.gradle\.kts$/i.test(p)) return false;
  return CODE_EXTS.has(path.extname(p).toLowerCase());
}

/**
 * Compile one .gitignore pattern into a matcher relative to the directory
 * containing that .gitignore file.
 */
function compileGitignoreLine(rawLine) {
  let line = rawLine.replace(/\r$/, '');
  if (!line || line.startsWith('#')) return null;
  // Strip unescaped trailing spaces.
  line = line.replace(/(?<!\\)\s+$/, '');
  if (!line) return null;

  let negated = false;
  if (line.startsWith('!')) {
    negated = true;
    line = line.slice(1);
  } else if (line.startsWith('\\#') || line.startsWith('\\!')) {
    line = line.slice(1);
  }
  if (!line) return null;

  let dirOnly = false;
  if (line.endsWith('/')) {
    dirOnly = true;
    line = line.slice(0, -1);
  }
  if (!line) return null;

  const anchored = line.includes('/');
  if (line.startsWith('/')) line = line.slice(1);

  // Convert gitignore glob syntax to RegExp.
  let re = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '*') {
      if (line[i + 1] === '*') {
        if (line[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if (ch === '[') {
      // Character class: [abc], [a-z], [!abc] (negated). An unclosed
      // '[' is a literal '[' (git treats it as such). Ranges pass
      // through; only backslash and ']' need escaping inside the class.
      const close = line.indexOf(']', i + 1);
      if (close === -1) {
        re += '\\[';
      } else {
        let cls = line.slice(i + 1, close);
        let neg = '';
        if (cls.startsWith('!')) { neg = '^'; cls = cls.slice(1); }
        cls = cls.replace(/[\\\]]/g, '\\$&');
        re += `[${neg}${cls}]`;
        i = close;
      }
    } else if ('[\\^$.|+(){}'.includes(ch)) {
      re += '\\' + ch;
    } else {
      re += ch;
    }
  }

  const regex = anchored
    ? new RegExp(`^${re}(?:/.*)?$`)
    : new RegExp(`(?:^|/)${re}(?:/.*)?$`);

  return { negated, dirOnly, regex };
}

function loadGitignoreRules(dir) {
  const file = path.join(dir, '.gitignore');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (_) {
    return [];
  }
  const rules = [];
  for (const line of text.split('\n')) {
    const compiled = compileGitignoreLine(line);
    if (compiled) rules.push({ baseDir: dir, ...compiled });
  }
  return rules;
}

function isIgnoredByGitignore(fullPath, isDir, rules) {
  if (!rules.length) return false;
  let ignored = false;
  // Rules sharing a baseDir share the relative path: compute it once
  // per directory instead of once per rule. A root .gitignore with 28
  // rules cost one path.relative per rule per walked entry — the
  // warm-run profile (batch 29) put the walk's gitignore checks at
  // ~8% of warm CPU. Rule order is preserved, so later rules still
  // override earlier ones.
  const relByBase = new Map();
  for (const rule of rules) {
    let rel = relByBase.get(rule.baseDir);
    if (rel === undefined) {
      rel = toPosix(path.relative(rule.baseDir, fullPath));
      relByBase.set(rule.baseDir, rel);
    }
    if (!rel || rel.startsWith('..')) continue;
    if (rule.dirOnly && !isDir) {
      // A dir-only rule still ignores files inside a matched directory,
      // which the walk skips before descending, so check full path too.
      if (!rel.includes('/')) continue;
    }
    if (rule.regex.test(rel)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

function walk(dir, out, includeFixtures, respectGitignore, inheritedRules) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return out;
  }

  const rules = respectGitignore
    ? inheritedRules.concat(loadGitignoreRules(dir))
    : inheritedRules;

  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name) || (e.name.startsWith('.') && e.name !== '.github' && e.name !== '.circleci' && e.name !== '.buildkite' && e.name !== '.woodpecker' && e.name !== '.mvn')) continue;
      if (!includeFixtures && FIXTURE_DIRS.has(e.name)) continue;
      if (respectGitignore && isIgnoredByGitignore(full, true, rules)) continue;
      walk(full, out, includeFixtures, respectGitignore, rules);
    } else if (e.isFile()) {
      if (SKIP_FILES.has(e.name)) continue;
      if (respectGitignore && isIgnoredByGitignore(full, false, rules)) continue;
      out.push(full);
    }
  }
  return out;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

/** Collect package.json entry points (main / bin / exports) as file paths. */
function packageJsonEntries(root, pkg) {
  const out = new Set();
  if (!pkg) return out;
  const add = (v) => {
    if (typeof v !== 'string') return;
    const p = path.resolve(root, v);
    out.add(p);
  };
  add(pkg.main);
  add(pkg.module);
  add(pkg.types);
  add(pkg.typings);
  if (pkg.bin) {
    if (typeof pkg.bin === 'string') add(pkg.bin);
    else Object.values(pkg.bin).forEach(add);
  }
  if (pkg.exports) {
    const collect = (v) => {
      if (typeof v === 'string') add(v);
      else if (v && typeof v === 'object') Object.values(v).forEach(collect);
    };
    collect(pkg.exports);
  }
  return out;
}

/**
 * package.json `imports` (subpath imports, e.g. "#utils": "./src/utils.js"):
 * each entry is a [target file, '#name'] pair. A target is an entry point
 * only when the `#name` is actually imported somewhere in the repo — that
 * check needs the parsed imports, so it runs in graph.js (see the
 * subpath-entries block in analyze()), not here. An unimported target
 * grades normally instead of being silently kept (Knip 6.46.0 #2408
 * shape: a file that is only a subpath-import target nobody imports is
 * KEEP, never flagged). Wildcard patterns ("#utils/*":
 * "./src/utils/*.js") are not files and are skipped; only exact `#name`
 * keys are collected.
 */
function subpathImportEntries(root, pkg) {
  const out = [];
  if (!pkg || !pkg.imports || typeof pkg.imports !== 'object') return out;
  for (const [name, value] of Object.entries(pkg.imports)) {
    if (!name.startsWith('#')) continue;
    const collect = (v) => {
      if (typeof v !== 'string') {
        if (v && typeof v === 'object') Object.values(v).forEach(collect);
        return;
      }
      if (v.includes('*')) return; // a pattern, not a file
      out.push([path.resolve(root, v), name]);
    };
    collect(value);
  }
  return out;
}

function scriptEntries(manifestDir, pkg) {
  const out = new Set();
  if (!pkg || !pkg.scripts) return out;
  for (const script of Object.values(pkg.scripts)) {
    if (typeof script !== 'string') continue;
    const pyState = { exportedPythonPath: undefined, shellVars: {},
      prefix: '', cwdUnknown: false };
    for (const line of script.split('\n')) {
      pythonCommandLineEntries(line, {
        cwd: manifestDir, root: manifestDir, out, kind: null, pyState,
      });
    }
    // A script that builds with Maven (batch 136) or Gradle
    // (batch 139): record the invocation like a CI step's,
    // resolved from this directory.
    for (const segment of script.split(/&&|\|\||[;|&]/)) {
      const words = segment.split(/[\s'"]+/).filter(Boolean);
      const resolveToken = (cwd, token) => (token.includes('$') ? null : path.resolve(cwd, token));
      mavenInvocationFromWords(words, manifestDir, resolveToken);
      gradleInvocationFromWords(words, manifestDir, resolveToken);
      nativeImageInvocationFromWords(words, manifestDir);
      // A shell script file the npm script runs (`bash
      // ci/build.sh`): follow it like a CI step's, so the code
      // files and build invocations inside it register.
      followShellScriptFile(words, {
        root: manifestDir,
        cwd: manifestDir,
        out,
        resolveToken: (cwdArg, token) => {
          const pwdPrefix = token.match(/^(?:\$PWD|\$\{PWD\})\/(.*)$/);
          if (pwdPrefix) return path.resolve(cwdArg, pwdPrefix[1]);
          return token.includes('$') ? null : path.resolve(cwdArg, token);
        },
      });
    }
    for (let token of script.split(/[\s'"]+/)) {
      if (!token) continue;
      // `--flag=path` forms (knex --knexfile=./knexfile.js,
      // node --config=./config/app.js): the path is the value after
      // `=`, not the whole token — the token as written never exists
      // on disk, so the entry was missed (Knip 6.46.0 added the same
      // reading for its own scripts parser). A `--flag` with no `=`
      // carries no path; its space-separated value (if any) is caught
      // as a bare token below.
      if (token.startsWith('--')) {
        const eq = token.indexOf('=');
        if (eq === -1) continue;
        token = token.slice(eq + 1);
      }
      if (!token || !/\.(js|jsx|ts|tsx|mts|cts|mjs|cjs|py)$/.test(token)) continue;
      if (/^https?:\/\//.test(token)) continue;
      const p = path.resolve(manifestDir, token);
      if (fs.existsSync(p)) out.add(p);
    }
  }
  return out;
}

/**
 * GitHub Actions workflow entries (batch 93): a file a workflow `run:`
 * step executes is an entry point, exactly like a package.json script
 * target — CI invokes it by path, nothing imports it. Measured before
 * this batch: a plain script run only from CI (`npx tsx plain-live.ts`)
 * graded file SAFE and its imported util cascaded file+symbol SAFE,
 * while path-shaped references (`python ci/check.py`) only reached
 * REVIEW through the string-mention net. Knip's GitHub Actions plugin
 * parses workflow run scripts the same way.
 *
 * Only `run:` values count — a filename in a step `name:`, an `env:`
 * value, a `with:` input or a YAML comment registers nothing, and
 * inside a run script an `echo`/`printf` segment or a shell comment
 * registers nothing either. Tokens resolve as paths from the step's
 * effective working directory (step `working-directory:`, else the
 * job's `defaults.run.working-directory`, else the workflow's, else
 * the repo root; a `cd` inside the script moves it for the segments
 * after it) — never by basename search, so a same-named file in
 * another directory is not kept by a bare token (the batch-31
 * hazard). `$GITHUB_WORKSPACE/...` and `${{ github.workspace }}/...`
 * resolve from the repo root. A working directory or token carrying
 * any other expression/variable is skipped, not guessed.
 *
 * The YAML reading is a line/indentation scan for the three shapes
 * that matter (defaults, jobs, steps) — no YAML dependency, the same
 * approach as the TOML readers below. Block scalars (`run: |` / `>`)
 * and step keys in any order are handled; anchors, flow mappings and
 * composite-action files are not (recorded limits).
 */
function stripYamlScalar(value) {
  let v = String(value || '').trim();
  if (!v) return '';
  if ((v.startsWith('"') && v.endsWith('"') && v.length >= 2)
    || (v.startsWith("'") && v.endsWith("'") && v.length >= 2)) {
    const quote = v[0];
    v = v.slice(1, -1);
    if (quote === "'") v = v.replace(/''/g, "'");
    else v = v.replace(/\\(.)/g, '$1');
    return v;
  }
  const comment = v.indexOf(' #');
  if (comment !== -1) v = v.slice(0, comment).trim();
  return v;
}

function parseWorkflowSteps(text) {
  const lines = String(text || '').split('\n');
  const steps = [];
  let workflowWd = '';
  let workflowShell = '';
  let inJobs = false;
  let jobIndent = -1;
  let jobChildIndent = -1;
  let currentJob = null;
  let stepsIndent = -1;
  let stepDashIndent = -1;
  let stepKeyIndent = -1;
  let currentStep = null;
  // defaults.run.working-directory, workflow-level or job-level:
  // { level, indent, runIndent } while inside a defaults block.
  let defaults = null;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].replace(/\r$/, '');
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    let content = raw.trim();
    let effectiveIndent = indent;
    let isDash = false;
    if (content === '-' || content.startsWith('- ')) {
      isDash = true;
      const afterDash = content.slice(1);
      effectiveIndent = indent + 1 + (afterDash.length - afterDash.trimStart().length);
      content = afterDash.trim();
      if (!content) {
        // A bare dash starts a step only inside a steps list.
        if (stepsIndent !== -1 && (stepDashIndent === -1 || indent === stepDashIndent)) {
          stepDashIndent = indent;
          stepKeyIndent = indent + 2;
          currentStep = { run: '', wd: '', shell: '', job: currentJob };
          steps.push(currentStep);
        }
        continue;
      }
    }
    const keyMatch = content.match(/^([A-Za-z0-9_-]+|"[^"]+"|'[^']+')\s*:(?:\s+(.*))?$/);
    if (!keyMatch) continue;
    const key = stripYamlScalar(keyMatch[1]);
    const value = keyMatch[2] === undefined ? '' : keyMatch[2].trim();

    // A block scalar value: consume the indented lines that follow.
    // Only `run:` needs the text; other block scalars are skipped the
    // same way so their lines are never read as YAML keys.
    let scalar = value;
    if (/^[|>][+-]?\d?\s*(#.*)?$/.test(value)) {
      const folded = value.startsWith('>');
      const block = [];
      let blockIndent = -1;
      let j = i + 1;
      for (; j < lines.length; j++) {
        const blockRaw = lines[j].replace(/\r$/, '');
        if (!blockRaw.trim()) { block.push(''); continue; }
        const blockLineIndent = blockRaw.length - blockRaw.trimStart().length;
        if (blockLineIndent <= effectiveIndent) break;
        if (blockIndent === -1) blockIndent = blockLineIndent;
        block.push(blockRaw.slice(Math.min(blockIndent, blockLineIndent)));
      }
      while (block.length && block[block.length - 1] === '') block.pop();
      scalar = folded ? block.join(' ') : block.join('\n');
      i = j - 1;
    }

    if (indent === 0 && !isDash) {
      inJobs = key === 'jobs';
      jobIndent = -1;
      jobChildIndent = -1;
      currentJob = null;
      stepsIndent = -1;
      currentStep = null;
      defaults = key === 'defaults' ? { level: 'workflow', indent: 0, runIndent: -1 } : null;
      continue;
    }

    if (defaults && indent <= defaults.indent) defaults = null;
    if (defaults) {
      if (key === 'run' && !value) defaults.runIndent = indent;
      else if (key === 'working-directory' && defaults.runIndent !== -1 && indent > defaults.runIndent) {
        if (defaults.level === 'workflow') workflowWd = stripYamlScalar(scalar);
        else if (currentJob) currentJob.wd = stripYamlScalar(scalar);
      } else if (key === 'shell' && defaults.runIndent !== -1 && indent > defaults.runIndent) {
        if (defaults.level === 'workflow') workflowShell = stripYamlScalar(scalar);
        else if (currentJob) currentJob.shell = stripYamlScalar(scalar);
      }
      continue;
    }

    if (!inJobs) continue;
    if (jobIndent === -1) jobIndent = indent;
    if (indent === jobIndent && !isDash) {
      currentJob = { wd: '', shell: '' };
      jobChildIndent = -1;
      stepsIndent = -1;
      currentStep = null;
      continue;
    }
    if (!currentJob || indent < jobIndent) continue;
    if (jobChildIndent === -1 && indent > jobIndent) jobChildIndent = indent;

    if (stepsIndent !== -1) {
      if (isDash && (stepDashIndent === -1 || indent === stepDashIndent)) {
        stepDashIndent = indent;
        stepKeyIndent = effectiveIndent;
        currentStep = { run: '', wd: '', shell: '', job: currentJob };
        steps.push(currentStep);
        // The dash line's own key is a step key (`- run: node x.js`).
        if (key === 'run') currentStep.run = /^[|>]/.test(value) ? scalar : stripYamlScalar(scalar);
        else if (key === 'working-directory') currentStep.wd = stripYamlScalar(scalar);
        else if (key === 'shell') currentStep.shell = stripYamlScalar(scalar);
        continue;
      } else if (!isDash && indent <= stepsIndent) {
        stepsIndent = -1;
        currentStep = null;
        // Fall through: a job-level key after the steps list.
      } else if (currentStep && !isDash && indent === stepKeyIndent) {
        if (key === 'run') currentStep.run = /^[|>]/.test(value) ? scalar : stripYamlScalar(scalar);
        else if (key === 'working-directory') currentStep.wd = stripYamlScalar(scalar);
        else if (key === 'shell') currentStep.shell = stripYamlScalar(scalar);
        continue;
      } else {
        // Nested step content (with:, env:, ...) or a list inside a
        // step: never a run step of its own.
        continue;
      }
    }

    if (indent === jobChildIndent && !isDash) {
      if (key === 'steps' && !value) {
        stepsIndent = indent;
        stepDashIndent = -1;
        stepKeyIndent = -1;
        currentStep = null;
      } else if (key === 'defaults' && !value) {
        defaults = { level: 'job', indent, runIndent: -1 };
      }
    }
  }
  // Job defaults may be declared after the steps list; settle each
  // step's job working directory from its job once parsing is done.
  for (const step of steps) {
    step.jobWd = step.job ? step.job.wd : '';
    step.jobShell = step.job ? step.job.shell : '';
    delete step.job;
  }
  return { steps, workflowWd, workflowShell };
}

// Follow a script file a command surface names: a workflow step,
// Makefile recipe, package.json script or any other scanned
// command that runs `bash ci/build.sh`, `./ci/build.sh` or
// `source ci/env.sh` executes the commands inside that file, but
// the file itself was never read — a code file only the script
// runs graded file + symbol SAFE, and a Maven/Gradle/native-image
// invocation inside it recorded nothing. Measured first on
// hidden_files/shell-script-follow-measure-2026-12-26/ (26
// packages): every script-named shape graded exactly like the
// unreferenced-script control, 2 false SAFE each; a
// native-image command inside a script registered nothing.
//
// The PowerShell and batch spellings of the same shape were
// measured next (hidden_files/powershell-batch-measure-
// 2026-12-27/, 35 packages): `pwsh -File ci/build.ps1`,
// `powershell -ExecutionPolicy Bypass -File ci\build.ps1`, a
// `shell: pwsh` step's `./ci/build.ps1`, `pwsh -Command
// ./ci/build.ps1`, an Azure PowerShell task's filePath, `call
// ci\build.bat`, `cmd /c ci\build.bat`, nested scripts,
// $PSScriptRoot / %~dp0 paths, Set-Location / cd /d inside the
// script and a native-image command inside a .ps1 all graded
// exactly like the unreferenced-script control (4 findings,
// 2 false SAFE, no entry); only dot-sourcing registered, by
// accident of the shell reader. So the reader follows those
// files too, each parsed in its own language: PowerShell
// comments and Write-Host register nothing, batch rem / ::
// comments and echo register nothing, and the script-directory
// variables ($PSScriptRoot, %~dp0) name the script's directory.
//
// Only a script in command position is followed: leading env
// assignments and command prefixes may precede it, an
// interpreter (`bash -euo pipefail ci/build.sh`, `pwsh -File
// ci/build.ps1`, `cmd /c ci\build.bat`) or `source` / `.` /
// `call` / Import-Module names it, and a direct invocation must
// carry a path (`./ci/build.sh`, `ci\build.bat` — a bare
// `build.sh` / `build.ps1` is a PATH lookup, not this checkout;
// a bare `build.bat` inside a batch file or after `call` does
// run from the current directory, cmd's search order). An echo,
// cat, chmod or docker-run argument naming the file executes
// nothing and follows nothing; a variable or missing file is
// skipped, not guessed. The script's commands resolve from the
// invoking command's working directory, as the shell runs them;
// a sourced / dot-sourced / called script shares the session,
// so a `cd` inside it moves the caller, an executed script's
// `cd` does not. Inside the script, `$(dirname "$0")` /
// `${BASH_SOURCE[0]%/*}` and a variable assigned from them name
// the script's own directory, as do $PSScriptRoot and %~dp0 in
// theirs. Nesting is bounded and a script already followed from
// the same working directory is not read again, so include
// cycles terminate.
//
// The remaining launch spellings were measured next
// (hidden_files/script-launch-measure-2026-12-27/, 20
// packages): a PowerShell encoded command (`pwsh
// -EncodedCommand <base64 UTF-16LE>`), a batch `start
// [/wait] ci\\build.bat` launch and a fish script (`fish
// ci/build.fish`, a `shell: fish` step's `./ci/build.fish`)
// all graded exactly like the unreferenced-script control.
// An encoded command decodes exactly and scans as
// PowerShell in a child process; `start` launches a batch
// file or an interpreter command in a new process (a .ps1
// or .fish name only opens its file association); a fish
// script is followed and parsed as fish, `(status
// dirname)` naming its own directory.
//
// The remaining shells were measured next
// (hidden_files/alt-shell-measure-2026-12-27/, 20
// packages): a Nushell, elvish or xonsh script
// (`nu ci/build.nu`, `elvish ci/build.elv`,
// `xonsh ci/build.xsh`, a `shell: nu` step's
// `./ci/build.nu`) and a PowerShell Start-Process launch
// (`Start-Process pwsh -ArgumentList '-File',
// 'ci/build.ps1'`, its `start` alias naming a .bat) all
// graded exactly like the unreferenced-script control,
// while `bash ci/build.nu` wrongly registered through
// the generic shell reading. Each is now followed in
// its own language — `source` / `use` inside Nushell
// resolve from the containing file's directory, as
// Nushell looks them up; elvish `-compileonly` and
// xonsh `-n` only check syntax and execute nothing;
// Start-Process reads -FilePath / -ArgumentList /
// -WorkingDirectory and launches in a child process (a
// .ps1 / .nu name only opens its file association) —
// and an interpreter handed another language's script
// registers nothing, whichever pair it is.
function scriptKindOf(token) {
  if (/\.(ps1|psm1)$/i.test(token)) return 'powershell';
  if (/\.(bat|cmd)$/i.test(token)) return 'batch';
  if (/\.fish$/i.test(token)) return 'fish';
  if (/\.nu$/i.test(token)) return 'nushell';
  if (/\.elv$/i.test(token)) return 'elvish';
  if (/\.xsh$/i.test(token)) return 'xonsh';
  return 'shell';
}

// The language a script extension declares, or null when
// the name carries no known script extension. An
// interpreter handed a script of another language runs
// nothing this reader credits.
function scriptExtKind(token) {
  if (/\.(sh|bash|zsh|ksh|ash|dash)$/i.test(token)) return 'shell';
  const kind = scriptKindOf(token);
  return kind === 'shell' ? null : kind;
}

// A PowerShell encoded command is base64 of the UTF-16LE
// command text. Decode it exactly: strict base64 (a
// variable, a truncated payload or invalid characters
// decode to nothing, not a guess) and a printable
// UTF-16LE result — a UTF-8 payload decodes to gibberish
// that names no file either way.
function decodeEncodedCommand(token) {
  const text = String(token || '');
  if (!text || text.length % 4 !== 0
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
  const bytes = Buffer.from(text, 'base64');
  if (!bytes.length || bytes.length % 2 !== 0
    || bytes.toString('base64') !== text) return null;
  const decoded = bytes.toString('utf16le');
  if (!decoded || /[\u0000-\u0008\u000e-\u001f\ufffd]/.test(decoded)) return null;
  return decoded;
}

function followShellScriptFile(words, ctx) {
  const clean = (w) => String(w || '').replace(/^[({]+/, '').replace(/[)}`,:;]+$/, '');
  const baseOf = (w) => clean(w).split(/[\\/]/).pop().replace(/^[@^]/, '').toLowerCase().replace(/\.exe$/, '');
  const prefixes = new Set(['then', 'do', 'else', 'time', 'sudo', 'command', 'exec', '!', '{', '(', '&', 'and', 'or', 'not']);
  let idx = 0;
  const prefixEnv = {};
  while (idx < words.length) {
    const word = clean(words[idx]);
    const assign = word.match(/^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/);
    if (assign) { prefixEnv[assign[1]] = assign[2]; idx++; continue; }
    if (prefixes.has(word)) { idx++; continue; }
    if (baseOf(word) === 'env') { idx++; continue; }
    if (idx > 0 && word.startsWith('-') && baseOf(words[idx - 1]) === 'env') { idx++; continue; }
    break;
  }
  if (idx >= words.length) return null;
  if (ctx.segment) {
    const trueWords = shellLineTokens(ctx.segment, ctx.state && ctx.state.kind)
      .filter((t) => t.value !== undefined).map((t) => t.value);
    if (trueWords.length && trueWords.every(
      (w) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w))) return null;
  }
  const first = clean(words[idx]).replace(/^@/, '');
  const firstBase = baseOf(words[idx]);
  const state = ctx.state || { depth: 0, seen: new Set(), scriptDir: null, kind: null };
  let token = null;
  let sourced = false;
  let direct = false;
  let kind = null;
  // An inline command (`pwsh -Command ...`, `cmd /c ...`) runs in
  // a child process: scan it in its own language so a script it
  // names follows and its `cd` resolves its own later commands,
  // but the caller's directory does not move.
  const inline = (rest, inlineKind, inlineCwd) => {
    if (!rest.length) return null;
    shellScriptEntries(ctx.root, inlineCwd || ctx.cwd, rest.join(' '), ctx.out,
      ctx.actionDir, ctx.resolveOverride,
      { depth: state.depth, seen: state.seen, scriptDir: state.scriptDir, kind: inlineKind,
        pyExportedPythonPath: state.pyExportedPythonPath });
    return null;
  };
  if (['sh', 'bash', 'zsh', 'ksh', 'ash', 'dash'].includes(firstBase)) {
    let i = idx + 1;
    while (i < words.length) {
      const word = clean(words[i]);
      if (/^-[A-Za-z]*c[A-Za-z]*$/.test(word)) {
        // `sh -c 'bash ci/build.sh'`: the rest of the segment is
        // the inline command, already flattened by word splitting.
        return followShellScriptFile(words.slice(i + 1),
          { ...ctx, segment: null });
      }
      if (word === '--') { i++; break; }
      if (/^[-+]/.test(word)) {
        if (['-o', '+o', '-O', '+O', '--rcfile', '--init-file'].includes(word)
          || /^[-+][A-Za-z]*[oO]$/.test(word)) i++;
        i++;
        continue;
      }
      break;
    }
    if (i >= words.length) return null;
    token = clean(words[i]);
    // An interpreter handed another language's script runs
    // nothing this reader credits: bash ci/build.fish and
    // bash ci/build.ps1 are not shell scripts.
    if (scriptExtKind(token) && scriptExtKind(token) !== 'shell') return null;
    kind = 'shell';
  } else if (firstBase === 'fish') {
    // fish [options] [FILE [ARG...]]; -c runs its argument
    // as fish commands instead of a file, -C runs an init
    // command before the file, and -n only checks syntax —
    // it executes nothing.
    let i = idx + 1;
    while (i < words.length) {
      const word = clean(words[i]);
      if (word === '--') { i++; break; }
      const long = word.match(/^--([a-z-]+)(?:=(.*))?$/);
      if (long) {
        const name = long[1];
        if (name === 'no-execute') return null;
        if (name === 'command') {
          const rest = long[2] !== undefined
            ? [long[2], ...words.slice(i + 1)] : words.slice(i + 1);
          return inline(rest, 'fish');
        }
        if (name === 'init-command') {
          const rest = long[2] !== undefined ? [long[2]] : words.slice(i + 1, i + 2);
          inline(rest, 'fish');
          i += long[2] !== undefined ? 1 : 2;
          continue;
        }
        if (['debug-level', 'debug-output', 'profile', 'profile-startup', 'features'].includes(name)
          && long[2] === undefined) i++;
        i++;
        continue;
      }
      if (/^-[A-Za-z]+$/.test(word)) {
        if (/n/.test(word)) return null;
        if (/c$/.test(word)) return inline(words.slice(i + 1), 'fish');
        if (/C$/.test(word)) {
          inline(words.slice(i + 1, i + 2), 'fish');
          i += 2;
          continue;
        }
        if (/[dp]$/.test(word)) i++;
        i++;
        continue;
      }
      break;
    }
    if (i >= words.length) return null;
    token = clean(words[i]);
    if (token === '-') return null;
    if (scriptExtKind(token) && scriptExtKind(token) !== 'fish') return null;
    kind = 'fish';
  } else if (firstBase === 'nu') {
    // nu [flags] [script file] [script arguments]: -c /
    // --commands runs its argument as Nushell code instead
    // of a file, -e / --execute runs its argument before
    // the REPL (ignored when -c or a script file is given),
    // and --config / --env-config name startup files that
    // load (and run) before either, unless -n skips them.
    // The server modes (--lsp / --mcp / --dap) and the
    // --ide-* queries execute no script.
    const valueLongs = new Set(['table-mode', 'error-style',
      'include-path', 'plugin-config', 'config-home', 'plugins',
      'experimental-options', 'log-level', 'log-target',
      'log-file', 'log-include', 'log-exclude', 'mcp-transport',
      'mcp-port', 'mcp-host', 'mcp-allowed-hosts',
      'mcp-allowed-origins']);
    const configFiles = [];
    let executeCode = null;
    // Word splitting flattens the quoted --execute code
    // into the words after it, so a script file following
    // the code is only visible in the raw segment. When
    // one follows, --execute is ignored (Nushell's rule):
    // jump to the trailing words and parse them as flags
    // and the script file.
    const executeJump = () => {
      if (!ctx.segment) return -1;
      const m = String(ctx.segment).match(
        /(?:^|\s)(?:-e|--execute)(?:=|\s+)(['"])(.+?)\1\s+(\S[\s\S]*)$/);
      if (!m) return -1;
      const trailing = m[3].trim().split(/\s+/).filter(Boolean);
      return words.length - trailing.length;
    };
    let noConfig = false;
    let i = idx + 1;
    while (i < words.length) {
      const word = clean(words[i]);
      if (word === '--') { i++; break; }
      const long = word.match(/^--([a-z-]+)(?:=(.*))?$/);
      if (long) {
        const name = long[1];
        if (name === 'commands') {
          const rest = long[2] !== undefined
            ? [long[2], ...words.slice(i + 1)] : words.slice(i + 1);
          for (const file of noConfig ? [] : configFiles) {
            followShellScriptFile(['source', file],
              { ...ctx, state: { ...state, kind: 'nushell' } });
          }
          return inline(rest, 'nushell');
        }
        if (name === 'execute') {
          const jump = executeJump();
          if (jump > i) { i = jump; continue; }
          executeCode = long[2] !== undefined
            ? [long[2]] : words.slice(i + 1, i + 2);
          i += long[2] !== undefined ? 1 : 2;
          continue;
        }
        if (name === 'config' || name === 'env-config') {
          const file = long[2] !== undefined ? long[2] : clean(words[i + 1]);
          if (file) configFiles.push(file);
          i += long[2] !== undefined ? 1 : 2;
          continue;
        }
        if (name === 'no-config-file') noConfig = true;
        if (['lsp', 'mcp', 'dap', 'help', 'version'].includes(name)
          || name.startsWith('ide-')) return null;
        if (valueLongs.has(name) && long[2] === undefined) i++;
        i++;
        continue;
      }
      const short = word.match(/^-([A-Za-z]+)(?:=(.*))?$/);
      if (short) {
        const letters = short[1];
        if (/[hv]/.test(letters)) return null;
        if (letters.includes('n')) noConfig = true;
        if (/c$/.test(letters)) {
          const rest = short[2] !== undefined
            ? [short[2], ...words.slice(i + 1)] : words.slice(i + 1);
          for (const file of noConfig ? [] : configFiles) {
            followShellScriptFile(['source', file],
              { ...ctx, state: { ...state, kind: 'nushell' } });
          }
          return inline(rest, 'nushell');
        }
        if (/e$/.test(letters)) {
          const jump = executeJump();
          if (jump > i) { i = jump; continue; }
          executeCode = short[2] !== undefined
            ? [short[2]] : words.slice(i + 1, i + 2);
          i += short[2] !== undefined ? 1 : 2;
          continue;
        }
        if (/[Im]$/.test(letters) && short[2] === undefined) i++;
        i++;
        continue;
      }
      break;
    }
    if (i >= words.length) {
      // No script file: an --execute argument still runs
      // (before the REPL), after the startup files.
      if (executeCode) {
        for (const file of noConfig ? [] : configFiles) {
          followShellScriptFile(['source', file],
            { ...ctx, state: { ...state, kind: 'nushell' } });
        }
        return inline(executeCode, 'nushell');
      }
      return null;
    }
    token = clean(words[i]);
    if (token === '-') return null;
    if (scriptExtKind(token) && scriptExtKind(token) !== 'nushell') return null;
    kind = 'nushell';
    // Startup files run before the script, in its session:
    // a `cd` in one moves where the script's relative
    // commands resolve.
    for (const file of noConfig ? [] : configFiles) {
      const endCwd = followShellScriptFile(['source', file],
        { ...ctx, state: { ...state, kind: 'nushell' } });
      if (endCwd) ctx = { ...ctx, cwd: endCwd };
    }
  } else if (firstBase === 'elvish') {
    // elvish [flags] [script] [args]: -c treats the first
    // argument as code instead of a filename, -compileonly
    // parses and compiles without executing, and -rc names
    // the interactive RC file, which a script run does not
    // evaluate.
    const valueFlags = new Set(['log', 'rc', 'db', 'sock', 'bin',
      'cpuprofile', 'deprecation-level']);
    let i = idx + 1;
    while (i < words.length) {
      const word = clean(words[i]);
      if (word === '--') { i++; break; }
      const flag = word.match(/^-([a-z][a-z-]*)(?:=(.*))?$/);
      if (!flag) break;
      const name = flag[1];
      if (name === 'c') return inline(words.slice(i + 1), 'elvish');
      if (['compileonly', 'version', 'buildinfo', 'help', 'lsp',
        'daemon', 'web'].includes(name)) return null;
      if (valueFlags.has(name) && flag[2] === undefined) i++;
      i++;
    }
    if (i >= words.length) return null;
    token = clean(words[i]);
    if (token === '-') return null;
    if (scriptExtKind(token) && scriptExtKind(token) !== 'elvish') return null;
    kind = 'elvish';
  } else if (firstBase === 'xonsh' || (firstBase === 'xxonsh' && state.kind === 'xonsh')) {
    // xonsh [-c COMMAND] [-n] [--rc RC ...] [script-file]:
    // -c runs a single command, -n / --no-execute only
    // checks syntax, --rc files load before the script
    // (argparse takes every following name as an RC file),
    // and the format / check / lint subcommands run no
    // script.
    let i = idx + 1;
    let scriptCwd = ctx.cwd;
    while (i < words.length) {
      const word = clean(words[i]);
      if (word === '--') { i++; break; }
      if (['format', 'check', 'lint'].includes(word) && i === idx + 1) return null;
      if (word === '-c' || word === '--command') {
        return inline(words.slice(i + 1), 'xonsh', scriptCwd);
      }
      if (word === '-n' || word === '--no-execute'
        || word === '-h' || word === '--help'
        || word === '-V' || word === '--version') return null;
      if (word === '--rc') {
        i++;
        while (i < words.length && !clean(words[i]).startsWith('-')) {
          const endCwd = followShellScriptFile(['source', clean(words[i])],
            { ...ctx, cwd: scriptCwd, state: { ...state, kind: 'xonsh' } });
          if (endCwd) scriptCwd = endCwd;
          i++;
        }
        continue;
      }
      const flag = word.match(/^-{1,2}([A-Za-z][A-Za-z-]*)(?:=(.*))?$/);
      if (flag) {
        if (['D', 'st', 'shell-type', 'config-path'].includes(flag[1])
          && flag[2] === undefined) i++;
        i++;
        continue;
      }
      break;
    }
    if (i >= words.length) return null;
    token = clean(words[i]);
    if (token === '-') return null;
    if (scriptExtKind(token) && scriptExtKind(token) !== 'xonsh') return null;
    kind = 'xonsh';
    if (scriptCwd !== ctx.cwd) ctx = { ...ctx, cwd: scriptCwd };
  } else if (firstBase === 'start-process' || firstBase === 'saps'
    || (firstBase === 'start' && state.kind === 'powershell')) {
    // PowerShell Start-Process (aliases saps, start)
    // launches a program in a new process:
    // Start-Process [-FilePath] <program>
    // [[-ArgumentList] <args>] [-WorkingDirectory <dir>]
    // [-Wait] ... Parameter names may be abbreviated to an
    // unambiguous prefix. Naming a .ps1 / .nu / .sh file
    // only opens its file association; an interpreter
    // command is how those run. In a POSIX shell or batch
    // file the cmdlet does not exist.
    if (state.kind && state.kind !== 'powershell') return null;
    const params = ['filepath', 'argumentlist', 'workingdirectory',
      'credential', 'loaduserprofile', 'nonewwindow', 'passthru',
      'redirectstandarderror', 'redirectstandardinput',
      'redirectstandardoutput', 'usenewenvironment', 'verb',
      'wait', 'windowstyle', 'useshellexecute'];
    const paramOf = (word) => {
      const m = String(word || '').match(/^-([A-Za-z]+)(?::(.*))?$/);
      if (!m) return null;
      const name = m[1].toLowerCase();
      const alias = { path: 'filepath', pspath: 'filepath', args: 'argumentlist' }[name];
      if (alias) return { name: alias, value: m[2] };
      const hits = params.filter((p) => p.startsWith(name));
      return hits.length === 1 ? { name: hits[0], value: m[2] } : null;
    };
    const switches = new Set(['loaduserprofile', 'nonewwindow',
      'passthru', 'usenewenvironment', 'wait', 'useshellexecute']);
    // Inside an ArgumentList array, a word like -File is the
    // launched program's argument, not an abbreviated
    // -FilePath: only an exact parameter name (or a switch)
    // ends the array.
    const endsArgs = (word) => {
      const param = paramOf(word);
      if (!param) return false;
      const name = String(word).match(/^-([A-Za-z]+)/)[1].toLowerCase();
      return switches.has(param.name) || params.includes(name)
        || ['path', 'pspath', 'args'].includes(name);
    };
    let program = null;
    let argWords = [];
    let workingDir = null;
    let verb = null;
    let i = idx + 1;
    while (i < words.length) {
      const word = clean(words[i]).replace(/,$/, '');
      const param = paramOf(word);
      if (param) {
        if (switches.has(param.name)) { i++; continue; }
        if (param.name === 'argumentlist') {
          i++;
          if (param.value !== undefined) argWords.push(param.value);
          while (i < words.length && !endsArgs(clean(words[i]))) {
            const arg = clean(words[i]).replace(/,$/, '');
            if (arg && arg !== ',') argWords.push(arg);
            i++;
          }
          continue;
        }
        const value = param.value !== undefined
          ? param.value : clean(words[i + 1]).replace(/,$/, '');
        if (param.name === 'filepath') program = value;
        else if (param.name === 'workingdirectory') workingDir = value;
        else if (param.name === 'verb') verb = value;
        i += param.value !== undefined ? 1 : 2;
        continue;
      }
      if (!program) { program = word; i++; continue; }
      // The second positional is the ArgumentList.
      while (i < words.length && !endsArgs(clean(words[i]))) {
        const arg = clean(words[i]).replace(/,$/, '');
        if (arg && arg !== ',') argWords.push(arg);
        i++;
      }
    }
    if (!program) return null;
    if (verb && !/^(runas|open)$/i.test(verb)) return null;
    if (/\.(ps1|psm1|fish|sh|bash|zsh|nu|elv|xsh)$/i.test(program)) return null;
    let startCwd = ctx.cwd;
    if (workingDir) {
      const resolved = ctx.resolveToken(ctx.cwd, workingDir.replace(/\\/g, '/'));
      if (!resolved) return null;
      startCwd = resolved;
    }
    // An interpreter program runs the code file its
    // arguments name, from the working directory.
    if (['node', 'nodejs', 'python', 'python3', 'deno', 'bun',
      'ruby', 'php', 'perl'].includes(baseOf(program))) {
      for (const arg of argWords) {
        if (!/\.(js|jsx|ts|tsx|mts|cts|mjs|cjs|py|rb|php|pl)$/i.test(arg)) continue;
        const p = ctx.resolveToken(startCwd, arg.replace(/\\/g, '/'));
        if (p && fs.existsSync(p) && fs.statSync(p).isFile()) ctx.out.add(p);
        break;
      }
    }
    return followShellScriptFile([program, ...argWords], {
      ...ctx,
      cwd: startCwd,
      segment: null,
      exactArgv: !pyIsInterpreter(baseOf(program)),
      state: { ...state, kind: 'powershell' },
    });
  } else if (firstBase === 'start' && (state.kind === 'batch' || !state.kind)) {
    // Batch `start` launches a program in a new process:
    // start ["title"] [/wait] [/b] [/d <dir>] <program>
    // [args]. In PowerShell `start` is the Start-Process
    // alias and in a POSIX shell it is not cmd's builtin,
    // so only a batch (or undeclared) surface reads it.
    // The quoted title is only visible in the raw segment —
    // word splitting has already stripped its quotes — so
    // re-tokenize that when the caller kept it.
    let raw = null;
    if (ctx.segment) {
      raw = [...String(ctx.segment).matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)]
        .map((m) => ({
          value: m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3],
          quoted: m[1] !== undefined || m[2] !== undefined,
        }));
      const at = raw.findIndex((t) => baseOf(t.value) === 'start');
      raw = at >= 0 ? raw.slice(at + 1) : null;
    }
    if (!raw) {
      raw = words.slice(idx + 1).map((w) => ({ value: clean(w), quoted: false }));
    }
    let startCwd = ctx.cwd;
    let i = 0;
    let titleSeen = false;
    while (i < raw.length) {
      const word = raw[i].value.replace(/^@/, '');
      const lower = word.toLowerCase();
      if (!titleSeen && raw[i].quoted && i === 0) { titleSeen = true; i++; continue; }
      if (['/wait', '/b', '/min', '/max', '/separate', '/shared', '/low',
        '/normal', '/high', '/realtime', '/abovenormal', '/belownormal',
        '/node'].includes(lower)) { i++; continue; }
      if (lower === '/affinity') { i += 2; continue; }
      if (lower === '/d') {
        const dir = raw[i + 1] && raw[i + 1].value;
        if (!dir) return null;
        const resolved = ctx.resolveToken(ctx.cwd, dir.replace(/\\/g, '/'));
        if (!resolved) return null;
        startCwd = resolved;
        i += 2;
        continue;
      }
      break;
    }
    if (i >= raw.length) return null;
    const program = raw[i].value.replace(/^@/, '');
    // Naming a .ps1 / .fish / .sh file only opens its file
    // association; an interpreter command is how those run.
    if (/\.(ps1|psm1|fish|sh|bash|zsh|nu|elv|xsh)$/i.test(program)) return null;
    return followShellScriptFile(
      [program, ...raw.slice(i + 1).map((t) => t.value)],
      {
        ...ctx,
        cwd: startCwd,
        segment: null,
        exactArgv: true,
        state: { ...state, kind: 'batch' },
      });
  } else if (firstBase === 'pwsh' || firstBase === 'powershell') {
    // pwsh [-File] <path> [args], pwsh -Command <command>: the
    // switches that take a value consume it, so a value is never
    // taken for the script path. An encoded command is base64
    // UTF-16LE; it decodes exactly and scans as PowerShell in
    // a child process, like -Command.
    const valueFlags = new Set(['executionpolicy', 'inputformat', 'outputformat',
      'windowstyle', 'workingdirectory', 'configurationname', 'settingsfile',
      'custompipename', 'ep']);
    let i = idx + 1;
    let workingDir = null;
    while (i < words.length) {
      const word = clean(words[i]);
      const flag = word.match(/^-([A-Za-z?]+)(?::(.*))?$/);
      if (!flag) break;
      const name = flag[1].toLowerCase();
      if (name === 'file' || name === 'fi' || name === 'fil' || name === 'f') { i++; break; }
      if (name === 'command' || name === 'c' || name.startsWith('comm')) {
        const inlineCwd = workingDir
          ? ctx.resolveToken(ctx.cwd, workingDir.replace(/\\/g, '/')) : null;
        return inline(words.slice(i + 1), 'powershell', inlineCwd);
      }
      if (name === 'encodedcommand' || name === 'e' || name === 'ec' || name.startsWith('enc')) {
        const payload = flag[2] !== undefined ? flag[2] : clean(words[i + 1]);
        const decoded = decodeEncodedCommand(payload);
        if (!decoded) return null;
        const inlineCwd = workingDir
          ? ctx.resolveToken(ctx.cwd, workingDir.replace(/\\/g, '/')) : null;
        if (workingDir && !inlineCwd) return null;
        shellScriptEntries(ctx.root, inlineCwd || ctx.cwd, decoded, ctx.out,
          ctx.actionDir, ctx.resolveOverride,
          { depth: state.depth, seen: state.seen, scriptDir: state.scriptDir, kind: 'powershell',
            pyExportedPythonPath: state.pyExportedPythonPath });
        return null;
      }
      if (name === 'workingdirectory') {
        workingDir = flag[2] !== undefined ? flag[2] : clean(words[i + 1]);
      }
      if (valueFlags.has(name) && flag[2] === undefined) i++;
      i++;
    }
    if (i >= words.length) return null;
    token = clean(words[i]);
    if (token === '-') return null;
    if (scriptExtKind(token) && scriptExtKind(token) !== 'powershell') return null;
    kind = 'powershell';
    // -WorkingDirectory <dir> starts the script in that
    // directory: the script path and its relative commands
    // resolve there, not in the caller's directory.
    if (workingDir) {
      const resolved = ctx.resolveToken(ctx.cwd, workingDir.replace(/\\/g, '/'));
      if (!resolved) return null;
      ctx = { ...ctx, cwd: resolved };
    }
  } else if (firstBase === 'cmd') {
    // cmd only executes what /c or /k names; a bare `cmd
    // ci\build.bat` opens an interactive session and runs
    // nothing from the checkout.
    let i = idx + 1;
    while (i < words.length) {
      const word = clean(words[i]).toLowerCase();
      if (word === '/c' || word === '/k') return inline(words.slice(i + 1), 'batch');
      if (!word.startsWith('/')) return null;
      i++;
    }
    return null;
  } else if (firstBase === 'call') {
    // Batch `call ci\build.bat` runs the file in the same cmd
    // session (its `cd` moves the caller); `call :label` is a
    // subroutine in the same file, not a file at all.
    if (idx + 1 >= words.length) return null;
    token = clean(words[idx + 1]);
    if (token.startsWith(':')) return null;
    if (state.kind && state.kind !== 'batch') return null;
    if (scriptExtKind(token) && scriptExtKind(token) !== 'batch') return null;
    sourced = true;
    kind = 'batch';
  } else if (firstBase === 'import-module' || firstBase === 'ipmo') {
    // Import-Module ./ci/mod.psm1 executes the module's top
    // level in this session.
    const valueFlags = new Set(['scope', 'minimumversion', 'requiredversion',
      'maximumversion', 'argumentlist', 'prefix', 'name']);
    let i = idx + 1;
    while (i < words.length) {
      const word = clean(words[i]);
      const flag = word.match(/^-([A-Za-z]+)(?::(.*))?$/);
      if (!flag) break;
      if (valueFlags.has(flag[1].toLowerCase()) && flag[2] === undefined) i++;
      i++;
    }
    if (i >= words.length) return null;
    token = clean(words[i]);
    sourced = true;
    kind = 'powershell';
  } else if (first === 'source' || first === '.' || first === 'source-env'
    || (first === 'use' && (state.kind === 'nushell' || state.kind === 'elvish'))
    || (first === 'overlay' && state.kind === 'nushell'
      && clean(words[idx + 1] || '').toLowerCase() === 'use')
    || (first === 'run' && state.kind === 'nushell')
    || (state.kind === 'xonsh' && ['source-foreign', 'source-bash',
      'source-zsh', 'source-sh', 'source-cmd'].includes(first))) {
    // Sourcing runs the file in this session (its `cd`
    // moves the caller): POSIX / fish `source`, Nushell
    // `source` / `source-env`, xonsh `source`. Nushell
    // `use` / `overlay use` load a module (its top level
    // and export-env run) and `run` runs a script as a
    // pipeline stage in a child; elvish `use ./lib/helper`
    // imports helper.elv. A relative Nushell / elvish
    // source or use path is looked up from the directory
    // of the file that contains the call, not the working
    // directory. xonsh source-foreign runs a foreign
    // shell's file in that shell and imports its
    // environment; --dry-run only shows the command.
    let i = idx + 1;
    if (first === 'overlay') i++;
    if (['source-foreign', 'source-bash', 'source-zsh',
        'source-sh', 'source-cmd'].includes(first)) {
      if (words.some((w) => ['-d', '--dry-run'].includes(clean(w)))) return null;
      if (first === 'source-foreign') {
        const shellName = clean(words[i] || '').toLowerCase();
        kind = shellName === 'cmd' ? 'batch' : 'shell';
        i++;
      } else {
        kind = first === 'source-cmd' ? 'batch' : 'shell';
      }
      while (i < words.length && clean(words[i]).startsWith('-')) {
        if (['--envcmd', '--aliascmd', '--sourcer', '--extra-args',
          '--prevcmd', '--postcmd', '--funcscmd'].includes(clean(words[i]))) i++;
        i++;
      }
      if (i >= words.length) return null;
      token = clean(words[i]);
      sourced = true;
    } else {
      // xonsh `source -e file` ignores the extension check.
      if (state.kind === 'xonsh' && ['-e', '--ignore-ext'].includes(clean(words[i] || ''))) i++;
      if (i >= words.length) return null;
      token = clean(words[i]);
      if (token === 'null' && state.kind === 'nushell') return null;
      kind = scriptKindOf(token);
      if (first === 'use' || first === 'overlay') {
        // `use ci/helper` names helper.nu / helper.elv
        // beside the containing file; a Nushell module
        // directory carries a mod.nu.
        if (!path.extname(token)) {
          const ext = state.kind === 'nushell' ? '.nu' : '.elv';
          const base = state.scriptDir || ctx.cwd;
          const plain = ctx.resolveToken(base, (token + ext).replace(/\\/g, '/'));
          if (plain && fs.existsSync(plain)) token += ext;
          else if (state.kind === 'nushell') token += '/mod.nu';
          else token += ext;
        }
        kind = state.kind;
        if (scriptExtKind(token) !== kind) return null;
      } else if (first === 'run') {
        if (scriptExtKind(token) && scriptExtKind(token) !== 'nushell') return null;
        kind = 'nushell';
      } else {
        // Elvish has no `source` builtin (`use` is its
        // import), and a known shell sources only its own
        // language: bash `source ci/build.nu` runs Nushell
        // code as bash, which this reader does not credit.
        if (state.kind === 'elvish') return null;
        if (state.kind && scriptExtKind(token)
          && scriptExtKind(token) !== state.kind) return null;
        if (state.kind && !scriptExtKind(token)) kind = state.kind;
        sourced = true;
      }
      if ((state.kind === 'nushell' || state.kind === 'elvish')
        && state.scriptDir && !path.isAbsolute(token)) {
        ctx = { ...ctx, resolveBase: state.scriptDir };
      }
    }
  } else if (pyIsInterpreter(firstBase)
    || (['uv', 'poetry', 'pipenv', 'pdm', 'hatch', 'rye'].includes(firstBase)
      && clean(words[idx + 1] || '') === 'run')) {
    // A python invocation reached through a launch spelling
    // whose argv is exact (Start-Process -ArgumentList, batch
    // `start python -c ...`) or flattened by word splitting
    // (`sh -c 'python3 -c "import ci.runner"'`): its inline
    // code / -m module registers like a direct command's.
    // A script file argument registers through the token
    // scan, not here.
    let start = idx;
    if (!pyIsInterpreter(firstBase)) {
      start = words.findIndex((w, at) => at > idx + 1
        && pyIsInterpreter(baseOf(w)));
      if (start === -1) return null;
    }
    pythonInvocationEntries(words.slice(start).map((w) => clean(w)), {
      cwd: ctx.cwd,
      out: ctx.out,
      resolveOverride: ctx.resolveOverride,
      env: prefixEnv,
      exportedPythonPath: state.pyExportedPythonPath,
      currentPrefix: '',
      exactArgv: Boolean(ctx.exactArgv),
    });
    return null;
  } else {
    token = first;
    direct = true;
    kind = scriptKindOf(token);
    if (!/[\\/]/.test(token)) {
      // A bare name is a PATH lookup, not this checkout — except
      // a batch file named inside a batch file, where cmd
      // searches the current directory first.
      if (!(state.kind === 'batch' && kind === 'batch')) return null;
    }
    // A PowerShell script invoked from another PowerShell
    // script shares the session location, so its Set-Location
    // moves the caller (unlike a pwsh -File child process).
    if (state.kind === 'powershell' && kind === 'powershell') sourced = true;
    // A known shell does not execute another language's script
    // by path: bash ./ci/build.ps1 and cmd's ci\build.ps1 run
    // nothing (the interpreter spellings above are how those
    // files are actually launched).
    // A direct ./ci/build.fish (or .nu / .elv / .xsh) runs
    // through its shebang from any POSIX-like shell; a .ps1
    // / .bat name does not, and in cmd / PowerShell naming
    // one of those files only opens its association.
    const shebangKinds = ['shell', 'fish', 'nushell', 'elvish', 'xonsh'];
    if (shebangKinds.includes(state.kind)
      && !shebangKinds.includes(kind)) return null;
    if (state.kind === 'batch' && kind === 'powershell') return null;
    if ((state.kind === 'batch' || state.kind === 'powershell')
      && shebangKinds.includes(kind)
      && /\.(sh|bash|zsh|ksh|ash|dash|fish|nu|elv|xsh)$/i.test(token)) return null;
  }
  if (!token || /^https?:\/\//.test(token)) return null;
  if (/\.(js|jsx|ts|tsx|mts|cts|mjs|cjs|py|java|kt|kts|rb|pl|php)$/i.test(token)) return null;
  if (state.depth >= 16) return null;
  // Windows spellings resolve on this host too: ci\build.ps1 is
  // the ci/build.ps1 in the checkout.
  const resolveName = (name) => ctx.resolveToken(ctx.resolveBase || ctx.cwd, name.replace(/\\/g, '/'));
  let file = resolveName(token);
  if (!file) return null;
  let stat = null;
  try { stat = fs.statSync(file); } catch (_) { stat = null; }
  if (!stat || !stat.isFile()) {
    // An extensionless invocation resolves the way the shell
    // does: cmd tries PATHEXT (.bat/.cmd), PowerShell appends
    // .ps1 (`./ci/build` runs ci/build.ps1).
    if (path.extname(token)) return null;
    const exts = kind === 'batch' || state.kind === 'batch' ? ['.bat', '.cmd']
      : kind === 'powershell' ? ['.ps1']
        : ['fish', 'nushell', 'elvish', 'xonsh'].includes(kind) ? []
          : ['.ps1', '.bat', '.cmd'];
    let found = null;
    for (const ext of exts) {
      const candidate = resolveName(token + ext);
      if (!candidate) continue;
      try {
        const candidateStat = fs.statSync(candidate);
        if (candidateStat.isFile()) { found = { file: candidate, stat: candidateStat, ext }; break; }
      } catch (_) { /* not this extension */ }
    }
    if (!found) return null;
    file = found.file;
    stat = found.stat;
    kind = scriptKindOf(found.ext);
    direct = false;
  }
  if (stat.size > 1024 * 1024) return null;
  const key = `${file}\0${ctx.cwd}\0${sourced ? 'source' : 'exec'}`;
  if (state.seen.has(key)) return sourced ? ctx.cwd : null;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (_) {
    return null;
  }
  if (direct && !scriptExtKind(token)) {
    // An extensionless script runs through its shebang,
    // which names its language; without one a direct
    // invocation is a binary or a document, not a script
    // this reader follows.
    const shebang = text.match(/^#!.*\b(sh|bash|zsh|ksh|ash|dash|fish|nu|elvish|xonsh)\b/);
    if (!shebang) return null;
    kind = { nu: 'nushell' }[shebang[1]] || scriptKindOf(`x.${shebang[1]}`);
    if (kind === 'shell' && !['sh', 'bash', 'zsh', 'ksh', 'ash', 'dash'].includes(shebang[1])) {
      kind = shebang[1];
    }
  }
  state.seen.add(key);
  const scriptDir = path.dirname(file);
  if (!ctx.resolveOverride) {
    if (kind === 'powershell') {
      // $PSScriptRoot is the script's own directory; a variable
      // assigned from it (or from Join-Path $PSScriptRoot ...)
      // carries it too.
      const dirVars = new Set();
      for (const m of text.matchAll(/^\s*\$([A-Za-z_][A-Za-z0-9_]*)\s*=[^\n]*\$PSScriptRoot/gm)) {
        dirVars.add(m[1]);
      }
      text = text.replace(/\$PSScriptRoot\b/g, scriptDir);
      for (const name of dirVars) {
        text = text
          .replace(new RegExp(`\\$\\{${name}\\}`, 'g'), scriptDir)
          .replace(new RegExp(`\\$${name}(?![A-Za-z0-9_])`, 'g'), scriptDir);
      }
      // Join-Path <dir> <name> names <dir>/<name>; flatten the
      // two-argument form so the token scan sees the path.
      text = text.replace(/Join-Path\s+(\S+)\s+["']?([^\s"')]+)["']?/gi, '$1/$2');
    } else if (kind === 'batch') {
      // %~dp0 is the script's own directory (with a trailing
      // separator); a `set VAR=%~dp0...` variable carries it.
      const dirVars = new Set();
      for (const m of text.matchAll(/^\s*@?set\s+"?([A-Za-z_][A-Za-z0-9_]*)=[^\n]*%~dp0/gim)) {
        dirVars.add(m[1]);
      }
      text = text.replace(/%~dp0/gi, `${scriptDir}/`);
      for (const name of dirVars) {
        text = text.replace(new RegExp(`%${name}%`, 'gi'), `${scriptDir}/`);
      }
    } else if (kind === 'fish') {
      // `(status dirname)` and `(path dirname (status
      // filename))` name the script's own directory; a
      // variable set from them carries it too (`set -l dir
      // (status dirname)`, then `node $dir/runner.js`).
      const dirVars = new Set();
      for (const m of text.matchAll(/^\s*set\s+(?:-\S+\s+)*([A-Za-z_][A-Za-z0-9_]*)\b[^\n]*\(status\b/gm)) {
        dirVars.add(m[1]);
      }
      text = text
        .replace(/\(\s*(?:path\s+)?dirname\s+\(\s*status\s+(?:--current-)?filename\s*\)\s*\)/g, scriptDir)
        .replace(/\(\s*status\s+dirname\s*\)/g, scriptDir);
      for (const name of dirVars) {
        text = text
          .replace(new RegExp(`\\$${name}\\[1\\]`, 'g'), scriptDir)
          .replace(new RegExp(`\\$${name}(?![A-Za-z0-9_])`, 'g'), scriptDir);
      }
    } else if (kind === 'nushell') {
      // $env.FILE_PWD is the running file's directory and
      // `path self "."` names it at parse time; a variable
      // bound from either carries it too (`let dir =
      // $env.FILE_PWD`, then `node ($dir | path join
      // runner.js)`).
      const dirVars = new Set();
      for (const m of text.matchAll(/^\s*(?:let|const|mut)\s+\$?([A-Za-z_][A-Za-z0-9_]*)\b[^\n]*(?:FILE_PWD|path self)/gm)) {
        dirVars.add(m[1]);
      }
      text = text
        .replace(/\(\s*\$env\.CURRENT_FILE\s*\|\s*path dirname\s*\)/g, scriptDir)
        .replace(/\$env\.FILE_PWD\b/g, scriptDir)
        .replace(/\bpath self\s+["']\.["']/g, scriptDir)
        .replace(/\(\s*path self\s*\|\s*path dirname\s*\)/g, scriptDir);
      for (const name of dirVars) {
        text = text.replace(new RegExp(`\\$${name}(?![A-Za-z0-9_])`, 'g'), scriptDir);
      }
      // `<dir> | path join <name>` names <dir>/<name>;
      // flatten it so the token scan sees the path.
      const escaped = scriptDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      text = text.replace(
        new RegExp(`${escaped}\\s*\\|\\s*path join\\s+["']?([^\\s"')]+)["']?`, 'g'),
        `${scriptDir}/$1`);
    } else if (kind === 'elvish') {
      // `(path:dir (src)[name])` is the running file's
      // directory; a variable bound from it carries it too
      // (`var dir = (path:dir (src)[name])`, then
      // `node $dir/runner.js`).
      const dirVars = new Set();
      for (const m of text.matchAll(/^\s*(?:var|set)\s+([A-Za-z_][A-Za-z0-9_]*)\b[^\n]*\(src\)/gm)) {
        dirVars.add(m[1]);
      }
      text = text.replace(/\(\s*path:dir\s+\(src\)\[name\]\s*\)/g, scriptDir);
      for (const name of dirVars) {
        text = text.replace(new RegExp(`\\$${name}(?![A-Za-z0-9_])`, 'g'), scriptDir);
      }
    } else if (kind === 'xonsh') {
      // os.path.dirname(__file__) and Path(__file__).parent
      // name the script's own directory; a variable
      // assigned from either carries it too.
      const dirVars = new Set();
      for (const m of text.matchAll(/^\s*\$?([A-Za-z_][A-Za-z0-9_]*)\s*=[^\n]*__file__/gm)) {
        dirVars.add(m[1]);
      }
      text = text
        .replace(/os\.path\.dirname\(\s*os\.path\.abspath\(\s*__file__\s*\)\s*\)/g, scriptDir)
        .replace(/os\.path\.dirname\(\s*__file__\s*\)/g, scriptDir)
        .replace(/(?:pathlib\.)?Path\(\s*__file__\s*\)(?:\.resolve\(\))?\.parent/g, scriptDir);
      // os.path.join(<dir>, <name>) names <dir>/<name>.
      const escaped = scriptDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      text = text.replace(
        new RegExp(`os\\.path\\.join\\(\\s*${escaped}\\s*,\\s*["']([^"']+)["']\\s*\\)`, 'g'),
        `${scriptDir}/$1`);
      // @(<expr>) inserts a Python value as a subprocess
      // argument; the parenthesis alone reads the same.
      text = text.replace(/@\(/g, '(');
      for (const name of dirVars) {
        text = text
          .replace(new RegExp(`\\$\\{${name}\\}`, 'g'), scriptDir)
          .replace(new RegExp(`\\$${name}(?![A-Za-z0-9_])`, 'g'), scriptDir)
          .replace(new RegExp(`\\b${name}\\s*\\+\\s*["'](/[^"']*)["']`, 'g'),
            `${scriptDir}$1`);
      }
    } else {
      // `$(dirname "$0")` and friends name the script's own
      // directory; a variable assigned from them carries it too
      // (`SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"`, then
      // `node "$SCRIPT_DIR/runner.js"`).
      const dirVars = new Set();
      for (const m of text.matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=[^\n]*(?:dirname[^\n]*(?:\$0|BASH_SOURCE)|BASH_SOURCE[^\n]*%\/\*)/gm)) {
        dirVars.add(m[1]);
      }
      text = text
        .replace(/\$\(\s*dirname\s+["']?(?:\$0|\$\{BASH_SOURCE\[0\]\}|\$BASH_SOURCE)["']?\s*\)/g, scriptDir)
        .replace(/\$\{(?:BASH_SOURCE\[0\]|0)%\/\*\}/g, scriptDir);
      for (const name of dirVars) {
        text = text
          .replace(new RegExp(`\\$\\{${name}\\}`, 'g'), scriptDir)
          .replace(new RegExp(`\\$${name}(?![A-Za-z0-9_])`, 'g'), scriptDir);
      }
    }
  }
  const endCwd = shellScriptEntries(ctx.root, ctx.cwd, text, ctx.out,
    ctx.actionDir, ctx.resolveOverride,
    { depth: state.depth + 1, seen: state.seen, scriptDir, kind,
      pyExportedPythonPath: state.pyExportedPythonPath });
  return sourced ? endCwd : null;
}

// Inline Python code: code that never touches a file still
// executes the modules it imports. Measured first on
// hidden_files/inline-interpreter-measure-2026-12-27/ (24
// packages): JS inline code (`node -e "require('./ci/runner.js')"`)
// already registers through the path-token scan, but every
// Python shape — `python3 -c "import ci.runner"`, a
// `shell: python` run block, a python heredoc,
// `runpy.run_module` inside -c, `cd ci && python3 -c "import
// runner"`, `PYTHONPATH=. python3 -c ...` — graded exactly
// like the unreferenced control (4 findings, 2 SAFE), so a
// --fix would delete live code. Python's own rules decide
// where an import resolves: for -c and stdin the current
// directory is sys.path[0] (unless -I / -P / PYTHONSAFEPATH
// removes it), PYTHONPATH entries follow (ignored under -I
// and -E), and a literal sys.path.insert/append in the code
// adds its directory. A dotted import registers the module
// file and every package __init__.py on the way, because
// importing executes all of them; a `from pkg import name`
// registers pkg/name.py when that submodule exists. Strings
// and comments name nothing: print("import ci.runner") and
// a `# import ci.runner` comment register nothing, while
// exec("import ci.runner") and a literal
// importlib.import_module / __import__ / runpy call do run.
// A TYPE_CHECKING or `if False:` block never runs, so its
// imports register nothing either.
function pyJoinPosix(a, b) {
  const absolute = String(a || '').startsWith('/');
  const parts = [];
  for (const part of `${a || ''}/${b || ''}`.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (parts.length && parts[parts.length - 1] !== '..') parts.pop();
      else parts.push('..');
    } else parts.push(part);
  }
  const joined = parts.join('/');
  return absolute ? `/${joined}` : joined;
}

function pyCandidate(ctx, rel) {
  if (ctx.resolveOverride) return ctx.resolveOverride(ctx.cwd, rel);
  return path.resolve(ctx.cwd, rel);
}

function pyStat(ctx, rel) {
  const p = pyCandidate(ctx, rel);
  if (!p) return null;
  try {
    const stat = fs.statSync(p);
    return { path: p, isFile: stat.isFile(), isDir: stat.isDirectory() };
  } catch (_) {
    return null;
  }
}

// Resolve a dotted module name against the sys.path bases in
// order. Returns { files, complete } for the first base that
// holds the top-level name (a regular package or module there
// shadows later bases, as in CPython), or null when no base
// holds it. A partial hit still lists the package __init__
// files that executed before the import failed.
function pyModuleFiles(ctx, dotted, wantMain) {
  const parts = dotted.split('.');
  let namespaceResult = null;
  for (const base of ctx.bases) {
    let prefix;
    if (base.abs) prefix = base.abs.replace(/\\/g, '/').replace(/\/$/, '');
    else if (ctx.cwdUnknown) continue;
    else prefix = pyJoinPosix(ctx.currentPrefix, base.rel || '');
    const files = [];
    let foundTop = false;
    let namespaceOnly = false;
    let complete = false;
    let mainFile = null;
    for (let i = 0; i < parts.length; i++) {
      const relPart = pyJoinPosix(prefix, parts.slice(0, i + 1).join('/'));
      const init = pyStat(ctx, `${relPart}/__init__.py`);
      if (init && init.isFile) {
        foundTop = true;
        files.push(init.path);
        if (i === parts.length - 1) {
          complete = true;
          if (wantMain) {
            const main = pyStat(ctx, `${relPart}/__main__.py`);
            if (main && main.isFile) mainFile = main.path;
          }
        }
        continue;
      }
      const mod = pyStat(ctx, `${relPart}.py`);
      if (mod && mod.isFile) {
        foundTop = true;
        files.push(mod.path);
        complete = i === parts.length - 1;
        break;
      }
      const dir = pyStat(ctx, relPart);
      if (dir && dir.isDir) {
        // A namespace package portion: it merges across
        // sys.path entries, and a regular package in a later
        // base still wins, so keep looking.
        foundTop = true;
        namespaceOnly = true;
        if (i === parts.length - 1) {
          complete = true;
          if (wantMain) {
            const main = pyStat(ctx, `${relPart}/__main__.py`);
            if (main && main.isFile) mainFile = main.path;
          }
        }
        continue;
      }
      break;
    }
    if (!foundTop) continue;
    if (mainFile) files.push(mainFile);
    const result = { files, complete };
    if (namespaceOnly && !files.length) {
      if (!namespaceResult) namespaceResult = result;
      continue;
    }
    return result;
  }
  return namespaceResult;
}

function pyRegisterModule(ctx, dotted, wantMain) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(dotted)) return;
  const result = pyModuleFiles(ctx, dotted, wantMain);
  if (result) for (const file of result.files) ctx.out.add(file);
}

function pyRegisterFile(ctx, rel) {
  if (!rel || rel.includes('$') || /%[A-Za-z_][A-Za-z0-9_]*%/.test(rel)) return;
  const clean = rel.replace(/\\/g, '/');
  const joined = clean.startsWith('/') || /^[A-Za-z]:\//.test(clean)
    ? clean : pyJoinPosix(ctx.currentPrefix, clean);
  const stat = pyStat(ctx, joined);
  if (stat && stat.isFile) ctx.out.add(stat.path);
}

// Blank comments and replace every string literal with a
// \x00N\x00 placeholder (strings[N] is its value), so an
// import named inside a string or comment is never read as
// code, while a literal argument to import_module /
// sys.path.insert / exec is still recoverable.
function pyBlankStrings(code) {
  const strings = [];
  let out = '';
  let i = 0;
  const s = String(code || '');
  while (i < s.length) {
    const ch = s[i];
    if (ch === '#') {
      while (i < s.length && s[i] !== '\n') i++;
      continue;
    }
    const prefix = s.slice(i, i + 3).match(/^([rRbBfFuU]{0,2})('''|"""|'|")/);
    const prev = out[out.length - 1] || '';
    if (prefix && !/[A-Za-z0-9_]/.test(prev)) {
      const raw = /[rR]/.test(prefix[1]);
      const quote = prefix[2];
      let j = i + prefix[0].length;
      let value = '';
      while (j < s.length) {
        if (!raw && s[j] === '\\' && j + 1 < s.length) {
          const esc = s[j + 1];
          value += { n: '\n', t: '\t', r: '\r' }[esc] || esc;
          j += 2;
          continue;
        }
        if (s.startsWith(quote, j)) { j += quote.length; break; }
        if (quote.length === 1 && s[j] === '\n') break;
        value += s[j];
        j++;
      }
      out += `\x00${strings.length}\x00`;
      strings.push(value);
      i = j;
      continue;
    }
    out += ch;
    i++;
  }
  return { code: out, strings };
}

// Drop `if TYPE_CHECKING:` / `if False:` blocks: their
// imports never execute. The same-line suite after the colon
// goes too; the indented body goes until dedent.
function pyDropDeadBlocks(code) {
  const lines = code.split('\n');
  const kept = [];
  let deadIndent = -1;
  for (const line of lines) {
    const indent = line.length - line.trimStart().length;
    if (deadIndent !== -1) {
      if (!line.trim() || indent > deadIndent) continue;
      deadIndent = -1;
    }
    const dead = line.match(/^(\s*)if\s+(?:typing\.)?TYPE_CHECKING\s*:|^(\s*)if\s+False\s*:/);
    if (dead) {
      deadIndent = (dead[1] || dead[2] || '').length;
      continue;
    }
    kept.push(line);
  }
  return kept.join('\n');
}

function pythonInlineEntries(code, ctx, depth) {
  const level = depth || 0;
  if (level > 4) return;
  const blanked = pyBlankStrings(code);
  const text = pyDropDeadBlocks(blanked.code);
  const strings = blanked.strings;
  const events = [];
  const collect = (re, make) => {
    let m;
    while ((m = re.exec(text)) !== null) events.push({ at: m.index, ...make(m) });
  };
  collect(/(?:^|[;:\n])\s*import\s+([^\n;]+)/g,
    (m) => ({ type: 'import', body: m[1] }));
  collect(/(?:^|[;:\n])\s*from\s+(\.*)([A-Za-z_][\w.]*)?\s+import\s+(\([^)]*\)|[^\n;]+)/g,
    (m) => ({ type: 'from', dots: m[1], module: m[2] || '', body: m[3] }));
  collect(/\b(?:importlib\.import_module|import_module|__import__)\s*\(\s*\x00(\d+)\x00/g,
    (m) => ({ type: 'module', value: strings[Number(m[1])] }));
  collect(/\b(?:runpy\.run_module|run_module)\s*\(\s*\x00(\d+)\x00/g,
    (m) => ({ type: 'run-module', value: strings[Number(m[1])] }));
  collect(/\b(?:runpy\.run_path|run_path)\s*\(\s*\x00(\d+)\x00/g,
    (m) => ({ type: 'run-path', value: strings[Number(m[1])] }));
  collect(/\bsys\.path\.(?:insert\s*\(\s*-?\d+\s*,|append\s*\(|extend\s*\(\s*\[)\s*([^\n;]*?)(?:\]\)|\]|\))\s*(?=[;\n]|$)/g,
    (m) => ({ type: 'syspath', body: m[1] }));
  collect(/\bsys\.path\s*(?:\+=|=)\s*\[([^\]]*)\]/g,
    (m) => ({ type: 'syspath', body: m[1] }));
  collect(/\b(?:os\.chdir|chdir)\s*\(\s*\x00(\d+)\x00/g,
    (m) => ({ type: 'chdir', value: strings[Number(m[1])] }));
  collect(/\b(?:exec|eval)\s*\(\s*open\s*\(\s*\x00(\d+)\x00/g,
    (m) => ({ type: 'run-path', value: strings[Number(m[1])] }));
  collect(/\b(?:exec|eval)\s*\(\s*\x00(\d+)\x00/g,
    (m) => ({ type: 'exec-code', value: strings[Number(m[1])] }));
  collect(/\bspec_from_file_location\s*\(\s*\x00\d+\x00\s*,\s*\x00(\d+)\x00/g,
    (m) => ({ type: 'run-path', value: strings[Number(m[1])] }));
  events.sort((a, b) => a.at - b.at);
  for (const event of events) {
    if (event.type === 'import') {
      for (const part of event.body.split(',')) {
        const name = part.trim().split(/\s+as\s+/)[0].trim();
        if (name) pyRegisterModule(ctx, name, false);
      }
    } else if (event.type === 'from') {
      // A relative import has no package to resolve against
      // in inline code; it fails before loading anything.
      if (event.dots || !event.module) continue;
      const names = event.body.replace(/[()]/g, ' ').split(',')
        .map((n) => n.trim().split(/\s+as\s+/)[0].trim())
        .filter((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n));
      let registered = false;
      for (const name of names) {
        const sub = pyModuleFiles(ctx, `${event.module}.${name}`, false);
        if (sub && sub.complete) {
          for (const file of sub.files) ctx.out.add(file);
          registered = true;
        }
      }
      if (!registered) pyRegisterModule(ctx, event.module, false);
    } else if (event.type === 'module') {
      pyRegisterModule(ctx, event.value || '', false);
    } else if (event.type === 'run-module') {
      pyRegisterModule(ctx, event.value || '', true);
    } else if (event.type === 'run-path') {
      pyRegisterFile(ctx, event.value || '');
    } else if (event.type === 'exec-code') {
      pythonInlineEntries(event.value || '', ctx, level + 1);
    } else if (event.type === 'chdir') {
      const target = String(event.value || '').replace(/\\/g, '/');
      if (target.startsWith('/') || /^[A-Za-z]:\//.test(target)) {
        ctx.currentPrefix = target;
      } else if (target && !target.includes('$')) {
        ctx.currentPrefix = pyJoinPosix(ctx.currentPrefix, target);
      }
    } else if (event.type === 'syspath') {
      const values = [...event.body.matchAll(/\x00(\d+)\x00/g)]
        .map((m) => strings[Number(m[1])]);
      // os.path.join('src', 'lib') is one directory, not two.
      const dirs = /\bjoin\s*\(/.test(event.body) && values.length > 1
        ? [values.join('/')] : values;
      for (const dir of dirs) {
        if (!dir || dir.includes('$')) continue;
        const clean = dir.replace(/\\/g, '/');
        if (clean.startsWith('/') || /^[A-Za-z]:\//.test(clean)) {
          ctx.bases.push({ abs: clean });
        } else {
          // A relative sys.path entry is read against the
          // working directory at import time; pyModuleFiles
          // joins it onto the prefix in force at the import.
          ctx.bases.push({ rel: pyJoinPosix('', clean) });
        }
      }
    }
  }
}

// The sys.path bases a python invocation starts with, from
// its flags and environment. -I isolates (no cwd, no
// PYTHONPATH); -E ignores PYTHONPATH; -P / PYTHONSAFEPATH
// drops the cwd entry only.
function pyInvocationBases(env, exportedPythonPath, flags, cwdUnknown) {
  const bases = [];
  const safePath = flags.safePath
    || /^(1|true|yes)$/i.test(env.PYTHONSAFEPATH || '');
  if (!flags.isolated && !safePath && !cwdUnknown) bases.push({ rel: '' });
  if (!flags.isolated && !flags.ignoreEnv) {
    let pythonPath = env.PYTHONPATH;
    if (pythonPath === undefined) pythonPath = exportedPythonPath;
    if (pythonPath) {
      const expanded = pythonPath
        .replace(/\$\{PYTHONPATH\}|\$PYTHONPATH|%PYTHONPATH%/gi,
          exportedPythonPath || '');
      for (const entry of expanded.split(/;|:(?![\\/])/)) {
        const clean = entry.trim().replace(/\\/g, '/');
        if (!clean) {
          if (!cwdUnknown) bases.push({ rel: '' });
          continue;
        }
        if (clean.includes('$') || /%[A-Za-z_][A-Za-z0-9_]*%/.test(clean)) continue;
        if (clean.startsWith('/') || /^[A-Za-z]:\//.test(clean)) {
          bases.push({ abs: clean });
        } else if (!cwdUnknown) {
          bases.push({ rel: clean });
        }
      }
    }
  }
  return bases;
}

function pyIsInterpreter(base) {
  return /^python(\d+(\.\d+)?)?$/.test(base) || base === 'py' || base === 'pyw';
}

// Parse one python invocation's argument words (exact argv,
// or words flattened by shell splitting when exactArgv is
// false — then a -c code argument is the rest of the words
// rejoined, which can only over-credit a contrived argv
// string, never hide a live module). stdinCode is code fed
// on stdin (heredoc body, herestring, echo pipe); stdinFile
// is a file redirected or piped into stdin.
function pythonInvocationEntries(words, ctx) {
  const base = words[0].toLowerCase().split(/[\\/]/).pop().replace(/\.exe$/, '');
  let i = 1;
  if (base === 'py' || base === 'pyw') {
    while (i < words.length && /^-\d+(\.\d+)?$/.test(words[i])) i++;
    if (i < words.length && ['-32', '-64'].includes(words[i])) i++;
  }
  const flags = { isolated: false, ignoreEnv: false, safePath: false };
  let code = null;
  let module = null;
  let script = null;
  let stdinDash = false;
  let stdinCode = ctx.stdinCode || null;
  let stdinFile = ctx.stdinFile || null;
  while (i < words.length) {
    const word = words[i];
    if (word === '<<<') { stdinCode = words[i + 1] || ''; i += 2; continue; }
    if (word === '<') { stdinFile = words[i + 1] || ''; i += 2; continue; }
    if (/^\d*>>?$/.test(word) || word === '<<') { i += 2; continue; }
    if (script !== null || code !== null || module !== null || stdinDash) break;
    if (word === '--') { i++; continue; }
    if (word === '-') { stdinDash = true; i++; continue; }
    if (word === '--help' || word === '--version') return;
    if (word === '--check-hash-based-pycs') { i += 2; continue; }
    if (word.startsWith('--')) return; // unknown long option: python exits
    const short = word.match(/^-([A-Za-z?]+)([\s\S]*)$/);
    if (short && word.length > 1) {
      const letters = short[1];
      let consumedNext = false;
      let bad = false;
      for (let k = 0; k < letters.length; k++) {
        const letter = letters[k];
        const rest = letters.slice(k + 1) + short[2];
        if (letter === 'c' || letter === 'm') {
          const value = rest || words[i + 1];
          if (value === undefined) return;
          if (letter === 'c') {
            code = rest || ctx.exactArgv
              ? value : words.slice(i + 1).join(' ');
          } else {
            module = value;
          }
          consumedNext = !rest;
          break;
        }
        if (letter === 'W' || letter === 'X') {
          consumedNext = !rest;
          break;
        }
        if (letter === 'h' || letter === '?') return;
        if (letter === 'I') flags.isolated = true;
        else if (letter === 'E') flags.ignoreEnv = true;
        else if (letter === 'P') flags.safePath = true;
        else if (!'bBdiOqRsSuvx'.includes(letter)) { bad = true; break; }
      }
      if (bad) return;
      i += consumedNext ? 2 : 1;
      continue;
    }
    script = word;
    i++;
  }
  const bases = pyInvocationBases(ctx.env || {}, ctx.exportedPythonPath,
    flags, ctx.cwdUnknown);
  const inner = {
    cwd: ctx.cwd,
    out: ctx.out,
    resolveOverride: ctx.resolveOverride,
    bases,
    currentPrefix: ctx.currentPrefix || '',
    cwdUnknown: ctx.cwdUnknown,
  };
  if (code !== null) {
    pythonInlineEntries(code, inner);
  } else if (module !== null) {
    pyRegisterModule(inner, module, true);
  } else if (script === null) {
    if (stdinCode) pythonInlineEntries(stdinCode, inner);
    else if (stdinFile) pyRegisterFile(inner, stdinFile);
  }
}

// Quote-aware shell tokenizing for one command line: words
// keep their quoted value as one token, operators and
// redirections are their own tokens, and a # at a word
// boundary starts a comment (batch has no # comment).
function shellLineTokens(line, kind) {
  const tokens = [];
  let i = 0;
  const s = String(line || '');
  const pushWord = (value) => tokens.push({ value });
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '#' && kind !== 'batch') break;
    if (s.startsWith('<<<', i)) { tokens.push({ op: '<<<' }); i += 3; continue; }
    if (s.startsWith('<<', i)) { tokens.push({ op: '<<' }); i += 2; continue; }
    if (s.startsWith('&&', i) || s.startsWith('||', i)) {
      tokens.push({ op: s.slice(i, i + 2) }); i += 2; continue;
    }
    if (';|&()'.includes(ch)) { tokens.push({ op: ch }); i++; continue; }
    if (ch === '`' && kind !== 'powershell' && kind !== 'batch') {
      tokens.push({ op: ';' }); i++; continue;
    }
    if (s.startsWith('$(', i)) { tokens.push({ op: '(' }); i += 2; continue; }
    const redir = s.slice(i).match(/^(\d*)(>>?|<)(?![<])/);
    if (redir && (redir[1] || '<>'.includes(redir[2]))) {
      tokens.push({ op: redir[2] });
      i += redir[0].length;
      continue;
    }
    let value = '';
    while (i < s.length) {
      const c = s[i];
      if (/\s/.test(c) || ';|&()'.includes(c)) break;
      if (s.startsWith('&&', i) || s.startsWith('||', i)
        || s.startsWith('<<', i) || s.startsWith('$(', i)) break;
      if (c === '<' || c === '>') break;
      if (c === "'" && kind !== 'batch') {
        i++;
        while (i < s.length && s[i] !== "'") {
          if (kind === 'fish' && s[i] === '\\' && (s[i + 1] === "'" || s[i + 1] === '\\')) {
            value += s[i + 1]; i += 2;
          } else if (kind === 'powershell' && s[i] === "'" && s[i + 1] === "'") {
            value += "'"; i += 2;
          } else {
            value += s[i]; i++;
          }
        }
        i++;
        continue;
      }
      if (c === '"') {
        i++;
        while (i < s.length && s[i] !== '"') {
          if (kind === 'powershell' && s[i] === '`' && i + 1 < s.length) {
            value += s[i + 1]; i += 2;
          } else if (kind !== 'batch' && s[i] === '\\'
            && ['"', '\\', '$', '`'].includes(s[i + 1])) {
            value += s[i + 1]; i += 2;
          } else {
            value += s[i]; i++;
          }
        }
        i++;
        continue;
      }
      if (c === '$' && s[i + 1] === "'" && kind !== 'batch' && kind !== 'powershell') {
        i += 2;
        while (i < s.length && s[i] !== "'") {
          if (s[i] === '\\' && i + 1 < s.length) {
            value += { n: '\n', t: '\t', r: '\r' }[s[i + 1]] || s[i + 1];
            i += 2;
          } else {
            value += s[i]; i++;
          }
        }
        i++;
        continue;
      }
      if (c === '\\' && kind !== 'batch' && kind !== 'powershell'
        && i + 1 < s.length) {
        value += s[i + 1];
        i += 2;
        continue;
      }
      if (c === '^' && kind === 'batch' && i + 1 < s.length) {
        value += s[i + 1];
        i += 2;
        continue;
      }
      value += c;
      i++;
    }
    if (value) pushWord(value);
    else i++;
  }
  return tokens;
}

// Read one command line for python invocations in command
// position, tracking cd / export across the line and, through
// the mutable pyState, across the lines of one script.
function pythonCommandLineEntries(line, ctx, heredocBody) {
  const tokens = shellLineTokens(line, ctx.kind);
  const segments = [[]];
  const separators = [];
  for (const token of tokens) {
    if (token.op && !['<', '>', '>>', '<<', '<<<'].includes(token.op)) {
      segments.push([]);
      separators.push(token.op);
    } else {
      segments[segments.length - 1].push(token);
    }
  }
  let prefix = ctx.pyState.prefix || '';
  let cwdUnknown = Boolean(ctx.pyState.cwdUnknown);
  let prevSegment = null;
  let prevSeparator = null;
  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const segment = segments[sIdx];
    const separatorBefore = sIdx === 0 ? null : separators[sIdx - 1];
    const words = segment.map((t) => (t.op ? t.op : t.value));
    let i = 0;
    const env = {};
    let aborted = false;
    const baseOf = (w) => String(w || '').split(/[\\/]/).pop()
      .replace(/^[@^]/, '').toLowerCase().replace(/\.exe$/, '');
    while (i < words.length) {
      const word = words[i];
      const assign = word.match(/^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/);
      if (assign) { env[assign[1]] = assign[2]; i++; continue; }
      const base = baseOf(word);
      if (['then', 'do', 'else', 'if', 'while', 'until', '!', '{',
        'time', 'exec', 'nohup'].includes(base)) { i++; continue; }
      if (base === 'command') {
        if (['-v', '-V'].includes(words[i + 1])) { aborted = true; break; }
        i++;
        continue;
      }
      if (base === 'sudo') {
        i++;
        while (i < words.length && words[i].startsWith('-')) {
          if (['-u', '-g', '-p', '-C', '-T', '-h', '-D'].includes(words[i])) i++;
          i++;
        }
        continue;
      }
      if (base === 'env') {
        i++;
        while (i < words.length && words[i].startsWith('-')) {
          if (['-u', '--unset', '-C', '--chdir'].includes(words[i])) {
            if (words[i] === '-C' || words[i] === '--chdir') {
              const dir = words[i + 1] || '';
              if (dir && !dir.includes('$')) prefix = pyJoinPosix(prefix, dir);
              else cwdUnknown = true;
            }
            i++;
          }
          i++;
        }
        continue;
      }
      if (base === 'timeout') {
        i++;
        while (i < words.length && words[i].startsWith('-')) {
          if (['-k', '--kill-after', '-s', '--signal'].includes(words[i])) i++;
          i++;
        }
        i++; // the duration
        continue;
      }
      if (base === 'nice') {
        i++;
        if (words[i] === '-n') i += 2;
        else if (/^-\d+$/.test(words[i] || '')) i++;
        continue;
      }
      if (base === 'stdbuf') {
        i++;
        while (i < words.length && /^-[ioe]/.test(words[i])) {
          i += words[i].length > 2 ? 1 : 2;
        }
        continue;
      }
      if (base === 'xargs') {
        i++;
        while (i < words.length && words[i].startsWith('-')) {
          if (['-I', '-L', '-n', '-P', '-s', '-d', '-a', '-E'].includes(words[i])) i++;
          i++;
        }
        continue;
      }
      break;
    }
    if (!aborted && i >= words.length && Object.keys(env).length) {
      // A bare assignment segment: a shell variable, exported
      // only when a later export names it.
      for (const [name, value] of Object.entries(env)) {
        ctx.pyState.shellVars[name] = value;
      }
    } else if (!aborted && i < words.length
      && /^\$env[:.]PYTHONPATH$/i.test(words[i]) && words[i + 1] === '=') {
      // PowerShell $env:PYTHONPATH = "src" and Nushell
      // $env.PYTHONPATH = "src" export to child processes.
      ctx.pyState.exportedPythonPath = words[i + 2] || '';
    } else if (!aborted && i < words.length) {
      const command = baseOf(words[i]);
      if (command === 'popd' || command === 'pop-location') {
        const saved = (ctx.pyState.stack || []).pop();
        if (saved) { prefix = saved.prefix; cwdUnknown = saved.cwdUnknown; }
      } else if (['cd', 'chdir', 'pushd', 'set-location', 'sl'].includes(command)) {
        if (command === 'pushd') {
          (ctx.pyState.stack = ctx.pyState.stack || [])
            .push({ prefix, cwdUnknown });
        }
        let target = words[i + 1];
        if (target && /^\/[a-z]$/i.test(target)) target = words[i + 2];
        if (target && /^-(path|literalpath)$/i.test(target)) target = words[i + 2];
        if (target === '$PWD' || target === '${PWD}') {
          // stays where it is
        } else if (target === '$GITHUB_WORKSPACE'
          || target === '${GITHUB_WORKSPACE}'
          || target === '${{github.workspace}}') {
          prefix = ctx.root ? path.relative(ctx.cwd, ctx.root)
            .split(path.sep).join('/') : '';
          cwdUnknown = false;
        } else if ((target === '$GITHUB_ACTION_PATH'
          || target === '${GITHUB_ACTION_PATH}') && ctx.actionDir) {
          prefix = path.relative(ctx.cwd, ctx.actionDir)
            .split(path.sep).join('/');
          cwdUnknown = false;
        } else if (!target || target === '-' || target.startsWith('~')
          || target.includes('$') || /%[A-Za-z_][A-Za-z0-9_]*%/.test(target)) {
          cwdUnknown = true;
        } else if (target.startsWith('/') || /^[A-Za-z]:[\\/]/.test(target)) {
          prefix = target.replace(/\\/g, '/');
          cwdUnknown = false;
        } else {
          prefix = pyJoinPosix(prefix, target.replace(/\\/g, '/'));
          cwdUnknown = false;
        }
      } else if (command === 'set' && ctx.kind === 'fish') {
        const args = words.slice(i + 1).filter((w) => !w.startsWith('-'));
        if (args[0] === 'PYTHONPATH') {
          ctx.pyState.exportedPythonPath = args.slice(1).join(':');
        }
      } else if (command === 'export' || command === 'set') {
        for (const word of words.slice(i + 1)) {
          const assign = word.match(/^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/);
          if (assign) {
            if (assign[1] === 'PYTHONPATH') {
              ctx.pyState.exportedPythonPath = assign[2];
            }
            ctx.pyState.shellVars[assign[1]] = assign[2];
          } else if (word === 'PYTHONPATH'
            && ctx.pyState.shellVars.PYTHONPATH !== undefined) {
            ctx.pyState.exportedPythonPath = ctx.pyState.shellVars.PYTHONPATH;
          }
        }
      } else if (pyIsInterpreter(command)) {
        let stdinCode = null;
        let stdinFile = null;
        const heredocAt = words.indexOf('<<');
        if (heredocAt !== -1 && heredocBody !== undefined) {
          stdinCode = heredocBody;
        }
        if (separatorBefore === '|' && prevSegment) {
          const prevWords = prevSegment.map((t) => (t.op ? t.op : t.value));
          const prevCommand = baseOf(prevWords.find(
            (w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) || '');
          if (prevCommand === 'echo' || prevCommand === 'printf') {
            const args = prevWords.slice(prevWords.findIndex(
              (w) => baseOf(w) === prevCommand) + 1)
              .filter((w) => !/^-[neE]+$/.test(w));
            stdinCode = args.join(' ')
              .replace(/\\n/g, '\n').replace(/\\t/g, '\t');
          } else if (prevCommand === 'cat' && prevWords.length === 2) {
            stdinFile = prevWords[1];
          }
        }
        pythonInvocationEntries(words.slice(i), {
          cwd: ctx.cwd,
          out: ctx.out,
          resolveOverride: ctx.resolveOverride,
          env,
          exportedPythonPath: ctx.pyState.exportedPythonPath,
          currentPrefix: prefix,
          cwdUnknown,
          exactArgv: true,
          stdinCode,
          stdinFile,
        });
      } else if (['uv', 'poetry', 'pipenv', 'pdm', 'hatch', 'rye'].includes(command)
        && words[i + 1] === 'run') {
        // `uv run python -c ...`: the runner starts python in
        // this directory (or its --directory), with the
        // project environment on sys.path; the cwd entry and
        // PYTHONPATH still apply as spelled.
        let j = i + 2;
        let runPrefix = prefix;
        let runUnknown = cwdUnknown;
        while (j < words.length && words[j].startsWith('-')) {
          const flag = words[j];
          const eq = flag.indexOf('=');
          const name = eq === -1 ? flag : flag.slice(0, eq);
          const value = eq === -1 ? words[j + 1] : flag.slice(eq + 1);
          if (['--directory', '--project', '-C'].includes(name)) {
            if (value && !value.includes('$')) {
              runPrefix = pyJoinPosix(prefix, value.replace(/\\/g, '/'));
              runUnknown = false;
            } else runUnknown = true;
          }
          if (eq === -1 && ['--with', '--with-editable', '--python',
            '--directory', '--project', '-C', '--package',
            '--extra', '--group', '--env-file', '--index',
            '--default-index', '--find-links'].includes(name)) j++;
          j++;
        }
        if (j < words.length && pyIsInterpreter(baseOf(words[j]))) {
          pythonInvocationEntries(words.slice(j), {
            cwd: ctx.cwd,
            out: ctx.out,
            resolveOverride: ctx.resolveOverride,
            env,
            exportedPythonPath: ctx.pyState.exportedPythonPath,
            currentPrefix: runPrefix,
            cwdUnknown: runUnknown,
            exactArgv: true,
          });
        }
      }
    }
    prevSegment = segment;
    prevSeparator = separatorBefore;
    void prevSeparator;
  }
  ctx.pyState.prefix = prefix;
  ctx.pyState.cwdUnknown = cwdUnknown;
}

// Scan one shell script (a workflow `run:` value, a Makefile recipe)
// for code files it executes, registering them in `out`. Tokens
// resolve as paths from `cwd`; a `cd` segment moves it for the
// segments after it. Returns the final cwd so a caller whose lines
// share one shell (.ONESHELL recipes) can carry it across lines.
function shellScriptEntries(root, cwd, script, out, actionDir, resolveOverride, state) {
  // The language this script is written in, when the surface or
  // the followed file declares it ('shell' / 'powershell' /
  // 'batch'); null keeps the generic reading every surface had.
  const kind = state && state.kind ? state.kind : null;
  if (kind === 'python') {
    // A `shell: python` block runs as a temporary script
    // file, so sys.path[0] is the temp directory, not the
    // working directory; crediting the working directory
    // can only hide a REVIEW, never create a false SAFE,
    // and a block that inserts the path itself (the shape
    // that works on a runner) registers either way.
    pythonInlineEntries(script, {
      cwd, out, resolveOverride, bases: [{ rel: '' }], currentPrefix: '',
    });
    return cwd;
  }
  const resolveToken = (cwdArg, token) => {
    // Windows spellings (ci\runner.js, $PWD\ci\runner.js)
    // name the same checkout paths with forward slashes.
    let t = String(token || '').replace(/\\/g, '/');
    // Container files (batch 102) resolve tokens through their
    // COPY mapping instead of the host filesystem layout.
    if (resolveOverride) return resolveOverride(cwdArg, t);
    let base = cwdArg;
    if (/^%CD%(\/|$)/i.test(t)) {
      base = cwdArg;
      t = t.slice(4).replace(/^\//, '') || '.';
    }
    // A bare directory variable (`cd $GITHUB_ACTION_PATH`): the
    // directory itself, no trailing path.
    if (t === '$GITHUB_WORKSPACE' || t === '${GITHUB_WORKSPACE}') return root;
    if (t === '$PWD') return cwdArg;
    if (actionDir && (t === '$GITHUB_ACTION_PATH' || t === '${GITHUB_ACTION_PATH}')) return actionDir;
    const workspacePrefix = t.match(/^(?:\$GITHUB_WORKSPACE|\$\{GITHUB_WORKSPACE\}|\$\{\{\s*github\.workspace\s*\}\}|\$PWD)\/(.*)$/);
    if (workspacePrefix) {
      base = t.startsWith('$PWD') ? cwdArg : root;
      t = workspacePrefix[1];
    } else if (actionDir) {
      // Files a composite action ships beside its action.yml are
      // addressed through github.action_path / $GITHUB_ACTION_PATH
      // (batch 97); a bare relative path resolves against the
      // caller workspace instead, never the action directory.
      const actionPrefix = t.match(/^(?:\$GITHUB_ACTION_PATH|\$\{GITHUB_ACTION_PATH\}|\$\{\{\s*github\.action_path\s*\}\})\/(.*)$/);
      if (actionPrefix) {
        base = actionDir;
        t = actionPrefix[1];
      }
    }
    if (!t || t.includes('$') || t.includes('${{') || /%[A-Za-z_][A-Za-z0-9_]*%/.test(t)) return null;
    if (/^https?:\/\//.test(t)) return null;
    return path.resolve(base, t);
  };
  {
    // A line continuation is not a command boundary: join it
    // before splitting, so a wrapped `mvn -f x \` / `-D...
    // verify` reads as one invocation (batch 136) and a wrapped
    // script path stays one token. Each language spells it
    // differently — shell backslash, PowerShell backtick, batch
    // caret — and a batch path's trailing backslash is a path
    // separator, never a continuation.
    let joined = String(script || '');
    if (kind === 'powershell') joined = joined.replace(/`[ \t]*\r?\n/g, ' ');
    else if (kind === 'batch') joined = joined.replace(/\^[ \t]*\r?\n/g, ' ');
    else joined = joined.replace(/\\[ \t]*\r?\n/g, ' ');
    const locationStack = [];
    const pyState = {
      exportedPythonPath: state ? state.pyExportedPythonPath : undefined,
      shellVars: {}, prefix: '', cwdUnknown: false, stack: [],
    };
    const pyCwd = cwd;
    const scriptLines = joined.split('\n');
    for (let lineIdx = 0; lineIdx < scriptLines.length; lineIdx++) {
      const line = scriptLines[lineIdx];
      const trimmed = line.trim();
      if (!trimmed) continue;
      // A python heredoc (`python3 <<'PY'` ... `PY`) feeds
      // the body to the interpreter as code: read it as
      // Python and do not scan its lines as shell commands.
      // A heredoc feeding anything else, or a python script
      // file / -c command whose stdin is data, keeps the
      // generic line reading.
      let heredocBody;
      if (line.includes('<<')) {
        const tokens = shellLineTokens(line, kind);
        const at = tokens.findIndex((t) => t.op === '<<');
        if (at !== -1 && tokens[at + 1] && tokens[at + 1].value) {
          const before = tokens.slice(0, at)
            .filter((t) => t.value !== undefined)
            .map((t) => t.value);
          const interpAt = before.findIndex((w) => pyIsInterpreter(
            w.split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, '')));
          const after = interpAt === -1 ? [] : before.slice(interpAt + 1);
          const readsStdin = interpAt !== -1 && after.every(
            (w) => w === '-' || /^-[A-Za-z]+$/.test(w));
          if (readsStdin) {
            const delim = tokens[at + 1].value.replace(/^-/, '');
            const body = [];
            let j = lineIdx + 1;
            while (j < scriptLines.length
              && scriptLines[j].trim() !== delim) {
              body.push(scriptLines[j]);
              j++;
            }
            heredocBody = body.join('\n');
            lineIdx = j;
          }
        }
      }
      pythonCommandLineEntries(line, {
        cwd: pyCwd, root, actionDir, out, resolveOverride, kind, pyState,
      }, heredocBody);
      if (kind === 'batch') {
        // rem and :: are batch comments; a :label line names a
        // subroutine, it executes nothing by itself.
        if (/^@?rem(\s|$)/i.test(trimmed) || trimmed.startsWith(':')) continue;
      } else if (trimmed.startsWith('#')) continue;
      // Strip a trailing comment (a ` #` outside the command);
      // batch has no # comment.
      const code = kind === 'batch' ? line : line.replace(/\s#.*$/, '');
      for (const segment of code.split(/&&|\|\||[;|&]/)) {
        // Output redirections name files the command writes, not
        // files it runs.
        const cleaned = segment.replace(/(^|\s)\d*>>?\s*\S+/g, ' ');
        const words = cleaned.split(/[\s'"]+/).filter(Boolean);
        if (!words.length) continue;
        let firstIdx = 0;
        while (firstIdx < words.length
          && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[firstIdx])
            || ['then', 'do', 'else', 'time', 'sudo', 'command', 'exec', '('].includes(words[firstIdx])
            || (kind === 'fish' && ['and', 'or', 'not'].includes(words[firstIdx])))) {
          firstIdx++;
        }
        const first = firstIdx < words.length
          ? words[firstIdx].replace(/^\(+/, '').replace(/^@/, '').split(/[\\/]/).pop().toLowerCase()
          : '';
        // echo/printf/Write-Host only print the name; cat/type/
        // Get-Content only read it; rm deletes the file. None of
        // them executes it, so none registers an entry.
        if (['echo', 'printf', 'print', 'put', 'rm', 'cat', 'type',
          'write-host', 'write-output', 'get-content', 'gc'].includes(first)) continue;
        // A batch `set VAR=path` or a PowerShell `$var = "path"`
        // assignment names a value, it runs nothing.
        if (kind === 'batch' && first === 'set') continue;
        // A fish `set VAR value` assignment names a value, it
        // runs nothing (`set -l dir (status dirname)` is
        // rewritten to the directory before this scan).
        if (kind === 'fish' && first === 'set') continue;
        // A Nushell `let $x = ...`, an elvish `var x = ...`
        // / `set x = ...` and a xonsh Python assignment
        // name a value, they run nothing.
        if (kind === 'nushell' && ['let', 'const', 'mut'].includes(first)) continue;
        if (kind === 'elvish' && ['var', 'set'].includes(first)) continue;
        if ((kind === 'xonsh' || kind === 'nushell' || kind === 'elvish')
          && /^\$?[A-Za-z_][A-Za-z0-9_.]*\s*=[^=]/.test(cleaned.trim())) continue;
        if (kind === 'powershell' && /^\$[A-Za-z_]/.test(words[firstIdx] || '')
          && words[firstIdx + 1] === '=' && words.length - firstIdx <= 3) continue;
        if (['cd', 'chdir', 'pushd', 'set-location', 'sl', 'push-location'].includes(first)) {
          let target = words[firstIdx + 1];
          // cd /d <dir> also changes drive; Set-Location -Path
          // <dir> names the target after the parameter.
          if (target && /^\/[a-z]$/i.test(target)) target = words[firstIdx + 2];
          if (target && /^-(path|literalpath)$/i.test(target)) target = words[firstIdx + 2];
          if (target && target !== '-') {
            const resolved = resolveToken(cwd, target.replace(/[()]+$/, ''));
            if (resolved) {
              if (first === 'pushd' || first === 'push-location') locationStack.push(cwd);
              cwd = resolved;
            }
          }
          continue;
        }
        if (first === 'popd' || first === 'pop-location') {
          if (locationStack.length) cwd = locationStack.pop();
          continue;
        }
        // A Maven invocation (batch 136) or Gradle invocation
        // (batch 139): record its build-selecting arguments
        // for discover() to apply as an invocation mode; the
        // token scan below still registers any code file the
        // command names directly.
        mavenInvocationFromWords(words, cwd, resolveToken);
        gradleInvocationFromWords(words, cwd, resolveToken);
        // A bare native-image invocation: record its
        // arguments for discover() to apply through the
        // native-image argument readers. In a container
        // file the working directory is a container path;
        // the host directory the COPY mapping roots at is
        // where its sources live in this checkout.
        nativeImageInvocationFromWords(words, resolveOverride ? root : cwd);
        // A shell script file this command runs: follow it, so
        // the code files and build invocations inside it
        // register from this working directory. A sourced
        // script shares the shell, so its `cd` moves us too.
        const sourcedCwd = followShellScriptFile(words, {
          root, cwd, out, actionDir, resolveOverride, resolveToken,
          state: state
            ? { ...state, pyExportedPythonPath: pyState.exportedPythonPath }
            : { depth: 0, seen: new Set(), scriptDir: null, kind,
              pyExportedPythonPath: pyState.exportedPythonPath },
          segment: cleaned,
        });
        if (sourcedCwd) {
          cwd = sourcedCwd;
          // A sourced script's cd moves this shell too; keep
          // the python reader's prefix in step with it.
          pyState.prefix = path.relative(pyCwd, cwd)
            .split(path.sep).join('/');
          pyState.cwdUnknown = false;
        }
        // `python -m pkg.mod` executes pkg/mod.py (or pkg/__main__.py
        // via pkg/__init__.py's package) without naming the file.
        for (let w = 0; w + 1 < words.length; w++) {
          if (words[w] === '-m' && /^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*)*$/.test(words[w + 1])) {
            const modPath = words[w + 1].replace(/\./g, '/');
            for (const candidate of [`${modPath}.py`, `${modPath}/__main__.py`, `${modPath}/__init__.py`]) {
              const p = resolveOverride ? resolveOverride(cwd, candidate) : path.resolve(cwd, candidate);
              if (!p) continue;
              if (fs.existsSync(p) && fs.statSync(p).isFile()) { out.add(p); break; }
            }
          }
        }
        for (let token of words) {
          token = token.replace(/^\$\(/, '').replace(/^`+/, '').replace(/^[({]+/, '').replace(/[)}`,:]+$/, '');
          if (token.startsWith('--')) {
            const eq = token.indexOf('=');
            if (eq === -1) continue;
            token = token.slice(eq + 1).replace(/^[({]+/, '').replace(/[)}`,:]+$/, '');
          }
          if (!token) continue;
          if (/\.(js|jsx|ts|tsx|mts|cts|mjs|cjs|py|java|kt|kts)$/.test(token)) {
            const p = resolveToken(cwd, token);
            if (p && fs.existsSync(p) && fs.statSync(p).isFile()) out.add(p);
          } else if (/[\\/]/.test(token) && !token.includes('$') && !path.extname(token.replace(/\\/g, '/'))) {
            // Extensionless script path (`node ci/check`): Node
            // resolves the extension itself.
            for (const ext of ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts']) {
              const p = resolveToken(cwd, token + ext);
              if (p && fs.existsSync(p) && fs.statSync(p).isFile()) { out.add(p); break; }
            }
          }
        }
      }
    }
  }
  return cwd;
}

// The script language a named shell runs: a `shell: pwsh` step's
// run value is PowerShell, `shell: cmd` is batch, bash/sh is
// POSIX shell, and `shell: python` (or a custom
// `python {0}` template) is Python code, read by the inline
// Python reader. Anything else keeps the generic reading.
function shellKind(name) {
  // A custom shell names its command first (`shell: fish {0}`,
  // `shell: pwsh -File {0}`); the interpreter is that word.
  const firstWord = String(name || '').trim().split(/\s+/)[0] || '';
  const base = firstWord.toLowerCase().split(/[\\/]/).pop().replace(/\.exe$/, '');
  if (base === 'pwsh' || base === 'powershell') return 'powershell';
  if (base === 'cmd') return 'batch';
  if (base === 'fish') return 'fish';
  if (base === 'nu') return 'nushell';
  if (base === 'elvish') return 'elvish';
  if (base === 'xonsh') return 'xonsh';
  if (['bash', 'sh', 'zsh', 'ksh', 'ash', 'dash'].includes(base)) return 'shell';
  if (pyIsInterpreter(base)) return 'python';
  return null;
}

function workflowEntries(root, text) {
  const out = new Set();
  const { steps, workflowWd, workflowShell } = parseWorkflowSteps(text);
  for (const step of steps) {
    if (!step.run) continue;
    const wdRaw = step.wd || step.jobWd || workflowWd;
    let cwd = root;
    if (wdRaw) {
      // An expression or absolute runner path names a directory this
      // checkout cannot see; guessing the root instead would keep
      // same-named files the step never touches.
      if (wdRaw.includes('$') || path.isAbsolute(wdRaw)) continue;
      cwd = path.resolve(root, wdRaw);
    }
    const kind = shellKind(step.shell || step.jobShell || workflowShell);
    shellScriptEntries(root, cwd, step.run, out, null, null,
      kind ? { depth: 0, seen: new Set(), scriptDir: null, kind } : undefined);
  }
  return out;
}

/**
 * GitHub Actions action entries (batch 97): the files an
 * `action.yml` / `action.yaml` executes are entry points — the
 * runner invokes them by path and nothing imports them. Measured
 * before this batch (probe at
 * hidden_files/composite-action-measure-2026-12-13/): 35 findings,
 * 31 SAFE / 4 REVIEW, 12 SAFEs false — a composite action's plain
 * script and the util only it imports, its bundled
 * `${{ github.action_path }}` script and util, a local action's
 * bundled script, working-directory scripts, and the workspace
 * `helper.js` a local action runs all graded file SAFE, while
 * path-shaped references (`$GITHUB_ACTION_PATH/bundled/check.py`,
 * a JavaScript action's `pre` / `main` / `post`) only reached
 * REVIEW through the string-mention net. A `--fix` would delete
 * live action scripts. This closes the batch-93 follow-up list:
 * workflow, Makefile, GitLab CI and action files now all register
 * the files they execute.
 *
 * Only a real action metadata file counts: a top-level `runs:`
 * block whose `using:` is `composite` or a Node runtime
 * (`node20`, `node24`, ...). An `action.yml` with no `runs:` (or
 * an unknown `using:`) registers nothing, and a Docker action
 * registers nothing either — its `entrypoint:` names a path
 * inside the container image, not a file in this checkout.
 * The file may sit anywhere: a published action carries it at the
 * repo root, a local action under `.github/actions/<name>/` or
 * any other directory a workflow references as `./path`.
 *
 * Composite steps run in the caller workspace, not beside the
 * action.yml: a step with no `working-directory:` starts at the
 * scan root, a relative `working-directory:` resolves from the
 * scan root, and only a `working-directory:` built from
 * `${{ github.action_path }}` / `$GITHUB_ACTION_PATH` reaches
 * the action directory — so a `helper.js` beside a local
 * action.yml is NOT kept by a bare `node helper.js` (that runs
 * the workspace copy), the sharp precision case. Inside a run
 * script the shared shell scan applies (echo/printf/rm segments
 * and shell comments register nothing), with
 * `github.action_path` / `$GITHUB_ACTION_PATH` tokens resolving
 * from the action directory. A JavaScript action's `main:` /
 * `pre:` / `post:` files resolve relative to the action
 * directory, where the runner executes them. Recorded limits:
 * flow mappings, YAML anchors, an input default or step `env:`
 * value naming a script (`node ${{ inputs.script }}`), and
 * Docker entrypoints are not read; a working directory carrying
 * any other expression is skipped, not guessed.
 */
function parseAction(text) {
  const lines = String(text || '').split('\n');
  const action = { using: '', main: '', pre: '', post: '', steps: [] };
  let inRuns = false;
  let runsChildIndent = -1;
  let stepsIndent = -1;
  let stepDashIndent = -1;
  let stepKeyIndent = -1;
  let currentStep = null;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].replace(/\r$/, '');
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    let content = raw.trim();
    let effectiveIndent = indent;
    let isDash = false;
    if (content === '-' || content.startsWith('- ')) {
      isDash = true;
      const afterDash = content.slice(1);
      effectiveIndent = indent + 1 + (afterDash.length - afterDash.trimStart().length);
      content = afterDash.trim();
      if (!content) {
        if (stepsIndent !== -1 && (stepDashIndent === -1 || indent === stepDashIndent)) {
          stepDashIndent = indent;
          stepKeyIndent = indent + 2;
          currentStep = { run: '', wd: '', shell: '' };
          action.steps.push(currentStep);
        }
        continue;
      }
    }
    const keyMatch = content.match(/^([A-Za-z0-9_-]+|"[^"]+"|'[^']+')\s*:(?:\s+(.*))?$/);
    if (!keyMatch) continue;
    const key = stripYamlScalar(keyMatch[1]);
    const value = keyMatch[2] === undefined ? '' : keyMatch[2].trim();

    let scalar = value;
    if (/^[|>][+-]?\d?\s*(#.*)?$/.test(value)) {
      const folded = value.startsWith('>');
      const block = [];
      let blockIndent = -1;
      let j = i + 1;
      for (; j < lines.length; j++) {
        const blockRaw = lines[j].replace(/\r$/, '');
        if (!blockRaw.trim()) { block.push(''); continue; }
        const blockLineIndent = blockRaw.length - blockRaw.trimStart().length;
        if (blockLineIndent <= effectiveIndent) break;
        if (blockIndent === -1) blockIndent = blockLineIndent;
        block.push(blockRaw.slice(Math.min(blockIndent, blockLineIndent)));
      }
      while (block.length && block[block.length - 1] === '') block.pop();
      scalar = folded ? block.join(' ') : block.join('\n');
      i = j - 1;
    }

    if (indent === 0 && !isDash) {
      inRuns = key === 'runs' && !value;
      runsChildIndent = -1;
      stepsIndent = -1;
      currentStep = null;
      continue;
    }
    if (!inRuns) continue;
    if (runsChildIndent === -1 && indent > 0) runsChildIndent = indent;

    if (stepsIndent !== -1) {
      if (isDash && (stepDashIndent === -1 || indent === stepDashIndent)) {
        stepDashIndent = indent;
        stepKeyIndent = effectiveIndent;
        currentStep = { run: '', wd: '', shell: '' };
        action.steps.push(currentStep);
        if (key === 'run') currentStep.run = /^[|>]/.test(value) ? scalar : stripYamlScalar(scalar);
        else if (key === 'working-directory') currentStep.wd = stripYamlScalar(scalar);
        else if (key === 'shell') currentStep.shell = stripYamlScalar(scalar);
        continue;
      } else if (!isDash && indent <= stepsIndent) {
        stepsIndent = -1;
        currentStep = null;
        // Fall through: a runs-level key after the steps list.
      } else if (currentStep && !isDash && indent === stepKeyIndent) {
        if (key === 'run') currentStep.run = /^[|>]/.test(value) ? scalar : stripYamlScalar(scalar);
        else if (key === 'working-directory') currentStep.wd = stripYamlScalar(scalar);
        else if (key === 'shell') currentStep.shell = stripYamlScalar(scalar);
        continue;
      } else {
        // Nested step content (with:, env:, ...) or a list inside a
        // step: never a run step of its own.
        continue;
      }
    }

    if (indent === runsChildIndent && !isDash) {
      if (key === 'steps' && !value) {
        stepsIndent = indent;
        stepDashIndent = -1;
        stepKeyIndent = -1;
        currentStep = null;
      } else if (key === 'using' || key === 'main' || key === 'pre' || key === 'post') {
        action[key] = stripYamlScalar(scalar);
      }
    }
  }
  return action;
}

function actionEntries(root, actionDir, text) {
  const out = new Set();
  const action = parseAction(text);
  if (/^node\d+$/.test(action.using)) {
    for (const value of [action.main, action.pre, action.post]) {
      if (!value || value.includes('$') || path.isAbsolute(value)) continue;
      const p = path.resolve(actionDir, value);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) out.add(p);
    }
    return out;
  }
  if (action.using !== 'composite') return out;
  for (const step of action.steps) {
    if (!step.run) continue;
    let cwd = root;
    if (step.wd) {
      const wd = step.wd
        .replace(/\$\{\{\s*github\.action_path\s*\}\}/g, '$GITHUB_ACTION_PATH')
        .replace(/\$\{\{\s*github\.workspace\s*\}\}/g, '$GITHUB_WORKSPACE');
      const actionWd = wd.match(/^(?:\$GITHUB_ACTION_PATH|\$\{GITHUB_ACTION_PATH\})(?:\/(.*))?$/);
      const workspaceWd = wd.match(/^(?:\$GITHUB_WORKSPACE|\$\{GITHUB_WORKSPACE\})(?:\/(.*))?$/);
      if (actionWd) cwd = actionWd[1] ? path.resolve(actionDir, actionWd[1]) : actionDir;
      else if (workspaceWd) cwd = workspaceWd[1] ? path.resolve(root, workspaceWd[1]) : root;
      else if (wd.includes('$') || path.isAbsolute(wd)) continue;
      else cwd = path.resolve(root, wd);
    }
    // The spaced expression form would split into shell words;
    // normalize it to the environment-variable form the shell
    // scan resolves.
    const script = step.run
      .replace(/\$\{\{\s*github\.action_path\s*\}\}/g, '$GITHUB_ACTION_PATH')
      .replace(/\$\{\{\s*github\.workspace\s*\}\}/g, '$GITHUB_WORKSPACE');
    const kind = shellKind(step.shell);
    shellScriptEntries(root, cwd, script, out, actionDir, null,
      kind ? { depth: 0, seen: new Set(), scriptDir: null, kind } : undefined);
  }
  return out;
}

/**
 * Makefile recipe entries (batch 95): a file a recipe executes is an
 * entry point, exactly like a workflow `run:` target — make invokes
 * it by path and nothing imports it. Measured before this batch
 * (probe at hidden_files/makefile-measure-2026-12-13/): 35 findings,
 * 33 SAFE, 16 of them false — a plain recipe script and the util only
 * it imports, a path-shaped `python ci/check.py`, a `python -m`
 * module, a `--config=` value, a script named only through a make
 * variable, a `cd sub && node inner.js` script, a semicolon recipe,
 * and a subdirectory Makefile's script all graded file SAFE. A
 * Makefile carries no code extension, so it is not even in the
 * string-mention index: path-shaped references got no REVIEW net
 * either. A `--fix` would delete live build scripts.
 *
 * Only recipe lines count: tab-indented lines (or the
 * .RECIPEPREFIX character), plus the part after `;` on a target
 * line. A filename in a comment, a prerequisite list, or a variable
 * that no recipe expands registers nothing; inside a recipe the
 * shared shell scan applies (echo/printf/rm segments and shell
 * comments register nothing). Simple variable assignments
 * (`=`, `:=`, `?=`, `+=`) are collected and expanded in recipes —
 * `node $(CHECK)` registers the file CHECK names, while an unused
 * variable keeps nothing. An unknown variable (from the environment
 * or the command line) is left in place, so its token is skipped,
 * not guessed; `$(CURDIR)` expands to the Makefile's directory.
 * Each recipe line is its own shell, so `cd` does not carry to the
 * next line — unless the Makefile declares .ONESHELL, when it does.
 * Recipes resolve from the Makefile's own directory: make runs them
 * there when invoked in that directory or with `-C`, the shapes a
 * subdirectory Makefile exists for. Recorded limits: `define` /
 * `endef` bodies (recipe templates run through $(call)), `!=` shell
 * assignments, function calls like $(shell ...) / $(wildcard ...),
 * and target-specific variables are not read; a Makefile included
 * from another directory still resolves from its own directory.
 */
function makefileEntries(makefileDir, text) {
  const out = new Set();
  const rawLines = String(text || '').split('\n');
  // Join backslash continuations first: a recipe or assignment
  // wrapped over lines is one logical line. A trailing backslash in
  // a recipe is shell line-continuation too, so joining with a
  // space reads the same command.
  const lines = [];
  for (const raw of rawLines) {
    const line = raw.replace(/\r$/, '');
    if (lines.length && /\\$/.test(lines[lines.length - 1]) && !/^\t/.test(line)) {
      lines[lines.length - 1] = lines[lines.length - 1].slice(0, -1) + ' ' + line.trim();
    } else if (lines.length && /\\$/.test(lines[lines.length - 1])) {
      lines[lines.length - 1] = lines[lines.length - 1].slice(0, -1) + ' ' + line.replace(/^\t/, '');
    } else {
      lines.push(line);
    }
  }
  const vars = new Map();
  const recipes = [];
  let recipePrefix = '\t';
  let oneShell = false;
  let inDefine = false;
  for (const line of lines) {
    if (inDefine) {
      if (/^endef\b/.test(line)) inDefine = false;
      continue;
    }
    if (/^define\s/.test(line)) { inDefine = true; continue; }
    if (line.startsWith(recipePrefix)) {
      recipes.push(line.slice(recipePrefix.length));
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (/^\.ONESHELL\s*:/.test(trimmed)) { oneShell = true; continue; }
    const prefixMatch = trimmed.match(/^\.RECIPEPREFIX\s*[:?+]?=\s*(\S)/);
    if (prefixMatch) { recipePrefix = prefixMatch[1]; continue; }
    // Variable assignment. `export X = v` / `override X := v` count;
    // a target-specific `target: X = v` does not (the colon comes
    // first, so the name pattern below never matches it).
    const assign = trimmed.match(/^(?:export\s+|override\s+)?([A-Za-z_][A-Za-z0-9_-]*)\s*(:=|\?=|\+=|=)\s*(.*)$/);
    if (assign) {
      const [, name, op, rawValue] = assign;
      // A ` #` starts a make comment in an assignment value.
      const value = rawValue.replace(/\s#.*$/, '').trim();
      if (op === '?=' && vars.has(name)) continue;
      if (op === '+=') vars.set(name, vars.has(name) ? `${vars.get(name)} ${value}` : value);
      else vars.set(name, value);
      continue;
    }
    // Semicolon recipe: `target: prerequisites ; command`.
    const semi = line.indexOf(';');
    if (semi !== -1 && line.slice(0, semi).includes(':')) {
      recipes.push(line.slice(semi + 1).trim());
    }
  }
  if (!vars.has('CURDIR')) vars.set('CURDIR', '.');
  const expand = (recipe) => {
    let out2 = recipe;
    // Expand known variables, innermost values first by repetition;
    // unknown ones stay, so their tokens are skipped downstream.
    for (let depth = 0; depth < 8; depth++) {
      let changed = false;
      out2 = out2.replace(/\$[({]([A-Za-z_][A-Za-z0-9_-]*)[)}]/g, (whole, name) => {
        if (!vars.has(name)) return whole;
        changed = true;
        return vars.get(name);
      });
      if (!changed) break;
    }
    // `$$` is an escaped dollar for the shell, not a variable.
    return out2.replace(/\$\$/g, '\u0001');
  };
  let cwd = makefileDir;
  for (const recipe of recipes) {
    // Recipe prefix characters: @ (silent), - (ignore errors),
    // + (run even under -n), in any combination.
    const command = expand(recipe.replace(/^[@+-]+\s*/, ''));
    const endCwd = shellScriptEntries(makefileDir, oneShell ? cwd : makefileDir, command, out);
    if (oneShell) cwd = endCwd;
  }
  return out;
}

/**
 * GitLab CI entries (batch 96): a file a job script executes is an
 * entry point, exactly like a workflow `run:` target — the runner
 * invokes it by path and nothing imports it. Measured before this
 * batch (probe at hidden_files/gitlab-ci-measure-2026-12-13/): 46
 * findings, 20 SAFE / 26 REVIEW, 6 SAFEs false — a plain script run
 * only from CI (`node plain-live.js`) graded file SAFE and the util
 * only it imports cascaded file+symbol SAFE, and the symbols of
 * scripts named only through a variable or a `default:` before_script
 * graded SAFE. Path-shaped references (`python ci/check.py`) only
 * reached REVIEW through the string-mention net. A `--fix` would
 * delete live CI scripts.
 *
 * Only the repo-root `.gitlab-ci.yml` / `.gitlab-ci.yaml` counts:
 * that is the only place GitLab reads the pipeline from by default,
 * so a nested copy registers nothing. `include: - local:` files are
 * followed (they are part of the same pipeline; paths are
 * root-relative, a leading `/` is stripped, a simple `*` glob in the
 * file name is expanded), including a child-pipeline
 * `trigger: include: - local:` config. Remote / project / template /
 * component includes name files outside this checkout and register
 * nothing.
 *
 * A job's `before_script` is concatenated with its `script` into one
 * shell (so a `cd` carries across the list), while `after_script`
 * and `hooks: pre_get_sources_script` run in a separate shell from
 * the repo root. `default:` before/after/hooks apply to a job that
 * does not define its own. Hidden jobs (names starting with `.`)
 * never run on their own: their scripts register only when a real
 * job inherits them through `extends:` or pulls them in with
 * `!reference [block, section]` — an unused template keeps nothing,
 * the same ruling as a Makefile `define` body. YAML anchors on a
 * script list and `*alias` uses of them are read; merge keys
 * (`<<: *anchor`) are not. Global and job `variables:` are expanded
 * in script lines (`$VAR`, `${VAR}`, `${VAR:-default}`; job values
 * override global ones, `$CI_PROJECT_DIR` is the repo root), while
 * a variable no script expands registers nothing. Inside a script
 * the shared shell scan applies: echo/printf/rm segments and shell
 * comments register nothing, and a filename in a YAML comment, an
 * `artifacts: paths:` list, an image name or a rules condition is
 * not a script and registers nothing either.
 *
 * Recorded limits: a custom CI config path (project setting) is not
 * read; `inherit: default: false` is not honoured (the default
 * scripts still register — an over-keep, never a false SAFE);
 * `parallel: matrix:` variable overrides are not expanded; a script
 * named only through a CI/CD component input or a variable defined
 * outside the repo (project/group variables) is skipped, not
 * guessed, because its token still carries the `$`.
 */
const GITLAB_GLOBAL_KEYS = new Set([
  'default', 'include', 'stages', 'variables', 'workflow', 'image',
  'services', 'cache', 'before_script', 'after_script', 'types', 'spec',
]);
const GITLAB_SCRIPT_KEYS = new Set(['script', 'before_script', 'after_script']);

function gitlabReference(value) {
  const m = String(value || '').trim().match(/^!reference\s*\[\s*([^,\]]+?)\s*,\s*([A-Za-z_]+)\s*\]$/);
  if (!m) return null;
  return { reference: [stripYamlScalar(m[1]), m[2]] };
}

function gitlabFlowList(value) {
  const v = String(value || '').trim();
  if (!v.startsWith('[') || !v.endsWith(']')) return null;
  const inner = v.slice(1, -1).trim();
  if (!inner) return [];
  return inner.split(',').map((part) => stripYamlScalar(part)).filter(Boolean);
}

function parseGitlabCi(text) {
  const lines = String(text || '').split('\n');
  const blocks = new Map();
  const includes = [];
  const anchors = new Map(); // name -> [script lines]
  const blockFor = (name) => {
    if (!blocks.has(name)) {
      blocks.set(name, {
        name,
        sections: { script: [], before_script: [], after_script: [], hooks: [] },
        has: {},
        variables: new Map(),
        extends: [],
      });
    }
    return blocks.get(name);
  };
  let current = null;
  let childIndent = -1;
  // The section list items belong to: { kind, indent, key, anchor,
  // varName, varIndent, localList }.
  let section = null;

  const addScriptLine = (key, line) => {
    if (!current || line === undefined || line === null) return;
    const ref = typeof line === 'string' ? gitlabReference(line) : null;
    const entry = ref || line;
    current.sections[key].push(entry);
    current.has[key] = true;
    if (section && section.anchor && typeof entry === 'string') {
      if (!anchors.has(section.anchor)) anchors.set(section.anchor, []);
      anchors.get(section.anchor).push(entry);
    }
  };
  const addInclude = (value) => {
    const flow = gitlabFlowList(value);
    if (flow) { flow.forEach((p) => includes.push(p)); return; }
    const p = stripYamlScalar(value);
    if (p) includes.push(p);
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].replace(/\r$/, '');
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    let content = raw.trim();
    let isDash = false;
    if (content === '-' || content.startsWith('- ')) {
      isDash = true;
      content = content.slice(1).trim();
    }

    // A block scalar value: consume the indented lines that follow.
    // Only script sections keep the text; other block scalars are
    // skipped the same way so their lines are never read as keys.
    const consumeBlockScalar = (value, keyIndent) => {
      const folded = value.startsWith('>');
      const block = [];
      let blockIndent = -1;
      let j = i + 1;
      for (; j < lines.length; j++) {
        const blockRaw = lines[j].replace(/\r$/, '');
        if (!blockRaw.trim()) { block.push(''); continue; }
        const blockLineIndent = blockRaw.length - blockRaw.trimStart().length;
        if (blockLineIndent <= keyIndent) break;
        if (blockIndent === -1) blockIndent = blockLineIndent;
        block.push(blockRaw.slice(Math.min(blockIndent, blockLineIndent)));
      }
      while (block.length && block[block.length - 1] === '') block.pop();
      i = j - 1;
      return folded ? [block.join(' ')] : block;
    };

    if (indent === 0 && !isDash) {
      const m = content.match(/^([^:]+):(?:\s+(.*))?$/);
      section = null;
      childIndent = -1;
      if (!m) { current = null; continue; }
      const name = stripYamlScalar(m[1]);
      const value = (m[2] || '').trim();
      current = blockFor(name);
      if (name === 'include') {
        section = { kind: 'include', indent: 0 };
        // include: 'ci/build.yml' or a flow list of maps.
        for (const lm of value.matchAll(/\blocal\s*:\s*['"]?([^,'"}\]]+)/g)) includes.push(lm[1].trim());
        if (!value.includes('local')) addInclude(value);
      } else if (GITLAB_SCRIPT_KEYS.has(name)) {
        // Deprecated global before_script / after_script: they behave
        // as the default for every job.
        current = blockFor('default');
        section = { kind: 'script', key: name, indent: 0 };
        if (/^[|>][+-]?\d?\s*(#.*)?$/.test(value)) {
          for (const line of consumeBlockScalar(value, 0)) addScriptLine(name, line);
        } else if (value) {
          const flow = gitlabFlowList(value);
          if (flow) flow.forEach((line) => addScriptLine(name, line));
          else addScriptLine(name, stripYamlScalar(value));
        }
      } else if (/^&([A-Za-z0-9_-]+)$/.test(value)) {
        // An anchored top-level list (a shared script list).
        section = { kind: 'anchor-list', indent: 0, anchor: value.slice(1) };
        anchors.set(section.anchor, []);
      }
      continue;
    }
    if (!current) continue;

    if (isDash) {
      if (!section) continue;
      if (section.kind === 'script' || section.kind === 'hooks') {
        if (/^[|>][+-]?\d?\s*(#.*)?$/.test(content)) {
          for (const line of consumeBlockScalar(content, indent)) addScriptLine(section.key, line);
        } else if (content) {
          addScriptLine(section.key, stripYamlScalar(content));
        }
      } else if (section.kind === 'anchor-list') {
        if (content) anchors.get(section.anchor).push(stripYamlScalar(content));
      } else if (section.kind === 'extends') {
        if (content) current.extends.push(stripYamlScalar(content));
      } else if (section.kind === 'include') {
        if (section.localList && !/^[A-Za-z_][A-Za-z0-9_]*\s*:/.test(content)) {
          if (content) addInclude(content);
        } else {
          section.localList = false;
          const lm = content.match(/^local\s*:\s*(.*)$/);
          if (lm) {
            if (lm[1].trim()) addInclude(lm[1]);
            else section.localList = true;
          }
        }
      }
      continue;
    }

    const keyMatch = content.match(/^([A-Za-z0-9_.-]+|"[^"]+"|'[^']+')\s*:(?:\s+(.*))?$/);
    if (!keyMatch) continue;
    const key = stripYamlScalar(keyMatch[1]);
    const value = (keyMatch[2] === undefined ? '' : keyMatch[2].trim());

    if (childIndent === -1) childIndent = indent;
    const isChild = indent === childIndent;

    // Inside an include section, `local:` may sit on its own line
    // (single-map form) or under a dash item.
    if (section && section.kind === 'include' && key === 'local') {
      if (value) addInclude(value);
      else section.localList = true;
      continue;
    }
    // A nested `value:` under a variable defined as a map.
    if (section && section.kind === 'variables' && section.varName
      && indent > section.varIndent && key === 'value') {
      current.variables.set(section.varName, stripYamlScalar(value));
      continue;
    }
    // hooks: pre_get_sources_script: is one level below the job keys.
    if (section && section.kind === 'hooks-parent' && key === 'pre_get_sources_script') {
      section = { kind: 'hooks', key: 'hooks', indent };
      if (/^[|>][+-]?\d?\s*(#.*)?$/.test(value)) {
        for (const line of consumeBlockScalar(value, indent)) addScriptLine('hooks', line);
      } else if (value) {
        const flow = gitlabFlowList(value);
        if (flow) flow.forEach((line) => addScriptLine('hooks', line));
        else addScriptLine('hooks', stripYamlScalar(value));
      }
      continue;
    }
    if (!isChild) {
      // A deeper key ends a script/extends section (its list is
      // done) but a variables section keeps reading its entries.
      if (section && section.kind === 'variables' && indent === section.indent + (section.varStep || 0)) {
        // handled below as a variable entry
      } else if (section && section.kind !== 'variables' && section.kind !== 'include') {
        // Nested content of another key: never a script of its own.
        continue;
      }
    }

    if (current.name === 'variables' && isChild) {
      section = { kind: 'variables', indent: childIndent, varName: key, varIndent: indent };
      if (value) {
        const flowValue = value.match(/^\{\s*value\s*:\s*([^,}]+)/);
        current.variables.set(key, stripYamlScalar(flowValue ? flowValue[1] : value));
      }
      continue;
    }
    if (current.name === 'include' && isChild) {
      section = { kind: 'include', indent };
      if (key === 'local') {
        if (value) addInclude(value);
        else section.localList = true;
      }
      continue;
    }
    if (key === 'include' && !(section && section.kind === 'variables')) {
      // A job's `trigger: include:` (child pipeline) nests the
      // include one level below the job keys.
      section = { kind: 'include', indent };
      if (value) {
        for (const lm of value.matchAll(/\blocal\s*:\s*['"]?([^,'"}\]]+)/g)) includes.push(lm[1].trim());
        if (!value.includes('local')) addInclude(value);
      }
      continue;
    }
    if (!isChild && !(section && section.kind === 'variables')) continue;

    if (GITLAB_SCRIPT_KEYS.has(key) || key === 'hooks' || key === 'variables'
      || key === 'extends' || key === 'include') {
      if (key === 'variables') {
        const flow = value.match(/^\{(.*)\}$/);
        section = { kind: 'variables', indent, varName: null, varIndent: indent, varStep: -1 };
        if (flow) {
          for (const pair of flow[1].split(',')) {
            const pm = pair.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.+)$/);
            if (pm) current.variables.set(pm[1], stripYamlScalar(pm[2]));
          }
        }
        continue;
      }
      if (key === 'extends') {
        section = { kind: 'extends', indent };
        const flow = gitlabFlowList(value);
        if (flow) current.extends.push(...flow);
        else if (value) current.extends.push(stripYamlScalar(value));
        continue;
      }
      if (key === 'include') {
        section = { kind: 'include', indent };
        if (value) {
          for (const lm of value.matchAll(/\blocal\s*:\s*['"]?([^,'"}\]]+)/g)) includes.push(lm[1].trim());
          if (!value.includes('local')) addInclude(value);
        }
        continue;
      }
      if (key === 'hooks') {
        section = { kind: 'hooks-parent', indent };
        continue;
      }
      // script / before_script / after_script
      section = { kind: 'script', key, indent };
      let rest = value;
      const anchorMatch = rest.match(/^&([A-Za-z0-9_-]+)(?:\s+(.*))?$/);
      if (anchorMatch) {
        section.anchor = anchorMatch[1];
        anchors.set(section.anchor, []);
        rest = (anchorMatch[2] || '').trim();
      }
      if (/^[|>][+-]?\d?\s*(#.*)?$/.test(rest)) {
        for (const line of consumeBlockScalar(rest, indent)) addScriptLine(key, line);
      } else if (rest) {
        const flow = gitlabFlowList(rest);
        if (flow) flow.forEach((line) => addScriptLine(key, line));
        else addScriptLine(key, stripYamlScalar(rest));
      } else {
        // An empty value means the list follows; mark the section
        // present so `extends` inheritance sees it as defined.
        current.has[key] = true;
      }
      continue;
    }
    if (section && section.kind === 'variables' && indent > section.indent) {
      if (section.varStep === -1) section.varStep = indent - section.indent;
      if (indent === section.indent + section.varStep) {
        section.varName = key;
        section.varIndent = indent;
        if (value) {
          const flowValue = value.match(/^\{\s*value\s*:\s*([^,}]+)/);
          current.variables.set(key, stripYamlScalar(flowValue ? flowValue[1] : value));
        }
      }
      continue;
    }
    // Any other job key ends the current section.
    if (isChild) section = null;
  }

  // Anchors do not cross files, so resolve `*alias` script lines
  // here; `!reference` can name a block from an included file, so
  // those markers survive until the merged config is resolved.
  for (const block of blocks.values()) {
    for (const key of Object.keys(block.sections)) {
      const resolved = [];
      for (const line of block.sections[key]) {
        const alias = typeof line === 'string' && line.match(/^\*([A-Za-z0-9_-]+)$/);
        if (alias && anchors.has(alias[1])) resolved.push(...anchors.get(alias[1]));
        else if (!alias) resolved.push(line);
      }
      block.sections[key] = resolved;
    }
  }
  return { blocks, includes };
}

function gitlabCiEntries(root, text) {
  const out = new Set();
  const merged = new Map();
  const mergeParsed = (parsed) => {
    for (const block of parsed.blocks.values()) {
      if (!merged.has(block.name)) { merged.set(block.name, block); continue; }
      const existing = merged.get(block.name);
      for (const key of Object.keys(block.sections)) {
        existing.sections[key].push(...block.sections[key]);
        if (block.has[key]) existing.has[key] = true;
      }
      // The root file is merged first and wins on variables: GitLab
      // merges included config under the main file.
      for (const [name, value] of block.variables) {
        if (!existing.variables.has(name)) existing.variables.set(name, value);
      }
      existing.extends.push(...block.extends);
    }
    return parsed.includes;
  };

  const queue = mergeParsed(parseGitlabCi(text));
  const visited = new Set();
  while (queue.length) {
    const includePath = queue.shift();
    if (!includePath || includePath.includes('$') || /^https?:\/\//.test(includePath)) continue;
    const rel = includePath.replace(/^\//, '');
    let candidates = [rel];
    if (/[*?]/.test(rel)) {
      const dirPart = path.posix.dirname(rel);
      const basePattern = path.posix.basename(rel)
        .replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
      try {
        candidates = fs.readdirSync(path.join(root, dirPart))
          .filter((name) => new RegExp(`^${basePattern}$`).test(name))
          .map((name) => path.posix.join(dirPart, name));
      } catch (_) { candidates = []; }
    }
    for (const candidate of candidates) {
      const abs = path.resolve(root, candidate);
      if (!abs.startsWith(path.resolve(root) + path.sep) || visited.has(abs)) continue;
      visited.add(abs);
      let includedText;
      try { includedText = fs.readFileSync(abs, 'utf8'); } catch (_) { continue; }
      queue.push(...mergeParsed(parseGitlabCi(includedText)));
    }
  }

  const globalVars = merged.has('variables') ? merged.get('variables').variables : new Map();
  const defaults = merged.get('default');

  const resolveBlock = (block, seen) => {
    const sections = { script: [], before_script: [], after_script: [], hooks: [] };
    const has = {};
    const variables = new Map();
    for (const parentName of block.extends) {
      const parent = merged.get(parentName);
      if (!parent || seen.has(parentName)) continue;
      const inherited = resolveBlock(parent, new Set([...seen, parentName]));
      for (const key of Object.keys(sections)) {
        if (inherited.has[key]) { sections[key] = inherited.sections[key]; has[key] = true; }
      }
      for (const [name, value] of inherited.variables) variables.set(name, value);
    }
    for (const key of Object.keys(sections)) {
      if (block.has[key]) { sections[key] = block.sections[key]; has[key] = true; }
    }
    for (const [name, value] of block.variables) variables.set(name, value);
    return { sections, has, variables };
  };

  const expandLines = (lines, variables, seenRefs) => {
    const expanded = [];
    for (const line of lines) {
      if (line && typeof line === 'object' && line.reference) {
        const [blockName, sectionKey] = line.reference;
        const refKey = `${blockName}:${sectionKey}`;
        const target = merged.get(blockName);
        if (!target || seenRefs.has(refKey)) continue;
        const targetResolved = resolveBlock(target, new Set([blockName]));
        const targetLines = targetResolved.sections[sectionKey] || [];
        expanded.push(...expandLines(targetLines, variables, new Set([...seenRefs, refKey])));
        continue;
      }
      let command = String(line).replace(/\$\$/g, '\u0001');
      for (let depth = 0; depth < 8; depth++) {
        let changed = false;
        command = command.replace(
          /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-?|=)?([^}]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
          (whole, braced, fallback, bare) => {
            const name = braced || bare;
            if (variables.has(name) && variables.get(name) !== '') { changed = true; return variables.get(name); }
            if (fallback) { changed = true; return fallback; }
            if (variables.has(name)) { changed = true; return ''; }
            return whole;
          },
        );
        if (!changed) break;
      }
      expanded.push(command);
    }
    return expanded;
  };

  for (const block of merged.values()) {
    if (GITLAB_GLOBAL_KEYS.has(block.name) || block.name.startsWith('.')) continue;
    const resolved = resolveBlock(block, new Set([block.name]));
    if (!resolved.has.script) continue; // a trigger job runs no script
    if (defaults) {
      const defaultResolved = resolveBlock(defaults, new Set(['default']));
      for (const key of ['before_script', 'after_script', 'hooks']) {
        if (!resolved.has[key] && defaultResolved.has[key]) {
          resolved.sections[key] = defaultResolved.sections[key];
          resolved.has[key] = true;
        }
      }
    }
    const variables = new Map(globalVars);
    for (const [name, value] of resolved.variables) variables.set(name, value);
    variables.set('CI_PROJECT_DIR', '.');
    const main = expandLines(
      [...resolved.sections.before_script, ...resolved.sections.script], variables, new Set(),
    );
    shellScriptEntries(root, root, main.join('\n'), out);
    for (const key of ['after_script', 'hooks']) {
      const lines = expandLines(resolved.sections[key], variables, new Set());
      if (lines.length) shellScriptEntries(root, root, lines.join('\n'), out);
    }
  }
  return out;
}

// Command-file entries (batch 100): vercel.json, Procfile and
// justfile name shell commands the platform / runner executes by
// path — the same loading model as a package.json script, a
// workflow run step (batch 93) or a Makefile recipe (batch 95),
// but none of the three files was read. Measured first (probe at
// hidden_files/command-files-measure-2026-12-13/): the root
// build/dev/install/ignore scripts in vercel.json, the Procfile
// worker/release scripts, the justfile recipe scripts and the
// Netlify [dev] command script all graded file + symbol SAFE; a
// --fix would delete live entry scripts. Each reader below runs
// only the command values through the shared shell scan
// (echo/printf/rm segments and shell comments register nothing);
// a filename in a comment, an env value, a rewrite destination or
// an unexpanded variable registers nothing.

// vercel.json command keys (vercel.com/docs/project-configuration):
// buildCommand / devCommand / installCommand / ignoreCommand are
// shell commands Vercel runs (ignoreCommand decides whether the
// build is skipped, the Netlify ignore shape), and a functions
// entry may carry its own installCommand for its Node.js
// functions. Only those keys are read — env values, rewrites and
// headers name no executed file. A null / empty value (the
// documented "skip" shape) registers nothing.
// Batch 110: the same command keys also live in vercel.toml
// (shipped 2 Nov 2026, all vercel.json properties) and, since
// Services (public beta 30 Jun 2026), inside services.<name> in
// any of the three config formats — measured first (probe at
// hidden_files/vercel-config-measure-2026-12-15/): 134 findings,
// 115 SAFE, 15 live files false-SAFE file-level (every
// vercel.toml command script, spread/imported/member-composed
// vercel.ts command scripts, a service buildCommand script) and
// service entrypoint symbols SAFE. A service's root is relative
// to the config file, its entrypoint relative to the root, and
// its commands run from the root (the generated-config evidence:
// a service installCommand of `cd ../.. && bun install` from
// apps/web). Only the command / root / entrypoint keys are read.
const VERCEL_COMMAND_KEYS = ['buildCommand', 'devCommand', 'installCommand', 'ignoreCommand'];

function vercelServiceRoot(service) {
  if (!service || typeof service !== 'object') return '';
  const root = typeof service.root === 'string' ? service.root.trim() : '';
  return root && !path.isAbsolute(root) ? root : '';
}

// Batch 113: two more Vercel surfaces, verified against the
// primary docs this run (vercel.com/docs/services,
// /docs/services/config-reference, /docs/services/experimental).
// (1) A service `command` (string or string array) overrides the
// container image's CMD, but only for container services —
// runtime "container" or a Dockerfile / Containerfile
// entrypoint; Vercel ignores it for other services, so a plain
// service's command registers nothing. (2) In services mode the
// top-level build/runtime keys (the four commands, functions)
// are not valid — their owner would be ambiguous across
// services — so a top-level command beside a services block
// names no executed file. Measured first (probe at
// hidden_files/vercel-experimental-measure-2026-12-16/): the
// container worker/runner scripts graded file + symbol SAFE.
function vercelServiceIsContainer(service) {
  if (!service || typeof service !== 'object') return false;
  if (service.runtime === 'container') return true;
  const entrypoint = typeof service.entrypoint === 'string'
    ? service.entrypoint.trim() : '';
  const base = entrypoint.split('/').pop() || '';
  return /^(?:Dockerfile|Containerfile)(?:\..+)?$/.test(base)
    || /\.(?:dockerfile|containerfile)$/i.test(base);
}

function vercelCommandText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.length
    && value.every((part) => typeof part === 'string')) {
    return value.join(' ');
  }
  return '';
}

function vercelObjectCommands(config, label) {
  const out = [];
  if (!config || typeof config !== 'object') return out;
  const addCommands = (holder, prefix, root) => {
    if (!holder || typeof holder !== 'object') return;
    for (const key of VERCEL_COMMAND_KEYS) {
      if (typeof holder[key] === 'string' && holder[key]) {
        out.push({ command: holder[key], source: `${prefix} ${key}`, root });
      }
    }
    const functions = holder.functions;
    if (functions && typeof functions === 'object') {
      for (const [pattern, value] of Object.entries(functions)) {
        if (value && typeof value === 'object'
          && typeof value.installCommand === 'string' && value.installCommand) {
          out.push({
            command: value.installCommand,
            source: `${prefix} functions["${pattern}"].installCommand`,
            root,
          });
        }
      }
    }
  };
  const services = config.services;
  const hasServices = Boolean(services && typeof services === 'object'
    && Object.keys(services).length);
  if (!hasServices) addCommands(config, label, '');
  if (hasServices) {
    for (const [name, service] of Object.entries(services)) {
      const root = vercelServiceRoot(service);
      addCommands(service, `${label} services.${name}`, root);
      if (vercelServiceIsContainer(service)) {
        const command = vercelCommandText(service.command);
        if (command) {
          out.push({ command, source: `${label} services.${name} command`, root });
        }
      }
    }
  }
  return out;
}

// Batch 113: experimentalServices is the earlier Services model
// (vercel.com/docs/services/experimental — still live for
// projects created before 6 Jul 2026): each service's
// entrypoint is a path from the config file (a file or a
// directory), unlike the services model where it is relative
// to the service root. Measured first (same probe): the JS
// entrypoint symbols graded SAFE and the Python entrypoints
// only reached REVIEW through the string net. A --fix would
// delete a deployed service.
function vercelObjectServices(config, label) {
  const out = [];
  if (!config || typeof config !== 'object') return out;
  for (const [key, experimental] of [['services', false], ['experimentalServices', true]]) {
    const services = config[key];
    if (!services || typeof services !== 'object') continue;
    for (const [name, service] of Object.entries(services)) {
      if (!service || typeof service !== 'object') continue;
      const entrypoint = typeof service.entrypoint === 'string'
        ? service.entrypoint.trim() : '';
      if (!entrypoint) continue;
      out.push({
        name,
        root: vercelServiceRoot(service),
        entrypoint,
        experimental,
        source: `${label} ${key}.${name}`,
      });
    }
  }
  return out;
}

function vercelCommands(text) {
  let config = null;
  try { config = JSON.parse(text); } catch (_) { return []; }
  return vercelObjectCommands(config, 'vercel.json');
}

function vercelJsonServices(text) {
  let config = null;
  try { config = JSON.parse(text); } catch (_) { return []; }
  return vercelObjectServices(config, 'vercel.json');
}

// A small TOML reader for vercel.toml: sections, dotted keys,
// quoted key segments ([functions."api/task.js"]), inline tables
// and string values — enough to build the same object shape
// vercel.json parses to, so both formats share the readers
// above. Comments, [env] values and [[rewrites]] destinations
// land in the object under their own keys and are never read as
// commands. Arrays and non-string scalars keep a placeholder.
function tomlKeyPath(text) {
  const parts = [];
  let current = '';
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote && text[i - 1] !== '\\') quote = '';
      else current += c;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '.') {
      parts.push(current.trim());
      current = '';
    } else {
      current += c;
    }
  }
  parts.push(current.trim());
  return parts.filter((part) => part !== '');
}

function tomlValue(text) {
  const v = String(text || '').trim();
  if (v.startsWith('"""') || v.startsWith("'''")) {
    const end = v.indexOf(v.slice(0, 3), 3);
    return end >= 0 ? v.slice(3, end) : v.slice(3);
  }
  const str = tomlStringValue(v);
  if (str != null) return str;
  if (v.startsWith('{') && v.endsWith('}')) {
    const out = {};
    for (const part of splitTopLevelExpr(v.slice(1, -1), [','])) {
      const eq = part.indexOf('=');
      if (eq < 0) continue;
      const keys = tomlKeyPath(part.slice(0, eq));
      let target = out;
      for (const key of keys.slice(0, -1)) {
        if (!target[key] || typeof target[key] !== 'object') target[key] = {};
        target = target[key];
      }
      if (keys.length) target[keys[keys.length - 1]] = tomlValue(part.slice(eq + 1));
    }
    return out;
  }
  if (v.startsWith('[') && v.endsWith(']')) {
    const parts = splitTopLevelExpr(v.slice(1, -1), [','])
      .map((part) => part.trim()).filter(Boolean);
    const strings = parts.map((part) => tomlStringValue(part));
    return strings.every((s) => s != null) ? strings : [];
  }
  if (v.startsWith('[')) return [];
  return v;
}

function parseTomlConfig(text) {
  const root = {};
  let section = root;
  const setPath = (holder, keys, value) => {
    let target = holder;
    for (const key of keys.slice(0, -1)) {
      if (!target[key] || typeof target[key] !== 'object' || Array.isArray(target[key])) {
        target[key] = {};
      }
      target = target[key];
    }
    if (keys.length) target[keys[keys.length - 1]] = value;
    return keys.length ? target[keys[keys.length - 1]] : target;
  };
  const lines = String(text || '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    let line = stripTomlComment(lines[i]).trim();
    // Join a value that spans lines (inline table, array or a
    // triple-quoted string) until its brackets balance.
    const unbalanced = (s) => {
      let depth = 0;
      let quote = '';
      for (let j = 0; j < s.length; j++) {
        const c = s[j];
        if (quote) {
          if (c === quote && s[j - 1] !== '\\') quote = '';
        } else if (c === '"' || c === "'") quote = c;
        else if ('[{'.includes(c)) depth++;
        else if (']}'.includes(c)) depth--;
      }
      return depth > 0 || quote !== '';
    };
    while (line && unbalanced(line) && i + 1 < lines.length) {
      i++;
      line += `\n${stripTomlComment(lines[i]).trim()}`;
    }
    if (!line) continue;
    const header = line.match(/^\[\[?([^\]]+)\]\]?$/);
    if (header) {
      const keys = tomlKeyPath(header[1]);
      let holder = root;
      for (const key of keys.slice(0, -1)) {
        if (!holder[key] || typeof holder[key] !== 'object') holder[key] = {};
        holder = holder[key];
      }
      const last = keys[keys.length - 1];
      if (line.startsWith('[[')) {
        if (!Array.isArray(holder[last])) holder[last] = [];
        section = {};
        holder[last].push(section);
      } else {
        if (!holder[last] || typeof holder[last] !== 'object' || Array.isArray(holder[last])) {
          holder[last] = {};
        }
        section = holder[last];
      }
      continue;
    }
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    setPath(section, tomlKeyPath(line.slice(0, eq)), tomlValue(line.slice(eq + 1)));
  }
  return root;
}

function vercelTomlCommands(text) {
  return vercelObjectCommands(parseTomlConfig(text), 'vercel.toml');
}

function vercelTomlServices(text) {
  return vercelObjectServices(parseTomlConfig(text), 'vercel.toml');
}

// The exact file a service entrypoint names: a JS/TS path as-is
// (extension added when omitted), or a Python `module:app`
// resolved like a handler. Only an existing code file registers.
// Batch 113: an entrypoint that names a directory (the
// experimentalServices "apps/web" shape) resolves to the
// directory's conventional entry file — index, then main,
// server, app (the Node service conventions), __init__ / main /
// app for Python — first existing wins, so a dead sibling file
// in the directory still surfaces. An experimental entrypoint
// resolves from the config directory first (its documented
// base); only when nothing exists there does a declared root
// supply the base.
function resolveEntrypointAt(baseDir, entrypoint) {
  const colon = entrypoint.indexOf(':');
  if (colon > 0 && !entrypoint.slice(0, colon).includes('/')) {
    return resolveHandlerFile(baseDir, entrypoint.replace(':', '.'), 'python');
  }
  const direct = path.resolve(baseDir, entrypoint);
  if (isCodeFile(direct) && fs.existsSync(direct) && fs.statSync(direct).isFile()) {
    return direct;
  }
  for (const ext of ['.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs', '.cjs', '.py']) {
    const file = direct + ext;
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
  }
  for (const name of ['index', 'main', 'server', 'app']) {
    for (const ext of ['.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs', '.cjs']) {
      const file = path.join(direct, name + ext);
      if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
    }
  }
  for (const name of ['__init__', 'main', 'app']) {
    const file = path.join(direct, `${name}.py`);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
  }
  return null;
}

function resolveVercelEntrypoint(dir, service) {
  const entrypoint = String(service.entrypoint || '').trim();
  if (!entrypoint || path.isAbsolute(entrypoint) || /[\s${}]/.test(entrypoint)) return null;
  if (service.experimental) {
    const atConfig = resolveEntrypointAt(dir, entrypoint);
    if (atConfig) return atConfig;
    if (service.root) return resolveEntrypointAt(path.resolve(dir, service.root), entrypoint);
    return null;
  }
  return resolveEntrypointAt(path.resolve(dir, service.root || '.'), entrypoint);
}

// Vercel config-as-code commands (batch 102): vercel.ts (or
// vercel.js / .mjs / .cjs / .mts — vercel.com/docs/
// project-configuration/vercel-ts) executes at build time and its
// exported `config` struct carries the same command keys as
// vercel.json. Measured first (probe at
// hidden_files/command-config-measure-2026-12-14/): every command
// script graded file + symbol SAFE and vercel.ts itself graded
// file + `config` SAFE. Only the exported config object is read —
// a buildCommand key in some other object, an env value, a rewrite
// destination or a comment registers nothing. A command value may
// be a string literal, a template literal without interpolation
// (or interpolating a same-file string constant), a concatenation
// of literals, a ternary / || / ?? of those (every branch is a
// command Vercel may run), or an identifier bound to a same-file
// string constant. Anything else (a function call, process.env
// arithmetic, a spread) is left unread, never guessed.
function splitTopLevelExpr(expr, separators) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (c === "'" || c === '"' || c === '`') {
      i++;
      while (i < expr.length && expr[i] !== c) {
        if (expr[i] === '\\') i++;
        i++;
      }
      continue;
    }
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (depth === 0) {
      for (const sep of separators) {
        if (expr.startsWith(sep, i)) {
          parts.push(expr.slice(start, i));
          i += sep.length - 1;
          start = i + 1;
          break;
        }
      }
    }
  }
  parts.push(expr.slice(start));
  return parts;
}

function jsStringLiteralValue(expr, constants) {
  const m = expr.match(/^(['"`])((?:\\.|(?!\1)[\s\S])*)\1$/);
  if (!m) return null;
  let value = m[2];
  if (m[1] === '`' && value.includes('${')) {
    let ok = true;
    value = value.replace(/\$\{\s*([A-Za-z_$][\w$]*)\s*\}/g, (whole, name) => {
      if (constants && constants.has(name)) return constants.get(name);
      ok = false;
      return whole;
    });
    if (!ok || value.includes('${')) return null;
  }
  return value
    .replace(/\\n/g, '\n').replace(/\\t/g, '\t')
    .replace(/\\(['"`\\])/g, '$1');
}

// Every string a config command expression may evaluate to, or []
// when the expression is not statically readable.
function vercelCommandValues(expr, constants, depth, ctx) {
  let e = String(expr || '').trim().replace(/;$/, '').trim();
  if (!e || (depth || 0) > 6) return [];
  if (e === 'null' || e === 'undefined') return [];
  // Strip one pair of wrapping parentheses.
  if (e.startsWith('(') && e.endsWith(')')) {
    const inner = e.slice(1, -1);
    if (splitTopLevelExpr(inner, [')']).length === 1) e = inner.trim();
  }
  // Ternary: both branches are commands Vercel may run. The
  // condition itself names no command.
  const question = splitTopLevelExpr(e, ['?']);
  if (question.length > 1 && !e.startsWith('?.')) {
    const rest = question.slice(1).join('?');
    const branches = splitTopLevelExpr(rest, [':']);
    if (branches.length >= 2) {
      return [
        ...vercelCommandValues(branches[0], constants, (depth || 0) + 1, ctx),
        ...vercelCommandValues(branches.slice(1).join(':'), constants, (depth || 0) + 1, ctx),
      ];
    }
  }
  const alternatives = splitTopLevelExpr(e, ['||', '??']);
  if (alternatives.length > 1) {
    return alternatives.flatMap((part) => vercelCommandValues(part, constants, (depth || 0) + 1, ctx));
  }
  const concatenated = splitTopLevelExpr(e, ['+']);
  if (concatenated.length > 1) {
    let combos = [''];
    for (const part of concatenated) {
      const values = vercelCommandValues(part, constants, (depth || 0) + 1, ctx);
      if (!values.length) return [];
      combos = combos.flatMap((prefix) => values.map((v) => prefix + v)).slice(0, 8);
    }
    return combos;
  }
  const literal = jsStringLiteralValue(e, constants);
  if (literal != null) return literal ? [literal] : [];
  if (/^[A-Za-z_$][\w$]*$/.test(e) && constants.has(e)) return [constants.get(e)];
  // Batch 110: a member of a same-file or imported object
  // (commands.build, commands['dev']) and an imported string
  // constant resolve through the config context.
  if (ctx) {
    const member = e.match(/^([A-Za-z_$][\w$]*)\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*(['"])((?:\\.|(?!\3)[\s\S])*)\3\s*\])$/);
    if (member) {
      const entries = resolveObjectEntries(member[1], ctx, (depth || 0) + 1);
      const prop = entries && entries.get(member[2] || member[4]);
      if (prop) return vercelCommandValues(prop.expr, prop.ctx.constants, (depth || 0) + 1, prop.ctx);
      return [];
    }
    if (/^[A-Za-z_$][\w$]*$/.test(e)) {
      const imported = importedBinding(ctx, e);
      if (imported && imported.ctx.constants.has(imported.name)) {
        return [imported.ctx.constants.get(imported.name)];
      }
    }
  }
  return [];
}

// The value expression of `key:` at exactly `wantDepth` inside an
// object-literal body (depth 1 is the object's own keys), or null.
function configKeyExpressions(body, key, wantDepth) {
  const out = [];
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "'" || c === '"' || c === '`') {
      const start = i;
      i++;
      while (i < body.length && body[i] !== c) {
        if (body[i] === '\\') i++;
        i++;
      }
      // A quoted key: 'buildCommand': ...
      if (depth === wantDepth && jsStringLiteralValue(body.slice(start, i + 1), new Map()) === key) {
        let j = i + 1;
        while (j < body.length && /\s/.test(body[j])) j++;
        if (body[j] === ':') out.push(j + 1);
      }
      continue;
    }
    if ('([{'.includes(c)) { depth++; continue; }
    if (')]}'.includes(c)) { depth--; continue; }
    if (depth === wantDepth && (i === 0 || /[\s{,]/.test(body[i - 1]))
      && body.startsWith(key, i)
      && !/[\w$]/.test(body[i + key.length] || '')) {
      let j = i + key.length;
      while (j < body.length && /\s/.test(body[j])) j++;
      if (body[j] === ':') out.push(j + 1);
    }
  }
  return out.map((start) => {
    // The expression runs to the next top-level comma or the
    // closing brace of the object it sits in.
    let d = 0;
    for (let i = start; i < body.length; i++) {
      const c = body[i];
      if (c === "'" || c === '"' || c === '`') {
        i++;
        while (i < body.length && body[i] !== c) {
          if (body[i] === '\\') i++;
          i++;
        }
        continue;
      }
      if ('([{'.includes(c)) d++;
      else if (')]}'.includes(c)) {
        if (d === 0) return body.slice(start, i);
        d--;
      } else if (c === ',' && d === 0) return body.slice(start, i);
    }
    return body.slice(start);
  });
}

// Batch 110: the exported config object may be composed — a
// same-file or one-hop imported object spread into it
// ({ ...base, devCommand: ... }, order-aware: a later explicit
// key overrides the spread key, which then registers nothing),
// an imported string constant, a member access
// (commands.build), or a spread inside a functions / services
// value. Measured first (same probe): the spread, imported and
// member command scripts graded file SAFE, while the overridden
// spread key and the unused same-file / imported objects
// correctly stayed SAFE — only objects the exported config
// actually reaches are read. A function call or an
// env-computed value is still left unread.
function jsConfigContext(text, dir) {
  const clean = blankComments(String(text || ''));
  const constants = new Map();
  for (const m of clean.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)\s*;/g)) {
    const value = jsStringLiteralValue(m[2], constants);
    if (value != null) constants.set(m[1], value);
  }
  const objects = new Map();
  for (const m of clean.matchAll(/\b(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    const close = matchingBrace(clean, open);
    if (close >= 0) objects.set(m[1], clean.slice(open, close + 1));
  }
  const imports = new Map();
  for (const m of clean.matchAll(/\bimport\s+([\s\S]*?)\s+from\s+(['"])((?:\\.|(?!\2)[\s\S])*)\2/g)) {
    const clause = m[1].trim();
    const spec = m[3];
    const named = clause.match(/\{([\s\S]*)\}/);
    if (named) {
      for (const part of named[1].split(',')) {
        const pair = part.trim().match(/^(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
        if (pair) imports.set(pair[2] || pair[1], { spec, name: pair[1] });
      }
    }
    const namespace = clause.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
    if (namespace) imports.set(namespace[1], { spec, name: '*' });
    const rest = clause.replace(/\{[\s\S]*\}/, '').replace(/\*\s+as\s+[A-Za-z_$][\w$]*/, '')
      .replace(/,/g, ' ').trim();
    if (/^[A-Za-z_$][\w$]*$/.test(rest)) imports.set(rest, { spec, name: 'default' });
  }
  // CommonJS: const { shared } = require('./shared/config');
  for (const m of clean.matchAll(/\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\(\s*(['"])((?:\\.|(?!\2)[\s\S])*)\2\s*\)/g)) {
    for (const part of m[1].split(',')) {
      const pair = part.trim().match(/^([A-Za-z_$][\w$]*)(?:\s*:\s*([A-Za-z_$][\w$]*))?$/);
      if (pair) imports.set(pair[2] || pair[1], { spec: m[3], name: pair[1] });
    }
  }
  return { clean, constants, objects, imports, dir: dir || null, cache: new Map() };
}

// The context of the file a local import binding came from, with
// the exported name it binds — or null when the specifier is not
// a relative path to a real file (a package import names no
// local config).
function importedBinding(ctx, localName) {
  if (!ctx || !ctx.dir || !ctx.imports.has(localName)) return null;
  const binding = ctx.imports.get(localName);
  if (!binding.spec.startsWith('.')) return null;
  if (ctx.cache.has(localName)) return ctx.cache.get(localName);
  let result = null;
  const base = path.resolve(ctx.dir, binding.spec);
  const candidates = [base];
  for (const ext of ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']) {
    candidates.push(base + ext, path.join(base, `index${ext}`));
  }
  for (const file of candidates) {
    let stat = null;
    try { stat = fs.statSync(file); } catch (_) { continue; }
    if (!stat.isFile() || !isCodeFile(file)) continue;
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch (_) { continue; }
    result = { ctx: jsConfigContext(text, path.dirname(file)), name: binding.name };
    break;
  }
  ctx.cache.set(localName, result);
  return result;
}

// The ordered key -> { expr, ctx } entries of an object
// expression: a literal, an identifier bound to a same-file or
// imported object, a member of one, or a namespace member.
// Spreads merge in order, so a later key overrides an earlier
// spread key exactly as JavaScript evaluates it. Null when the
// expression is not a statically readable object.
function resolveObjectEntries(expr, ctx, depth) {
  if (!ctx || (depth || 0) > 6) return null;
  let e = String(expr || '').trim().replace(/;$/, '').trim();
  e = e.replace(/\s+as\s+(?:const|[A-Za-z_$][\w$.]*(?:<[\s\S]*>)?)$/, '').trim();
  if (e.startsWith('(') && e.endsWith(')')) {
    const inner = e.slice(1, -1);
    if (splitTopLevelExpr(inner, [')']).length === 1) e = inner.trim();
  }
  if (e.startsWith('{') && e.endsWith('}')) {
    const out = new Map();
    for (const rawPart of splitTopLevelExpr(e.slice(1, -1), [','])) {
      const part = rawPart.trim();
      if (!part) continue;
      if (part.startsWith('...')) {
        const spread = resolveObjectEntries(part.slice(3), ctx, (depth || 0) + 1);
        if (spread) for (const [key, value] of spread) out.set(key, value);
        continue;
      }
      const keyed = part.match(/^(?:([A-Za-z_$][\w$]*)|(['"])((?:\\.|(?!\2)[\s\S])*)\2)\s*:\s*([\s\S]+)$/);
      if (keyed) {
        out.set(keyed[1] || keyed[3], { expr: keyed[4].trim(), ctx });
        continue;
      }
      if (/^[A-Za-z_$][\w$]*$/.test(part)) out.set(part, { expr: part, ctx });
      // A method or getter names no static value; skipped.
    }
    return out;
  }
  if (/^[A-Za-z_$][\w$]*$/.test(e)) {
    if (ctx.objects.has(e)) return resolveObjectEntries(ctx.objects.get(e), ctx, (depth || 0) + 1);
    const imported = importedBinding(ctx, e);
    if (imported) {
      if (imported.name === 'default') {
        const def = imported.ctx.clean.match(/\bexport\s+default\s*\{/);
        if (def) {
          const open = def.index + def[0].length - 1;
          const close = matchingBrace(imported.ctx.clean, open);
          if (close >= 0) {
            return resolveObjectEntries(
              imported.ctx.clean.slice(open, close + 1), imported.ctx, (depth || 0) + 1);
          }
        }
        const named = imported.ctx.clean.match(/\bexport\s+default\s+([A-Za-z_$][\w$]*)\s*;/);
        if (named) return resolveObjectEntries(named[1], imported.ctx, (depth || 0) + 1);
        return null;
      }
      if (imported.ctx.objects.has(imported.name)) {
        return resolveObjectEntries(
          imported.ctx.objects.get(imported.name), imported.ctx, (depth || 0) + 1);
      }
    }
    return null;
  }
  const member = e.match(/^([A-Za-z_$][\w$]*)\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*(['"])((?:\\.|(?!\3)[\s\S])*)\3\s*\])$/);
  if (member) {
    const prop = member[2] || member[4];
    const imported = importedBinding(ctx, member[1]);
    if (imported && imported.name === '*') {
      return resolveObjectEntries(prop, imported.ctx, (depth || 0) + 1);
    }
    const entries = resolveObjectEntries(member[1], ctx, (depth || 0) + 1);
    const value = entries && entries.get(prop);
    if (value) return resolveObjectEntries(value.expr, value.ctx, (depth || 0) + 1);
  }
  return null;
}

// The exported config object of a vercel.ts-style file as
// ordered entries, in the documented shapes: `export const
// config (: Type)? = { ... }`, a plain declaration re-exported
// by name or as default, `export default { ... }`, and the
// CommonJS `exports.config = { ... }` /
// `module.exports = { config: { ... } }`. The value may also be
// an identifier or member naming a composed object.
function vercelConfigObject(text, dir) {
  const ctx = jsConfigContext(text, dir);
  const clean = ctx.clean;
  let expr = null;
  const decl = clean.match(/\b(?:export\s+)?(?:const|let|var)\s+config\s*(?::[^=]+)?=\s*([{\w$])/);
  if (decl && (/\bexport\s+(?:const|let|var)\s+config\b/.test(clean)
    || /\bexport\s*\{[^}]*\bconfig\b[^}]*\}/.test(clean)
    || /\bexport\s+default\s+config\b/.test(clean))) {
    expr = decl[1] === '{' ? 'config' : clean.slice(decl.index + decl[0].length - 1).split(';')[0];
    if (decl[1] !== '{') expr = expr.trim();
  }
  if (!expr) {
    const named = clean.match(/\bexport\s+default\s+([A-Za-z_$][\w$]*)\s*;/);
    if (named && ctx.objects.has(named[1])) expr = named[1];
  }
  if (!expr) {
    const def = clean.match(/\bexport\s+default\s*\{/);
    if (def) {
      const open = def.index + def[0].length - 1;
      const close = matchingBrace(clean, open);
      if (close >= 0) expr = clean.slice(open, close + 1);
    }
  }
  if (!expr) {
    const cjs = clean.match(/\b(?:module\.)?exports\.config\s*=\s*([{\w$])/);
    if (cjs) {
      if (cjs[1] === '{') {
        const open = cjs.index + cjs[0].length - 1;
        const close = matchingBrace(clean, open);
        if (close >= 0) expr = clean.slice(open, close + 1);
      } else {
        expr = clean.slice(cjs.index + cjs[0].length - 1).split(';')[0].trim();
      }
    }
  }
  if (!expr) {
    const cjs = clean.match(/\bmodule\.exports\s*=\s*\{/);
    if (cjs) {
      const open = cjs.index + cjs[0].length - 1;
      const close = matchingBrace(clean, open);
      if (close >= 0) {
        const outer = resolveObjectEntries(clean.slice(open, close + 1), ctx, 0);
        const inner = outer && outer.get('config');
        if (inner) return resolveObjectEntries(inner.expr, inner.ctx, 1);
      }
    }
  }
  if (!expr) return null;
  return resolveObjectEntries(expr, ctx, 0);
}

function vercelConfigCommands(text, fileName, dir) {
  const out = [];
  const entries = vercelConfigObject(text, dir);
  if (!entries) return out;
  const name = fileName || 'vercel.ts';
  const seen = new Set();
  const add = (command, source, root) => {
    const key = `${source}\n${root || ''}\n${command}`;
    if (!command || seen.has(key)) return;
    seen.add(key);
    out.push({ command, source, root: root || '' });
  };
  const addFrom = (holder, prefix, root) => {
    if (!holder) return;
    for (const key of VERCEL_COMMAND_KEYS) {
      const value = holder.get(key);
      if (!value) continue;
      for (const command of vercelCommandValues(value.expr, value.ctx.constants, 0, value.ctx)) {
        add(command, `${prefix} ${key}`, root);
      }
    }
    const functions = holder.get('functions');
    if (!functions) return;
    const patterns = resolveObjectEntries(functions.expr, functions.ctx, 0);
    if (!patterns) return;
    for (const pattern of patterns.values()) {
      const fn = resolveObjectEntries(pattern.expr, pattern.ctx, 0);
      const install = fn && fn.get('installCommand');
      if (!install) continue;
      for (const command of vercelCommandValues(install.expr, install.ctx.constants, 0, install.ctx)) {
        add(command, `${prefix} functions installCommand`, root);
      }
    }
  };
  const services = entries.get('services');
  const byName = services ? resolveObjectEntries(services.expr, services.ctx, 0) : null;
  // Batch 113: in services mode the top-level build/runtime
  // keys are not valid (see vercelObjectCommands), so they
  // register nothing beside a services block.
  if (!byName || !byName.size) addFrom(entries, name, '');
  if (byName) {
    for (const [serviceName, serviceExpr] of byName) {
      const service = resolveObjectEntries(serviceExpr.expr, serviceExpr.ctx, 0);
      if (!service) continue;
      const stringValue = (key) => {
        const value = service.get(key);
        return value
          ? vercelCommandValues(value.expr, value.ctx.constants, 0, value.ctx)[0] || ''
          : '';
      };
      const root = stringValue('root');
      const serviceRoot = root && !path.isAbsolute(root) ? root : '';
      addFrom(service, `${name} services.${serviceName}`, serviceRoot);
      // Batch 113: a container service's command (string or
      // string array) overrides the image CMD; a plain
      // service's command is ignored by Vercel.
      if (vercelServiceIsContainer({
        runtime: stringValue('runtime'),
        entrypoint: stringValue('entrypoint'),
      })) {
        const commandValue = service.get('command');
        if (commandValue) {
          const expr = String(commandValue.expr || '').trim();
          let commands = vercelCommandValues(expr, commandValue.ctx.constants, 0, commandValue.ctx);
          if (!commands.length && expr.startsWith('[') && expr.endsWith(']')) {
            const parts = splitTopLevelExpr(expr.slice(1, -1), [','])
              .map((part) => part.trim()).filter(Boolean)
              .map((part) => vercelCommandValues(part, commandValue.ctx.constants, 0, commandValue.ctx)[0]);
            if (parts.length && parts.every(Boolean)) commands = [parts.join(' ')];
          }
          for (const command of commands) {
            add(command, `${name} services.${serviceName} command`, serviceRoot);
          }
        }
      }
    }
  }
  return out;
}

function vercelConfigServices(text, fileName, dir) {
  const out = [];
  const entries = vercelConfigObject(text, dir);
  if (!entries) return out;
  const name = fileName || 'vercel.ts';
  const stringValue = (holder, key) => {
    const value = holder && holder.get(key);
    if (!value) return '';
    return vercelCommandValues(value.expr, value.ctx.constants, 0, value.ctx)[0] || '';
  };
  // Batch 113: experimentalServices resolves through the same
  // composed-object reader as services.
  for (const [key, experimental] of [['services', false], ['experimentalServices', true]]) {
    const services = entries.get(key);
    if (!services) continue;
    const byName = resolveObjectEntries(services.expr, services.ctx, 0);
    if (!byName) continue;
    for (const [serviceName, serviceExpr] of byName) {
      const service = resolveObjectEntries(serviceExpr.expr, serviceExpr.ctx, 0);
      if (!service) continue;
      const entrypoint = stringValue(service, 'entrypoint').trim();
      if (!entrypoint) continue;
      const root = stringValue(service, 'root').trim();
      out.push({
        name: serviceName,
        root: root && !path.isAbsolute(root) ? root : '',
        entrypoint,
        experimental,
        source: `${name} ${key}.${serviceName}`,
      });
    }
  }
  return out;
}

// Procfile process entries (Heroku / Railway / Render / foreman):
// each `name: command` line is a process the platform starts by
// path. `#` lines are comments and register nothing. Procfile.dev
// is the foreman/hivemind local variant — same format, same
// loading model. Commands resolve from the Procfile directory
// (the app root the platform runs them in). Batch 105 widens the
// name set to the other conventional variants a runner is pointed
// at with -f (Procfile.local / .test / .windows / .staging /
// .production — measured first, probe at
// hidden_files/deploy-measure-2026-12-14/: their scripts graded
// file + symbol SAFE). A Procfile.txt / Procfile.bak is not a
// process file (Heroku rejects the .txt name outright) and
// registers nothing.
function procfileEntries(dir, text) {
  const out = new Set();
  for (const rawLine of String(text || '').split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^[A-Za-z0-9_-]+:\s*(.+)$/);
    if (!m) continue;
    shellScriptEntries(dir, dir, m[1], out);
  }
  return out;
}

// Render Blueprint entries (batch 105): render.yaml declares
// services whose buildCommand / startCommand / preDeployCommand /
// dockerCommand Render runs by path — the Vercel/Netlify command
// shape in a YAML file nothing read. Measured first (probe at
// hidden_files/deploy-measure-2026-12-14/): 91 findings, 73 SAFE,
// the rootDir build script, the dockerCommand script, both cron
// scripts and the nested projects/environments scripts graded
// file + symbol SAFE; path-shaped references only reached REVIEW
// through the string-mention net. A `--fix` would delete live
// deploy scripts.
//
// A service sits in the top-level `services:` list or nested under
// `projects:` -> `environments:` -> `services:` (each environment
// is a self-contained mini-Blueprint); both homes are read.
// Commands run with the service's `rootDir` as the working
// directory (Render's documented model — relative paths in the
// command resolve from there), else the render.yaml directory; a
// same-named file outside the rootDir is never kept. An envVars
// value, a buildFilter path, a healthCheckPath or a comment names
// no executed file and registers nothing. YAML anchors, aliases
// and merge keys (`<<:`) fill in fields a service does not set
// itself, the compose ruling; the indentation YAML reader is the
// batch-103 one (parseComposeYaml — it is a generic subset reader
// despite the name). dockerCommand replaces the container CMD; it
// resolves from the rootDir like the other commands (the image
// layout assumption every command reader here makes). Recorded
// limits: a custom Blueprint path with a different filename is
// invisible (the walk trigger is render.yaml / render.yml), and
// a rootDir carrying a variable is skipped, not guessed.
function renderServiceFields(node, anchors) {
  const fields = { rootDir: '', commands: [] };
  const resolved = composeResolve(node, anchors);
  if (!resolved || resolved.type !== 'map') return fields;
  const merged = [];
  for (const [key, value] of resolved.entries) {
    if (key === '<<') {
      const target = composeResolve(value, anchors);
      if (target && target.type === 'list') merged.push(...target.items);
      else if (target) merged.push(target);
    }
  }
  // Own keys win over merged ones, so read merged first.
  for (const source of [...merged, resolved]) {
    const map = composeResolve(source, anchors);
    if (!map || map.type !== 'map') continue;
    for (const [key, value] of map.entries) {
      if (key === 'rootDir') {
        const rootDir = composeScalar(value, anchors);
        if (rootDir) fields.rootDir = rootDir;
      } else if (['buildCommand', 'startCommand', 'preDeployCommand', 'dockerCommand'].includes(key)) {
        const command = composeScalar(value, anchors);
        if (command) fields.commands.push(command);
      }
    }
  }
  return fields;
}

function renderEntries(dir, text) {
  const out = new Set();
  const { root, anchors } = parseComposeYaml(text);
  if (!root || root.type !== 'map') return out;
  const serviceLists = [];
  const collectServices = (node) => {
    const resolved = composeResolve(node, anchors);
    if (resolved && resolved.type === 'list') serviceLists.push(resolved.items);
  };
  collectServices(root.entries.get('services'));
  const projects = composeResolve(root.entries.get('projects'), anchors);
  if (projects && projects.type === 'list') {
    for (const project of projects.items) {
      const projectMap = composeResolve(project, anchors);
      if (!projectMap || projectMap.type !== 'map') continue;
      collectServices(projectMap.entries.get('services'));
      const environments = composeResolve(projectMap.entries.get('environments'), anchors);
      if (!environments || environments.type !== 'list') continue;
      for (const environment of environments.items) {
        const envMap = composeResolve(environment, anchors);
        if (envMap && envMap.type === 'map') {
          collectServices(envMap.entries.get('services'));
        }
      }
    }
  }
  for (const services of serviceLists) {
    for (const service of services) {
      const fields = renderServiceFields(service, anchors);
      if (!fields.commands.length) continue;
      if (fields.rootDir && (fields.rootDir.includes('$')
        || path.isAbsolute(fields.rootDir))) continue;
      const cwd = fields.rootDir ? path.resolve(dir, fields.rootDir) : dir;
      for (const command of fields.commands) {
        shellScriptEntries(dir, cwd, command, out);
      }
    }
  }
  return out;
}

// Fly.io entries (batch 105): fly.toml names the commands Fly
// runs in the app image — `[processes]` process groups (each
// replaces the image CMD on its own Machines), the `[deploy]
// release_command` one-off, and the top-level `console_command`
// `fly console` runs. Measured first (same probe): the console
// script graded file + symbol SAFE, the release/process scripts
// only reached REVIEW through the string-mention net. Only those
// values are read: an [env] or [build.args] value, the
// [http_service] processes name list, and commented lines
// register nothing. Dotted keys (`deploy.release_command = ...`,
// `processes.web = ...`) and an inline processes table name the
// same values. Commands resolve from the fly.toml directory —
// the app root the image is built from, the Procfile ruling.
// Recorded limit: a process command naming a path that only
// exists inside the image at a different layout registers
// nothing (the token must resolve to a real file here).
function tomlStringValue(value) {
  const v = String(value || '').trim();
  const basic = v.match(/^"((?:\\.|[^"\\])*)"/);
  if (basic) return basic[1].replace(/\\(.)/g, '$1');
  const literal = v.match(/^'([^']*)'/);
  if (literal) return literal[1];
  return null;
}

function flyEntries(dir, text) {
  const out = new Set();
  let section = '';
  for (const rawLine of String(text || '').split('\n')) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    const header = line.match(/^\[\[?([^\]]+)\]\]?$/);
    if (header) {
      section = header[1].trim();
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_.-]+|"[^"]+"|'[^']+')\s*=\s*(.+)$/);
    if (!kv) continue;
    const key = kv[1].replace(/^["']|["']$/g, '');
    const commands = [];
    if (!section && key === 'console_command') commands.push(tomlStringValue(kv[2]));
    else if (!section && key === 'deploy.release_command') commands.push(tomlStringValue(kv[2]));
    else if (!section && key.startsWith('processes.')) commands.push(tomlStringValue(kv[2]));
    else if (!section && key === 'processes' && kv[2].trim().startsWith('{')) {
      // Inline table: processes = { web = "node server.js" }
      for (const m of kv[2].matchAll(/[A-Za-z0-9_-]+\s*=\s*("(?:\\.|[^"\\])*"|'[^']*')/g)) {
        commands.push(tomlStringValue(m[1]));
      }
    } else if (section === 'deploy' && key === 'release_command') {
      commands.push(tomlStringValue(kv[2]));
    } else if (section === 'processes') {
      commands.push(tomlStringValue(kv[2]));
    }
    for (const command of commands) {
      if (command) shellScriptEntries(dir, dir, command, out);
    }
  }
  return out;
}

// justfile recipe entries (just.systems): a recipe body is the
// indented lines under a `name:` line, each run in its own shell
// from the justfile directory (or the `set working-directory`
// directory). Batch 102 reads recipes one by one so the recipe
// attributes that move that directory are honoured — measured
// first (probe at hidden_files/command-config-measure-2026-12-14/):
// a `[working-directory: 'sub']` recipe's script graded file +
// symbol SAFE while the same-named root file was wrongly kept, and
// a `[no-cd]` recipe under `set working-directory := 'sub'` kept
// the sub copy instead of the root one. `[working-directory]`
// (colon or parenthesis form, alone or comma-combined) resolves
// relative to the default working directory; `[no-cd]` /
// `set no-cd` cancels the setting and resolves from the justfile
// directory (the invocation directory itself is unknowable from
// the repo — invoking from the justfile directory is the
// documented default shape). A `[script(...)]` / shebang recipe
// whose interpreter is not a shell (python3, node, ...) has a
// program body, not shell lines, so its body registers nothing; a
// shell script recipe body is one shell, so `cd` carries. Simple
// variable assignments (`name := "value"`) expand where a recipe
// interpolates them (`{{name}}`), the Makefile-variable shape; a
// variable no recipe interpolates registers nothing. A backtick
// assignment runs when just parses the file, so its command
// registers too. Recipe-line prefixes (`@` quiet, `-` ignore
// errors) are stripped. Comments and the recipe header line itself
// (dependencies, parameters) name no executed file. Imported /
// module files (`import`, `mod`) are covered by the walk trigger
// matching *.just, the same way *.mk covers included Makefiles.
function justfileEntries(dir, text) {
  const out = new Set();
  const variables = new Map();
  let workingDirectory = null;
  let setNoCd = false;
  let scriptInterpreter = null;
  const lines = String(text || '').split('\n');
  for (const rawLine of lines) {
    const setWd = rawLine.match(/^set\s+working-directory\s*:=\s*(['"])(.+?)\1\s*$/);
    if (setWd) { workingDirectory = setWd[2]; continue; }
    if (/^set\s+no-cd\s*$/.test(rawLine) || /^set\s+no-cd\s*:=\s*true\s*$/.test(rawLine)) {
      setNoCd = true;
      continue;
    }
    const setScript = rawLine.match(/^set\s+script-interpreter\s*:=\s*\[\s*(['"])(.+?)\1/);
    if (setScript) { scriptInterpreter = setScript[2]; continue; }
    const assign = rawLine.match(/^([A-Za-z_][A-Za-z0-9_-]*)\s*:=\s*(.+?)\s*$/);
    if (!assign) continue;
    const value = assign[2];
    const quoted = value.match(/^(['"])(.*)\1$/);
    if (quoted) variables.set(assign[1], quoted[2]);
    else if (value.startsWith('`') && value.endsWith('`') && value.length > 1) {
      // Backticks run in the default working directory (the
      // working-directory setting, not a recipe attribute).
      const backtickCwd = workingDirectory && !workingDirectory.includes('$')
        && !path.isAbsolute(workingDirectory)
        ? path.resolve(dir, workingDirectory) : dir;
      shellScriptEntries(dir, backtickCwd, value.slice(1, -1), out);
    }
  }
  const defaultCwd = !setNoCd && workingDirectory && !workingDirectory.includes('$')
    && !path.isAbsolute(workingDirectory)
    ? path.resolve(dir, workingDirectory) : dir;
  const expand = (line) => line.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_-]*)\s*\}\}/g,
    (whole, name) => (variables.has(name) ? variables.get(name) : whole));
  const shellInterpreters = new Set(['sh', 'bash', 'zsh', 'dash', 'ash', 'ksh', 'fish', 'nu', 'elvish', 'xonsh']);
  const isShellInterpreter = (command) => {
    if (!command) return true; // [script] with no argument: sh -eu by default
    const first = String(command).trim().split(/\s+/)[0];
    return shellInterpreters.has(path.basename(first));
  };
  let pendingAttrs = [];
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) { pendingAttrs = []; continue; }
    if (trimmed.startsWith('#')) continue;
    if (/^\[.*\]$/.test(trimmed) && !/^[ \t]/.test(rawLine)) {
      pendingAttrs.push(trimmed);
      continue;
    }
    const header = rawLine.match(/^@?([A-Za-z_][A-Za-z0-9_-]*)[^:]*:(?!=)/);
    const isRecipe = header && !/^[ \t]/.test(rawLine)
      && !/^(set|import|mod|alias|export)\b/.test(rawLine);
    if (!isRecipe) { pendingAttrs = []; continue; }
    const attrs = pendingAttrs.join('\n');
    pendingAttrs = [];
    // The body: following indented lines (blank lines inside a
    // body do not end it when an indented line follows).
    const body = [];
    let j = i + 1;
    while (j < lines.length) {
      const bodyLine = lines[j];
      if (/^[ \t]/.test(bodyLine) && bodyLine.trim()) { body.push(bodyLine.trim()); j++; continue; }
      if (!bodyLine.trim()) {
        let k = j + 1;
        while (k < lines.length && !lines[k].trim()) k++;
        if (k < lines.length && /^[ \t]/.test(lines[k])) { j = k; continue; }
      }
      break;
    }
    i = j - 1;
    if (!body.length) continue;
    let cwd = defaultCwd;
    const wdAttr = attrs.match(/working-directory\s*(?::\s*|\(\s*)(['"])(.+?)\1/);
    const noCd = /\bno-cd\b/.test(attrs);
    if (wdAttr && !wdAttr[2].includes('$') && !wdAttr[2].includes('{{')) {
      if (path.isAbsolute(wdAttr[2])) continue; // an absolute path names no repo file
      cwd = path.resolve(defaultCwd, wdAttr[2]);
    } else if (noCd) {
      cwd = dir;
    }
    // Script recipes: [script('python3')] / [script] with a
    // non-shell script-interpreter setting, or a shebang first
    // body line. A non-shell body is a program, not shell lines.
    const scriptAttr = attrs.match(/\bscript\s*(?:\(\s*(['"])(.+?)\1)?/);
    const shebang = body[0].startsWith('#!')
      ? body[0].slice(2).trim().split(/\s+/).filter((w) => !w.startsWith('-')).pop()
      : null;
    if (scriptAttr || shebang) {
      const interpreter = shebang || (scriptAttr[2] || scriptInterpreter);
      if (!isShellInterpreter(interpreter)) continue;
      const scriptBody = (shebang ? body.slice(1) : body)
        .map((line) => expand(line.replace(/^[@-]+/, ''))).join('\n');
      shellScriptEntries(dir, cwd, scriptBody, out);
      continue;
    }
    for (const line of body) {
      if (line.startsWith('#')) continue;
      shellScriptEntries(dir, cwd, expand(line.replace(/^[@-]+/, '')), out);
    }
  }
  return out;
}

// Container-file entries (batch 102): a Dockerfile / Containerfile
// and an Earthfile name the files a build executes — `RUN node
// build.js`, `CMD ["node", "server.js"]`, an Earthfile target's
// `RUN` / `LOCALLY` commands. Measured first (probe at
// hidden_files/command-config-measure-2026-12-14/): the build
// script, its imported util and the server entry all graded SAFE
// under both files. The container path a command names is not a
// host path, so resolution goes through the COPY mapping: a
// command token registers only when an earlier COPY (in the same
// stage / target) placed that host file at that container path
// under the stage WORKDIR. COPY alone registers nothing — `COPY
// . .` must not hide every dead file in the repo — and a token no
// COPY placed (a generated file, a same-named host file never
// copied in) registers nothing. `COPY --from=<stage>` and an
// Earthfile `COPY +target/...` propagate the source stage's
// mapping when it is known. An Earthfile `LOCALLY` target runs on
// the host, so its commands resolve from the Earthfile directory.
// ARG / ENV / LET values expand in commands and paths; an unknown
// variable is left so its token resolves to nothing. Comments,
// echo/printf/rm segments and SAVE ARTIFACT outputs (files the
// build writes, not runs) register nothing.
//
// Batch 104 reads the Earthfile invocation graph the linear pass
// missed (probe at hidden_files/earthfile-do-measure-2026-12-14/:
// 30 findings, 13 SAFE, 9 of them live files): DO +FUNCTION
// --arg=value replays the function body in the caller's context
// (an unused function registers nothing), BUILD / FROM / COPY
// target references replay with their --arg overrides, local
// IMPORT aliases resolve into the imported Earthfile (a remote
// import registers nothing), SET reassigns a LET variable, FOR
// replays its block per literal item, IF / ELSE IF conditions
// scan as commands, dynamic $(...) values shell out in the
// current state, and FROM DOCKERFILE reads that Dockerfile with
// the named build context (and --build-arg overrides) instead of
// its own directory. A Dockerfile an Earthfile names with a
// different context is not also read standalone — the same-named
// file in its own directory was the measured over-keep.
function containerLogicalLines(text) {
  const rawLines = String(text || '').split('\n');
  const out = [];
  let escape = '\\';
  for (let i = 0; i < rawLines.length; i++) {
    let line = rawLines[i].replace(/\r$/, '');
    const directive = line.match(/^#\s*escape\s*=\s*(\S)/i);
    if (directive) { escape = directive[1]; continue; }
    if (!line.trim() || line.trim().startsWith('#')) continue;
    // Join continuation lines.
    while (line.endsWith(escape) && i + 1 < rawLines.length) {
      line = line.slice(0, -1) + rawLines[++i].replace(/\r$/, '');
    }
    // Heredocs (RUN <<EOF ... EOF, COPY <<EOF dest): the body is
    // the command (RUN) or file content (COPY, discarded).
    const heredoc = line.match(/<<[-]?(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/);
    let body = null;
    if (heredoc) {
      const collected = [];
      i++;
      while (i < rawLines.length && rawLines[i].trim() !== heredoc[2]) {
        collected.push(rawLines[i].replace(/\r$/, ''));
        i++;
      }
      body = collected.join('\n');
    }
    out.push({ line: line.trim(), body });
  }
  return out;
}

function containerExpand(value, vars) {
  return String(value).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-+?])([^}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
    (whole, braced, op, arg, bare) => {
      const name = braced || bare;
      if (vars.has(name) && vars.get(name)) return vars.get(name);
      if (op && op.includes('-')) return arg || '';
      if (vars.has(name)) return vars.get(name);
      return whole;
    });
}

function containerPathJoin(base, p) {
  const joined = p.startsWith('/') ? p : `${base.replace(/\/$/, '')}/${p}`;
  const parts = [];
  for (const part of joined.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return `/${parts.join('/')}`;
}

// Parse an Earthfile into its base recipe and named targets /
// functions (batch 104). A function target is one whose first
// instruction is FUNCTION (COMMAND before Earthly 0.8.7 renamed
// it); functions run only when a DO invokes them, in the caller's
// build context, so they are never read standalone.
function parseEarthfile(text) {
  const base = [];
  const targets = new Map();
  let current = base;
  for (const entry of containerLogicalLines(text)) {
    const target = entry.line.match(/^([A-Za-z0-9_-]+):\s*$/);
    if (target) {
      current = [];
      targets.set(target[1], current);
      continue;
    }
    current.push(entry);
  }
  const functions = new Set();
  for (const [name, lines] of targets) {
    const first = lines.find((l) => /^[A-Za-z]+/.test(l.line));
    if (first && /^(?:FUNCTION|COMMAND)\b/.test(first.line)) functions.add(name);
  }
  return { base, targets, functions };
}

// Host Dockerfile + build context an Earthfile `FROM DOCKERFILE`
// names (batch 104), or null for an artifact / remote reference.
// `-f` is relative to the Earthfile; without it the Dockerfile
// sits in the context directory.
function earthfileDockerfileRef(dir, rest) {
  const words = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(rest)) !== null) words.push(m[1] ?? m[2] ?? m[3]);
  let dockerfile = null;
  const buildArgs = new Map();
  const positional = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === '-f') { dockerfile = words[++i] || null; continue; }
    if (w.startsWith('-f=') || w.startsWith('--file=')) {
      dockerfile = w.slice(w.indexOf('=') + 1);
      continue;
    }
    if (w === '--build-arg') {
      const pair = words[++i] || '';
      const eq = pair.indexOf('=');
      if (eq > 0) buildArgs.set(pair.slice(0, eq), pair.slice(eq + 1));
      continue;
    }
    if (w.startsWith('--build-arg=')) {
      const pair = w.slice('--build-arg='.length);
      const eq = pair.indexOf('=');
      if (eq > 0) buildArgs.set(pair.slice(0, eq), pair.slice(eq + 1));
      continue;
    }
    if (w === '--target' || w === '--platform') { i++; continue; }
    if (w.startsWith('--')) continue;
    positional.push(w);
  }
  const context = positional[positional.length - 1];
  if (!context || context.includes('+') || context.includes('$')
    || (dockerfile && (dockerfile.includes('+') || dockerfile.includes('$')))) {
    return null;
  }
  const contextDir = path.resolve(dir, context);
  return {
    context: contextDir,
    dockerfile: dockerfile ? path.resolve(dir, dockerfile) : path.join(contextDir, 'Dockerfile'),
    buildArgs,
  };
}

// Every host `FROM DOCKERFILE` reference in an Earthfile, so the
// walk can tell a Dockerfile whose build context is not its own
// directory from one built standalone (batch 104).
function earthfileDockerfileRefs(dir, text) {
  const refs = [];
  for (const { line } of containerLogicalLines(text)) {
    const m = line.match(/^FROM\s+DOCKERFILE\s+(.*)$/i);
    if (!m) continue;
    const ref = earthfileDockerfileRef(dir, m[1]);
    if (ref) refs.push(ref);
  }
  return refs;
}

function containerFileEntries(dir, text, kind, opts) {
  const options = opts || {};
  const out = new Set();
  const isEarth = kind === 'earthfile';
  // Stage/target name -> COPY map, for COPY --from / +target.
  let stages = new Map();
  const freshState = (hostDir, earthDir) => ({
    workdir: '/',
    copyMap: [],
    vars: new Map(),
    locally: false,
    shell: null,
    // hostDir: where COPY sources and LOCALLY commands resolve.
    // earthDir: where IMPORT / ./dir+target references resolve
    // (the defining Earthfile's directory; a function inherits
    // the caller's hostDir but keeps its own earthDir).
    hostDir: hostDir || dir,
    earthDir: earthDir || dir,
    imports: new Map(), // alias -> absolute Earthfile directory
    overrides: new Map(options.argOverrides || []),
  });
  let globalVars = new Map();
  let globalImports = new Map();
  let state = freshState();
  let stageName = null;
  let baseState = null; // Earthfile base recipe, inherited by targets
  let inBase = isEarth;
  const earth = isEarth ? parseEarthfile(text) : null;
  const earthCache = new Map(); // dir -> { parsed, baseState, globalVars, globalImports }
  const replayStack = new Set();
  const saveStage = () => {
    if (stageName) stages.set(stageName, state.copyMap);
  };
  const cloneState = (from) => ({
    workdir: from.workdir,
    copyMap: [...from.copyMap],
    vars: new Map(from.vars),
    locally: false,
    shell: from.shell,
    hostDir: from.hostDir,
    earthDir: from.earthDir,
    imports: new Map(from.imports),
    overrides: new Map(),
  });
  // Host path a container path was COPYed from, or null. The
  // longest matching COPY destination wins (a later, narrower
  // COPY shadows a broader earlier one at the same prefix).
  const hostFor = (copyMap, containerPath) => {
    let best = null;
    for (const entry of copyMap) {
      if (containerPath === entry.container
        || containerPath.startsWith(`${entry.container}/`)) {
        if (!best || entry.container.length >= best.container.length) best = entry;
      }
    }
    if (!best) return null;
    const rest = containerPath.slice(best.container.length).replace(/^\//, '');
    return rest ? path.join(best.host, rest) : best.host;
  };
  const resolveContainerToken = (cwd, token) => {
    if (!token || token.includes('$')) return null;
    if (state.locally) return path.resolve(state.hostDir, token);
    return hostFor(state.copyMap, containerPathJoin(cwd, token));
  };
  const scanCommand = (command) => {
    if (!command) return;
    const expanded = containerExpand(command, state.vars);
    const pyState = { depth: 0, seen: new Set(), scriptDir: null,
      kind: null, pyExportedPythonPath: state.vars.get('PYTHONPATH') };
    if (state.locally) {
      shellScriptEntries(state.hostDir, state.hostDir, expanded, out,
        null, null, pyState);
    } else {
      shellScriptEntries(state.hostDir, state.workdir, expanded, out,
        null, resolveContainerToken, pyState);
    }
  };
  // Dynamic expressions `$(...)` execute in the build
  // environment (Earthfile ARG dynamic form; shell-out-anywhere
  // is on since Earthly 0.7, so LET / SET / ENV / DO / BUILD
  // override values shell out too). Scan each balanced inner
  // command in the current state; returns true when one was
  // present, so the value itself stays unknown.
  const scanDynamic = (value) => {
    let found = false;
    const s = String(value);
    for (let i = 0; i + 1 < s.length; i++) {
      if (s[i] !== '$' || s[i + 1] !== '(') continue;
      let depth = 0;
      let j = i + 1;
      for (; j < s.length; j++) {
        if (s[j] === '(') depth++;
        else if (s[j] === ')' && --depth === 0) break;
      }
      if (j >= s.length) break;
      found = true;
      scanCommand(s.slice(i + 2, j));
      i = j;
    }
    return found;
  };
  const scanExecOrShell = (rest, body) => {
    const value = rest.trim();
    if (body != null) { scanCommand(body); return; }
    if (value.startsWith('[')) {
      try {
        const argv = JSON.parse(value);
        if (Array.isArray(argv)) { scanCommand(argv.join(' ')); return; }
      } catch (_) { /* not exec form — fall through to shell */ }
    }
    // A non-POSIX SHELL (powershell / cmd) runs its own
    // language: scan the command in that language, so a script
    // file it names (./ci/build.ps1, ci\build.bat) follows
    // through the COPY mapping like a shell script does. An
    // unknown shell's tokens are not scanned at all.
    if (state.shell && !/(^|[\\/])(sh|bash|zsh|dash|ash|ksh)(\.exe)?$/i.test(state.shell.trim())) {
      const kind = shellKind(state.shell);
      if (!kind) return;
      const expanded = containerExpand(value, state.vars);
      if (state.locally) {
        shellScriptEntries(state.hostDir, state.hostDir, expanded, out, null, null,
          { depth: 0, seen: new Set(), scriptDir: null, kind });
      } else {
        shellScriptEntries(state.hostDir, state.workdir, expanded, out, null,
          resolveContainerToken, { depth: 0, seen: new Set(), scriptDir: null, kind });
      }
      return;
    }
    scanCommand(value);
  };
  const stripFlags = (rest) => {
    let value = rest.trim();
    for (;;) {
      const flag = value.match(/^--([A-Za-z][\w-]*)(?:=("[^"]*"|'[^']*'|\S+))?\s+/);
      if (!flag) break;
      value = value.slice(flag[0].length);
    }
    return value;
  };
  const splitWords = (value) => {
    const words = [];
    const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
    let m;
    while ((m = re.exec(value)) !== null) words.push(m[1] ?? m[2] ?? m[3]);
    return words;
  };
  // `--name=value` bindings after a DO / BUILD / FROM / COPY
  // target reference. Values expand in the caller's scope; a
  // dynamic value shells out in the caller and binds unknown.
  // Earthly's own flags are not build args.
  const NON_ARG_FLAGS = new Set(['platform', 'allow-privileged', 'pass-args', 'auto-skip']);
  const parseBindings = (words) => {
    const bindings = new Map();
    for (const word of words) {
      const m = word.match(/^--([A-Za-z_][A-Za-z0-9_-]*)=(.*)$/);
      if (!m || NON_ARG_FLAGS.has(m[1])) continue;
      const raw = m[2].replace(/^(['"])(.*)\1$/, '$2');
      if (scanDynamic(raw)) {
        bindings.set(m[1], `$${m[1]}`);
      } else {
        bindings.set(m[1], containerExpand(raw, state.vars));
      }
    }
    return bindings;
  };
  // Resolve a target / function reference to { earthDir, name }:
  // `+name` (this Earthfile), `alias+name` (IMPORT), or
  // `./dir+name` / `../dir+name` / `/abs+name`. A remote
  // reference (github.com/...) is not on disk and registers
  // nothing — a same-named local file must not be kept for it.
  const resolveEarthRef = (ref) => {
    const plus = ref.lastIndexOf('+');
    if (plus < 0) return null;
    const name = ref.slice(plus + 1);
    if (!/^[A-Za-z0-9_-]+$/.test(name)) return null;
    const head = ref.slice(0, plus);
    if (!head) return { earthDir: state.earthDir, name };
    if (/^[A-Za-z0-9_-]+$/.test(head)) {
      const imported = state.imports.get(head);
      return imported ? { earthDir: imported, name } : null;
    }
    if (head.startsWith('./') || head.startsWith('../') || head.startsWith('/')) {
      return { earthDir: path.resolve(state.earthDir, head), name };
    }
    return null;
  };
  // Load (and cache) an Earthfile directory: parse it and read
  // its base recipe once, so target replays inherit the right
  // WORKDIR / global args / global imports.
  const loadEarthfile = (earthDir) => {
    if (earthCache.has(earthDir)) return earthCache.get(earthDir);
    let parsed = null;
    if (earthDir === dir && earth) {
      parsed = earth;
    } else {
      try {
        parsed = parseEarthfile(fs.readFileSync(path.join(earthDir, 'Earthfile'), 'utf8'));
      } catch (_) {
        parsed = null;
      }
    }
    const entry = { parsed, baseState: null, globalVars: new Map(), globalImports: new Map() };
    earthCache.set(earthDir, entry);
    if (!parsed) return entry;
    if (earthDir === dir && baseState) {
      entry.baseState = baseState;
      entry.globalVars = globalVars;
      entry.globalImports = globalImports;
      return entry;
    }
    const saved = { state, stageName, globalVars, globalImports, stages, inBase, baseState };
    globalVars = new Map();
    globalImports = new Map();
    stages = new Map();
    stageName = null;
    inBase = true;
    baseState = null;
    state = freshState(earthDir, earthDir);
    processLines(parsed.base);
    entry.baseState = cloneState(state);
    entry.baseState.locally = state.locally;
    entry.globalVars = globalVars;
    entry.globalImports = globalImports;
    ({ state, stageName, globalVars, globalImports, stages, inBase, baseState } = saved);
    return entry;
  };
  // Replay a target or function body. A function inherits the
  // caller's build context and environment (COPY sources resolve
  // from the caller's directory) with its own ARG scope: the
  // defining Earthfile's global args plus the DO bindings. A
  // target starts from its own Earthfile's base recipe, with the
  // BUILD / FROM / COPY bindings overriding its ARG defaults.
  // Returns the final state, or null when the reference does not
  // resolve on disk. Cycle-guarded on directory + name + bindings.
  const replayEarth = (ref, bindings, isFunction) => {
    const resolved = resolveEarthRef(ref);
    if (!resolved) return null;
    const caller = state;
    const key = `${resolved.earthDir}+${resolved.name}:${isFunction ? 'fn' : 'target'}:`
      + [...bindings.entries()].sort().map(([k, v]) => `${k}=${v}`).join('&');
    if (replayStack.has(key) || replayStack.size >= 16) return null;
    const loaded = loadEarthfile(resolved.earthDir);
    if (!loaded.parsed || !loaded.parsed.targets.has(resolved.name)) return null;
    if (isFunction !== loaded.parsed.functions.has(resolved.name)) return null;
    const saved = { state, stageName, globalVars, globalImports, stages, inBase, baseState };
    globalVars = loaded.globalVars;
    globalImports = loaded.globalImports;
    stages = new Map();
    stageName = null;
    inBase = false;
    baseState = loaded.baseState;
    if (isFunction) {
      state = cloneState(caller);
      state.locally = caller.locally;
      state.earthDir = resolved.earthDir;
      state.vars = new Map([...loaded.globalVars, ...bindings]);
      state.imports = new Map(loaded.globalImports);
      state.overrides = new Map(bindings);
    } else {
      state = loaded.baseState ? cloneState(loaded.baseState) : freshState(resolved.earthDir, resolved.earthDir);
      state.hostDir = resolved.earthDir;
      state.earthDir = resolved.earthDir;
      state.imports = new Map(loaded.globalImports);
      state.overrides = new Map(bindings);
      for (const [k, v] of bindings) state.vars.set(k, v);
    }
    replayStack.add(key);
    try {
      processLines(loaded.parsed.targets.get(resolved.name));
    } finally {
      replayStack.delete(key);
    }
    const finalState = state;
    ({ state, stageName, globalVars, globalImports, stages, inBase, baseState } = saved);
    return finalState;
  };
  const handleCopy = (rest, body) => {
    if (body != null) return; // heredoc content is written, not a host file
    let value = rest.trim();
    let fromStage = null;
    for (;;) {
      const flag = value.match(/^--([A-Za-z][\w-]*)(?:=("[^"]*"|'[^']*'|\S+))?\s+/);
      if (!flag) break;
      if (flag[1] === 'from') fromStage = (flag[2] || '').replace(/^['"]|['"]$/g, '');
      value = value.slice(flag[0].length);
    }
    // Earthfile artifact source with build-arg overrides:
    // `COPY (+target/path --name=value) dest`.
    let artifactBindings = null;
    if (isEarth && value.startsWith('(')) {
      const close = value.indexOf(')');
      if (close > 0) {
        const inner = splitWords(value.slice(1, close).trim());
        if (inner.length) {
          artifactBindings = parseBindings(inner.slice(1));
          value = `${inner[0]} ${value.slice(close + 1).trim()}`;
        }
      }
    }
    let words;
    if (value.startsWith('[')) {
      try { words = JSON.parse(value); } catch (_) { return; }
      if (!Array.isArray(words) || words.length < 2) return;
    } else {
      words = splitWords(value);
      if (words.length < 2) return;
    }
    const destRaw = containerExpand(words[words.length - 1], state.vars);
    const sources = words.slice(0, -1).map((s) => containerExpand(s, state.vars));
    const destIsDir = destRaw.endsWith('/') || destRaw === '.' || destRaw.endsWith('/.')
      || sources.length > 1;
    const destContainer = containerPathJoin(state.workdir, destRaw);
    for (const source of sources) {
      if (/^https?:\/\//.test(source) || source.includes('$')) continue;
      // Earthfile artifact source: +target/path, alias+target/path
      // or ./dir+target/path. With overrides (or a reference into
      // another Earthfile) the target replays so its commands and
      // COPY mapping reflect the bindings; a plain local artifact
      // uses the stage map the linear pass already built.
      const artifact = source.match(/^(.+)\/([^/].*)$/);
      if (fromStage || (isEarth && source.includes('+'))) {
        let stageMap = null;
        let srcContainer = null;
        if (fromStage) {
          stageMap = stages.get(fromStage);
          srcContainer = containerPathJoin('/', source);
        } else if (artifact) {
          const ref = artifact[1];
          const resolved = resolveEarthRef(ref);
          const localPlain = resolved && resolved.earthDir === state.earthDir
            && (!artifactBindings || artifactBindings.size === 0)
            && stages.has(resolved.name);
          if (localPlain) {
            stageMap = stages.get(resolved.name);
          } else {
            const replayed = replayEarth(ref, artifactBindings || new Map(), false);
            if (replayed) stageMap = replayed.copyMap;
          }
          srcContainer = containerPathJoin('/', artifact[2]);
        }
        if (!stageMap || !srcContainer) continue;
        const host = hostFor(stageMap, srcContainer);
        if (!host) continue;
        const container = destIsDir
          ? containerPathJoin(destContainer, path.posix.basename(srcContainer))
          : destContainer;
        state.copyMap.push({ container, host });
        continue;
      }
      // Host source, relative to the build context (the
      // Dockerfile / Earthfile directory, or the caller's
      // directory inside a function). Globs expand over the host
      // tree; a source that does not exist maps nothing.
      const hostMatches = [];
      if (/[*?]/.test(source)) {
        const pattern = source.split('/').map((segment) => segment
          .replace(/[.+^${}()|[\]\\]/g, '\\$&')
          .replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')).join('/');
        const re = new RegExp(`^${pattern}$`);
        const walk = (current, rel) => {
          let entries;
          try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch (_) { return; }
          for (const entry of entries) {
            if (entry.name === 'node_modules' || entry.name === '.git') continue;
            const childRel = rel ? `${rel}/${entry.name}` : entry.name;
            if (re.test(childRel)) hostMatches.push(path.join(current, entry.name));
            if (entry.isDirectory()) walk(path.join(current, entry.name), childRel);
          }
        };
        walk(state.hostDir, '');
      } else {
        const host = path.resolve(state.hostDir, source);
        if (fs.existsSync(host)) hostMatches.push(host);
      }
      for (const host of hostMatches) {
        let isDir = false;
        try { isDir = fs.statSync(host).isDirectory(); } catch (_) { continue; }
        if (isDir) {
          // Copying a directory copies its contents into dest.
          state.copyMap.push({ container: destContainer, host });
        } else {
          const container = destIsDir
            ? containerPathJoin(destContainer, path.basename(host))
            : destContainer;
          state.copyMap.push({ container, host });
        }
      }
    }
  };
  const processLines = (lines) => {
    for (let index = 0; index < lines.length; index++) {
      const { line, body } = lines[index];
      const instructionMatch = line.match(/^([A-Za-z]+)\s+(.*)$/) || line.match(/^([A-Za-z]+)$/);
      if (!instructionMatch) continue;
      let instruction = instructionMatch[1].toUpperCase();
      let rest = instructionMatch[2] || '';
      if (instruction === 'ONBUILD') {
        const inner = rest.match(/^([A-Za-z]+)\s+(.*)$/);
        if (!inner) continue;
        instruction = inner[1].toUpperCase();
        rest = inner[2];
      }
      if (instruction === 'FUNCTION' || instruction === 'COMMAND') continue;
      if (isEarth && instruction === 'IMPORT') {
        const words = splitWords(stripFlags(rest));
        if (!words.length) continue;
        const ref = words[0];
        const asIndex = words.findIndex((w) => w.toUpperCase() === 'AS');
        const alias = asIndex >= 0 ? words[asIndex + 1]
          : ref.replace(/[:@].*$/, '').split('/').filter(Boolean).pop();
        if (!alias) continue;
        // Only a local reference resolves on disk; a remote
        // import registers no alias, so alias+target finds
        // nothing instead of keeping a same-named local file.
        if (ref.startsWith('./') || ref.startsWith('../') || ref.startsWith('/')) {
          const importedDir = path.resolve(state.earthDir, ref);
          state.imports.set(alias, importedDir);
          if (inBase) globalImports.set(alias, importedDir);
        }
        continue;
      }
      if (isEarth && (instruction === 'DO' || instruction === 'BUILD')) {
        const words = splitWords(rest);
        // BUILD options (--platform=...) precede the reference;
        // DO takes --allow-privileged / --pass-args there.
        let refIndex = 0;
        while (refIndex < words.length && words[refIndex].startsWith('--')) refIndex++;
        const ref = words[refIndex];
        if (!ref || !ref.includes('+')) continue;
        const bindings = parseBindings(words.slice(refIndex + 1));
        const resolved = resolveEarthRef(ref);
        // A plain local BUILD with no overrides is already read
        // by the linear target pass; replay only what that pass
        // cannot see (bindings, another Earthfile, a function).
        if (instruction === 'BUILD' && resolved && resolved.earthDir === state.earthDir
          && bindings.size === 0) continue;
        replayEarth(ref, bindings, instruction === 'DO');
        continue;
      }
      if (isEarth && instruction === 'FOR') {
        // Collect the block to its matching END, then replay it
        // once per literal item with the loop variable bound.
        // A dynamic (`$(...)`) or glob expression binds nothing:
        // the block still reads once for its literal commands,
        // and the expression command itself executes.
        const block = [];
        let depth = 1;
        let j = index + 1;
        for (; j < lines.length; j++) {
          const inner = lines[j].line.match(/^([A-Za-z]+)\b/);
          const keyword = inner ? inner[1].toUpperCase() : '';
          if (keyword === 'END') {
            depth--;
            if (depth === 0) break;
          } else if (['FOR', 'IF', 'WITH', 'TRY', 'WAIT'].includes(keyword)) {
            depth++;
          }
          block.push(lines[j]);
        }
        index = j;
        const forMatch = stripFlags(rest).match(/^([A-Za-z_][A-Za-z0-9_]*)\s+IN\s+(.*)$/i);
        if (!forMatch) { processLines(block); continue; }
        const [, varName, expression] = forMatch;
        const dynamic = scanDynamic(expression);
        const values = dynamic ? [] : splitWords(containerExpand(expression, state.vars))
          .filter((v) => !v.includes('$') && !/[*?]/.test(v));
        const previous = state.vars.has(varName) ? state.vars.get(varName) : undefined;
        if (!values.length) {
          state.vars.delete(varName);
          processLines(block);
        } else {
          for (const value of values) {
            state.vars.set(varName, value);
            processLines(block);
          }
        }
        if (previous === undefined) state.vars.delete(varName);
        else state.vars.set(varName, previous);
        continue;
      }
      if (isEarth && (instruction === 'IF'
        || (instruction === 'ELSE' && /^IF\b/i.test(rest)))) {
        // The condition is a command evaluated in the build
        // environment (`IF [ -f ./foo ]`, `IF ./check.sh`).
        const condition = instruction === 'IF' ? rest : rest.replace(/^IF\s+/i, '');
        scanCommand(stripFlags(condition));
        continue;
      }
      if (instruction === 'FROM') {
        if (isEarth && /^DOCKERFILE\b/i.test(rest)) {
          // FROM DOCKERFILE: the Dockerfile's COPY sources
          // resolve from the named build context, not from the
          // Dockerfile's own directory, and --build-arg values
          // override its ARG defaults.
          const ref = earthfileDockerfileRef(state.earthDir,
            containerExpand(rest.replace(/^DOCKERFILE\s*/i, ''), state.vars));
          const keepImports = state.imports;
          const keepEarthDir = state.earthDir;
          state = freshState(state.hostDir, keepEarthDir);
          state.imports = keepImports;
          state.vars = new Map(globalVars);
          if (ref) {
            let dockerText = null;
            try { dockerText = fs.readFileSync(ref.dockerfile, 'utf8'); } catch (_) { /* not on disk */ }
            if (dockerText != null) {
              for (const p of containerFileEntries(ref.context, dockerText, 'dockerfile',
                { argOverrides: ref.buildArgs })) out.add(p);
            }
          }
          continue;
        }
        saveStage();
        const words = splitWords(containerExpand(rest, globalVars));
        const asIndex = words.findIndex((w) => w.toUpperCase() === 'AS');
        stageName = asIndex >= 0 ? words[asIndex + 1] : null;
        const image = words[0] || '';
        if (isEarth && image.includes('+')) {
          // FROM +target / alias+target / ./dir+target, with
          // optional --name=value overrides: replay the target
          // and inherit its filesystem mapping and WORKDIR.
          const bindings = parseBindings(words.slice(1)
            .filter((w) => w.startsWith('--')));
          const replayed = replayEarth(image, bindings, false);
          const keepImports = state.imports;
          const keepEarthDir = state.earthDir;
          const keepHostDir = state.hostDir;
          state = freshState(keepHostDir, keepEarthDir);
          state.imports = keepImports;
          if (replayed) {
            state.copyMap = [...replayed.copyMap];
            state.workdir = replayed.workdir;
          } else if (baseState) {
            state.workdir = baseState.workdir;
          }
        } else if (!isEarth && stages.has(image)) {
          state = freshState(state.hostDir, state.earthDir);
          state.copyMap = [...stages.get(image)];
        } else if (isEarth && inBase) {
          // The base recipe's FROM / WORKDIR are inherited.
        } else if (isEarth && baseState) {
          const inherited = cloneState(baseState);
          state = freshState(state.hostDir, state.earthDir);
          state.imports = new Map(globalImports);
          state.workdir = inherited.workdir;
          state.vars = inherited.vars;
        } else {
          const keepImports = state.imports;
          state = freshState(state.hostDir, state.earthDir);
          state.imports = keepImports;
        }
        state.vars = new Map([...globalVars, ...state.vars]);
        continue;
      }
      if (instruction === 'WORKDIR') {
        const value = containerExpand(rest.trim(), state.vars);
        if (!value.includes('$')) {
          state.workdir = state.locally ? state.workdir : containerPathJoin(state.workdir, value);
        }
        continue;
      }
      if (instruction === 'ARG' || instruction === 'LET'
        || instruction === 'SET' || instruction === 'ENV') {
        const isGlobal = /--global\b/.test(rest);
        const value = stripFlags(rest);
        const eq = value.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*(?::=|=)\s*(.*)$/);
        if (eq) {
          const name = eq[1];
          const raw = eq[2].trim().replace(/^(['"])(.*)\1$/, '$2');
          if (instruction === 'ARG' && state.overrides.has(name)) {
            // A BUILD / DO / --build-arg override wins over the
            // default, and the dynamic default never runs.
            state.vars.set(name, state.overrides.get(name));
          } else if (isEarth && scanDynamic(raw)) {
            state.vars.delete(name);
          } else if (!raw.includes('$(')) {
            state.vars.set(name, containerExpand(raw, state.vars));
            if (isGlobal || inBase || !stageName) {
              if (instruction === 'ARG' || instruction === 'LET') {
                globalVars.set(name, state.vars.get(name));
              }
            }
          } else {
            state.vars.delete(name);
          }
        } else if (instruction === 'ARG') {
          const name = value.trim().split(/\s+/)[0];
          if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
            if (state.overrides.has(name)) state.vars.set(name, state.overrides.get(name));
            else if (globalVars.has(name)) state.vars.set(name, globalVars.get(name));
          }
        } else if (instruction === 'ENV') {
          const pair = value.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+(.+)$/);
          if (pair) {
            if (isEarth && scanDynamic(pair[2])) state.vars.delete(pair[1]);
            else if (!pair[2].includes('$(')) {
              state.vars.set(pair[1], containerExpand(pair[2].trim(), state.vars));
            }
          }
        }
        continue;
      }
      if (instruction === 'LOCALLY') { state.locally = true; continue; }
      if (instruction === 'SHELL') {
        try {
          const argv = JSON.parse(rest.trim());
          if (Array.isArray(argv) && argv.length) state.shell = String(argv[0]);
        } catch (_) { /* unreadable SHELL — keep scanning as shell */ }
        continue;
      }
      if (instruction === 'COPY' || instruction === 'ADD') { handleCopy(rest, body); continue; }
      if (instruction === 'RUN') { scanExecOrShell(stripFlags(rest), body); continue; }
      if (instruction === 'CMD' || instruction === 'ENTRYPOINT') {
        scanExecOrShell(rest, body);
        continue;
      }
      if (instruction === 'HEALTHCHECK') {
        const cmd = rest.match(/\bCMD\s+(.*)$/i);
        if (cmd) scanExecOrShell(cmd[1], body);
        continue;
      }
      // VERSION / EXPOSE / USER / VOLUME / LABEL / SAVE / ELSE /
      // END / TRY / WAIT / WITH and the rest name no executed
      // host file here. Instructions inside IF / WITH DOCKER /
      // TRY blocks are read as they come; FOR blocks replay
      // above with the loop variable bound.
    }
  };
  if (isEarth) {
    // Base recipe first, so every target (and every replay of a
    // target defined later in the file) inherits it. Then each
    // non-function target in order — any target can be invoked
    // from the CLI, so all of them are entry surfaces. Function
    // bodies read only through a DO, in the caller's context.
    state = freshState(dir, dir);
    inBase = true;
    earthCache.set(dir, { parsed: earth, baseState: null, globalVars, globalImports });
    processLines(earth.base);
    baseState = cloneState(state);
    baseState.locally = state.locally;
    earthCache.set(dir, { parsed: earth, baseState, globalVars, globalImports });
    inBase = false;
    for (const [name, lines] of earth.targets) {
      if (earth.functions.has(name)) continue;
      stageName = name;
      state = cloneState(baseState);
      state.imports = new Map(globalImports);
      processLines(lines);
      saveStage();
    }
    stageName = null;
  } else {
    state = freshState(dir, dir);
    processLines(containerLogicalLines(text));
    saveStage();
  }
  return out;
}

// Docker Compose entries (batch 103): files a compose service
// command / entrypoint / healthcheck executes are entry points —
// the container runtime invokes them by path and nothing imports
// them. Measured before this batch (probe at
// hidden_files/compose-measure-2026-12-14/): 63 findings, 20 SAFE,
// 13 of them live files — relative and list-form commands, an
// entrypoint + command pair, an `sh -c` command, a healthcheck
// script, an interpolation-default script, volume-mapped absolute
// container paths, a working_dir script, long-syntax bind mounts,
// anchor/extends/override commands and build-context commands all
// graded file SAFE (path-shaped references only reached REVIEW
// through the string-mention net). A `--fix` would delete live
// service scripts. This is the container analogue of the batch-102
// Dockerfile reader: compose overrides the image CMD, so a script
// named only here was invisible even when the Dockerfile was read.
//
// Resolution model (the batch-102 precision ruling, adapted):
// a relative token resolves from the service's effective host
// directory — `working_dir` mapped through a bind-mount volume
// when it sits inside one, else the build context directory (the
// documented context assumption, same as the Dockerfile reader),
// else the compose file directory. An absolute container token
// resolves only through a bind-mount volume mapping (longest
// target prefix wins); a token no mount placed registers nothing,
// so `/app/server.js` never keeps a same-named host file by
// guessing. A volume alone registers nothing (the COPY-alone
// ruling), a named volume is not a bind mount, and a filename in
// a comment, `environment:`, `labels:` or an unused `x-` extension
// block registers nothing. YAML anchors + merge keys (`<<:`) and
// same-file / cross-file `extends:` fill in the fields a service
// does not set itself; top-level `include:` files are followed.
// `${VAR:-default}` / `${VAR-default}` interpolation resolves to
// its default; any other variable is left unexpanded so its token
// registers nothing, not a guess. Recorded limits: `develop.watch`
// actions, `configs:` / `secrets:` file values and profile-gated
// service selection are not read (a profiled service's script is
// still registered — it is live when the profile is enabled).
function composeSplitKey(content) {
  const m = content.match(/^("(?:[^"]*)"|'(?:[^']*)'|[^:\s][^:]*?):(?:\s+(.*))?$/);
  if (!m) return null;
  const key = stripYamlScalar(m[1]);
  if (!key || key.includes(' #')) return null;
  return { key, rest: m[2] === undefined ? '' : m[2].trim() };
}

function composeFlowItems(inner) {
  const items = [];
  let depth = 0;
  let quote = '';
  let current = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      current += ch;
      if (ch === quote && inner[i - 1] !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; current += ch; continue; }
    if (ch === '[' || ch === '{') depth++;
    if (ch === ']' || ch === '}') depth--;
    if (ch === ',' && depth === 0) { items.push(current.trim()); current = ''; continue; }
    current += ch;
  }
  if (current.trim()) items.push(current.trim());
  return items;
}

// A small indentation YAML reader for the compose subset: block
// mappings and lists, flow lists/maps, block scalars, anchors,
// aliases and merge keys. Nodes are { type: 'map'|'list'|'scalar'
// |'alias', ... }; anchors register by name as they are read.
function parseComposeYaml(text) {
  const lines = [];
  for (const rawLine of String(text || '').split('\n')) {
    const line = rawLine.replace(/\r$/, '').replace(/\t/g, '  ');
    const indent = line.match(/^ */)[0].length;
    const content = line.slice(indent);
    if (!content.trim() || content.trimStart().startsWith('#')) continue;
    if (indent === 0 && (content.trim() === '---' || content.trim() === '...')) continue;
    lines.push({ indent, content });
  }
  const anchors = new Map();
  let pos = 0;

  function parseValue(rest, keyIndent) {
    let anchor = '';
    let value = rest;
    const anchorMatch = value.match(/^&([\w-]+)(?:\s+(.*))?$/);
    if (anchorMatch) {
      anchor = anchorMatch[1];
      value = (anchorMatch[2] || '').trim();
    }
    let node;
    if (!value) {
      const next = lines[pos];
      if (next && next.indent > keyIndent) node = parseBlock(next.indent);
      else if (next && next.indent >= keyIndent
        && (next.content === '-' || next.content.startsWith('- '))) node = parseBlock(next.indent);
      else node = { type: 'scalar', value: '' };
    } else if (/^\*[\w-]+$/.test(value)) {
      node = { type: 'alias', name: value.slice(1) };
    } else if (/^[|>][+-]?\d?\s*(#.*)?$/.test(value)) {
      const folded = value.startsWith('>');
      const block = [];
      let blockIndent = -1;
      while (pos < lines.length && lines[pos].indent > keyIndent) {
        if (blockIndent === -1) blockIndent = lines[pos].indent;
        block.push(' '.repeat(Math.max(0, lines[pos].indent - blockIndent)) + lines[pos].content);
        pos++;
      }
      node = { type: 'scalar', value: block.join(folded ? ' ' : '\n') };
    } else if (value.startsWith('[') || value.startsWith('{')) {
      let flow = value;
      const open = value[0];
      const close = open === '[' ? ']' : '}';
      while (!flow.includes(close) && pos < lines.length) {
        flow += ' ' + lines[pos].content;
        pos++;
      }
      const end = flow.indexOf(close);
      const inner = end === -1 ? flow.slice(1) : flow.slice(1, end);
      if (open === '[') {
        node = {
          type: 'list',
          items: composeFlowItems(inner).map((item) => parseInline(item)),
        };
      } else {
        const entries = new Map();
        for (const item of composeFlowItems(inner)) {
          const kv = composeSplitKey(item);
          if (kv) entries.set(kv.key, parseInline(kv.rest));
        }
        node = { type: 'map', entries };
      }
    } else {
      node = { type: 'scalar', value: stripYamlScalar(value) };
    }
    if (anchor) anchors.set(anchor, node);
    return node;
  }

  function parseInline(item) {
    const v = item.trim();
    if (/^\*[\w-]+$/.test(v)) return { type: 'alias', name: v.slice(1) };
    const anchorMatch = v.match(/^&([\w-]+)\s+(.*)$/);
    if (anchorMatch) {
      const node = { type: 'scalar', value: stripYamlScalar(anchorMatch[2]) };
      anchors.set(anchorMatch[1], node);
      return node;
    }
    if (v.startsWith('[') && v.endsWith(']')) {
      return { type: 'list', items: composeFlowItems(v.slice(1, -1)).map(parseInline) };
    }
    if (v.startsWith('{') && v.endsWith('}')) {
      const entries = new Map();
      for (const part of composeFlowItems(v.slice(1, -1))) {
        const kv = composeSplitKey(part);
        if (kv) entries.set(kv.key, parseInline(kv.rest));
      }
      return { type: 'map', entries };
    }
    return { type: 'scalar', value: stripYamlScalar(v) };
  }

  function parseBlock(indent) {
    const first = lines[pos];
    if (!first) return { type: 'scalar', value: '' };
    if (first.content === '-' || first.content.startsWith('- ')) return parseList(indent);
    if (composeSplitKey(first.content)) return parseMap(indent);
    pos++;
    return { type: 'scalar', value: stripYamlScalar(first.content) };
  }

  function parseMap(indent) {
    const entries = new Map();
    while (pos < lines.length && lines[pos].indent === indent) {
      const kv = composeSplitKey(lines[pos].content);
      if (!kv) break;
      pos++;
      entries.set(kv.key, parseValue(kv.rest, indent));
    }
    return { type: 'map', entries };
  }

  function parseList(indent) {
    const items = [];
    while (pos < lines.length && lines[pos].indent === indent
      && (lines[pos].content === '-' || lines[pos].content.startsWith('- '))) {
      const afterDash = lines[pos].content.slice(1);
      const itemIndent = indent + 1 + (afterDash.length - afterDash.trimStart().length);
      const content = afterDash.trim();
      pos++;
      if (!content) {
        const next = lines[pos];
        items.push(next && next.indent > indent
          ? parseBlock(next.indent) : { type: 'scalar', value: '' });
        continue;
      }
      const kv = composeSplitKey(content);
      if (kv && !content.startsWith('"') && !content.startsWith("'")) {
        // A mapping item (`- type: bind`): the first key rides the
        // dash line, the rest align at the item indent.
        const entries = new Map();
        entries.set(kv.key, parseValue(kv.rest, itemIndent));
        while (pos < lines.length && lines[pos].indent === itemIndent) {
          const nextKv = composeSplitKey(lines[pos].content);
          if (!nextKv) break;
          pos++;
          entries.set(nextKv.key, parseValue(nextKv.rest, itemIndent));
        }
        items.push({ type: 'map', entries });
      } else {
        items.push(parseValue(content, indent));
      }
    }
    return { type: 'list', items };
  }

  const root = lines.length ? parseBlock(lines[0].indent) : { type: 'map', entries: new Map() };
  return { root, anchors };
}

function composeResolve(node, anchors) {
  let current = node;
  const seen = new Set();
  while (current && current.type === 'alias' && !seen.has(current.name)) {
    seen.add(current.name);
    current = anchors.get(current.name);
  }
  return current || null;
}

function composeScalar(node, anchors) {
  const resolved = composeResolve(node, anchors);
  return resolved && resolved.type === 'scalar' ? resolved.value : null;
}

function composeWords(node, anchors) {
  const resolved = composeResolve(node, anchors);
  if (!resolved) return [];
  if (resolved.type === 'scalar') return resolved.value ? [resolved.value] : [];
  if (resolved.type === 'list') {
    return resolved.items
      .map((item) => composeScalar(item, anchors))
      .filter((value) => value);
  }
  return [];
}

function composeInterpolate(value) {
  return String(value || '').replace(
    /\$\{[A-Za-z_][A-Za-z0-9_]*:-?([^}]*)\}/g, (match, fallback) => fallback);
}

// Extract the entry-relevant fields of one service (or anchored
// template) mapping. Relative host paths (build context, bind
// mount sources) resolve against the declaring file's directory
// here, so inherited fields keep pointing at the right files.
function composeServiceFields(node, anchors, dir) {
  const fields = {
    command: [], entrypoint: [], healthcheck: [],
    workingDir: '', buildContext: null, mounts: [],
    extendsRef: null, mergeAnchors: [],
  };
  const resolved = composeResolve(node, anchors);
  if (!resolved || resolved.type !== 'map') return fields;
  for (const [key, value] of resolved.entries) {
    if (key === '<<') {
      const merged = composeResolve(value, anchors);
      if (value.type === 'alias') fields.mergeAnchors.push(value.name);
      else if (merged && merged.type === 'list') {
        for (const item of merged.items) {
          if (item.type === 'alias') fields.mergeAnchors.push(item.name);
        }
      }
    } else if (key === 'command') {
      fields.command = composeWords(value, anchors).map(composeInterpolate);
    } else if (key === 'entrypoint') {
      fields.entrypoint = composeWords(value, anchors).map(composeInterpolate);
    } else if (key === 'working_dir') {
      fields.workingDir = composeInterpolate(composeScalar(value, anchors) || '');
    } else if (key === 'build') {
      const buildNode = composeResolve(value, anchors);
      const context = buildNode && buildNode.type === 'map'
        ? composeScalar(buildNode.entries.get('context'), anchors)
        : composeScalar(value, anchors);
      const cleaned = composeInterpolate(context || '');
      if (cleaned && !/^(?:https?:\/\/|git@)/.test(cleaned) && !cleaned.includes('$')) {
        fields.buildContext = path.resolve(dir, cleaned);
      }
    } else if (key === 'volumes') {
      const volumesNode = composeResolve(value, anchors);
      if (!volumesNode || volumesNode.type !== 'list') continue;
      for (const item of volumesNode.items) {
        const volume = composeResolve(item, anchors);
        if (!volume) continue;
        let source = '';
        let target = '';
        if (volume.type === 'scalar') {
          const parts = composeInterpolate(volume.value).split(':');
          if (parts.length < 2) continue;
          [source, target] = parts;
        } else if (volume.type === 'map') {
          const type = composeScalar(volume.entries.get('type'), anchors);
          if (type && type !== 'bind') continue;
          source = composeInterpolate(composeScalar(volume.entries.get('source'), anchors) || '');
          target = composeInterpolate(composeScalar(volume.entries.get('target'), anchors) || '');
        }
        // Only a bind mount maps a host path: a relative or
        // absolute source. A bare name is a named volume and a
        // `~` source is outside the checkout — neither maps.
        if (!source || !target || source.includes('$') || target.includes('$')) continue;
        if (!source.startsWith('.') && !source.startsWith('/')) continue;
        fields.mounts.push({ host: path.resolve(dir, source), target });
      }
    } else if (key === 'healthcheck') {
      const healthNode = composeResolve(value, anchors);
      if (healthNode && healthNode.type === 'map') {
        const words = composeWords(healthNode.entries.get('test'), anchors)
          .map(composeInterpolate);
        if (words[0] === 'CMD' || words[0] === 'CMD-SHELL') words.shift();
        else if (words[0] === 'NONE') words.length = 0;
        fields.healthcheck = words;
      }
    } else if (key === 'extends') {
      const extendsNode = composeResolve(value, anchors);
      if (extendsNode && extendsNode.type === 'map') {
        fields.extendsRef = {
          service: composeScalar(extendsNode.entries.get('service'), anchors) || '',
          file: composeInterpolate(composeScalar(extendsNode.entries.get('file'), anchors) || ''),
        };
      } else {
        const service = composeScalar(value, anchors);
        if (service) fields.extendsRef = { service, file: '' };
      }
    }
  }
  return fields;
}

function composeEntries(dir, text, seenFiles) {
  const out = new Set();
  const { root, anchors } = parseComposeYaml(text);
  if (!root || root.type !== 'map') return out;

  // Top-level `include:` pulls in other compose files (their
  // services run the same way); follow each once.
  const seen = seenFiles || new Set();
  const includeNode = composeResolve(root.entries.get('include'), anchors);
  if (includeNode && includeNode.type === 'list') {
    for (const item of includeNode.items) {
      const itemNode = composeResolve(item, anchors);
      const includePath = itemNode && itemNode.type === 'map'
        ? composeScalar(itemNode.entries.get('path'), anchors)
        : composeScalar(item, anchors);
      const cleaned = composeInterpolate(includePath || '');
      if (!cleaned || cleaned.includes('$')) continue;
      const file = path.resolve(dir, cleaned);
      if (seen.has(file) || !fs.existsSync(file)) continue;
      seen.add(file);
      for (const p of composeEntries(path.dirname(file), readText(file), seen)) out.add(p);
    }
  }

  const servicesNode = composeResolve(root.entries.get('services'), anchors);
  if (!servicesNode || servicesNode.type !== 'map') return out;
  const ownFields = new Map();
  for (const [name, node] of servicesNode.entries) {
    ownFields.set(name, composeServiceFields(node, anchors, dir));
  }

  function fieldsFromFile(file, service) {
    const filePath = path.resolve(dir, file);
    if (seen.has(`extends:${filePath}:${service}`) || !fs.existsSync(filePath)) return null;
    seen.add(`extends:${filePath}:${service}`);
    const parsed = parseComposeYaml(readText(filePath));
    if (!parsed.root || parsed.root.type !== 'map') return null;
    const services = composeResolve(parsed.root.entries.get('services'), parsed.anchors);
    if (!services || services.type !== 'map' || !services.entries.has(service)) return null;
    return composeServiceFields(
      services.entries.get(service), parsed.anchors, path.dirname(filePath));
  }

  // A service's effective fields: its own win, then `extends:`,
  // then merge-key anchors; volumes union across all of them.
  function effectiveFields(name, visiting) {
    const own = ownFields.get(name);
    if (!own || visiting.has(name)) return own;
    visiting.add(name);
    const sources = [];
    if (own.extendsRef && own.extendsRef.service) {
      const inherited = own.extendsRef.file
        ? fieldsFromFile(own.extendsRef.file, own.extendsRef.service)
        : effectiveFields(own.extendsRef.service, visiting);
      if (inherited) sources.push(inherited);
    }
    for (const anchorName of own.mergeAnchors) {
      const anchorNode = anchors.get(anchorName);
      if (anchorNode) sources.push(composeServiceFields(anchorNode, anchors, dir));
    }
    const effective = { ...own, mounts: [...own.mounts] };
    for (const source of sources) {
      if (!effective.command.length) effective.command = source.command;
      if (!effective.entrypoint.length) effective.entrypoint = source.entrypoint;
      if (!effective.healthcheck.length) effective.healthcheck = source.healthcheck;
      if (!effective.workingDir) effective.workingDir = source.workingDir;
      if (!effective.buildContext) effective.buildContext = source.buildContext;
      effective.mounts.push(...source.mounts);
    }
    return effective;
  }

  for (const name of ownFields.keys()) {
    const fields = effectiveFields(name, new Set());
    if (!fields) continue;
    const scripts = [];
    const main = [...fields.entrypoint, ...fields.command].join(' ');
    if (main.trim()) scripts.push(main);
    if (fields.healthcheck.length) scripts.push(fields.healthcheck.join(' '));
    if (!scripts.length) continue;

    const mountFor = (containerPath) => {
      let best = null;
      for (const mount of fields.mounts) {
        const target = mount.target.replace(/\/+$/, '') || '/';
        if (containerPath === target || containerPath.startsWith(`${target}/`)) {
          if (!best || target.length > best.target.length) {
            best = { host: mount.host, target };
          }
        }
      }
      return best;
    };
    let cwd = fields.buildContext || dir;
    if (fields.workingDir) {
      if (fields.workingDir.startsWith('/')) {
        const mount = mountFor(fields.workingDir);
        if (mount) {
          cwd = path.join(mount.host, fields.workingDir.slice(mount.target.length));
        }
      } else if (!fields.workingDir.includes('$')) {
        cwd = path.resolve(cwd, fields.workingDir);
      }
    }
    const resolveOverride = (cwdArg, token) => {
      if (!token || token.includes('$') || /^https?:\/\//.test(token)) return null;
      if (token.startsWith('/')) {
        const mount = mountFor(token);
        if (!mount) return null;
        return path.join(mount.host, token.slice(mount.target.length));
      }
      return path.resolve(cwdArg, token);
    };
    for (const script of scripts) {
      shellScriptEntries(dir, cwd, script, out, null, resolveOverride);
    }
  }
  return out;
}

// Other CI systems (batch 106): files a CircleCI / Azure
// Pipelines / Bitbucket Pipelines / Travis CI / AppVeyor command
// executes are entry points — the runner invokes them by path and
// nothing imports them. Measured before this batch (probe at
// hidden_files/ci-measure-2026-12-14/): 140 findings, 70 SAFE, 54
// of them live files — the CI-executed scripts and the utils only
// they import, in all five systems. A `--fix` would delete live
// CI scripts. GitHub Actions (batch 93), GitLab CI (96) and
// composite actions (97) already register theirs; these close the
// CI family. All five readers share the compose YAML node parser
// (anchors and aliases included — a Bitbucket definitions anchor
// and a CircleCI alias step resolve through it) and run only
// command values through the shared shell scan, so a filename in
// a step name, an env/variables value, a comment or an echo
// segment registers nothing, and tokens resolve as paths from the
// step's working directory, never by basename search.
function yamlEntries(node, anchors) {
  const resolved = composeResolve(node, anchors);
  if (!resolved || resolved.type !== 'map') return null;
  const entries = new Map();
  // Merge keys (`<<: *anchor`) fill in fields the map does not set.
  const merge = resolved.entries.get('<<');
  if (merge) {
    const sources = merge.type === 'list' ? merge.items : [merge];
    for (const source of sources) {
      const merged = yamlEntries(source, anchors);
      if (merged) {
        for (const [key, value] of merged) {
          if (!entries.has(key)) entries.set(key, value);
        }
      }
    }
  }
  for (const [key, value] of resolved.entries) {
    if (key !== '<<') entries.set(key, value);
  }
  return entries;
}

function yamlListItems(node, anchors) {
  const resolved = composeResolve(node, anchors);
  return resolved && resolved.type === 'list' ? resolved.items : [];
}

function yamlScalars(node, anchors) {
  const resolved = composeResolve(node, anchors);
  if (!resolved) return [];
  if (resolved.type === 'scalar') return resolved.value ? [resolved.value] : [];
  if (resolved.type === 'list') {
    return resolved.items
      .map((item) => composeScalar(item, anchors))
      .filter((value) => value);
  }
  return [];
}

function ciShell(root, cwd, script, out, kind) {
  if (cwd && script) {
    shellScriptEntries(root, cwd, script, out, null, null,
      kind ? { depth: 0, seen: new Set(), scriptDir: null, kind } : undefined);
  }
}

// CircleCI (.circleci/config.yml, repo root only — the only place
// CircleCI reads it; the walk now descends into .circleci beside
// .github). Jobs run steps; a step is `run:` (string, or a map
// with command + working_directory), a reusable command invocation
// (a bare name or a single-key map with parameters), or a
// when/unless block nesting more steps. Reusable `commands:` are
// read only when a job (or another invoked command) invokes them,
// so an unused command's script stays SAFE. A job or step
// working_directory of `~/...` or an absolute path is where the
// checkout step put the repo, so relative tokens resolve from the
// scan root; a relative step working_directory resolves from the
// job's directory. An expression (`<< parameters.x >>`) working
// directory is skipped, not guessed. Orb steps name no local file.
function circleCwd(root, base, wd) {
  if (!wd) return base;
  if (wd.includes('<<') || wd.includes('$')) return null;
  if (wd === '~' || wd.startsWith('~/') || path.isAbsolute(wd)) return root;
  return path.resolve(base, wd);
}

function circleCiEntries(root, text) {
  const out = new Set();
  const { root: doc, anchors } = parseComposeYaml(text);
  const top = yamlEntries(doc, anchors);
  if (!top) return out;
  const commands = yamlEntries(top.get('commands'), anchors);

  function runSteps(items, jobCwd, stack) {
    for (const item of items) {
      const scalar = composeScalar(item, anchors);
      if (scalar) {
        // A bare step name: checkout, or a reusable command.
        if (commands && commands.has(scalar)) invoke(scalar, jobCwd, stack);
        continue;
      }
      const step = yamlEntries(item, anchors);
      if (!step) continue;
      if (step.has('run')) {
        const runNode = composeResolve(step.get('run'), anchors);
        if (runNode && runNode.type === 'scalar') {
          ciShell(root, jobCwd, runNode.value, out);
        } else {
          const run = yamlEntries(step.get('run'), anchors);
          if (run) {
            const wd = composeScalar(run.get('working_directory'), anchors) || '';
            ciShell(root, circleCwd(root, jobCwd, wd),
              composeScalar(run.get('command'), anchors) || '', out);
          }
        }
      } else if (step.has('when') || step.has('unless')) {
        const block = yamlEntries(step.get(step.has('when') ? 'when' : 'unless'), anchors);
        if (block) runSteps(yamlListItems(block.get('steps'), anchors), jobCwd, stack);
      } else if (commands) {
        // A single-key map invoking a reusable command with
        // parameters; any other key (an orb step, store_artifacts,
        // setup_remote_docker) names no local command.
        for (const key of step.keys()) {
          if (commands.has(key)) invoke(key, jobCwd, stack);
        }
      }
    }
  }

  function invoke(name, jobCwd, stack) {
    if (stack.has(name)) return;
    const command = yamlEntries(commands.get(name), anchors);
    if (!command) return;
    stack.add(name);
    runSteps(yamlListItems(command.get('steps'), anchors), jobCwd, stack);
    stack.delete(name);
  }

  const jobs = yamlEntries(top.get('jobs'), anchors);
  if (jobs) {
    for (const jobNode of jobs.values()) {
      const job = yamlEntries(jobNode, anchors);
      if (!job) continue;
      const wd = composeScalar(job.get('working_directory'), anchors) || '';
      const jobCwd = circleCwd(root, root, wd);
      if (jobCwd) runSteps(yamlListItems(job.get('steps'), anchors), jobCwd, new Set());
    }
  }
  return out;
}

// Azure Pipelines (azure-pipelines.yml, anywhere in the tree —
// Azure lets a pipeline point at any path, so a monorepo
// subproject pipeline counts; commands resolve from the config
// directory). Steps sit at the top level, under jobs, or under
// stages > jobs (a deployment job nests them under strategy).
// A step command is a script/bash/pwsh/powershell value, or a
// Bash/PowerShell/CmdLine task's inputs.script / inputs.filePath,
// or a PythonScript task's inputs.scriptPath. workingDirectory
// (step key or task input) resolves relative to the config
// directory, or from $(System.DefaultWorkingDirectory) /
// $(Build.SourcesDirectory); any other variable or an absolute
// agent path is skipped. A local `template:` file's steps/jobs/
// stages are followed (a template in another repo, `path@alias`,
// names no local file); variables, displayName and env values
// register nothing.
function azureCwd(root, wd) {
  if (!wd) return root;
  const rooted = wd.match(/^\$\((?:System\.DefaultWorkingDirectory|Build\.SourcesDirectory)\)\/?(.*)$/);
  if (rooted) return path.resolve(root, rooted[1] || '.');
  if (wd.includes('$') || wd.includes('${{') || path.isAbsolute(wd)) return null;
  return path.resolve(root, wd);
}

function azurePipelinesEntries(root, text) {
  const out = new Set();
  const seenTemplates = new Set();

  function registerFile(cwd, value) {
    if (!cwd || !value || value.includes('$') || value.includes('${{')) return;
    const file = path.resolve(cwd, value.replace(/\\/g, '/'));
    if (isCodeFile(file) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      out.add(file);
      return;
    }
    // A Bash/PowerShell task's filePath names a script file the
    // task executes (ci/build.sh, ci/build.ps1): follow it like
    // a command naming it, so the code files inside register.
    if (/\.(sh|bash|ps1|psm1|bat|cmd)$/i.test(value)) {
      followShellScriptFile([value], {
        root, cwd, out,
        resolveToken: (base, token) => (token.includes('$') ? null : path.resolve(base, token)),
      });
    }
  }

  function visitSteps(items, anchors, dir) {
    for (const item of items) {
      const step = yamlEntries(item, anchors);
      if (!step) continue;
      if (step.has('template')) {
        visitTemplate(composeScalar(step.get('template'), anchors) || '', dir);
        continue;
      }
      const wd = composeScalar(step.get('workingDirectory'), anchors) || '';
      const cwd = azureCwd(root, wd);
      for (const key of ['script', 'bash', 'pwsh', 'powershell']) {
        if (step.has(key)) {
          const kind = key === 'bash' ? 'shell'
            : key === 'script' ? null : 'powershell';
          ciShell(root, cwd, composeScalar(step.get(key), anchors) || '', out, kind);
        }
      }
      const task = composeScalar(step.get('task'), anchors) || '';
      if (/^Maven@/.test(task)) {
        // The Azure Maven task (batch 136) is a structured mvn
        // invocation: mavenPomFile names the pom (default
        // pom.xml at the step's working directory), goals and
        // options carry the -D/-s arguments.
        const inputs = yamlEntries(step.get('inputs'), anchors);
        if (inputs) {
          const tokens = [
            ...mavenConfigTokens(composeScalar(inputs.get('goals'), anchors) || ''),
            ...mavenConfigTokens(composeScalar(inputs.get('options'), anchors) || ''),
          ];
          const parsed = parseMavenArgs(tokens);
          const pomFile = composeScalar(inputs.get('mavenPomFile'), anchors) || '';
          if (pomFile) parsed.file = pomFile;
          const invocation = mavenInvocationRecord(cwd, parsed,
            (base, token) => (token.includes('$') || token.includes('${{') ? null : path.resolve(base, token)));
          if (invocation) recordMavenInvocation(invocation);
        }
      }
      if (/^Gradle@/.test(task)) {
        // The Azure Gradle task (batch 139) is a structured
        // gradle invocation: tasks carries the task names,
        // options the -P/-D/-b arguments, and the inputs'
        // workingDirectory (or the step's) the start
        // directory.
        const inputs = yamlEntries(step.get('inputs'), anchors);
        if (inputs) {
          const inputWd = composeScalar(inputs.get('workingDirectory'), anchors) || '';
          const taskCwd = inputWd ? azureCwd(root, inputWd) : cwd;
          if (taskCwd) {
            const tokens = [
              ...mavenConfigTokens(composeScalar(inputs.get('options'), anchors) || ''),
              ...mavenConfigTokens(composeScalar(inputs.get('tasks'), anchors) || ''),
            ];
            const invocation = gradleInvocationRecord(taskCwd, parseGradleArgs(tokens),
              (base, token) => (token.includes('$') || token.includes('${{') ? null : path.resolve(base, token)));
            if (invocation) recordGradleInvocation(invocation);
          }
        }
      }
      if (/^(?:Bash|PowerShell|CmdLine|PythonScript)@/.test(task)) {
        const inputs = yamlEntries(step.get('inputs'), anchors);
        if (inputs) {
          const inputWd = composeScalar(inputs.get('workingDirectory'), anchors) || '';
          const taskCwd = inputWd ? azureCwd(root, inputWd) : cwd;
          const kind = /^PowerShell@/.test(task) ? 'powershell'
            : /^CmdLine@/.test(task) ? 'batch'
              : /^Bash@/.test(task) ? 'shell'
                : /^PythonScript@/.test(task) ? 'python' : null;
          ciShell(root, taskCwd, composeScalar(inputs.get('script'), anchors) || '', out, kind);
          registerFile(taskCwd, composeScalar(inputs.get('filePath'), anchors) || '');
          registerFile(taskCwd, composeScalar(inputs.get('scriptPath'), anchors) || '');
        }
      }
    }
  }

  // Every `steps:` list inside a job (deployment jobs nest theirs
  // under strategy > runOnce > deploy), without descending into
  // variables/env/inputs, whose values execute nothing.
  function visitJob(node, anchors, dir) {
    const job = yamlEntries(node, anchors);
    if (!job) return;
    if (job.has('template')) {
      visitTemplate(composeScalar(job.get('template'), anchors) || '', dir);
      return;
    }
    const walk = (current) => {
      const resolved = composeResolve(current, anchors);
      if (!resolved) return;
      if (resolved.type === 'list') {
        for (const item of resolved.items) walk(item);
      } else if (resolved.type === 'map') {
        for (const [key, value] of resolved.entries) {
          if (key === 'steps') visitSteps(yamlListItems(value, anchors), anchors, dir);
          else if (!['variables', 'env', 'inputs', 'condition'].includes(key)) walk(value);
        }
      }
    };
    walk(node);
  }

  function visitDoc(doc, anchors, dir) {
    const top = yamlEntries(doc, anchors);
    if (!top) return;
    visitSteps(yamlListItems(top.get('steps'), anchors), anchors, dir);
    for (const job of yamlListItems(top.get('jobs'), anchors)) visitJob(job, anchors, dir);
    for (const stageNode of yamlListItems(top.get('stages'), anchors)) {
      const stage = yamlEntries(stageNode, anchors);
      if (!stage) continue;
      if (stage.has('template')) {
        visitTemplate(composeScalar(stage.get('template'), anchors) || '', dir);
        continue;
      }
      for (const job of yamlListItems(stage.get('jobs'), anchors)) visitJob(job, anchors, dir);
    }
  }

  function visitTemplate(value, dir) {
    if (!value || value.includes('@') || value.includes('$') || value.includes('${{')) return;
    for (const base of [dir, root]) {
      const file = path.resolve(base, value);
      if (seenTemplates.has(file) || !fs.existsSync(file)) continue;
      seenTemplates.add(file);
      const parsed = parseComposeYaml(readText(file));
      visitDoc(parsed.root, parsed.anchors, path.dirname(file));
      return;
    }
  }

  const { root: doc, anchors } = parseComposeYaml(text);
  visitDoc(doc, anchors, root);
  return out;
}

// Bitbucket Pipelines (bitbucket-pipelines.yml, repo root only).
// Pipelines (default / branches / tags / pull-requests / custom)
// hold step items, parallel groups and stages; a step's script
// and after-script lists execute from the clone root. A
// definitions.steps anchor registers only through the alias that
// references it — an unreferenced definition runs nothing. A
// `pipe:` item runs an external pipe image and registers nothing.
function bitbucketPipelinesEntries(root, text) {
  const out = new Set();
  const { root: doc, anchors } = parseComposeYaml(text);
  const top = yamlEntries(doc, anchors);
  if (!top) return out;

  function visitStep(node) {
    const step = yamlEntries(node, anchors);
    if (!step) return;
    for (const key of ['script', 'after-script']) {
      for (const line of yamlScalars(step.get(key), anchors)) {
        ciShell(root, root, line, out);
      }
    }
  }

  function visitItems(items) {
    for (const item of items) {
      const map = yamlEntries(item, anchors);
      if (!map) continue;
      if (map.has('step')) visitStep(map.get('step'));
      else if (map.has('parallel')) {
        const parallel = composeResolve(map.get('parallel'), anchors);
        if (parallel && parallel.type === 'list') visitItems(parallel.items);
        else {
          const group = yamlEntries(map.get('parallel'), anchors);
          if (group) visitItems(yamlListItems(group.get('steps'), anchors));
        }
      } else if (map.has('stage')) {
        const stage = yamlEntries(map.get('stage'), anchors);
        if (stage) visitItems(yamlListItems(stage.get('steps'), anchors));
      }
    }
  }

  const pipelines = yamlEntries(top.get('pipelines'), anchors);
  if (!pipelines) return out;
  for (const [key, value] of pipelines) {
    if (['default', 'branches', 'tags', 'pull-requests', 'custom'].includes(key)) {
      const resolved = composeResolve(value, anchors);
      if (resolved && resolved.type === 'list') visitItems(resolved.items);
      else {
        // branches/tags/custom map names to pipeline item lists.
        const named = yamlEntries(value, anchors);
        if (named) {
          for (const items of named.values()) visitItems(yamlListItems(items, anchors));
        }
      }
    }
  }
  return out;
}

// Travis CI (.travis.yml, repo root only). The lifecycle keys
// execute at the top level and inside jobs/matrix include items;
// a script-provider deploy's script value executes too. env,
// addons, notifications and cache values register nothing.
const TRAVIS_LIFECYCLE_KEYS = [
  'before_install', 'install', 'before_script', 'script',
  'before_cache', 'after_success', 'after_failure', 'after_script',
  'before_deploy', 'after_deploy',
];

function travisEntries(root, text) {
  const out = new Set();
  const { root: doc, anchors } = parseComposeYaml(text);
  const top = yamlEntries(doc, anchors);
  if (!top) return out;

  function lifecycle(entries) {
    for (const key of TRAVIS_LIFECYCLE_KEYS) {
      for (const line of yamlScalars(entries.get(key), anchors)) {
        ciShell(root, root, line, out);
      }
    }
  }

  lifecycle(top);
  for (const section of ['jobs', 'matrix']) {
    const block = yamlEntries(top.get(section), anchors);
    if (!block) continue;
    for (const item of yamlListItems(block.get('include'), anchors)) {
      const job = yamlEntries(item, anchors);
      if (job) lifecycle(job);
    }
  }
  const deploy = composeResolve(top.get('deploy'), anchors);
  const deploys = deploy && deploy.type === 'list' ? deploy.items : [top.get('deploy')];
  for (const node of deploys) {
    const entry = yamlEntries(node, anchors);
    if (entry && composeScalar(entry.get('provider'), anchors) === 'script') {
      for (const line of yamlScalars(entry.get('script'), anchors)) {
        ciShell(root, root, line, out);
      }
    }
  }
  return out;
}

// AppVeyor (appveyor.yml / .appveyor.yml, repo root only). The
// lifecycle keys hold command lists whose items are plain strings
// or cmd/sh/ps maps; a `for:` matrix override can carry its own
// lifecycle keys. environment, services and notifications values
// register nothing.
const APPVEYOR_LIFECYCLE_KEYS = [
  'init', 'install', 'before_build', 'build_script', 'after_build',
  'before_test', 'test_script', 'after_test', 'on_success',
  'on_failure', 'on_finish', 'before_deploy', 'deploy_script',
  'after_deploy',
];

function appveyorEntries(root, text) {
  const out = new Set();
  const { root: doc, anchors } = parseComposeYaml(text);
  const top = yamlEntries(doc, anchors);
  if (!top) return out;

  function lifecycle(entries) {
    for (const key of APPVEYOR_LIFECYCLE_KEYS) {
      const node = composeResolve(entries.get(key), anchors);
      if (!node) continue;
      const items = node.type === 'list' ? node.items : [entries.get(key)];
      for (const item of items) {
        const scalar = composeScalar(item, anchors);
        if (scalar) {
          ciShell(root, root, scalar, out);
          continue;
        }
        const map = yamlEntries(item, anchors);
        if (!map) continue;
        for (const shell of ['cmd', 'sh', 'ps']) {
          const kind = shell === 'cmd' ? 'batch' : shell === 'ps' ? 'powershell' : 'shell';
          ciShell(root, root, composeScalar(map.get(shell), anchors) || '', out, kind);
        }
      }
    }
  }

  lifecycle(top);
  for (const item of yamlListItems(top.get('for'), anchors)) {
    const override = yamlEntries(item, anchors);
    if (override) lifecycle(override);
  }
  return out;
}

// Jenkins / Buildkite / Drone / Woodpecker command entries
// (batch 108): the last unread CI family. Measured first (probe at
// hidden_files/jenkins-buildkite-drone-measure-2026-12-15/, each
// package scanned as its own root): 134 findings, 66 SAFE, 28 of
// them live files — the Jenkins sh/bat/powershell scripts and
// their utils, the Buildkite command/group scripts, the Drone
// pipeline/service scripts (both documents of a multi-pipeline
// file) and the Woodpecker map-form and directory-form scripts.
// A --fix would delete live CI scripts. The walk did not even
// descend into .buildkite / .woodpecker.
//
// Jenkins (Jenkinsfile / Jenkinsfile.*, anywhere — a job's script
// path can point at any of them; commands resolve from the scan
// root, the workspace a checkout puts them in, not from the
// Jenkinsfile's directory): a Groovy token scan, so a filename in
// an echo step, an environment value, a variable assignment or a
// comment registers nothing. Only the shell steps execute —
// sh / bat / powershell / pwsh, as a bare string, a parenthesised
// string or a script: named argument, single, double or triple
// quoted — and dir('sub') { ... } / ws('sub') { ... } move the
// working directory for the steps inside the block (nested dirs
// compose; an absolute or interpolated dir is skipped, not
// guessed, and a bare `node sub-tool.js` inside dir('sub') keeps
// the sub copy, never the same-named root file). A command built
// from a variable (sh cmd) has no static value and registers
// nothing. Recorded limits: slashy Groovy strings, a shared
// library's vars/ steps and load-ed Groovy files are not read.
//
// Buildkite (.buildkite/pipeline.yml|yaml|json, repo root only —
// the default upload path): steps' command / commands values
// (scalar, block or list), group steps nested inside; label, env
// and plugin settings register nothing, wait/block/trigger steps
// run no local command. A dynamically uploaded pipeline file
// other than pipeline.* is not read — the upload command names
// it, and only its generator script registers through the shell
// scan.
//
// Drone (.drone.yml|yaml, repo root only) and Woodpecker
// (.woodpecker.yml|yaml or .woodpecker/*.yml|yaml, repo root
// only): each YAML document is a pipeline; Drone documents count
// only with kind: pipeline (a kind: secret document's data runs
// nothing), Woodpecker has no kind header. Steps (a list, or
// Woodpecker's older map form) and services run their commands /
// command lists from the clone root; settings and environment
// values register nothing.
function jenkinsTokens(text) {
  const tokens = [];
  const src = String(text || '');
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? src.length : end + 2;
    } else if (ch === "'" || ch === '"') {
      const triple = src.startsWith(ch.repeat(3), i);
      const quote = triple ? ch.repeat(3) : ch;
      let j = i + quote.length;
      let value = '';
      let interpolation = 0;
      while (j < src.length) {
        if (interpolation > 0) {
          if (src[j] === '{') interpolation++;
          else if (src[j] === '}') interpolation--;
          value += src[j];
          j++;
          continue;
        }
        if (src[j] === '\\' && j + 1 < src.length) {
          const next = src[j + 1];
          value += next === 'n' ? '\n' : next === 't' ? '\t' : next;
          j += 2;
          continue;
        }
        if (ch === '"' && src[j] === '$' && src[j + 1] === '{') {
          interpolation = 1;
          value += '${';
          j += 2;
          continue;
        }
        if (src.startsWith(quote, j)) break;
        if (!triple && src[j] === '\n') break;
        value += src[j];
        j++;
      }
      tokens.push({ type: 'string', value });
      i = j + quote.length;
    } else if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j++;
      tokens.push({ type: 'ident', value: src.slice(i, j) });
      i = j;
    } else if ('{}():,.'.includes(ch)) {
      tokens.push({ type: ch, value: ch });
      i++;
    } else {
      i++;
    }
  }
  return tokens;
}

function jenkinsEntries(root, text) {
  const out = new Set();
  const tokens = jenkinsTokens(text);
  // Stack of { depth, cwd }: a dir/ws block's cwd applies while
  // the brace depth is at or below the depth its block opened at.
  const dirStack = [];
  let depth = 0;
  const cwd = () => (dirStack.length ? dirStack[dirStack.length - 1].cwd : root);

  // The string argument of a step call starting after the step
  // name: a bare string, a parenthesised string, or a script:
  // (dir/ws: path:) named argument in either form. Returns
  // { value, next } with next past the argument list, or null
  // when the argument is not a static string.
  function stepArgument(start, namedKey) {
    let i = start;
    const parenthesised = tokens[i] && tokens[i].type === '(';
    if (parenthesised) i++;
    let value = null;
    let parenDepth = parenthesised ? 1 : 0;
    for (; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.type === '(') parenDepth++;
      else if (token.type === ')') {
        parenDepth--;
        if (parenDepth <= 0) { i++; break; }
      } else if ((token.type === '{' || token.type === '}') && parenDepth === 0) break;
      else if (token.type === 'string' && value === null
        && (i === start || (parenthesised && i === start + 1))) {
        value = token.value;
      } else if (token.type === 'ident' && token.value === namedKey
        && tokens[i + 1] && tokens[i + 1].type === ':'
        && tokens[i + 2] && tokens[i + 2].type === 'string') {
        value = tokens[i + 2].value;
      }
      if (!parenthesised && token.type === 'ident' && i > start
        && !(tokens[i + 1] && tokens[i + 1].type === ':')) break;
    }
    return value === null ? null : { value, next: i };
  }

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type === '{') { depth++; continue; }
    if (token.type === '}') {
      depth--;
      while (dirStack.length && dirStack[dirStack.length - 1].depth > depth) {
        dirStack.pop();
      }
      continue;
    }
    if (token.type !== 'ident') continue;
    // A method call on an object (foo.sh) is not the pipeline step.
    if (i > 0 && tokens[i - 1].type === '.') continue;
    if (token.value === 'dir' || token.value === 'ws') {
      const arg = stepArgument(i + 1, 'path');
      // Only a dir/ws with a closure block moves the directory.
      let j = arg ? arg.next : i + 1;
      if (tokens[j] && tokens[j].type === '{') {
        let nextCwd = null;
        const base = cwd();
        if (arg && base) {
          if (!arg.value) nextCwd = root;
          else if (!arg.value.includes('$') && !path.isAbsolute(arg.value)) {
            nextCwd = path.resolve(base, arg.value);
          }
        }
        depth++;
        dirStack.push({ depth, cwd: nextCwd });
        i = j;
      }
      continue;
    }
    if (['sh', 'bat', 'powershell', 'pwsh'].includes(token.value)) {
      const arg = stepArgument(i + 1, 'script');
      if (arg && cwd()) {
        const kind = token.value === 'sh' ? 'shell'
          : token.value === 'bat' ? 'batch' : 'powershell';
        shellScriptEntries(root, cwd(), arg.value, out, null, null,
          { depth: 0, seen: new Set(), scriptDir: null, kind });
        i = arg.next - 1;
      }
    }
  }
  return out;
}

function buildkiteEntries(root, text, fileName) {
  const out = new Set();
  function visitSteps(steps) {
    if (!Array.isArray(steps)) return;
    for (const step of steps) {
      if (!step || typeof step !== 'object') continue;
      for (const key of ['command', 'commands']) {
        const value = step[key];
        const commands = Array.isArray(value) ? value : [value];
        for (const command of commands) {
          if (typeof command === 'string') ciShell(root, root, command, out);
        }
      }
      visitSteps(step.steps);
    }
  }
  if (/\.json$/i.test(fileName || '')) {
    let doc = null;
    try { doc = JSON.parse(String(text || '')); } catch (_) { doc = null; }
    if (doc) visitSteps(doc.steps);
    return out;
  }
  const { root: doc, anchors } = parseComposeYaml(text);
  const top = yamlEntries(doc, anchors);
  if (!top) return out;
  function visitYamlSteps(items) {
    for (const item of items) {
      const step = yamlEntries(item, anchors);
      if (!step) continue;
      for (const key of ['command', 'commands']) {
        for (const command of yamlScalars(step.get(key), anchors)) {
          ciShell(root, root, command, out);
        }
      }
      visitYamlSteps(yamlListItems(step.get('steps'), anchors));
    }
  }
  visitYamlSteps(yamlListItems(top.get('steps'), anchors));
  return out;
}

function droneEntries(root, text, requireKind) {
  const out = new Set();
  const documents = String(text || '').split(/^---[ \t]*$/m);
  for (const document of documents) {
    if (!document.trim()) continue;
    const { root: doc, anchors } = parseComposeYaml(document);
    const top = yamlEntries(doc, anchors);
    if (!top) continue;
    if (requireKind
      && composeScalar(top.get('kind'), anchors) !== 'pipeline') continue;
    function visitStep(node) {
      const step = yamlEntries(node, anchors);
      if (!step) return;
      for (const key of ['commands', 'command']) {
        for (const command of yamlScalars(step.get(key), anchors)) {
          ciShell(root, root, command, out);
        }
      }
    }
    for (const section of ['steps', 'services']) {
      const resolved = composeResolve(top.get(section), anchors);
      if (!resolved) continue;
      if (resolved.type === 'list') {
        for (const item of resolved.items) visitStep(item);
      } else if (resolved.type === 'map') {
        // Woodpecker's older map form: step names as keys.
        const named = yamlEntries(top.get(section), anchors);
        if (named) for (const item of named.values()) visitStep(item);
      }
    }
  }
  return out;
}

// Function-handler config entries (batch 107): a deployed
// function's handler file is loaded by the platform by name, never
// imported — Serverless Framework `functions.<name>.handler`, AWS
// SAM `CodeUri` + `Handler`, Azure Functions `function.json`
// `scriptFile`, and the Firebase functions source entry. Measured
// first (probe at hidden_files/serverless-measure-2026-12-15/):
// 31 findings, 19 SAFE — the Serverless JS handlers and the util
// only one imports, the SAM handler and its util, the SAM Globals
// JS handler, the Firebase predeploy root script and serverless.ts
// itself graded file SAFE; Python handlers and the Azure scriptFile
// only reached REVIEW through the string-mention net. A --fix
// would delete a deployed function.
//
// A handler value is `<module>.<export>`: the module part is a
// slash path for Node (`src/hello.handler` -> src/hello.js) and a
// dotted path for Python (`src.pyfunc.run` -> src/pyfunc.py), so
// resolution tries every dot split against the filesystem, literal
// prefix before dotted prefix, and only an existing code file
// registers — a handler naming a missing file, an image function,
// a Java `com.example.Handler::method`, an environment/custom/
// commented value or a variable with no static value registers
// nothing. The runtime (function-level, else provider/Globals)
// only orders the extension candidates when both a .js and a .py
// file could match.
function handlerExtsForRuntime(runtime) {
  const r = String(runtime || '').toLowerCase();
  const js = ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.jsx', '.tsx'];
  if (r.startsWith('python')) return ['.py', ...js];
  if (r.startsWith('nodejs') || r.startsWith('node')) return [...js, '.py'];
  return [...js, '.py'];
}

function resolveHandlerFile(baseDir, handler, runtime) {
  const value = String(handler || '').trim();
  if (!value || /[\s${}!]/.test(value) || value.includes('::')
    || value.includes('://') || path.isAbsolute(value)) return null;
  const exts = handlerExtsForRuntime(runtime);
  const candidates = [];
  // The export is the last segment; earlier dots may belong to a
  // dotted Python module path or a dotted filename, so try the
  // rightmost split first and walk left.
  for (let i = value.lastIndexOf('.'); i > 0; i = value.lastIndexOf('.', i - 1)) {
    const prefix = value.slice(0, i);
    if (!prefix || prefix.endsWith('/') || prefix.endsWith('.')) continue;
    candidates.push(prefix);
    const dotted = prefix.replace(/\./g, '/');
    if (dotted !== prefix) candidates.push(dotted);
  }
  for (const prefix of candidates) {
    const direct = path.resolve(baseDir, prefix);
    if (isCodeFile(direct) && fs.existsSync(direct)
      && fs.statSync(direct).isFile()) return direct;
    for (const ext of exts) {
      const file = direct + ext;
      if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
    }
    // A package directory: `pkg.handler` where pkg/__init__.py or
    // pkg/index.js carries the export.
    for (const name of ['index', '__init__']) {
      for (const ext of exts) {
        const file = path.join(direct, name + ext);
        if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
      }
    }
  }
  return null;
}

// YAML node -> plain JS value (maps, lists, scalars, aliases and
// merge keys), for the config readers that walk a whole document
// instead of picking command fields out of it.
function yamlNodeToJs(node, anchors, depth) {
  if (!node || (depth || 0) > 24) return null;
  const resolved = composeResolve(node, anchors);
  if (!resolved) return null;
  if (resolved.type === 'scalar') return resolved.value;
  if (resolved.type === 'list') {
    return resolved.items.map((item) => yamlNodeToJs(item, anchors, (depth || 0) + 1));
  }
  if (resolved.type === 'map') {
    const out = {};
    const entries = yamlEntries(resolved, anchors);
    if (!entries) return out;
    for (const [key, value] of entries) {
      out[key] = yamlNodeToJs(value, anchors, (depth || 0) + 1);
    }
    return out;
  }
  return null;
}

function configValueAtPath(root, dottedPath) {
  let current = root;
  for (const part of String(dottedPath || '').split('.')) {
    if (!part) continue;
    if (!current || typeof current !== 'object' || !(part in current)) return undefined;
    current = current[part];
  }
  return current;
}

// The static values a Serverless Framework variable expression may
// take, or [] when it has none: a literal, `${self:custom.x}` (a
// lookup in the same config), `${file(./path.yml):key}` (a lookup
// in a local YAML/JSON file — the documented way to split a large
// config), and `${env:NAME, 'default'}` / `${opt:name, 'default'}`
// (the fallback is a value the deploy may use, so it registers;
// without a fallback the value is unknowable and registers
// nothing). A variable may also stand for a whole object (the
// `functions: ${file(./functions.yml)}` shape), so callers get the
// raw values back, not only strings.
function serverlessVariableValues(dir, value, root, depth) {
  if (typeof value !== 'string') return value == null ? [] : [value];
  const text = value.trim();
  const m = text.match(/^\$\{([\s\S]*)\}$/);
  if (!m) return text ? [text] : [];
  if ((depth || 0) > 6) return [];
  const inner = m[1].trim();
  const self = inner.match(/^self:([\w.-]+)$/);
  if (self) {
    const found = configValueAtPath(root, self[1]);
    return found === undefined
      ? [] : serverlessVariableValues(dir, found, root, (depth || 0) + 1);
  }
  const file = inner.match(/^file\(([^)]+)\)(?::([\w.-]+))?$/);
  if (file) {
    const rel = stripYamlScalar(file[1].trim());
    if (!rel || rel.includes('$') || path.isAbsolute(rel)) return [];
    const target = path.resolve(dir, rel);
    let loaded;
    try {
      const raw = fs.readFileSync(target, 'utf8');
      if (/\.json$/i.test(target)) loaded = JSON.parse(raw);
      else if (/\.ya?ml$/i.test(target)) {
        const parsed = parseComposeYaml(raw);
        loaded = yamlNodeToJs(parsed.root, parsed.anchors);
      } else return [];
    } catch (_) { return []; }
    const found = file[2] ? configValueAtPath(loaded, file[2]) : loaded;
    return found === undefined
      ? [] : serverlessVariableValues(dir, found, root, (depth || 0) + 1);
  }
  const fallback = inner.match(/^(?:env|opt|sls):[^,]+,\s*(.+)$/);
  if (fallback) {
    const literal = stripYamlScalar(fallback[1].trim());
    return literal && !literal.includes('${') ? [literal] : [];
  }
  return [];
}

// Serverless Framework handlers from a serverless.yml/.yaml/.json
// document: `functions.<name>.handler`, with the function runtime
// falling back to `provider.runtime`. Only the functions block is
// read — a handler-shaped string under custom:, provider
// environment or a comment names no deployed function. The
// functions block itself, or one function, may be a variable
// standing for an object in another file.
function serverlessDocumentHandlers(dir, root) {
  const out = [];
  if (!root || typeof root !== 'object') return out;
  const provider = root.provider && typeof root.provider === 'object'
    ? root.provider : {};
  const providerRuntime = typeof provider.runtime === 'string'
    ? provider.runtime : '';
  const functionMaps = serverlessVariableValues(dir, root.functions, root)
    .filter((value) => value && typeof value === 'object' && !Array.isArray(value));
  for (const functions of functionMaps) {
    for (const [name, rawFn] of Object.entries(functions)) {
      const fnValues = serverlessVariableValues(dir, rawFn, root)
        .filter((value) => value && typeof value === 'object' && !Array.isArray(value));
      for (const fn of fnValues) {
        if (typeof fn.handler !== 'string') continue;
        const runtime = typeof fn.runtime === 'string' && fn.runtime
          ? fn.runtime : providerRuntime;
        for (const handler of serverlessVariableValues(dir, fn.handler, root)) {
          if (typeof handler === 'string' && handler) {
            out.push({ handler, runtime, name });
          }
        }
      }
    }
  }
  return out;
}

// Serverless Framework handlers from a serverless.ts/.js/.mjs/.cjs
// config-as-code: the exported config object's `functions` block,
// each function's `handler` string (literal, same-file constant,
// concatenation, ternary — the vercelCommandValues shapes). A
// handler key under custom: or anywhere outside the exported
// functions block registers nothing, and a file that declares no
// function handler at all (the SvelteKit adapter serverless.js
// templates) is not a Serverless config for this reader.
function serverlessCodeHandlers(text) {
  const out = [];
  const clean = blankComments(String(text || ''));
  const constants = new Map();
  for (const m of clean.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)\s*;/g)) {
    const value = jsStringLiteralValue(m[2], constants);
    if (value != null) constants.set(m[1], value);
  }
  let span = null;
  const named = clean.match(/\bexport\s+default\s+([A-Za-z_$][\w$]*)\s*;/);
  if (named) {
    const decl = clean.match(new RegExp(
      `\\b(?:const|let|var)\\s+${named[1]}\\s*(?::[^=]+)?=\\s*\\{`));
    if (decl) {
      const open = decl.index + decl[0].length - 1;
      const close = matchingBrace(clean, open);
      if (close >= 0) span = { start: open, end: close };
    }
  }
  if (!span) {
    const def = clean.match(/\bexport\s+default\s*\{/)
      || clean.match(/\bmodule\.exports\s*=\s*\{/);
    if (def) {
      const open = def.index + def[0].length - 1;
      const close = matchingBrace(clean, open);
      if (close >= 0) span = { start: open, end: close };
    }
  }
  if (!span) return out;
  const body = clean.slice(span.start, span.end + 1);
  let runtime = '';
  const provider = objectSpanForKey(body, 'provider', 0);
  if (provider) {
    const inner = body.slice(provider.start, provider.end + 1);
    for (const expr of configKeyExpressions(inner, 'runtime', 1)) {
      const values = vercelCommandValues(expr, constants);
      if (values.length) { runtime = values[0]; break; }
    }
  }
  const functions = objectSpanForKey(body, 'functions', 0);
  if (!functions) return out;
  const inner = body.slice(functions.start, functions.end + 1);
  for (const expr of configKeyExpressions(inner, 'handler', 2)) {
    for (const handler of vercelCommandValues(expr, constants)) {
      if (handler) out.push({ handler, runtime, name: '' });
    }
  }
  return out;
}

function serverlessHandlerValues(dir, text, fileName) {
  if (/\.ya?ml$/i.test(fileName)) {
    const parsed = parseComposeYaml(text);
    return serverlessDocumentHandlers(dir, yamlNodeToJs(parsed.root, parsed.anchors));
  }
  if (/\.json$/i.test(fileName)) {
    let root = null;
    try { root = JSON.parse(text); } catch (_) { return []; }
    return serverlessDocumentHandlers(dir, root);
  }
  return serverlessCodeHandlers(text);
}

// AWS SAM handlers from a template.yaml/.yml/.json: only a
// template carrying the SAM Transform counts (a plain
// CloudFormation Lambda with an inline ZipFile handler names no
// local file, and the same-named local file must stay SAFE). Each
// AWS::Serverless::Function resolves its Handler inside its
// CodeUri directory, with Globals.Function supplying the defaults
// a function does not set. A CodeUri that is a local code file
// registers itself; an S3/HTTP/variable CodeUri registers nothing.
// Metadata BuildProperties EntryPoints (the esbuild builder's
// entry list, relative to CodeUri) register the same way.
function samHandlerEntries(dir, text, fileName) {
  const out = [];
  let root = null;
  if (/\.json$/i.test(fileName)) {
    try { root = JSON.parse(text); } catch (_) { return out; }
  } else {
    const parsed = parseComposeYaml(text);
    root = yamlNodeToJs(parsed.root, parsed.anchors);
  }
  if (!root || typeof root !== 'object') return out;
  const transforms = Array.isArray(root.Transform)
    ? root.Transform : [root.Transform];
  if (!transforms.includes('AWS::Serverless-2016-10-31')) return out;
  const globals = root.Globals && typeof root.Globals === 'object'
    && root.Globals.Function && typeof root.Globals.Function === 'object'
    ? root.Globals.Function : {};
  const resources = root.Resources && typeof root.Resources === 'object'
    ? root.Resources : {};
  for (const [name, resource] of Object.entries(resources)) {
    if (!resource || typeof resource !== 'object'
      || resource.Type !== 'AWS::Serverless::Function') continue;
    const props = resource.Properties && typeof resource.Properties === 'object'
      ? resource.Properties : {};
    const codeUri = typeof props.CodeUri === 'string' && props.CodeUri
      ? props.CodeUri
      : (typeof globals.CodeUri === 'string' ? globals.CodeUri : '');
    if (!codeUri || codeUri.includes('$') || codeUri.includes('://')
      || codeUri.startsWith('!') || path.isAbsolute(codeUri)) continue;
    const codeDir = path.resolve(dir, codeUri);
    let codeStat = null;
    try { codeStat = fs.statSync(codeDir); } catch (_) { continue; }
    if (codeStat.isFile()) {
      if (isCodeFile(codeDir)) {
        out.push({ file: codeDir, name, handler: codeUri });
      }
      continue;
    }
    if (!codeStat.isDirectory()) continue;
    const handler = typeof props.Handler === 'string' && props.Handler
      ? props.Handler
      : (typeof globals.Handler === 'string' ? globals.Handler : '');
    const runtime = typeof props.Runtime === 'string' && props.Runtime
      ? props.Runtime
      : (typeof globals.Runtime === 'string' ? globals.Runtime : '');
    if (handler && !handler.startsWith('!')) {
      const file = resolveHandlerFile(codeDir, handler, runtime);
      if (file) out.push({ file, name, handler });
    }
    const metadata = resource.Metadata && typeof resource.Metadata === 'object'
      ? resource.Metadata : {};
    const buildProps = metadata.BuildProperties
      && typeof metadata.BuildProperties === 'object'
      ? metadata.BuildProperties : {};
    const entryPoints = Array.isArray(buildProps.EntryPoints)
      ? buildProps.EntryPoints : [];
    for (const entryPoint of entryPoints) {
      if (typeof entryPoint !== 'string' || !entryPoint
        || entryPoint.includes('$') || path.isAbsolute(entryPoint)) continue;
      const file = path.resolve(codeDir, entryPoint);
      if (isCodeFile(file) && fs.existsSync(file)
        && fs.statSync(file).isFile()) {
        out.push({ file, name, handler: entryPoint });
      }
    }
  }
  // A bundled function's handler file is also its EntryPoint;
  // register it once.
  const seen = new Set();
  return out.filter((entry) => {
    if (seen.has(entry.file)) return false;
    seen.add(entry.file);
    return true;
  });
}

// Azure Functions (v3 model) handler from a function.json: the
// scriptFile property names the file the runtime loads, relative
// to the function directory. A bindings array is required — it is
// what makes the file a function definition rather than some
// other tool's function.json — and without scriptFile the default
// index.js / __init__.py beside it is already an entry by name.
function azureFunctionEntries(dir, text) {
  const out = [];
  let config = null;
  try { config = JSON.parse(text); } catch (_) { return out; }
  if (!config || typeof config !== 'object'
    || !Array.isArray(config.bindings)) return out;
  if (typeof config.scriptFile !== 'string' || !config.scriptFile
    || path.isAbsolute(config.scriptFile)) return out;
  const file = path.resolve(dir, config.scriptFile);
  if (isCodeFile(file) && fs.existsSync(file)
    && fs.statSync(file).isFile()) {
    out.push({ file, handler: config.scriptFile });
  }
  return out;
}

// Firebase predeploy commands + functions source entries from a
// firebase.json. A predeploy array (functions, hosting, firestore,
// storage — object or array form) runs locally before upload, so
// the files it executes are entries through the shared shell scan;
// $RESOURCE_DIR in a functions predeploy is the codebase source
// directory. The functions source directory's entry file (its
// package.json main, else index.js/.ts/.mjs or main.py) is loaded
// by the runtime by name — registered as an exact-file entry so
// its exported functions grade with the file, including the
// TypeScript shape whose main points at compiled output that is
// not in the checkout.
function firebaseConfigEntries(dir, text) {
  const commands = [];
  const entries = [];
  let config = null;
  try { config = JSON.parse(text); } catch (_) { return { commands, entries }; }
  if (!config || typeof config !== 'object') return { commands, entries };
  const blocks = [];
  for (const key of ['functions', 'hosting', 'firestore', 'storage']) {
    const value = config[key];
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === 'object') blocks.push({ key, block: item });
      }
    } else if (value && typeof value === 'object') {
      blocks.push({ key, block: value });
    }
  }
  for (const { key, block } of blocks) {
    const source = typeof block.source === 'string' && block.source
      ? block.source : '';
    if (Array.isArray(block.predeploy)) {
      for (const command of block.predeploy) {
        if (typeof command !== 'string' || !command) continue;
        commands.push({
          command: source
            ? command.replace(/\$RESOURCE_DIR\b/g, source)
            : command,
          source: `firebase.json ${key} predeploy`,
        });
      }
    }
    if (key !== 'functions' || !source || source.includes('$')
      || path.isAbsolute(source)) continue;
    const sourceDir = path.resolve(dir, source);
    const candidates = [];
    const manifest = readJson(path.join(sourceDir, 'package.json'));
    const main = manifest && typeof manifest.main === 'string' ? manifest.main : '';
    // A main inside a compiled-output directory (lib/, dist/,
    // build/) names build output; the TypeScript source it was
    // compiled from is the file a --fix must not delete.
    if (/^(?:\.\/)?(?:lib|dist|build)\//.test(main)) {
      candidates.push(path.join(sourceDir, 'src', 'index.ts'));
      candidates.push(path.join(sourceDir, 'src', 'index.js'));
    }
    if (main) candidates.push(path.resolve(sourceDir, main));
    for (const name of ['index.js', 'index.ts', 'index.mjs', 'main.py']) {
      candidates.push(path.join(sourceDir, name));
    }
    // The TypeScript source entry beside a compiled main:
    // src/index.ts is what the predeploy build compiles.
    candidates.push(path.join(sourceDir, 'src', 'index.ts'));
    candidates.push(path.join(sourceDir, 'src', 'index.js'));
    for (const file of candidates) {
      if (isCodeFile(file) && fs.existsSync(file)
        && fs.statSync(file).isFile()) {
        entries.push({ file, source });
        break;
      }
    }
  }
  return { commands, entries };
}


// Terraform Lambda handler entries (batch 109): an
// aws_lambda_function's handler file is zipped and loaded by AWS
// by name, never imported — the zip comes from a data
// "archive_file" (source_file / source_dir, linked by
// filename = data.archive_file.<name>.output_path), from a
// literal filename beside the .tf files, or from a lambda module's
// source_path. Measured first (probe at
// hidden_files/terraform-cdk-measure-2026-12-15/, each package
// scanned as its own root): 21 findings, 16 SAFE — the archive
// hello handler and its util, the module worker, the beside-the-.tf
// handler, the var-default handler and the .tf.json handler graded
// file SAFE; the Python archive handler only reached REVIEW
// through the string-mention net. A --fix would delete a deployed
// function.
//
// A Terraform directory is read as one unit (main.tf,
// variables.tf and lambda.tf split the blocks in real repos):
// variable defaults and locals resolve handler / filename /
// source values, ${path.module} and ${path.root} resolve to the
// directory, and any other interpolation or reference registers
// nothing. A handler named only in a comment, an environment
// variable, an unreferenced local or another resource type keeps
// nothing; an image/S3 function (no local filename) keeps
// nothing either — its code is not in the checkout.
function hclBlankComments(text) {
  const out = String(text || '').split('');
  const blank = (from, to) => {
    for (let k = from; k < to && k < out.length; k++) {
      if (out[k] !== '\n') out[k] = ' ';
    }
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\') i++;
        i++;
      }
      i++;
    } else if (c === '#' || (c === '/' && text[i + 1] === '/')) {
      const start = i;
      while (i < text.length && text[i] !== '\n') i++;
      blank(start, i);
    } else if (c === '/' && text[i + 1] === '*') {
      const start = i;
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i = Math.min(i + 2, text.length);
      blank(start, i);
    } else if (c === '<' && text[i + 1] === '<') {
      // Heredoc: <<[-]MARKER ... MARKER — the body is a string
      // value (often a policy or user-data script), never blocks.
      const m = text.slice(i).match(/^<<-?\s*"?([A-Za-z_][\w]*)"?[ \t]*\r?\n/);
      if (!m) { i++; continue; }
      const start = i;
      i += m[0].length;
      const marker = m[1];
      while (i < text.length) {
        const lineEnd = text.indexOf('\n', i);
        const line = text.slice(i, lineEnd < 0 ? text.length : lineEnd);
        i = lineEnd < 0 ? text.length : lineEnd + 1;
        if (line.trim() === marker) break;
      }
      blank(start, i);
    } else {
      i++;
    }
  }
  return out.join('');
}

// Index of the delimiter matching the one at `open`, skipping
// string literals. Returns -1 when it never balances.
function matchingDelimiter(text, open, openCh, closeCh) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      i++;
      while (i < text.length && text[i] !== q) {
        if (text[i] === '\\') i++;
        i++;
      }
    } else if (c === openCh) {
      depth++;
    } else if (c === closeCh) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// Top-level HCL blocks: [{ type, labels, body }] for
// `resource "aws_lambda_function" "hello" { ... }` and friends.
// Only depth-0 blocks are returned; nested blocks stay in the
// body for hclAttributes to skip.
function hclBlocks(text) {
  const clean = hclBlankComments(text);
  const blocks = [];
  let i = 0;
  while (i < clean.length) {
    const m = clean.slice(i).match(/^([A-Za-z_][\w-]*)/);
    if (!m) { i++; continue; }
    const type = m[1];
    let j = i + m[0].length;
    const labels = [];
    for (;;) {
      const rest = clean.slice(j);
      const label = rest.match(/^\s+"([^"]*)"/);
      if (!label) break;
      labels.push(label[1]);
      j += label[0].length;
    }
    const open = clean.slice(j).match(/^\s*\{/);
    if (!open) { i = j; continue; }
    const brace = j + open[0].length - 1;
    const close = matchingDelimiter(clean, brace, '{', '}');
    if (close < 0) break;
    blocks.push({ type, labels, body: clean.slice(brace + 1, close) });
    i = close + 1;
  }
  return blocks;
}

// Top-level attributes of an HCL block body: name -> raw value
// text. Nested blocks (environment { ... }) and their attributes
// are skipped, so an environment variable named HANDLER is never
// read as the function's handler.
function hclAttributes(body) {
  const attrs = {};
  let i = 0;
  while (i < body.length) {
    const m = body.slice(i).match(/^\s*([A-Za-z_][\w-]*)/);
    if (!m) { i++; continue; }
    const name = m[1];
    let j = i + m[0].length;
    // A label or a brace next means a nested block: skip it whole.
    const label = body.slice(j).match(/^\s+"[^"]*"/);
    if (label) j += label[0].length;
    const brace = body.slice(j).match(/^\s*\{/);
    if (brace) {
      const open = j + brace[0].length - 1;
      const close = matchingDelimiter(body, open, '{', '}');
      i = close < 0 ? body.length : close + 1;
      continue;
    }
    const eq = body.slice(j).match(/^\s*=(?!=)\s*/);
    if (!eq) { i = j; continue; }
    j += eq[0].length;
    const start = j;
    let depth = 0;
    while (j < body.length) {
      const c = body[j];
      if (c === '"') {
        j++;
        while (j < body.length && body[j] !== '"') {
          if (body[j] === '\\') j++;
          j++;
        }
      } else if (c === '{' || c === '[' || c === '(') {
        depth++;
      } else if (c === '}' || c === ']' || c === ')') {
        if (depth === 0) break;
        depth--;
      } else if (c === '\n' && depth === 0) {
        break;
      }
      j++;
    }
    attrs[name] = body.slice(start, j).trim();
    i = j;
  }
  return attrs;
}

// The static string an HCL value expression names, or null:
// a quoted string (${path.module} / ${path.root} resolve to the
// Terraform directory, ${var.x} / ${local.x} to their defaults —
// any other interpolation is unknowable), or a bare var.x /
// local.x reference. Lists and maps return null here; callers
// that accept them use hclListValues.
function hclStringValue(raw, vars, locals, depth) {
  if (typeof raw !== 'string' || (depth || 0) > 6) return null;
  const text = raw.trim();
  const ref = text.match(/^(var|local)\.([A-Za-z_][\w-]*)$/);
  if (ref) {
    const table = ref[1] === 'var' ? vars : locals;
    return table && ref[2] in table
      ? hclStringValue(table[ref[2]], vars, locals, (depth || 0) + 1)
      : null;
  }
  const quoted = text.match(/^"((?:\\.|[^"\\])*)"$/);
  if (!quoted) return null;
  let ok = true;
  const value = quoted[1].replace(/\$\{([^}]*)\}/g, (whole, inner) => {
    const expr = inner.trim();
    if (expr === 'path.module' || expr === 'path.root') return '.';
    const innerRef = expr.match(/^(var|local)\.([A-Za-z_][\w-]*)$/);
    if (innerRef) {
      const table = innerRef[1] === 'var' ? vars : locals;
      const resolved = table && innerRef[2] in table
        ? hclStringValue(table[innerRef[2]], vars, locals, (depth || 0) + 1)
        : null;
      if (resolved != null) return resolved;
    }
    ok = false;
    return whole;
  });
  return ok ? value : null;
}

// The static strings an HCL list value names: ["a", "b"] or a
// list of objects carrying a path ("source_path" in the lambda
// module accepts both). A bare string is a one-item list.
function hclListValues(raw, vars, locals) {
  if (typeof raw !== 'string') return [];
  const text = raw.trim();
  if (!text.startsWith('[')) {
    const single = hclStringValue(text, vars, locals);
    return single == null ? [] : [single];
  }
  const out = [];
  let depth = 0;
  let start = -1;
  const items = [];
  for (let i = 1; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\') i++;
        i++;
      }
    } else if (c === '{' || c === '[' || c === '(') {
      if (depth === 0) start = i;
      depth++;
    } else if (c === '}' || c === ']' || c === ')') {
      depth--;
      if (depth === 0 && start >= 0) {
        items.push(text.slice(start, i + 1));
        start = -1;
      } else if (depth < 0) {
        break;
      }
    } else if (c === ',' && depth === 0) {
      // Bare items are collected by the string scan below.
    }
  }
  if (items.length) {
    for (const item of items) {
      const attrs = hclAttributes(item.startsWith('{') ? item.slice(1, -1) : item);
      const value = hclStringValue(attrs.path, vars, locals);
      if (value != null) out.push(value);
    }
    return out;
  }
  for (const m of text.matchAll(/"((?:\\.|[^"\\])*)"/g)) {
    const value = hclStringValue(`"${m[1]}"`, vars, locals);
    if (value != null) out.push(value);
  }
  return out;
}

function terraformHandlerEntries(dir) {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return out; }
  const vars = {};
  const locals = {};
  const archives = new Map(); // name -> { sourceFile, sourceDir }
  const lambdas = []; // { name, attrs, json }
  const modules = [];
  const readAttrs = (attrs) => attrs;
  for (const name of names.sort()) {
    const file = path.join(dir, name);
    let stat = null;
    try { stat = fs.statSync(file); } catch (_) { continue; }
    if (!stat.isFile()) continue;
    if (/\.tf$/.test(name)) {
      let text = '';
      try { text = fs.readFileSync(file, 'utf8'); } catch (_) { continue; }
      for (const block of hclBlocks(text)) {
        const attrs = hclAttributes(block.body);
        if (block.type === 'variable' && block.labels[0]
          && typeof attrs.default === 'string') {
          vars[block.labels[0]] = attrs.default;
        } else if (block.type === 'locals') {
          Object.assign(locals, attrs);
        } else if (block.type === 'data' && block.labels[0] === 'archive_file'
          && block.labels[1]) {
          archives.set(block.labels[1], { attrs });
        } else if (block.type === 'resource'
          && block.labels[0] === 'aws_lambda_function') {
          lambdas.push({ name: block.labels[1] || '', attrs, source: name });
        } else if (block.type === 'module' && block.labels[0]) {
          modules.push({ name: block.labels[0], attrs, source: name });
        }
      }
    } else if (/\.tf\.json$/.test(name)) {
      let root = null;
      try { root = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { continue; }
      if (!root || typeof root !== 'object') continue;
      const jsonAttrs = (obj) => {
        const attrs = {};
        if (!obj || typeof obj !== 'object') return attrs;
        for (const [key, value] of Object.entries(obj)) {
          if (typeof value === 'string') attrs[key] = `"${value}"`;
          else if (Array.isArray(value)) {
            attrs[key] = `[${value.map((v) => (typeof v === 'string'
              ? `"${v}"`
              : (v && typeof v === 'object' && typeof v.path === 'string'
                ? `{ path = "${v.path}" }` : '""'))).join(', ')}]`;
          }
        }
        return attrs;
      };
      for (const [varName, def] of Object.entries(root.variable || {})) {
        if (def && typeof def.default === 'string') {
          vars[varName] = `"${def.default}"`;
        }
      }
      for (const [localName, value] of Object.entries(root.locals || {})) {
        if (typeof value === 'string') locals[localName] = `"${value}"`;
      }
      const dataArchives = (root.data && root.data.archive_file) || {};
      for (const [archiveName, def] of Object.entries(dataArchives)) {
        archives.set(archiveName, { attrs: jsonAttrs(def) });
      }
      const resources = (root.resource && root.resource.aws_lambda_function) || {};
      for (const [lambdaName, def] of Object.entries(resources)) {
        lambdas.push({ name: lambdaName, attrs: readAttrs(jsonAttrs(def)), source: name });
      }
      for (const [moduleName, def] of Object.entries(root.module || {})) {
        modules.push({ name: moduleName, attrs: jsonAttrs(def), source: name });
      }
    }
  }
  const register = (file, name, handler, source) => {
    if (file && !out.some((e) => e.file === file)) {
      out.push({ file, name, handler, source });
    }
  };
  const resolveIn = (base, handler, runtime, name, source) => {
    if (!base || path.isAbsolute(base)) return;
    const baseDir = path.resolve(dir, base);
    let stat = null;
    try { stat = fs.statSync(baseDir); } catch (_) { return; }
    if (stat.isFile()) {
      if (isCodeFile(baseDir)) register(baseDir, name, handler, source);
      return;
    }
    if (stat.isDirectory()) {
      register(resolveHandlerFile(baseDir, handler, runtime), name, handler, source);
    }
  };
  for (const lambda of lambdas) {
    const handler = hclStringValue(lambda.attrs.handler, vars, locals);
    if (!handler) continue;
    const runtime = hclStringValue(lambda.attrs.runtime, vars, locals) || '';
    const filenameRaw = typeof lambda.attrs.filename === 'string'
      ? lambda.attrs.filename.trim() : '';
    const archiveRef = filenameRaw.match(
      /data\.archive_file\.([A-Za-z_][\w-]*)\.output_path/);
    if (archiveRef) {
      const archive = archives.get(archiveRef[1]);
      if (!archive) continue;
      const sourceFile = hclStringValue(archive.attrs.source_file, vars, locals);
      const sourceDir = hclStringValue(archive.attrs.source_dir, vars, locals);
      if (sourceFile) resolveIn(sourceFile, handler, runtime, lambda.name, lambda.source);
      else if (sourceDir) resolveIn(sourceDir, handler, runtime, lambda.name, lambda.source);
      continue;
    }
    // A literal (or variable-defaulted) zip filename: the handler
    // source sits beside the .tf files. No filename at all means
    // an S3 or container-image function — no local code to keep.
    const filename = hclStringValue(filenameRaw, vars, locals);
    if (!filename) continue;
    register(resolveHandlerFile(dir, handler, runtime),
      lambda.name, handler, lambda.source);
  }
  for (const mod of modules) {
    const handler = hclStringValue(mod.attrs.handler, vars, locals);
    if (!handler || typeof mod.attrs.source_path !== 'string') continue;
    const runtime = hclStringValue(mod.attrs.runtime, vars, locals) || '';
    for (const sourcePath of hclListValues(mod.attrs.source_path, vars, locals)) {
      resolveIn(sourcePath, handler, runtime, mod.name, mod.source);
    }
  }
  return out;
}

// AWS CDK Lambda entries (batch 109): a CDK stack names the
// handler file in code — lambda.Function with handler +
// Code.fromAsset(dir), NodejsFunction with an entry file, and
// PythonFunction with an entry directory + index. The same probe
// measured the CDK shapes: the fromAsset hello handler and its
// util graded file SAFE, the NodejsFunction entry file and the
// PythonFunction index only reached REVIEW through the string
// net. Only a file that imports the CDK (aws-cdk-lib / @aws-cdk /
// aws_cdk) is read, and only inside a *Function construct's
// props — a handler-shaped string in a plain object in the same
// file keeps nothing. path.join(__dirname, ...) resolves from
// the stack file; a bare string asset/entry resolves from the
// stack file's directory, then the scan root (CDK resolves it
// from the working directory, which is the project root).
function cdkPathValue(expr, constants) {
  const text = String(expr || '').trim();
  const literal = vercelCommandValues(text, constants)[0];
  if (literal != null) return { value: literal, dirnameBased: false };
  const join = text.match(/^(?:[\w$.]+\.)?(?:join|resolve)\s*\(([\s\S]*)\)$/);
  if (!join) return null;
  const args = splitTopLevelExpr(join[1], [',']).map((a) => a.trim());
  let dirnameBased = false;
  const parts = [];
  for (const arg of args) {
    if (arg === '__dirname'
      || /^path\.dirname\s*\(\s*__filename\s*\)$/.test(arg)
      || /^os\.path\.dirname\s*\(\s*__file__\s*\)$/.test(arg)) {
      dirnameBased = true;
      continue;
    }
    const part = jsStringLiteralValue(arg, constants)
      || (arg.match(/^'([^']*)'$/) || arg.match(/^"([^"]*)"$/) || [])[1];
    if (part == null) return null;
    parts.push(part);
  }
  if (!parts.length) return null;
  return { value: parts.join('/'), dirnameBased };
}

function cdkResolvePath(dir, root, pathValue) {
  if (!pathValue || !pathValue.value || path.isAbsolute(pathValue.value)) {
    return null;
  }
  const candidates = [path.resolve(dir, pathValue.value)];
  if (!pathValue.dirnameBased && root && root !== dir) {
    candidates.push(path.resolve(root, pathValue.value));
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

// Top-level `key: value` / `key=value` pairs of a props object or
// a Python kwargs list, as a Map of key -> raw value text.
function cdkPropsMap(body, separator) {
  const props = new Map();
  for (const part of splitTopLevelExpr(body, [','])) {
    const m = part.match(new RegExp(
      `^\\s*['"]?([A-Za-z_$][\\w$]*)['"]?\\s*${separator}\\s*([\\s\\S]+)$`));
    if (m) props.set(m[1], m[2].trim());
  }
  return props;
}

function cdkRegisterConstruct(out, dir, root, construct, props, constants) {
  const handler = vercelCommandValues(props.get('handler') || '', constants)[0] || '';
  const runtimeRaw = props.get('runtime') || '';
  const runtime = /PYTHON/i.test(runtimeRaw) ? 'python'
    : (/NODEJS|NODE/i.test(runtimeRaw) ? 'nodejs' : '');
  const register = (file) => {
    if (file && isCodeFile(file) && fs.existsSync(file)
      && fs.statSync(file).isFile()
      && !out.some((e) => e.file === file)) {
      out.push({ file, construct, handler });
    }
  };
  if (construct === 'NodejsFunction') {
    const entry = cdkResolvePath(dir, root, cdkPathValue(props.get('entry'), constants));
    if (entry) register(entry);
    return;
  }
  if (construct === 'PythonFunction') {
    const entry = cdkResolvePath(dir, root, cdkPathValue(props.get('entry'), constants));
    if (!entry) return;
    let stat = null;
    try { stat = fs.statSync(entry); } catch (_) { return; }
    if (stat.isFile()) { register(entry); return; }
    const index = vercelCommandValues(props.get('index') || '', constants)[0]
      || 'index.py';
    register(path.join(entry, index));
    return;
  }
  // lambda.Function: handler + Code.fromAsset(dir).
  if (!handler) return;
  const code = props.get('code') || '';
  const asset = code.match(/from_?[Aa]sset\s*\(([\s\S]*)\)\s*$/);
  if (!asset) return;
  const assetArgs = splitTopLevelExpr(asset[1], [',']);
  const assetDir = cdkResolvePath(dir, root, cdkPathValue(assetArgs[0], constants));
  if (!assetDir) return;
  let stat = null;
  try { stat = fs.statSync(assetDir); } catch (_) { return; }
  if (stat.isFile()) { register(assetDir); return; }
  register(resolveHandlerFile(assetDir, handler, runtime));
}

function cdkFunctionEntries(dir, root, text, fileName) {
  const out = [];
  const isPython = /\.py$/.test(fileName);
  if (isPython) {
    if (!/\baws_cdk\b/.test(text)) return out;
  } else if (!/aws-cdk-lib|@aws-cdk\//.test(text)) {
    return out;
  }
  const clean = isPython ? text : blankComments(text);
  const constants = new Map();
  if (!isPython) {
    for (const m of clean.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)\s*;/g)) {
      const value = jsStringLiteralValue(m[2], constants);
      if (value != null) constants.set(m[1], value);
    }
  }
  const callRe = isPython
    ? /(?<![\w.])([\w.]+)\s*\(/g
    : /\bnew\s+([\w$.]+)\s*\(/g;
  let m;
  while ((m = callRe.exec(clean)) !== null) {
    const construct = m[1].split('.').pop();
    if (!['Function', 'NodejsFunction', 'PythonFunction'].includes(construct)) {
      continue;
    }
    const open = m.index + m[0].length - 1;
    const close = matchingDelimiter(clean, open, '(', ')');
    if (close < 0) continue;
    const argsText = clean.slice(open + 1, close);
    let props = null;
    if (isPython) {
      props = cdkPropsMap(argsText, '=');
    } else {
      const args = splitTopLevelExpr(argsText, [',']);
      for (const arg of args) {
        const trimmed = arg.trim();
        if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
          props = cdkPropsMap(trimmed.slice(1, -1), ':');
        } else if (/^[A-Za-z_$][\w$]*$/.test(trimmed)) {
          const decl = clean.match(new RegExp(
            `\\b(?:const|let|var)\\s+${trimmed}\\s*(?::[^=]+)?=\\s*\\{`));
          if (decl) {
            const brace = decl.index + decl[0].length - 1;
            const end = matchingBrace(clean, brace);
            if (end >= 0) {
              props = cdkPropsMap(clean.slice(brace + 1, end), ':');
            }
          }
        }
      }
    }
    if (props && props.size) {
      cdkRegisterConstruct(out, dir, root, construct, props, constants);
    }
    callRe.lastIndex = close + 1;
  }
  return out;
}


// SST + Pulumi Lambda handler entries (batch 111): the two IaC
// surfaces batch 109 left unread. SST names the handler file in
// sst.config.ts (and the infra/*.ts files it dynamically imports,
// where `sst` is a global): sst.aws.Function `handler`, a Queue
// `.subscribe(...)`, a Cron/CronV2 `function`/`job`, and an
// ApiGatewayV2/WebSocket `.route(...)` — each a handler string
// (`src/api.handler`, resolved from the project root) or a
// FunctionArgs object carrying `handler`. Pulumi names it in the
// program: aws.lambda.Function (JS/TS), aws.lambda_.Function
// (Python) and `type: aws:lambda:Function` (Pulumi YAML), each
// pairing `handler` with a local code archive
// (pulumi.asset.FileArchive, an AssetArchive of FileArchives, or
// YAML `fn::fileArchive`) — the handler resolves inside that
// archive, under its AssetArchive key when one is set. Measured
// first (probe at hidden_files/sst-pulumi-measure-2026-12-15/,
// each package scanned as its own root): 68 findings, 21 SAFE —
// every live SST handler file and symbol flagged REVIEW through
// the string-mention net (an entry file is never supposed to be
// flagged at all), the Pulumi archive worker graded file SAFE (a
// --fix deletes a deployed function), and the Python/YAML
// handlers flagged REVIEW. Only a file carrying the gate is read
// (sst.aws./$config for SST, a @pulumi import / pulumi_aws for
// Pulumi), and only inside the construct/call props — a handler
// string in a plain object, an environment value, a comment, an
// ARN subscriber, an inline StringAsset function or an S3/image
// function registers nothing.
function jsStringConstants(clean) {
  const constants = new Map();
  for (const m of clean.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)\s*;/g)) {
    const value = jsStringLiteralValue(m[2], constants);
    if (value != null) constants.set(m[1], value);
  }
  return constants;
}

// The props object of a construct call's argument list: the object
// literal argument, or a same-file variable holding one.
function constructProps(clean, argsText) {
  let props = null;
  for (const arg of splitTopLevelExpr(argsText, [','])) {
    const trimmed = arg.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      props = cdkPropsMap(trimmed.slice(1, -1), ':');
    } else if (/^[A-Za-z_$][\w$]*$/.test(trimmed)) {
      const decl = clean.match(new RegExp(
        `\\b(?:const|let|var)\\s+${trimmed}\\s*(?::[^=]+)?=\\s*\\{`));
      if (decl) {
        const brace = decl.index + decl[0].length - 1;
        const end = matchingBrace(clean, brace);
        if (end >= 0) props = cdkPropsMap(clean.slice(brace + 1, end), ':');
      }
    }
  }
  return props;
}

function handlerRegister(out, file, construct, handler) {
  if (file && isCodeFile(file) && fs.existsSync(file)
    && fs.statSync(file).isFile()
    && !out.some((e) => e.file === file)) {
    out.push({ file, construct, handler });
  }
}

// A handler string or FunctionArgs object expression -> the
// handler values it may carry, with the runtime beside them.
function functionArgHandlers(expr, constants, clean) {
  const text = String(expr || '').trim();
  if (!text) return [];
  if (text.startsWith('{') && text.endsWith('}')) {
    const props = cdkPropsMap(text.slice(1, -1), ':');
    const runtime = vercelCommandValues(props.get('runtime') || '', constants)[0] || '';
    return vercelCommandValues(props.get('handler') || '', constants)
      .map((handler) => ({ handler, runtime }));
  }
  if (/^[A-Za-z_$][\w$]*$/.test(text) && clean) {
    const props = constructProps(clean, text);
    if (props && props.has('handler')) {
      const runtime = vercelCommandValues(props.get('runtime') || '', constants)[0] || '';
      return vercelCommandValues(props.get('handler') || '', constants)
        .map((handler) => ({ handler, runtime }));
    }
  }
  return vercelCommandValues(text, constants)
    .filter((handler) => !handler.startsWith('arn:'))
    .map((handler) => ({ handler, runtime: '' }));
}

function sstFunctionEntries(dir, root, text, fileName) {
  const out = [];
  if (/\.py$/.test(fileName)) return out;
  if (!/\bsst\.aws\.|\$config\s*\(/.test(text)) return out;
  const clean = blankComments(text);
  const constants = jsStringConstants(clean);
  const register = (handler, runtime, construct) => {
    if (!handler || handler.startsWith('arn:')) return;
    // Handler paths are relative to the project root (where
    // sst.config.ts sits), not to an infra/ file naming them;
    // fall back to the naming file's directory.
    for (const base of [root, dir]) {
      if (!base) continue;
      const file = resolveHandlerFile(base, handler, runtime);
      if (file) { handlerRegister(out, file, construct, handler); return; }
    }
  };
  // sst.aws.Function / Cron / CronV2 construct props.
  const constructRe = /\bnew\s+sst\.aws\.(Function|CronV2|Cron)\s*\(/g;
  let m;
  while ((m = constructRe.exec(clean)) !== null) {
    const open = m.index + m[0].length - 1;
    const close = matchingDelimiter(clean, open, '(', ')');
    if (close < 0) continue;
    const props = constructProps(clean, clean.slice(open + 1, close));
    if (props) {
      if (m[1] === 'Function') {
        const runtime = vercelCommandValues(props.get('runtime') || '', constants)[0] || '';
        for (const handler of vercelCommandValues(props.get('handler') || '', constants)) {
          register(handler, runtime, 'sst.aws.Function');
        }
      } else {
        for (const key of ['function', 'job']) {
          for (const h of functionArgHandlers(props.get(key), constants, clean)) {
            register(h.handler, h.runtime, `sst.aws.${m[1]}`);
          }
        }
      }
    }
    constructRe.lastIndex = close + 1;
  }
  // Queue/Bucket/Dynamo .subscribe(...) and ApiGateway .route(...):
  // the handler argument is a string or a FunctionArgs object.
  // Every argument is checked the same way (the static
  // Queue.subscribe(queueArn, handler) form puts an ARN or a
  // variable first, which registers nothing; a route string like
  // "GET /" resolves to no file).
  const callRe = /\.(subscribe|route)\s*\(/g;
  while ((m = callRe.exec(clean)) !== null) {
    const open = m.index + m[0].length - 1;
    const close = matchingDelimiter(clean, open, '(', ')');
    if (close < 0) continue;
    for (const arg of splitTopLevelExpr(clean.slice(open + 1, close), [','])) {
      for (const h of functionArgHandlers(arg, constants, clean)) {
        register(h.handler, h.runtime, `.${m[1]}()`);
      }
    }
    callRe.lastIndex = close + 1;
  }
  return out;
}

// The local archives a Pulumi `code` expression names, as
// { prefix, archivePath } pairs: a bare FileArchive sits at the
// archive root (prefix ''), an AssetArchive entry sits under its
// key ('.' is the root). An inline StringAsset/FileAsset names no
// handler file on disk and yields nothing.
function pulumiCodeArchives(codeExpr, constants) {
  const text = String(codeExpr || '');
  const archives = [];
  const archiveRe = /FileArchive\s*\(\s*('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|[A-Za-z_$][\w$]*)\s*\)/g;
  let m;
  while ((m = archiveRe.exec(text)) !== null) {
    const archivePath = vercelCommandValues(m[1], constants)[0]
      || (m[1].match(/^'([^']*)'$/) || m[1].match(/^"([^"]*)"$/) || [])[1];
    if (!archivePath) continue;
    // An AssetArchive key directly before this entry:
    // { ".": new pulumi.asset.FileArchive(...) } (JS) or
    // {".": pulumi.FileArchive(...)} (Python).
    const before = text.slice(Math.max(0, m.index - 80), m.index);
    const key = before.match(/(?:^|[{,])\s*(['"])((?:\\.|(?!\1)[^\\])*)\1\s*:\s*(?:new\s+)?[\w$.]*$/);
    archives.push({ prefix: key ? key[2] : '', archivePath });
  }
  return archives;
}

function pulumiRegisterArchives(out, dir, root, codeExpr, handler, runtime, constants, construct) {
  for (const { prefix, archivePath } of pulumiCodeArchives(codeExpr, constants)) {
    let inner = handler;
    if (prefix && prefix !== '.') {
      const head = `${prefix.replace(/\/$/, '')}/`;
      if (!inner.startsWith(head)) continue;
      inner = inner.slice(head.length);
    }
    for (const base of [dir, root]) {
      if (!base || path.isAbsolute(archivePath)) continue;
      const archiveDir = path.resolve(base, archivePath);
      let stat = null;
      try { stat = fs.statSync(archiveDir); } catch (_) { continue; }
      if (stat.isFile()) {
        handlerRegister(out, archiveDir, construct, handler);
        return;
      }
      if (!stat.isDirectory()) continue;
      const file = resolveHandlerFile(archiveDir, inner, runtime);
      if (file) { handlerRegister(out, file, construct, handler); return; }
    }
  }
}

function pulumiFunctionEntries(dir, root, text, fileName) {
  const out = [];
  const isPython = /\.py$/.test(fileName);
  if (isPython) {
    if (!/\bpulumi_aws\b|\bimport\s+pulumi\b|\bfrom\s+pulumi\b/.test(text)) return out;
    const constants = new Map();
    for (const m of text.matchAll(/^([A-Za-z_]\w*)\s*=\s*('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")\s*$/gm)) {
      const value = (m[2].match(/^'([^']*)'$/) || m[2].match(/^"([^"]*)"$/) || [])[1];
      if (value != null) constants.set(m[1], value);
    }
    const callRe = /\blambda_?\.Function\s*\(/g;
    let m;
    while ((m = callRe.exec(text)) !== null) {
      const open = m.index + m[0].length - 1;
      const close = matchingDelimiter(text, open, '(', ')');
      if (close < 0) continue;
      const props = cdkPropsMap(text.slice(open + 1, close), '=');
      const handler = vercelCommandValues(props.get('handler') || '', constants)[0]
        || ((props.get('handler') || '').trim().match(/^'([^']*)'$/) || [])[1] || '';
      const runtime = vercelCommandValues(props.get('runtime') || '', constants)[0]
        || ((props.get('runtime') || '').trim().match(/^'([^']*)'$/) || [])[1] || '';
      if (handler && props.has('code')) {
        pulumiRegisterArchives(out, dir, root, props.get('code'),
          handler, runtime, constants, 'aws.lambda_.Function');
      }
      callRe.lastIndex = close + 1;
    }
    return out;
  }
  if (!/@pulumi\/(?:pulumi|aws)\b/.test(text)) return out;
  const clean = blankComments(text);
  const constants = jsStringConstants(clean);
  const callRe = /\bnew\s+[\w$.]*\.lambda\.Function\s*\(/g;
  let m;
  while ((m = callRe.exec(clean)) !== null) {
    const open = m.index + m[0].length - 1;
    const close = matchingDelimiter(clean, open, '(', ')');
    if (close < 0) continue;
    const props = constructProps(clean, clean.slice(open + 1, close));
    if (props && props.has('code')) {
      const handler = vercelCommandValues(props.get('handler') || '', constants)[0] || '';
      const runtimeRaw = props.get('runtime') || '';
      const runtime = vercelCommandValues(runtimeRaw, constants)[0]
        || (/PYTHON/i.test(runtimeRaw) ? 'python'
          : (/NODE/i.test(runtimeRaw) ? 'nodejs' : ''));
      if (handler) {
        pulumiRegisterArchives(out, dir, root, props.get('code'),
          handler, runtime, constants, 'aws.lambda.Function');
      }
    }
    callRe.lastIndex = close + 1;
  }
  return out;
}

// Pulumi YAML program (Pulumi.yaml with `runtime: yaml`): each
// `type: aws:lambda:Function` resource pairs properties.handler
// with properties.code.fn::fileArchive. A stack config
// (Pulumi.<stack>.yaml) carries no resources and is not read.
function pulumiYamlFunctionEntries(dir, text) {
  const out = [];
  const parsed = parseComposeYaml(text);
  const root = yamlNodeToJs(parsed.root, parsed.anchors);
  if (!root || typeof root !== 'object') return out;
  const resources = root.resources && typeof root.resources === 'object'
    ? root.resources : {};
  for (const resource of Object.values(resources)) {
    if (!resource || typeof resource !== 'object'
      || resource.type !== 'aws:lambda:Function') continue;
    const props = resource.properties && typeof resource.properties === 'object'
      ? resource.properties : {};
    const handler = typeof props.handler === 'string' ? props.handler : '';
    const runtime = typeof props.runtime === 'string' ? props.runtime : '';
    const code = props.code && typeof props.code === 'object' ? props.code : {};
    // The compose YAML parser reads the nested fn::fileArchive
    // key as a scalar continuation of `code:` (its key carries
    // colons), so accept that shape beside the object shape.
    const archivePath = typeof code['fn::fileArchive'] === 'string'
      ? code['fn::fileArchive']
      : ((typeof props.code === 'string'
        && props.code.match(/^fn::fileArchive:\s*(\S+)\s*$/)) || [])[1] || '';
    if (!handler || !archivePath || path.isAbsolute(archivePath)) continue;
    const archiveDir = path.resolve(dir, archivePath);
    let stat = null;
    try { stat = fs.statSync(archiveDir); } catch (_) { continue; }
    if (stat.isFile()) handlerRegister(out, archiveDir, 'aws:lambda:Function', handler);
    else if (stat.isDirectory()) {
      handlerRegister(out, resolveHandlerFile(archiveDir, handler, runtime),
        'aws:lambda:Function', handler);
    }
  }
  return out;
}

// Taskfile entries (go-task, taskfile.dev): files a task command
// executes are entry points. A task is a string command, an array
// of commands, or an object with cmd/cmds (items are strings,
// {cmd:}, {defer:} or {task:} calls — only the first three run a
// shell command here; a task call's own cmds are read from that
// task). status commands and preconditions sh: also execute.
// desc/summary/sources/generates/deps name no executed file and
// register nothing. Simple vars/env values expand where a command
// interpolates them ({{.NAME}} templates, $NAME for env); a
// dynamic var (sh:) registers its command only when a command
// actually references it. Tasks run from the Taskfile directory
// unless the task sets dir:; an included Taskfile's tasks run
// from the caller's directory unless the include sets dir:
// (the documented go-task model — relative include paths resolve
// from the including file). {{.ROOT_DIR}} / {{.TASKFILE_DIR}}
// expand to the root / declaring file's directory; unknown
// templates (USER_WORKING_DIR, ITEM, CLI_ARGS, function calls)
// are left unexpanded so their tokens resolve to nothing.
function yamlScalarValue(value) {
  let v = String(value == null ? '' : value).trim();
  if (!v) return null;
  if ((v.startsWith('"') && v.endsWith('"') && v.length > 1)
    || (v.startsWith("'") && v.endsWith("'") && v.length > 1)) {
    return v.slice(1, -1);
  }
  // An unquoted trailing comment is not part of the value.
  v = v.replace(/\s+#.*$/, '').trim();
  return v || null;
}

function parseTaskfile(text) {
  const lines = String(text || '').split('\n').map((raw) => {
    const line = raw.replace(/\r$/, '').replace(/\t/g, '  ');
    const indent = line.match(/^ */)[0].length;
    return { indent, content: line.slice(indent) };
  });
  const parsed = {
    vars: new Map(), env: new Map(), shVars: new Map(),
    includes: [], tasks: [],
  };
  // Split `key: value` / `key:` — the colon must end the key, so a
  // command value containing colons stays whole.
  const splitKey = (content) => {
    const quoted = content.match(/^(['"])(.+?)\1:(?:\s+(.*))?$/);
    if (quoted) return { key: quoted[2], value: quoted[3] == null ? '' : quoted[3] };
    const m = content.match(/^([^:\s][^:]*?):(?:\s+(.*))?$/);
    if (!m) return null;
    return { key: yamlScalarValue(m[1]) || m[1].trim(), value: m[2] == null ? '' : m[2] };
  };
  const isBlank = (l) => !l.content.trim() || l.content.trim().startsWith('#');
  // Consume a block scalar (| or >) starting after line i: the
  // following lines indented past keyIndent, blank lines included.
  const blockScalar = (i, keyIndent) => {
    const collected = [];
    let j = i + 1;
    while (j < lines.length) {
      const l = lines[j];
      if (!l.content.trim()) { collected.push(''); j++; continue; }
      if (l.indent <= keyIndent) break;
      collected.push(l.content);
      j++;
    }
    while (collected.length && !collected[collected.length - 1]) collected.pop();
    return { text: collected.join('\n'), next: j };
  };
  const isBlockScalar = (value) => /^[|>][+-]?\d*\s*(#.*)?$/.test(String(value).trim());
  // A vars/env map block: entries at the first indent seen, each a
  // scalar, a flow {sh:}/{value:} map, or a nested sh:/value: map.
  const parseVarMap = (i, parentIndent, into, shInto) => {
    let entryIndent = null;
    while (i < lines.length) {
      const l = lines[i];
      if (isBlank(l)) { i++; continue; }
      if (l.indent <= parentIndent) break;
      if (entryIndent === null) entryIndent = l.indent;
      if (l.indent !== entryIndent) { i++; continue; }
      const kv = splitKey(l.content);
      if (!kv) { i++; continue; }
      const value = kv.value.trim();
      if (!value) {
        // Nested map: sh: runs a command, value: is the scalar.
        i++;
        while (i < lines.length) {
          const n = lines[i];
          if (isBlank(n)) { i++; continue; }
          if (n.indent <= entryIndent) break;
          const nkv = splitKey(n.content);
          if (nkv && nkv.key === 'sh' && shInto) {
            const cmd = yamlScalarValue(nkv.value);
            if (cmd) shInto.set(kv.key, cmd);
          } else if (nkv && nkv.key === 'value') {
            const scalar = yamlScalarValue(nkv.value);
            if (scalar != null) into.set(kv.key, scalar);
          }
          i++;
        }
        continue;
      }
      const flowSh = value.match(/^\{\s*sh:\s*(.+?)\s*\}$/);
      const flowValue = value.match(/^\{\s*value:\s*(.+?)(?:,\s*secret:\s*\w+)?\s*\}$/);
      if (flowSh && shInto) {
        const cmd = yamlScalarValue(flowSh[1]);
        if (cmd) shInto.set(kv.key, cmd);
      } else if (flowValue) {
        const scalar = yamlScalarValue(flowValue[1]);
        if (scalar != null) into.set(kv.key, scalar);
      } else if (!value.startsWith('{') && !value.startsWith('[')) {
        const scalar = yamlScalarValue(value);
        if (scalar != null) into.set(kv.key, scalar);
      }
      i++;
    }
    return i;
  };
  const parseIncludes = (i, parentIndent) => {
    let entryIndent = null;
    while (i < lines.length) {
      const l = lines[i];
      if (isBlank(l)) { i++; continue; }
      if (l.indent <= parentIndent) break;
      if (entryIndent === null) entryIndent = l.indent;
      if (l.indent !== entryIndent) { i++; continue; }
      const kv = splitKey(l.content);
      if (!kv) { i++; continue; }
      const include = { taskfile: null, dir: null, vars: new Map(), excludes: [] };
      const value = kv.value.trim();
      i++;
      if (value && !value.startsWith('{')) {
        include.taskfile = yamlScalarValue(value);
      } else if (value.startsWith('{')) {
        const tf = value.match(/taskfile:\s*([^,}]+)/);
        const dr = value.match(/dir:\s*([^,}]+)/);
        if (tf) include.taskfile = yamlScalarValue(tf[1]);
        if (dr) include.dir = yamlScalarValue(dr[1]);
      } else {
        let keyIndent = null;
        while (i < lines.length) {
          const n = lines[i];
          if (isBlank(n)) { i++; continue; }
          if (n.indent <= entryIndent) break;
          if (keyIndent === null) keyIndent = n.indent;
          if (n.indent !== keyIndent) { i++; continue; }
          const nkv = splitKey(n.content);
          if (!nkv) { i++; continue; }
          if (nkv.key === 'taskfile') include.taskfile = yamlScalarValue(nkv.value);
          else if (nkv.key === 'dir') include.dir = yamlScalarValue(nkv.value);
          else if (nkv.key === 'excludes') {
            const flow = nkv.value.trim().match(/^\[(.*)\]$/);
            if (flow) {
              include.excludes = flow[1].split(',').map((s) => yamlScalarValue(s)).filter(Boolean);
            } else {
              i++;
              while (i < lines.length) {
                const item = lines[i];
                if (isBlank(item)) { i++; continue; }
                if (item.indent <= keyIndent || !item.content.startsWith('-')) break;
                const name = yamlScalarValue(item.content.slice(1));
                if (name) include.excludes.push(name);
                i++;
              }
              continue;
            }
          } else if (nkv.key === 'vars' && !nkv.value.trim()) {
            i = parseVarMap(i + 1, keyIndent, include.vars, null);
            continue;
          }
          i++;
        }
      }
      if (include.taskfile) parsed.includes.push(include);
    }
    return i;
  };
  const parseTasks = (i, parentIndent) => {
    let entryIndent = null;
    while (i < lines.length) {
      const l = lines[i];
      if (isBlank(l)) { i++; continue; }
      if (l.indent <= parentIndent) break;
      if (entryIndent === null) entryIndent = l.indent;
      if (l.indent !== entryIndent) { i++; continue; }
      const kv = splitKey(l.content);
      if (!kv) { i++; continue; }
      const task = {
        name: kv.key, dir: null, cmds: [],
        vars: new Map(), env: new Map(), shVars: new Map(),
      };
      const value = kv.value.trim();
      i++;
      if (value) {
        // String shorthand: the value is the single command.
        const cmd = yamlScalarValue(value);
        if (cmd) task.cmds.push(cmd);
        parsed.tasks.push(task);
        continue;
      }
      // Block form: an array of commands, or an object of keys.
      let keyIndent = null;
      while (i < lines.length) {
        const n = lines[i];
        if (isBlank(n)) { i++; continue; }
        if (n.indent <= entryIndent) break;
        if (keyIndent === null) keyIndent = n.indent;
        if (n.indent < keyIndent) break;
        if (n.indent > keyIndent) { i++; continue; }
        if (n.content.startsWith('- ') || n.content === '-') {
          // Array-of-commands shorthand.
          const item = n.content.slice(1).trim();
          if (isBlockScalar(item)) {
            const block = blockScalar(i, n.indent);
            if (block.text) task.cmds.push(block.text);
            i = block.next;
          } else {
            const cmd = yamlScalarValue(item);
            if (cmd) task.cmds.push(cmd);
            i++;
          }
          continue;
        }
        const nkv = splitKey(n.content);
        if (!nkv) { i++; continue; }
        const nvalue = nkv.value.trim();
        if (nkv.key === 'cmd') {
          if (isBlockScalar(nvalue)) {
            const block = blockScalar(i, n.indent);
            if (block.text) task.cmds.push(block.text);
            i = block.next;
          } else {
            const cmd = yamlScalarValue(nvalue);
            if (cmd) task.cmds.push(cmd);
            i++;
          }
        } else if (nkv.key === 'dir') {
          task.dir = yamlScalarValue(nvalue);
          i++;
        } else if ((nkv.key === 'vars' || nkv.key === 'env') && !nvalue) {
          i = parseVarMap(i + 1, keyIndent,
            nkv.key === 'vars' ? task.vars : task.env, task.shVars);
        } else if (nkv.key === 'cmds' || nkv.key === 'status' || nkv.key === 'preconditions') {
          i++;
          let itemIndent = null;
          while (i < lines.length) {
            const item = lines[i];
            if (isBlank(item)) { i++; continue; }
            if (item.indent <= keyIndent) break;
            if (itemIndent === null) itemIndent = item.indent;
            if (item.indent !== itemIndent
              || !(item.content.startsWith('- ') || item.content === '-')) { i++; continue; }
            const body = item.content.slice(1).trim();
            if (isBlockScalar(body)) {
              const block = blockScalar(i, item.indent);
              if (block.text && nkv.key !== 'preconditions') task.cmds.push(block.text);
              i = block.next;
              continue;
            }
            const ikv = splitKey(body);
            if (ikv && (ikv.key === 'cmd' || ikv.key === 'defer' || ikv.key === 'sh')) {
              // cmds {cmd:}/{defer:} and preconditions {sh:} run a
              // shell command; a {task:} call runs another task,
              // whose own cmds are read from that task.
              if (nkv.key === 'cmds' || ikv.key === 'sh') {
                const cmd = yamlScalarValue(ikv.value);
                if (cmd) task.cmds.push(cmd);
              }
            } else if (!(ikv && (ikv.key === 'task' || ikv.key === 'for'))) {
              // A plain command item (it may itself contain a
              // colon, e.g. an echo of a label).
              const cmd = yamlScalarValue(body);
              if (cmd && nkv.key !== 'preconditions') task.cmds.push(cmd);
            }
            i++;
          }
        } else if (isBlockScalar(nvalue)) {
          // desc/summary block: prose, never a command.
          i = blockScalar(i, n.indent).next;
        } else {
          i++;
        }
      }
      parsed.tasks.push(task);
    }
    return i;
  };
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (isBlank(l) || l.indent > 0) { i++; continue; }
    const kv = splitKey(l.content);
    if (!kv) { i++; continue; }
    if ((kv.key === 'vars' || kv.key === 'env') && !kv.value.trim()) {
      i = parseVarMap(i + 1, 0, kv.key === 'vars' ? parsed.vars : parsed.env, parsed.shVars);
    } else if (kv.key === 'includes' && !kv.value.trim()) {
      i = parseIncludes(i + 1, 0);
    } else if (kv.key === 'tasks' && !kv.value.trim()) {
      i = parseTasks(i + 1, 0);
    } else {
      i++;
    }
  }
  return parsed;
}

function taskfileEntries(dir, text, opts) {
  const options = opts || {};
  const rootDir = options.rootDir || dir;
  const baseDir = options.baseDir || dir;
  const seen = options.seen || new Set();
  const out = new Set();
  const parsed = parseTaskfile(text);
  const expand = (command, vars, env) => {
    let result = String(command);
    for (let pass = 0; pass < 4; pass++) {
      const before = result;
      result = result.replace(/\{\{-?\s*\.([A-Za-z_][A-Za-z0-9_]*)\s*(?:\|\s*default\s+(?:"([^"]*)"|'([^']*)'))?\s*-?\}\}/g,
        (whole, name, dq, sq) => {
          if (name === 'ROOT_DIR') return rootDir;
          if (name === 'TASKFILE_DIR') return dir;
          if (vars.has(name)) return vars.get(name);
          if (env.has(name)) return env.get(name);
          if (dq != null) return dq;
          if (sq != null) return sq;
          return whole;
        });
      result = result.replace(/\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g,
        (whole, braced, bare) => {
          const name = braced || bare;
          return env.has(name) ? env.get(name) : whole;
        });
      if (result === before) break;
    }
    return result;
  };
  for (const task of parsed.tasks) {
    if (options.excludes && options.excludes.includes(task.name)) continue;
    const vars = new Map([...(options.inheritedVars || []), ...parsed.vars, ...task.vars]);
    const env = new Map([...parsed.env, ...task.env]);
    const shVars = new Map([...parsed.shVars, ...task.shVars]);
    let cwd = baseDir;
    if (task.dir) {
      const expandedDir = expand(task.dir, vars, env);
      if (expandedDir.includes('{{') || expandedDir.includes('$')) continue;
      cwd = path.isAbsolute(expandedDir) ? expandedDir : path.resolve(baseDir, expandedDir);
    }
    const scannedSh = new Set();
    for (const rawCmd of task.cmds) {
      // A dynamic var's sh: command runs when a command references
      // the var; an unreferenced one registers nothing.
      for (const [name, shCmd] of shVars) {
        if (scannedSh.has(name)) continue;
        if (rawCmd.includes(`{{.${name}}}`) || rawCmd.includes(`{{ .${name}`)
          || rawCmd.includes(`$${name}`) || rawCmd.includes(`\${${name}}`)) {
          scannedSh.add(name);
          shellScriptEntries(rootDir, cwd, expand(shCmd, vars, env), out);
        }
      }
      shellScriptEntries(rootDir, cwd, expand(rawCmd, vars, env), out);
    }
  }
  for (const include of parsed.includes) {
    if (/^https?:\/\//.test(include.taskfile) || include.taskfile.includes('{{')) continue;
    let file = path.resolve(dir, include.taskfile);
    try {
      if (fs.statSync(file).isDirectory()) {
        const found = ['Taskfile.yml', 'taskfile.yml', 'Taskfile.yaml', 'taskfile.yaml',
          'Taskfile.dist.yml', 'Taskfile.dist.yaml']
          .map((name) => path.join(file, name))
          .find((candidate) => fs.existsSync(candidate));
        if (!found) continue;
        file = found;
      }
    } catch (_) { continue; }
    const includeBase = include.dir && !include.dir.includes('{{') && !include.dir.includes('$')
      ? path.resolve(dir, include.dir) : baseDir;
    const seenKey = `${file}|${includeBase}|${JSON.stringify([...include.vars])}|${include.excludes.join(',')}`;
    if (seen.has(seenKey)) continue;
    seen.add(seenKey);
    let includedText;
    try { includedText = fs.readFileSync(file, 'utf8'); } catch (_) { continue; }
    for (const p of taskfileEntries(path.dirname(file), includedText, {
      rootDir,
      baseDir: includeBase,
      seen,
      inheritedVars: include.vars,
      excludes: include.excludes,
    })) out.add(p);
  }
  return out;
}

// Deno task entries (docs.deno.com): deno.json / deno.jsonc
// "tasks" values are command strings or {description, command,
// dependencies} objects. Only the command executes a file — a
// description, the imports map and dependency names register
// nothing. Commands run with the config directory as cwd.
function denoTaskCommands(text) {
  const out = [];
  let config = null;
  try { config = JSON.parse(stripJsonc(String(text || ''))); } catch (_) { return out; }
  if (!config || typeof config !== 'object') return out;
  const tasks = config.tasks;
  if (!tasks || typeof tasks !== 'object') return out;
  for (const [name, value] of Object.entries(tasks)) {
    if (typeof value === 'string' && value) {
      out.push({ command: value, source: `deno task "${name}"` });
    } else if (value && typeof value === 'object'
      && typeof value.command === 'string' && value.command) {
      out.push({ command: value.command, source: `deno task "${name}"` });
    }
  }
  return out;
}

function configFileEntries(configPath) {
  const out = new Set();
  let text;
  try { text = fs.readFileSync(configPath, 'utf8'); } catch (_) { return out; }
  const dir = path.dirname(configPath);
  for (const m of text.matchAll(/[\w./-]+\.(js|jsx|ts|tsx|mts|cts|mjs|cjs|py)\b/g)) {
    const p = path.resolve(dir, m[0]);
    if (fs.existsSync(p)) out.add(p);
  }
  for (const m of text.matchAll(/[A-Za-z_][\w]*(?:\.[\w]+)+/g)) {
    const dotted = m[0];
    if (/\.(js|jsx|ts|tsx|mts|cts|mjs|cjs|py)$/.test(dotted)) continue;
    for (const ext of ['.py', '.js', '.ts']) {
      const p = path.resolve(dir, dotted.replace(/\./g, '/') + ext);
      if (fs.existsSync(p)) { out.add(p); break; }
    }
  }
  return out;
}

const ENTRY_BASENAMES = new Set([
  'index', 'main', 'app', 'server', 'cli', 'bin', 'entry', 'setup',
  'wsgi', 'asgi', 'manage', '__main__', 'gulpfile', 'gruntfile',
]);

const ENTRY_PATTERNS = [
  /(^|\/)examples\//,
  /(^|\/)(scripts|tools)\//,
  /\.test\.(?:[jt]sx?|mts|cts)$/, /\.spec\.(?:[jt]sx?|mts|cts)$/, /\.test-d\.(?:[jt]sx?|mts|cts)$/, /\.e2e-spec\.(?:[jt]sx?|mts|cts)$/, /_test\.py$/, /test_[^/]+\.py$/,
  /Test\.java$/,
  /\.stories\.(?:[jt]sx?|mts|cts)$/,
  /\.config\.[jt]s$/, /\.config\.mjs$/, /\.config\.cjs$/, /\.config\.mts$/, /\.config\.cts$/,
  // Variant-after config names (batch 92): `vitest.config.coverage.ts`,
  // `playwright.config.ci.ts`, `mytool.config.prod.ts` — the variant
  // segment sits between `.config` and the extension. Vitest documents
  // both this shape and the variant-before one (`vitest.unit.config.ts`,
  // already covered above); before this pattern the same file graded
  // KEEP or file SAFE purely by rename, and a CI-only variant config
  // (no package.json script naming it) false-SAFEd with its imported
  // util cascading. Generic on purpose, like `*.config.ts` itself: a
  // known-tool prefix list would leave every other tool's variant
  // config false-SAFE. Accepted trade-off, same as canonical configs:
  // `src/foo.config.helper.ts` also matches, and a dead local/export
  // inside a variant config is hidden.
  /\.config\.[A-Za-z0-9_-]+\.(?:[jt]sx?|mts|cts|mjs|cjs)$/,
  /\/migrations\//, /\/seeds?\//,
  // Worker entry scripts (Node worker_threads / Web Workers): loaded by
  // the runtime via a string path (new Worker('...')), never imported,
  // so without this they read as dead files with only a string mention.
  /-worker\.(?:[jt]sx?|mts|cts)$/, /\.worker\.(?:[jt]sx?|mts|cts)$/,
  /setup\.py$/, /conftest\.py$/, /\/__init__\.py$/,
  /webpack\.config\./, /vite\.config\./, /rollup\.config\./,
  /tailwind\.config\./, /jest\.config\./, /babel\.config\./,
  // Vercel config-as-code (batch 102): vercel.ts / .js / .mjs /
  // .cjs / .mts is loaded by Vercel by name and its exported
  // `config` struct is consumed by name, so it grades like a
  // config file (CONFIG_FILE in confidence.js carries the same
  // pattern for its symbols).
  /(^|\/)vercel\.(?:ts|mts|js|mjs|cjs)$/,
];

function isManualScriptPath(rel) {
  return /(^|\/)(scripts|tools)\//.test(toPosix(rel));
}

// Next.js file-based routing directories (batch 54): a file under
// pages/ or app/ is an entry point ONLY when the file's nearest
// package is actually Next.js — Next resolves those directories as
// routes, so nothing imports them. A FastAPI `app/` package or a
// docs `pages/` tree is ordinary code: marking every file under it
// an entry hid its dead files (same bug class as the next.json pack
// gate, src/rules/frameworks.js — same detection rule there: a
// `next` dependency or a next.config.* file). Per package since
// batch 55: a sibling package's `next` must not make this package's
// `app/` a route directory.
//
// The same gate applies to `routes/` (batch 56): SvelteKit
// (`src/routes/`), Remix (`app/routes/`) and Ember (`app/routes/`)
// resolve those directories as routes, so nothing imports them —
// but in every other repo `routes/` is an ordinary module directory
// (Express route files, Django view packages, NestJS modules are
// all imported by app code), and `views/` is one everywhere: no
// framework in the scanned languages invokes files under a `views/`
// directory by path, so it is not an entry pattern at all. Measured
// before gating: dropping the ungated pattern changes nothing on
// django / nestjs / express (byte-identical finding sets), while a
// production SvelteKit app's 4 route files and a Remix app's 2
// route files all flip to SAFE without the gate — the false
// positives the gate exists to prevent. A plain Express app's
// `src/routes/orphan.js` and `src/views/orphan.py` correctly surface
// as SAFE once the pattern is gone.
//
// Remix entry files (batch 59) are the same bug class one level up:
// `app/root.tsx` (the app shell) and `app/entry.client.tsx` /
// `app/entry.server.tsx` are loaded by the framework by path, never
// imported — without a gate they grade file SAFE with every export
// SAFE. The gate is Remix-specific (REMIX_ENTRY_FILE_PATTERN,
// remixDirs) because no other framework loads those paths.
//
// SvelteKit precision (batch 60): only `+`-prefixed files under
// `routes/` are route modules (`+page.js`, `+layout.js`,
// `+server.js`, `+error.svelte`, ...). A plain helper under
// `routes/` (`helpers.js`, `data.remote.js`) is an ordinary module
// imported by route code, not loaded by the framework — the
// whole-directory rule hid it as an entry. Measured before narrowing:
// in the svelte-kit bench clone 100 of the 652 code files under
// `routes/` are non-`+` (mostly `*.remote.js` files plus helpers
// like `schema.js`), all currently hidden as entries. Remix and
// Ember resolve every file under `routes/` by path, so the
// whole-directory rule stays for them; only SvelteKit gets the
// `+`-prefix test (isSvelteKitForFile, same per-package walk).
// frameworks/sveltekit.json narrows its entryPatterns the same way,
// so a plain helper's symbols grade normally too.
const NEXT_ROUTE_DIR_PATTERN = /(^|\/)(pages|app)\//;
const ROUTES_DIR_PATTERN = /(^|\/)routes\//;

// Dependencies that make a package's `routes/` directory
// framework-resolved: SvelteKit, Remix, Ember. A SvelteKit app
// declares @sveltejs/kit; a Remix app declares @remix-run/node or
// @remix-run/react; an Ember app declares ember-source. Dep-only
// detection (no config-file signal): a SvelteKit / Remix / Ember
// app without its framework dependency cannot run, so there is no
// config-only case to support the way next.config.* is for Next.js.
const ROUTE_FRAMEWORK_DEPS = new Set([
  '@sveltejs/kit', '@remix-run/node', '@remix-run/react', 'ember-source',
]);

// Remix app-shell entry files (batch 59): Remix loads
// `app/root.tsx` (the app shell, rendered for every route) and
// `app/entry.client.tsx` / `app/entry.server.tsx` (the framework
// calls their default exports at boot / per request) by path, so
// nothing in the repo imports them. Measured before gating: in a
// production-shaped Remix app all three grade file SAFE and their
// exports (App, loader, links, ErrorBoundary, hydrate,
// handleRequest) grade SAFE too — the framework's own entry files
// look exactly like dead code. The gate is Remix-specific, not the
// shared routes/ gate: SvelteKit and Ember have no such files, and
// a plain repo's `app/root.tsx` is ordinary code that must surface.
// The same per-package walk as batches 55/56 answers it.
const REMIX_DEPS = new Set(['@remix-run/node', '@remix-run/react']);
const REMIX_ENTRY_FILE_PATTERN = /(^|\/)app\/(root|entry\.client|entry\.server)\.[jt]sx?$/;

// SvelteKit framework-loaded files (batch 63): SvelteKit loads
// `src/hooks.server.js` / `src/hooks.client.js` / `src/hooks.js`
// (handle, handleFetch, handleError, init, reroute, transport),
// `src/params/*.{js,ts}` (v2 param matchers, `match`) and
// `src/params.{js,ts}` (v3, `defineParams` + `params`), and
// `src/instrumentation.server.{js,ts}` (`register`) by path at app
// startup, so nothing in the repo imports them. Measured before
// gating (research 2026-12-07): in a production-shaped SvelteKit
// app every one of those files grades file SAFE and all of their
// exports grade SAFE — live hooks are indistinguishable from the
// planted dead helpers inside the same files. The gate is
// SvelteKit-specific and per package (sveltekitDirs, same walk as
// batches 55/56/59/60): the same filenames in a plain package
// surface as SAFE. `src/service-worker.{js,ts}` is deliberately NOT
// gated: it produces no finding today (a symbol-less file), so a
// gate buys nothing. The matching entryPatterns live in
// frameworks/sveltekit.json, so the hook exports are KEEP too —
// the file rule alone leaves them SAFE (the app/app.js split the
// research run documented for Ember).
const SVELTEKIT_ENTRY_FILE_PATTERN = /(^|\/)src\/(hooks(\.server|\.client)?|params(\/[^/]+)?|instrumentation\.server)\.[jt]s$/;

// Ember resolver-loaded modules (batch 63): Ember's resolver loads
// every module under `app/` by path-derived lookup name
// (`app/services/cart.js` is `service:cart`), so nothing imports
// them — not just `app/routes/` (batch 56). Measured before gating
// (research 2026-12-07): in a production-shaped Ember app every
// file under `app/adapters/`, `app/components/`,
// `app/controllers/`, `app/helpers/`, `app/models/`,
// `app/services/` plus `app/app.js` (symbols only — the `app`
// basename already makes it a file entry), `app/router.js` and
// `app/resolver.js` grade file SAFE with their symbols SAFE. The
// gate is Ember-specific and per package (emberDirs, same walk):
// the same paths in a plain package surface as SAFE. A genuinely
// dead resolver module (e.g. an unreferenced component) is hidden
// by the gate — the same accepted trade-off as routes/ (batch 56),
// recorded in the batch log. `app/utils/` is deliberately NOT
// gated: utils are imported by app code, not resolver-loaded, so a
// dead util still surfaces. `app/templates/` holds `.hbs`, not
// scanned code. The matching entryPatterns live in
// frameworks/ember.json, so the resolver modules' symbols are KEEP
// too. An Ember app declares `ember-source`; an Ember addon (whose
// `app/` files are resolver re-exports) declares `ember-cli` —
// either one identifies an Ember package.
const EMBER_DEPS = new Set(['ember-source', 'ember-cli']);
const EMBER_RESOLVER_DIR_PATTERN = /(^|\/)app\/(adapters|components|controllers|helpers|initializers|instance-initializers|locations|models|modifiers|serializers|services|transforms)\//;
const EMBER_ENTRY_FILE_PATTERN = /(^|\/)app\/(app|router|resolver)\.[jt]sx?$/;
// Ember addon modules (batch 65): an Ember addon's own code lives under
// `addon/` (components, services, helpers, utils — everything a host app
// imports through the addon namespace, `my-addon/components/my-widget`)
// and its test support under `addon-test-support/` (imported by
// consuming tests through the same namespace). Nothing inside the addon
// repo imports them: the `app/` re-export files import the addon
// namespace, not a relative path, so no import edge reaches them —
// measured before gating (research 2026-12-07, probe at
// hidden_files/ember-addon-measure-2026-12-07/): in a production-shaped
// addon every live addon/ module graded file SAFE with its symbols
// SAFE (12 false SAFEs, including the test-support helper and a util
// imported only by a component). Knip treats the same surface as
// production entries (`addon/**/*.{js,ts,gjs,gts}` plus
// `addon-test-support/**/*`, packages/knip/src/plugins/ember/index.ts,
// `production`), and its addon test is the `ember-addon` keyword in
// package.json (`isAddon`). The gate here is that keyword, per package
// (emberAddonDirs, same walk) — NOT the ember dependency: an Ember app
// declares ember-source too, and a stray addon/ directory inside an
// app is ordinary code (the probe's Ember-app control still surfaces
// SAFE). A v1 addon always declares ember-cli as a devDependency, so
// the ember.json pack (dep-gated) applies to its app/ re-exports and
// the ember-addon.json pack (keyword-gated, same signal) keeps the
// addon symbols; the keyword gate only decides the file entry. A genuinely dead addon
// module (an unreferenced component or util) is hidden by the gate —
// the same accepted trade-off as routes/ (batch 56), recorded in the
// batch log. The `app/` re-export import edge is deliberately NOT
// resolved to addon/ (no alias rule): the gate, not the edge, is what
// keeps directly-consumed addon modules live, and resolving it would
// change no grade. v2 addons have no addon/ directory (src/ +
// package.json exports) — a separate surface, measure first.
const EMBER_ADDON_KEYWORD = 'ember-addon';
const EMBER_ADDON_DIR_PATTERN = /(^|\/)addon\//;
const EMBER_ADDON_TEST_SUPPORT_PATTERN = /(^|\/)addon-test-support\//;

// Nuxt framework-resolved files (batch 114): Nuxt loads route
// middleware and plugins by filename (top-level and */index files
// only — a nested non-index file is never registered), local
// modules from modules/ (modules/*.ts and modules/*/index.ts
// auto-register), router.options by path, global components from
// components/global/, and the Nitro server directories
// (server/api, server/routes, server/middleware, server/plugins,
// server/tasks, recursive) — so nothing in the repo imports them.
// Measured before gating (research 2026-12-16, probe at
// hidden_files/nuxt-measure-2026-12-16/): 15 live files graded
// file SAFE across a Nuxt 4 (app/ srcDir) and a Nuxt 3 (root
// srcDir) package, plus 2 import cascades from dead-graded entry
// files; a --fix would delete live middleware, plugins and API
// routes. The gate is per package (nuxtDirs, same walk as batches
// 55/56/59/60/63): a nuxt / nuxt-nightly dependency or a
// nuxt.config.* file. The same directory shapes in a plain
// package are ordinary code and surface as SAFE. Registration
// goes through configEntryFiles / configEntryDirs under the
// nuxt kind (not a path pattern in looksLikeEntry), because the
// directories depend on the package's srcDir: app/ when it holds
// srcDir markers (Nuxt 4), the package root otherwise (Nuxt 3,
// whose app/ holds only router.options). The frameworks/nuxt.json
// pack receives the same registrations as entry patterns, so a
// file and its symbols never split. Auto-imported
// composables/utils names are deliberately NOT registered here:
// Nuxt credits them by name, so an unused candidate must still
// surface — that is a name-credit mechanism (batch 115, in
// src/graph.js, which has the parsed exports the name map needs;
// this file only records the packages and their srcDirs).
const NUXT_DEPS = new Set(['nuxt', 'nuxt-nightly']);
const NUXT_JS_EXTS = new Set(['.js', '.jsx', '.ts', '.tsx', '.mts', '.cts', '.mjs', '.cjs']);
const NUXT_SRCDIR_MARKER_DIRS = ['pages', 'components', 'composables', 'middleware', 'plugins', 'layouts', 'utils', 'assets'];
const NUXT_SERVER_ENTRY_DIRS = ['api', 'routes', 'middleware', 'plugins', 'tasks'];

// Nuxt config reading (batch 116, step 3 of the 2026-12-16 Nuxt
// measurement): batches 114/115 used only the conventional
// directories, so a file named only by nuxt.config — a nested
// plugin in `plugins`, a local module in `modules`, a
// `serverHandlers` handler outside server/api/, a nested
// composable under an `imports.dirs` glob, a page under a custom
// `dir.pages` — graded REVIEW through the string net instead of
// live (probe d-nuxt-config + a-nuxt4's only-config plugin). The
// config object is read through the same composed-object reader
// as vercel.ts (jsConfigContext + resolveObjectEntries: same-file
// and one-hop imported objects, spreads, constants), in the
// documented shapes: `export default defineNuxtConfig({...})`,
// `export default {...}`, an identifier bound to a same-file
// object, and the CommonJS forms. Only the exported config
// object is read — a `plugins` key in some other object, an env
// value or a comment registers nothing. Values that are not
// statically readable (function calls, process.env arithmetic)
// are left unread, never guessed.
//
// Read keys: srcDir, serverDir, dir.{app,pages,layouts,
// middleware,plugins,modules}, imports.{autoImport,scan,dirs},
// nitro.imports.{autoImport,scan,dirs}, components (array form
// or { dirs }), modules (local paths only), plugins (strings
// and { src }), serverHandlers[].handler, alias,
// future.compatibilityVersion (it gates the shared/ auto-imports
// on Nuxt 3), extends (batch 117: layer sources — local paths,
// [spec, options] pairs and workspace package names; remote
// schemes name no local directory and resolve to nothing), and
// $meta.name (batch 117: the layer's #layers/<name> alias).
// Path resolution lives in the registration block below, next
// to the srcDir rule it shares.
function nuxtConfigObject(text, dir) {
  const ctx = jsConfigContext(text, dir);
  const clean = ctx.clean;
  let expr = null;
  const call = clean.match(/\bdefineNuxtConfig\s*\(\s*([{\w$])/);
  if (call) {
    if (call[1] === '{') {
      const open = call.index + call[0].length - 1;
      const close = matchingBrace(clean, open);
      if (close >= 0) expr = clean.slice(open, close + 1);
    } else {
      const ident = clean.slice(call.index + call[0].length - 1).match(/^[A-Za-z_$][\w$]*/);
      if (ident) expr = ident[0];
    }
  }
  if (!expr) {
    const def = clean.match(/\bexport\s+default\s*\{/);
    if (def) {
      const open = def.index + def[0].length - 1;
      const close = matchingBrace(clean, open);
      if (close >= 0) expr = clean.slice(open, close + 1);
    }
  }
  if (!expr) {
    const named = clean.match(/\bexport\s+default\s+([A-Za-z_$][\w$]*)\s*;/);
    if (named && ctx.objects.has(named[1])) expr = named[1];
  }
  if (!expr) {
    const cjs = clean.match(/\bmodule\.exports\s*=\s*([{\w$])/);
    if (cjs) {
      if (cjs[1] === '{') {
        const open = cjs.index + cjs[0].length - 1;
        const close = matchingBrace(clean, open);
        if (close >= 0) expr = clean.slice(open, close + 1);
      } else {
        const ident = clean.slice(cjs.index + cjs[0].length - 1).match(/^[A-Za-z_$][\w$]*/);
        if (ident) expr = ident[0];
      }
    }
  }
  if (!expr) return null;
  return resolveObjectEntries(expr, ctx, 0);
}

function nuxtStringValue(entry) {
  if (!entry) return '';
  return vercelCommandValues(entry.expr, entry.ctx.constants, 0, entry.ctx)[0] || '';
}

function nuxtBoolValue(entry) {
  if (!entry) return null;
  const e = String(entry.expr || '').trim();
  if (e === 'true') return true;
  if (e === 'false') return false;
  return null;
}

// The items of an array expression, each as { expr, ctx } in the
// entry shape resolveObjectEntries returns. Null when the
// expression is not a readable array literal.
function nuxtArrayItems(entry) {
  if (!entry) return null;
  let e = String(entry.expr || '').trim().replace(/;$/, '').trim();
  if (!e.startsWith('[') || !e.endsWith(']')) return null;
  const inner = e.slice(1, -1);
  if (!inner.trim()) return [];
  return splitTopLevelExpr(inner, [','])
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => ({ expr: part, ctx: entry.ctx }));
}

// A string spec from an array item: a string literal / constant,
// or the first element of a [spec, options] pair (the modules
// shape). '' when the item names no static string.
function nuxtSpecValue(item) {
  const direct = nuxtStringValue(item);
  if (direct) return direct;
  const pair = nuxtArrayItems(item);
  if (pair && pair.length) return nuxtStringValue(pair[0]);
  return '';
}

function nuxtConfigValues(text, dir) {
  const out = {
    srcDir: '', serverDir: '',
    dir: {},
    importsDirs: [], nitroImportsDirs: [],
    autoImport: true, scan: true,
    serverAutoImport: null, serverScan: null,
    componentsDirs: null,
    modules: [], plugins: [], serverHandlers: [],
    aliases: new Map(),
    compatVersion: null,
    extends: [],
    metaName: '',
  };
  const entries = nuxtConfigObject(text, dir);
  if (!entries) return out;
  out.srcDir = nuxtStringValue(entries.get('srcDir')).trim();
  out.serverDir = nuxtStringValue(entries.get('serverDir')).trim();
  const dirEntry = entries.get('dir');
  const dirMap = dirEntry ? resolveObjectEntries(dirEntry.expr, dirEntry.ctx, 0) : null;
  if (dirMap) {
    for (const key of ['app', 'pages', 'layouts', 'middleware', 'plugins', 'modules', 'assets', 'public']) {
      const value = nuxtStringValue(dirMap.get(key)).trim();
      if (value) out.dir[key] = value;
    }
  }
  const readImports = (holder, isServer) => {
    if (!holder) return;
    const auto = nuxtBoolValue(holder.get('autoImport'));
    const scan = nuxtBoolValue(holder.get('scan'));
    if (isServer) {
      if (auto !== null) out.serverAutoImport = auto;
      if (scan !== null) out.serverScan = scan;
    } else {
      if (auto !== null) out.autoImport = auto;
      if (scan !== null) out.scan = scan;
    }
    const dirs = nuxtArrayItems(holder.get('dirs'));
    if (dirs) {
      for (const item of dirs) {
        const spec = nuxtStringValue(item).trim();
        if (spec) (isServer ? out.nitroImportsDirs : out.importsDirs).push(spec);
      }
    }
  };
  const importsEntry = entries.get('imports');
  readImports(importsEntry ? resolveObjectEntries(importsEntry.expr, importsEntry.ctx, 0) : null, false);
  const nitroEntry = entries.get('nitro');
  const nitroMap = nitroEntry ? resolveObjectEntries(nitroEntry.expr, nitroEntry.ctx, 0) : null;
  const nitroImports = nitroMap ? nitroMap.get('imports') : null;
  readImports(nitroImports ? resolveObjectEntries(nitroImports.expr, nitroImports.ctx, 0) : null, true);
  const componentsEntry = entries.get('components');
  if (componentsEntry) {
    let dirsItems = nuxtArrayItems(componentsEntry);
    if (!dirsItems) {
      const map = resolveObjectEntries(componentsEntry.expr, componentsEntry.ctx, 0);
      dirsItems = map ? nuxtArrayItems(map.get('dirs')) : null;
    }
    if (dirsItems) {
      out.componentsDirs = [];
      for (const item of dirsItems) {
        const spec = nuxtStringValue(item).trim();
        if (spec) {
          out.componentsDirs.push({ path: spec, prefix: '', pathPrefix: true, global: false });
          continue;
        }
        const map = resolveObjectEntries(item.expr, item.ctx, 0);
        if (!map) continue;
        const p = nuxtStringValue(map.get('path')).trim();
        if (!p) continue;
        out.componentsDirs.push({
          path: p,
          prefix: nuxtStringValue(map.get('prefix')).trim(),
          pathPrefix: nuxtBoolValue(map.get('pathPrefix')) !== false,
          global: nuxtBoolValue(map.get('global')) === true,
        });
      }
    }
  }
  const moduleItems = nuxtArrayItems(entries.get('modules'));
  if (moduleItems) {
    for (const item of moduleItems) {
      const spec = nuxtSpecValue(item).trim();
      if (spec) out.modules.push(spec);
    }
  }
  const pluginItems = nuxtArrayItems(entries.get('plugins'));
  if (pluginItems) {
    for (const item of pluginItems) {
      const spec = nuxtStringValue(item).trim();
      if (spec) { out.plugins.push(spec); continue; }
      const map = resolveObjectEntries(item.expr, item.ctx, 0);
      const src = map ? nuxtStringValue(map.get('src')).trim() : '';
      if (src) out.plugins.push(src);
    }
  }
  const handlerItems = nuxtArrayItems(entries.get('serverHandlers'));
  if (handlerItems) {
    for (const item of handlerItems) {
      const map = resolveObjectEntries(item.expr, item.ctx, 0);
      const handler = map ? nuxtStringValue(map.get('handler')).trim() : '';
      if (handler) out.serverHandlers.push(handler);
    }
  }
  const aliasEntry = entries.get('alias');
  const aliasMap = aliasEntry ? resolveObjectEntries(aliasEntry.expr, aliasEntry.ctx, 0) : null;
  if (aliasMap) {
    for (const [key, value] of aliasMap) {
      let spec = nuxtStringValue(value).trim();
      if (!spec) {
        // The documented computed form:
        // fileURLToPath(new URL('./assets/images', import.meta.url))
        const url = String(value.expr || '').match(/new\s+URL\(\s*(['"])((?:\\.|(?!\1)[\s\S])*)\1/);
        if (url) spec = url[2];
      }
      if (spec && key) out.aliases.set(key, spec);
    }
  }
  const futureEntry = entries.get('future');
  const futureMap = futureEntry ? resolveObjectEntries(futureEntry.expr, futureEntry.ctx, 0) : null;
  const compat = futureMap ? futureMap.get('compatibilityVersion') : null;
  if (compat) {
    const n = parseInt(String(compat.expr || '').trim(), 10);
    if (Number.isFinite(n)) out.compatVersion = n;
  }
  // Layer sources (batch 117): a single string, or an array of
  // strings and [spec, options] pairs — the c12 extends shapes.
  const extendsEntry = entries.get('extends');
  if (extendsEntry) {
    const single = nuxtStringValue(extendsEntry).trim();
    if (single) {
      out.extends.push(single);
    } else {
      const items = nuxtArrayItems(extendsEntry);
      if (items) {
        for (const item of items) {
          const spec = nuxtSpecValue(item).trim();
          if (spec) out.extends.push(spec);
        }
      }
    }
  }
  const metaEntry = entries.get('$meta');
  const metaMap = metaEntry ? resolveObjectEntries(metaEntry.expr, metaEntry.ctx, 0) : null;
  if (metaMap) out.metaName = nuxtStringValue(metaMap.get('name')).trim();
  return out;
}

// Nuxt module runtime registrations (batch 117, measured in
// hidden_files/nuxt-layers-modules-measure-2026-12-17/): a
// module registers runtime files by calling @nuxt/kit
// utilities in its setup — addPlugin, addServerHandler,
// addServerPlugin, addRouteMiddleware, addComponent,
// addComponentsDir, addImports, addImportsDir,
// addServerImports, addServerImportsDir, addServerScanDir,
// addTemplate / addPluginTemplate (nuxt.com module recipes).
// Paths resolve through createResolver(import.meta.url), so
// they anchor at the module file, never at the app. Before
// this batch the entry forms graded REVIEW through the
// string net at best and the name forms (imports dirs,
// components dirs, server imports) graded SAFE. The gate is
// the kit import: only names imported from '@nuxt/kit' or
// 'nuxt/kit' count, so a same-named local function registers
// nothing, and a commented-out call registers nothing (the
// config context blanks comments). Path expressions read:
// resolver.resolve('...') and a destructured resolve('...'),
// createResolver(import.meta.url).resolve('...'),
// fileURLToPath(new URL('...', import.meta.url)), a plain
// string or same-file constant (relative paths anchor at the
// module file; ~/ @/ # forms return as specs for the caller
// to resolve through the consuming package's aliases), and
// join(dirVar, ...) over a dirname(fileURLToPath(...))
// binding. Anything else is left unread, never guessed.
// Returns null when the file imports no kit registration
// name; otherwise { entries, imports, serverImports,
// components, componentsDirs, importsDirs,
// serverImportsDirs, serverScanDirs } with unresolved
// { abs } / { spec } path forms — resolution to real files
// and consumer assignment live in the registration block.
const NUXT_KIT_NAMES = new Set([
  'addPlugin', 'addServerHandler', 'addServerPlugin', 'addRouteMiddleware',
  'addComponent', 'addComponentsDir', 'addImports', 'addImportsDir',
  'addServerImports', 'addServerImportsDir', 'addServerScanDir',
  'addTemplate', 'addPluginTemplate',
]);

function nuxtModuleRegistrations(text, file) {
  const ctx = jsConfigContext(text, path.dirname(file));
  const kitLocals = new Map();
  let kitNamespace = null;
  for (const [local, binding] of ctx.imports) {
    if (binding.spec !== '@nuxt/kit' && binding.spec !== 'nuxt/kit') continue;
    if (binding.name === '*') kitNamespace = local;
    else if (NUXT_KIT_NAMES.has(binding.name)) kitLocals.set(local, binding.name);
  }
  if (!kitLocals.size && !kitNamespace) return null;
  const clean = ctx.clean;
  const moduleDir = path.dirname(file);
  const resolverVars = new Set();
  const resolveFns = new Set();
  const dirVars = new Set();
  for (const m of clean.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*createResolver\s*\(\s*import\.meta\.url\s*\)/g)) {
    resolverVars.add(m[1]);
  }
  for (const m of clean.matchAll(/\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*createResolver\s*\(\s*import\.meta\.url\s*\)/g)) {
    for (const part of m[1].split(',')) {
      const pair = part.trim().match(/^resolve(?:\s*:\s*([A-Za-z_$][\w$]*))?$/);
      if (pair) resolveFns.add(pair[1] || 'resolve');
    }
  }
  for (const m of clean.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*dirname\s*\(\s*fileURLToPath\s*\(\s*import\.meta\.url\s*\)\s*\)/g)) {
    dirVars.add(m[1]);
  }
  const resolvePathExpr = (expr) => {
    const e = String(expr || '').trim().replace(/;$/, '').trim();
    if (!e) return null;
    let m = e.match(/^(?:createResolver\s*\(\s*import\.meta\.url\s*\)|([A-Za-z_$][\w$]*))\.resolve\s*\(([\s\S]*)\)$/);
    if (m && (!m[1] || resolverVars.has(m[1]))) {
      const inner = nuxtStringValue({ expr: m[2], ctx }).trim();
      return inner ? { abs: path.resolve(moduleDir, inner) } : null;
    }
    m = e.match(/^([A-Za-z_$][\w$]*)\s*\(([\s\S]*)\)$/);
    if (m && resolveFns.has(m[1])) {
      const inner = nuxtStringValue({ expr: m[2], ctx }).trim();
      return inner ? { abs: path.resolve(moduleDir, inner) } : null;
    }
    m = e.match(/new\s+URL\(\s*(['"])((?:\\.|(?!\1)[\s\S])*)\1\s*,\s*import\.meta\.url\s*\)/);
    if (m) return { abs: path.resolve(moduleDir, m[2]) };
    m = e.match(/^(?:path\s*\.\s*)?join\s*\(([\s\S]*)\)$/);
    if (m) {
      const parts = splitTopLevelExpr(m[1], [',']).map((s) => s.trim()).filter(Boolean);
      if (parts.length && dirVars.has(parts[0])) {
        const segs = [];
        for (const part of parts.slice(1)) {
          const value = nuxtStringValue({ expr: part, ctx }).trim();
          if (!value) return null;
          segs.push(value);
        }
        return { abs: path.join(moduleDir, ...segs) };
      }
      return null;
    }
    const str = nuxtStringValue({ expr: e, ctx }).trim();
    if (!str) return null;
    if (/^(?:~|@|#)/.test(str)) return { spec: str };
    return { abs: path.resolve(moduleDir, str) };
  };
  const calls = [];
  const collect = (kitName, argText) => {
    calls.push({
      kitName,
      args: splitTopLevelExpr(argText, [',']).map((s) => s.trim()).filter(Boolean),
    });
  };
  for (const [local, kitName] of kitLocals) {
    const re = new RegExp(`\\b${local}\\s*\\(`, 'g');
    let m;
    while ((m = re.exec(clean))) {
      if (m.index > 0 && clean[m.index - 1] === '.') continue;
      const open = m.index + m[0].length - 1;
      const close = matchingParen(clean, open);
      if (close < 0) continue;
      collect(kitName, clean.slice(open + 1, close));
      re.lastIndex = close + 1;
    }
  }
  if (kitNamespace) {
    const re = new RegExp(`\\b${kitNamespace}\\s*\\.\\s*([A-Za-z_$][\\w$]*)\\s*\\(`, 'g');
    let m;
    while ((m = re.exec(clean))) {
      if (!NUXT_KIT_NAMES.has(m[1])) continue;
      const open = m.index + m[0].length - 1;
      const close = matchingParen(clean, open);
      if (close < 0) continue;
      collect(m[1], clean.slice(open + 1, close));
      re.lastIndex = close + 1;
    }
  }
  const regs = {
    entries: [], imports: [], serverImports: [], components: [],
    componentsDirs: [], importsDirs: [], serverImportsDirs: [], serverScanDirs: [],
  };
  const objOf = (arg) => (arg ? resolveObjectEntries(arg, ctx, 0) : null);
  const pathField = (map, key) => {
    const entry = map && map.get(key);
    return entry ? resolvePathExpr(entry.expr) : null;
  };
  const strField = (map, key) => {
    const entry = map && map.get(key);
    return entry ? nuxtStringValue(entry).trim() : '';
  };
  const objectItems = (arg) => {
    if (!arg) return [];
    const items = nuxtArrayItems({ expr: arg, ctx });
    if (items) return items.map((item) => objOf(item.expr)).filter(Boolean);
    const single = objOf(arg);
    return single ? [single] : [];
  };
  for (const call of calls) {
    const [a0, a1] = call.args;
    if (call.kitName === 'addPlugin' || call.kitName === 'addServerPlugin') {
      const map = objOf(a0);
      const resolved = map ? pathField(map, 'src') : resolvePathExpr(a0);
      if (resolved) {
        regs.entries.push({
          resolved,
          label: call.kitName === 'addPlugin' ? 'plugin' : 'server plugin',
          server: call.kitName === 'addServerPlugin',
        });
      }
    } else if (call.kitName === 'addServerHandler') {
      const resolved = pathField(objOf(a0), 'handler');
      if (resolved) regs.entries.push({ resolved, label: 'server handler', server: true });
    } else if (call.kitName === 'addRouteMiddleware') {
      const map = objOf(a0);
      const resolved = map ? pathField(map, 'path') : resolvePathExpr(a1 || a0);
      if (resolved) regs.entries.push({ resolved, label: 'route middleware' });
    } else if (call.kitName === 'addTemplate' || call.kitName === 'addPluginTemplate') {
      const resolved = pathField(objOf(a0), 'src');
      if (resolved) regs.entries.push({ resolved, label: 'template' });
    } else if (call.kitName === 'addComponent') {
      for (const map of objectItems(a0)) {
        const name = strField(map, 'name');
        const resolved = pathField(map, 'filePath');
        if (name && resolved) {
          regs.components.push({ name, exportName: strField(map, 'export') || 'default', resolved });
        }
      }
    } else if (call.kitName === 'addComponentsDir') {
      const map = objOf(a0);
      if (map) {
        const resolved = pathField(map, 'path');
        if (resolved) {
          regs.componentsDirs.push({
            resolved,
            prefix: strField(map, 'prefix'),
            pathPrefix: nuxtBoolValue(map.get('pathPrefix')) !== false,
            global: nuxtBoolValue(map.get('global')) === true,
          });
        }
      } else {
        const resolved = resolvePathExpr(a0);
        if (resolved) regs.componentsDirs.push({ resolved, prefix: '', pathPrefix: true, global: false });
      }
    } else if (call.kitName === 'addImports' || call.kitName === 'addServerImports') {
      const target = call.kitName === 'addImports' ? regs.imports : regs.serverImports;
      for (const map of objectItems(a0)) {
        const name = strField(map, 'name');
        const resolved = pathField(map, 'from');
        if (name && resolved) target.push({ name: strField(map, 'as') || name, local: name, resolved });
      }
    } else if (call.kitName === 'addImportsDir') {
      const resolved = resolvePathExpr(a0);
      if (resolved) regs.importsDirs.push(resolved);
    } else if (call.kitName === 'addServerImportsDir') {
      const resolved = resolvePathExpr(a0);
      if (resolved) regs.serverImportsDirs.push(resolved);
    } else if (call.kitName === 'addServerScanDir') {
      const resolved = resolvePathExpr(a0);
      if (resolved) regs.serverScanDirs.push(resolved);
    }
  }
  return regs;
}

function looksLikeEntry(rel, abs, pkgEntries, isNextJs, isRouteFramework, isRemix, isSvelteKit, isEmber, isEmberAddon, configEntryReason) {
  if (pkgEntries.has(abs)) return { entry: true, reason: pkgEntries.get(abs) };
  const posixRel = toPosix(rel);
  const base = path.basename(abs, path.extname(abs)).toLowerCase();
  if (ENTRY_BASENAMES.has(base)) return { entry: true, reason: `entry basename "${base}"` };
  // Entry patterns are tested against the repo-relative path ONLY.
  // Testing the absolute path too matched the checkout's parent
  // directories: a repo cloned under /app/, /examples/, /pages/,
  // /scripts/ or /tools/ had EVERY file marked as an entry, so no
  // dead code was ever reported for it.
  // Next.js route directories (batch 54, per package since batch 55):
  // pages/ and app/ are entry points only when the file's nearest
  // package is Next.js (isNextJs) — see NEXT_ROUTE_DIR_PATTERN above.
  // File-based-routing directories (batch 56, same per-package rule):
  // routes/ is an entry point only when the file's nearest package
  // is a SvelteKit / Remix / Ember app (isRouteFramework). SvelteKit
  // precision (batch 60): only +-prefixed files under routes/ are
  // route modules — a plain helper is an ordinary module, not an
  // entry, so it falls through to the patterns below (and to the
  // normal import graph). Remix / Ember keep the whole-directory
  // rule: they resolve every file under routes/ by path.
  if (isNextJs && NEXT_ROUTE_DIR_PATTERN.test(posixRel)) return { entry: true, reason: `matches entry pattern ${NEXT_ROUTE_DIR_PATTERN}` };
  if (isRouteFramework && ROUTES_DIR_PATTERN.test(posixRel)) {
    if (!isSvelteKit || path.basename(abs).startsWith('+')) return { entry: true, reason: `matches entry pattern ${ROUTES_DIR_PATTERN}` };
  }
  if (isRemix && REMIX_ENTRY_FILE_PATTERN.test(posixRel)) return { entry: true, reason: `matches entry pattern ${REMIX_ENTRY_FILE_PATTERN}` };
  // SvelteKit framework-loaded files (batch 63): hooks / params /
  // instrumentation are loaded by the framework by path, never
  // imported — only when the file's nearest package is a SvelteKit
  // app (isSvelteKit). The same filenames in a plain package are
  // ordinary code and fall through to the patterns below.
  if (isSvelteKit && SVELTEKIT_ENTRY_FILE_PATTERN.test(posixRel)) return { entry: true, reason: `matches entry pattern ${SVELTEKIT_ENTRY_FILE_PATTERN}` };
  // Ember resolver-loaded modules (batch 63): every module under
  // the app-pattern directories, plus the app shell files, is
  // loaded by the resolver by path — only when the file's nearest
  // package is an Ember package (isEmber). `app/routes/` is already
  // covered by the routes/ gate above; `app/utils/` is ordinary
  // code and falls through.
  if (isEmber && (EMBER_RESOLVER_DIR_PATTERN.test(posixRel) || EMBER_ENTRY_FILE_PATTERN.test(posixRel))) {
    const re = EMBER_RESOLVER_DIR_PATTERN.test(posixRel) ? EMBER_RESOLVER_DIR_PATTERN : EMBER_ENTRY_FILE_PATTERN;
    return { entry: true, reason: `matches entry pattern ${re}` };
  }
  // Ember addon modules (batch 65): every file under addon/ and
  // addon-test-support/ is the addon's public surface, imported by
  // host apps and their tests through the addon namespace — only
  // when the file's nearest package declares itself an addon
  // (isEmberAddon, the `ember-addon` keyword). The same directories
  // in a plain package or an Ember app are ordinary code and fall
  // through to the patterns below.
  if (isEmberAddon && (EMBER_ADDON_DIR_PATTERN.test(posixRel) || EMBER_ADDON_TEST_SUPPORT_PATTERN.test(posixRel))) {
    const re = EMBER_ADDON_DIR_PATTERN.test(posixRel) ? EMBER_ADDON_DIR_PATTERN : EMBER_ADDON_TEST_SUPPORT_PATTERN;
    return { entry: true, reason: `matches entry pattern ${re}` };
  }
  // Config-directory entries (batch 79): a file in a directory a
  // config names (Netlify functions, Pages functions, Drizzle schema)
  // is loaded by the framework by path, never imported — only when a
  // config file actually names that directory (configEntryReason).
  // The reason names the config, so the finding reads as an entry
  // point with its evidence instead of a bare pattern match.
  if (configEntryReason) return { entry: true, reason: configEntryReason };
  for (const re of ENTRY_PATTERNS) {
    if (re.test(posixRel)) return { entry: true, reason: `matches entry pattern ${re}` };
  }
  let src = '';
  try { src = fs.readFileSync(abs, 'utf8'); } catch (_) { return { entry: false, reason: '' }; }
  if (src.startsWith('#!')) return { entry: true, reason: 'has a shebang (CLI script)' };
  if (/__name__\s*==\s*['"]__main__['"]/.test(src)) return { entry: true, reason: 'runnable script (if __name__ == "__main__")' };
  if (/require\.main\s*===\s*module/.test(src)) return { entry: true, reason: 'runnable script (require.main === module)' };
  if (/public\s+static\s+void\s+main\s*\(\s*String\s*\[/.test(src)) return { entry: true, reason: 'has a main() method (Java entry point)' };
  return { entry: false, reason: '' };
}

const APP_FRAMEWORK_DEPS = new Set([
  'next', 'nuxt', 'gatsby', 'astro', '@angular/core', '@sveltejs/kit',
  '@remix-run/node', 'ember-source',
]);

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (_) { return null; }
}

function pyprojectHasProjectName(text) {
  if (!text || !text.includes('[project]')) return false;
  const section = text.slice(text.indexOf('[project]'));
  return /^\s*name\s*=\s*["'][^"']+["']/m.test(section);
}

/**
 * Config-declared Python package roots (batch 67): a pyproject.toml may
 * put the importable package under a directory other than the manifest
 * root or src/ — maturin `python-source`, setuptools `packages.find
 * where`, setuptools `package-dir`, hatch `packages`, poetry `packages
 * ... from`. Those dirs are extra import-root candidates in graph.js
 * resolvePyModule, after the flat form and before the src/ fallback.
 * A dir is returned only when the config actually declares it: no
 * config means no candidate — a bare `python/` dir with no declaration
 * resolves nothing (the blind-guess control in
 * fixtures/py-package-dirs). `.` and `src` are never returned: `.` is
 * the flat candidate already, `src` is the existing fallback.
 *
 * TOML is read with section-scoped regexes, the same approach as
 * pyprojectHasProjectName — no TOML dependency. A malformed or
 * unrecognised value is skipped, never guessed.
 */
function tomlSectionLines(text, header) {
  if (!text) return null;
  const lines = text.split('\n');
  let inSection = false;
  const out = [];
  for (const line of lines) {
    const m = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (m) {
      if (inSection) break;
      inSection = m[1].trim() === header;
      continue;
    }
    if (inSection) out.push(line);
  }
  return inSection ? out : null;
}

function quotedStrings(s) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'/g;
  let m;
  while ((m = re.exec(s)) !== null) out.push(m[1] !== undefined ? m[1] : m[2]);
  return out;
}

function cleanPyPackageRoot(v) {
  if (typeof v !== 'string') return null;
  const t = v.trim().replace(/\/+$/, '');
  if (!t || t === '.' || t === 'src') return null;
  if (t.startsWith('/') || t.includes('\\') || /(^|\/)\.\.(\/|$)/.test(t)) return null;
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.\-/]*$/.test(t)) return null;
  return t;
}

function pyPackageRootsFromPyproject(text) {
  const roots = [];
  const seen = new Set();
  const add = (v) => {
    const c = cleanPyPackageRoot(v);
    if (c && !seen.has(c)) { seen.add(c); roots.push(c); }
  };
  if (!text) return roots;
  // Maturin: [tool.maturin] python-source = "python" (pydantic-core).
  const maturin = tomlSectionLines(text, 'tool.maturin');
  if (maturin) {
    const m = maturin.join('\n').match(/^\s*python-source\s*=\s*(.+)$/m);
    if (m) add(quotedStrings(m[1])[0]);
  }
  // Setuptools: [tool.setuptools.packages.find] where = ["python", ...]
  // (a list, usually one line; a bare string is accepted defensively).
  // No `where` means the project root — flat layout, no candidate.
  const find = tomlSectionLines(text, 'tool.setuptools.packages.find');
  if (find) {
    const body = find.join('\n');
    const list = body.match(/where\s*=\s*\[([\s\S]*?)\]/);
    if (list) {
      for (const v of quotedStrings(list[1])) add(v);
    } else {
      const single = body.match(/where\s*=\s*(.+)$/m);
      if (single) add(quotedStrings(single[1])[0]);
    }
  }
  // Setuptools: [tool.setuptools] package-dir = {"" = "python"} — only
  // the "" (root) mapping is an import root; per-package mappings name
  // a package, not a root, and are ignored.
  const setuptools = tomlSectionLines(text, 'tool.setuptools');
  if (setuptools) {
    const body = setuptools.join('\n');
    const table = body.match(/package-dir\s*=\s*\{([^}]*)\}/);
    if (table) {
      const qs = quotedStrings(table[1]);
      for (let i = 0; i + 1 < qs.length; i += 2) {
        if (qs[i] === '') add(qs[i + 1]);
      }
    }
  }
  // Hatch: [tool.hatch.build(.targets.wheel)] packages = ["dir/pkg"] —
  // the package dir is the parent of each listed package path.
  for (const header of ['tool.hatch.build.targets.wheel', 'tool.hatch.build']) {
    const sec = tomlSectionLines(text, header);
    if (!sec) continue;
    const list = sec.join('\n').match(/packages\s*=\s*\[([\s\S]*?)\]/);
    if (!list) continue;
    for (const p of quotedStrings(list[1])) {
      const slash = p.lastIndexOf('/');
      if (slash > 0) add(p.slice(0, slash));
    }
  }
  // Poetry: [tool.poetry] packages = [{include = "x", from = "lib"}] —
  // each `from` is a package dir.
  const poetry = tomlSectionLines(text, 'tool.poetry');
  if (poetry) {
    const list = poetry.join('\n').match(/packages\s*=\s*\[([\s\S]*?)\]/);
    if (list) {
      const re = /from\s*=\s*"([^"]*)"|from\s*=\s*'([^']*)'/g;
      let m;
      while ((m = re.exec(list[1])) !== null) add(m[1] !== undefined ? m[1] : m[2]);
    }
  }
  return roots;
}

function iniSectionLines(text, header) {
  if (!text) return null;
  const lines = text.split('\n');
  let inSection = false;
  const out = [];
  for (const line of lines) {
    const m = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (m) {
      if (inSection) break;
      inSection = m[1].trim() === header;
      continue;
    }
    if (inSection) out.push(line);
  }
  return inSection ? out : null;
}

/**
 * setup.cfg package dirs (batch 67): [options] package_dir maps the
 * root package (empty key) to a directory, and
 * [options.packages.find] where names the search dir. Same rules as
 * the pyproject parser: only a declared dir is a candidate.
 */
function pyPackageRootsFromSetupCfg(text) {
  const roots = [];
  const seen = new Set();
  const add = (v) => {
    const c = cleanPyPackageRoot(v);
    if (c && !seen.has(c)) { seen.add(c); roots.push(c); }
  };
  if (!text) return roots;
  const options = iniSectionLines(text, 'options');
  if (options) {
    const body = options.join('\n');
    const m = body.match(/^[ \t]*package_dir[ \t]*=[ \t]*(.*(?:\n[ \t]+.*)*)/m);
    if (m) {
      for (const line of m[1].split('\n')) {
        const kv = line.match(/^[ \t]*=[ \t]*([^\s#]+)/);
        if (kv) add(kv[1]);
      }
    }
  }
  const find = iniSectionLines(text, 'options.packages.find');
  if (find) {
    const m = find.join('\n').match(/^[ \t]*where[ \t]*=[ \t]*(.+)$/m);
    if (m) {
      for (const tok of m[1].split(/[,\s]+/)) add(tok);
    }
  }
  return roots;
}

function setupHasName(file, text) {
  if (!text) return false;
  if (file.endsWith('setup.py')) return /\bname\s*=\s*["'][^"']+["']/.test(text);
  return /\[metadata\][\s\S]*?^\s*name\s*=\s*\S/m.test(text);
}

/**
 * Config-directory entries (batch 79): files loaded by convention
 * from a directory named in a config — Netlify functions, Cloudflare
 * Pages functions, Drizzle schema files. Knip 6.52.0–6.54.0 added
 * entry patterns for the same shapes; deadcode-map had none, so the
 * live files false-SAFEd (research 2026-12-10, 9 false SAFEs on the
 * probe: 3 live files + 6 live symbols). The trigger is config
 * presence, not a dependency — a repo can carry netlify.toml /
 * wrangler.toml / drizzle.config.* without the package installed,
 * and Knip's own Netlify behaviour proves config presence is the
 * working model. A bare `functions/` directory with no wrangler.toml
 * is deliberately NOT an entry: too generic a name.
 */

// Netlify functions directory (Knip packages/knip/src/plugins/
// netlify/index.ts): `[functions] directory` wins, else `[build]
// functions`, else the default `netlify/functions`. A dotted
// `functions.directory = "..."` key at the top level is the same
// table in TOML and counts too. A commented-out key never matches:
// the regexes require the key at the start of a line.
function netlifyFunctionsDir(text) {
  if (!text) return 'netlify/functions';
  const dotted = text.match(/^\s*functions\.directory\s*=\s*(.+)$/m);
  if (dotted) {
    const v = quotedStrings(dotted[1])[0];
    if (v) return v;
  }
  const fns = tomlSectionLines(text, 'functions');
  if (fns) {
    const m = fns.join('\n').match(/^\s*directory\s*=\s*(.+)$/m);
    if (m) {
      const v = quotedStrings(m[1])[0];
      if (v) return v;
    }
  }
  const build = tomlSectionLines(text, 'build');
  if (build) {
    const m = build.join('\n').match(/^\s*functions\s*=\s*(.+)$/m);
    if (m) {
      const v = quotedStrings(m[1])[0];
      if (v) return v;
    }
  }
  return 'netlify/functions';
}

// Netlify edge-functions directory (batch 85): [build]
// edge_functions, default netlify/edge-functions (Knip's netlify
// plugin reads localConfig.build?.edge_functions with the same
// default). Only the [build] section names it — there is no
// [functions]-style spelling. Comment-blanked by tomlSectionLines,
// same as netlifyFunctionsDir.
function netlifyEdgeFunctionsDir(text) {
  if (!text) return 'netlify/edge-functions';
  const build = tomlSectionLines(text, 'build');
  if (build) {
    const m = build.join('\n').match(/^\s*edge_functions\s*=\s*(.+)$/m);
    if (m) {
      const v = quotedStrings(m[1])[0];
      if (v) return v;
    }
  }
  return 'netlify/edge-functions';
}

// Netlify build commands (batch 99): `[build] command` is a shell
// command Netlify runs in Bash to build the site, `[build] ignore`
// is a shell command that decides whether to rebuild at all, and a
// `[context.<name>]` table overrides both per deploy context
// (production, deploy-preview, a branch name, ...). `[build] base`
// is the directory the commands run in; a context may override it
// too. A script only one of these commands executes is an entry
// point — the same shape as wrangler `build.command` (batch 98),
// which Netlify's older config never got. Measured before this
// batch (probe at hidden_files/netlify-build-measure-2026-12-13/):
// 23 findings, 11 SAFE — the root build script, the ignore script
// and the base-directory script graded file + symbol SAFE, so a
// `--fix` would delete live build code; path-shaped and context
// references reached only REVIEW through the string-mention net. A
// `command` in any other table ([build.environment] command = ...
// is an environment variable, not a build step) and a
// commented-out key register nothing. Returns one
// { command, base, source } per command; base is '' when unset.
function netlifyBuildCommands(text) {
  const out = [];
  if (!text) return out;
  const scopes = new Map(); // '' = [build], else the context name
  const scopeFor = (name) => {
    if (!scopes.has(name)) scopes.set(name, { base: null, commands: [] });
    return scopes.get(name);
  };
  let section = '';
  for (const rawLine of text.split('\n')) {
    const line = stripTomlComment(rawLine);
    const header = line.match(/^\s*\[\[?([^\]]+)\]\]?\s*$/);
    if (header) { section = header[1].trim(); continue; }
    const set = (scopeName, key, raw, source) => {
      const value = quotedStrings(raw)[0];
      if (typeof value !== 'string' || !value) return;
      const scope = scopeFor(scopeName);
      if (key === 'base') scope.base = value;
      else scope.commands.push({ command: value, source });
    };
    let m = section.match(/^(build|context\.([A-Za-z0-9_-]+))$/);
    if (m) {
      const key = line.match(/^\s*(command|ignore|base)\s*=\s*(.+)$/);
      if (key) set(m[2] || '', key[1], key[2], `[${section}] ${key[1]}`);
      continue;
    }
    if (!section) {
      const dotted = line.match(/^\s*(build|context\.([A-Za-z0-9_-]+))\.(command|ignore|base)\s*=\s*(.+)$/);
      if (dotted) set(dotted[2] || '', dotted[3], dotted[4], `${dotted[1]}.${dotted[3]}`);
    }
  }
  const buildBase = scopes.has('') ? scopes.get('').base : null;
  for (const [name, scope] of scopes) {
    const base = scope.base !== null ? scope.base : (buildBase || '');
    for (const c of scope.commands) out.push({ command: c.command, base, source: c.source });
  }
  return out;
}

// Netlify dev command + local plugins (batch 100): batch 99 read
// the [build] / [context.*] commands; the [dev] command (run by
// `netlify dev`) and a local [[plugins]] package were still
// unread — measured: the dev script graded file + symbol SAFE
// and the local plugin's lifecycle exports (onPreBuild /
// onSuccess, called by Netlify by name) graded SAFE. A local
// plugin is `package = "./plugins/my-plugin"` (docs.netlify.com/
// build/plugins/create-plugins/): Netlify loads the directory's
// entry file (its package.json main, else index.js) and calls
// its exported event handlers. A registry plugin name
// (`package = "netlify-plugin-..."`) names no local file and
// registers nothing; [plugins.inputs] values are inputs, not a
// package.
function netlifyDevCommands(text) {
  const out = [];
  if (!text) return out;
  let section = '';
  for (const rawLine of text.split('\n')) {
    const line = stripTomlComment(rawLine);
    const header = line.match(/^\s*\[\[?([^\]]+)\]\]?\s*$/);
    if (header) { section = header[1].trim(); continue; }
    if (section === 'dev') {
      const key = line.match(/^\s*command\s*=\s*(.+)$/);
      const value = key && quotedStrings(key[1])[0];
      if (value) out.push({ command: value, source: '[dev] command' });
    } else if (!section) {
      const dotted = line.match(/^\s*dev\.command\s*=\s*(.+)$/);
      const value = dotted && quotedStrings(dotted[1])[0];
      if (value) out.push({ command: value, source: 'dev.command' });
    }
  }
  return out;
}

function netlifyLocalPlugins(text) {
  const out = [];
  if (!text) return out;
  let section = '';
  for (const rawLine of text.split('\n')) {
    const line = stripTomlComment(rawLine);
    const header = line.match(/^\s*\[\[?([^\]]+)\]\]?\s*$/);
    if (header) { section = header[1].trim(); continue; }
    if (section !== 'plugins') continue;
    const key = line.match(/^\s*package\s*=\s*(.+)$/);
    const value = key && quotedStrings(key[1])[0];
    if (value && /^\.{1,2}\//.test(value)) out.push(value);
  }
  return out;
}

// The entry file of a local Netlify plugin directory: its
// package.json main when declared, else index.js (the documented
// shape). A package value naming a file directly registers that
// file. Returns null when nothing existing is named.
function netlifyLocalPluginEntry(dir, value) {
  const target = path.resolve(dir, value);
  if (fs.existsSync(target) && fs.statSync(target).isFile()) {
    return isCodeFile(target) ? target : null;
  }
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) return null;
  const manifest = readJson(path.join(target, 'package.json'));
  if (manifest && typeof manifest.main === 'string' && manifest.main) {
    const main = path.resolve(target, manifest.main);
    if (fs.existsSync(main) && fs.statSync(main).isFile() && isCodeFile(main)) return main;
  }
  for (const name of ['index.js', 'index.mjs', 'index.cjs', 'index.ts']) {
    const candidate = path.join(target, name);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

// Netlify Server entry file (batch 86): a project has one server,
// defined in a single file at netlify/server/index.ts (or .mts,
// .js, .mjs) — Netlify imports it once per instance and reads its
// default export plus the exported `config` object
// (docs.netlify.com/build/server/get-started/; Knip's netlify
// plugin carries the same SERVER_ENTRY). Returns the existing
// entry file under `dir`, or null. .mts joined CODE_EXTS in
// batch 90, so the documented index.mts server is covered too. A sibling
// helper (netlify/server/helper.js) is NOT an entry — only the
// index file is loaded by path; helpers live via its imports.
const NETLIFY_SERVER_ENTRY_EXTS = ['.ts', '.mts', '.js', '.mjs'];
function netlifyServerEntryFile(dir) {
  for (const ext of NETLIFY_SERVER_ENTRY_EXTS) {
    const candidate = path.join(dir, 'netlify', 'server', `index${ext}`);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

// Netlify included files (batch 87): `[functions] included_files`
// (also per-function `[functions."name"]` tables) and `[server]
// includedFiles` name glob patterns for extra files Netlify bundles
// with the function/server because the code reads them at runtime
// (docs.netlify.com/build/server/configuration/ "Included files";
// the functions key is the same mechanism). A code file matched by
// such a glob is shipped even though nothing imports it, so it is an
// entry. Knip's netlify plugin registers both keys as production
// entries (extractFunctionsConfigProperty covers the per-function
// tables); it drops `!` negations outright, but Netlify's `!` means
// "exclude", so here a negation cancels matches from its own table
// only — a file another table includes is still shipped. Returns one
// group per table occurrence: { source, include, exclude } with the
// patterns normalized (leading `/` and `./` stripped, `!` split off).
function stripTomlComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '#') return line.slice(0, i);
  }
  return line;
}

function netlifyIncludedGroups(text) {
  const groups = [];
  if (!text) return groups;
  const lines = text.split('\n');
  let section = null; // { source, key } for the current table
  for (let i = 0; i < lines.length; i++) {
    const line = stripTomlComment(lines[i]);
    const header = line.match(/^\s*\[\[?([^\]]+)\]\]?\s*$/);
    if (header) {
      const name = header[1].trim();
      if (name === 'functions' || /^functions\..+/.test(name)) {
        // Per-function table ([functions."api"]): keep the function
        // name (quotes stripped) — an inline config.includedFiles
        // in that function overrides this table's list (batch 89).
        // A glob name ("api-*") never equals a function name, so it
        // is never overridden: the conservative side.
        const fn = name === 'functions' ? null : name.slice('functions.'.length).replace(/^["']|["']$/g, '');
        section = { source: `[${name}] included_files`, key: 'included_files', server: false, fn };
      } else if (name === 'server') {
        section = { source: '[server] includedFiles', key: 'includedFiles', server: true };
      } else section = null;
      continue;
    }
    // Dotted keys at the top level name the same tables:
    // `functions.included_files = [...]`, `server.includedFiles = [...]`,
    // `functions."api".included_files = [...]`.
    let source = null;
    let value = null;
    let server = false;
    let fn = null;
    const dotted = line.match(/^\s*(functions(?:\.(?:"[^"]+"|'[^']+'|[\w-]+))?\.included_files|server\.includedFiles)\s*=\s*(.*)$/);
    if (dotted && !section) {
      source = dotted[1];
      value = dotted[2];
      server = source.startsWith('server.');
      const fnMatch = source.match(/^functions\.("[^"]+"|'[^']+'|[\w-]+)\.included_files$/);
      if (fnMatch) fn = fnMatch[1].replace(/^["']|["']$/g, '');
    } else if (section) {
      const m = line.match(new RegExp(`^\\s*${section.key}\\s*=\\s*(.*)$`));
      if (m) {
        source = section.source;
        value = m[1];
        server = section.server;
        fn = section.fn || null;
      }
    }
    if (source === null) continue;
    // Arrays may span lines; accumulate until the brackets balance.
    while (value.trimStart().startsWith('[') && (value.match(/\[/g) || []).length > (value.match(/\]/g) || []).length && i + 1 < lines.length) {
      i++;
      value += `\n${stripTomlComment(lines[i])}`;
    }
    const group = { source, server, fn, include: [], exclude: [] };
    for (const raw of quotedStrings(value)) {
      let pat = raw.trim();
      const negated = pat.startsWith('!');
      if (negated) pat = pat.slice(1).trim();
      pat = pat.replace(/^\//, '').replace(/^\.\//, '');
      if (!pat) continue;
      (negated ? group.exclude : group.include).push(pat);
    }
    if (group.include.length || group.exclude.length) groups.push(group);
  }
  return groups;
}

// Glob match for an included_files pattern against a posix path
// relative to the netlify.toml directory. Supports the shapes
// Netlify documents: `*` (within one segment), `**` (across
// segments; `a/**` is everything under a/, `**/x` is x at any
// depth including the top), `?`, and `{a,b}` alternatives. Anything
// else is literal. A pattern with no wildcard matches only itself.
const netlifyGlobCache = new Map();
function netlifyGlobMatch(pattern, relPosix) {
  const cached = netlifyGlobCache.get(pattern);
  if (cached) return cached.test(relPosix);
  let re = '^';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const close = pattern.indexOf('}', i);
      if (close === -1) re += '\\{';
      else {
        const alts = pattern.slice(i + 1, close).split(',').map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        re += `(?:${alts.join('|')})`;
        i = close;
      }
    } else re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  re += '$';
  const compiled = new RegExp(re);
  netlifyGlobCache.set(pattern, compiled);
  return compiled.test(relPosix);
}

// Netlify directory-per-function entry test (batch 85): `abs` is an
// entry when it sits directly under a first-level subdirectory of
// `dir` and is that subdirectory's entry file — named `index`, or
// named after the subdirectory (docs.netlify.com/build/functions/
// get-started/). A helper inside the subdirectory (`util.js`) or a
// file two levels down (`deep/a/b.js`) returns false.
function isNetlifyNestedEntry(abs, dir) {
  const parent = path.dirname(abs);
  if (path.dirname(parent) !== dir) return false;
  const base = path.basename(abs).replace(/\.[^.]+$/, '');
  const sub = path.basename(parent);
  return base === 'index' || base === sub;
}

// Drizzle schema values (Knip packages/knip/src/plugins/drizzle/
// index.ts): the `schema` key of a drizzle config — one path or a
// list of paths. Returns the raw values; the caller keeps the ones
// that resolve to an existing directory, and registers the code
// files a glob value matches (batch 91: the docs call `schema` a
// "glob based path to drizzle schema file(s) or folder(s)"). A
// plain file-valued schema is already a file path and is kept by
// the string mention, so it registers nothing. A variable or
// import is not a literal and yields nothing — the file then
// grades normally, never as an entry.
function drizzleSchemaValues(file, text) {
  const out = [];
  if (!text) return out;
  if (file && file.endsWith('.json')) {
    try {
      const parsed = JSON.parse(text);
      const v = parsed && parsed.schema;
      if (typeof v === 'string') out.push(v);
      else if (Array.isArray(v)) for (const s of v) if (typeof s === 'string') out.push(s);
    } catch (_) { /* unreadable config — no values */ }
    return out;
  }
  const m = text.match(/\bschema\s*:\s*(\[[^\]]*\]|"[^"]*"|'[^']*')/);
  if (!m) return out;
  for (const v of quotedStrings(m[1])) out.push(v);
  return out;
}

// Wrangler Worker entrypoints (batch 94): the `main` key of a
// wrangler.toml / wrangler.json / wrangler.jsonc — "the path to the
// entrypoint of your Worker" (Cloudflare Workers docs, Wrangler
// configuration). The top-level value and each named environment's
// override (`[env.staging] main = ...` / `"env": {"staging":
// {"main": ...}}`) are entry files: nothing imports them, and their
// named exports (Durable Object / queue / workflow classes) are
// loaded by the runtime by name, so without this they grade SAFE.
// A `main` in any other table ([vars] main = ...) is a variable,
// not an entrypoint, and a commented-out main never counts. The
// jsonc form is JSON with comments and trailing commas; both are
// stripped string-aware before parsing, so a "//" inside a string
// value survives. A main naming a package (e.g.
// "@tanstack/react-start/server-entry") resolves to no repo file
// and registers nothing — the caller only keeps existing code files.
function stripJsonc(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      out += c;
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\') { out += text[i]; i++; }
        if (i < text.length) { out += text[i]; i++; }
      }
      if (i < text.length) out += text[i];
      continue;
    }
    if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      if (i < text.length) out += '\n';
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += c;
  }
  // Trailing commas: a comma whose next non-space char closes an
  // object or array. String-aware, same walk as above.
  let cleaned = '';
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    if (c === '"') {
      cleaned += c;
      i++;
      while (i < out.length && out[i] !== '"') {
        if (out[i] === '\\') { cleaned += out[i]; i++; }
        if (i < out.length) { cleaned += out[i]; i++; }
      }
      if (i < out.length) cleaned += out[i];
      continue;
    }
    if (c === ',') {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] === '}' || out[j] === ']') continue;
    }
    cleaned += c;
  }
  return cleaned;
}

function wranglerMainValues(file, text) {
  const out = [];
  if (!text) return out;
  const add = (v) => { if (typeof v === 'string' && v && !out.includes(v)) out.push(v); };
  if (file && /\.jsonc?$/.test(file)) {
    try {
      const parsed = JSON.parse(stripJsonc(text));
      if (parsed && typeof parsed === 'object') {
        add(parsed.main);
        if (parsed.env && typeof parsed.env === 'object') {
          for (const env of Object.values(parsed.env)) {
            if (env && typeof env === 'object') add(env.main);
          }
        }
      }
    } catch (_) { /* unreadable config — no values */ }
    return out;
  }
  // TOML: top-level main (before the first table header), dotted
  // env.<name>.main, and main inside an [env.<name>] table only.
  let section = '';
  for (const line of text.split('\n')) {
    const header = line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/);
    if (header) { section = header[1].trim(); continue; }
    if (!section) {
      const dotted = line.match(/^\s*env\.[A-Za-z0-9_-]+\.main\s*=\s*(.+)$/);
      if (dotted) { add(quotedStrings(dotted[1])[0]); continue; }
      const m = line.match(/^\s*main\s*=\s*(.+)$/);
      if (m) add(quotedStrings(m[1])[0]);
    } else if (/^env\.[A-Za-z0-9_-]+$/.test(section)) {
      const m = line.match(/^\s*main\s*=\s*(.+)$/);
      if (m) add(quotedStrings(m[1])[0]);
    }
  }
  return out;
}

// Wrangler build command + static assets (batch 98): two more
// wrangler config values name code nothing imports.
// `build.command` is a shell command Wrangler runs before deploy
// (developers.cloudflare.com/workers/wrangler/configuration/:
// executed in sh/cmd, `&&` / `||` allowed), with `build.cwd` as
// its working directory — a script only that command executes is
// an entry point, the same shape as a workflow `run:` step.
// `assets.directory` is the "folder of static assets to be
// served": every code file under it is served by path, so it is
// an entry directory at any depth, like Pages `functions/`.
// Both keys are inheritable, so a per-environment override
// (`[env.staging.build]`, `"env": {"staging": {"assets": ...}}`)
// counts too. Measured before this batch (probe at
// hidden_files/wrangler-build-assets-measure-2026-12-13/): 22
// findings, 13 SAFE, 6 of them live files — root / cwd / env
// build scripts and served asset files no HTML names graded file
// SAFE, so a `--fix` would delete a live build script and live
// served JS. Knip's wrangler plugin parses the top-level
// `build.command` with `build.cwd` but reads neither the
// per-environment build nor `assets.directory`. A `command` /
// `directory` in any other table ([vars] command = ...) is a
// variable, not a build step or a served folder, and a
// commented-out key never counts — the same ruling as `main`.
// Returns one { build: { command, cwd }, assets: { directory } }
// scope per environment (top level first); missing keys are ''.
function wranglerScopes(file, text) {
  const scopes = [];
  if (!text) return scopes;
  const scope = () => {
    const s = { build: { command: '', cwd: '' }, assets: { directory: '' } };
    scopes.push(s);
    return s;
  };
  if (file && /\.jsonc?$/.test(file)) {
    try {
      const parsed = JSON.parse(stripJsonc(text));
      if (parsed && typeof parsed === 'object') {
        const read = (obj) => {
          const s = scope();
          if (obj.build && typeof obj.build === 'object') {
            if (typeof obj.build.command === 'string') s.build.command = obj.build.command;
            if (typeof obj.build.cwd === 'string') s.build.cwd = obj.build.cwd;
          }
          if (obj.assets && typeof obj.assets === 'object'
            && typeof obj.assets.directory === 'string') {
            s.assets.directory = obj.assets.directory;
          }
        };
        read(parsed);
        if (parsed.env && typeof parsed.env === 'object') {
          for (const env of Object.values(parsed.env)) {
            if (env && typeof env === 'object') read(env);
          }
        }
      }
    } catch (_) { /* unreadable config — no scopes */ }
    return scopes;
  }
  // TOML: [build] / [assets] tables, their [env.<name>.*] forms,
  // and dotted keys at the top level or inside an [env.<name>]
  // table (build.command = ..., env.staging.assets.directory).
  const byEnv = new Map();
  const scopeFor = (env) => {
    if (!byEnv.has(env)) byEnv.set(env, scope());
    return byEnv.get(env);
  };
  let section = '';
  for (const line of text.split('\n')) {
    const header = line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/);
    if (header) { section = header[1].trim(); continue; }
    const set = (env, table, key, raw) => {
      const value = quotedStrings(raw)[0];
      if (typeof value === 'string') scopeFor(env)[table][key] = value;
    };
    let m = section.match(/^(?:env\.([A-Za-z0-9_-]+)\.)?(build|assets)$/);
    if (m) {
      const key = line.match(/^\s*(command|cwd|directory)\s*=\s*(.+)$/);
      if (key && ((m[2] === 'build' && key[1] !== 'directory')
        || (m[2] === 'assets' && key[1] === 'directory'))) {
        set(m[1] || '', m[2], key[1], key[2]);
      }
      continue;
    }
    m = section.match(/^env\.([A-Za-z0-9_-]+)$/);
    if (m || !section) {
      const dotted = line.match(/^\s*(?:env\.([A-Za-z0-9_-]+)\.)?(build|assets)\.(command|cwd|directory)\s*=\s*(.+)$/);
      if (dotted && ((dotted[2] === 'build' && dotted[3] !== 'directory')
        || (dotted[2] === 'assets' && dotted[3] === 'directory'))) {
        // Inside [env.<name>] a bare build./assets. key belongs to
        // that environment; a full env.<other>. key names its own.
        set(dotted[1] || (m ? m[1] : ''), dotted[2], dotted[3], dotted[4]);
      }
    }
  }
  return scopes;
}

function wranglerBuildValues(file, text) {
  return wranglerScopes(file, text)
    .filter((s) => s.build.command)
    .map((s) => ({ command: s.build.command, cwd: s.build.cwd }));
}

function wranglerAssetsValues(file, text) {
  const out = [];
  for (const s of wranglerScopes(file, text)) {
    if (s.assets.directory && !out.includes(s.assets.directory)) out.push(s.assets.directory);
  }
  return out;
}

// Astro image-service entrypoints (Knip packages/knip/src/plugins/
// astro/resolveFromAST.ts, getStaticConfig image.service.*): the
// `entrypoint` of `image.service`, plus the build-time
// (`service.build.entrypoint`) and runtime
// (`service.runtime.entrypoint`) variants, out of astro.config.*.
// Returns the raw string values that name a repo file: only relative
// paths (`./` / `../`) — a bare package name (e.g.
// `astro/assets/services/sharp`) is an external service, not a repo
// file (Knip's isInternal check). A variable, import, template
// literal or glob is not a literal and yields nothing — the file
// then grades normally, never as an entry. The values are read out
// of the config text with a brace scanner, not the tree-sitter
// parser: discover.js never parses code, and the config's object
// nesting is exactly what the scanner resolves (image -> service ->
// entrypoint / build / runtime). Comments are blanked first (offsets
// kept), so a commented-out entrypoint never registers.
function blankComments(text) {
  const out = text.split('');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      i++;
      while (i < text.length && text[i] !== q) {
        if (text[i] === '\\') i++;
        i++;
      }
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') { out[i] = ' '; i++; }
    } else if (c === '/' && text[i + 1] === '*') {
      out[i] = ' '; out[i + 1] = ' ';
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) { out[i] = ' '; i++; }
      if (i < text.length) { out[i] = ' '; out[i + 1] = ' '; i++; }
    }
  }
  return out.join('');
}

// Index of the '}' matching the '{' at `open`, skipping string
// literals (with backslash escapes) so braces inside them never
// count. Returns -1 when the braces never balance (unparseable
// config — the caller then yields nothing, never an entry).
function matchingBrace(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      i++;
      while (i < text.length && text[i] !== q) {
        if (text[i] === '\\') i++;
        i++;
      }
    } else if (c === '{') {
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// The paren twin of matchingBrace (batch 117): index of the ')'
// matching the '(' at `open`, skipping string literals.
function matchingParen(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      i++;
      while (i < text.length && text[i] !== q) {
        if (text[i] === '\\') i++;
        i++;
      }
    } else if (c === '(') {
      depth++;
    } else if (c === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// The bracket twin of matchingBrace (batch 142): index of the
// ']' matching the '[' at `open`, skipping string literals.
function matchingBracket(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      i++;
      while (i < text.length && text[i] !== q) {
        if (text[i] === '\\') i++;
        i++;
      }
    } else if (c === '[') {
      depth++;
    } else if (c === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// Span of the object literal following `key:` in `text`, starting
// the search at `from`. Returns { start, end } (indexes of the
// braces) or null when the key has no object value there.
function objectSpanForKey(text, key, from) {
  const re = new RegExp(`\\b${key}\\s*:\\s*\\{`, 'g');
  re.lastIndex = from || 0;
  const m = re.exec(text);
  if (!m) return null;
  const open = m.index + m[0].length - 1;
  const close = matchingBrace(text, open);
  if (close < 0) return null;
  return { start: open, end: close };
}

// Netlify inline-config included files (batches 88-89): a Netlify
// Server entry file and a Netlify Function file can both be
// configured in code — an exported `config` object, or the `config`
// property of a default-exported Fetchable (docs.netlify.com/build/
// server/configuration/, "Configuration sources" + "Included files";
// @netlify/functions Config type: `includedFiles` is "glob patterns
// of files to ship alongside the function, relative to the file
// that declares this config", `!` excludes, and it "overrides any
// included_files set for the function in netlify.toml"). Patterns
// are relative to the declaring file (the toml ones are relative
// to the base directory), and a complete inline list replaces the
// toml list it overrides. Measured at batch-87 HEAD (server) and
// batch-88 HEAD (functions): glob-matched live files false-SAFEd
// (file + symbol) under both shapes, while a toml-only file stayed
// KEEP even though the inline list had replaced it. Knip's netlify
// plugin reads only the toml lists.
//
// Returns null when the entry file sets no literal `includedFiles`.
// Otherwise { include, exclude, complete }: the literal patterns
// (normalized like the toml ones, `!` split into exclude; a leading
// `../` is kept — patterns are entry-relative, so reaching a sibling
// directory is a documented shape), and `complete` false when the
// array also holds a variable / spread / template literal, or the
// value is not an array literal at all. Literal patterns register
// either way (they are certainly bundled); the toml list is only
// replaced when the entry list is complete — an unreadable element
// could name the toml files, and keeping them is the conservative
// side. Comments are blanked first, so a commented-out config never
// registers; only a top-level `includedFiles` key of the config
// object counts, never one nested in a sub-object or a string.
function netlifyInlineConfigIncludedFiles(text) {
  if (!text) return null;
  const clean = blankComments(text);
  // The config object literal, in either documented shape:
  // `export const config (: Type)? = { ... }` (also a plain
  // declaration later re-exported with `export { config }`), or
  // `export default { config: { ... }, fetch... }`.
  let span = null;
  const decl = clean.match(/\b(?:export\s+)?(?:const|let|var)\s+config\s*(?::[^=]+)?=\s*\{/);
  if (decl && (/\bexport\s+(?:const|let|var)\s+config\b/.test(clean)
    || /\bexport\s*\{[^}]*\bconfig\b[^}]*\}/.test(clean))) {
    const open = decl.index + decl[0].length - 1;
    const close = matchingBrace(clean, open);
    if (close >= 0) span = { start: open, end: close };
  }
  if (!span) {
    const def = clean.match(/\bexport\s+default\s*\{/);
    if (def) {
      const open = def.index + def[0].length - 1;
      const close = matchingBrace(clean, open);
      if (close >= 0) {
        const inner = objectSpanForKey(clean.slice(open, close + 1), 'config', 0);
        if (inner) span = { start: open + inner.start, end: open + inner.end };
      }
    }
  }
  if (!span) return null;
  const body = clean.slice(span.start, span.end + 1);
  // Top-level `includedFiles:` key only: scan with brace depth and
  // string skipping, so a nested key or a string mentioning the
  // name never counts.
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      i++;
      while (i < body.length && body[i] !== q) {
        if (body[i] === '\\') i++;
        i++;
      }
      continue;
    }
    if (c === '{' || c === '[' || c === '(') { depth++; continue; }
    if (c === '}' || c === ']' || c === ')') { depth--; continue; }
    if (depth !== 1) continue;
    const m = body.slice(i).match(/^(?:includedFiles|"includedFiles"|'includedFiles')\s*:\s*/);
    if (!m || (i > 0 && /[\w$]/.test(body[i - 1]))) continue;
    const valueStart = i + m[0].length;
    if (body[valueStart] !== '[') return { include: [], exclude: [], complete: false };
    // Matching ']', skipping string literals.
    let bracketDepth = 0;
    let valueEnd = -1;
    for (let j = valueStart; j < body.length; j++) {
      const d = body[j];
      if (d === "'" || d === '"' || d === '`') {
        const q = d;
        j++;
        while (j < body.length && body[j] !== q) {
          if (body[j] === '\\') j++;
          j++;
        }
      } else if (d === '[') bracketDepth++;
      else if (d === ']') {
        bracketDepth--;
        if (bracketDepth === 0) { valueEnd = j; break; }
      }
    }
    if (valueEnd < 0) return { include: [], exclude: [], complete: false };
    const arrayText = body.slice(valueStart + 1, valueEnd);
    const result = { include: [], exclude: [], complete: true };
    for (const raw of quotedStrings(arrayText)) {
      let pat = raw.trim();
      const negated = pat.startsWith('!');
      if (negated) pat = pat.slice(1).trim();
      pat = pat.replace(/^\//, '').replace(/^\.\//, '');
      if (!pat) continue;
      (negated ? result.exclude : result.include).push(pat);
    }
    // Anything left after the string literals and commas (a
    // variable, a spread, a template literal) makes the list
    // unreadable in full.
    const rest = arrayText.replace(/"[^"]*"|'[^']*'/g, '').replace(/[\s,]/g, '');
    if (rest) result.complete = false;
    return result;
  }
  return null;
}

function astroEntrypointValues(file, text) {
  const out = [];
  if (!text) return out;
  if (file && file.endsWith('.json')) {
    try {
      const parsed = JSON.parse(text);
      const service = parsed && parsed.image && parsed.image.service;
      if (service && typeof service === 'object') {
        if (typeof service.entrypoint === 'string') out.push(service.entrypoint);
        if (service.build && typeof service.build.entrypoint === 'string') out.push(service.build.entrypoint);
        if (service.runtime && typeof service.runtime.entrypoint === 'string') out.push(service.runtime.entrypoint);
      }
    } catch (_) { /* unreadable config — no values */ }
    return out.filter((v) => v.startsWith('.'));
  }
  const clean = blankComments(text);
  const image = objectSpanForKey(clean, 'image', 0);
  if (!image) return out;
  const service = objectSpanForKey(clean, 'service', image.start);
  if (!service) return out;
  const svcText = clean.slice(service.start, service.end + 1);
  // The build / runtime sub-objects first: a bare `entrypoint`
  // regex over the whole service text would take the build one when
  // the direct entrypoint comes after it in source order.
  const subSpans = [];
  for (const sub of ['build', 'runtime']) {
    const span = objectSpanForKey(svcText, sub, 0);
    if (span) subSpans.push(span);
  }
  const entrypointRe = /\bentrypoint\s*:\s*("[^"]*"|'[^']*')/g;
  let m;
  while ((m = entrypointRe.exec(svcText)) !== null) {
    const insideSub = subSpans.some((s) => m.index >= s.start && m.index <= s.end);
    if (insideSub) continue;
    const v = quotedStrings(m[1])[0];
    if (v) out.push(v);
  }
  for (const span of subSpans) {
    const subText = svcText.slice(span.start, span.end + 1);
    const sm = subText.match(/\bentrypoint\s*:\s*("[^"]*"|'[^']*')/);
    if (sm) {
      const v = quotedStrings(sm[1])[0];
      if (v) out.push(v);
    }
  }
  return out.filter((v) => v.startsWith('.'));
}

// Resolve an Astro entrypoint value to an existing code file, or
// null. The literal path first; an extensionless value tries the
// JS/TS extensions in the import resolver's order (graph.js
// JS_EXTS, including .mts / .cts since batch 90).
const ASTRO_ENTRYPOINT_EXTS = ['.js', '.jsx', '.ts', '.tsx', '.mts', '.cts', '.mjs', '.cjs'];
function resolveAstroEntrypoint(dir, value) {
  const literal = path.resolve(dir, value);
  if (fs.existsSync(literal) && fs.statSync(literal).isFile() && isCodeFile(literal)) return literal;
  if (path.extname(value)) return null;
  for (const ext of ASTRO_ENTRYPOINT_EXTS) {
    const cand = literal + ext;
    if (fs.existsSync(cand) && fs.statSync(cand).isFile() && isCodeFile(cand)) return cand;
  }
  return null;
}

// Gatsby framework entries (batch 119): Gatsby loads its root
// gatsby-* files, src/pages routes, src/api Functions, src/html,
// createPage/createSlice component templates and registered
// plugins' gatsby-* files by path, never by in-repo imports.
// Measured before gating (probe at
// hidden_files/gatsby-measure-2026-12-17/, 4 packages scanned as
// separate roots): 119 findings, 109 SAFE — 25 live files in the
// Gatsby package graded file SAFE (the four root files, five
// pages, two Functions, two templates, src/html, a theme shadow,
// five local-plugin files and five cascades), the index page's
// IndexPage/Head/query exports SAFE, and .mdx invisible (an MDX
// page's import created no edge). Knip's Gatsby plugin is the
// reference shape (enablers gatsby/gatsby-cli; config
// gatsby-{config,node} + plugins/**/gatsby-node; entry
// gatsby-{browser,ssr}, src/api/**, src/pages/**,
// src/templates/**, src/html, plugins/**/gatsby-{browser,ssr}),
// but its two blanket patterns hide genuinely dead files the
// probe proved dead — an unreferenced template and an
// unregistered plugin (Gatsby has no local-plugin
// auto-detection) — so this reader resolves precisely instead:
// templates only through createPage/createSlice component:
// values, plugins only through the exported gatsby-config
// plugins array. The gate is per package: a gatsby/gatsby-cli
// dependency or a gatsby-config.* file; a gatsby-node file alone
// is not a signal. Registrations go through configEntryFiles
// under the 'gatsby' kind with a registration kind recorded per
// file, and frameworks/gatsby.json keeps only the exports the
// framework resolves in that kind — a dead export inside a
// live page or gatsby-node file still surfaces, unlike the
// entryPatterns packs where a file and its symbols never split.
const GATSBY_CONFIG_FILE = /^gatsby-config\.(js|mjs|cjs|jsx|ts|tsx)$/;
const GATSBY_ROOT_FILES = [
  { base: 'gatsby-config', kind: 'gatsby-config', exts: ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx'] },
  { base: 'gatsby-node', kind: 'gatsby-node', exts: ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx'] },
  { base: 'gatsby-browser', kind: 'gatsby-browser', exts: ['.js', '.jsx', '.ts', '.tsx'] },
  { base: 'gatsby-ssr', kind: 'gatsby-ssr', exts: ['.js', '.jsx', '.ts', '.tsx'] },
];
const GATSBY_PAGE_EXTS = ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts'];
const GATSBY_API_EXTS = ['.js', '.ts', '.mjs', '.cjs'];
const GATSBY_COMPONENT_EXTS = ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mdx'];

// The exported gatsby-config object as ordered entries, through
// the same composed-object reader as nuxt.config
// (jsConfigContext + resolveObjectEntries): `export default
// {...}` / identifier, `module.exports = {...}` / identifier.
// A function-form config (`module.exports = () => ({...})`) is
// not read — its plugins register nothing, the recorded limit.
// Only the exported object is read: a `plugins` key in some
// other object or a comment registers nothing.
function gatsbyConfigObject(text, dir) {
  const ctx = jsConfigContext(text, dir);
  const clean = ctx.clean;
  let expr = null;
  const def = clean.match(/\bexport\s+default\s*\{/);
  if (def) {
    const open = def.index + def[0].length - 1;
    const close = matchingBrace(clean, open);
    if (close >= 0) expr = clean.slice(open, close + 1);
  }
  if (!expr) {
    const named = clean.match(/\bexport\s+default\s+([A-Za-z_$][\w$]*)\s*;/);
    if (named && ctx.objects.has(named[1])) expr = named[1];
  }
  if (!expr) {
    const cjs = clean.match(/\bmodule\.exports\s*=\s*([{\w$])/);
    if (cjs) {
      if (cjs[1] === '{') {
        const open = cjs.index + cjs[0].length - 1;
        const close = matchingBrace(clean, open);
        if (close >= 0) expr = clean.slice(open, close + 1);
      } else {
        const ident = clean.slice(cjs.index + cjs[0].length - 1).match(/^[A-Za-z_$][\w$]*/);
        if (ident) expr = ident[0];
      }
    }
  }
  if (!expr) return null;
  return resolveObjectEntries(expr, ctx, 0);
}

// One plugins-array item's resolve value: a name string
// ('gatsby-plugin-local'), a path string ('./plugins/x'), a
// require.resolve(...) call, or a `${__dirname}/...` template.
// Returns { form: 'name'|'path'|'requireResolve', value } or
// null when the expression names nothing static.
function gatsbyResolveValue(entry, dir) {
  if (!entry) return null;
  const e = String(entry.expr || '').trim();
  const rr = e.match(/^require\.resolve\s*\(\s*(['"`])((?:\\.|(?!\1)[\s\S])*)\1\s*\)$/);
  if (rr) return { form: 'requireResolve', value: rr[2] };
  const str = nuxtStringValue(entry);
  if (str) {
    if (str.startsWith('./') || str.startsWith('../') || str.startsWith('/')) return { form: 'path', value: str };
    return { form: 'name', value: str };
  }
  if (e.startsWith('`') && e.includes('${__dirname}')) {
    const inner = e.slice(1, e.lastIndexOf('`'));
    return { form: 'path', value: inner.replace('${__dirname}', dir) };
  }
  return null;
}

// The plugins a gatsby-config registers: [{ resolve, options }]
// in array order. Items are name strings or { resolve, options }
// objects; options is the options object's ordered entries (or
// null). A plugins value that is not a readable array literal
// registers nothing.
function gatsbyConfigPlugins(text, dir) {
  const obj = gatsbyConfigObject(text, dir);
  if (!obj || !obj.has('plugins')) return [];
  const items = nuxtArrayItems(obj.get('plugins'));
  if (!items) return [];
  const out = [];
  for (const item of items) {
    const direct = gatsbyResolveValue(item, dir);
    if (direct) {
      out.push({ resolve: direct, options: null });
      continue;
    }
    const entries = resolveObjectEntries(item.expr, item.ctx, 0);
    if (!entries || !entries.has('resolve')) continue;
    const resolve = gatsbyResolveValue(entries.get('resolve'), dir);
    if (!resolve) continue;
    const options = entries.has('options') ? resolveObjectEntries(entries.get('options').expr, entries.get('options').ctx, 0) : null;
    out.push({ resolve, options });
  }
  return out;
}

// A path-valued option: a string literal / constant, or a
// `${__dirname}/...` template resolved against the config
// directory. '' when the option names nothing static.
function gatsbyPathValue(entry, dir) {
  if (!entry) return '';
  const str = nuxtStringValue(entry);
  if (str) return str;
  const e = String(entry.expr || '').trim();
  if (e.startsWith('`') && e.includes('${__dirname}')) {
    return e.slice(1, e.lastIndexOf('`')).replace('${__dirname}', dir);
  }
  return '';
}

// An array-of-strings option (page-creator ignore globs, MDX
// extensions). [] when unreadable.
function gatsbyStringArray(entry) {
  const items = nuxtArrayItems(entry);
  if (!items) return [];
  return items.map((it) => nuxtStringValue(it)).filter(Boolean);
}

// Resolve a component path candidate to an existing code file:
// the exact path, an extension completion, or an index file.
// Null when nothing on disk matches — a component value naming
// a missing file registers nothing.
function resolveGatsbyComponent(abs) {
  const candidates = [abs];
  for (const ext of GATSBY_COMPONENT_EXTS) candidates.push(abs + ext, path.join(abs, `index${ext}`));
  for (const cand of candidates) {
    try {
      if (fs.statSync(cand).isFile() && isCodeFile(cand)) return cand;
    } catch (_) { /* not on disk — next candidate */ }
  }
  return null;
}

// The files a gatsby-node file's createPage / createSlice calls
// name through component:. Value forms: require.resolve(arg)
// (relative to the gatsby-node file; a bare arg through
// resolveBare), path.resolve(...) (relative to the site root —
// Gatsby runs with the site as cwd — or to the file when the
// first argument is __dirname), path.join(__dirname, ...), a
// string literal, a template literal (plain, or ${__dirname}-
// prefixed), and an identifier bound to one of those in the
// same file. Comments are blanked first, so a commented-out
// createPage registers nothing; a component value in any other
// call registers nothing either. Every result exists on disk.
function gatsbyNodeComponentFiles(text, fileDir, siteRoot, resolveBare) {
  const clean = blankComments(String(text || ''));
  const bindings = new Map();
  for (const m of clean.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*/g)) {
    const rest = clean.slice(m.index + m[0].length);
    const semi = rest.indexOf(';');
    if (semi >= 0) bindings.set(m[1], rest.slice(0, semi).trim());
  }
  const stringArg = (expr) => {
    const e = String(expr || '').trim();
    const lit = e.match(/^(['"])((?:\\.|(?!\1)[\s\S])*)\1$/);
    if (lit) return lit[2];
    if (e.startsWith('`')) {
      const inner = e.slice(1, e.lastIndexOf('`'));
      if (!inner.includes('${')) return inner;
      if (inner.startsWith('${__dirname}')) return inner.replace('${__dirname}', fileDir);
    }
    return null;
  };
  const evalComponent = (expr, depth) => {
    const e = String(expr || '').trim().replace(/;$/, '').trim();
    if (!e || depth > 2) return null;
    const rr = e.match(/^require\.resolve\s*\(/);
    if (rr) {
      const open = e.indexOf('(');
      const close = matchingParen(e, open);
      if (close < 0) return null;
      const arg = stringArg(e.slice(open + 1, close));
      if (!arg) return null;
      if (arg.startsWith('.') || path.isAbsolute(arg)) return resolveGatsbyComponent(path.resolve(fileDir, arg));
      return resolveBare ? resolveBare(arg) : null;
    }
    const call = e.match(/^path\.(resolve|join)\s*\(/);
    if (call) {
      const open = e.indexOf('(');
      const close = matchingParen(e, open);
      if (close < 0) return null;
      const args = splitTopLevelExpr(e.slice(open + 1, close), [',']).map((a) => a.trim()).filter(Boolean);
      if (!args.length) return null;
      let base = call[1] === 'resolve' ? siteRoot : fileDir;
      const parts = [];
      for (const a of args) {
        if (a === '__dirname') { base = fileDir; continue; }
        const s = stringArg(a);
        if (s == null) return null;
        parts.push(s);
      }
      if (!parts.length) return null;
      return resolveGatsbyComponent(path.resolve(base, ...parts));
    }
    const lit = stringArg(e);
    if (lit != null) {
      if (path.isAbsolute(lit)) return resolveGatsbyComponent(lit);
      return resolveGatsbyComponent(path.resolve(siteRoot, lit)) || resolveGatsbyComponent(path.resolve(fileDir, lit));
    }
    if (/^[A-Za-z_$][\w$]*$/.test(e) && bindings.has(e)) return evalComponent(bindings.get(e), depth + 1);
    return null;
  };
  const out = [];
  for (const m of clean.matchAll(/\b(?:createPage|createSlice)\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const close = matchingParen(clean, open);
    if (close < 0) continue;
    const argText = clean.slice(open + 1, close).trim();
    if (!argText.startsWith('{')) continue;
    const braceClose = matchingBrace(argText, 0);
    if (braceClose < 0) continue;
    const entries = resolveObjectEntries(argText.slice(0, braceClose + 1), jsConfigContext(clean, fileDir), 0);
    if (!entries || !entries.has('component')) continue;
    const file = evalComponent(entries.get('component').expr, 0);
    if (file && !out.includes(file)) out.push(file);
  }
  return out;
}

// The export names a file declares, read by pattern (discovery
// does not parse): ESM declarations and export lists, CJS
// exports.* assignments, and 'default' for a default export.
// Used only to scope a theme shadow file's keeps to the names
// its counterpart exports.
function gatsbyExportNames(text) {
  const clean = blankComments(String(text || ''));
  const names = new Set();
  for (const m of clean.matchAll(/\bexport\s+default\b/g)) names.add('default');
  for (const m of clean.matchAll(/\bexport\s+(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of clean.matchAll(/\bexport\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) {
      const pair = part.trim().match(/^(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
      if (pair) names.add(pair[2] || pair[1]);
    }
  }
  for (const m of clean.matchAll(/\bexports\.([A-Za-z_$][\w$]*)\s*=/g)) names.add(m[1]);
  if (/\bmodule\.exports\s*=/.test(clean)) names.add('default');
  return names;
}

// Angular workspace entries (batch 118): an Angular app's entry
// files are named by workspace config, never imported — the build
// target's browser/main entry, the SSR server entries, polyfills,
// global scripts, fileReplacements targets (environment.prod.ts is
// swapped in at build time and imported by nobody), unit-test
// setupFiles/providersFile, the Karma test main and karmaConfig,
// and the assets folders whose files are copied and served as-is.
// Measured before gating (probe at
// hidden_files/angular-measure-2026-12-17/, 80 findings / 37 SAFE):
// a served asset script, the SSR server exports, the test
// setup/providers exports, global-script exports and a
// default-entryFile library's public_api.ts (cascading to its
// component) all graded SAFE — a --fix deletes live code — while
// environment replacements and polyfills survived only through the
// string net. Knip's angular plugin reads the same option set
// (main, browser, server, ssr.entry, polyfills, scripts, assets,
// fileReplacements, providersFile, setupFiles, karma include +
// karmaConfig) from angular.json targets, and its Nx plugin feeds
// project.json targets through the same reader gated on the
// Angular executor packages. This reader follows that shape:
// targets whose builder/executor package is an Angular builder
// package, options plus every configuration, paths resolved from
// the workspace root (the angular.json directory; for Nx the
// nearest nx.json ancestor). A target on any other builder
// registers nothing, however Angular-shaped its options look.
// The application builder defaults its browser entry to
// <sourceRoot>/main.ts when no browser/main option is given
// (normalizeEntryPoints in @angular/build), so that file registers
// too; the legacy browser builder requires main and gets no
// default. ng-packagr libraries name their public API through
// ng-package.json lib.entryFile (default src/public_api.ts) —
// nothing in the library imports it, so it and its assets register
// the same way. Every registration goes through
// configEntryFiles / configEntryDirs under the 'angular' kind, and
// frameworks/angular.json receives the same registrations as
// computed entry patterns, so a file and its symbols never split.
// Decorated classes get no blanket keep: an unreferenced
// @Component / @Injectable is genuinely dead (Angular loads
// components through imports and route configs, which the graph
// already sees), and the probe's dead component/service controls
// stay SAFE.
const ANGULAR_BUILDER_PACKAGES = new Set([
  '@angular-devkit/build-angular', '@angular/build', '@nx/angular', '@nrwl/angular',
]);

// angular.json / project.json / ng-package.json are JSON, but real
// workspaces carry comments and trailing commas (the CLI's own
// parser tolerates both), so a strict parse failure falls back to
// the comment-blanked text with trailing commas removed. A config
// that still does not parse registers nothing.
function parseAngularJson(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch (_) { /* fall through */ }
  try { return JSON.parse(blankComments(text).replace(/,(\s*[}\]])/g, '$1')); } catch (_) { return null; }
}

// One config-named Angular file value -> an existing code file, or
// null. Nx {workspaceRoot} / {projectRoot} tokens expand first
// (projectRootRel is the project's workspace-relative root, '' for
// a root project). A bare module specifier (a polyfills entry like
// "zone.js" or "@angular/localize/init") resolves to no file in
// the workspace and registers nothing — the dependency check sees
// the name in the config text already. A node_modules path is a
// dependency's file, not workspace code, and registers nothing.
function angularEntryFile(workspaceRoot, projectRootRel, value) {
  if (typeof value !== 'string' || !value) return null;
  let v = value.split('{workspaceRoot}').join('').split('{projectRoot}').join(projectRootRel || '');
  v = v.replace(/^\/+/, '');
  if (!v || /(^|\/)node_modules(\/|$)/.test(v)) return null;
  return resolveAstroEntrypoint(workspaceRoot, v);
}

// Angular assets (batch 118): a string names a file or a directory
// copied to the output as-is; an object names an input directory
// plus a glob (and optional ignore globs) selecting what is
// copied. A copied code file is served by path, so it registers
// like a Wrangler assets file: an exact-file entry for a named
// file or a glob match, a recursive directory entry for a whole
// directory. A planted dead file inside a copied directory is
// hidden by the directory form — the same accepted trade-off as
// Wrangler assets (batch 98); the glob form stays precise.
function angularAssetEntries(workspaceRoot, projectRootRel, value, codeFiles, out, sourceLabel) {
  const addFile = (abs, shown) => {
    out.files.push({ file: abs, reason: `Angular asset file (${sourceLabel}: assets = "${shown}")` });
  };
  const addDir = (abs, shown) => {
    out.dirs.push({ dir: abs, reason: `Angular assets directory (${sourceLabel}: assets = "${shown}")` });
  };
  if (typeof value === 'string') {
    const v = value.split('{workspaceRoot}').join('').split('{projectRoot}').join(projectRootRel || '').replace(/^\/+/, '');
    if (!v || /(^|\/)node_modules(\/|$)/.test(v)) return;
    const abs = path.resolve(workspaceRoot, v);
    if (!fs.existsSync(abs)) return;
    if (fs.statSync(abs).isFile()) { if (isCodeFile(abs)) addFile(abs, value); }
    else if (fs.statSync(abs).isDirectory()) addDir(abs, value);
    return;
  }
  if (!value || typeof value !== 'object' || typeof value.input !== 'string') return;
  const input = value.input.split('{workspaceRoot}').join('').split('{projectRoot}').join(projectRootRel || '').replace(/^\/+/, '');
  if (!input || /(^|\/)node_modules(\/|$)/.test(input)) return;
  const abs = path.resolve(workspaceRoot, input);
  if (!fs.existsSync(abs)) return;
  if (fs.statSync(abs).isFile()) { if (isCodeFile(abs)) addFile(abs, value.input); return; }
  if (!fs.statSync(abs).isDirectory()) return;
  const glob = typeof value.glob === 'string' && value.glob ? value.glob : null;
  if (!glob) { addDir(abs, value.input); return; }
  const ignores = Array.isArray(value.ignore) ? value.ignore.filter((g) => typeof g === 'string') : [];
  for (const codeFile of codeFiles || []) {
    const rel = toPosix(path.relative(abs, codeFile));
    if (!rel || rel.startsWith('../')) continue;
    if (!netlifyGlobMatch(glob, rel)) continue;
    if (ignores.some((g) => netlifyGlobMatch(g, rel))) continue;
    addFile(codeFile, `${value.input}/${glob}`);
  }
}

// ng-packagr entries (batch 118): lib.entryFile is the library's
// public API surface — consumers import it through the package
// name, nothing inside the library imports it — and assets are
// copied into the package as-is. The entryFile default is
// src/public_api.ts (ng-packagr's schema default; note the
// underscore, which no string mention covers when the config
// omits it — the probe's sharpest cascade). Paths resolve from
// the ng-package.json directory.
function ngPackageEntries(dir, config, sourceLabel, codeFiles) {
  const out = { files: [], dirs: [] };
  if (!config || typeof config !== 'object') return out;
  const lib = config.lib && typeof config.lib === 'object' ? config.lib : {};
  const entryFile = typeof lib.entryFile === 'string' && lib.entryFile ? lib.entryFile : 'src/public_api.ts';
  const resolved = resolveAstroEntrypoint(dir, entryFile);
  if (resolved) {
    out.files.push({ file: resolved, reason: `Angular library public API entry (${sourceLabel}: lib.entryFile = "${entryFile}")` });
  }
  if (Array.isArray(config.assets)) {
    for (const value of config.assets) {
      if (typeof value !== 'string' || !value) continue;
      if (/[*?{]/.test(value)) {
        const pattern = value.replace(/^\.\//, '');
        for (const codeFile of codeFiles || []) {
          const rel = toPosix(path.relative(dir, codeFile));
          if (!rel || rel.startsWith('../') || !netlifyGlobMatch(pattern, rel)) continue;
          out.files.push({ file: codeFile, reason: `Angular library asset file (${sourceLabel}: assets = "${value}")` });
        }
        continue;
      }
      const abs = path.resolve(dir, value);
      if (!fs.existsSync(abs)) continue;
      if (fs.statSync(abs).isFile()) {
        if (isCodeFile(abs)) out.files.push({ file: abs, reason: `Angular library asset file (${sourceLabel}: assets = "${value}")` });
      } else if (fs.statSync(abs).isDirectory()) {
        out.dirs.push({ dir: abs, reason: `Angular library assets directory (${sourceLabel}: assets = "${value}")` });
      }
    }
  }
  return out;
}

// One Angular target (angular.json architect entry or Nx
// project.json target): the entry files and asset directories its
// options and configurations name. The builder/executor package
// gates the whole target — the same option names on a custom
// builder are that builder's vocabulary, not Angular's. The
// ng-packagr builders name their ng-package.json through the
// `project` option, which may carry a nonstandard filename, so it
// is read here as well as by the ng-package.json dispatch.
function angularTargetEntries(workspaceRoot, projectRootRel, sourceRootAbs, targetName, target, sourceLabel, codeFiles) {
  const out = { files: [], dirs: [] };
  if (!target || typeof target !== 'object') return out;
  const ref = typeof target.builder === 'string' ? target.builder
    : (typeof target.executor === 'string' ? target.executor : '');
  const [pkg, builderName] = ref.split(':');
  if (!ANGULAR_BUILDER_PACKAGES.has(pkg)) return out;
  const optionSets = [];
  if (target.options && typeof target.options === 'object') optionSets.push(target.options);
  if (target.configurations && typeof target.configurations === 'object') {
    for (const cfg of Object.values(target.configurations)) {
      if (cfg && typeof cfg === 'object') optionSets.push(cfg);
    }
  }
  const addOpt = (opts, key, value) => {
    const file = angularEntryFile(workspaceRoot, projectRootRel, value);
    if (file) out.files.push({ file, reason: `Angular workspace entry (${sourceLabel}: ${targetName} ${key} = "${value}")` });
  };
  for (const opts of optionSets) {
    for (const key of ['main', 'browser', 'server', 'providersFile', 'karmaConfig', 'protractorConfig']) {
      addOpt(opts, key, opts[key]);
    }
    if (opts.ssr && typeof opts.ssr === 'object') addOpt(opts, 'ssr.entry', opts.ssr.entry);
    if (typeof opts.runnerConfig === 'string') addOpt(opts, 'runnerConfig', opts.runnerConfig);
    const polyfills = Array.isArray(opts.polyfills) ? opts.polyfills : (typeof opts.polyfills === 'string' ? [opts.polyfills] : []);
    for (const value of polyfills) addOpt(opts, 'polyfills', value);
    if (Array.isArray(opts.scripts)) {
      for (const script of opts.scripts) {
        addOpt(opts, 'scripts', typeof script === 'string' ? script : (script && typeof script === 'object' ? script.input : null));
      }
    }
    if (Array.isArray(opts.setupFiles)) {
      for (const value of opts.setupFiles) addOpt(opts, 'setupFiles', value);
    }
    if (Array.isArray(opts.fileReplacements)) {
      for (const replacement of opts.fileReplacements) {
        if (!replacement || typeof replacement !== 'object') continue;
        const withValue = typeof replacement.with === 'string' ? replacement.with : replacement.replaceWith;
        addOpt(opts, 'fileReplacements', withValue);
      }
    }
    if (Array.isArray(opts.assets)) {
      for (const value of opts.assets) angularAssetEntries(workspaceRoot, projectRootRel, value, codeFiles, out, sourceLabel);
    }
    if (typeof builderName === 'string' && builderName.includes('ng-packagr') && typeof opts.project === 'string') {
      const pkgFile = path.resolve(workspaceRoot, opts.project.split('{workspaceRoot}').join('').split('{projectRoot}').join(projectRootRel || '').replace(/^\/+/, ''));
      const pkgConfig = parseAngularJson(readText(pkgFile));
      if (pkgConfig) {
        const sub = ngPackageEntries(path.dirname(pkgFile), pkgConfig, path.basename(pkgFile), codeFiles);
        out.files.push(...sub.files);
        out.dirs.push(...sub.dirs);
      }
    }
  }
  // Application-builder default browser entry: with no browser or
  // main in the base options, @angular/build loads
  // <sourceRoot>/main.ts (normalizeEntryPoints). A configuration
  // naming its own browser does not cancel the default build's
  // entry, so the default registers on the base options alone.
  if (builderName === 'application' && sourceRootAbs) {
    const base = target.options && typeof target.options === 'object' ? target.options : {};
    if (!base.browser && !base.main) {
      const file = resolveAstroEntrypoint(sourceRootAbs, 'main.ts');
      if (file) {
        out.files.push({ file, reason: `Angular default browser entry (${sourceLabel}: ${targetName} application builder, no browser option)` });
      }
    }
  }
  return out;
}

// Every project in an angular.json workspace: architect (or the
// newer targets spelling) entries per project, paths resolved
// from the workspace root. sourceRoot defaults to <root>/src
// (the workspace schema's project layout) when a project omits it.
function angularWorkspaceEntries(workspaceRoot, config, sourceLabel, codeFiles) {
  const out = { files: [], dirs: [] };
  if (!config || typeof config !== 'object' || !config.projects || typeof config.projects !== 'object') return out;
  for (const project of Object.values(config.projects)) {
    if (!project || typeof project !== 'object') continue;
    const targets = project.architect && typeof project.architect === 'object' ? project.architect
      : (project.targets && typeof project.targets === 'object' ? project.targets : null);
    if (!targets) continue;
    const projectRootRel = typeof project.root === 'string' ? project.root.replace(/\/+$/, '') : '';
    const sourceRootAbs = typeof project.sourceRoot === 'string' && project.sourceRoot
      ? path.resolve(workspaceRoot, project.sourceRoot)
      : path.resolve(workspaceRoot, projectRootRel, 'src');
    for (const [targetName, target] of Object.entries(targets)) {
      const sub = angularTargetEntries(workspaceRoot, projectRootRel, sourceRootAbs, targetName, target, sourceLabel, codeFiles);
      out.files.push(...sub.files);
      out.dirs.push(...sub.dirs);
    }
  }
  return out;
}

// One Nx project (project.json, or a package.json nx.targets
// block): the same target reading, with the workspace root at the
// nearest nx.json ancestor and the project root at the config's
// own directory. sourceRoot is workspace-relative in Nx configs.
function nxProjectEntries(workspaceRoot, projectDir, config, sourceLabel, codeFiles) {
  const out = { files: [], dirs: [] };
  if (!config || typeof config !== 'object' || !config.targets || typeof config.targets !== 'object') return out;
  const projectRootRel = toPosix(path.relative(workspaceRoot, projectDir));
  const sourceRootAbs = typeof config.sourceRoot === 'string' && config.sourceRoot
    ? path.resolve(workspaceRoot, config.sourceRoot)
    : path.join(projectDir, 'src');
  for (const [targetName, target] of Object.entries(config.targets)) {
    const sub = angularTargetEntries(workspaceRoot, projectRootRel, sourceRootAbs, targetName, target, sourceLabel, codeFiles);
    out.files.push(...sub.files);
    out.dirs.push(...sub.dirs);
  }
  return out;
}

// The Nx workspace root for a project config: the nearest ancestor
// (up to the scan root) holding nx.json, else the scan root —
// executor option paths are workspace-relative, and the scan root
// is the workspace root in the common single-workspace scan.
function angularWorkspaceRootFor(dir, absRoot) {
  let current = dir;
  for (;;) {
    if (fs.existsSync(path.join(current, 'nx.json'))) return current;
    if (current === absRoot || path.dirname(current) === current) return absRoot;
    current = path.dirname(current);
  }
}

/**
 * Cross-package Python imports (batch 68): the workspace-package
 * index — top-level package name -> absolute package directory — for
 * packages a manifest provides that the importing file cannot reach
 * through its own ancestors (a sibling package in the same repo:
 * `pydantic/` importing `pydantic_core` from `pydantic-core/`).
 * The Python analogue of the JS workspace self-ref in graph.js
 * loadWorkspacePackages, tried only after the ancestor walk fails.
 *
 * A package counts as provided when a directory holding an
 * `__init__.py` sits directly under one of a manifest's import
 * roots: the flat manifest dir, a config-declared package dir
 * (batch 67 `pyPackageDirs`), or `src/`. A bare `python/` or `lib/`
 * dir with no declaration provides nothing — the config is the
 * authority, never a directory-name guess. Namespace packages
 * (no `__init__.py`) and lone top-level `.py` modules are not
 * indexed: the measured gap is packages only, and indexing a lone
 * module would let a stray `conftest.py` or `setup.py` shadow a real
 * package. A name provided by two manifests resolves to the first
 * in sorted manifest-dir order (a repo error, same as the JS
 * workspace's first-manifest-wins); the ancestor walk in
 * resolvePyModule always wins over the index, so a nearer
 * manifest's same-named package is never shadowed by it.
 */
// Maven / Gradle build entries (batch 121): files a build file
// executes by path — an exec-plugin / antrun command, a Gradle Exec
// task — are entry points, exactly like the CI and command-file
// entries above: the build runs them and nothing imports them. A
// build file's main class (jar manifest, spring-boot, exec:java,
// application plugin, JavaExec, jar Main-Class) is an entry too:
// the JVM launches it by name. Java grading is visibility- and
// call-graph-based, so a main-class registration rarely moves a
// grade (a public main is already a live root); it records the
// entry evidence and covers the launch shapes the main()-signature
// pattern misses (varargs, final parameters, instance mains).
// Scripts resolve from the build file's directory (the module
// basedir), or the working directory the build declares. Echo and
// comment mentions register nothing; a plugin declared only in
// <pluginManagement> never runs and registers nothing — unless
// Maven binds it to the lifecycle by packaging (batch 138: the
// jar/war plugins and friends run with their managed
// configuration even with no build declaration); a disabled
// Gradle task registers nothing. See mavenEntries / gradleEntries.

// Resolve a Java main-class FQCN to its source file(s) under the
// build file's directory: the package path suffix-matches the
// scanned tree (src/main/java layout and friends). An inner class
// (Outer$Inner) resolves to the outer file. Several matches prefer
// the src/main one; a tie registers every match — entry
// registration is the safe direction. Batch 143: when the caller
// knows the module's declared main source roots (mainRoots), a
// match under a declared main root wins over the /src/main/
// heuristic — a module whose main root moved to code/ compiles
// code/com/example/Main.java, never the stale src/main/java copy.
// The preference only narrows to main-root matches when at least
// one exists; with none it falls back to the heuristic, so
// partial root knowledge can never lose a registration the
// heuristic would have made.
//
// Kotlin (batch 126): a top-level `fun main` compiles to the file
// facade class `<File>Kt`, so a mainClass of `com.example.MainKt`
// names `com/example/Main.kt`; `@file:JvmName("App")` renames the
// facade, so the .kt files under the build directory are also
// scanned for a matching JvmName in the same package. A main class
// that is a Kotlin object or companion (`object App` with a
// @JvmStatic main) needs no mapping here: the graph registers the
// file as an entry from the parse itself.
function resolveJavaMainClass(dir, fqcn, codeFiles, mainRoots, customRoots) {
  const name = String(fqcn || '').trim().split('$')[0];
  if (!/^[\w]+(\.[\w]+)*$/.test(name)) return [];
  const prefix = `${dir}${path.sep}`;
  const under = (codeFiles || []).filter((f) => f.startsWith(prefix));
  const rel = `${name.replace(/\./g, '/')}.java`;
  const matches = under.filter((f) => toPosix(f).endsWith(`/${rel}`));
  const simple = name.split('.').pop();
  const pkg = name.slice(0, name.length - simple.length).replace(/\.$/, '');
  if (simple.endsWith('Kt') && simple.length > 2) {
    const ktRel = `${name.replace(/\./g, '/').slice(0, -2)}.kt`;
    for (const f of under) {
      if (toPosix(f).endsWith(`/${ktRel}`) && !matches.includes(f)) matches.push(f);
    }
  }
  for (const f of under) {
    if (!f.toLowerCase().endsWith('.kt') || matches.includes(f)) continue;
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
    const pm = text.match(/^\s*package\s+([\w.]+)/m);
    if ((pm ? pm[1] : '') !== pkg) continue;
    const jm = text.match(/@file\s*:\s*JvmName\s*\(\s*"([^"]+)"\s*\)/);
    if (jm && jm[1] === simple) { matches.push(f); continue; }
    // A Kotlin class/object mainClass (companion @JvmStatic main,
    // object main): the file declaring the named class in the
    // mainClass package.
    const classRe = new RegExp(`\\b(?:class|object)\\s+${simple.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
    if (classRe.test(text)) matches.push(f);
  }
  if (matches.length <= 1) return matches;
  if (mainRoots && mainRoots.length) {
    const rooted = matches.filter((f) => mainRoots.some((r) => f === r || f.startsWith(r + path.sep)));
    if (rooted.length === 1) return rooted;
    if (rooted.length > 1) return rooted;
  }
  // A bare custom source set's copy is compiled code a
  // launcher can name (a JavaExec tool main), so it wins
  // over the /src/main/ heuristic the same way a main
  // root does (batch 145).
  if (customRoots && customRoots.length) {
    const rooted = matches.filter((f) => customRoots.some((r) => f === r || f.startsWith(r + path.sep)));
    if (rooted.length) return rooted;
  }
  const main = matches.filter((f) => toPosix(f).includes('/src/main/'));
  return main.length === 1 ? main : matches;
}

// Ktor module names from an application config (batch 130).
// HOCON (application.conf): `modules = [ com.example.ApplicationKt.module ]`
// — quoted or bare entries, comma- or newline-separated, `#`/`//`
// comments stripped. YAML (application.yaml): a `modules:` list
// of `- com.example...` items. Returns the fully-qualified names
// as written; resolution is resolveKtorModule's job.
function ktorModuleNames(text, base) {
  const names = [];
  const push = (raw) => {
    const name = String(raw || '').trim().replace(/^["']|["']$/g, '');
    if (/^[\w]+(\.[\w]+)+$/.test(name) && !names.includes(name)) names.push(name);
  };
  if (base.endsWith('.conf')) {
    const clean = text.replace(/#[^\n]*/g, '').replace(/\/\/[^\n]*/g, '');
    const m = /\bmodules\s*=\s*\[([^\]]*)\]/.exec(clean);
    if (m) for (const part of m[1].split(/[,\n]/)) push(part);
    return names;
  }
  const lines = text.split('\n');
  let inModules = false;
  let modulesIndent = 0;
  for (const line of lines) {
    const indent = line.length - line.trimStart().length;
    const trimmed = line.trim();
    if (!inModules) {
      if (/^modules\s*:/.test(trimmed)) { inModules = true; modulesIndent = indent; }
      continue;
    }
    if (trimmed.startsWith('-')) { push(trimmed.slice(1)); continue; }
    if (trimmed && indent <= modulesIndent) inModules = false;
  }
  return names;
}

// Resolve a Ktor module name (`com.example.ApplicationKt.module`)
// to its source file and function name: the last segment is the
// function, the rest the file facade / class — resolved exactly
// like a main class. When the class part resolves nowhere, the
// whole name may be a class whose `module` function Ktor invokes
// (a companion @JvmStatic module) — try that before giving up.
function resolveKtorModule(dir, fqName, codeFiles, mainRoots) {
  const parts = String(fqName || '').split('.');
  if (parts.length < 2) return null;
  const fn = parts[parts.length - 1];
  const cls = parts.slice(0, -1).join('.');
  const byClass = resolveJavaMainClass(dir, cls, codeFiles, mainRoots);
  if (byClass.length) return { file: byClass[0], fn };
  const whole = resolveJavaMainClass(dir, fqName, codeFiles, mainRoots);
  if (whole.length) return { file: whole[0], fn: 'module' };
  return null;
}

// Component class names from an AndroidManifest.xml (batch 130):
// android:name on <application>, <activity>, <service>,
// <receiver> and <provider>, plus android:targetActivity on
// <activity-alias>. A leading-dot or bare name is relative to
// the manifest's package attribute. Returns fully-qualified
// class names.
function androidManifestComponents(text) {
  const out = [];
  const pkgMatch = /<manifest\b[^>]*\bpackage\s*=\s*"([^"]+)"/.exec(text);
  const pkg = pkgMatch ? pkgMatch[1] : '';
  const qualify = (name) => {
    if (!name) return null;
    if (name.startsWith('.')) return pkg ? pkg + name : null;
    if (!name.includes('.')) return pkg ? `${pkg}.${name}` : null;
    return name;
  };
  const tagRe = /<(application|activity|activity-alias|service|receiver|provider)\b([^>]*)>/g;
  let m;
  while ((m = tagRe.exec(text))) {
    const attrs = m[2];
    const nameMatch = /\bandroid:name\s*=\s*"([^"]+)"/.exec(attrs)
      || (m[1] === 'activity-alias' ? /\bandroid:targetActivity\s*=\s*"([^"]+)"/.exec(attrs) : null);
    const fqcn = nameMatch ? qualify(nameMatch[1]) : null;
    if (fqcn && !out.includes(fqcn)) out.push(fqcn);
  }
  return out;
}

// Manifest launch attributes (batch 140): the main-section
// headers that name a class the JVM or a framework instantiates
// by name — Main-Class (java -jar), Premain-Class / Agent-Class /
// Launcher-Agent-Class (java.lang.instrument agents), and
// Bundle-Activator (the OSGi framework instantiates it). A
// checked-in MANIFEST.MF carrying one of these is a build input
// no plugin configuration names: Maven Archiver merges a
// <manifestFile> (and a resources META-INF/MANIFEST.MF) into the
// archive manifest, Gradle merges manifest.from files, Ant's jar
// task takes a manifest attribute — so the class it names is a
// launcher exactly like a pom <mainClass>. Measured first on
// hidden_files/manifest-measure-2026-12-20/: 18 live launcher
// classes graded REVIEW with no entry evidence, 0 false SAFE.
const MANIFEST_LAUNCH_ATTRS = ['Main-Class', 'Premain-Class', 'Agent-Class', 'Launcher-Agent-Class', 'Bundle-Activator'];

// Parse a manifest's main section: `Name: value` headers until
// the first blank line (per-entry sections follow and launch
// nothing). A line starting with a single space continues the
// previous header (the space is dropped); CRLF, LF and lone CR
// all end a line. Header names are case-insensitive. With
// `backslash` (bnd instruction files) a trailing backslash
// continues the line instead, and every header counts — a .bnd
// file has no sections. Returns a Map of lower-cased name to
// value (first occurrence wins, as java.util.jar.Manifest
// rejects duplicates by keeping the first read).
function parseManifestHeaders(text, backslash) {
  const headers = new Map();
  const lines = String(text || '').split(/\r\n|\r|\n/);
  let current = null;
  const flush = () => {
    if (current && !headers.has(current.name)) headers.set(current.name, current.value.trim());
    current = null;
  };
  for (const line of lines) {
    if (backslash) {
      if (current && current.continued) {
        current.value += line.trim();
        current.continued = /\\\s*$/.test(line);
        if (current.continued) current.value = current.value.replace(/\\\s*$/, '');
        continue;
      }
    } else if (line.startsWith(' ')) {
      if (current) current.value += line.slice(1);
      continue;
    }
    if (!line.trim()) {
      flush();
      if (!backslash) break; // the main section ends at the first blank line
      continue;
    }
    flush();
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(name)) continue;
    let value = line.slice(colon + 1).replace(/^\s+/, '');
    let continued = false;
    if (backslash && /\\\s*$/.test(value)) {
      continued = true;
      value = value.replace(/\\\s*$/, '');
    }
    current = { name, value, continued };
  }
  flush();
  return headers;
}

// The launch classes a manifest text names: [{ attr, fqcn }]
// with the canonical attribute casing. A Bundle-Activator value
// may carry OSGi parameters after a semicolon; only the class
// name launches.
function manifestLaunchClasses(text, backslash) {
  const headers = parseManifestHeaders(text, backslash);
  const out = [];
  for (const attr of MANIFEST_LAUNCH_ATTRS) {
    const raw = headers.get(attr.toLowerCase());
    if (!raw) continue;
    const fqcn = raw.split(';')[0].trim().split(/\s+/)[0];
    if (fqcn) out.push({ attr, fqcn });
  }
  return out;
}

// The classes a web.xml deployment descriptor names
// (batch 147): the servlet container instantiates every
// <servlet-class>, <filter-class> and <listener-class> by
// name, exactly the way the JVM starts a manifest
// Main-Class, so they register as main-class entries (the
// class finding is suppressed; lifecycle methods still
// grade — no dispatch knowledge is invented). Comments
// name nothing. A <jsp-file> servlet names a page, not a
// class, and registers nothing here.
const WEB_XML_CLASS_TAGS = ['servlet-class', 'filter-class', 'listener-class'];

// metadata-complete="true" on the descriptor root (batch
// 149): the container then does NOT scan annotations or
// web fragments for that webapp, so an @WebServlet class
// the descriptor does not also declare is genuinely
// unregistered. Only a literal true on the <web-app> /
// <web-fragment> root element counts — a value the build
// would substitute (${...}) proves nothing either way and
// never gates. Comments name nothing.
function webXmlMetadataComplete(text) {
  const xml = String(text || '').replace(/<!--[\s\S]*?-->/g, '');
  const root = /<(?:web-app|web-fragment)\b([^>]*)>/.exec(xml);
  if (!root) return false;
  const attr = /\bmetadata-complete\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(root[1]);
  return Boolean(attr && (attr[1] || attr[2] || '').trim().toLowerCase() === 'true');
}
function webXmlClasses(text) {
  const xml = String(text || '').replace(/<!--[\s\S]*?-->/g, '');
  const out = [];
  for (const tag of WEB_XML_CLASS_TAGS) {
    for (const fqcn of xmlTagTexts(xml, tag)) {
      const name = fqcn.trim().split(/\s+/)[0];
      if (name) out.push({ tag, fqcn: name });
    }
  }
  return out;
}

// Spring Boot auto-configuration registration: Boot loads
// an @AutoConfiguration class only when the published jar
// names it in
// META-INF/spring/org.springframework.boot.autoconfigure.AutoConfiguration.imports
// — one class name per line, '#' comments, nested classes
// with '$' (com.example.Outer$NestedAutoConfiguration).
// The docs stress auto-configurations must be loaded only
// by being named in the imports file and never
// component-scanned, so by design nothing in code
// references them: without this reader every starter
// library's entry class grades like dead code. Measured
// first on hidden_files/spring-autoconfig-measure-
// 2026-12-24/ (9 packages): the imports file was
// completely unread, shipped and unshipped shapes
// identical, 0 false SAFE. The companion
// AutoConfiguration.replacements file registers its
// replacement class (below); the old
// name there is only a lookup key. The annotation alone
// registers nothing either (Boot loads only through the
// file); it is a stereotype KEEP
// in frameworks/spring.json. Every shipped surface the
// web-fragment / services readers use carries this file
// the same way: effective Maven/Gradle resource roots
// (targetPath landing on the Maven side), module-root
// META-INF/spring, no-build src/main/resources, a war's
// WEB-INF/classes classpath, and assembly descriptors
// shipping it to META-INF/spring. Test resources and
// docs register nothing.
const SPRING_AUTOCONFIG_ANNOTATION = 'org.springframework.boot.autoconfigure.AutoConfiguration';
// ImportCandidates (org.springframework.boot.context.
// annotation, since Boot 2.7) is generic:
// ImportCandidates.load(annotation, classLoader) reads
// META-INF/spring/<fully-qualified annotation name>.imports
// from every jar on the classpath, and a library's
// ImportSelector imports the named configuration classes
// the same way Boot's selector imports the auto-
// configurations above. A shipped META-INF/spring/*.imports
// file therefore registers each named class the same way,
// whatever annotation names the file (a nested annotation
// keeps its '$', as annotation.getName() spells it).
// Measured first on hidden_files/spring-imports-measure-
// 2026-12-25/ (9 packages): a custom-annotation imports
// file graded exactly like the no-file control, 0 false
// SAFE. The file name must be a dotted annotation name: a
// name with no package, or a malformed segment, names no
// annotation type and registers nothing. One dotted name
// is dead — EnableAutoConfiguration: Boot's selector loads
// candidates for the AutoConfiguration annotation, never
// for EnableAutoConfiguration, so a file named for it is
// the classic starter mistake and registers nothing,
// exactly like the legacy spring.factories key below.
const SPRING_IMPORTS_DEAD_ANNOTATION = 'org.springframework.boot.autoconfigure.EnableAutoConfiguration';
function springImportsAnnotation(shipped) {
  const m = /^META-INF\/spring\/([\w$]+(?:\.[\w$]+)+)\.imports$/.exec(shipped || '');
  if (!m || m[1] === SPRING_IMPORTS_DEAD_ANNOTATION) return null;
  return m[1];
}
function springImportsReasonHead(annotation) {
  return annotation === SPRING_AUTOCONFIG_ANNOTATION
    ? 'Spring Boot auto-configuration (AutoConfiguration.imports'
    : `Spring import candidates (${annotation}.imports`;
}
function springImportsClasses(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const name = line.replace(/#.*$/, '').trim();
    if (/^[\w$]+(\.[\w$]+)+$/.test(name) && !out.includes(name)) out.push(name);
  }
  return out;
}

// Spring factories registration: a shipped
// META-INF/spring.factories is the other reflective
// registry Boot and Spring Framework read from the jar —
// EnvironmentPostProcessor, ApplicationListener,
// ApplicationContextInitializer, FailureAnalyzer,
// SpringApplicationRunListener, BootstrapRegistryInitializer
// and AutoConfigurationImportFilter are still loaded from
// it (the Boot docs require the file for the first two
// kinds), and libraries define their own keys the same
// way, so every key's comma-separated class list names
// classes nothing in code references. Measured first on
// the spring-autoconfig probe (g/h packages): the file was
// completely unread, shipped and absent shapes identical,
// the interface-method parameters REVIEW, 0 false SAFE.
// The one dead key is the legacy
// org.springframework.boot.autoconfigure.EnableAutoConfiguration:
// Boot 2.7 moved auto-configuration to the imports file
// above and Boot 3 removed the factories key, so naming a
// class there alone registers nothing on a current Boot —
// pinned as a control; a Boot 2.x-only starter's entry
// stays a false REVIEW rather than hiding a class current
// Boot never loads. Properties syntax: '#'/'!' comments,
// '=' or ':' or whitespace separators, backslash line
// continuations, nested classes with '$'. The same
// shipped surfaces as the imports file carry it; test
// resources and docs register nothing. A registered
// class's non-private method parameters are framework
// contract (the environment and application Boot passes
// an EnvironmentPostProcessor), marked in graph.js via
// the factoriesClass entry flag.
const SPRING_FACTORIES = 'META-INF/spring.factories';
const SPRING_FACTORIES_DEAD_KEY = 'org.springframework.boot.autoconfigure.EnableAutoConfiguration';
// The key/value entries of a Java properties file:
// '#'/'!' comments, '=' or ':' or whitespace separators,
// backslash line continuations. A backslash in the key
// escapes the next character literally, which is how a
// spring.handlers namespace URI spells its ':' delimiter
// (http\://www.example.com/schema/widget=...); the key
// ends at the first unescaped separator or whitespace.
function propertiesEntries(text) {
  const out = [];
  const logical = [];
  let pending = null;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = pending === null ? raw : pending + raw.replace(/^\s+/, '');
    const trailing = /\\+$/.exec(line);
    if (trailing && trailing[0].length % 2 === 1) {
      pending = line.slice(0, -1);
      continue;
    }
    pending = null;
    logical.push(line);
  }
  if (pending !== null) logical.push(pending);
  for (const line of logical) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue;
    let key = '';
    let i = 0;
    while (i < trimmed.length) {
      const ch = trimmed[i];
      if (ch === '\\' && i + 1 < trimmed.length) {
        key += trimmed[i + 1];
        i += 2;
        continue;
      }
      if (ch === '=' || ch === ':' || /\s/.test(ch)) break;
      key += ch;
      i += 1;
    }
    if (!key) continue;
    while (i < trimmed.length && /\s/.test(trimmed[i])) i += 1;
    if (trimmed[i] === '=' || trimmed[i] === ':') i += 1;
    while (i < trimmed.length && /\s/.test(trimmed[i])) i += 1;
    out.push({ key, value: trimmed.slice(i) });
  }
  return out;
}
function springFactoriesClasses(text) {
  const out = [];
  const seen = new Set();
  for (const { key, value } of propertiesEntries(text)) {
    if (key === SPRING_FACTORIES_DEAD_KEY) continue;
    for (const part of value.split(',')) {
      const name = part.trim();
      if (!/^[\w$]+(\.[\w$]+)+$/.test(name)) continue;
      const id = `${key}\n${name}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ key, name });
    }
  }
  return out;
}

// Spring AOT factories registration: a shipped
// META-INF/spring/aot.factories is the AOT engine's
// reflective registry — RuntimeHintsRegistrar,
// BeanRegistrationAotProcessor,
// BeanFactoryInitializationAotProcessor and library keys
// alike are loaded from it by interface name at build
// time (Spring Framework reference, Ahead of Time
// Optimizations), so every key's comma-separated class
// list names classes nothing in code references. The
// companion META-INF/spring.handlers maps an XML schema
// namespace URI to the NamespaceHandler class Spring's
// XML parsing infrastructure instantiates by name
// (Spring Framework reference, Extensible XML authoring);
// the ':' in the URI is backslash-escaped in properties
// syntax, and the value is the single handler class.
// The spring.schemas companion maps schema locations to
// classpath resources, not classes, and registers
// nothing. Measured first on
// hidden_files/spring-aot-handlers-measure-2026-12-25/
// (9 packages): both files were completely unread,
// shipped and absent shapes identical, the
// interface-method parameters REVIEW, 0 false SAFE; an
// unescaped ':' in a handlers URI is a properties
// separator, so that malformed line names no class and
// registers nothing. The same shipped surfaces as
// spring.factories carry both files; test resources and
// docs register nothing. A registered class's
// non-private method parameters are framework contract,
// marked via the factoriesClass entry flag.
const SPRING_AOT_FACTORIES = 'META-INF/spring/aot.factories';
const SPRING_HANDLERS = 'META-INF/spring.handlers';
function springAotFactoriesClasses(text) {
  const out = [];
  const seen = new Set();
  for (const { key, value } of propertiesEntries(text)) {
    for (const part of value.split(',')) {
      const name = part.trim();
      if (!/^[\w$]+(\.[\w$]+)+$/.test(name)) continue;
      const id = `${key}\n${name}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ key, name });
    }
  }
  return out;
}
function springHandlersClasses(text) {
  const out = [];
  const seen = new Set();
  for (const { key, value } of propertiesEntries(text)) {
    const name = value.trim();
    if (!/^[\w$]+(\.[\w$]+)+$/.test(name)) continue;
    const id = `${key}\n${name}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ namespace: key, name });
  }
  return out;
}

// GraalVM native-image reachability metadata: the
// native-image builder searches META-INF/native-image and
// any subdirectory below it (conventionally
// <group.id>/<artifact.id>) for reflect-config.json,
// proxy-config.json and the unified
// reachability-metadata.json and includes every file it
// finds (GraalVM reference, Reachability Metadata); the
// legacy jni-config.json and serialization-config.json
// sit in the same directory and are included the same
// way. The
// per-feature files were consolidated into the unified
// file in GraalVM for JDK 23 and are deprecated but still
// accepted; the tracing agent now writes the unified
// file, whose schema allows exactly reflection,
// resources and foreign top-level keys (JNI and
// serialization are jniAccessible / serializable flags
// on a reflection entry, not top-level arrays). A reflect
// entry names a class plus the methods and fields accessed
// reflectively — private members included — or the
// allDeclared and allPublic flags covering whole member
// sets; a proxy entry names the interfaces a JDK dynamic
// proxy implements, either as an object with an interfaces
// list or, in the legacy form, as a bare array of interface
// names. Nothing in code needs to reference a named class:
// a DTO a framework deserializes reflectively in the native
// binary is named only here. Measured first on
// hidden_files/native-image-measure-2026-12-25/ (9
// packages): both files were completely unread — shipped,
// docs and test-resources copies graded identically, the
// named class and its cascade REVIEW with no entry
// evidence, a named private method REVIEW only through
// string mention, 0 false SAFE. A shipped file registers
// each named class main-class-shaped on the same surfaces
// as spring.factories; the members a reflect entry names
// (and the member sets its flags cover) are
// framework-invoked, marked in graph.js via the nativeImage
// entry flag, and their parameters are part of the
// reflective signature. The condition.typeReachable class
// only gates when an entry applies, so it registers
// nothing; parameterTypes name signature types the string
// mention already protects. The companion
// resource-config.json's patterns name classpath
// resources, not classes, and register nothing (its
// bundle classNames are the exception below). The unified file
// registers the same way: a reflection entry's string
// type (or each interface of a proxy type object) with
// its named methods, fields and member-set flags, and a
// foreign.directUpcalls entry's class with the method
// native code calls. Its resources entries name
// classpath resources and bundle base names, a lambda
// type object names where a lambda is defined, and a
// condition (typeReached in the current schema,
// typeReachable in older metadata) only gates when an
// entry applies — none of those register anything.
// Measured first on
// hidden_files/reachability-metadata-measure-2026-12-25/
// (10 packages): the shipped unified file graded exactly
// like the docs copy, 0 false SAFE, while junit5 ships a
// real one naming a nested serializable form. The two
// remaining legacy files register the same way: a
// jni-config.json entry has the reflect-config shape
// (the JDK 21 reference says its example is the same as
// reflect-config's), because native code looks the class
// and its named methods and fields up by name; a
// serialization-config.json is an object whose types
// name the classes Java serialization accesses
// reflectively (a customTargetConstructorClass names
// the class whose constructor deserialization calls, so
// it registers too) and whose proxies name the
// interfaces of a serializable dynamic proxy, while its
// lambdaCapturingTypes name where a serialized lambda
// is defined, not a loaded entry, and register nothing
// (the lambda type object rule above). Measured first
// on hidden_files/jni-serialization-measure-2026-12-25/
// (9 packages): both files completely unread, shipped
// identical to docs (jni 9 findings, serialization 9),
// 0 false SAFE. The last legacy file,
// resource-config.json, is an object whose resources
// patterns name classpath resources and whose bundles
// entries name a bundle base name with either locales
// or classNames — the ResourceBundle subclasses (the
// locale classes, e.g. Messages_en) the runtime loads
// by name, so each classNames entry registers like a
// serialization types entry, while the patterns and
// the base name itself register nothing. Measured
// first on
// hidden_files/resource-bundle-measure-2026-12-25/
// (8 packages): shipped identical to docs and no-file
// (9 findings), 0 false SAFE. The builder also picks up
// native-image.properties anywhere below
// META-INF/native-image automatically and turns its Args
// property into command-line options (GraalVM reference,
// Native Image Build Configuration). A few Args options
// name classes nothing in code references: -H:Class is
// the entry-point class whose main method the executable
// runs; --initialize-at-build-time and
// --initialize-at-run-time list the packages and classes
// whose initializers run at build or run time;
// --link-at-build-time lists the packages and classes
// required to be fully defined at build time;
// --trace-class-initialization lists class names;
// --features lists the feature implementation classes the
// builder instantiates. Those register like a
// serialization types entry (the -H:Class main method is
// framework-invoked). The other Args options name no
// class: -H:IncludeResourceBundles names bundle base
// names (the resource-config name rule above, not
// classes), -H:IncludeResources names resource patterns,
// -H:Name and the ImageName property name the output
// executable, and JavaArgs goes to the builder JVM. A
// package entry in an initialization or link list
// registers only an exact class-name match — packages
// are not expanded, so a package-only entry registers
// nothing rather than crediting a whole package. The
// file is a Java properties file, so a repeated Args key
// keeps only its last value. Measured first on
// hidden_files/native-image-properties-measure-2026-12-26/
// (9 packages): shipped identical to docs and no-file
// (9 findings), 0 false SAFE. One Args option is
// deliberately not read here: -H:Preserve (GraalVM 25,
// keep whole packages/modules/classes in the executable)
// is command-line only — GraalVM's PreserveHelp says it
// "cannot be embedded in the native-image.properties
// files" — so a Preserve token in Args registers nothing
// (pinned control), and the preserve reader below reads
// it where the command line is declared in the repo:
// the Maven native plugin's and the Gradle plugin's
// buildArgs. The main class itself can be named three
// ways on that command line (GraalVM reference, Native
// Image Build Overview; the builder's own usage line):
// a bare positional class (native-image [options] class
// [imagename] [options] — a second bare token is the
// output image name, not a class), -jar <jarfile>
// [imagename] (the manifest names the class, so neither
// token registers), and --module / -m
// <module>[/<mainclass>] (the class part registers; a
// module alone names no class here). Those forms are
// command-line forms: the properties Args property is
// documented as command-line *options* (the documented
// in-properties main-class form is -H:Class, which is
// what Spring AOT and Micronaut emit there), and module
// options are considered before the module path is
// scanned — before an embedded properties file is even
// found — so a bare class or --module in Args registers
// nothing (pinned controls, like -H:Preserve there).
// The same parser reads the buildArgs the Maven and
// Gradle native plugins pass to the builder, which is
// the declared command line: there the bare and
// --module forms register, and so do -H:Class and the
// class-list options, which were unread from buildArgs.
// Options that take a separate value (-cp, -p,
// --module-path, --add-modules and friends) consume
// their value, so a classpath entry that happens to
// look like a class name is never taken for the main
// class. Measured first on
// hidden_files/main-class-args-measure-2026-12-26/
// (15 packages): every main-class form unread, shipped
// identical to no-file (7 findings), 0 false SAFE.
// Either surface can name an @argument file instead of
// spelling the options out (GraalVM reference,
// Command-line Options): the file holds options in Java
// launcher argument-file syntax (comments, quoted
// tokens), a first-line value-continuations marker lets
// an option ending in =... join the following values
// with commas, and an @file in properties Args resolves
// relative to the properties file's directory inside
// the same classpath entry — expanded options keep the
// properties restrictions, so a bare class, --module or
// -H:Preserve there still registers nothing, while the
// same file named from buildArgs is command line and
// registers all three. Measured first on
// hidden_files/native-image-argfile-measure-2026-12-26/
// (12 packages): no @file shape registered, 0 false
// SAFE. A nested @file inside an argument file is not
// opened (recursion is dev-docs only so far), and an
// unreferenced .args file registers nothing.
function nativeImageConfigKind(shipped) {
  const s = String(shipped || '');
  if (/^META-INF\/native-image\/(?:[^/]+\/)*native-image\.properties$/.test(s)) {
    return 'properties';
  }
  if (/^META-INF\/native-image\/(?:[^/]+\/)*reachability-metadata\.json$/.test(s)) {
    return 'reachability';
  }
  const m = /^META-INF\/native-image\/(?:[^/]+\/)*(reflect|proxy|jni|serialization|resource)-config\.json$/
    .exec(s);
  return m ? m[1] : null;
}
const NATIVE_IMAGE_MEMBER_FLAGS = [
  'allDeclaredMethods', 'allPublicMethods',
  'allDeclaredFields', 'allPublicFields',
  'allDeclaredConstructors', 'allPublicConstructors',
  'queryAllDeclaredMethods', 'queryAllPublicMethods',
  'queryAllDeclaredConstructors', 'queryAllPublicConstructors',
];
// Split a raw option string into tokens, honoring
// single and double quotes (a quoted token keeps its
// inner text, the quotes themselves drop).
function nativeImageOptionTokens(raw) {
  const tokens = [];
  const text = String(raw || '');
  let i = 0;
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i])) i++;
    if (i >= text.length) break;
    let token = '';
    while (i < text.length && !/\s/.test(text[i])) {
      const ch = text[i];
      if (ch === '"' || ch === "'") {
        i++;
        while (i < text.length && text[i] !== ch) {
          if (text[i] === '\\' && i + 1 < text.length
            && (text[i + 1] === ch || text[i + 1] === '\\')) i++;
          token += text[i++];
        }
        i++; // closing quote, if present
      } else {
        token += ch;
        i++;
      }
    }
    if (token) tokens.push(token);
  }
  return tokens;
}
// The tokens an @argument file holds: Java launcher
// argument-file syntax — whitespace-separated, '#'
// at a token start comments to end of line, quoted
// tokens keep their inner text. With the exact
// first-line marker '# native-image:
// value-continuations', an option ending in '=...'
// joins the following values with commas until a blank
// line, another '=...' option, or end of file (the
// reference's own preserve.args example).
function argumentFileTokens(text) {
  const lines = String(text || '').split(/\r?\n/);
  const continuations = lines.length > 0
    && lines[0].trim() === '# native-image: value-continuations';
  const tokens = [];
  let pending = null;
  const flush = () => {
    if (pending) {
      tokens.push(pending.values.length
        ? `${pending.head}${pending.values.join(',')}`
        : pending.head);
      pending = null;
    }
  };
  for (let li = continuations ? 1 : 0; li < lines.length; li++) {
    const line = lines[li];
    if (continuations && !line.trim()) { flush(); continue; }
    // A comment line, or a trailing comment after tokens.
    const uncommented = line.replace(/(^|\s)#.*$/, '$1');
    for (const token of nativeImageOptionTokens(uncommented)) {
      if (continuations && token.endsWith('=...')) {
        flush();
        pending = { head: token.slice(0, -3), values: [] };
      } else if (pending) {
        pending.values.push(token);
      } else {
        tokens.push(token);
      }
    }
  }
  flush();
  return tokens;
}
// Expand @argument-file tokens in place, preserving
// order (a -H:Preserve=none inside a file resets only
// the selections before it). ctx.baseDir is where a
// relative reference resolves (the module/project
// directory for buildArgs, the properties file's
// directory for Args); ctx.rootDir bounds the file a
// reference may open, and ctx.shippedDir (properties
// only) is the shipped directory the reference must
// stay inside — an escaping reference registers
// nothing, as the builder rejects it. A missing file
// registers nothing. Expansion is one level: an @file
// token inside an argument file is left as-is and
// registers nothing downstream.
function expandNativeImageArgFiles(rawTokens, ctx) {
  const tokens = [];
  for (const raw of rawTokens || []) {
    tokens.push(...nativeImageOptionTokens(raw));
  }
  if (!ctx || !ctx.baseDir) return tokens;
  const out = [];
  for (const token of tokens) {
    if (!/^@[^@]/.test(token)) { out.push(token); continue; }
    const ref = token.slice(1);
    if (ctx.shippedDir !== undefined) {
      if (path.isAbsolute(ref)) continue;
      const shipped = path.posix.normalize(
        path.posix.join(ctx.shippedDir || '.', ref.split(path.sep).join('/')));
      if (shipped === '..' || shipped.startsWith('../')) continue;
    }
    const resolved = path.resolve(ctx.baseDir, ref);
    if (ctx.rootDir && resolved !== ctx.rootDir
      && !resolved.startsWith(ctx.rootDir + path.sep)) continue;
    let text;
    try {
      if (!fs.statSync(resolved).isFile()) continue;
      text = fs.readFileSync(resolved, 'utf8');
    } catch (_) { continue; }
    out.push(...argumentFileTokens(text));
  }
  return out;
}
// The argument-file context for a shipped
// native-image.properties: references resolve beside
// the source file, bounded by the source directory
// that maps to the classpath root, and must stay
// inside the shipped classpath entry.
function nativeImageArgFileContext(sourceFile, shippedPath) {
  const segments = String(shippedPath || '').split('/').filter(Boolean);
  let rootDir = path.dirname(sourceFile);
  for (let i = 1; i < segments.length; i++) rootDir = path.dirname(rootDir);
  return {
    baseDir: path.dirname(sourceFile),
    rootDir,
    shippedDir: segments.slice(0, -1).join('/'),
  };
}
// The classes a native-image command line names: the
// main class (bare positional, or the class part of
// --module / -m <module>/<mainclass>, or -H:Class) with
// its main method framework-invoked, and the class-list
// options. A second bare token is the output image
// name; -jar consumes its jarfile and leaves the image
// name as the next bare token; options taking a
// separate value consume it. -H:IncludeResourceBundles
// names bundle base names, -H:IncludeResources resource
// patterns, and -H:Name the output executable: none of
// those name a class this reader registers. An
// @argument-file token reaching here unexpanded (a
// nested reference, or no context to resolve it)
// registers nothing either.
function nativeImageArgClasses(rawTokens, commandLine) {
  const tokens = [];
  for (const raw of rawTokens || []) {
    for (const token of String(raw || '').split(/\s+/)) {
      if (token) tokens.push(token.replace(/^['"]|['"]$/g, ''));
    }
  }
  const byName = new Map();
  const add = (name, methods) => {
    const trimmed = String(name || '').trim().replace(/^['"]|['"]$/g, '');
    if (!/^[\w$]+(\.[\w$]+)*$/.test(trimmed)) return;
    if (!byName.has(trimmed)) {
      byName.set(trimmed, { name: trimmed, methods: [], fields: [], flags: [] });
    }
    const entry = byName.get(trimmed);
    for (const m of methods) if (!entry.methods.includes(m)) entry.methods.push(m);
  };
  const LIST_OPTIONS = [
    '--initialize-at-build-time', '--initialize-at-run-time',
    '--link-at-build-time', '--trace-class-initialization',
    '--features',
  ];
  const VALUE_OPTIONS = new Set([
    '-cp', '-classpath', '--class-path', '-p', '--module-path',
    '--add-modules', '--add-exports', '--add-opens', '--add-reads',
    '--patch-module', '-o', '--configurations-path',
  ]);
  let positionalSeen = false;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === '-jar') {
      // The manifest names the main class; the jarfile is
      // consumed and a following bare token is the image
      // name.
      i++;
      positionalSeen = true;
      continue;
    }
    const moduleMatch = /^(?:--module|-m)(?:=(.*))?$/.exec(token);
    if (moduleMatch) {
      const value = moduleMatch[1] !== undefined ? moduleMatch[1] : tokens[++i];
      const slash = String(value || '').indexOf('/');
      // Only on the declared command line (buildArgs):
      // in properties Args the module option arrives too
      // late to select the main class.
      if (commandLine && slash > 0) add(String(value).slice(slash + 1), ['main']);
      positionalSeen = true;
      continue;
    }
    if (token.startsWith('-H:Class=')) {
      add(token.slice('-H:Class='.length), ['main']);
      continue;
    }
    let handled = false;
    for (const option of LIST_OPTIONS) {
      if (token.startsWith(`${option}=`)) {
        for (const name of token.slice(option.length + 1).split(',')) add(name, []);
        handled = true;
      } else if (token === option && tokens[i + 1] && !tokens[i + 1].startsWith('-')) {
        for (const name of tokens[++i].split(',')) add(name, []);
        handled = true;
      }
    }
    if (handled) continue;
    if (VALUE_OPTIONS.has(token)) { i++; continue; }
    if (token.startsWith('-') || token.startsWith('@')) continue;
    // A bare token: on the declared command line the
    // first is the main class and the second the output
    // image name; in properties Args a bare token is not
    // an option and registers nothing.
    if (commandLine && !positionalSeen) add(token, ['main']);
    positionalSeen = true;
  }
  return [...byName.values()];
}
function nativeImageClasses(text, kind, argFileCtx) {
  if (kind === 'properties') {
    // A Java properties file: a repeated Args key keeps
    // only its last value, and Args is a whitespace-split
    // option list (backslash continuations are joined by
    // the properties parser).
    let args = null;
    for (const { key, value } of propertiesEntries(text)) {
      if (key === 'Args') args = value;
    }
    if (args === null) return [];
    // An @file in Args expands under the properties
    // restrictions: commandLine stays false, so a bare
    // class, --module or -H:Preserve inside it registers
    // nothing, exactly as spelled out in Args itself.
    return nativeImageArgClasses(
      expandNativeImageArgFiles([args], argFileCtx), false);
  }
  let parsed;
  try { parsed = JSON.parse(String(text || '')); } catch (_) { return []; }
  if (kind === 'reachability' || kind === 'serialization' || kind === 'resource') {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  } else if (!Array.isArray(parsed)) return [];
  const byName = new Map();
  const add = (name, methods, fields, flags) => {
    if (typeof name !== 'string') return;
    const trimmed = name.trim();
    if (!/^[\w$]+(\.[\w$]+)*$/.test(trimmed)) return;
    if (!byName.has(trimmed)) {
      byName.set(trimmed, { name: trimmed, methods: [], fields: [], flags: [] });
    }
    const entry = byName.get(trimmed);
    for (const m of methods) if (!entry.methods.includes(m)) entry.methods.push(m);
    for (const f of fields) if (!entry.fields.includes(f)) entry.fields.push(f);
    for (const f of flags) if (!entry.flags.includes(f)) entry.flags.push(f);
  };
  const membersOf = (item) => {
    const methods = [];
    for (const key of ['methods', 'queriedMethods']) {
      if (!Array.isArray(item[key])) continue;
      for (const m of item[key]) {
        if (m && typeof m.name === 'string' && m.name) methods.push(m.name);
      }
    }
    const fields = [];
    if (Array.isArray(item.fields)) {
      for (const f of item.fields) {
        if (f && typeof f.name === 'string' && f.name) fields.push(f.name);
      }
    }
    const flags = NATIVE_IMAGE_MEMBER_FLAGS.filter((f) => item[f] === true);
    return { methods, fields, flags };
  };
  if (kind === 'reachability') {
    const reflection = Array.isArray(parsed.reflection) ? parsed.reflection : [];
    for (const item of reflection) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      if (typeof item.type === 'string') {
        const { methods, fields, flags } = membersOf(item);
        add(item.type, methods, fields, flags);
      } else if (item.type && Array.isArray(item.type.proxy)) {
        for (const name of item.type.proxy) add(name, [], [], []);
      }
      // A lambda type object registers nothing: it names
      // where a lambda is defined, not a loaded entry.
    }
    const foreign = parsed.foreign;
    const upcalls = foreign && Array.isArray(foreign.directUpcalls)
      ? foreign.directUpcalls : [];
    for (const item of upcalls) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const methods = typeof item.method === 'string' && item.method
        ? [item.method] : [];
      add(item.class, methods, [], []);
    }
    return [...byName.values()];
  }
  if (kind === 'resource') {
    const bundles = Array.isArray(parsed.bundles) ? parsed.bundles : [];
    for (const item of bundles) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      if (!Array.isArray(item.classNames)) continue;
      for (const name of item.classNames) add(name, [], [], []);
    }
    // The bundle base name and the resources patterns
    // name classpath resources, not classes.
    return [...byName.values()];
  }
  if (kind === 'serialization') {
    const types = Array.isArray(parsed.types) ? parsed.types : [];
    for (const item of types) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      add(item.name, [], [], []);
      add(item.customTargetConstructorClass, [], [], []);
    }
    const proxies = Array.isArray(parsed.proxies) ? parsed.proxies : [];
    for (const item of proxies) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      if (!Array.isArray(item.interfaces)) continue;
      for (const name of item.interfaces) add(name, [], [], []);
    }
    // lambdaCapturingTypes register nothing: they name
    // where a serialized lambda is defined, not a loaded
    // entry.
    return [...byName.values()];
  }
  for (const item of parsed) {
    if (kind === 'proxy') {
      const interfaces = Array.isArray(item)
        ? item
        : (item && Array.isArray(item.interfaces) ? item.interfaces : []);
      for (const name of interfaces) add(name, [], [], []);
      continue;
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const { methods, fields, flags } = membersOf(item);
    add(item.name, methods, fields, flags);
  }
  return [...byName.values()];
}
// -H:Preserve build arguments (GraalVM 25): the builder
// keeps every class of the selected packages, modules or
// classpath entries in the executable, with reflection
// metadata, even when static analysis cannot discover
// them — so a preserved class is kept surface exactly
// like a reflect-config entry naming it with no members
// (class suppressed, non-private methods cascade roots,
// unnamed dead privates stay SAFE). The option is
// command-line only and cannot be embedded in
// native-image.properties (see above), so it is read
// where the repo declares the native-image command line:
// the Maven native-maven-plugin's <buildArgs> and the
// Gradle graalvmNative binaries' buildArgs (the main and
// all binaries; the test binary builds a test image and
// registers nothing here). Selectors, comma-separated
// and repeatable: all, none (disables every previous
// selection), module=<module> (module=ALL-UNNAMED is the
// whole classpath), package=<package> (that package
// only) and package=<package>.* (the package and its
// subpackages). path=<cp-entry> names a classpath entry
// — in a repo that is build output or a dependency jar,
// not checked-in sources — and registers nothing
// (recorded limit). Measured first on
// hidden_files/preserve-measure-2026-12-26/ (8 packages):
// Preserve unread on every surface, the properties copy
// identical to no-file, 0 false SAFE.
function preserveSelectors(args) {
  let selectors = [];
  for (const arg of args || []) {
    const token = String(arg || '').trim().replace(/^['"]|['"]$/g, '');
    if (!token.startsWith('-H:Preserve=')) continue;
    for (const raw of token.slice('-H:Preserve='.length).split(',')) {
      const sel = raw.trim();
      if (!sel) continue;
      if (sel === 'none') { selectors = []; continue; }
      if (sel === 'all') { selectors.push({ kind: 'all' }); continue; }
      const pkg = /^package=([\w$]+(?:\.[\w$]+)*)(\.\*)?$/.exec(sel);
      if (pkg) {
        selectors.push({ kind: 'package', name: pkg[1], subpackages: Boolean(pkg[2]) });
        continue;
      }
      const mod = /^module=([\w$]+(?:\.[\w$]+)*|ALL-UNNAMED)$/.exec(sel);
      if (mod) selectors.push({ kind: 'module', name: mod[1] });
      // path=<cp-entry> and anything unrecognized register
      // nothing.
    }
  }
  return selectors;
}

// Entry records for every class a Preserve selection
// keeps, resolved inside the owning module: candidate
// .java/.kt files under dir, narrowed to the declared
// main source roots when any candidate sits under one
// (a test-source copy of a preserved package ships in
// no main image), otherwise excluding src/test shapes.
// A module selector matches the module-info.java under
// the candidates declaring that module name and keeps
// the classes under its source root; ALL-UNNAMED and
// all keep every candidate.
function preserveEntries(dir, args, candidateFiles, mainRoots, reason) {
  const selectors = preserveSelectors(args);
  if (!selectors.length) return [];
  const prefix = `${dir}${path.sep}`;
  let candidates = (candidateFiles || []).filter((f) => f.startsWith(prefix)
    && /\.(java|kt)$/i.test(f)
    && path.basename(f) !== 'module-info.java');
  if (mainRoots && mainRoots.length) {
    const rooted = candidates.filter((f) => mainRoots.some(
      (r) => f === r || f.startsWith(r + path.sep)));
    if (rooted.length) candidates = rooted;
  }
  if (!mainRoots || !mainRoots.length) {
    candidates = candidates.filter((f) => !toPosix(f).includes('/src/test/'));
  }
  // Module roots by declared module name.
  const moduleRoots = new Map();
  if (selectors.some((s) => s.kind === 'module' && s.name !== 'ALL-UNNAMED')) {
    for (const f of candidateFiles || []) {
      if (!f.startsWith(prefix) || path.basename(f) !== 'module-info.java') continue;
      let text;
      try { text = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
      const m = /\bmodule\s+([\w$]+(?:\.[\w$]+)*)\s*\{/.exec(text);
      if (m && !moduleRoots.has(m[1])) moduleRoots.set(m[1], path.dirname(f));
    }
  }
  const out = [];
  for (const file of candidates) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (_) { continue; }
    const pm = /^\s*package\s+([\w$]+(?:\.[\w$]+)*)\s*;?/m.exec(text);
    const pkg = pm ? pm[1] : '';
    const kept = selectors.some((sel) => {
      if (sel.kind === 'all') return true;
      if (sel.kind === 'package') {
        return pkg === sel.name
          || (sel.subpackages && pkg.startsWith(`${sel.name}.`));
      }
      if (sel.name === 'ALL-UNNAMED') return true;
      const root = moduleRoots.get(sel.name);
      return Boolean(root) && (file === root || file.startsWith(root + path.sep));
    });
    if (!kept) continue;
    const classNames = new Set();
    const classRe = /\b(?:class|interface|enum|record|object)\s+([A-Za-z_$][\w$]*)/g;
    let cm;
    while ((cm = classRe.exec(text))) classNames.add(cm[1]);
    if (!classNames.size) {
      classNames.add(path.basename(file).replace(/\.(java|kt)$/i, ''));
    }
    for (const simple of classNames) {
      const fqcn = pkg ? `${pkg}.${simple}` : simple;
      out.push({
        file,
        reason,
        mainClass: fqcn,
        nativeImage: { name: fqcn, methods: [], fields: [], flags: [] },
      });
    }
  }
  return out;
}
function nativeImageReasonHead(kind) {
  if (kind === 'proxy') {
    return 'GraalVM native-image proxy registration (proxy-config.json';
  }
  if (kind === 'reachability') {
    return 'GraalVM native-image reachability registration (reachability-metadata.json';
  }
  if (kind === 'jni') {
    return 'GraalVM native-image JNI registration (jni-config.json';
  }
  if (kind === 'serialization') {
    return 'GraalVM native-image serialization registration (serialization-config.json';
  }
  if (kind === 'resource') {
    return 'GraalVM native-image resource bundle registration (resource-config.json';
  }
  if (kind === 'properties') {
    return 'GraalVM native-image build registration (native-image.properties';
  }
  return 'GraalVM native-image reflection registration (reflect-config.json';
}

// Spring Boot auto-configuration replacements: when a
// starter renames an auto-configuration class, Boot reads
// META-INF/spring/org.springframework.boot.autoconfigure.
// AutoConfiguration.replacements from the jar to resolve
// the old name in excludes and before/after ordering to
// the new class (old=new, properties syntax). The Boot
// docs say the imports file should also only reference
// the replacement class, so in the usual shape the
// imports reader above already registers it; a shipped
// replacements file naming the new class is still
// Boot-read registration evidence for that class when
// the imports file is generated or ships in another
// artifact (over-credit only hides REVIEWs if the
// imports entry was dropped). The old name is only a
// lookup key: a class still present under it registers
// nothing, pinned as a control. Measured first on the
// spring-autoconfig fixture (y-replacements-only graded
// exactly like the no-file control, 0 false SAFE). The
// same shipped surfaces as the imports file carry it;
// test resources and docs register nothing.
const SPRING_AUTOCONFIG_REPLACEMENTS = 'META-INF/spring/org.springframework.boot.autoconfigure.AutoConfiguration.replacements';
function springReplacementClasses(text) {
  const out = [];
  for (const { value } of propertiesEntries(text)) {
    const name = value.trim();
    if (/^[\w$]+(\.[\w$]+)+$/.test(name) && !out.includes(name)) out.push(name);
  }
  return out;
}


// Checked-in OSGi Declarative Services descriptors: the
// annotation form registers in graph.js (the build
// generates the descriptor), but a hand-written or
// Eclipse PDE descriptor checked into the repo names its
// implementation class only in XML, and the Service
// Component Runtime reads it only when the bundle
// manifest's Service-Component header lists the shipped
// descriptor path (wildcards allowed in the last path
// segment) — a descriptor no header names is never read,
// and a header naming a path the build does not ship
// reads nothing. Measured first on
// hidden_files/osgi-descriptor-2026-12-23/ (21 packages
// at HEAD ca0af83): every header+descriptor shape
// reported the 8-finding descriptor-only shape (the
// descriptor's string mention keeps the helper live, but
// the component class and its public methods still grade
// REVIEW with no entry evidence), the bnd class-name
// instruction the 11-finding control, 0 false SAFE.
// Readers below collect shipped descriptors and
// Service-Component headers per module as markers on the
// entry list; discover() matches them after every build
// reading (bare, .mvn modes, CI invocations) and graph.js
// validates the implementation class (concrete, public,
// provided services) before registering it
// main-class-shaped, with the descriptor's lifecycle /
// reference members framework-invoked.
function osgiComponentDescriptors(text) {
  const xml = String(text || '').replace(/<!--[\s\S]*?-->/g, '');
  const out = [];
  const attrOf = (attrs, name) => {
    const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs || '');
    return m ? (m[1] !== undefined ? m[1] : m[2]).trim() : '';
  };
  const compRe = /<(?:[\w.-]+:)?component\b([^>]*?)(\/?)>/g;
  let m;
  while ((m = compRe.exec(xml))) {
    const attrs = m[1];
    let inner = '';
    if (!m[2]) {
      const closeRe = /<\/(?:[\w.-]+:)?component\s*>/g;
      closeRe.lastIndex = compRe.lastIndex;
      const close = closeRe.exec(xml);
      if (!close) break;
      inner = xml.slice(compRe.lastIndex, close.index);
      compRe.lastIndex = closeRe.lastIndex;
    }
    const implM = /<(?:[\w.-]+:)?implementation\b([^>]*?)\/?>/.exec(inner);
    const impl = implM ? attrOf(implM[1], 'class') : '';
    if (!impl) continue;
    const members = [];
    for (const name of ['activate', 'deactivate', 'modified']) {
      const v = attrOf(attrs, name);
      if (v) members.push(v);
    }
    const services = [];
    for (const pm of inner.matchAll(/<(?:[\w.-]+:)?provide\b([^>]*?)\/?>/g)) {
      const v = attrOf(pm[1], 'interface');
      if (v) services.push(v);
    }
    for (const rm of inner.matchAll(/<(?:[\w.-]+:)?reference\b([^>]*?)\/?>/g)) {
      for (const name of ['bind', 'unbind', 'updated', 'field']) {
        const v = attrOf(rm[1], name);
        if (v) members.push(v);
      }
    }
    out.push({ impl, members, services });
  }
  return out;
}

// The clauses of a Service-Component header value: a
// comma-separated list of descriptor paths (manifest
// form) or, in bnd instruction form, component class
// names with ;parameter directives (implementation:=,
// activate:=, ...). Commas inside quotes do not split.
function serviceComponentClauses(value) {
  const clauses = [];
  let cur = '';
  let quote = null;
  for (const c of String(value || '')) {
    if (quote) {
      cur += c;
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (c === ',') {
      clauses.push(cur);
      cur = '';
    } else cur += c;
  }
  if (cur.trim()) clauses.push(cur);
  return clauses.map((raw) => {
    const parts = raw.split(';').map((p) => p.trim()).filter(Boolean);
    const name = (parts[0] || '').replace(/^["']|["']$/g, '');
    const members = [];
    let implementation = '';
    for (const param of parts.slice(1)) {
      const pm = /^(activate|deactivate|modified|implementation)\s*:?=\s*(.+)$/.exec(param);
      if (!pm) continue;
      const v = pm[2].trim().replace(/^["']|["']$/g, '');
      if (pm[1] === 'implementation') implementation = v;
      else if (v) members.push(v);
    }
    return { name, members, implementation };
  }).filter((c) => c.name);
}

function serviceComponentHeaderValue(text, backslash) {
  return parseManifestHeaders(text, backslash).get('service-component') || '';
}

// DS annotation inheritance opt-in: bnd does not inspect a
// component's superclasses for @Activate / @Reference by
// default; `-dsannotations-options: inherit` (a .bnd
// instruction, a pom bundle-plugin instruction, or a
// Gradle bnd instruction) makes it use the DS annotations
// found in the class hierarchy. The value is a
// comma-separated option list (inherit, felixExtensions,
// version;minimum=...); only an exact `inherit` option
// counts. Measured first on
// hidden_files/ds-inherit-optin-2026-12-24/ (16 packages
// at HEAD 4b4d1c2): every opt-in shape graded exactly
// like its no-opt-in control, 0 false SAFE.
function dsAnnotationsInheritValue(value) {
  return String(value || '').split(',')
    .some((opt) => opt.trim().split(';')[0].trim() === 'inherit');
}
function dsAnnotationsInherit(text) {
  const joined = String(text || '').replace(/\\\s*\r?\n\s*/g, ' ');
  for (const m of joined.matchAll(/^\s*-dsannotations-options\s*:\s*(.+)$/gm)) {
    if (dsAnnotationsInheritValue(m[1])) return true;
  }
  return false;
}

// Does a header clause name this shipped descriptor path?
// The spec allows wildcards in the last path segment
// only (Bundle.findEntries), so OSGI-INF/*.xml matches
// OSGI-INF/comp.xml and nothing deeper.
function serviceComponentMatches(clauseName, shipped) {
  const pattern = String(clauseName || '').replace(/^\//, '');
  const target = String(shipped || '').replace(/^\//, '');
  if (!pattern || pattern.includes('${')) return false;
  const pSegs = pattern.split('/');
  const tSegs = target.split('/');
  if (pSegs.length !== tSegs.length) return false;
  return pSegs.every((seg, i) => (i === pSegs.length - 1
    ? netlifyGlobMatch(seg, tSegs[i])
    : seg === tSegs[i]));
}

// One webapp surface (batch 147): the directory a war
// build copies to the archive root — Maven's
// warSourceDirectory, Gradle's webAppDirName /
// webAppDirectory, or the src/main/webapp default — plus
// the deployment descriptor it ships (an explicit webXml
// file replaces the directory's WEB-INF/web.xml, which
// the copy would otherwise carry). Three registrations:
// a META-INF/MANIFEST.MF in the directory names launcher
// classes (batch 140's webapp shape, now read at the
// effective directory), the descriptor's servlet /
// filter / listener classes are container-instantiated
// entries, and a non-JVM code file in the directory is
// served product surface (a --fix must never delete it;
// JVM sources register only through the manifest or the
// descriptor, never by being copied — the resources
// rule, batch 142). Code under WEB-INF/ or META-INF/ is
// never served statically and registers nothing as a
// file. includes/excludes are Ant-style patterns over
// the directory-relative path (Maven warSourceIncludes /
// warSourceExcludes); they filter the copied surface,
// never an explicit webXml file. resolveClass maps a
// class name to its files in the owning module;
// substitute interpolates build properties in class
// names (Maven descriptor filtering, fail-open).
function webappEntries(opts) {
  const out = [];
  const {
    webappDir, webXmlFiles, label, webXmlLabel, fileReason,
    codeFiles, allFileSet, substitute, resolveClass,
    includes, excludes, excludeDirs, metadataCompleteDir,
  } = opts;
  const sub = substitute || ((s) => String(s || ''));
  const inScan = (abs) => (allFileSet
    ? allFileSet.has(abs)
    : (fs.existsSync(abs) && fs.statSync(abs).isFile()));
  const ships = (rel) => {
    if (includes && includes.length && !includes.some((p) => netlifyGlobMatch(p, rel))) return false;
    if (excludes && excludes.some((p) => netlifyGlobMatch(p, rel))) return false;
    return true;
  };
  const addClass = (fqcn, reason, extra) => {
    const resolved = sub(fqcn).trim();
    if (!resolved || resolved.includes('${')) return;
    for (const file of resolveClass(resolved)) {
      out.push({ file, reason, mainClass: resolved, ...(extra || {}) });
    }
  };
  if (webappDir) {
    const manifestFile = path.join(webappDir, 'META-INF', 'MANIFEST.MF');
    if (ships('META-INF/MANIFEST.MF') && inScan(manifestFile)) {
      let mtext = '';
      try { mtext = fs.readFileSync(manifestFile, 'utf8'); } catch (_) { mtext = ''; }
      for (const { attr, fqcn } of manifestLaunchClasses(mtext)) {
        addClass(fqcn, `MANIFEST.MF (${label}) <${attr}>`);
      }
    }
    // WEB-INF/classes is the war's classpath root (batch
    // 148): a META-INF/services file there names
    // ServiceLoader providers the container's classloader
    // instantiates by name, exactly like a shipped
    // resources services file (batch 142). A services file
    // at the archive root (META-INF/services) is not on
    // the classpath and registers nothing.
    {
      const servicesDir = path.join(webappDir, 'WEB-INF', 'classes', 'META-INF', 'services');
      let serviceFiles = [];
      try { serviceFiles = fs.readdirSync(servicesDir); } catch (_) { serviceFiles = []; }
      for (const base of serviceFiles.sort()) {
        const f = path.join(servicesDir, base);
        const rel = `WEB-INF/classes/META-INF/services/${base}`;
        if (!ships(rel) || !inScan(f)) continue;
        let stext = '';
        try { stext = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
        for (const line of stext.split(/\r?\n/)) {
          const name = line.replace(/#.*$/, '').trim();
          if (name) addClass(name, `ServiceLoader provider (META-INF/services/${base} in WEB-INF/classes of ${label})`);
        }
      }
    }
    // The same classpath root carries Spring's imports
    // files: Boot and ImportCandidates read them from
    // WEB-INF/classes/META-INF/spring in a war exactly as
    // from a jar's META-INF/spring.
    {
      const springDir = path.join(webappDir, 'WEB-INF', 'classes',
        'META-INF', 'spring');
      let springFiles = [];
      try { springFiles = fs.readdirSync(springDir); } catch (_) { springFiles = []; }
      for (const base of springFiles.sort()) {
        const annotation = springImportsAnnotation(`META-INF/spring/${base}`);
        if (!annotation) continue;
        const importsFile = path.join(springDir, base);
        const rel = `WEB-INF/classes/META-INF/spring/${base}`;
        if (!ships(rel) || !inScan(importsFile)) continue;
        let itext = '';
        try { itext = fs.readFileSync(importsFile, 'utf8'); } catch (_) { itext = ''; }
        for (const name of springImportsClasses(itext)) {
          addClass(name, `${springImportsReasonHead(annotation)} in WEB-INF/classes of ${label})`);
        }
      }
    }
    // The same classpath root carries the replacements
    // file: its replacement class registers the same way.
    {
      const replacementsFile = path.join(webappDir, 'WEB-INF', 'classes',
        'META-INF', 'spring',
        'org.springframework.boot.autoconfigure.AutoConfiguration.replacements');
      const rel = `WEB-INF/classes/${SPRING_AUTOCONFIG_REPLACEMENTS}`;
      if (ships(rel) && inScan(replacementsFile)) {
        let rtext = '';
        try { rtext = fs.readFileSync(replacementsFile, 'utf8'); } catch (_) { rtext = ''; }
        for (const name of springReplacementClasses(rtext)) {
          addClass(name, `Spring Boot auto-configuration replacement (AutoConfiguration.replacements in WEB-INF/classes of ${label})`);
        }
      }
    }
    // The same classpath root carries META-INF/
    // spring.factories: Boot reads its registration keys
    // from WEB-INF/classes in a war exactly as from a jar.
    {
      const factoriesFile = path.join(webappDir, 'WEB-INF', 'classes',
        'META-INF', 'spring.factories');
      const rel = `WEB-INF/classes/${SPRING_FACTORIES}`;
      if (ships(rel) && inScan(factoriesFile)) {
        let ftext = '';
        try { ftext = fs.readFileSync(factoriesFile, 'utf8'); } catch (_) { ftext = ''; }
        for (const { key, name } of springFactoriesClasses(ftext)) {
          addClass(name, `Spring factories registration (${key} in spring.factories in WEB-INF/classes of ${label})`,
            { factoriesClass: name });
        }
      }
    }
    // The same classpath root carries the AOT factories
    // and namespace handlers registries.
    {
      const aotFile = path.join(webappDir, 'WEB-INF', 'classes',
        'META-INF', 'spring', 'aot.factories');
      const rel = `WEB-INF/classes/${SPRING_AOT_FACTORIES}`;
      if (ships(rel) && inScan(aotFile)) {
        let atext = '';
        try { atext = fs.readFileSync(aotFile, 'utf8'); } catch (_) { atext = ''; }
        for (const { key, name } of springAotFactoriesClasses(atext)) {
          addClass(name, `Spring AOT factories registration (${key} in aot.factories in WEB-INF/classes of ${label})`,
            { factoriesClass: name });
        }
      }
      const handlersFile = path.join(webappDir, 'WEB-INF', 'classes',
        'META-INF', 'spring.handlers');
      const hrel = `WEB-INF/classes/${SPRING_HANDLERS}`;
      if (ships(hrel) && inScan(handlersFile)) {
        let htext = '';
        try { htext = fs.readFileSync(handlersFile, 'utf8'); } catch (_) { htext = ''; }
        for (const { namespace, name } of springHandlersClasses(htext)) {
          addClass(name, `Spring namespace handler (${namespace} in spring.handlers in WEB-INF/classes of ${label})`,
            { factoriesClass: name });
        }
      }
    }
    // The same classpath root carries GraalVM native-image
    // metadata under META-INF/native-image, at any depth
    // below it.
    {
      const nativeDir = path.join(webappDir, 'WEB-INF', 'classes',
        'META-INF', 'native-image');
      const walkNative = (dir, relPrefix) => {
        let names = [];
        try { names = fs.readdirSync(dir); } catch (_) { return; }
        for (const base of names.sort()) {
          const f = path.join(dir, base);
          const rel = `${relPrefix}/${base}`;
          let stat = null;
          try { stat = fs.statSync(f); } catch (_) { continue; }
          if (stat.isDirectory()) { walkNative(f, rel); continue; }
          const kind = nativeImageConfigKind(rel.slice('WEB-INF/classes/'.length));
          if (!kind || !ships(rel) || !inScan(f)) continue;
          let ntext = '';
          try { ntext = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
          for (const entry of nativeImageClasses(ntext, kind,
            nativeImageArgFileContext(f, rel.slice('WEB-INF/classes/'.length)))) {
            addClass(entry.name, `${nativeImageReasonHead(kind)} in WEB-INF/classes of ${label})`,
              { nativeImage: entry });
          }
        }
      };
      walkNative(nativeDir, 'WEB-INF/classes/META-INF/native-image');
    }
    const prefix = `${webappDir}${path.sep}`;
    for (const file of codeFiles || []) {
      if (!file.startsWith(prefix)) continue;
      const ext = path.extname(file).toLowerCase();
      if (ext === '.java' || ext === '.kt') continue;
      const rel = toPosix(path.relative(webappDir, file));
      if (rel.startsWith('WEB-INF/') || rel.startsWith('META-INF/')) continue;
      if ((excludeDirs || []).some((d) => file === d || file.startsWith(d + path.sep))) continue;
      if (!ships(rel)) continue;
      out.push({ file, reason: fileReason });
    }
  }
  const descriptors = webXmlFiles && webXmlFiles.length
    ? webXmlFiles
    : (webappDir && ships('WEB-INF/web.xml')
      ? [path.join(webappDir, 'WEB-INF', 'web.xml')]
      : []);
  for (const descriptor of descriptors) {
    if (!inScan(descriptor)) continue;
    let xtext = '';
    try { xtext = fs.readFileSync(descriptor, 'utf8'); } catch (_) { continue; }
    const explicit = Boolean(webXmlFiles && webXmlFiles.length);
    const dlabel = explicit ? (webXmlLabel || label) : label;
    // A metadata-complete effective descriptor disables
    // annotation scanning for the module (batch 149): the
    // marker rides the entry list to noteBuildEntry, which
    // records the module directory instead of an entry.
    // Descriptor-declared classes above/below still
    // register — metadata-complete stops scanning, not
    // the descriptor itself.
    if (metadataCompleteDir && webXmlMetadataComplete(sub(xtext))) {
      out.push({ file: descriptor, metadataComplete: metadataCompleteDir });
    }
    for (const { tag, fqcn } of webXmlClasses(xtext)) {
      addClass(fqcn, `web.xml (${dlabel}) <${tag}>`);
    }
  }
  return out;
}

// Ant manifest entries (batch 140): a build.xml jar/war/ear task
// takes a manifest="path" attribute or a nested <manifest>
// element whose <attribute name="Main-Class" value="..."/>
// children write the archive manifest; the standalone <manifest>
// task writes the same attributes to its file. Ant properties
// (<property name="..." value="..."/>) substitute ${name} in
// attribute values and manifest paths, and paths resolve from
// the project basedir. A manifest file the scan does not hold
// (a build output, a path outside the checkout) registers
// nothing.
function antManifestEntries(dir, text, codeFiles, allFileSet) {
  const out = [];
  if (!text) return out;
  const xml = String(text).replace(/<!--[\s\S]*?-->/g, '');
  const projectM = /<project\b([^>]*)>/.exec(xml);
  const basedirM = projectM && /\bbasedir\s*=\s*"([^"]*)"/.exec(projectM[1]);
  const props = new Map();
  const propRe = /<property\s+([^>]*?)\/>/g;
  let pm;
  while ((pm = propRe.exec(xml))) {
    const name = /\bname\s*=\s*"([^"]*)"/.exec(pm[1]);
    const value = /\bvalue\s*=\s*"([^"]*)"/.exec(pm[1]);
    if (name && value && !props.has(name[1])) props.set(name[1], value[1]);
  }
  const baseDir = basedirM ? path.resolve(dir, basedirM[1]) : dir;
  const substitute = (s) => String(s || '').replace(/\$\{([^}]+)\}/g, (whole, name) => {
    if (name === 'basedir') return baseDir;
    return props.has(name) ? props.get(name) : whole;
  });
  const addMainClass = (fqcn, source) => {
    const resolved = substitute(fqcn).trim();
    for (const file of resolveJavaMainClass(baseDir, resolved, codeFiles)) {
      out.push({ file, reason: `Ant main class (${source})`, mainClass: resolved });
    }
  };
  const addManifestFile = (rawPath, source) => {
    const resolvedPath = path.resolve(baseDir, substitute(rawPath));
    const inScan = allFileSet
      ? allFileSet.has(resolvedPath)
      : (fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).isFile());
    if (!inScan) return;
    let mtext = '';
    try { mtext = fs.readFileSync(resolvedPath, 'utf8'); } catch (_) { return; }
    for (const { attr, fqcn } of manifestLaunchClasses(mtext)) {
      addMainClass(fqcn, `${path.basename(resolvedPath)} <${attr}> via ${source}`);
    }
  };
  const addManifestAttributes = (inner, source) => {
    const attrRe = /<attribute\s+([^>]*?)\/>/g;
    let am;
    while ((am = attrRe.exec(inner))) {
      const name = /\bname\s*=\s*"([^"]*)"/.exec(am[1]);
      const value = /\bvalue\s*=\s*"([^"]*)"/.exec(am[1]);
      if (!name || !value) continue;
      const canonical = MANIFEST_LAUNCH_ATTRS.find((a) => a.toLowerCase() === name[1].trim().toLowerCase());
      if (canonical) addMainClass(value[1].split(';')[0], `<manifest> <${canonical}> in ${source}`);
    }
  };
  // The Ant war task's webxml attribute (batch 147) names
  // the deployment descriptor copied to WEB-INF/web.xml;
  // its servlet / filter / listener classes are
  // container-instantiated entries.
  const addWebXmlFile = (rawPath) => {
    const resolvedPath = path.resolve(baseDir, substitute(rawPath));
    const inScan = allFileSet
      ? allFileSet.has(resolvedPath)
      : (fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).isFile());
    if (!inScan) return;
    let xtext = '';
    try { xtext = fs.readFileSync(resolvedPath, 'utf8'); } catch (_) { return; }
    if (webXmlMetadataComplete(substitute(xtext))) {
      out.push({ file: resolvedPath, metadataComplete: dir });
    }
    for (const { tag, fqcn } of webXmlClasses(xtext)) {
      const resolved = substitute(fqcn).trim();
      for (const file of resolveJavaMainClass(baseDir, resolved, codeFiles)) {
        out.push({ file, reason: `Ant web.xml (<${tag}> via build.xml <war webxml=>)`, mainClass: resolved });
      }
    }
  };
  for (const task of ['jar', 'war', 'ear']) {
    for (const block of xmlBlocks(xml, task)) {
      const openTag = new RegExp(`^<${task}\\b([^>]*)>`)
        .exec(xml.slice(block.start, xml.indexOf('>', block.start) + 1));
      const attrs = openTag ? openTag[1] : '';
      const manifestAttr = /\bmanifest\s*=\s*"([^"]*)"/.exec(attrs);
      if (manifestAttr) addManifestFile(manifestAttr[1], `build.xml <${task} manifest=>`);
      if (task === 'war') {
        const webxmlAttr = /\bwebxml\s*=\s*"([^"]*)"/.exec(attrs);
        if (webxmlAttr) addWebXmlFile(webxmlAttr[1]);
      }
      for (const manifest of xmlBlocks(block.inner, 'manifest')) {
        addManifestAttributes(manifest.inner, `build.xml <${task}>`);
      }
    }
    // Self-closing <jar ... manifest="..."/> carries no block.
    const selfRe = new RegExp(`<${task}\\b([^>]*?)\\/>`, 'g');
    let sm;
    while ((sm = selfRe.exec(xml))) {
      const manifestAttr = /\bmanifest\s*=\s*"([^"]*)"/.exec(sm[1]);
      if (manifestAttr) addManifestFile(manifestAttr[1], `build.xml <${task} manifest=>`);
      if (task === 'war') {
        const webxmlAttr = /\bwebxml\s*=\s*"([^"]*)"/.exec(sm[1]);
        if (webxmlAttr) addWebXmlFile(webxmlAttr[1]);
      }
    }
  }
  for (const manifest of xmlBlocks(xml, 'manifest')) {
    addManifestAttributes(manifest.inner, 'build.xml <manifest>');
  }
  return out;
}

// Depth-counted <tag>...</tag> blocks in an XML text (a <plugin>
// contains <executions> but never a nested <plugin>, so counting
// same-tag depth is enough). Returns { start, end, inner } spans.
function xmlBlocks(xml, tag) {
  const blocks = [];
  const open = new RegExp(`<${tag}(\\s[^>]*)?>`, 'g');
  let m;
  while ((m = open.exec(xml))) {
    if (m[0].endsWith('/>')) continue;
    const innerRe = new RegExp(`</?${tag}(\\s[^>]*)?>`, 'g');
    innerRe.lastIndex = open.lastIndex;
    let depth = 1;
    let n;
    let closed = false;
    while ((n = innerRe.exec(xml))) {
      if (n[0].startsWith('</')) {
        depth--;
        if (depth === 0) {
          blocks.push({ start: m.index, end: innerRe.lastIndex, inner: xml.slice(open.lastIndex, n.index) });
          open.lastIndex = innerRe.lastIndex;
          closed = true;
          break;
        }
      } else if (!n[0].endsWith('/>')) depth++;
    }
    if (!closed) break;
  }
  return blocks;
}

function xmlTagText(xml, tag) {
  const m = new RegExp(`<${tag}(\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml || '');
  return m ? m[2].trim() : null;
}

function xmlTagTexts(xml, tag) {
  const out = [];
  const re = new RegExp(`<${tag}(\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g');
  let m;
  while ((m = re.exec(xml || ''))) out.push(m[2].trim());
  return out;
}

// Maven .mvn directory (batch 125): the checked-in per-project
// Maven configuration. maven.config carries command-line
// arguments for every invocation (Maven 3.9+: one argument per
// line, # comments from 3.9.3) — a -D user property there
// overrides the pom's own <properties> in interpolation
// (precedence: user > profile > project > system), and -f /
// --file names an alternate POM file (or a directory holding
// pom.xml) that Maven builds instead of ./pom.xml. jvm.config
// carries JVM options; its -D system properties are the lowest
// interpolation layer, filling only names nothing else defines.
// settings files (named by -s / -gs, or .mvn/settings.xml under
// Maven 4) contribute active-profile properties between the
// pom's properties and user properties. The wrapper's
// maven-wrapper.properties pins the Maven distribution — its
// distributionUrl major version decides whether .mvn/settings.xml
// is read at all (Maven 4 reads project settings, Maven 3 does
// not) — and the source wrapper type ships
// .mvn/wrapper/MavenWrapperDownloader.java, which mvnw compiles
// and runs when the wrapper jar is missing. The walk descends
// into .mvn so these files are seen; before this batch the whole
// directory was skipped and every shape above misgraded (probe
// at hidden_files/maven-wrapper-measure-2026-12-18/: 8 live
// files false-SAFE, 5 overridden controls wrongly kept).
// Extensions (.mvn/extensions.xml) name external artifacts by
// coordinates, never local files, and register nothing.

// Tokenize one maven.config line: whitespace-separated arguments
// with single/double quotes preserving spaces (quotes stripped).
// A line whose first non-space character is # is a comment.
function mavenConfigTokens(text) {
  const tokens = [];
  for (const rawLine of String(text || '').split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (/^\s*#/.test(line)) continue;
    let i = 0;
    while (i < line.length) {
      while (i < line.length && /\s/.test(line[i])) i++;
      if (i >= line.length) break;
      let token = '';
      while (i < line.length && !/\s/.test(line[i])) {
        const c = line[i];
        if (c === '"' || c === "'") {
          i++;
          while (i < line.length && line[i] !== c) { token += line[i]; i++; }
          if (i < line.length) i++;
        } else { token += c; i++; }
      }
      if (token) tokens.push(token);
    }
  }
  return tokens;
}

function mavenPropertyPair(text) {
  const eq = String(text || '').indexOf('=');
  const name = (eq === -1 ? String(text || '') : String(text).slice(0, eq)).trim();
  if (!name || /[\s$]/.test(name)) return null;
  return [name, eq === -1 ? 'true' : String(text).slice(eq + 1)];
}

// Parse Maven command-line arguments (a .mvn/maven.config
// file's tokens, or a CI invocation's words — batch 136):
// -D/--define user properties (last wins, as on the command
// line), -f/--file alternate POM, -s/--settings and
// -gs/--global-settings settings files, and the goal tokens
// (lifecycle phases and plugin goals like exec:java). Other
// options register nothing here: -P profiles (profile builds
// are read unconditionally by mavenEntries), -pl module
// selection (entries union over invocations, so narrowing one
// invocation removes nothing another keeps live), -T threads.
function parseMavenArgs(tokens) {
  const out = { properties: new Map(), file: null, settings: null, globalSettings: null, goals: [] };
  const takeValue = (token, short, long, i) => {
    if (long && token.startsWith(`${long}=`)) return [token.slice(long.length + 1), i];
    if (token === short || token === long) return [tokens[i + 1] || null, i + 1];
    if (short && token.startsWith(short) && token.length > short.length) {
      const attached = token.slice(short.length);
      // -ff is --fail-fast, not -f with an attached value; an
      // attached path names a file or directory, so require a
      // path shape before treating it as one.
      if (short === '-f' && attached === 'f') return [null, i];
      if (short === '-f' && !/[./\\]/.test(attached)) return [null, i];
      return [attached, i];
    }
    return [null, i];
  };
  // Options whose separate value token is not a goal.
  const valueOptions = new Set(['-T', '--threads', '-P', '--activate-profiles', '-pl', '--projects', '-rf', '--resume-from']);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    let value;
    if (token === '--') {
      for (i++; i < tokens.length; i++) out.goals.push(tokens[i]);
      break;
    } else if (valueOptions.has(token)) {
      i++;
    } else if (!token.startsWith('-')) {
      out.goals.push(token);
    } else if (token === '-D' || token === '--define') {
      value = tokens[++i];
      const pair = value && mavenPropertyPair(value);
      if (pair) out.properties.set(pair[0], pair[1]);
    } else if (token.startsWith('--define=')) {
      const pair = mavenPropertyPair(token.slice('--define='.length));
      if (pair) out.properties.set(pair[0], pair[1]);
    } else if (token.startsWith('-D') && token.length > 2) {
      const pair = mavenPropertyPair(token.slice(2));
      if (pair) out.properties.set(pair[0], pair[1]);
    } else if (token === '-f' || token === '--file' || token.startsWith('--file=') || token.startsWith('-f')) {
      [value, i] = takeValue(token, '-f', '--file', i);
      if (value) out.file = value;
    } else if (token === '-gs' || token === '--global-settings' || token.startsWith('--global-settings=') || token.startsWith('-gs')) {
      [value, i] = takeValue(token, '-gs', '--global-settings', i);
      if (value) out.globalSettings = value;
    } else if (token === '-s' || token === '--settings' || token.startsWith('--settings=') || token.startsWith('-s')) {
      [value, i] = takeValue(token, '-s', '--settings', i);
      if (value) out.settings = value;
    }
  }
  return out;
}

function parseMavenConfig(text) {
  return parseMavenArgs(mavenConfigTokens(text));
}

// Parse Gradle command-line arguments (batch 139): -b /
// --build-file, -c / --settings-file, -p / --project-dir
// (the start directory), -I / --init-script (repeatable),
// --include-build (repeatable), -P / --project-prop and -D /
// --system-prop properties (last wins, as on the command
// line), and the task tokens. Options may appear before or
// after task names; `--` ends Gradle's own options (the
// rest are task options, recorded as tasks and unused).
// Other options register nothing here: -x task exclusion and
// task-path selection narrow one invocation, and entries
// union over invocations, so narrowing removes nothing
// another reading keeps live (the Maven -pl ruling).
function parseGradleArgs(tokens) {
  const out = {
    buildFile: null, settingsFile: null, projectDir: null,
    initScripts: [], includeBuilds: [],
    projectProps: new Map(), systemProps: new Map(), tasks: [],
  };
  const pair = (text) => {
    const eq = String(text || '').indexOf('=');
    const name = (eq === -1 ? String(text || '') : String(text).slice(0, eq)).trim();
    if (!name || /[\s$]/.test(name)) return null;
    return [name, eq === -1 ? '' : String(text).slice(eq + 1)];
  };
  // Options whose separate value token is not a task.
  const valueOptions = new Set([
    '-x', '--exclude-task', '-g', '--gradle-user-home', '--project-cache-dir',
    '--max-workers', '--console', '--warning-mode', '-F', '--dependency-verification',
    '-M', '--write-verification-metadata', '--update-locks', '--priority',
    '--tests', '--group', '--gradle-version', '--distribution-type',
    '--gradle-distribution-url', '--gradle-distribution-sha256-sum',
  ]);
  const takeValue = (token, short, long, i) => {
    if (long && token.startsWith(`${long}=`)) return [token.slice(long.length + 1), i];
    if (token === short || token === long) return [tokens[i + 1] || null, i + 1];
    // An attached short-option value (-Pname=value, -bfoo.gradle);
    // a long option (--build-cache) never attaches this way.
    if (short && token[1] !== '-' && token.startsWith(short) && token.length > short.length) {
      return [token.slice(short.length), i];
    }
    return [null, i];
  };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    let value;
    if (token === '--') {
      for (i++; i < tokens.length; i++) out.tasks.push(tokens[i]);
      break;
    } else if (valueOptions.has(token)) {
      i++;
    } else if (!token.startsWith('-')) {
      out.tasks.push(token);
    } else if (token === '-P' || token === '--project-prop' || token.startsWith('--project-prop=') || token.startsWith('-P')) {
      [value, i] = takeValue(token, '-P', '--project-prop', i);
      const p = value && pair(value);
      if (p) out.projectProps.set(p[0], p[1]);
    } else if (token === '-D' || token === '--system-prop' || token.startsWith('--system-prop=') || token.startsWith('-D')) {
      [value, i] = takeValue(token, '-D', '--system-prop', i);
      const p = value && pair(value);
      if (p) out.systemProps.set(p[0], p[1]);
    } else if (token === '-b' || token === '--build-file' || token.startsWith('--build-file=') || token.startsWith('-b')) {
      [value, i] = takeValue(token, '-b', '--build-file', i);
      if (value) out.buildFile = value;
    } else if (token === '-c' || token === '--settings-file' || token.startsWith('--settings-file=') || token.startsWith('-c')) {
      [value, i] = takeValue(token, '-c', '--settings-file', i);
      if (value) out.settingsFile = value;
    } else if (token === '-p' || token === '--project-dir' || token.startsWith('--project-dir=') || token.startsWith('-p')) {
      [value, i] = takeValue(token, '-p', '--project-dir', i);
      if (value) out.projectDir = value;
    } else if (token === '-I' || token === '--init-script' || token.startsWith('--init-script=') || token.startsWith('-I')) {
      [value, i] = takeValue(token, '-I', '--init-script', i);
      if (value) out.initScripts.push(value);
    } else if (token === '--include-build' || token.startsWith('--include-build=')) {
      [value, i] = takeValue(token, null, '--include-build', i);
      if (value) out.includeBuilds.push(value);
    }
  }
  return out;
}

// .mvn/jvm.config: JVM options, whitespace-separated; # lines
// are comments under Maven 4 (Maven 3 rejects them, so no live
// file uses one as an option). Only -D system properties matter
// here — the lowest interpolation layer.
function mavenJvmProperties(text) {
  const out = new Map();
  const kept = String(text || '').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  for (const token of kept.split(/\s+/)) {
    if (token.startsWith('-D') && token.length > 2) {
      const pair = mavenPropertyPair(token.slice(2));
      if (pair) out.set(pair[0], pair[1]);
    }
  }
  return out;
}

// Active-profile properties from a Maven settings file: a
// profile is active when its activation says activeByDefault
// or its id is listed in <activeProfiles>; an inactive
// profile's properties register nothing. Later active profiles
// override earlier ones.
function mavenSettingsProperties(text) {
  const out = new Map();
  if (!text) return out;
  const xml = text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  const activeIds = new Set();
  for (const block of xmlBlocks(xml, 'activeProfiles')) {
    for (const id of xmlTagTexts(block.inner, 'activeProfile')) activeIds.add(id);
  }
  for (const profile of xmlBlocks(xml, 'profile')) {
    const id = xmlTagText(profile.inner, 'id') || '';
    const activation = xmlBlocks(profile.inner, 'activation')[0];
    const byDefault = activation && xmlTagText(activation.inner, 'activeByDefault') === 'true';
    if (!byDefault && !activeIds.has(id)) continue;
    for (const block of xmlBlocks(profile.inner, 'properties')) {
      const re = /<([A-Za-z0-9_.-]+)>([^<]*)<\/\1>/g;
      let m;
      while ((m = re.exec(block.inner))) out.set(m[1], m[2].trim());
    }
  }
  return out;
}

// The Maven major version a wrapper properties file pins, from
// its distributionUrl (…/apache-maven/3.9.9/… or
// …/apache-maven-3.9.9-bin.zip), or null when unreadable.
function mavenWrapperMajorVersion(text) {
  const m = /distributionUrl\s*=\s*(\S+)/.exec(String(text || ''));
  if (!m) return null;
  const v = /apache-maven[/-](\d+)\./.exec(m[1]);
  return v ? parseInt(v[1], 10) : null;
}

// Maven entries (batch 121, inheritance batch 135, lifecycle
// bindings batch 138): pom.xml. Plugins under <build><plugins>
// (and profile builds) run; <pluginManagement> configures the
// plugins the build references — and the plugins Maven binds
// to the lifecycle for the module's packaging, which run with
// their managed configuration even with no build declaration
// (see mavenEffectivePlugins). Read per plugin:
// exec-maven-plugin commands
// (executable + arguments / commandlineArgs, workingDirectory,
// ${property} substitution against <properties> and
// ${project.basedir}), antrun <exec> / <java> tasks,
// frontend-maven-plugin goal arguments, and every <mainClass> /
// <Main-Class> (jar manifest, spring-boot, exec:java, shade
// transformer). An execution's configuration overrides the
// plugin-level one element by element, as Maven merges them.
//
// Batch 135: a pom is read as its EFFECTIVE model. Children
// inherit properties, build plugins, executions (merged by id)
// and plugin configuration from their parent chain; a parent's
// pluginManagement configures the plugins the child declares.
// Precedence, highest first: child build, parent build, child
// pluginManagement, parent pluginManagement; execution config
// over plugin config. Configuration merges element by element
// (a child element replaces the parent's;
// combine.children="append" appends list children;
// combine.self="override" suppresses the parent element).
// <inherited>false</inherited> on a plugin or execution stops
// it passing to children; <phase>none</phase> disables an
// execution. Parent profile builds count: profiles are not
// inherited, but the effects of active parent profiles are
// (profile activation stays unmodelled, fail-open, as before).
// ${project.basedir} and relative script paths resolve against
// the CHILD module's directory — the module the effective model
// belongs to. Measured first on
// hidden_files/maven-parent-measure-2026-12-20/: 15 live files
// graded file SAFE before this batch, 2 missing main-class
// entries, 1 false-keep entry from parent-prefix main-class
// resolution (now scoped to the module's own tree).
//
// Batch 138: plugins Maven binds to the lifecycle by packaging
// (the jar/war/ear plugins and friends) run with their
// pluginManagement configuration and executions even when no
// build declaration references them — a managed jar-plugin
// manifest mainClass is written into the jar. The module's
// packaging (own pom only, property-substituted, absent or
// unresolved = jar) selects the bound set; bound plugins carry
// their default-<goal> executions, so phase-none on default-jar
// unbinds jar creation while phase-none on a custom execution
// leaves the default live. An unknown packaging gets the jar
// bindings, fail-open. Measured first on
// hidden_files/maven-lifecycle-measure-2026-12-20/: 8 packages
// missed a live managed main-class entry and the build-declared
// control's launcher class still graded REVIEW (class
// suppression keyed only on a main method); a build-registered
// main class now suppresses its class finding the same way.

function stripPomXml(text) {
  return String(text || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

function mavenPomProperties(xml) {
  const props = new Map();
  for (const block of xmlBlocks(xml, 'properties')) {
    const re = /<([A-Za-z0-9_.-]+)>([^<]*)<\/\1>/g;
    let m;
    while ((m = re.exec(block.inner))) props.set(m[1], m[2].trim());
  }
  return props;
}

// Cut the named top-level blocks out of an XML fragment, so a
// header read (plugin coordinates, project coordinates) cannot
// pick up a same-named tag nested inside them.
function xmlCutBlocks(xml, tags) {
  let out = xml;
  for (const tag of tags) {
    const blocks = xmlBlocks(out, tag);
    for (let i = blocks.length - 1; i >= 0; i--) {
      out = out.slice(0, blocks[i].start) + out.slice(blocks[i].end);
    }
  }
  return out;
}

// A pom's own coordinates: groupId / artifactId / version
// outside <parent> and every container that repeats them.
function mavenPomCoordinates(xml) {
  const body = xmlCutBlocks(xml, ['parent', 'dependencies', 'dependencyManagement',
    'build', 'profiles', 'reporting', 'repositories', 'pluginRepositories',
    'distributionManagement', 'developers', 'contributors', 'licenses', 'modules']);
  return {
    groupId: xmlTagText(body, 'groupId'),
    artifactId: xmlTagText(body, 'artifactId'),
    version: xmlTagText(body, 'version'),
  };
}

// The <parent> reference: coordinates plus relativePath (null
// when the element is absent, '' when present but empty —
// Maven skips the file system for an empty relativePath).
function mavenParentRef(xml) {
  const block = xmlBlocks(xml, 'parent')[0];
  if (!block) return null;
  let relativePath = null;
  if (/<relativePath\s*\/>/.test(block.inner)) relativePath = '';
  else {
    const value = xmlTagText(block.inner, 'relativePath');
    if (value !== null) relativePath = value;
  }
  return {
    groupId: xmlTagText(block.inner, 'groupId'),
    artifactId: xmlTagText(block.inner, 'artifactId'),
    version: xmlTagText(block.inner, 'version'),
    relativePath,
  };
}

// Top-level elements of an XML fragment: [{ name, attrs, inner,
// raw }], balanced by same-tag depth. Text between elements is
// dropped — configuration merging is an element operation.
function parseXmlElements(inner) {
  const els = [];
  const open = /<([A-Za-z0-9_.-]+)((?:\s[^>]*?)?)(\/?)>/g;
  let m;
  while ((m = open.exec(inner))) {
    const name = m[1];
    if (m[3] === '/') {
      els.push({ name, attrs: m[2] || '', inner: '', raw: m[0] });
      continue;
    }
    const tagRe = new RegExp(`</?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s[^>]*)?>`, 'g');
    tagRe.lastIndex = open.lastIndex;
    let depth = 1;
    let n;
    let closed = false;
    while ((n = tagRe.exec(inner))) {
      if (n[0].startsWith('</')) {
        depth--;
        if (depth === 0) {
          els.push({
            name,
            attrs: m[2] || '',
            inner: inner.slice(open.lastIndex, n.index),
            raw: inner.slice(m.index, tagRe.lastIndex),
          });
          open.lastIndex = tagRe.lastIndex;
          closed = true;
          break;
        }
      } else if (!n[0].endsWith('/>')) depth++;
    }
    if (!closed) break;
  }
  return els;
}

// Maven's configuration merge: element by element, the child's
// element wins where both declare one; a container element
// merges its children the same way (so a child's <arguments>
// replaces the parent's list, while an <archive> keeps the
// parent's <manifest> values the child does not restate).
// combine.children="append" concatenates the parent's children
// before the child's; combine.self="override" suppresses the
// parent element entirely.
function mergeXmlConfig(parentInner, childInner) {
  const parentEls = parseXmlElements(parentInner || '');
  const childEls = parseXmlElements(childInner || '');
  if (!parentEls.length) return childInner || '';
  if (!childEls.length) return parentInner || '';
  const childNames = new Set(childEls.map((e) => e.name));
  const parentByName = new Map();
  for (const e of parentEls) if (!parentByName.has(e.name)) parentByName.set(e.name, e);
  const out = [];
  for (const e of parentEls) if (!childNames.has(e.name)) out.push(e.raw);
  for (const e of childEls) {
    const p = parentByName.get(e.name);
    if (!p) { out.push(e.raw); continue; }
    if (/combine\.self\s*=\s*"override"/.test(e.attrs)) { out.push(e.raw); continue; }
    if (/combine\.children\s*=\s*"append"/.test(e.attrs)) {
      out.push(`<${e.name}${e.attrs}>${p.inner}${e.inner}</${e.name}>`);
      continue;
    }
    const pHasEls = parseXmlElements(p.inner).length > 0;
    const cHasEls = parseXmlElements(e.inner).length > 0;
    if (pHasEls && cHasEls) out.push(`<${e.name}${e.attrs}>${mergeXmlConfig(p.inner, e.inner)}</${e.name}>`);
    else out.push(e.raw);
  }
  return out.join('');
}

// One pom's plugins, split into pluginManagement and build
// declarations, keyed by groupId:artifactId (the default plugin
// groupId is org.apache.maven.plugins). Duplicate declarations
// of one plugin merge, later dominant, as Maven merges them.
function mavenPomPlugins(xml) {
  const managed = new Map();
  const build = new Map();
  const managedSpans = xmlBlocks(xml, 'pluginManagement').map((b) => [b.start, b.end]);
  for (const plugin of xmlBlocks(xml, 'plugin')) {
    const isManaged = managedSpans.some(([a, b]) => plugin.start >= a && plugin.start < b);
    const header = xmlCutBlocks(plugin.inner, ['executions', 'dependencies', 'configuration']);
    const groupId = xmlTagText(header, 'groupId') || 'org.apache.maven.plugins';
    const artifactId = xmlTagText(header, 'artifactId') || '';
    if (!artifactId) continue;
    const key = `${groupId}:${artifactId}`;
    const executions = xmlBlocks(plugin.inner, 'execution');
    const execSpans = executions.map((e) => [e.start, e.end]);
    const pluginConfigBlock = xmlBlocks(plugin.inner, 'configuration')
      .find((c) => !execSpans.some(([a, b]) => c.start >= a && c.start < b));
    const execMap = new Map();
    executions.forEach((e, execIndex) => {
      const eHeader = xmlCutBlocks(e.inner, ['configuration']);
      const id = xmlTagText(eHeader, 'id') || '';
      const own = xmlBlocks(e.inner, 'configuration')[0];
      const rec = {
        id,
        inherited: xmlTagText(eHeader, 'inherited') !== 'false',
        phase: xmlTagText(eHeader, 'phase'),
        goals: xmlTagTexts(eHeader, 'goal'),
        config: own ? own.inner : '',
      };
      // Id-less executions are distinct executions — Maven runs
      // every one; only executions carrying the same id merge.
      if (id) execMap.set(id, execMap.has(id) ? mergeExecutionRec(execMap.get(id), rec) : rec);
      else execMap.set(`\0anon-${execIndex}`, rec);
    });
    const rec = {
      key,
      groupId,
      artifactId,
      inherited: xmlTagText(header, 'inherited') !== 'false',
      config: pluginConfigBlock ? pluginConfigBlock.inner : '',
      executions: execMap,
    };
    const target = isManaged ? managed : build;
    // Duplicate declarations of one plugin in a single pom are
    // read as separate declarations (Maven 3 warns and merges
    // them, Maven 4 rejects them; the per-declaration reading
    // keeps a plugin-level-only declaration's command visible).
    // Merging by coordinates happens across the parent chain
    // and against pluginManagement, in mavenEffectivePlugins.
    let mapKey = key;
    for (let n = 1; target.has(mapKey); n++) mapKey = `${key}#${n}`;
    target.set(mapKey, rec);
  }
  return { managed, build };
}

function mergeExecutionRec(recessive, dominant) {
  return {
    id: dominant.id,
    inherited: dominant.inherited,
    phase: dominant.phase !== null && dominant.phase !== undefined ? dominant.phase : recessive.phase,
    goals: dominant.goals.length ? dominant.goals : recessive.goals,
    config: mergeXmlConfig(recessive.config, dominant.config),
  };
}

function mergePluginRec(recessive, dominant) {
  const executions = new Map(recessive.executions);
  for (const [id, e] of dominant.executions) {
    if (!e.id) {
      // An id-less execution matches nothing by id: it
      // accumulates beside the recessive executions.
      let key = `\0anon-${executions.size}`;
      while (executions.has(key)) key += 'x';
      executions.set(key, e);
    } else {
      executions.set(id, executions.has(id) ? mergeExecutionRec(executions.get(id), e) : e);
    }
  }
  return {
    key: dominant.key,
    groupId: dominant.groupId,
    artifactId: dominant.artifactId,
    inherited: dominant.inherited,
    config: mergeXmlConfig(recessive.config, dominant.config),
    executions,
    originDir: dominant.originDir,
    declaredInOwn: dominant.declaredInOwn,
  };
}

function inheritablePluginRec(rec) {
  const executions = new Map();
  for (const [id, e] of rec.executions) if (e.inherited) executions.set(id, e);
  return { ...rec, executions };
}

// Maven's default lifecycle bindings per packaging (batch 138,
// measured in hidden_files/maven-lifecycle-measure-2026-12-20/):
// the plugins Maven itself binds to lifecycle phases for each
// packaging, with the goals each binding runs (the default
// execution ids are default-<goal>). A lifecycle-bound plugin is
// part of every build of that packaging, so its pluginManagement
// configuration and executions take effect with no build
// declaration — a managed maven-jar-plugin manifest mainClass
// really is written into the jar. The clean and site lifecycles
// bind for every packaging. An unknown or custom packaging
// (bundle, nar, ...) gets the jar bindings, fail-open: its own
// packaging plugin is not statically resolvable, and registering
// a main class can only hide a REVIEW, never create a false
// SAFE. Maven 4 changes phase timing, not the bound set.
const MAVEN_LIFECYCLE_BINDINGS = {
  jar: [
    ['org.apache.maven.plugins:maven-resources-plugin', ['resources', 'testResources']],
    ['org.apache.maven.plugins:maven-compiler-plugin', ['compile', 'testCompile']],
    ['org.apache.maven.plugins:maven-surefire-plugin', ['test']],
    ['org.apache.maven.plugins:maven-jar-plugin', ['jar']],
    ['org.apache.maven.plugins:maven-install-plugin', ['install']],
    ['org.apache.maven.plugins:maven-deploy-plugin', ['deploy']],
  ],
  ejb: [
    ['org.apache.maven.plugins:maven-resources-plugin', ['resources', 'testResources']],
    ['org.apache.maven.plugins:maven-compiler-plugin', ['compile', 'testCompile']],
    ['org.apache.maven.plugins:maven-surefire-plugin', ['test']],
    ['org.apache.maven.plugins:maven-ejb-plugin', ['ejb']],
    ['org.apache.maven.plugins:maven-install-plugin', ['install']],
    ['org.apache.maven.plugins:maven-deploy-plugin', ['deploy']],
  ],
  war: [
    ['org.apache.maven.plugins:maven-resources-plugin', ['resources', 'testResources']],
    ['org.apache.maven.plugins:maven-compiler-plugin', ['compile', 'testCompile']],
    ['org.apache.maven.plugins:maven-surefire-plugin', ['test']],
    ['org.apache.maven.plugins:maven-war-plugin', ['war']],
    ['org.apache.maven.plugins:maven-install-plugin', ['install']],
    ['org.apache.maven.plugins:maven-deploy-plugin', ['deploy']],
  ],
  rar: [
    ['org.apache.maven.plugins:maven-resources-plugin', ['resources', 'testResources']],
    ['org.apache.maven.plugins:maven-compiler-plugin', ['compile', 'testCompile']],
    ['org.apache.maven.plugins:maven-surefire-plugin', ['test']],
    ['org.apache.maven.plugins:maven-rar-plugin', ['rar']],
    ['org.apache.maven.plugins:maven-install-plugin', ['install']],
    ['org.apache.maven.plugins:maven-deploy-plugin', ['deploy']],
  ],
  ear: [
    ['org.apache.maven.plugins:maven-resources-plugin', ['resources', 'testResources']],
    ['org.apache.maven.plugins:maven-ear-plugin', ['ear']],
    ['org.apache.maven.plugins:maven-install-plugin', ['install']],
    ['org.apache.maven.plugins:maven-deploy-plugin', ['deploy']],
  ],
  'maven-plugin': [
    ['org.apache.maven.plugins:maven-resources-plugin', ['resources', 'testResources']],
    ['org.apache.maven.plugins:maven-compiler-plugin', ['compile', 'testCompile']],
    ['org.apache.maven.plugins:maven-surefire-plugin', ['test']],
    ['org.apache.maven.plugins:maven-plugin-plugin', ['descriptor']],
    ['org.apache.maven.plugins:maven-jar-plugin', ['jar']],
    ['org.apache.maven.plugins:maven-install-plugin', ['install']],
    ['org.apache.maven.plugins:maven-deploy-plugin', ['deploy']],
  ],
  pom: [
    ['org.apache.maven.plugins:maven-install-plugin', ['install']],
    ['org.apache.maven.plugins:maven-deploy-plugin', ['deploy']],
  ],
};
const MAVEN_ALWAYS_BOUND = [
  ['org.apache.maven.plugins:maven-clean-plugin', ['clean']],
  ['org.apache.maven.plugins:maven-site-plugin', ['site', 'site-deploy']],
];

function mavenLifecycleBindings(packaging) {
  const bound = MAVEN_LIFECYCLE_BINDINGS[packaging] || MAVEN_LIFECYCLE_BINDINGS.jar;
  return new Map([...bound, ...MAVEN_ALWAYS_BOUND]);
}

// A module's packaging: read from its own pom only (packaging is
// not inherited), property-substituted through the effective
// model. Absent means jar (Maven's default); an unresolved
// property fails open to jar.
function mavenPackaging(chain, substitute) {
  const own = chain[chain.length - 1];
  if (!own) return 'jar';
  const body = xmlCutBlocks(own.xml, ['parent', 'dependencies', 'dependencyManagement',
    'build', 'profiles', 'reporting', 'repositories', 'pluginRepositories',
    'distributionManagement', 'developers', 'contributors', 'licenses', 'modules']);
  const raw = xmlTagText(body, 'packaging');
  if (raw === null) return 'jar';
  const value = substitute(raw).trim().toLowerCase();
  return value && !value.includes('${') ? value : 'jar';
}

// The effective plugin set for the last pom of a root-first
// ancestor chain [{ dir, xml }]: build declarations fold down
// the chain (nearer dominant), pluginManagement folds the same
// way and then applies recessively under the build result. A
// plugin no build declaration references stays inactive —
// pluginManagement alone registers nothing — except a plugin
// Maven binds to the lifecycle for the module's packaging
// (batch 138): its managed configuration and executions take
// effect with no build declaration, so an effective record is
// synthesized from the managed one. Every lifecycle-bound
// effective plugin also carries its default-<goal> executions
// (merged under same-id declarations), so a <phase>none</phase>
// on default-jar unbinds jar creation exactly as Maven does,
// while a phase-none on a custom execution leaves the default
// execution — and its plugin-level configuration — live.
// Ancestor plugins and executions marked inherited=false do
// not pass down.
function mavenEffectivePlugins(chain, packaging) {
  const build = new Map();
  const managed = new Map();
  chain.forEach((pom, idx) => {
    const isOwn = idx === chain.length - 1;
    const { managed: m, build: b } = mavenPomPlugins(pom.xml);
    for (const [key, rec] of m) {
      if (!isOwn && !rec.inherited) continue;
      const exported = isOwn ? rec : inheritablePluginRec(rec);
      exported.originDir = pom.dir;
      exported.declaredInOwn = isOwn;
      managed.set(key, managed.has(key) ? mergePluginRec(managed.get(key), exported) : exported);
    }
    for (const [key, rec] of b) {
      if (!isOwn && !rec.inherited) continue;
      const exported = isOwn ? rec : inheritablePluginRec(rec);
      exported.originDir = pom.dir;
      exported.declaredInOwn = isOwn;
      build.set(key, build.has(key) ? mergePluginRec(build.get(key), exported) : exported);
    }
  });
  const effective = new Map();
  for (const [key, rec] of build) {
    const managedRec = managed.get(rec.key);
    effective.set(key, managedRec ? mergePluginRec(managedRec, rec) : rec);
  }
  const bindings = mavenLifecycleBindings(packaging || 'jar');
  for (const pluginKey of bindings.keys()) {
    if ([...effective.values()].some((rec) => rec.key === pluginKey)) continue;
    let synthesized = null;
    for (const rec of managed.values()) {
      if (rec.key !== pluginKey) continue;
      synthesized = synthesized ? mergePluginRec(synthesized, rec) : rec;
    }
    if (synthesized) effective.set(pluginKey, synthesized);
  }
  for (const rec of effective.values()) {
    const goals = bindings.get(rec.key);
    if (!goals) continue;
    for (const goal of goals) {
      const id = `default-${goal}`;
      const fallback = { id, inherited: true, phase: null, goals: [goal], config: '' };
      rec.executions.set(id, rec.executions.has(id)
        ? mergeExecutionRec(fallback, rec.executions.get(id)) : fallback);
    }
  }
  return effective;
}

// Maven <resources> reading (batch 142): the resources plugin
// copies every file under each effective <resource> directory
// (filtered by its Ant-style <includes>/<excludes>, placed
// under its <targetPath>) into the build output, so the
// resource roots decide which checked-in files ship: a
// META-INF/MANIFEST.MF under a root becomes the archive
// manifest (batch 140), a META-INF/services file registers
// its ServiceLoader providers, and a code file under a root
// is product surface the build ships — deleting it changes
// the artifact exactly like an assembly fileSet file (batch
// 141). Declaring <resources> replaces the super POM's
// default src/main/resources (the default does not bubble up
// once a pom declares its own resources — it must be
// redeclared to keep shipping); resource entries merge down
// the parent chain keyed by directory + targetPath, the
// nearer pom winning per key (ModelMerger's getResourceKey
// merge). <testResources> ship to the test output only:
// batch 148 reads them for test-classpath ServiceLoader
// providers, never shipped entries. Profile resources
// count fail-open, like
// every other profile reading: activation is unmodelled, so
// they union with the build resources and never suppress
// the default on their own. Measured first on
// hidden_files/resources-measure-2026-12-21/: manifests in
// custom resource roots registered nothing, manifests in a
// replaced or excluded default root registered anyway, and
// a shipped script graded file SAFE.
function mavenPomResourceEntries(xml) {
  const buildEntries = [];
  const profileEntries = [];
  // <testResources> (batch 148): the same declaration for
  // the test classpath — a META-INF/services file there
  // names providers the test runner's ServiceLoader
  // instantiates, so they are cascade roots like test
  // code, never shipped entries.
  const testBuildEntries = [];
  const testProfileEntries = [];
  const profileSpans = xmlBlocks(xml, 'profile').map((b) => [b.start, b.end]);
  const readResources = (buildInner, sink, blockTag, itemTag) => {
    // <resources> lives directly under <build>; a same-named
    // element inside plugin configuration is plugin input,
    // not a resource declaration.
    const cut = xmlCutBlocks(buildInner, ['pluginManagement', 'plugins']);
    for (const block of xmlBlocks(cut, blockTag)) {
      for (const resource of xmlBlocks(block.inner, itemTag)) {
        const includesBlock = xmlBlocks(resource.inner, 'includes')[0];
        const excludesBlock = xmlBlocks(resource.inner, 'excludes')[0];
        sink.push({
          directory: xmlTagText(resource.inner, 'directory'),
          includes: includesBlock ? xmlTagTexts(includesBlock.inner, 'include') : [],
          excludes: excludesBlock ? xmlTagTexts(excludesBlock.inner, 'exclude') : [],
          targetPath: xmlTagText(resource.inner, 'targetPath'),
        });
      }
    }
  };
  for (const build of xmlBlocks(xml, 'build')) {
    const inProfile = profileSpans.some(([a, b]) => build.start >= a && build.start < b);
    readResources(build.inner, inProfile ? profileEntries : buildEntries, 'resources', 'resource');
    readResources(build.inner, inProfile ? testProfileEntries : testBuildEntries, 'testResources', 'testResource');
  }
  return { buildEntries, profileEntries, testBuildEntries, testProfileEntries };
}

// Maven source roots (batch 143): build/sourceDirectory and
// build/testSourceDirectory declare where the compiler reads
// main and test sources (defaults src/main/java and
// src/test/java; declaring one replaces its default). Maven 4
// replaces both with build/sources: one <source> per root,
// scoped main or test, the directory defaulting per scope.
// Only build-level elements count: a <sourceDirectory> inside a
// plugin's <configuration> is that plugin's input (gson's
// templating plugin points one at src/main/java-templates),
// never a compilation root. Profile build values are returned
// separately and union fail-open, like profile resources:
// profile activation is unmodelled, and an extra test root can
// only keep code, never create a false SAFE.
function mavenPomSourceDirs(xml) {
  const out = { sourceDirectory: null, testSourceDirectory: null, sources: [], profileMain: [], profileTest: [] };
  const profileSpans = xmlBlocks(xml, 'profile').map((b) => [b.start, b.end]);
  const readBuild = (buildInner, inProfile) => {
    const cut = xmlCutBlocks(buildInner, ['pluginManagement', 'plugins']);
    const sd = xmlTagText(cut, 'sourceDirectory');
    const tsd = xmlTagText(cut, 'testSourceDirectory');
    if (inProfile) {
      if (sd !== null) out.profileMain.push(sd);
      if (tsd !== null) out.profileTest.push(tsd);
    } else {
      if (sd !== null) out.sourceDirectory = sd;
      if (tsd !== null) out.testSourceDirectory = tsd;
    }
    for (const block of xmlBlocks(cut, 'sources')) {
      for (const source of xmlBlocks(block.inner, 'source')) {
        const scope = xmlTagText(source.inner, 'scope');
        if (scope !== 'main' && scope !== 'test') continue;
        // Maven 4 per-source <includes>/<excludes> filter
        // the files that source root compiles (batch 144).
        const includesBlock = xmlBlocks(source.inner, 'includes')[0];
        const excludesBlock = xmlBlocks(source.inner, 'excludes')[0];
        const entry = {
          scope,
          directory: xmlTagText(source.inner, 'directory'),
          includes: includesBlock ? xmlTagTexts(includesBlock.inner, 'include') : [],
          excludes: excludesBlock ? xmlTagTexts(excludesBlock.inner, 'exclude') : [],
        };
        if (inProfile) (scope === 'main' ? out.profileMain : out.profileTest).push(entry.directory === null ? (scope === 'main' ? 'src/main/java' : 'src/test/java') : entry.directory);
        else out.sources.push(entry);
      }
    }
  };
  for (const build of xmlBlocks(xml, 'build')) {
    const inProfile = profileSpans.some(([a, b]) => build.start >= a && build.start < b);
    readBuild(build.inner, inProfile);
  }
  return out;
}

// Maven assembly descriptors (batch 141): the assembly plugin
// builds a distribution archive from a descriptor file no other
// reader opens. A <file> <source> names one checked-in file the
// build copies into the archive — deleting it fails the build,
// so it is a build input, never dead. A <fileSet> ships every
// code file under its <directory> matching its Ant-style
// <includes>/<excludes> (no <includes> ships the whole tree) —
// shipped scripts are product surface, exactly like served
// assets. JVM sources are the exception: a fileSet over
// src/main/java ships sources for reference (the predefined src
// descriptor's shape), and a JVM class becomes live through the
// archive manifest, never by being copied — so .java/.kt files
// register only through an explicit <file> or a shipped
// META-INF/MANIFEST.MF whose launch attributes name them.
// <componentDescriptors> merge shared file/fileSet collections
// into the assembly (paths relative to the project basedir when
// the descriptor was found by pathname). The predefined
// descriptorRefs register nothing: bin and jar-with-dependencies
// ship no local code files, and src/project ship sources for
// reference, not execution. <moduleSets> and <dependencySets>
// name module artifacts and dependencies, never local code
// files, and register nothing. Measured first on
// hidden_files/assembly-measure-2026-12-21/: shipped scripts
// graded file SAFE (a --fix would delete files the distribution
// ships) and file REVIEW with no entry evidence, 0 of them
// registered.
const ASSEMBLY_GOALS = new Set(['single', 'attached', 'assembly', 'directory-single', 'directory']);
const ASSEMBLY_DEFAULT_EXCLUDE_DIRS = new Set(['.git', '.svn', '.hg', '.bzr', 'CVS']);

// Register the entries one assembly (or component) descriptor
// text names. ctx: { dir, substitute, codeFiles, codeFileSet,
// allFileSet, archiveBaseDir, label, allowComponent,
// addFileEntry, addMainClass }. Component descriptors recurse
// with a visited set so a component cycle terminates.
function assemblyDescriptorEntries(text, ctx, visited) {
  const xml = String(text || '').replace(/<!--[\s\S]*?-->/g, '');
  const assemblyRoot = xmlBlocks(xml, 'assembly')[0];
  const root = assemblyRoot || (ctx.allowComponent ? xmlBlocks(xml, 'component')[0] : null);
  if (!root) return;
  const inner = root.inner;
  // fileSets inside <moduleSets> ship module artifacts/sources,
  // not this module's files — only top-level fileSets count.
  const moduleSpans = xmlBlocks(inner, 'moduleSets').map((b) => [b.start, b.end]);
  const outsideModules = (b) => !moduleSpans.some(([a, z]) => b.start >= a && b.start < z);
  const inScan = (resolved) => (ctx.allFileSet
    ? ctx.allFileSet.has(resolved)
    : (fs.existsSync(resolved) && fs.statSync(resolved).isFile()));
  for (const compRef of xmlTagTexts(inner, 'componentDescriptor')) {
    const resolved = path.resolve(ctx.dir, ctx.substitute(compRef));
    if (visited.has(resolved) || !inScan(resolved)) continue;
    visited.add(resolved);
    let ctext = '';
    try { ctext = fs.readFileSync(resolved, 'utf8'); } catch (_) { continue; }
    assemblyDescriptorEntries(ctext, { ...ctx, label: path.basename(resolved), allowComponent: true }, visited);
  }
  for (const fileBlock of xmlBlocks(inner, 'file').filter(outsideModules)) {
    const outputDirectory = xmlTagText(fileBlock.inner, 'outputDirectory') || '';
    const destName = xmlTagText(fileBlock.inner, 'destName') || '';
    for (const source of xmlTagTexts(fileBlock.inner, 'source')) {
      const resolved = path.resolve(ctx.dir, ctx.substitute(source));
      // A MANIFEST.MF shipped into META-INF becomes the archive
      // manifest: its launch attributes name launcher classes
      // exactly like a checked-in resources manifest (batch 140).
      const shipped = `${outputDirectory}/${destName || path.basename(resolved)}`.split('/').filter((seg) => seg && seg !== '.');
      if (shipped.length >= 2
        && shipped[shipped.length - 2] === 'META-INF'
        && shipped[shipped.length - 1].toLowerCase() === 'manifest.mf') {
        if (!inScan(resolved)) continue;
        let mtext = '';
        try { mtext = fs.readFileSync(resolved, 'utf8'); } catch (_) { continue; }
        for (const { attr, fqcn } of manifestLaunchClasses(mtext)) {
          ctx.addMainClass(fqcn, `MANIFEST.MF <${attr}> via assembly descriptor <file> in ${ctx.label}`);
        }
        if (ctx.addOsgiHeader) {
          ctx.addOsgiHeader(resolved, serviceComponentHeaderValue(mtext),
            `MANIFEST.MF via assembly descriptor <file> in ${ctx.label}`, 'manifest');
        }
        continue;
      }
      // A DS component descriptor shipped as XML: it
      // registers only when the module's Service-Component
      // header names its shipped path (matched later).
      if (shipped[shipped.length - 1].toLowerCase().endsWith('.xml')
        && shipped[shipped.length - 1] !== 'web-fragment.xml' && ctx.addOsgiDescriptor) {
        if (!inScan(resolved)) continue;
        let dtext = '';
        try { dtext = fs.readFileSync(resolved, 'utf8'); } catch (_) { continue; }
        const components = osgiComponentDescriptors(dtext);
        if (components.length) {
          ctx.addOsgiDescriptor(resolved, shipped.join('/'), components,
            `assembly descriptor <file> in ${ctx.label}`);
        }
        continue;
      }
      // A web-fragment.xml shipped to META-INF (batch 149)
      // is read by the container from the jar: its servlet /
      // filter / listener classes are instantiated by name
      // like web.xml classes, and its metadata-complete
      // disables annotation scanning for the module.
      if (shipped.length >= 2
        && shipped[shipped.length - 2] === 'META-INF'
        && shipped[shipped.length - 1] === 'web-fragment.xml') {
        if (!inScan(resolved)) continue;
        let ftext = '';
        try { ftext = fs.readFileSync(resolved, 'utf8'); } catch (_) { continue; }
        if (webXmlMetadataComplete(ctx.substitute(ftext)) && ctx.addMetadataComplete) {
          ctx.addMetadataComplete(resolved);
        }
        for (const { tag, fqcn } of webXmlClasses(ftext)) {
          ctx.addMainClass(fqcn, `web-fragment.xml (<${tag}>) via assembly descriptor <file> in ${ctx.label}`);
        }
        continue;
      }
      // A Spring imports file shipped to META-INF/spring
      // registers the classes it names the same way.
      const importsAnnotation = springImportsAnnotation(shipped.join('/'));
      if (importsAnnotation) {
        if (!inScan(resolved)) continue;
        let itext = '';
        try { itext = fs.readFileSync(resolved, 'utf8'); } catch (_) { continue; }
        for (const name of springImportsClasses(itext)) {
          ctx.addMainClass(name, `${springImportsReasonHead(importsAnnotation)}) via assembly descriptor <file> in ${ctx.label}`);
        }
        continue;
      }
      // A replacements file shipped to META-INF/spring
      // registers its replacement class the same way.
      if (shipped.join('/') === SPRING_AUTOCONFIG_REPLACEMENTS) {
        if (!inScan(resolved)) continue;
        let rtext = '';
        try { rtext = fs.readFileSync(resolved, 'utf8'); } catch (_) { continue; }
        for (const name of springReplacementClasses(rtext)) {
          ctx.addMainClass(name, `Spring Boot auto-configuration replacement (AutoConfiguration.replacements) via assembly descriptor <file> in ${ctx.label}`);
        }
        continue;
      }
      // A spring.factories shipped to META-INF registers
      // its classes the same way.
      if (shipped.join('/') === SPRING_FACTORIES) {
        if (!inScan(resolved)) continue;
        let ftext = '';
        try { ftext = fs.readFileSync(resolved, 'utf8'); } catch (_) { continue; }
        for (const { key, name } of springFactoriesClasses(ftext)) {
          ctx.addMainClass(name, `Spring factories registration (${key} in spring.factories) via assembly descriptor <file> in ${ctx.label}`,
            { factoriesClass: name });
        }
        continue;
      }
      // An aot.factories or spring.handlers shipped to
      // META-INF registers its classes the same way.
      if (shipped.join('/') === SPRING_AOT_FACTORIES) {
        if (!inScan(resolved)) continue;
        let atext = '';
        try { atext = fs.readFileSync(resolved, 'utf8'); } catch (_) { continue; }
        for (const { key, name } of springAotFactoriesClasses(atext)) {
          ctx.addMainClass(name, `Spring AOT factories registration (${key} in aot.factories) via assembly descriptor <file> in ${ctx.label}`,
            { factoriesClass: name });
        }
        continue;
      }
      if (shipped.join('/') === SPRING_HANDLERS) {
        if (!inScan(resolved)) continue;
        let htext = '';
        try { htext = fs.readFileSync(resolved, 'utf8'); } catch (_) { continue; }
        for (const { namespace, name } of springHandlersClasses(htext)) {
          ctx.addMainClass(name, `Spring namespace handler (${namespace} in spring.handlers) via assembly descriptor <file> in ${ctx.label}`,
            { factoriesClass: name });
        }
        continue;
      }
      // A native-image config shipped under
      // META-INF/native-image registers its classes the
      // same way.
      const nativeKind = nativeImageConfigKind(shipped.join('/'));
      if (nativeKind) {
        if (!inScan(resolved)) continue;
        let ntext = '';
        try { ntext = fs.readFileSync(resolved, 'utf8'); } catch (_) { continue; }
        for (const entry of nativeImageClasses(ntext, nativeKind,
            nativeImageArgFileContext(resolved, shipped.join('/')))) {
          ctx.addMainClass(entry.name, `${nativeImageReasonHead(nativeKind)}) via assembly descriptor <file> in ${ctx.label}`,
            { nativeImage: entry });
        }
        continue;
      }
      // A services file shipped to META-INF/services/<iface>
      // (batch 148) names ServiceLoader providers the same
      // way a shipped manifest names launchers.
      if (shipped.length >= 3
        && shipped[shipped.length - 3] === 'META-INF'
        && shipped[shipped.length - 2] === 'services') {
        if (!inScan(resolved)) continue;
        let stext = '';
        try { stext = fs.readFileSync(resolved, 'utf8'); } catch (_) { continue; }
        for (const line of stext.split(/\r?\n/)) {
          const name = line.replace(/#.*$/, '').trim();
          if (name) ctx.addMainClass(name, `ServiceLoader provider (META-INF/services/${shipped[shipped.length - 1]}) via assembly descriptor <file> in ${ctx.label}`);
        }
        continue;
      }
      if (ctx.codeFileSet.has(resolved)) {
        ctx.addFileEntry(resolved, `Maven assembly descriptor (${ctx.label} <file> <source>)`);
      }
    }
  }
  for (const setBlock of xmlBlocks(inner, 'fileSet').filter(outsideModules)) {
    const directory = xmlTagText(setBlock.inner, 'directory') || '';
    const includes = xmlTagTexts(setBlock.inner, 'include').map((p) => ctx.substitute(p));
    const excludes = xmlTagTexts(setBlock.inner, 'exclude').map((p) => ctx.substitute(p));
    const useDefaultExcludes = xmlTagText(setBlock.inner, 'useDefaultExcludes') !== 'false';
    // archiveBaseDirectory prepends to every <directory> spec.
    const dirResolved = path.resolve(ctx.archiveBaseDir || ctx.dir, ctx.substitute(directory));
    const outputDirectory = xmlTagText(setBlock.inner, 'outputDirectory') || '';
    const prefix = `${dirResolved}${path.sep}`;
    // A fileSet that ships a META-INF/services file to the
    // archive (batch 148) registers its providers like the
    // <file> form above; the shipped path is outputDirectory
    // plus the file's path under the fileSet directory.
    if (ctx.allFileSet) {
      for (const file of ctx.allFileSet) {
        if (!file.startsWith(prefix)) continue;
        const rel = toPosix(path.relative(dirResolved, file));
        const shipped = `${outputDirectory}/${rel}`.split('/').filter((seg) => seg && seg !== '.');
        const isFragment = shipped.length >= 2
          && shipped[shipped.length - 2] === 'META-INF'
          && shipped[shipped.length - 1] === 'web-fragment.xml';
        const isDescriptor = shipped[shipped.length - 1].toLowerCase().endsWith('.xml');
        const isManifest = shipped.length >= 2
          && shipped[shipped.length - 2] === 'META-INF'
          && shipped[shipped.length - 1].toLowerCase() === 'manifest.mf';
        const importsAnnotation = springImportsAnnotation(shipped.join('/'));
        const isSpringImports = Boolean(importsAnnotation);
        const isSpringReplacements = shipped.join('/') === SPRING_AUTOCONFIG_REPLACEMENTS;
        const isSpringFactories = shipped.join('/') === SPRING_FACTORIES;
        const isSpringAotFactories = shipped.join('/') === SPRING_AOT_FACTORIES;
        const isSpringHandlers = shipped.join('/') === SPRING_HANDLERS;
        const nativeKind = nativeImageConfigKind(shipped.join('/'));
        if (!isFragment && !isDescriptor && !isManifest && !isSpringImports && !isSpringReplacements && !isSpringFactories && !isSpringAotFactories && !isSpringHandlers && !nativeKind && !(shipped.length >= 3
          && shipped[shipped.length - 3] === 'META-INF'
          && shipped[shipped.length - 2] === 'services')) continue;
        if (includes.length && !includes.some((p) => netlifyGlobMatch(p, rel))) continue;
        if (excludes.some((p) => netlifyGlobMatch(p, rel))) continue;
        let stext = '';
        try { stext = fs.readFileSync(file, 'utf8'); } catch (_) { continue; }
        if (isManifest) {
          if (ctx.addOsgiHeader) {
            ctx.addOsgiHeader(file, serviceComponentHeaderValue(stext),
              `MANIFEST.MF via assembly descriptor <fileSet> in ${ctx.label}`, 'manifest');
          }
          continue;
        }
        if (isDescriptor && !isFragment) {
          const components = osgiComponentDescriptors(stext);
          if (components.length && ctx.addOsgiDescriptor) {
            ctx.addOsgiDescriptor(file, shipped.join('/'), components,
              `assembly descriptor <fileSet> in ${ctx.label}`);
          }
          continue;
        }
        if (isFragment) {
          if (webXmlMetadataComplete(ctx.substitute(stext)) && ctx.addMetadataComplete) {
            ctx.addMetadataComplete(file);
          }
          for (const { tag, fqcn } of webXmlClasses(stext)) {
            ctx.addMainClass(fqcn, `web-fragment.xml (<${tag}>) via assembly descriptor <fileSet> in ${ctx.label}`);
          }
          continue;
        }
        if (isSpringImports) {
          for (const name of springImportsClasses(stext)) {
            ctx.addMainClass(name, `${springImportsReasonHead(importsAnnotation)}) via assembly descriptor <fileSet> in ${ctx.label}`);
          }
          continue;
        }
        if (isSpringReplacements) {
          for (const name of springReplacementClasses(stext)) {
            ctx.addMainClass(name, `Spring Boot auto-configuration replacement (AutoConfiguration.replacements) via assembly descriptor <fileSet> in ${ctx.label}`);
          }
          continue;
        }
        if (isSpringFactories) {
          for (const { key, name } of springFactoriesClasses(stext)) {
            ctx.addMainClass(name, `Spring factories registration (${key} in spring.factories) via assembly descriptor <fileSet> in ${ctx.label}`,
              { factoriesClass: name });
          }
          continue;
        }
        if (isSpringAotFactories) {
          for (const { key, name } of springAotFactoriesClasses(stext)) {
            ctx.addMainClass(name, `Spring AOT factories registration (${key} in aot.factories) via assembly descriptor <fileSet> in ${ctx.label}`,
              { factoriesClass: name });
          }
          continue;
        }
        if (isSpringHandlers) {
          for (const { namespace, name } of springHandlersClasses(stext)) {
            ctx.addMainClass(name, `Spring namespace handler (${namespace} in spring.handlers) via assembly descriptor <fileSet> in ${ctx.label}`,
              { factoriesClass: name });
          }
          continue;
        }
        if (nativeKind) {
          for (const entry of nativeImageClasses(stext, nativeKind,
            nativeImageArgFileContext(file, shipped.join('/')))) {
            ctx.addMainClass(entry.name, `${nativeImageReasonHead(nativeKind)}) via assembly descriptor <fileSet> in ${ctx.label}`,
              { nativeImage: entry });
          }
          continue;
        }
        for (const line of stext.split(/\r?\n/)) {
          const name = line.replace(/#.*$/, '').trim();
          if (name) ctx.addMainClass(name, `ServiceLoader provider (META-INF/services/${shipped[shipped.length - 1]}) via assembly descriptor <fileSet> in ${ctx.label}`);
        }
      }
    }
    for (const file of ctx.codeFiles) {
      if (!file.startsWith(prefix)) continue;
      const ext = path.extname(file).toLowerCase();
      if (ext === '.java' || ext === '.kt') continue;
      const rel = toPosix(path.relative(dirResolved, file));
      if (useDefaultExcludes) {
        const segs = rel.split('/');
        if (segs.some((s) => ASSEMBLY_DEFAULT_EXCLUDE_DIRS.has(s)) || segs[segs.length - 1] === '.DS_Store') continue;
      }
      if (includes.length && !includes.some((p) => netlifyGlobMatch(p, rel))) continue;
      if (excludes.some((p) => netlifyGlobMatch(p, rel))) continue;
      ctx.addFileEntry(file, `Maven assembly descriptor (${ctx.label} <fileSet> ${directory || '.'})`);
    }
  }
}

function mavenEntries(dir, text, codeFiles, layers, ancestors, moduleFiles, allFileSet, sourceSink) {
  const out = [];
  if (!text) return out;
  const chain = [...(ancestors || [])].reverse()
    .map((a) => ({ dir: a.dir, xml: stripPomXml(a.text) }));
  chain.push({ dir, xml: stripPomXml(text) });
  const props = new Map();
  for (const pom of chain) {
    for (const [k, v] of mavenPomProperties(pom.xml)) props.set(k, v);
  }
  // Interpolation layers from the .mvn directory (batch 125),
  // in Maven's precedence: user properties (-D in maven.config)
  // override active settings-profile properties, which override
  // the pom's own properties, which override system properties
  // (-D in jvm.config). Built-in project.* values stay first.
  const userProps = (layers && layers.user) || null;
  const settingsProps = (layers && layers.settings) || null;
  const systemProps = (layers && layers.system) || null;
  const lookupProp = (name) => {
    if (userProps && userProps.has(name)) return userProps.get(name);
    if (settingsProps && settingsProps.has(name)) return settingsProps.get(name);
    if (props.has(name)) return props.get(name);
    if (systemProps && systemProps.has(name)) return systemProps.get(name);
    return null;
  };
  const substitute = (s) => {
    let v = String(s || '');
    for (let i = 0; i < 5; i++) {
      const next = v.replace(/\$\{([^}]+)\}/g, (whole, name) => {
        if (name === 'project.basedir' || name === 'basedir' || name === 'pom.basedir') return dir;
        if (name === 'project.build.directory') return path.join(dir, 'target');
        if (name === 'project.build.outputDirectory') return path.join(dir, 'target', 'classes');
        const value = lookupProp(name);
        return value === null ? whole : value;
      });
      if (next === v) break;
      v = next;
    }
    return v;
  };
  // Source roots (batch 143): the module's effective main and
  // test compilation roots. build/sourceDirectory and
  // build/testSourceDirectory fold down the parent chain (the
  // nearer pom wins, Maven's model merge); Maven 4 <sources>
  // entries union per scope; profile values union fail-open.
  // build-helper add-source / add-test-source executions ADD
  // roots without removing defaults (build-declared only — a
  // pluginManagement-only build-helper is inert, and
  // mavenEffectivePlugins already excludes it; a phase-none
  // execution never runs). A value the reader cannot resolve
  // (an unresolved property) falls back to the default root:
  // roots never shrink on unverifiable input. Roots under the
  // build output (target/) name generated sources and are
  // skipped — registering them would keep generated code
  // alive. The roots feed main-class preference below and,
  // through sourceSink, the scan-wide classification in
  // discover() (a file under a declared test root is test
  // code even when its path matches no test regex).
  const packaging = mavenPackaging(chain, substitute);
  const effectivePlugins = mavenEffectivePlugins(chain, packaging);
  const underBuildOutput = (abs) => {
    const target = path.join(dir, 'target');
    return abs === target || abs.startsWith(target + path.sep);
  };
  // Compiled roots (batch 144): the same roots, kept with
  // the filters that decide which files under them the
  // compiler actually reads — maven-compiler-plugin
  // <includes>/<excludes> (testIncludes/testExcludes for
  // testCompile), Maven 4 per-source patterns, and the
  // Kotlin/Groovy/Scala joint-compilation roots. A JVM file
  // no root compiles is not compiled by the declared build
  // (step 2: replaced roots and excludes). `complete`
  // records whether this reading can prove a negative: an
  // unresolved <parent> (its build-helper executions and
  // source dirs are unseen), an unresolved root value, or
  // a replacement compiler (tycho) voids the proof —
  // roots still classify fail-open, they just never prove
  // a file uncompiled.
  const sourceRoots = (() => {
    let complete = true;
    const topPom = chain[0];
    if (topPom && /<parent>/.test(topPom.xml)) complete = false;
    const resolveSourceDir = (value, fallback) => {
      const resolved = substitute(value === null || value === undefined ? fallback : value);
      if (resolved.includes('${')) { complete = false; return path.resolve(dir, fallback); }
      return path.resolve(dir, resolved);
    };
    const cleanPatterns = (patterns) => {
      const out = [];
      let unreadable = false;
      for (const raw of patterns || []) {
        const p = substitute(raw).trim();
        if (!p || p.includes('${')) { unreadable = true; continue; }
        out.push(p);
      }
      return { patterns: out, unreadable };
    };
    // Compiler pattern sets per goal, from the non-profile
    // effective model (a profile compiler plugin's excludes
    // apply only while the profile is active, so they never
    // prove a file uncompiled). Execution config merges
    // over plugin config the way Maven's plexus merge does:
    // an execution list replaces the plugin list, unless
    // the execution element carries
    // combine.children="append". A file compiles when any
    // live execution's set passes it; no live execution
    // (default-compile bound to phase none) compiles
    // nothing.
    const cutChain = chain.map((pom) => ({ dir: pom.dir, xml: xmlCutBlocks(pom.xml, ['profile']) }));
    const compilerRec = mavenEffectivePlugins(cutChain, mavenPackaging(chain, substitute))
      .get('org.apache.maven.plugins:maven-compiler-plugin');
    const readPatternList = (cfgText, blockTag, itemTag) => {
      const block = xmlBlocks(cfgText || '', blockTag)[0];
      if (!block) return null;
      const cleaned = cleanPatterns(xmlTagTexts(block.inner, itemTag));
      const append = new RegExp(`<${blockTag}\\b[^>]*combine\\.children\\s*=\\s*"append"`).test(cfgText || '');
      return { patterns: cleaned.patterns, unreadable: cleaned.unreadable, append };
    };
    const compilerSetsFor = (goal, includesTag, excludesTag) => {
      if (!compilerRec) return [{ includes: [], includesUnreadable: false, excludes: [] }];
      const pluginIncludes = readPatternList(compilerRec.config, includesTag, 'include');
      const pluginExcludes = readPatternList(compilerRec.config, excludesTag, 'exclude');
      const mergeList = (pluginList, execList) => {
        if (!execList) return pluginList;
        if (!execList.append || !pluginList) return execList;
        return {
          patterns: [...pluginList.patterns, ...execList.patterns],
          unreadable: pluginList.unreadable || execList.unreadable,
          append: false,
        };
      };
      const sets = [];
      for (const e of compilerRec.executions.values()) {
        if (!e.goals.includes(goal) || e.phase === 'none') continue;
        const inc = mergeList(pluginIncludes, readPatternList(e.config, includesTag, 'include'));
        const exc = mergeList(pluginExcludes, readPatternList(e.config, excludesTag, 'exclude'));
        sets.push({
          includes: inc ? inc.patterns : [],
          includesUnreadable: Boolean(inc && inc.unreadable),
          excludes: exc ? exc.patterns : [],
        });
      }
      return sets;
    };
    const mainCompilerSets = compilerSetsFor('compile', 'includes', 'excludes');
    const testCompilerSets = compilerSetsFor('testCompile', 'testIncludes', 'testExcludes');
    const compiledRoots = [];
    const pushRoot = (dirAbs, scope, exts, sets, sourceIncludes, sourceExcludes, sourceLabel) => {
      if (underBuildOutput(dirAbs)) return;
      const inc = cleanPatterns(sourceIncludes);
      const exc = cleanPatterns(sourceExcludes);
      compiledRoots.push({
        dir: dirAbs,
        scope,
        kind: 'maven',
        exts,
        sets,
        // An unreadable include pattern might match the
        // file, so includes stop restricting (fail-open);
        // an unreadable exclude pattern is dropped.
        sourceIncludes: inc.unreadable ? [] : inc.patterns,
        sourceExcludes: exc.patterns,
        sourceLabel,
      });
    };
    let mainDir = null;
    let testDir = null;
    const sourcesMain = [];
    const sourcesTest = [];
    let sawSources = false;
    const profileMain = [];
    const profileTest = [];
    for (const pom of chain) {
      const r = mavenPomSourceDirs(pom.xml);
      if (r.sourceDirectory !== null) mainDir = r.sourceDirectory;
      if (r.testSourceDirectory !== null) testDir = r.testSourceDirectory;
      if (r.sources.length) sawSources = true;
      for (const s of r.sources) (s.scope === 'main' ? sourcesMain : sourcesTest).push(s);
      profileMain.push(...r.profileMain);
      profileTest.push(...r.profileTest);
    }
    const main = [];
    const test = [];
    const pushMain = (d, sets, inc, exc, label) => { main.push(d); pushRoot(d, 'main', ['.java'], sets, inc, exc, label); };
    const pushTest = (d, sets, inc, exc, label) => { test.push(d); pushRoot(d, 'test', ['.java'], sets, inc, exc, label); };
    if (sawSources) {
      for (const s of sourcesMain) pushMain(resolveSourceDir(s.directory, 'src/main/java'), mainCompilerSets, s.includes, s.excludes, 'Maven 4 <sources>');
      for (const s of sourcesTest) pushTest(resolveSourceDir(s.directory, 'src/test/java'), testCompilerSets, s.includes, s.excludes, 'Maven 4 <sources>');
      if (!sourcesMain.length) pushMain(resolveSourceDir(mainDir, 'src/main/java'), mainCompilerSets, [], [], 'Maven <sourceDirectory>');
      if (!sourcesTest.length) pushTest(resolveSourceDir(testDir, 'src/test/java'), testCompilerSets, [], [], 'Maven <testSourceDirectory>');
    } else {
      pushMain(resolveSourceDir(mainDir, 'src/main/java'), mainCompilerSets, [], [], 'Maven <sourceDirectory>');
      pushTest(resolveSourceDir(testDir, 'src/test/java'), testCompilerSets, [], [], 'Maven <testSourceDirectory>');
    }
    for (const d of profileMain) pushMain(resolveSourceDir(d, 'src/main/java'), mainCompilerSets, [], [], 'Maven profile <sourceDirectory>');
    for (const d of profileTest) pushTest(resolveSourceDir(d, 'src/test/java'), testCompilerSets, [], [], 'Maven profile <testSourceDirectory>');
    for (const plugin of effectivePlugins.values()) {
      if (plugin.key === 'org.codehaus.mojo:build-helper-maven-plugin') {
        for (const e of plugin.executions.values()) {
          if (e.phase === 'none') continue;
          const addMain = e.goals.includes('add-source');
          const addTest = e.goals.includes('add-test-source');
          if (!addMain && !addTest) continue;
          const sourcesBlock = xmlBlocks(e.config, 'sources')[0] || xmlBlocks(plugin.config, 'sources')[0];
          if (!sourcesBlock) continue;
          for (const value of xmlTagTexts(sourcesBlock.inner, 'source')) {
            const resolved = substitute(value);
            if (resolved.includes('${')) { complete = false; continue; }
            const abs = path.resolve(dir, resolved);
            if (underBuildOutput(abs)) continue;
            if (addMain) pushMain(abs, mainCompilerSets, [], [], 'build-helper add-source');
            if (addTest) pushTest(abs, testCompilerSets, [], [], 'build-helper add-test-source');
          }
        }
      } else if (plugin.key === 'org.jetbrains.kotlin:kotlin-maven-plugin') {
        // Joint compilation: the Kotlin plugin compiles
        // .kt and .java from its sourceDirs (defaults
        // src/main/kotlin and src/test/kotlin per goal).
        const dirsFor = (goal, fallback) => {
          const dirs = [];
          const readDirs = (cfg) => {
            const block = xmlBlocks(cfg || '', 'sourceDirs')[0];
            if (!block) return;
            for (const raw of xmlTagTexts(block.inner, 'sourceDir')) {
              const resolved = substitute(raw);
              if (resolved.includes('${')) { complete = false; continue; }
              dirs.push(path.resolve(dir, resolved));
            }
          };
          readDirs(plugin.config);
          for (const e of plugin.executions.values()) {
            if (!e.goals.includes(goal) || e.phase === 'none') continue;
            readDirs(e.config);
          }
          if (!dirs.length) dirs.push(path.resolve(dir, fallback));
          return dirs;
        };
        const noFilter = [{ includes: [], includesUnreadable: false, excludes: [] }];
        // The language-plugin roots feed classification
        // too: a declared Kotlin test root is test code.
        for (const d of dirsFor('compile', 'src/main/kotlin')) { main.push(d); pushRoot(d, 'main', ['.kt', '.java'], noFilter, [], [], 'kotlin-maven-plugin'); }
        for (const d of dirsFor('test-compile', 'src/test/kotlin')) { test.push(d); pushRoot(d, 'test', ['.kt', '.java'], noFilter, [], [], 'kotlin-maven-plugin'); }
        // Joint compilation reads the compiler's source
        // dirs too, so a .kt sitting in src/main/java is
        // compiled by the Kotlin plugin (fail-open).
        pushRoot(resolveSourceDir(mainDir, 'src/main/java'), 'main', ['.kt'], noFilter, [], [], 'kotlin-maven-plugin (joint compilation)');
        pushRoot(resolveSourceDir(testDir, 'src/test/java'), 'test', ['.kt'], noFilter, [], [], 'kotlin-maven-plugin (joint compilation)');
      } else if (plugin.artifactId === 'gmavenplus-plugin') {
        const noFilter = [{ includes: [], includesUnreadable: false, excludes: [] }];
        main.push(path.join(dir, 'src', 'main', 'groovy'));
        test.push(path.join(dir, 'src', 'test', 'groovy'));
        pushRoot(path.join(dir, 'src', 'main', 'groovy'), 'main', ['.java'], noFilter, [], [], 'gmavenplus-plugin');
        pushRoot(path.join(dir, 'src', 'test', 'groovy'), 'test', ['.java'], noFilter, [], [], 'gmavenplus-plugin');
      } else if (plugin.artifactId === 'scala-maven-plugin') {
        const noFilter = [{ includes: [], includesUnreadable: false, excludes: [] }];
        main.push(path.join(dir, 'src', 'main', 'scala'));
        test.push(path.join(dir, 'src', 'test', 'scala'));
        pushRoot(path.join(dir, 'src', 'main', 'scala'), 'main', ['.java'], noFilter, [], [], 'scala-maven-plugin');
        pushRoot(path.join(dir, 'src', 'test', 'scala'), 'test', ['.java'], noFilter, [], [], 'scala-maven-plugin');
      } else if (plugin.artifactId === 'tycho-compiler-plugin') {
        // Tycho replaces the compiler with its own source
        // model (bundle classpaths): the proof is void.
        complete = false;
      } else if (plugin.artifactId === 'maven-antrun-plugin') {
        // An antrun <javac> compiles sources outside the
        // compiler model and a <copy> ships source trees
        // into the build output (guava-gwt's super-source
        // copy): either voids the proof.
        const cfgText = [plugin.config, ...[...plugin.executions.values()].map((e) => e.config)].join('\n');
        if (/<javac\b|<copy\b/.test(cfgText)) complete = false;
      } else if (/gwt/.test(plugin.artifactId || '')) {
        // The GWT compiler consumes sources (including
        // super-source trees) outside the javac model.
        complete = false;
      }
    }
    return { main: [...new Set(main)], test: [...new Set(test)], compiledRoots, complete };
  })();
  if (sourceSink) {
    let slot = sourceSink.get(dir);
    if (!slot) { slot = { main: new Set(), test: new Set(), compiledRoots: [], complete: true }; sourceSink.set(dir, slot); }
    for (const r of sourceRoots.main) slot.main.add(r);
    for (const r of sourceRoots.test) slot.test.add(r);
    slot.compiledRoots.push(...sourceRoots.compiledRoots);
    slot.complete = slot.complete && sourceRoots.complete;
  }
  const addMainClass = (fqcn, source, extra) => {
    const resolved = substitute(fqcn);
    for (const file of resolveJavaMainClass(dir, resolved, moduleFiles || codeFiles, sourceRoots.main)) {
      out.push({ file, reason: `Maven main class (${source})`, mainClass: resolved, ...(extra || {}) });
    }
  };
  const addCommand = (cwd, command, source) => {
    const found = new Set();
    shellScriptEntries(dir, cwd, substitute(command), found);
    for (const file of found) out.push({ file, reason: `Maven build command (${source})` });
  };
  // The resources goal copies the resource roots into the
  // build output (batch 142): when every resources-goal
  // execution is skipped or unbound (phase none on
  // default-resources, the way a child disables the inherited
  // execution), nothing ships from the roots and they register
  // nothing.
  let resourcesGoalDisabled = false;
  let resourcesGoalLive = false;
  let testResourcesGoalDisabled = false;
  let testResourcesGoalLive = false;
  // The webapp surface (batch 147): warSourceDirectory
  // (default src/main/webapp) is copied to the archive
  // root and webXml (default the directory's
  // WEB-INF/web.xml; the maven.war.webxml user property
  // names it too) becomes the deployment descriptor.
  // getTag reads one war-plugin parameter from the
  // effective configuration. An unreadable directory
  // value cannot prove the default unshipped — the
  // default surface registers too (fail-open, batch 142).
  // A directory inside target/ names generated files.
  let warPluginSeen = false;
  const registerWarSurface = (getTag, inheritedNote) => {
    const patternList = (tag) => {
      const raw = getTag(tag);
      if (!raw) return [];
      return substitute(raw).split(',').map((p) => p.trim())
        .filter((p) => p && !p.includes('${'));
    };
    const includesRaw = getTag('warSourceIncludes');
    const includes = includesRaw && substitute(includesRaw).includes('${')
      ? [] : patternList('warSourceIncludes');
    const excludes = patternList('warSourceExcludes');
    const dirValue = getTag('warSourceDirectory');
    const dirResolved = dirValue ? substitute(dirValue) : 'src/main/webapp';
    const webappDirs = [];
    if (dirResolved.includes('${')) webappDirs.push(path.join(dir, 'src', 'main', 'webapp'));
    else webappDirs.push(path.resolve(dir, dirResolved));
    const webXmlValue = getTag('webXml') || lookupProp('maven.war.webxml');
    const webXmlResolved = webXmlValue ? substitute(webXmlValue) : null;
    const webXmlFiles = webXmlResolved && !webXmlResolved.includes('${')
      ? [path.resolve(dir, webXmlResolved)]
      : [];
    for (const webappDir of webappDirs) {
      const buildDir = path.join(dir, 'target');
      if (webappDir === buildDir || webappDir.startsWith(buildDir + path.sep)) continue;
      const relDir = toPosix(path.relative(dir, webappDir));
      const label = relDir || '.';
      out.push(...webappEntries({
        webappDir,
        webXmlFiles,
        label,
        webXmlLabel: webXmlFiles.length
          ? `pom.xml <webXml> in maven-war-plugin${inheritedNote}`
          : label,
        fileReason: `Maven webapp (${label})${inheritedNote}`,
        codeFiles: codeFiles || [],
        allFileSet,
        substitute,
        resolveClass: (fqcn) => resolveJavaMainClass(dir, fqcn, moduleFiles || codeFiles, sourceRoots.main),
        includes,
        excludes,
        excludeDirs: [buildDir],
        metadataCompleteDir: dir,
      }));
    }
  };
  for (const plugin of effectivePlugins.values()) {
    if (plugin.artifactId === 'maven-war-plugin') warPluginSeen = true;
    const { artifactId } = plugin;
    const pluginConfig = plugin.config;
    const inheritedNote = plugin.declaredInOwn ? '' : ', inherited from parent POM';
    const executions = [...plugin.executions.values()];
    const configs = executions.length
      ? executions.map((e) => ({ config: e.config, goals: e.goals, phase: e.phase }))
      : [{ config: '', goals: [], phase: null }];
    const effective = (cfg, tag) => {
      const own = xmlTagText(cfg.config, tag);
      return own !== null ? own : xmlTagText(pluginConfig, tag);
    };
    for (const cfg of configs) {
      // A skipped execution never runs: <skip>true</skip> (the
      // exec and frontend plugins' own switch) registers
      // nothing, and neither does an execution bound to
      // <phase>none</phase> — the way a child disables an
      // inherited execution.
      if (artifactId === 'maven-resources-plugin' && cfg.goals.includes('resources')) {
        if (effective(cfg, 'skip') === 'true' || cfg.phase === 'none') resourcesGoalDisabled = true;
        else resourcesGoalLive = true;
      }
      if (artifactId === 'maven-resources-plugin' && cfg.goals.includes('testResources')) {
        if (effective(cfg, 'skip') === 'true' || cfg.phase === 'none') testResourcesGoalDisabled = true;
        else testResourcesGoalLive = true;
      }
      if (effective(cfg, 'skip') === 'true') continue;
      if (cfg.phase === 'none') continue;
      // A skipped assembly builds no archive: <skipAssembly>
      // (or the assembly.skipAssembly property a CI -D sets)
      // registers nothing, archive manifest included.
      if (artifactId === 'maven-assembly-plugin'
        && (effective(cfg, 'skipAssembly') === 'true' || lookupProp('assembly.skipAssembly') === 'true')) continue;
      const mainClass = effective(cfg, 'mainClass');
      if (mainClass) addMainClass(mainClass, `pom.xml <mainClass> in ${artifactId || 'plugin'}${inheritedNote}`);
      const manifestMain = effective(cfg, 'Main-Class');
      if (manifestMain) addMainClass(manifestMain, `pom.xml <Main-Class> in ${artifactId || 'plugin'}${inheritedNote}`);
      // The other manifest launch attributes (batch 140): an
      // archiver <manifestEntries> Premain-Class, a bundle
      // plugin's <Bundle-Activator> instruction — every one
      // names a class the JVM or the OSGi framework starts by
      // name, exactly like Main-Class.
      for (const tag of MANIFEST_LAUNCH_ATTRS.slice(1)) {
        const launch = effective(cfg, tag);
        if (launch) addMainClass(launch.split(';')[0], `pom.xml <${tag}> in ${artifactId || 'plugin'}${inheritedNote}`);
      }
      // A bundle plugin's <Service-Component> instruction
      // (bnd syntax in the pom): descriptor paths it names
      // land in the generated manifest header, and a class
      // name clause declares that component directly.
      // A bundle plugin's DS annotation options: the
      // private instruction is spelled with a leading
      // underscore in pom XML (<_dsannotations-options>),
      // and the bnd-maven-plugin takes raw bnd text in
      // <bnd>. `inherit` opts the module into superclass
      // DS annotation processing.
      const dsOptions = effective(cfg, '_dsannotations-options')
        || effective(cfg, 'dsannotations-options');
      const bndText = effective(cfg, 'bnd');
      if (dsAnnotationsInheritValue(substitute(dsOptions || ''))
        || dsAnnotationsInherit(substitute(bndText || ''))) {
        out.push({ file: path.join(dir, 'pom.xml'), dsInheritDir: dir });
      }
      const serviceComponent = effective(cfg, 'Service-Component');
      if (serviceComponent) {
        out.push({
          file: path.join(dir, 'pom.xml'),
          osgiHeader: {
            moduleDir: dir,
            value: substitute(serviceComponent).trim(),
            label: `pom.xml <Service-Component> in ${artifactId || 'plugin'}${inheritedNote}`,
            kind: 'instruction',
          },
        });
      }
      // A checked-in manifest file (batch 140): Maven Archiver
      // merges the <manifestFile> entries into the archive
      // manifest (the file's entries win) and interpolates
      // ${...} in them, so a Main-Class only the file names is
      // a launcher no plugin configuration mentions. A
      // manifestFile pointing at build output (the bnd shape,
      // ${project.build.outputDirectory}/META-INF/MANIFEST.MF)
      // names no checked-in file and registers nothing.
      const manifestFile = effective(cfg, 'manifestFile');
      if (manifestFile) {
        const resolvedPath = path.resolve(dir, substitute(manifestFile));
        const inScan = allFileSet
          ? allFileSet.has(resolvedPath)
          : (fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).isFile());
        if (inScan) {
          let mtext = '';
          try { mtext = fs.readFileSync(resolvedPath, 'utf8'); } catch (_) { mtext = ''; }
          for (const { attr, fqcn } of manifestLaunchClasses(mtext)) {
            addMainClass(fqcn, `${path.basename(resolvedPath)} <${attr}> via pom.xml <manifestFile> in ${artifactId || 'plugin'}${inheritedNote}`);
          }
          const scValue = substitute(serviceComponentHeaderValue(mtext)).trim();
          if (scValue) {
            out.push({
              file: resolvedPath,
              osgiHeader: {
                moduleDir: dir, value: scValue,
                label: `${path.basename(resolvedPath)} via pom.xml <manifestFile> in ${artifactId || 'plugin'}${inheritedNote}`,
                kind: 'manifest',
              },
            });
          }
        }
      }
      if (artifactId === 'maven-assembly-plugin') {
        // Assembly descriptors (batch 141): <descriptors> names
        // descriptor files, <descriptorSourceDirectory> scans a
        // directory for them, and <inlineDescriptors> carries
        // them inside the pom. The execution config merges over
        // the plugin config the way Maven merges them (the
        // common shape puts <descriptors> at plugin level and
        // goals only in the execution). A descriptor the scan
        // does not hold (generated, classpath-only) registers
        // nothing. Descriptor values interpolate through the
        // effective model, so ${project.basedir} and pom
        // properties in paths resolve in this module.
        const goalsOk = !cfg.goals.length || cfg.goals.some((g) => ASSEMBLY_GOALS.has(g));
        if (goalsOk) {
          const asmConfig = mergeXmlConfig(pluginConfig, cfg.config);
          const abd = xmlTagText(asmConfig, 'archiveBaseDirectory');
          const ctx = {
            dir,
            substitute,
            codeFiles: codeFiles || [],
            codeFileSet: new Set(codeFiles || []),
            allFileSet,
            archiveBaseDir: abd ? path.resolve(dir, substitute(abd)) : null,
            label: '',
            allowComponent: false,
            addFileEntry: (file, reason) => out.push({ file, reason }),
            addMetadataComplete: (file) => out.push({ file, metadataComplete: dir }),
            addOsgiDescriptor: (file, shipped, components, label) => out.push({
              file,
              osgiDescriptor: {
                moduleDir: dir, shipped, label,
                components: components.map((c) => ({
                  impl: substitute(c.impl).trim(),
                  members: c.members,
                  services: c.services.map((v) => substitute(v).trim()),
                })),
              },
            }),
            addOsgiHeader: (file, value, label, kind) => {
              const v = substitute(value).trim();
              if (v) out.push({ file, osgiHeader: { moduleDir: dir, value: v, label, kind } });
            },
            addMainClass,
          };
          const inScan = (resolved) => (allFileSet
            ? allFileSet.has(resolved)
            : (fs.existsSync(resolved) && fs.statSync(resolved).isFile()));
          const seenDescriptors = new Set();
          const readDescriptorFile = (resolved) => {
            if (seenDescriptors.has(resolved) || !inScan(resolved)) return;
            seenDescriptors.add(resolved);
            let dtext = '';
            try { dtext = fs.readFileSync(resolved, 'utf8'); } catch (_) { return; }
            assemblyDescriptorEntries(dtext, { ...ctx, label: path.basename(resolved) }, new Set([resolved]));
          };
          for (const desc of xmlTagTexts(asmConfig, 'descriptor')) {
            readDescriptorFile(path.resolve(dir, substitute(desc)));
          }
          const sourceDir = xmlTagText(asmConfig, 'descriptorSourceDirectory');
          if (sourceDir && allFileSet) {
            const dirResolved = path.resolve(dir, substitute(sourceDir));
            const prefix = `${dirResolved}${path.sep}`;
            const candidates = [...allFileSet]
              .filter((f) => f.startsWith(prefix) && !f.slice(prefix.length).includes(path.sep) && f.toLowerCase().endsWith('.xml'))
              .sort();
            for (const f of candidates) {
              if (seenDescriptors.has(f)) continue;
              let dtext = '';
              try { dtext = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
              // Only assembly descriptors run from the scan
              // directory; component files and other XML there
              // ship nothing on their own.
              if (!/<assembly[\s>]/.test(dtext.replace(/<!--[\s\S]*?-->/g, ''))) continue;
              seenDescriptors.add(f);
              assemblyDescriptorEntries(dtext, { ...ctx, label: path.basename(f) }, new Set([f]));
            }
          }
          for (const inline of xmlBlocks(asmConfig, 'inlineDescriptor')) {
            assemblyDescriptorEntries(inline.inner, { ...ctx, label: 'inline descriptor' }, new Set());
          }
        }
      } else if (artifactId === 'maven-war-plugin') {
        // The plugin record exists only when the build
        // declares it or war packaging binds it to the
        // lifecycle with managed config (batch 138), so a
        // jar module's managed config registers nothing
        // and its src/main/webapp is not shipped.
        const goalsOk = !cfg.goals.length
          || cfg.goals.some((g) => ['war', 'exploded', 'inplace', 'manifest'].includes(g));
        if (goalsOk) registerWarSurface((tag) => effective(cfg, tag), inheritedNote);
      } else if (artifactId === 'exec-maven-plugin') {
        // The exec:java goal's mainClass parameter defaults to
        // the exec.mainClass property (batch 136): a java-goal
        // execution with no <mainClass> element runs the class
        // the property names — from the pom, a settings profile
        // or a CI -Dexec.mainClass.
        if (!mainClass && cfg.goals.includes('java')) {
          const propertyMain = lookupProp('exec.mainClass');
          if (propertyMain) addMainClass(propertyMain, `pom.xml exec-maven-plugin java goal (exec.mainClass property)${inheritedNote}`);
        }
        const executable = effective(cfg, 'executable');
        const commandlineArgs = effective(cfg, 'commandlineArgs');
        const argsBlock = xmlBlocks(cfg.config, 'arguments')[0] || xmlBlocks(pluginConfig, 'arguments')[0];
        const args = argsBlock ? xmlTagTexts(argsBlock.inner, 'argument') : [];
        const wd = effective(cfg, 'workingDirectory');
        const cwd = wd ? path.resolve(dir, substitute(wd)) : dir;
        if (commandlineArgs) {
          addCommand(cwd, executable ? `${executable} ${commandlineArgs}` : commandlineArgs, 'exec-maven-plugin');
        } else if (executable || args.length) {
          const parts = [executable || '', ...args].filter(Boolean)
            .map((a) => (/\s/.test(a) ? `'${a}'` : a));
          addCommand(cwd, parts.join(' '), 'exec-maven-plugin');
        }
      } else if (artifactId === 'maven-antrun-plugin') {
        const targetBlocks = [...xmlBlocks(cfg.config, 'target'), ...xmlBlocks(cfg.config, 'tasks'),
          ...xmlBlocks(pluginConfig, 'target'), ...xmlBlocks(pluginConfig, 'tasks')];
        for (const target of targetBlocks) {
          const execRe = /<exec\s+([^>]*?)(?:\/>|>([\s\S]*?)<\/exec>)/g;
          let em;
          while ((em = execRe.exec(target.inner))) {
            const attrs = em[1];
            const body = em[2] || '';
            const exe = /executable\s*=\s*"([^"]*)"/.exec(attrs);
            if (!exe) continue;
            const dirAttr = /\bdir\s*=\s*"([^"]*)"/.exec(attrs);
            const cwd = dirAttr ? path.resolve(dir, substitute(dirAttr[1])) : dir;
            const parts = [exe[1]];
            const argRe = /<arg\s+[^>]*?(?:value|line)\s*=\s*"([^"]*)"/g;
            let am;
            while ((am = argRe.exec(body))) parts.push(am[1]);
            addCommand(cwd, parts.map((a) => (/\s/.test(a) ? `'${a}'` : a)).join(' '), 'maven-antrun-plugin');
          }
          const javaRe = /<java\s+[^>]*?classname\s*=\s*"([^"]*)"/g;
          let jm;
          while ((jm = javaRe.exec(target.inner))) addMainClass(jm[1], 'maven-antrun-plugin <java>');
        }
      } else if (artifactId === 'frontend-maven-plugin') {
        const argsText = effective(cfg, 'arguments');
        const goal = cfg.goals.find((g) => ['node', 'npm', 'yarn', 'npx', 'pnpm', 'bun'].includes(g));
        if (argsText && goal) addCommand(dir, `${goal} ${argsText}`, 'frontend-maven-plugin');
      } else if (artifactId === 'native-maven-plugin'
        && (plugin.groupId === 'org.graalvm.buildtools'
          || plugin.groupId === 'org.graalvm.nativeimage')) {
        // The GraalVM native plugin passes <buildArgs> to
        // the native-image builder, so a -H:Preserve there
        // is the command line the properties file cannot
        // carry. The test goal builds a test image and
        // registers nothing; skipNativeBuild builds none.
        const goalsOk = !cfg.goals.length
          || cfg.goals.some((g) => g === 'compile' || g === 'compile-no-fork');
        if (goalsOk && effective(cfg, 'skipNativeBuild') !== 'true') {
          const merged = mergeXmlConfig(pluginConfig, cfg.config);
          const buildArgs = [];
          for (const block of xmlBlocks(merged, 'buildArgs')) {
            // <buildArg> and <arg> children in document
            // order: a -H:Preserve=none resets only the
            // selections before it.
            const argRe = /<(?:buildArg|arg)>([^<]*)<\/(?:buildArg|arg)>/g;
            let am;
            while ((am = argRe.exec(block.inner))) {
              const value = substitute(am[1]).trim();
              if (value && !value.includes('${')) buildArgs.push(value);
            }
          }
          // An @argument file in buildArgs expands in
          // place, relative to the module directory (the
          // builder's working directory), bounded by the
          // topmost pom in the chain.
          const expandedArgs = expandNativeImageArgFiles(buildArgs, {
            baseDir: dir,
            rootDir: chain.length ? chain[0].dir : dir,
          });
          out.push(...preserveEntries(
            dir,
            expandedArgs,
            moduleFiles || codeFiles,
            sourceRoots.main,
            `GraalVM native-image preserve registration (-H:Preserve in pom.xml native-maven-plugin <buildArgs>${inheritedNote})`,
          ));
          // The same buildArgs are the builder command
          // line, so a main class named there (bare,
          // --module, -H:Class) and the class-list
          // options register like a shipped
          // native-image.properties Args.
          for (const entry of nativeImageArgClasses(expandedArgs, true)) {
            for (const file of resolveJavaMainClass(dir, entry.name, moduleFiles || codeFiles, sourceRoots.main)) {
              out.push({
                file,
                reason: `GraalVM native-image build registration (pom.xml native-maven-plugin <buildArgs>${inheritedNote})`,
                mainClass: entry.name,
                nativeImage: entry,
              });
            }
          }
        }
      }
    }
  }
  // War packaging binds the war plugin to the lifecycle
  // even when no pom declares or manages it (batch 138's
  // synthesis needs a managed record), so the default
  // webapp surface registers on packaging alone.
  if (packaging === 'war' && !warPluginSeen) {
    registerWarSurface(() => null, '');
  }
  // A CI invocation's exec:java goal (batch 136) resolves the
  // exec plugin by prefix even when the pom never declares it:
  // the class the exec.mainClass property names is the entry.
  if (layers && layers.execJavaGoal) {
    const goalMain = lookupProp('exec.mainClass');
    if (goalMain) addMainClass(goalMain, 'exec:java goal (exec.mainClass property)');
  }
  // Resource roots (batch 142): the effective <resources>
  // decide which checked-in files the build ships. A
  // META-INF/MANIFEST.MF shipped to the archive root names
  // launcher classes (batch 140's registration, now gated on
  // the roots instead of the src/main/resources shape), a
  // shipped META-INF/services file names ServiceLoader
  // providers the platform instantiates by name, and a
  // non-JVM code file under a root is shipped product
  // surface (the assembly fileSet rule, batch 141 — JVM
  // sources become live through the manifest, never by being
  // copied). Entries merge down the parent chain keyed by
  // directory + targetPath; the super POM's default
  // src/main/resources applies only when the lineage
  // declares no resources at all. An unreadable directory
  // (an unresolved property) fails open: the default root
  // ships too, because the reader cannot prove it does not.
  if (!resourcesGoalDisabled || resourcesGoalLive) {
    const resourceKey = (e) => `${e.directory === null ? 'src/main/resources' : e.directory}\0${e.targetPath || ''}`;
    const mergedResources = new Map();
    const profileResources = [];
    for (const pom of chain) {
      const { buildEntries, profileEntries } = mavenPomResourceEntries(pom.xml);
      for (const e of buildEntries) mergedResources.set(resourceKey(e), e);
      profileResources.push(...profileEntries);
    }
    const resolveResourceEntry = (e) => {
      const directory = substitute(e.directory === null ? 'src/main/resources' : e.directory);
      const unreadable = directory.includes('${');
      let includes = e.includes.map((p) => substitute(p));
      // An unreadable include pattern cannot prove a file is
      // unshipped — the entry ships unfiltered (fail-open).
      if (includes.some((p) => p.includes('${'))) includes = [];
      const excludes = e.excludes.map((p) => substitute(p)).filter((p) => !p.includes('${'));
      let targetPath = e.targetPath === null ? '' : substitute(e.targetPath);
      if (targetPath.includes('${')) targetPath = '';
      targetPath = targetPath.replace(/^\/+|\/+$/g, '');
      return { directory, unreadable, includes, excludes, targetPath };
    };
    const effectiveResources = [...mergedResources.values()].map(resolveResourceEntry);
    if (!mergedResources.size || effectiveResources.some((e) => e.unreadable)) {
      effectiveResources.push({ directory: 'src/main/resources', unreadable: false, includes: [], excludes: [], targetPath: '' });
    }
    for (const e of profileResources) effectiveResources.push(resolveResourceEntry(e));
    const resourceShips = (e, rel) => {
      if (e.includes.length && !e.includes.some((p) => netlifyGlobMatch(p, rel))) return false;
      if (e.excludes.some((p) => netlifyGlobMatch(p, rel))) return false;
      return true;
    };
    const seenResourceEntries = new Set();
    for (const e of effectiveResources) {
      if (e.unreadable) continue;
      const resolvedDir = path.resolve(dir, e.directory);
      const buildDir = path.join(dir, 'target');
      // A resource directory inside the build output names
      // generated files, never checked-in ones.
      if (resolvedDir === buildDir || resolvedDir.startsWith(buildDir + path.sep)) continue;
      const dedupeKey = `${resolvedDir}\0${e.targetPath}\0${e.includes.join(',')}\0${e.excludes.join(',')}`;
      if (seenResourceEntries.has(dedupeKey)) continue;
      seenResourceEntries.add(dedupeKey);
      const relDir = toPosix(path.relative(dir, resolvedDir));
      const label = relDir === 'src/main/resources' ? 'src/main/resources' : `resources ${relDir || '.'}`;
      // The archive manifest: the entry ships a
      // META-INF/MANIFEST.MF only when targetPath + the
      // file's path under the root lands exactly there.
      const shippedManifest = 'META-INF/MANIFEST.MF';
      let manifestRel = null;
      if (!e.targetPath) manifestRel = shippedManifest;
      else if (shippedManifest.startsWith(`${e.targetPath}/`)) manifestRel = shippedManifest.slice(e.targetPath.length + 1);
      if (manifestRel && resourceShips(e, manifestRel)) {
        const manifestFile = path.join(resolvedDir, ...manifestRel.split('/'));
        const inScan = allFileSet
          ? allFileSet.has(manifestFile)
          : (fs.existsSync(manifestFile) && fs.statSync(manifestFile).isFile());
        if (inScan) {
          let mtext = '';
          try { mtext = fs.readFileSync(manifestFile, 'utf8'); } catch (_) { mtext = ''; }
          for (const { attr, fqcn } of manifestLaunchClasses(mtext)) {
            const resolved = substitute(fqcn).trim();
            for (const file of resolveJavaMainClass(dir, resolved, moduleFiles || codeFiles, sourceRoots.main)) {
              out.push({ file, reason: `MANIFEST.MF (${label}) <${attr}>`, mainClass: resolved });
            }
          }
          const scValue = substitute(serviceComponentHeaderValue(mtext)).trim();
          if (scValue) {
            out.push({
              file: manifestFile,
              osgiHeader: { moduleDir: dir, value: scValue, label: `MANIFEST.MF (${label})`, kind: 'manifest' },
            });
          }
        }
      }
      const prefix = `${resolvedDir}${path.sep}`;
      if (allFileSet) {
        for (const f of allFileSet) {
          if (!f.startsWith(prefix)) continue;
          const rel = toPosix(path.relative(resolvedDir, f));
          const shipped = e.targetPath ? `${e.targetPath}/${rel}` : rel;
          // A shipped META-INF/web-fragment.xml (batch 149)
          // registers its classes like a web.xml and its
          // metadata-complete gates annotation scanning.
          if (shipped === 'META-INF/web-fragment.xml' && resourceShips(e, rel)) {
            let ftext = '';
            try { ftext = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
            if (webXmlMetadataComplete(substitute(ftext))) {
              out.push({ file: f, metadataComplete: dir });
            }
            for (const { tag, fqcn } of webXmlClasses(ftext)) {
              const resolved = substitute(fqcn).trim();
              if (!resolved || resolved.includes('${')) continue;
              for (const file of resolveJavaMainClass(dir, resolved, moduleFiles || codeFiles, sourceRoots.main)) {
                out.push({ file, reason: `web-fragment.xml (<${tag}> in ${label})`, mainClass: resolved });
              }
            }
            continue;
          }
          // A shipped Spring imports file registers the
          // classes it names.
          const importsAnnotation = springImportsAnnotation(shipped);
          if (importsAnnotation && resourceShips(e, rel)) {
            let itext = '';
            try { itext = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
            for (const name of springImportsClasses(itext)) {
              const resolved = substitute(name).trim();
              if (!resolved || resolved.includes('${')) continue;
              for (const file of resolveJavaMainClass(dir, resolved, moduleFiles || codeFiles, sourceRoots.main)) {
                out.push({ file, reason: `${springImportsReasonHead(importsAnnotation)} in ${label})`, mainClass: resolved });
              }
            }
            continue;
          }
          // A shipped replacements file registers its
          // replacement class the same way.
          if (shipped === SPRING_AUTOCONFIG_REPLACEMENTS && resourceShips(e, rel)) {
            let rtext = '';
            try { rtext = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
            for (const name of springReplacementClasses(rtext)) {
              const resolved = substitute(name).trim();
              if (!resolved || resolved.includes('${')) continue;
              for (const file of resolveJavaMainClass(dir, resolved, moduleFiles || codeFiles, sourceRoots.main)) {
                out.push({ file, reason: `Spring Boot auto-configuration replacement (AutoConfiguration.replacements in ${label})`, mainClass: resolved });
              }
            }
            continue;
          }
          // A shipped META-INF/spring.factories registers
          // the classes its live keys name.
          if (shipped === SPRING_FACTORIES && resourceShips(e, rel)) {
            let ftext = '';
            try { ftext = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
            for (const { key, name } of springFactoriesClasses(ftext)) {
              const resolved = substitute(name).trim();
              if (!resolved || resolved.includes('${')) continue;
              for (const file of resolveJavaMainClass(dir, resolved, moduleFiles || codeFiles, sourceRoots.main)) {
                out.push({ file, reason: `Spring factories registration (${key} in spring.factories in ${label})`, mainClass: resolved, factoriesClass: resolved });
              }
            }
            continue;
          }
          // A shipped aot.factories / spring.handlers
          // registers the classes it names the same way.
          if (shipped === SPRING_AOT_FACTORIES && resourceShips(e, rel)) {
            let atext = '';
            try { atext = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
            for (const { key, name } of springAotFactoriesClasses(atext)) {
              const resolved = substitute(name).trim();
              if (!resolved || resolved.includes('${')) continue;
              for (const file of resolveJavaMainClass(dir, resolved, moduleFiles || codeFiles, sourceRoots.main)) {
                out.push({ file, reason: `Spring AOT factories registration (${key} in aot.factories in ${label})`, mainClass: resolved, factoriesClass: resolved });
              }
            }
            continue;
          }
          if (shipped === SPRING_HANDLERS && resourceShips(e, rel)) {
            let htext = '';
            try { htext = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
            for (const { namespace, name } of springHandlersClasses(htext)) {
              const resolved = substitute(name).trim();
              if (!resolved || resolved.includes('${')) continue;
              for (const file of resolveJavaMainClass(dir, resolved, moduleFiles || codeFiles, sourceRoots.main)) {
                out.push({ file, reason: `Spring namespace handler (${namespace} in spring.handlers in ${label})`, mainClass: resolved, factoriesClass: resolved });
              }
            }
            continue;
          }
          // A shipped native-image config registers the
          // classes it names the same way.
          const nativeKind = nativeImageConfigKind(shipped);
          if (nativeKind && resourceShips(e, rel)) {
            let ntext = '';
            try { ntext = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
            for (const entry of nativeImageClasses(ntext, nativeKind,
              nativeImageArgFileContext(f, shipped))) {
              const resolved = substitute(entry.name).trim();
              if (!resolved || resolved.includes('${')) continue;
              for (const file of resolveJavaMainClass(dir, resolved, moduleFiles || codeFiles, sourceRoots.main)) {
                out.push({ file, reason: `${nativeImageReasonHead(nativeKind)} in ${label})`, mainClass: resolved, nativeImage: entry });
              }
            }
            continue;
          }
          if (shipped.toLowerCase().endsWith('.xml') && resourceShips(e, rel)) {
            let dtext = '';
            try { dtext = fs.readFileSync(f, 'utf8'); } catch (_) { dtext = ''; }
            const components = osgiComponentDescriptors(dtext);
            if (components.length) {
              out.push({
                file: f,
                osgiDescriptor: {
                  moduleDir: dir, shipped, label,
                  components: components.map((c) => ({
                    impl: substitute(c.impl).trim(),
                    members: c.members,
                    services: c.services.map((v) => substitute(v).trim()),
                  })),
                },
              });
            }
            continue;
          }
          const svc = /^META-INF\/services\/([^/]+)$/.exec(shipped);
          if (!svc || !resourceShips(e, rel)) continue;
          let stext = '';
          try { stext = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
          for (const line of stext.split(/\r?\n/)) {
            const name = line.replace(/#.*$/, '').trim();
            if (!name) continue;
            for (const file of resolveJavaMainClass(dir, name, moduleFiles || codeFiles, sourceRoots.main)) {
              out.push({ file, reason: `ServiceLoader provider (META-INF/services/${svc[1]} in ${label})`, mainClass: name });
            }
          }
        }
      }
      for (const file of codeFiles || []) {
        if (!file.startsWith(prefix)) continue;
        const ext = path.extname(file).toLowerCase();
        if (ext === '.java' || ext === '.kt') continue;
        const rel = toPosix(path.relative(resolvedDir, file));
        if (!resourceShips(e, rel)) continue;
        out.push({ file, reason: `Maven resources (${label})` });
      }
    }
  }
  // Test resource roots (batch 148): <testResources> copy
  // to the test output the way <resources> copy to the
  // main output (same parent-chain merge, same super-POM
  // default rule with src/test/resources), so a
  // META-INF/services file landing on the test classpath
  // names providers the test runner instantiates by name.
  // They register as test-service classes — cascade roots
  // like test code, never shipped entries, and never an
  // entry-module signal. A manifest or code file in test
  // resources still registers nothing (batch 142).
  if ((!testResourcesGoalDisabled || testResourcesGoalLive) && allFileSet) {
    const testKey = (e) => `${e.directory === null ? 'src/test/resources' : e.directory}\0${e.targetPath || ''}`;
    const mergedTest = new Map();
    const profileTest = [];
    for (const pom of chain) {
      const { testBuildEntries, testProfileEntries } = mavenPomResourceEntries(pom.xml);
      for (const e of testBuildEntries) mergedTest.set(testKey(e), e);
      profileTest.push(...testProfileEntries);
    }
    const resolveTestEntry = (e) => {
      const directory = substitute(e.directory === null ? 'src/test/resources' : e.directory);
      const unreadable = directory.includes('${');
      let includes = e.includes.map((p) => substitute(p));
      if (includes.some((p) => p.includes('${'))) includes = [];
      const excludes = e.excludes.map((p) => substitute(p)).filter((p) => !p.includes('${'));
      let targetPath = e.targetPath === null ? '' : substitute(e.targetPath);
      if (targetPath.includes('${')) targetPath = '';
      targetPath = targetPath.replace(/^\/+|\/+$/g, '');
      return { directory, unreadable, includes, excludes, targetPath };
    };
    const effectiveTest = [...mergedTest.values()].map(resolveTestEntry);
    if (!mergedTest.size || effectiveTest.some((e) => e.unreadable)) {
      effectiveTest.push({ directory: 'src/test/resources', unreadable: false, includes: [], excludes: [], targetPath: '' });
    }
    for (const e of profileTest) effectiveTest.push(resolveTestEntry(e));
    const seenTest = new Set();
    for (const e of effectiveTest) {
      if (e.unreadable) continue;
      const resolvedDir = path.resolve(dir, e.directory);
      const buildDir = path.join(dir, 'target');
      if (resolvedDir === buildDir || resolvedDir.startsWith(buildDir + path.sep)) continue;
      const dedupeKey = `${resolvedDir}\0${e.targetPath}\0${e.includes.join(',')}\0${e.excludes.join(',')}`;
      if (seenTest.has(dedupeKey)) continue;
      seenTest.add(dedupeKey);
      const relDir = toPosix(path.relative(dir, resolvedDir));
      const label = relDir === 'src/test/resources' ? 'src/test/resources' : `testResources ${relDir || '.'}`;
      const prefix = `${resolvedDir}${path.sep}`;
      for (const f of allFileSet) {
        if (!f.startsWith(prefix)) continue;
        const rel = toPosix(path.relative(resolvedDir, f));
        const shipped = e.targetPath ? `${e.targetPath}/${rel}` : rel;
        const svc = /^META-INF\/services\/([^/]+)$/.exec(shipped);
        if (!svc) continue;
        if (e.includes.length && !e.includes.some((p) => netlifyGlobMatch(p, rel))) continue;
        if (e.excludes.some((p) => netlifyGlobMatch(p, rel))) continue;
        let stext = '';
        try { stext = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
        for (const line of stext.split(/\r?\n/)) {
          const name = line.replace(/#.*$/, '').trim();
          if (!name) continue;
          for (const file of resolveJavaMainClass(dir, name, moduleFiles || codeFiles, sourceRoots.test)) {
            out.push({ file, reason: `ServiceLoader test provider (META-INF/services/${svc[1]} in ${label})`, testServiceClass: name });
          }
        }
      }
    }
  }
  return out;
}

// Split a Gradle argument list ('a', "b", someVar, file('x')) into
// argument strings, resolving string literals (with $var /
// ${var} substitution), bare variables from the build's own
// def/val/ext assignments, file('...') wrappers, and — batch
// 139 — property expressions (findProperty, providers.
// gradleProperty, System.getProperty, ?: fallbacks, string
// concatenation) through the scope's resolver. An item the
// reader cannot resolve yields null and registers nothing — the
// shell scan skips it like any unresolvable token.
function gradleArgList(listText, vars, dir, absRoot, resolveExpr) {
  const items = [];
  let depth = 0;
  let cur = '';
  const parts = [];
  for (let i = 0; i < listText.length; i++) {
    const c = listText[i];
    if (c === "'" || c === '"') {
      const q = c;
      cur += c;
      i++;
      while (i < listText.length && listText[i] !== q) {
        if (listText[i] === '\\') { cur += listText[i]; i++; }
        if (i < listText.length) { cur += listText[i]; i++; }
      }
      if (i < listText.length) cur += listText[i];
    } else if (c === '(' || c === '[' || c === '{') { depth++; cur += c; } else if (c === ')' || c === ']' || c === '}') { depth--; cur += c; } else if (c === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else cur += c;
  }
  if (cur.trim()) parts.push(cur);
  const substitute = (s) => s.replace(/\$\{([^}]+)\}|\$([A-Za-z_]\w*)/g, (whole, braced, bare) => {
    const name = braced || bare;
    if (name === 'projectDir') return dir;
    if (name === 'rootDir') return absRoot || dir;
    if (vars.has(name)) return vars.get(name);
    // A GString expression ("${findProperty('x')}") resolves
    // through the property resolver when one is bound.
    if (braced && resolveExpr) {
      const resolved = resolveExpr(braced.trim());
      if (resolved !== null) return resolved;
    }
    return whole;
  });
  for (const raw of parts) {
    const item = raw.trim();
    if (!item) continue;
    const str = /^'((?:\\.|[^'\\])*)'$/.exec(item) || /^"((?:\\.|[^"\\])*)"$/.exec(item);
    if (str) { items.push(substitute(str[1])); continue; }
    const fileWrap = /^(?:project\.)?file\s*\(\s*(['"])((?:\\.|[^\\])*?)\1\s*\)$/.exec(item)
      || /^File\s*\(\s*(['"])((?:\\.|[^\\])*?)\1\s*\)$/.exec(item);
    if (fileWrap) { items.push(substitute(fileWrap[2])); continue; }
    if (/^[A-Za-z_]\w*$/.test(item) && vars.has(item)) { items.push(substitute(vars.get(item))); continue; }
    const listWrap = /^(?:listOf|arrayOf)\s*\(([\s\S]*)\)$/.exec(item) || /^\[([\s\S]*)\]$/.exec(item);
    if (listWrap) { items.push(...gradleArgList(listWrap[1], vars, dir, absRoot, resolveExpr)); continue; }
    if (resolveExpr) {
      const resolved = resolveExpr(item);
      if (resolved !== null) { items.push(substitute(resolved)); continue; }
    }
    items.push(null);
  }
  return items;
}

// The argument text following a Gradle call keyword (commandLine,
// args, ...): a parenthesised list, a = assignment to a list or
// string, or the rest of the line (Groovy's parenthesis-free call).
function gradleCallArgs(block, keyword) {
  const re = new RegExp(`\\b${keyword}\\b`, 'g');
  const found = [];
  let m;
  while ((m = re.exec(block))) {
    let i = re.lastIndex;
    while (i < block.length && (block[i] === ' ' || block[i] === '\t')) i++;
    const assign = block[i] === '=' && block[i + 1] !== '=';
    const append = block[i] === '+' && block[i + 1] === '=';
    if (assign || append) i += append ? 2 : 1;
    while (i < block.length && (block[i] === ' ' || block[i] === '\t')) i++;
    if (block[i] === '(') {
      const end = matchingParen(block, i);
      if (end === -1) continue;
      found.push({ text: block.slice(i + 1, end), replace: assign });
      re.lastIndex = end + 1;
    } else {
      const lineEnd = block.indexOf('\n', i);
      found.push({ text: block.slice(i, lineEnd === -1 ? block.length : lineEnd), replace: assign });
    }
  }
  return found;
}

// Read one Gradle Exec-shaped block (an Exec task body or an
// exec {} block): commandLine replaces, executable + args
// accumulate (args = replaces, args += / args(...) append, as
// Gradle applies them), workingDir moves the resolution base, and
// enabled = false / onlyIf { false } registers nothing. Paths
// resolve from baseDir — the directory of the project the task
// belongs to (batch 124: a task a root build file defines inside
// project(':app') {} runs with the subproject as its project
// directory, so its relative paths and $projectDir mean the
// subproject's directory, not the root's).
function gradleExecCommand(block, vars, baseDir, rootDir, resolveExpr) {
  if (/\benabled\s*=\s*false\b/.test(block) || /\benabled\s+false\b/.test(block)) return null;
  if (/\bonlyIf\s*\{\s*false\s*\}/.test(block)) return null;
  let command = null;
  for (const call of gradleCallArgs(block, 'commandLine')) {
    command = gradleArgList(call.text, vars, baseDir, rootDir, resolveExpr);
  }
  let executable = null;
  const exeM = /\bexecutable\s*(?:=\s*)?(?:\(\s*)?(['"])((?:\\.|[^\\])*?)\1/.exec(block)
    || /\bexecutable\s*=\s*([A-Za-z_]\w*)\b/.exec(block);
  if (exeM) {
    const v = exeM[2] !== undefined ? exeM[2] : exeM[1];
    executable = vars.has(v) ? vars.get(v) : v;
  } else if (resolveExpr) {
    // executable = findProperty('exe') ?: 'node' (batch 139)
    for (const call of gradleCallArgs(block, 'executable')) {
      const resolved = resolveExpr(call.text.trim());
      if (resolved !== null) executable = resolved;
    }
  }
  let args = [];
  for (const call of gradleCallArgs(block, 'args')) {
    const list = gradleArgList(call.text, vars, baseDir, rootDir, resolveExpr);
    args = call.replace ? list : args.concat(list);
  }
  const setArgs = gradleCallArgs(block, 'setArgs');
  if (setArgs.length) args = gradleArgList(setArgs[setArgs.length - 1].text, vars, baseDir, rootDir, resolveExpr);
  const parts = (command && command.length ? command : [executable, ...args])
    .filter((a) => a !== null && a !== undefined && a !== '');
  if (!parts.length) return null;
  let cwd = baseDir;
  const wdM = /\bworkingDir\s*(?:=\s*)?(?:project\.)?file\s*\(\s*(['"])((?:\\.|[^\\])*?)\1\s*\)/.exec(block)
    || /\bworkingDir\s*(?:=\s*)?(['"])((?:\\.|[^\\])*?)\1/.exec(block)
    || /\bworkingDir\s*=\s*([A-Za-z_]\w*)\b(?!\s*\()/.exec(block);
  let wdValue = null;
  if (wdM) {
    const v = wdM[2] !== undefined ? wdM[2] : wdM[1];
    wdValue = vars.has(v) ? vars.get(v) : v;
  } else if (resolveExpr) {
    // workingDir = file(findProperty('wd') ?: 'sub') (batch 139)
    for (const call of gradleCallArgs(block, 'workingDir')) {
      const resolved = resolveExpr(call.text.trim());
      if (resolved !== null) wdValue = resolved;
    }
  }
  if (wdValue !== null) {
    cwd = path.resolve(baseDir, wdValue
      .replace(/\$\{projectDir\}|\$projectDir/g, baseDir)
      .replace(/\$\{rootDir\}|\$rootDir/g, rootDir));
  }
  return { cwd, command: parts.map((a) => (/\s/.test(a) ? `'${a}'` : a)).join(' ') };
}

// Gradle settings (batch 124): settings.gradle(.kts) declares the
// multi-project build — include() names the subprojects (a project
// path's segments are its default directory under the settings
// directory, intermediate projects included, as Gradle creates
// them), and project(':x') descriptors can move a subproject
// (projectDir) or rename its build file (buildFileName);
// rootProject.buildFileName renames the root build file. The map
// lets gradleEntries resolve project(':x') / subprojects /
// allprojects blocks against each subproject's own directory, and
// lets discover read build files Gradle loads under a custom
// name. Computed includes are read too (batch 146): string and
// list bindings, helper functions that include their argument
// (junit5's includeProject), loops over literal lists and
// directory scans, string templates and concatenation in include
// paths, project descriptors and buildFileName values, and
// rootProject.children buildFileName derivation. Anything the
// evaluator cannot resolve (an unbound template segment, a list
// built from a property) registers nothing — a project it names
// falls back to its path-segment directory when a build file
// configures it by path. Comments are blanked first, so a
// commented-out include registers nothing.
function gradleSettingsProjects(dir, text) {
  const projects = new Map(); // ':a:b' -> { dir, buildFileName }
  let rootBuildFileName = null;
  let rootProjectName = null;
  if (!text) return { projects, rootBuildFileName, rootProjectName };
  const src = blankComments(text);
  const addProject = (rawPath) => {
    const segments = String(rawPath || '').split(':').filter(Boolean);
    if (!segments.length || segments.some((s) => s.includes('$'))) return null;
    let key = '';
    let cur = dir;
    for (const seg of segments) {
      key += `:${seg}`;
      cur = path.join(cur, seg);
      if (!projects.has(key)) projects.set(key, { dir: cur, buildFileName: null });
    }
    return key;
  };
  const stringsIn = (s) => {
    const out = [];
    const re = /'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"/g;
    let m;
    while ((m = re.exec(s))) out.push(m[1] !== undefined ? m[1] : m[2]);
    return out;
  };
  // ---- Computed settings (batch 146) ----
  // Helper function definitions and loop bodies are evaluated by
  // the computed pass below, with the call/iteration bindings in
  // scope; the literal scans skip those ranges so an include
  // inside an uncalled helper or an empty loop registers nothing.
  const splitSettingsArgs = (s) => {
    const out = [];
    let depth = 0;
    let cur = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === "'" || c === '"') {
        const q = c;
        cur += c;
        i++;
        while (i < s.length && s[i] !== q) {
          if (s[i] === '\\') { cur += s[i]; i++; }
          if (i < s.length) { cur += s[i]; i++; }
        }
        if (i < s.length) cur += s[i];
        continue;
      }
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) depth--;
      if (c === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur);
    return out;
  };
  // Evaluate a settings string expression under env (name ->
  // string | { list } | { file, name } | { project, name }).
  // Returns the string, or null when any part is unresolvable.
  const evalSettingsString = (expr, env) => {
    let e = String(expr || '').trim().replace(/;$/, '').trim();
    if (!e) return null;
    // Split on top-level '+' (concatenation).
    const terms = [];
    {
      let depth = 0;
      let cur = '';
      for (let i = 0; i < e.length; i++) {
        const c = e[i];
        if (c === "'" || c === '"') {
          const q = c;
          cur += c;
          i++;
          while (i < e.length && e[i] !== q) {
            if (e[i] === '\\') { cur += e[i]; i++; }
            if (i < e.length) { cur += e[i]; i++; }
          }
          if (i < e.length) cur += e[i];
          continue;
        }
        if ('([{'.includes(c)) depth++;
        else if (')]}'.includes(c)) depth--;
        if (c === '+' && depth === 0) { terms.push(cur); cur = ''; continue; }
        cur += c;
      }
      terms.push(cur);
    }
    let out = '';
    for (const rawTerm of terms) {
      const term = rawTerm.trim();
      if (!term) return null;
      const quoted = /^'((?:\\.|[^'\\])*)'$|^"((?:\\.|[^"\\])*)"$/.exec(term);
      if (quoted) {
        let value = quoted[1] !== undefined ? quoted[1] : quoted[2];
        if (term[0] === '"') {
          let failed = false;
          value = value.replace(/\$\{([^}]+)\}|\$(\w+(?:\.\w+)?)/g, (whole, braced, bare) => {
            const ref = (braced || bare || '').trim();
            const dot = ref.indexOf('.');
            const name = dot === -1 ? ref : ref.slice(0, dot);
            const prop = dot === -1 ? null : ref.slice(dot + 1);
            const bound = env[name];
            if (typeof bound === 'string' && !prop) return bound;
            // A bare $name.prop on a string binding is the
            // Kotlin reading: $name, then literal ".prop"
            // ("$it.gradle.kts" is the name plus the suffix).
            if (typeof bound === 'string' && prop && !braced) return `${bound}.${prop}`;
            if (bound && typeof bound === 'object' && prop === 'name' && typeof bound.name === 'string') return bound.name;
            failed = true;
            return whole;
          });
          if (failed) return null;
        }
        out += value;
        continue;
      }
      if (/^\(.*\)$/.test(term)) {
        const inner = evalSettingsString(term.slice(1, -1), env);
        if (inner === null) return null;
        out += inner;
        continue;
      }
      const ident = /^(\w+)(?:\.(\w+))?$/.exec(term);
      if (ident) {
        const bound = env[ident[1]];
        if (typeof bound === 'string' && !ident[2]) { out += bound; continue; }
        if (bound && typeof bound === 'object' && ident[2] === 'name' && typeof bound.name === 'string') { out += bound.name; continue; }
        return null;
      }
      return null;
    }
    return out.includes('$') ? null : out;
  };
  // Evaluate a settings path expression to an absolute path.
  const evalSettingsPath = (expr, env) => {
    let e = String(expr || '').trim().replace(/;$/, '').trim();
    e = e.replace(/\.toFile\(\)\s*$/, '');
    const call = /^(?:(rootDir|settingsDir)\.resolve|file|File|new\s+File)\s*\(/.exec(e);
    if (call) {
      const open = e.indexOf('(');
      const close = matchingParen(e, open);
      if (close === e.length - 1) {
        const args = splitSettingsArgs(e.slice(open + 1, close));
        if (args.length === 1) {
          const value = evalSettingsString(args[0], env);
          return value === null ? null : path.resolve(dir, value);
        }
        if (args.length === 2) {
          const parent = /^(rootDir|settingsDir)$/.test(args[0].trim())
            ? dir : evalSettingsPath(args[0], env);
          const child = evalSettingsString(args[1], env);
          return parent && child !== null ? path.resolve(parent, child) : null;
        }
        return null;
      }
    }
    const chained = /^(.+)\.resolve\s*\(/.exec(e);
    if (chained) {
      const open = e.indexOf('(', chained[1].length);
      const close = matchingParen(e, open);
      if (close === e.length - 1) {
        const parent = evalSettingsPath(chained[1], env);
        const child = evalSettingsString(e.slice(open + 1, close), env);
        return parent && child !== null ? path.resolve(parent, child) : null;
      }
    }
    const ident = /^(\w+)$/.exec(e);
    if (ident && env[ident[1]] && typeof env[ident[1]] === 'object' && env[ident[1]].file) {
      return env[ident[1]].file;
    }
    const value = evalSettingsString(e, env);
    return value === null ? null : path.resolve(dir, value);
  };
  // A list expression: listOf/arrayOf/mutableListOf/list(...)
  // or a Groovy [ ... ] literal of strings. Returns the element
  // strings, or null.
  const evalSettingsList = (expr, env) => {
    const e = String(expr || '').trim();
    const call = /^(?:listOf|arrayOf|mutableListOf|list)\s*\(/.exec(e);
    if (call) {
      const open = e.indexOf('(');
      const close = matchingParen(e, open);
      if (close !== e.length - 1) return null;
      const out = [];
      for (const arg of splitSettingsArgs(e.slice(open + 1, close))) {
        const value = evalSettingsString(arg, env);
        if (value === null) return null;
        out.push(value);
      }
      return out;
    }
    if (e.startsWith('[') && e.endsWith(']')) {
      const out = [];
      for (const arg of splitSettingsArgs(e.slice(1, -1))) {
        const value = evalSettingsString(arg, env);
        if (value === null) return null;
        out.push(value);
      }
      return out;
    }
    const ident = /^(\w+)$/.exec(e);
    if (ident && env[ident[1]] && Array.isArray(env[ident[1]].list)) return env[ident[1]].list;
    return null;
  };
  // Helper function definitions: fun/def/void name(params) { ... }
  const settingsHelpers = [];
  {
    const defRe = /\b(?:fun|def|void|static\s+void|private\s+void|protected\s+void|private\s+fun|internal\s+fun)\s+(\w+)\s*\(/g;
    let dm;
    while ((dm = defRe.exec(src))) {
      const open = src.indexOf('(', dm.index);
      const close = matchingParen(src, open);
      if (close === -1) continue;
      let i = close + 1;
      while (i < src.length && src[i] !== '{' && src[i] !== '\n') i++;
      if (src[i] !== '{') continue;
      const bodyEnd = matchingBrace(src, i);
      if (bodyEnd === -1) continue;
      const params = splitSettingsArgs(src.slice(open + 1, close)).map((p) => {
        const noDefault = p.split('=')[0];
        if (noDefault.includes(':')) return noDefault.split(':')[0].trim().split(/\s+/).pop();
        return noDefault.trim().split(/\s+/).pop();
      }).filter(Boolean);
      settingsHelpers.push({
        name: dm[1], params, body: src.slice(i + 1, bodyEnd),
        start: dm.index, end: bodyEnd + 1,
      });
      defRe.lastIndex = bodyEnd + 1;
    }
  }
  // Loop constructs in a text: receiver.forEach/each { ... } and
  // for (x in ...) { ... }. Returns ranges with the receiver
  // text and body; classification happens at process time.
  const findSettingsLoops = (text) => {
    const loops = [];
    const eachRe = /\.(forEach|each)\s*\{/g;
    let em;
    while ((em = eachRe.exec(text))) {
      const dot = em.index;
      const bodyOpen = text.indexOf('{', dot);
      const bodyEnd = matchingBrace(text, bodyOpen);
      if (bodyEnd === -1) continue;
      const before = text.slice(Math.max(0, dot - 600), dot);
      const receiverPatterns = [
        /(?:file|File|rootDir\.resolve|settingsDir\.resolve)\s*\((?:[^()]|\([^()]*\))*\)\s*(?:\.toFile\(\))?\s*\.listFiles\(\)\s*(?:\.filter\s*\{(?:[^{}]|\{[^{}]*\})*\})?\s*$/,
        /(?:listOf|arrayOf|mutableListOf|list)\s*\((?:[^()]|\([^()]*\))*\)\s*$/,
        /\[[^\]]*\]\s*$/,
        /\w+(?:\.\w+)*\.children\s*$/,
        /\w+\s*$/,
      ];
      let receiver = null;
      let receiverStart = dot;
      for (const pattern of receiverPatterns) {
        const hit = pattern.exec(before);
        if (hit) { receiver = hit[0].trim(); receiverStart = dot - hit[0].length; break; }
      }
      if (receiver === null) continue;
      loops.push({
        start: receiverStart, end: bodyEnd + 1,
        body: text.slice(bodyOpen + 1, bodyEnd), receiver, forVar: null,
      });
      eachRe.lastIndex = bodyEnd + 1;
    }
    const forRe = /\bfor\s*\(/g;
    let fm;
    while ((fm = forRe.exec(text))) {
      const open = text.indexOf('(', fm.index);
      const close = matchingParen(text, open);
      if (close === -1) continue;
      const inside = /^\s*(?:\w+\s+)?(\w+)\s+(?:in|:)\s*([\s\S]+)$/.exec(text.slice(open + 1, close));
      if (!inside) continue;
      let i = close + 1;
      while (i < text.length && /\s/.test(text[i])) i++;
      if (text[i] !== '{') continue;
      const bodyEnd = matchingBrace(text, i);
      if (bodyEnd === -1) continue;
      loops.push({
        start: fm.index, end: bodyEnd + 1,
        body: text.slice(i + 1, bodyEnd), receiver: inside[2].trim(), forVar: inside[1],
      });
      forRe.lastIndex = bodyEnd + 1;
    }
    return loops.sort((a, b) => a.start - b.start);
  };
  const settingsLoops = findSettingsLoops(src);
  const computedRanges = [
    ...settingsHelpers.map((h) => [h.start, h.end]),
    ...settingsLoops.map((l) => [l.start, l.end]),
  ];
  const inComputedRange = (index) => computedRanges.some(([a, b]) => index >= a && index < b);
  const includeRe = /\binclude\b/g;
  let m;
  while ((m = includeRe.exec(src))) {
    if (inComputedRange(m.index)) continue;
    let i = includeRe.lastIndex;
    while (i < src.length && (src[i] === ' ' || src[i] === '\t')) i++;
    let listText;
    if (src[i] === '(') {
      const end = matchingParen(src, i);
      if (end === -1) continue;
      listText = src.slice(i + 1, end);
      includeRe.lastIndex = end + 1;
    } else {
      let lineEnd = src.indexOf('\n', i);
      if (lineEnd === -1) lineEnd = src.length;
      listText = src.slice(i, lineEnd);
      // Groovy continues a parenthesis-free call over lines while
      // the line ends with a comma.
      while (/,\s*$/.test(listText) && lineEnd < src.length) {
        const nextEnd = src.indexOf('\n', lineEnd + 1);
        const stop = nextEnd === -1 ? src.length : nextEnd;
        listText += src.slice(lineEnd, stop);
        lineEnd = stop;
      }
      includeRe.lastIndex = lineEnd;
    }
    for (const s of stringsIn(listText)) {
      if (!s.includes('$')) addProject(s);
    }
  }
  const descriptor = (rawPath) => {
    const key = addProject(rawPath);
    return key ? projects.get(key) : null;
  };
  const dirRe = /\bproject\s*\(\s*(['"])([^'"]+)\1\s*\)\s*\.projectDir\s*=\s*(?:(?:file|File|new\s+File)\s*\(\s*(?:(?:settingsDir|rootDir)\s*,\s*)?(['"])((?:\\.|[^\\])*?)\3|(['"])((?:\\.|[^\\])*?)\5)/g;
  while ((m = dirRe.exec(src))) {
    if (inComputedRange(m.index)) continue;
    const p = descriptor(m[2]);
    const value = m[4] !== undefined ? m[4] : m[6];
    if (p && value && !value.includes('$')) p.dir = path.resolve(dir, value);
  }
  const buildFileRe = /\bproject\s*\(\s*(['"])([^'"]+)\1\s*\)\s*\.buildFileName\s*=\s*(['"])((?:\\.|[^\\])*?)\3/g;
  while ((m = buildFileRe.exec(src))) {
    if (inComputedRange(m.index)) continue;
    const p = descriptor(m[2]);
    if (p && m[4] && !m[4].includes('$')) p.buildFileName = m[4];
  }
  const rootBuildFile = /\brootProject\.buildFileName\s*=\s*(['"])((?:\\.|[^\\])*?)\1/.exec(src);
  if (rootBuildFile && !rootBuildFile[2].includes('$')) rootBuildFileName = rootBuildFile[2];
  // rootProject.name names the root project's default build
  // file (<name>.gradle) when no build.gradle(.kts) exists
  // (batch 139).
  const rootName = /\brootProject\.name\s*=\s*(['"])((?:\\.|[^\\])*?)\1/.exec(src);
  if (rootName && !rootName[2].includes('$')) rootProjectName = rootName[2];
  // ---- Computed pass (batch 146) ----
  // Top-level bindings, then the whole file as a body with the
  // helper definitions blanked out: includes and descriptors
  // evaluate under the bindings, helper calls bind their
  // parameters, and loops iterate their elements. Children
  // derivation runs last, over every project the earlier steps
  // created.
  const settingsEnv = {};
  {
    const bindRe = /\b(?:val|var|def|String)\s+(\w+)\s*(?::[^=\n]+)?=\s*/g;
    let bm;
    while ((bm = bindRe.exec(src))) {
      if (inComputedRange(bm.index)) continue;
      let i = bindRe.lastIndex;
      let depth = 0;
      const start = i;
      while (i < src.length) {
        const c = src[i];
        if (c === "'" || c === '"') {
          const q = c;
          i++;
          while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++; }
        } else if ('([{'.includes(c)) depth++;
        else if (')]}'.includes(c)) depth--;
        else if ((c === '\n' || c === ';') && depth === 0) break;
        i++;
      }
      const rhs = src.slice(start, i);
      const list = evalSettingsList(rhs, settingsEnv);
      if (list) { settingsEnv[bm[1]] = { list }; continue; }
      const value = evalSettingsString(rhs, settingsEnv);
      if (value !== null) settingsEnv[bm[1]] = value;
    }
  }
  // The project a project(<expr>) descriptor names: a string
  // path, or a File under the settings directory (its relative
  // path is the project path, as Gradle derives it).
  const settingsDescriptor = (argText, env) => {
    const asString = evalSettingsString(argText, env);
    if (asString !== null) {
      const key = addProject(asString);
      return key ? projects.get(key) : null;
    }
    const asPath = evalSettingsPath(argText, env);
    if (asPath) {
      const rel = path.relative(dir, asPath);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        const key = addProject(rel.split(path.sep).join(':'));
        if (key) {
          const p = projects.get(key);
          p.dir = asPath;
          return p;
        }
      }
    }
    return null;
  };
  const processSettingsBody = (text, env, depth) => {
    if (depth > 4) return;
    const loops = findSettingsLoops(text);
    const loopRanges = loops.map((l) => [l.start, l.end]);
    const inLoop = (index) => loopRanges.some(([a, b]) => index >= a && index < b);
    // Includes: include(<args>) or a Groovy bare include <args>.
    const incRe = /\binclude\b/g;
    let im;
    while ((im = incRe.exec(text))) {
      if (inLoop(im.index)) continue;
      let i = incRe.lastIndex;
      while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
      let listText;
      if (text[i] === '(') {
        const end = matchingParen(text, i);
        if (end === -1) continue;
        listText = text.slice(i + 1, end);
        incRe.lastIndex = end + 1;
      } else {
        let lineEnd = text.indexOf('\n', i);
        if (lineEnd === -1) lineEnd = text.length;
        listText = text.slice(i, lineEnd);
        incRe.lastIndex = lineEnd;
      }
      for (const arg of splitSettingsArgs(listText)) {
        const spread = /^\*\s*(\w+)$/.exec(arg.trim());
        const list = spread ? evalSettingsList(spread[1], env) : evalSettingsList(arg, env);
        if (list) { for (const item of list) addProject(item); continue; }
        const value = evalSettingsString(arg, env);
        if (value !== null) addProject(value);
      }
    }
    // Descriptors: project(<expr>).buildFileName / .projectDir.
    const projRe = /\bproject\s*\(/g;
    let pm;
    while ((pm = projRe.exec(text))) {
      if (inLoop(pm.index)) continue;
      const open = text.indexOf('(', pm.index);
      const close = matchingParen(text, open);
      if (close === -1) continue;
      const p = settingsDescriptor(text.slice(open + 1, close), env);
      if (!p) continue;
      let i = close + 1;
      while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
      const assign = /^\.(buildFileName|projectDir)\s*=\s*/.exec(text.slice(i));
      if (!assign) continue;
      i += assign[0].length;
      let lineEnd = text.indexOf('\n', i);
      if (lineEnd === -1) lineEnd = text.length;
      const rhs = text.slice(i, lineEnd);
      if (assign[1] === 'buildFileName') {
        const value = evalSettingsString(rhs, env);
        if (value) p.buildFileName = value;
      } else {
        const value = evalSettingsPath(rhs, env);
        if (value) p.dir = value;
      }
    }
    // Helper calls: name(<args>) or a Groovy bare name 'x'.
    for (const helper of settingsHelpers) {
      const callRe = new RegExp(`\\b${helper.name}\\b`, 'g');
      let cm;
      while ((cm = callRe.exec(text))) {
        if (inLoop(cm.index)) continue;
        let i = callRe.lastIndex;
        while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
        const env2 = { ...env };
        if (text[i] === '(') {
          const end = matchingParen(text, i);
          if (end === -1) continue;
          const args = splitSettingsArgs(text.slice(i + 1, end));
          let positional = 0;
          for (const arg of args) {
            const named = /^(\w+)\s*=\s*([\s\S]+)$/.exec(arg.trim());
            if (named && helper.params.includes(named[1])) {
              const value = evalSettingsString(named[2], env);
              if (value !== null) env2[named[1]] = value;
            } else if (positional < helper.params.length) {
              const value = evalSettingsString(arg, env);
              if (value !== null) env2[helper.params[positional]] = value;
              positional++;
            }
          }
          callRe.lastIndex = end + 1;
        } else if (text[i] === "'" || text[i] === '"') {
          const value = evalSettingsString(text.slice(i, text.indexOf('\n', i) === -1 ? text.length : text.indexOf('\n', i)).split(',')[0], env);
          if (value === null) continue;
          if (helper.params.length) env2[helper.params[0]] = value;
        } else {
          continue;
        }
        processSettingsBody(helper.body, env2, depth + 1);
      }
    }
    // Loops: literal lists, directory scans, then children
    // derivation over the projects created so far.
    const childrenLoops = [];
    for (const loop of loops) {
      const explicit = /^\s*(\w+)\s*->/.exec(loop.body);
      const loopVar = loop.forVar || (explicit ? explicit[1] : 'it');
      const body = explicit ? loop.body.slice(explicit[0].length) : loop.body;
      if (/\.children$/.test(loop.receiver) || loop.receiver === 'children') {
        childrenLoops.push({ loop, loopVar, body });
        continue;
      }
      let elements = null;
      if (loop.receiver.includes('listFiles')) {
        const dirArg = /(?:file|File|resolve)\s*\(\s*(['"])((?:\\.|[^\\])*?)\1/.exec(loop.receiver);
        const scanDir = dirArg ? evalSettingsPath(`file("${dirArg[2]}")`, env) : null;
        if (scanDir) {
          try {
            elements = fs.readdirSync(scanDir, { withFileTypes: true })
              .filter((e) => e.isDirectory())
              .map((e) => ({ file: path.join(scanDir, e.name), name: e.name }));
          } catch (_) { elements = null; }
        }
      } else {
        const list = evalSettingsList(loop.receiver, env);
        if (list) elements = list;
      }
      if (!elements) continue;
      for (const element of elements) {
        processSettingsBody(body, { ...env, [loopVar]: element }, depth + 1);
      }
    }
    for (const { loopVar, body } of childrenLoops) {
      for (const [key, p] of [...projects.entries()]) {
        const env2 = { ...env, [loopVar]: { project: key, name: key.split(':').filter(Boolean).pop() } };
        const assignRe = new RegExp(`(?:\\b${loopVar}\\s*\\.\\s*)?(buildFileName|projectDir)\\s*=\\s*([^\\n]+)`, 'g');
        let am;
        while ((am = assignRe.exec(body))) {
          if (am[1] === 'buildFileName') {
            const value = evalSettingsString(am[2], env2);
            if (value) p.buildFileName = value;
          } else {
            const value = evalSettingsPath(am[2], env2);
            if (value) p.dir = value;
          }
        }
      }
    }
  };
  {
    // Blank the helper definitions so the top-level body pass
    // reads call sites, not definition bodies.
    let topText = src;
    for (const helper of [...settingsHelpers].sort((a, b) => b.start - a.start)) {
      topText = topText.slice(0, helper.start)
        + ' '.repeat(helper.end - helper.start)
        + topText.slice(helper.end);
    }
    processSettingsBody(topText, settingsEnv, 0);
    // rootProject buildFileName / name through templates.
    if (!rootBuildFileName) {
      const hit = /\brootProject\.buildFileName\s*=\s*([^\n]+)/.exec(topText);
      if (hit) rootBuildFileName = evalSettingsString(hit[1], settingsEnv) || rootBuildFileName;
    }
    if (!rootProjectName) {
      const hit = /\brootProject\.name\s*=\s*([^\n]+)/.exec(topText);
      if (hit) rootProjectName = evalSettingsString(hit[1], settingsEnv) || rootProjectName;
    }
  }
  return { projects, rootBuildFileName, rootProjectName };
}

// Kotlin module boundaries (batch 128): Kotlin `internal` is
// visible only inside its module — the set of files compiled
// together (a Gradle project's source-set compilations, with the
// test compilation a friend of main; a Maven project's main +
// test compilations likewise). An internal member with no caller
// in a COMPLETELY scanned module is provably dead, the same proof
// shape as a private member in one file, one level up. This
// function decides, per Kotlin/Java file, whether its module is
// proven complete inside the scan root:
//
// - the file sits in a Gradle project (settings include / root
//   project, or a standalone build file with no settings file in
//   the parent directory — a subproject scanned alone is not a
//   complete build) or a Maven project (pom.xml), under a
//   conventional source-set layout (src/<set>/kotlin|java) or a
//   custom source dir the build file declares inside the root;
// - the build applies the Kotlin plugin (own build file, a root
//   subprojects/allprojects block, or a Maven parent chain);
// - no friend-paths declaration anywhere in the build (a friend
//   compilation outside the scanned sources could call internal
//   members invisibly — the automatic test-source-set friendship
//   needs no declaration and its sources are scanned);
// - no code generation (KSP / kapt / protobuf / SQLDelight /
//   kotlinx-serialization plugin): generated sources join the
//   module compilation and can call internal members, but the
//   walk never sees them;
// - no custom source dir resolves outside the scan root or from
//   a computed value the reader cannot verify.
//
// Anything unproven keeps internal members at REVIEW, with the
// reason recorded. Parse errors and computed-name reflection
// inside the module void the proof at grading time (confidence.js
// re-checks both, since discovery cannot know parse results).
const KOTLIN_SIGNAL_RE = /org\.jetbrains\.kotlin|kotlin\s*\(\s*["'](?:jvm|android|multiplatform)["']\s*\)|kotlin-android|kotlin-multiplatform|kotlin-jvm|id\s*\(\s*["']kotlin["']\s*\)|apply\s+plugin:\s*["']kotlin["']|kotlin-maven-plugin/;
const KOTLIN_CODEGEN_RE = /com\.google\.devtools\.ksp|org\.jetbrains\.kotlin\.kapt|kotlin-kapt|\bkapt\s*\(|protobuf|sqldelight|plugin\.serialization|kotlinx-serialization/;
const KOTLIN_FRIEND_RE = /friend-paths|friendPaths|Xfriend-paths/;

function kotlinModuleProofs(absRoot, allFiles, codeFiles, gradleBuilds, sourceRoots) {
  const proofs = new Map(); // abs file -> { module, proven, reason }
  const allFileSet = new Set(allFiles);
  const insideRoot = (p) => p === absRoot || p.startsWith(absRoot + path.sep);
  const buildFileFor = (dir, buildFileName) => {
    if (buildFileName) {
      const f = path.resolve(dir, buildFileName);
      return allFileSet.has(f) ? f : null;
    }
    for (const name of ['build.gradle.kts', 'build.gradle']) {
      const f = path.join(dir, name);
      if (allFileSet.has(f)) return f;
    }
    return null;
  };
  // Custom source dirs declared in a build text. Returns
  // { dirs: [abs], unverifiable: bool } — a srcDirs call whose
  // arguments carry no plain string literal, or a literal with a
  // computed $ segment, cannot be verified.
  const gradleSrcDirs = (dir, text) => {
    const dirs = [];
    let unverifiable = false;
    if (!text) return { dirs, unverifiable };
    const src = blankComments(text);
    const re = /\bsrcDirs?\b/g;
    let m;
    while ((m = re.exec(src))) {
      let i = re.lastIndex;
      // The argument region: a parenthesized list, an assignment
      // listOf(...) / = "...", or a bare string argument.
      while (i < src.length && /[\s=+]/.test(src[i])) i++;
      let region = '';
      if (src[i] === '(') {
        const end = matchingParen(src, i);
        if (end === -1) { unverifiable = true; continue; }
        region = src.slice(i + 1, end);
        re.lastIndex = end + 1;
      } else {
        const lineEnd = src.indexOf('\n', i);
        region = src.slice(i, lineEnd === -1 ? src.length : lineEnd);
        re.lastIndex = i + region.length;
      }
      const lits = [...region.matchAll(/'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"/g)].map((x) => (x[1] !== undefined ? x[1] : x[2]));
      if (!lits.length) { unverifiable = true; continue; }
      for (const lit of lits) {
        if (lit.includes('$')) {
          const cleaned = lit.replace(/^\$\{?projectDir\}?\//, '').replace(/^\$projectDir\//, '');
          if (cleaned.includes('$')) { unverifiable = true; continue; }
          dirs.push(path.resolve(dir, cleaned));
        } else {
          dirs.push(path.resolve(dir, lit));
        }
      }
    }
    return { dirs, unverifiable };
  };
  const mavenSrcDirs = (dir, text) => {
    const dirs = [];
    let unverifiable = false;
    if (!text) return { dirs, unverifiable };
    const tags = [...text.matchAll(/<(?:sourceDirectory|testSourceDirectory|sourceDir)>\s*([^<]+?)\s*<\//g)];
    for (const t of tags) {
      const value = t[1].trim();
      const cleaned = value.replace(/\$\{project\.basedir\}\/?/, '').replace(/\$\{basedir\}\/?/, '');
      if (cleaned.includes('${')) { unverifiable = true; continue; }
      dirs.push(path.resolve(dir, cleaned));
    }
    return { dirs, unverifiable };
  };
  const projects = []; // { dir, kind, buildTexts, rootTexts, srcDirs, blockers }
  const addProject = (dir, kind, ownTexts, rootTexts) => {
    const blockers = [];
    const ownSignal = ownTexts.some((t) => KOTLIN_SIGNAL_RE.test(t));
    const rootSignal = rootTexts.some((t) => KOTLIN_SIGNAL_RE.test(t) && /\b(?:subprojects|allprojects)\b/.test(t));
    const signal = ownSignal || rootSignal;
    if (!signal) blockers.push('the build files apply no Kotlin plugin the reader can see, so the module boundary is unproven');
    const allTexts = [...ownTexts, ...rootTexts];
    if (allTexts.some((t) => KOTLIN_FRIEND_RE.test(t))) {
      blockers.push('the build declares friend paths, so a friend compilation outside the scanned sources may call internal members');
    }
    if (allTexts.some((t) => KOTLIN_CODEGEN_RE.test(t))) {
      blockers.push('the build runs Kotlin code generation (KSP / kapt / protobuf / SQLDelight / kotlinx-serialization), whose generated sources join the module unseen');
    }
    const srcDirs = [];
    for (const t of ownTexts) {
      const found = kind === 'maven' ? mavenSrcDirs(dir, t) : gradleSrcDirs(dir, t);
      if (found.unverifiable) blockers.push('the build declares a computed source directory the reader cannot verify');
      for (const d of found.dirs) {
        srcDirs.push(d);
        if (!insideRoot(d)) blockers.push('the build declares a source directory outside the scanned root');
      }
    }
    projects.push({ dir, kind, srcDirs, blockers });
  };
  // Gradle projects from settings files.
  const gradleProjectDirs = new Set();
  for (const build of gradleBuilds.values()) {
    const rootFile = buildFileFor(build.settingsDir, build.rootBuildFileName);
    const rootTexts = rootFile ? [readText(rootFile)] : [];
    addProject(build.settingsDir, 'gradle', rootTexts, []);
    gradleProjectDirs.add(build.settingsDir);
    for (const p of build.projects.values()) {
      if (!insideRoot(p.dir)) continue;
      const f = buildFileFor(p.dir, p.buildFileName);
      addProject(p.dir, 'gradle', f ? [readText(f)] : [], rootTexts);
      gradleProjectDirs.add(p.dir);
    }
  }
  // Standalone Gradle projects (a build file with no settings
  // file at or above it inside the root). A settings file in the
  // parent directory means this directory is a subproject of a
  // build rooted outside the scan — its friend compilations and
  // root configuration are unseen, so it stays unproven.
  const nearestGradleBuild = (dir) => {
    let cur = dir;
    for (;;) {
      if (gradleBuilds.has(cur)) return true;
      if (cur === absRoot) return false;
      const parent = path.dirname(cur);
      if (parent === cur) return false;
      cur = parent;
    }
  };
  for (const f of allFiles) {
    const base = path.basename(f);
    if (base !== 'build.gradle' && base !== 'build.gradle.kts') continue;
    const dir = path.dirname(f);
    if (gradleProjectDirs.has(dir) || nearestGradleBuild(dir)) continue;
    const parent = path.dirname(dir);
    const parentSettings = parent !== dir
      && (fs.existsSync(path.join(parent, 'settings.gradle')) || fs.existsSync(path.join(parent, 'settings.gradle.kts')));
    if (parentSettings) {
      projects.push({ dir, kind: 'gradle', srcDirs: [], blockers: ['this directory is a subproject of a Gradle build rooted outside the scanned root'] });
    } else {
      addProject(dir, 'gradle', [readText(f)], []);
    }
    gradleProjectDirs.add(dir);
  }
  // Maven projects: each pom.xml is one module; the Kotlin signal
  // may come from a parent pom in the scan (relativePath, default
  // ../pom.xml).
  for (const f of allFiles) {
    if (path.basename(f) !== 'pom.xml') continue;
    const dir = path.dirname(f);
    const texts = [readText(f)];
    let cur = f;
    for (let depth = 0; depth < 5; depth++) {
      const text = readText(cur);
      const parentBlock = /<parent>[\s\S]*?<\/parent>/.exec(text);
      if (!parentBlock) break;
      const rel = /<relativePath>\s*([^<]*?)\s*<\/relativePath>/.exec(parentBlock[0]);
      const relPath = rel && rel[1] ? rel[1] : '../pom.xml';
      if (relPath.includes('${')) break;
      const parentFile = path.resolve(path.dirname(cur), relPath);
      if (!allFileSet.has(parentFile)) break;
      texts.push(readText(parentFile));
      cur = parentFile;
    }
    addProject(dir, 'maven', texts, []);
  }
  if (!projects.length) return proofs;
  projects.sort((a, b) => b.dir.length - a.dir.length);
  const projectFor = (file) => projects.find((p) => file.startsWith(p.dir + path.sep)) || null;
  for (const file of codeFiles) {
    if (!/\.(kt|java)$/.test(file)) continue;
    const project = projectFor(file);
    if (!project) continue;
    const rel = toPosix(path.relative(project.dir, file));
    // Declared source roots (batch 143) split main from test
    // where the src/<name> shape cannot: a file under a
    // declared test root sits in a test source set even when
    // its path is specs/. The roots only ever ADD files to
    // the in-source-set union — a file the shape or the
    // build's own srcDirs already place stays placed, and no
    // blocker is removed — so no module loses a proof it
    // had. A test-root file joins on the same basis
    // src/test/kotlin always has: the test compilation is a
    // friend of main, every one of its sources is in the
    // scan, and an internal member's callers can only live
    // in compilations the scan holds. The role is recorded
    // for grading evidence; the proof itself is unchanged.
    const moduleRoots = sourceRoots && sourceRoots.modules ? sourceRoots.modules.get(project.dir) : null;
    const underRoots = (roots) => Boolean(roots && roots.some((r) => file === r || file.startsWith(r + path.sep)));
    const inMainRoot = underRoots(moduleRoots && moduleRoots.main)
      || Boolean(sourceRoots && sourceRoots.mainFiles && sourceRoots.mainFiles.has(file));
    const inTestRoot = underRoots(moduleRoots && moduleRoots.test)
      || Boolean(sourceRoots && sourceRoots.testFiles && sourceRoots.testFiles.has(file));
    const shapeMatch = /^src\/([^/]+)\/(kotlin|java)\//.exec(rel);
    const inSourceSet = Boolean(shapeMatch)
      || project.srcDirs.some((d) => file.startsWith(d + path.sep))
      || inMainRoot || inTestRoot;
    const sourceSet = inTestRoot && !inMainRoot ? 'test'
      : inMainRoot ? 'main'
        : shapeMatch ? (/[Tt]est/.test(shapeMatch[1]) ? 'test' : 'main') : null;
    if (!inSourceSet) {
      proofs.set(file, { module: project.dir, proven: false, reason: 'the file sits outside the module source sets the build files declare', sourceSet });
      continue;
    }
    proofs.set(file, {
      module: project.dir,
      proven: project.blockers.length === 0,
      reason: project.blockers[0] || '',
      sourceSet,
    });
  }
  return proofs;
}

// gradle.properties (batch 139): the checked-in property
// layers a build script reads through findProperty /
// providers.gradleProperty / System.getProperty. Gradle
// resolves a project property from the command line (-P)
// first, then org.gradle.project.* system properties, then
// gradle.properties files — the project's own directory,
// then its parent projects up to the build root (the
// nearest file wins). systemProp.* entries set JVM system
// properties and count only in the root project's file.
// Files in GRADLE_USER_HOME / GRADLE_HOME sit outside the
// checkout and are unread (recorded limit). The format is
// Java properties: key=value (or key:value / key value),
// # and ! comments, backslash line continuations and
// escapes.
function gradlePropertiesUnescape(text) {
  return String(text || '').replace(/\\(u[0-9a-fA-F]{4}|.)/g, (whole, esc) => {
    if (esc.startsWith('u')) return String.fromCharCode(parseInt(esc.slice(1), 16));
    if (esc === 'n') return '\n';
    if (esc === 't') return '\t';
    if (esc === 'r') return '\r';
    if (esc === 'f') return '\f';
    return esc;
  });
}

function parseGradleProperties(text) {
  const out = new Map();
  const lines = String(text || '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].replace(/\r$/, '');
    // A line ending in an odd number of backslashes continues.
    while (/(^|[^\\])(\\\\)*\\$/.test(line) && i + 1 < lines.length) {
      line = line.slice(0, -1) + lines[++i].replace(/\r$/, '').replace(/^\s+/, '');
    }
    const trimmed = line.replace(/^\s+/, '');
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue;
    // The key runs to the first unescaped separator (=, : or
    // whitespace); escaped separators stay in the key.
    let key = '';
    let j = 0;
    while (j < trimmed.length) {
      const c = trimmed[j];
      if (c === '\\' && j + 1 < trimmed.length) { key += c + trimmed[j + 1]; j += 2; continue; }
      if (c === '=' || c === ':' || /\s/.test(c)) break;
      key += c;
      j++;
    }
    while (j < trimmed.length && /\s/.test(trimmed[j])) j++;
    if (trimmed[j] === '=' || trimmed[j] === ':') j++;
    while (j < trimmed.length && /\s/.test(trimmed[j])) j++;
    const name = gradlePropertiesUnescape(key);
    if (!name) continue;
    out.set(name, gradlePropertiesUnescape(trimmed.slice(j)));
  }
  return out;
}

// The property layers one project builds under, from the
// checked-in gradle.properties chain between the build root
// and the project directory: project properties merge
// root-to-project (the nearest file wins), system
// properties come from the root file's systemProp.* entries
// only, and org.gradle.project.* system properties feed
// project properties above the chain. Invocation layers
// (-P / -D) merge over this in discover().
function gradlePropertyLayersFor(rootDir, projectDir, fileSet) {
  const project = new Map();
  const system = new Map();
  const chain = [];
  if (projectDir === rootDir || projectDir.startsWith(rootDir + path.sep)) {
    let cur = projectDir;
    const dirs = [];
    for (;;) {
      dirs.unshift(cur);
      if (cur === rootDir) break;
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    chain.push(...dirs);
  } else {
    chain.push(rootDir, projectDir);
  }
  for (const dir of chain) {
    const file = path.join(dir, 'gradle.properties');
    if (!fileSet.has(file)) continue;
    const props = parseGradleProperties(readText(file));
    for (const [name, value] of props) {
      if (name.startsWith('systemProp.')) {
        if (dir === rootDir) system.set(name.slice('systemProp.'.length), value);
      } else {
        project.set(name, value);
      }
    }
  }
  for (const [name, value] of system) {
    if (name.startsWith('org.gradle.project.')) {
      project.set(name.slice('org.gradle.project.'.length), value);
    }
  }
  return { project, system };
}

// Gradle source roots (batch 143): a source set's java/kotlin
// SourceDirectorySet decides where the compiler reads that
// set's sources — srcDirs assignment and setSrcDirs REPLACE
// the default src/<set>/java (or .../kotlin), srcDir/srcDirs
// calls and += APPEND. The main set's roots are main roots,
// the test set's and every JvmTestSuite's are test roots;
// Android's androidTest/test sets are test roots; Kotlin
// multiplatform sets split by name (a name containing "Test"
// is a test set, a name ending in "Main" a main set). A
// dependsOn edge carries the role with it: a set a main set
// depends on ships in main compilations (okio's
// hashFunctions ships as main on non-JVM platforms while
// jvmTest also reads it), and a set only test sets depend
// on is test code — main wins when both reach a set, the
// union rule. Step 3 (batch 145) gives every remaining
// declared set a role: the testFixtures set is test code
// (the java-test-fixtures plugin compiles it for other
// modules' tests); a set a Test task is wired to
// (testClassesDirs / classpath naming the set's output)
// or whose output the test set consumes is a test root —
// the test runner executes it; a set whose output the
// main set consumes ships with main. Any other declared
// set is a bare custom set: compiled on demand, never
// shipped in the artifact and never run by the test
// runner, so it grades main-like (no test KEEP) but
// without the library public-API conduit, and its entry
// mains do not turn the module into an entry module —
// grading applies both rules through customFiles. An
// Android build's other declared sets are main variants
// (flavors and build types compile the main code), so
// they stay main. An unreadable assignment cannot prove
// the default root gone, so the default ships too
// (fail-open: roots never shrink on unverifiable input).
// Roots under the build output (build/, target/) name
// generated sources and are dropped.
function applyGradleSourceOps(defaults, ops, projectDir) {
  let roots = defaults.map((d) => path.resolve(projectDir, d));
  for (const op of ops || []) {
    const dirs = op.dirs.map((d) => path.resolve(projectDir, d));
    if (op.mode === 'set') {
      roots = dirs;
      if (op.unreadable) roots.push(...defaults.map((d) => path.resolve(projectDir, d)));
    } else {
      roots.push(...dirs);
    }
  }
  return [...new Set(roots)];
}

function gradleProjectSourceRoots(st, projectDir) {
  const sets = (st && st.sets) || new Map();
  const suites = (st && st.suites) || new Map();
  const deps = (st && st.deps) || new Map();
  const kmp = Boolean(st && st.kmp);
  const android = Boolean(st && st.android);
  const setRoots = (name) => {
    const s = sets.get(name) || { java: [], kotlin: [] };
    return [
      ...applyGradleSourceOps([`src/${name}/java`], s.java, projectDir),
      ...applyGradleSourceOps([`src/${name}/kotlin`], s.kotlin, projectDir),
    ];
  };
  const roleOf = (name) => {
    if (name === 'main') return 'main';
    if (name === 'test' || name === 'testFixtures') return 'test';
    if (android && name === 'androidTest') return 'test';
    if (android && /Test/.test(name)) return 'test';
    if (kmp) {
      if (/Test/.test(name)) return 'test';
      if (/Main$/.test(name)) return 'main';
    }
    return null;
  };
  const mainSets = new Set(['main']);
  const testSets = new Set(['test']);
  if (android) testSets.add('androidTest');
  for (const name of sets.keys()) {
    const role = roleOf(name);
    if (role === 'main') mainSets.add(name);
    else if (role === 'test') testSets.add(name);
  }
  // A set whose output the main set consumes ships with
  // main (batch 145): main wins over any test wiring.
  for (const name of (st && st.mainConsumed) || []) {
    if (sets.has(name)) { mainSets.add(name); testSets.delete(name); }
  }
  // dependsOn propagation: a set a main set depends on is
  // compiled into main compilations, so its roots are main
  // roots even when a test set also reads them (main wins,
  // the union rule); a set only test sets reach is test
  // code.
  const mainQueue = [...mainSets];
  while (mainQueue.length) {
    const cur = mainQueue.pop();
    for (const dep of deps.get(cur) || []) {
      if (mainSets.has(dep)) continue;
      mainSets.add(dep);
      testSets.delete(dep);
      mainQueue.push(dep);
    }
  }
  // Test wiring (batch 145): a set a Test task runs
  // (testClassesDirs / classpath naming its output) or
  // whose output the test set consumes is executed by
  // the test runner, so it is a test root — unless a
  // main set already claimed it above.
  for (const name of [...((st && st.testWired) || []), ...((st && st.testConsumed) || [])]) {
    if (sets.has(name) && !mainSets.has(name)) testSets.add(name);
  }
  const testQueue = [...testSets];
  while (testQueue.length) {
    const cur = testQueue.pop();
    for (const dep of deps.get(cur) || []) {
      if (mainSets.has(dep) || testSets.has(dep)) continue;
      testSets.add(dep);
      testQueue.push(dep);
    }
  }
  const main = [];
  const test = [];
  const custom = [];
  for (const name of mainSets) main.push(...setRoots(name));
  for (const name of testSets) test.push(...setRoots(name));
  // Bare custom sets (batch 145): declared sets no role
  // reached. An Android build's remaining declared sets
  // are main variants (flavors / build types), so they
  // keep the main role; everywhere else a bare custom
  // set compiles on demand and is neither shipped nor
  // test-run.
  for (const name of sets.keys()) {
    if (mainSets.has(name) || testSets.has(name) || suites.has(name)) continue;
    if (android) main.push(...setRoots(name));
    else custom.push(...setRoots(name));
  }
  for (const [name, s] of suites) {
    test.push(
      ...applyGradleSourceOps([`src/${name}/java`], s.java, projectDir),
      ...applyGradleSourceOps([`src/${name}/kotlin`], s.kotlin, projectDir),
    );
  }
  if (kmp) {
    // The standard multiplatform sets exist whenever the
    // plugin is applied, declared or not; their default
    // roots are inert when the directories do not exist.
    for (const name of ['commonMain', 'jvmMain']) if (!sets.has(name)) main.push(...setRoots(name));
    for (const name of ['commonTest', 'jvmTest']) if (!sets.has(name)) test.push(...setRoots(name));
  }
  const generated = (abs) => {
    const build = path.join(projectDir, 'build');
    const target = path.join(projectDir, 'target');
    return abs === build || abs.startsWith(build + path.sep)
      || abs === target || abs.startsWith(target + path.sep);
  };
  return {
    main: [...new Set(main)].filter((r) => !generated(r)),
    test: [...new Set(test)].filter((r) => !generated(r)),
    custom: [...new Set(custom)].filter((r) => !generated(r)),
  };
}

// Gradle compiled roots (batch 144): every source set the
// project declares — main, test, bare custom sets, suites,
// testFixtures, and the sets a Kotlin multiplatform or
// Android build creates per target/flavor (derivedNames,
// from the src/<set> directories present) — with the
// PatternFilterable include/exclude patterns of its
// java/kotlin directory sets and of its JavaCompile task.
// A bare custom set compiles on demand, so its files are
// compiled here; gradleProjectSourceRoots assigns the
// main/test/custom role (step 3, batch 145). `complete`
// is false when any
// srcDirs operation is unreadable (the set could point
// anywhere), a replacing pattern operation is unreadable,
// or bulk configuration the reader cannot apply per set
// touched roots or patterns: the roots still classify
// fail-open, they just never prove a file uncompiled.
function gradleProjectCompiledRoots(st, projectDir, derivedNames) {
  const sets = (st && st.sets) || new Map();
  const suites = (st && st.suites) || new Map();
  const kmp = Boolean(st && st.kmp);
  const android = Boolean(st && st.android);
  let complete = !(st && st.unreadable);
  const applyPatternOps = (ops) => {
    let includes = [];
    let excludes = [];
    let includesUnreadable = false;
    for (const op of ops || []) {
      if (op.kind === 'set') {
        if (op.unreadable) { complete = false; continue; }
        if (op.list === 'includes') { includes = [...op.patterns]; includesUnreadable = false; }
        else excludes = [...op.patterns];
      } else if (op.list === 'includes') {
        includes.push(...op.patterns);
        if (op.unreadable) includesUnreadable = true;
      } else {
        excludes.push(...op.patterns);
      }
    }
    return { includes, includesUnreadable, excludes };
  };
  const generated = (abs) => {
    const build = path.join(projectDir, 'build');
    const target = path.join(projectDir, 'target');
    return abs === build || abs.startsWith(build + path.sep)
      || abs === target || abs.startsWith(target + path.sep);
  };
  const roleOf = (name) => {
    if (name === 'main') return 'main';
    if (name === 'test' || name === 'testFixtures') return 'test';
    if (android && name === 'androidTest') return 'test';
    if (kmp) {
      if (/Test/.test(name)) return 'test';
      if (/Main$/.test(name)) return 'main';
    }
    return 'custom';
  };
  const names = new Set(['main', 'test', ...sets.keys(), ...suites.keys()]);
  if (st && st.testFixtures) names.add('testFixtures');
  if (kmp) for (const name of ['commonMain', 'jvmMain', 'commonTest', 'jvmTest']) names.add(name);
  for (const name of derivedNames || []) names.add(name);
  const allTask = applyPatternOps((st && st.allJavaTaskPatterns) || []);
  const roots = [];
  for (const name of names) {
    const ops = sets.get(name) || suites.get(name)
      || { java: [], kotlin: [], javaPatterns: [], kotlinPatterns: [] };
    for (const op of [...(ops.java || []), ...(ops.kotlin || [])]) {
      if (op.unreadable) complete = false;
    }
    const task = applyPatternOps((st && st.taskPatterns && st.taskPatterns.get(name)) || []);
    const javaPatterns = applyPatternOps(ops.javaPatterns);
    const kotlinPatterns = applyPatternOps(ops.kotlinPatterns);
    const scope = suites.has(name) ? 'test' : roleOf(name);
    for (const d of applyGradleSourceOps([`src/${name}/java`], ops.java, projectDir)) {
      if (generated(d)) continue;
      roots.push({
        dir: d, scope, kind: 'gradle', exts: ['.java'],
        sets: [{
          includes: javaPatterns.includes,
          includesUnreadable: javaPatterns.includesUnreadable,
          excludes: [...javaPatterns.excludes, ...task.excludes, ...allTask.excludes],
          andIncludes: [...task.includes, ...allTask.includes],
          andIncludesUnreadable: task.includesUnreadable || allTask.includesUnreadable,
        }],
        sourceIncludes: [], sourceExcludes: [],
        sourceLabel: `Gradle sourceSets.${name}.java`,
      });
      // Joint compilation: with the Kotlin plugin applied,
      // KotlinCompile also compiles the .kt files sitting
      // in the java source dirs (moshi keeps its Kotlin
      // sources under src/main/java), gated by the kotlin
      // patterns.
      if (st && st.kotlin) {
        roots.push({
          dir: d, scope, kind: 'gradle', exts: ['.kt'],
          sets: [{
            includes: kotlinPatterns.includes,
            includesUnreadable: kotlinPatterns.includesUnreadable,
            excludes: [...kotlinPatterns.excludes],
            andIncludes: [], andIncludesUnreadable: false,
          }],
          sourceIncludes: [], sourceExcludes: [],
          sourceLabel: `Gradle sourceSets.${name}.java (Kotlin joint compilation)`,
        });
      }
    }
    for (const d of applyGradleSourceOps([`src/${name}/kotlin`], ops.kotlin, projectDir)) {
      if (generated(d)) continue;
      roots.push({
        dir: d, scope, kind: 'gradle', exts: ['.kt', '.java'],
        sets: [{
          includes: kotlinPatterns.includes,
          includesUnreadable: kotlinPatterns.includesUnreadable,
          excludes: [...kotlinPatterns.excludes],
          andIncludes: [], andIncludesUnreadable: false,
        }],
        sourceIncludes: [], sourceExcludes: [],
        sourceLabel: `Gradle sourceSets.${name}.kotlin`,
      });
    }
  }
  return { roots, complete };
}

// Gradle entries (batch 121): build.gradle / build.gradle.kts.
// Exec tasks in every definition form (register/create/named with
// Exec, task name(type: Exec), withType), exec {} blocks (doLast
// and friends), ant.exec / ant.java, NodeTask scripts, and every
// main-class declaration (application mainClass, JavaExec
// mainClass, jar manifest Main-Class). Variables come from the
// build's own def/val/var/ext string assignments; $projectDir /
// $rootDir substitute to the owning project's directory / the
// build root. Comments are blanked first, so a commented-out task
// registers nothing.
//
// Batch 124: a build file can configure other projects —
// project(':app') {}, subprojects {}, allprojects {} — and a task
// or main class declared there belongs to that project: its
// relative script paths, workingDir, $projectDir, NodeTask script
// and main-class sources resolve from the subproject's directory
// (settings include / projectDir via gradleSettingsProjects),
// never the directory of the file that declares it. Reading a
// project block from the root kept a same-named root file and
// false-SAFEd the subproject's live script. Scoped blocks are
// masked out of the enclosing scope's reading and read once per
// project they apply to; a project path the settings parser did
// not see (computed include) falls back to its path-segment
// directory under the settings directory. Non-block forms
// (project(':x').tasks..., configure(project(':x')) {}) are not
// read.
//
// Batch 139: build scripts read project properties —
// findProperty / property, providers.gradleProperty,
// System.getProperty, bare Groovy property names, Kotlin
// `by project` delegates — from the layers discover passes
// in (gradle.properties chain, invocation -P/-D on top).
// Property expressions resolve per project scope: a
// subprojects {} block reading findProperty('script.path')
// resolves each subproject's own layers. `layers` is
// { project, system } for this file's project, with an
// optional forProject(baseDir) for scoped blocks.
function gradleEntries(dir, text, codeFiles, absRoot, build, layers, resourceState, sourceState) {
  const out = [];
  if (!text) return out;
  const src = blankComments(text);
  const settingsDir = build && build.settingsDir ? build.settingsDir : null;
  const rootDir = settingsDir || absRoot || dir;
  const projects = build && build.projects ? build.projects : null;
  const layersFor = (baseDir) => {
    if (!layers) return null;
    return typeof layers.forProject === 'function' ? layers.forProject(baseDir) : layers;
  };
  const localVars = new Map();
  const extVars = new Map();
  // Split an expression on a top-level separator (outside
  // strings and brackets): '?:' fallbacks and '+' string
  // concatenation.
  const splitTopLevel = (text, sep) => {
    const parts = [];
    let depth = 0;
    let cur = '';
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === "'" || c === '"') {
        const q = c;
        cur += c;
        i++;
        while (i < text.length && text[i] !== q) {
          if (text[i] === '\\') { cur += text[i]; i++; }
          if (i < text.length) { cur += text[i]; i++; }
        }
        if (i < text.length) cur += text[i];
        continue;
      }
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      if (depth === 0 && text.startsWith(sep, i)) {
        parts.push(cur);
        cur = '';
        i += sep.length - 1;
        continue;
      }
      cur += c;
    }
    parts.push(cur);
    return parts;
  };
  // Resolve one build-script string expression against a
  // project scope's variables and property layers. Returns
  // the string, or null when the reader cannot resolve it
  // (the caller registers nothing for that item).
  const makeResolver = (scopeLayers, scopeVars) => {
    const projectProps = scopeLayers ? scopeLayers.project : new Map();
    const systemProps = scopeLayers ? scopeLayers.system : new Map();
    const findProjectProp = (name) => {
      if (extVars.has(name)) return extVars.get(name);
      return projectProps.has(name) ? projectProps.get(name) : null;
    };
    const resolveExpr = (rawExpr, depth) => {
      if (rawExpr === null || rawExpr === undefined || (depth || 0) > 6) return null;
      let expr = String(rawExpr).trim().replace(/;$/, '').trim();
      expr = expr.replace(/\s+as\s+String\??$/, '').replace(/\.toString\(\)$/, '');
      if (!expr) return null;
      const elvis = splitTopLevel(expr, '?:');
      if (elvis.length > 1) {
        const left = resolveExpr(elvis[0], (depth || 0) + 1);
        if (left) return left;
        return resolveExpr(elvis.slice(1).join('?:'), (depth || 0) + 1);
      }
      const concat = splitTopLevel(expr, '+');
      if (concat.length > 1) {
        const parts = concat.map((part) => resolveExpr(part, (depth || 0) + 1));
        return parts.every((p) => p !== null) ? parts.join('') : null;
      }
      if (expr.startsWith('(') && matchingParen(expr, 0) === expr.length - 1) {
        return resolveExpr(expr.slice(1, -1), (depth || 0) + 1);
      }
      const str = /^'((?:\\.|[^'\\])*)'$/.exec(expr) || /^"((?:\\.|[^"\\])*)"$/.exec(expr);
      if (str) return str[1];
      const fileWrap = /^(?:project\.)?file\s*\(/.exec(expr) || /^(?:new\s+)?File\s*\(/.exec(expr);
      if (fileWrap) {
        const open = expr.indexOf('(');
        if (matchingParen(expr, open) === expr.length - 1) {
          const inner = expr.slice(open + 1, -1);
          const args = splitTopLevel(inner, ',');
          if (args.length === 2) {
            const a = resolveExpr(args[0], (depth || 0) + 1);
            const b = resolveExpr(args[1], (depth || 0) + 1);
            return a !== null && b !== null ? `${a}/${b}` : null;
          }
          return resolveExpr(inner, (depth || 0) + 1);
        }
        return null;
      }
      let m = /^(?:project\.)?(?:findProperty|property|getProperty)\s*\(\s*(['"])([^'"]+)\1\s*\)$/.exec(expr);
      if (m) return findProjectProp(m[2]);
      m = /^(?:providers\.)?(gradleProperty|systemProperty)\s*\(\s*(['"])([^'"]+)\2\s*\)([\s\S]*)$/.exec(expr);
      if (m) {
        const table = m[1] === 'gradleProperty' ? projectProps : systemProps;
        const base = table.has(m[3]) ? table.get(m[3]) : null;
        const suffix = m[4] || '';
        const orElse = /\.(?:orElse|getOrElse)\s*\(/.exec(suffix);
        if (orElse) {
          if (base) return base;
          const open = suffix.indexOf('(', orElse.index);
          const close = matchingParen(suffix, open);
          return close === -1 ? null : resolveExpr(suffix.slice(open + 1, close), (depth || 0) + 1);
        }
        return base;
      }
      m = /^System\.getProperty\s*\(\s*(['"])([^'"]+)\1\s*(?:,([\s\S]*))?\)$/.exec(expr);
      if (m) {
        if (systemProps.has(m[2])) return systemProps.get(m[2]);
        return m[3] !== undefined ? resolveExpr(m[3], (depth || 0) + 1) : null;
      }
      m = /^project\.([A-Za-z_]\w*)$/.exec(expr);
      if (m) return findProjectProp(m[1]);
      if (/^[A-Za-z_]\w*$/.test(expr)) {
        return scopeVars && scopeVars.has(expr) ? scopeVars.get(expr) : null;
      }
      return null;
    };
    return resolveExpr;
  };
  const fileVars = new Map();
  const fileResolver = makeResolver(layersFor(dir), fileVars);
  let vm;
  const varRe = /\b(?:def|val|var)\s+([A-Za-z_]\w*)\s*=\s*(?:file\s*\(\s*)?(['"])((?:\\.|[^\\])*?)\2/g;
  while ((vm = varRe.exec(src))) { localVars.set(vm[1], vm[3]); fileVars.set(vm[1], vm[3]); }
  const extRe = /\b(?:project\.)?ext\.([A-Za-z_]\w*)\s*=\s*(['"])((?:\\.|[^\\])*?)\2/g;
  while ((vm = extRe.exec(src))) { extVars.set(vm[1], vm[3]); fileVars.set(vm[1], vm[3]); }
  const extBlock = /\bext\s*\{/g;
  while ((vm = extBlock.exec(src))) {
    const open = src.indexOf('{', vm.index);
    const end = matchingBrace(src, open);
    if (end === -1) continue;
    const inner = src.slice(open + 1, end);
    const assignRe = /\b([A-Za-z_]\w*)\s*=\s*(['"])((?:\\.|[^\\])*?)\2/g;
    let am;
    while ((am = assignRe.exec(inner))) { extVars.set(am[1], am[3]); fileVars.set(am[1], am[3]); }
  }
  // Property-expression assignments (batch 139): a def/val
  // or ext bound to findProperty / providers.gradleProperty /
  // a ?: fallback / a concatenation. Resolved in this file's
  // own project scope; a def inside a scoped block resolves
  // the same way (recorded limit — scoped property reads
  // resolve per project at the use site).
  const assignExprRe = /\b(?:def|val|var)\s+([A-Za-z_]\w*)(?:\s*:\s*[\w<>?,\s\[\]]+)?\s*=\s*([^\n;]+)/g;
  while ((vm = assignExprRe.exec(src))) {
    if (localVars.has(vm[1])) continue;
    const resolved = fileResolver(vm[2]);
    if (resolved !== null) { localVars.set(vm[1], resolved); fileVars.set(vm[1], resolved); }
  }
  const extExprRe = /\b(?:project\.)?ext\.([A-Za-z_]\w*)\s*=\s*([^\n;]+)/g;
  while ((vm = extExprRe.exec(src))) {
    if (extVars.has(vm[1])) continue;
    const resolved = fileResolver(vm[2]);
    if (resolved !== null) { extVars.set(vm[1], resolved); fileVars.set(vm[1], resolved); }
  }
  // Kotlin `val x: String by project` delegates read the
  // project property of the same name.
  const delegateRe = /\bval\s+([A-Za-z_]\w*)\s*:\s*String\s+by\s+project\b/g;
  const fileLayers = layersFor(dir);
  while ((vm = delegateRe.exec(src))) {
    if (fileLayers && fileLayers.project.has(vm[1])) {
      localVars.set(vm[1], fileLayers.project.get(vm[1]));
      fileVars.set(vm[1], fileLayers.project.get(vm[1]));
    }
  }
  const projectDirFor = (rawPath) => {
    const segments = String(rawPath || '').split(':').filter(Boolean);
    if (!segments.length) return null;
    const key = `:${segments.join(':')}`;
    if (projects && projects.has(key)) return projects.get(key).dir;
    return path.join(settingsDir || dir, ...segments);
  };
  const subprojectDirs = () => (projects ? [...projects.values()].map((p) => p.dir) : [dir]);
  // Read one scope's text (a whole build file, or one scoped
  // block) as the project at baseDir: every relative path, main
  // class and $projectDir in it means that project.
  const readScope = (scopeText, baseDir, scopeLabel) => {
    // This project's variable scope (batch 139): identifier-
    // shaped project properties seed the bare-name lookup,
    // ext assignments override them, def/val locals win.
    const scopeLayers = layersFor(baseDir);
    const vars = new Map();
    if (scopeLayers) {
      for (const [name, value] of scopeLayers.project) {
        if (/^[A-Za-z_]\w*$/.test(name)) vars.set(name, value);
      }
    }
    for (const [name, value] of extVars) vars.set(name, value);
    for (const [name, value] of localVars) vars.set(name, value);
    const resolveExpr = makeResolver(scopeLayers, vars);
    // Source-root collection runs before the entry readings
    // below so main-class resolution in this same scope
    // already sees the project's declared main roots
    // (batch 143 preference); ops still apply in script
    // order through their recorded indexes.
    // Source roots (batch 143): collect this project's
    // source-set java/kotlin srcDirs operations and its
    // JvmTestSuite declarations, in script order, into the
    // per-reading state; gradleProjectSourceRoots applies
    // them (assignment replaces, calls append) and discover()
    // unions the readings. Only java/kotlin directory sets
    // count — a resources set's srcDirs ship files, they do
    // not compile sources. Bare custom source sets are
    // recorded but stay unclassified (their role policy is a
    // later step); suites are test roots by construction.
    if (sourceState) {
      let st = sourceState.get(baseDir);
      if (!st) {
        st = { sets: new Map(), suites: new Map(), deps: new Map(), android: false, kmp: false, testFixtures: false, unreadable: false, taskPatterns: new Map(), allJavaTaskPatterns: [], testWired: new Set(), mainConsumed: new Set(), testConsumed: new Set() };
        sourceState.set(baseDir, st);
      }
      if (/\bkotlin\s*\(\s*['"]multiplatform['"]\s*\)|\bkotlin-multiplatform\b|org\.jetbrains\.kotlin\.multiplatform/.test(scopeText)) st.kmp = true;
      if (KOTLIN_SIGNAL_RE.test(scopeText)) st.kotlin = true;
      if (/\bcom\.android\.(?:application|library|test|dynamic-feature)\b|\bandroid\s*\{/.test(scopeText)) st.android = true;
      if (/\bjava-test-fixtures\b/.test(scopeText)) st.testFixtures = true;
      // sourceSets.create("tools") / register(...) declare a
      // set with the default src/<name>/java root (junit5's
      // documentation tools set); a config block on the call
      // is unread here, so it voids the proof instead.
      for (const cm of scopeText.matchAll(/\bsourceSets\s*\.\s*(?:create|register)\s*\(\s*['"]([\w-]+)['"]\s*\)/g)) {
        const tail = scopeText.slice(cm.index + cm[0].length, cm.index + cm[0].length + 8);
        if (/^\s*\{/.test(tail)) st.unreadable = true;
        else if (!st.sets.has(cm[1])) st.sets.set(cm[1], { java: [], kotlin: [], javaPatterns: [], kotlinPatterns: [] });
      }
      for (const cm of scopeText.matchAll(/\bval\s+(\w+)\s+by\s+(?:sourceSets\s*\.\s*)?creating\b/g)) {
        if (!st.sets.has(cm[1])) st.sets.set(cm[1], { java: [], kotlin: [], javaPatterns: [], kotlinPatterns: [] });
      }
      // Source-set patterns (batch 144): each language set
      // also carries its PatternFilterable include/exclude
      // operations, in script order beside the srcDirs
      // operations, so gradleProjectCompiledRoots can prove
      // which files a root actually compiles.
      const setOps = (name) => {
        if (!st.sets.has(name)) st.sets.set(name, { java: [], kotlin: [], javaPatterns: [], kotlinPatterns: [] });
        return st.sets.get(name);
      };
      const suiteOps = (name) => {
        if (!st.suites.has(name)) st.suites.set(name, { java: [], kotlin: [], javaPatterns: [], kotlinPatterns: [] });
        return st.suites.get(name);
      };
      const parseDirList = (exprText) => {
        let t = String(exprText || '').trim();
        const wrap = /^(?:listOf|setOf|arrayOf|files)\s*\(/.exec(t);
        if (wrap) {
          const open = t.indexOf('(');
          const close = matchingParen(t, open);
          if (close === t.length - 1) t = t.slice(open + 1, close);
        }
        const items = gradleArgList(t, vars, baseDir, rootDir, resolveExpr);
        return { dirs: items.filter((i) => i !== null), unreadable: items.some((i) => i === null) };
      };
      const pending = [];
      const PATTERN_KWS = new Set(['exclude', 'include', 'setExcludes', 'setIncludes', 'excludes', 'includes']);
      // Record one srcDirs/srcDir/setSrcDirs (or, batch 144,
      // include/exclude/setIncludes/setExcludes) statement
      // whose keyword ends at `afterKw` in `text`; the
      // statement shapes mirror the resources reader above.
      // Pattern statements land in `patternSink` as ordered
      // ops: exclude/include append, setExcludes/
      // setIncludes and `excludes =` replace. A closure or
      // spec argument is unreadable: an appended unreadable
      // pattern is dropped (fail-open), a replacing one
      // voids the compiled-roots proof.
      const recordSourceStatement = (text, kw, afterKw, sink, offset, patternSink) => {
        let i = afterKw;
        while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
        let mode = null;
        let expr = null;
        let end = afterKw;
        const isPattern = PATTERN_KWS.has(kw);
        if (isPattern && text[i] === '{') {
          const close = matchingBrace(text, i);
          if (close === -1) return end;
          if (patternSink) {
            pending.push({
              index: offset + afterKw, patternSink, pattern: true,
              kind: kw.startsWith('set') || kw === 'excludes' || kw === 'includes' ? 'set' : 'append',
              list: kw.toLowerCase().includes('exclude') ? 'excludes' : 'includes',
              patterns: [], unreadable: true,
            });
          }
          return close + 1;
        }
        if (text[i] === '(') {
          const close = matchingParen(text, i);
          if (close === -1) return end;
          expr = text.slice(i + 1, close);
          end = close + 1;
          mode = kw === 'setSrcDirs' ? 'set' : 'append';
        } else if ((text[i] === '=' && text[i + 1] !== '=') || (text[i] === '+' && text[i + 1] === '=')) {
          mode = text[i] === '+' ? 'append' : 'set';
          let j = i + (mode === 'append' ? 2 : 1);
          while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++;
          if (text[j] === '[') {
            const close = matchingBracket(text, j);
            if (close === -1) return end;
            expr = text.slice(j + 1, close);
            end = close + 1;
          } else {
            const callOpen = /^[A-Za-z_][\w.]*\s*\(/.exec(text.slice(j));
            if (callOpen) {
              const open = j + callOpen[0].length - 1;
              const close = matchingParen(text, open);
              if (close === -1) return end;
              expr = text.slice(j, close + 1);
              end = close + 1;
            } else {
              const lineEnd = text.indexOf('\n', j);
              expr = text.slice(j, lineEnd === -1 ? text.length : lineEnd);
              end = lineEnd === -1 ? text.length : lineEnd;
            }
          }
        } else if (text[i] === "'" || text[i] === '"') {
          const lineEnd = text.indexOf('\n', i);
          expr = text.slice(i, lineEnd === -1 ? text.length : lineEnd);
          end = lineEnd === -1 ? text.length : lineEnd;
          mode = 'append';
        } else {
          return end;
        }
        if (isPattern) {
          if (!patternSink) return end;
          const items = gradleArgList(expr, vars, baseDir, rootDir, resolveExpr);
          pending.push({
            index: offset + afterKw, patternSink, pattern: true,
            kind: mode === 'set' || kw === 'setExcludes' || kw === 'setIncludes' ? 'set' : 'append',
            list: kw.toLowerCase().includes('exclude') ? 'excludes' : 'includes',
            patterns: items.filter((p) => p !== null),
            unreadable: items.some((p) => p === null),
          });
          return end;
        }
        const { dirs, unreadable } = parseDirList(expr);
        pending.push({ index: offset + afterKw, sink, mode, dirs, unreadable });
        return end;
      };
      // Keyword scan over one language set's inner text.
      const readLangConfig = (text, sink, offset, patternSink) => {
        const kwRe = /\b(setSrcDirs|srcDirs|srcDir|setExcludes|setIncludes|excludes|includes|exclude|include)\b/g;
        let km;
        while ((km = kwRe.exec(text))) {
          kwRe.lastIndex = Math.max(kwRe.lastIndex, recordSourceStatement(text, km[1], kwRe.lastIndex, sink, offset, patternSink));
        }
      };
      // One source set's (or suite sources') configuration:
      // java {} / kotlin {} blocks and java./kotlin. dot
      // statements configure the language sets; a resources
      // block configures shipping, never compilation.
      const readSetConfig = (text, ops, offset) => {
        const langRe = /\b(java|kotlin)\s*\{/g;
        let lm;
        while ((lm = langRe.exec(text))) {
          const open = text.indexOf('{', lm.index);
          const close = matchingBrace(text, open);
          if (close === -1) continue;
          readLangConfig(text.slice(open + 1, close), ops[lm[1]], offset + open + 1, ops[`${lm[1]}Patterns`]);
          langRe.lastIndex = close + 1;
        }
        const dotRe = /\b(java|kotlin)\s*\.\s*(setSrcDirs|srcDirs|srcDir|setExcludes|setIncludes|excludes|includes|exclude|include)\b/g;
        while ((lm = dotRe.exec(text))) {
          dotRe.lastIndex = Math.max(dotRe.lastIndex, recordSourceStatement(text, lm[2], dotRe.lastIndex, ops[lm[1]], offset, ops[`${lm[1]}Patterns`]));
        }
      };
      // Top-level brace blocks of a fragment: [{ header,
      // inner, innerStart }], the header being the text
      // since the previous block (a set name, a named(...)
      // call, a val-by-getting delegate).
      const scanBlocks = (text) => {
        const blocks = [];
        let headerStart = 0;
        let i = 0;
        while (i < text.length) {
          if (text[i] === '{') {
            const close = matchingBrace(text, i);
            if (close === -1) break;
            blocks.push({ header: text.slice(headerStart, i), inner: text.slice(i + 1, close), innerStart: i + 1 });
            i = close + 1;
            headerStart = i;
          } else i++;
        }
        return blocks;
      };
      const blockName = (header) => {
        // named('main').configure { ... } configures the
        // named set (batch 144).
        let m = /(?:named|getByName|create)\s*(?:<[^>]*>)?\s*\(\s*(['"])([A-Za-z_]\w*)\1\s*\)\s*(?:\.\s*configure\s*)?$/.exec(header);
        if (m) return m[2];
        m = /\(\s*(['"])([A-Za-z_]\w*)\1\s*\)\s*$/.exec(header);
        if (m) return m[2];
        m = /\bval\s+([A-Za-z_]\w*)\s+by\s+(?:sourceSets\s*\.\s*)?(?:getting|creating)\s*$/.exec(header);
        if (m) return m[1];
        m = /([A-Za-z_]\w*)\s*$/.exec(header);
        return m ? m[1] : null;
      };
      // dependsOn edges inside one set's block: the Kotlin
      // multiplatform hierarchy declaration. Forms:
      // dependsOn(commonMain), dependsOn(a, b),
      // dependsOn(sourceSets["x"]), Groovy's bare
      // dependsOn commonMain. The role propagation lives in
      // gradleProjectSourceRoots.
      const recordDeps = (name, text) => {
        const depRe = /\bdependsOn\b/g;
        let dm;
        while ((dm = depRe.exec(text))) {
          let i = depRe.lastIndex;
          while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
          const names = [];
          if (text[i] === '(') {
            const close = matchingParen(text, i);
            if (close === -1) continue;
            for (const part of text.slice(i + 1, close).split(',')) {
              const pm = /^\s*(?:sourceSets\s*\[\s*(['"])([A-Za-z_]\w*)\1\s*\]|([A-Za-z_]\w*))/.exec(part);
              const dep = pm && (pm[2] || pm[3]);
              if (dep && dep !== 'sourceSets') names.push(dep);
            }
            depRe.lastIndex = close + 1;
          } else {
            const bm = /^([A-Za-z_]\w*)/.exec(text.slice(i));
            if (bm) names.push(bm[1]);
          }
          if (!names.length) continue;
          if (!st.deps.has(name)) st.deps.set(name, new Set());
          for (const dep of names) st.deps.get(name).add(dep);
        }
      };
      const readSourceSetsBlock = (inner, offset) => {
        for (const block of scanBlocks(inner)) {
          const name = blockName(block.header);
          if (!name || name === 'configureEach' || name === 'all' || name === 'withType') {
            // A bulk configuration the reader cannot apply
            // per set: if it touches roots or patterns, the
            // compiled-roots proof is void (batch 144).
            if (/\b(srcDirs|srcDir|setSrcDirs|exclude|include|setExcludes|setIncludes)\b/.test(block.inner)) st.unreadable = true;
            continue;
          }
          readSetConfig(block.inner, setOps(name), offset + block.innerStart);
          recordDeps(name, block.inner);
        }
      };
      // Bulk source-set configuration outside a sourceSets
      // block (sourceSets.configureEach { ... },
      // sourceSets.all { ... }): same void rule.
      const bulkRe = /\bsourceSets\s*\.\s*(?:configureEach|all)\b/g;
      let bulkMatch;
      while ((bulkMatch = bulkRe.exec(scopeText))) {
        const open = scopeText.indexOf('{', bulkMatch.index);
        if (open === -1) continue;
        const close = matchingBrace(scopeText, open);
        if (close === -1) continue;
        if (/\b(srcDirs|srcDir|setSrcDirs|exclude|include|setExcludes|setIncludes)\b/.test(scopeText.slice(open + 1, close))) st.unreadable = true;
        bulkRe.lastIndex = close + 1;
      }
      const ssRe = /\bsourceSets\s*\{/g;
      let sm;
      while ((sm = ssRe.exec(scopeText))) {
        const open = scopeText.indexOf('{', sm.index);
        const close = matchingBrace(scopeText, open);
        if (close === -1) continue;
        readSourceSetsBlock(scopeText.slice(open + 1, close), open + 1);
        ssRe.lastIndex = close + 1;
      }
      // Dot chains: sourceSets.test.java... (also
      // kotlin.sourceSets.jvmTest... — the \b before
      // sourceSets matches after the dot).
      const depChainRe = /\bsourceSets\s*\.\s*([A-Za-z_]\w*)\s*\.\s*dependsOn\b/g;
      while ((sm = depChainRe.exec(scopeText))) {
        let i = depChainRe.lastIndex;
        while (i < scopeText.length && (scopeText[i] === ' ' || scopeText[i] === '\t')) i++;
        let end = i;
        if (scopeText[i] === '(') {
          const close = matchingParen(scopeText, i);
          if (close === -1) continue;
          end = close + 1;
        } else {
          const lineEnd = scopeText.indexOf('\n', i);
          end = lineEnd === -1 ? scopeText.length : lineEnd;
        }
        recordDeps(sm[1], scopeText.slice(depChainRe.lastIndex - 'dependsOn'.length, end));
        depChainRe.lastIndex = end;
      }
      const chainRe = /\bsourceSets\s*\.\s*([A-Za-z_]\w*)\s*\.\s*(java|kotlin)\b/g;
      while ((sm = chainRe.exec(scopeText))) {
        const ops = setOps(sm[1]);
        let i = chainRe.lastIndex;
        while (i < scopeText.length && (scopeText[i] === ' ' || scopeText[i] === '\t')) i++;
        if (scopeText[i] === '{') {
          const close = matchingBrace(scopeText, i);
          if (close === -1) continue;
          readLangConfig(scopeText.slice(i + 1, close), ops[sm[2]], i + 1, ops[`${sm[2]}Patterns`]);
          chainRe.lastIndex = close + 1;
        } else if (scopeText[i] === '.') {
          const kw = /^\.\s*(setSrcDirs|srcDirs|srcDir|setExcludes|setIncludes|excludes|includes|exclude|include)\b/.exec(scopeText.slice(i));
          if (!kw) continue;
          chainRe.lastIndex = recordSourceStatement(scopeText, kw[1], i + kw[0].length, ops[sm[2]], 0, ops[`${sm[2]}Patterns`]);
        }
      }
      // JvmTestSuite suites: testing { suites { ... } } and
      // register/create dot forms. A suite's sources block
      // configures its source set; the suite named test
      // configures the test set itself.
      const readSuiteConfig = (text, name, offset) => {
        const ops = name === 'test' ? setOps('test') : suiteOps(name);
        const srcRe = /\bsources\s*\{/g;
        let rm;
        while ((rm = srcRe.exec(text))) {
          const open = text.indexOf('{', rm.index);
          const close = matchingBrace(text, open);
          if (close === -1) continue;
          readSetConfig(text.slice(open + 1, close), ops, offset + open + 1);
          srcRe.lastIndex = close + 1;
        }
        const dotRe = /\bsources\s*\.\s*(java|kotlin)\b/g;
        while ((rm = dotRe.exec(text))) {
          let i = dotRe.lastIndex;
          while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
          if (text[i] === '{') {
            const close = matchingBrace(text, i);
            if (close === -1) continue;
            readLangConfig(text.slice(i + 1, close), ops[rm[1]], offset + i + 1, ops[`${rm[1]}Patterns`]);
            dotRe.lastIndex = close + 1;
          } else if (text[i] === '.') {
            const kw = /^\.\s*(setSrcDirs|srcDirs|srcDir|setExcludes|setIncludes|excludes|includes|exclude|include)\b/.exec(text.slice(i));
            if (!kw) continue;
            dotRe.lastIndex = recordSourceStatement(text, kw[1], i + kw[0].length, ops[rm[1]], offset, ops[`${rm[1]}Patterns`]);
          }
        }
      };
      const suiteName = (header) => {
        let m = /([A-Za-z_]\w*)\s*\(\s*JvmTestSuite\s*\)\s*$/.exec(header);
        if (m) return m[1];
        m = /\bval\s+([A-Za-z_]\w*)\s+by\s+registering\s*\(\s*JvmTestSuite/.exec(header);
        if (m) return m[1];
        m = /(?:register|create)\s*<\s*JvmTestSuite\s*>\s*\(\s*(['"])([A-Za-z_]\w*)\1/.exec(header);
        if (m) return m[2];
        m = /(?:register|create)\s*\(\s*(['"])([A-Za-z_]\w*)\1\s*,\s*JvmTestSuite/.exec(header);
        if (m) return m[2];
        if (/\btest\s*$/.test(header)) return 'test';
        return null;
      };
      const testingRe = /\btesting\s*\{/g;
      while ((sm = testingRe.exec(scopeText))) {
        const open = scopeText.indexOf('{', sm.index);
        const close = matchingBrace(scopeText, open);
        if (close === -1) continue;
        const testingInner = scopeText.slice(open + 1, close);
        const suitesRe = /\bsuites\s*\{/g;
        let um;
        while ((um = suitesRe.exec(testingInner))) {
          const sOpen = testingInner.indexOf('{', um.index);
          const sClose = matchingBrace(testingInner, sOpen);
          if (sClose === -1) continue;
          for (const block of scanBlocks(testingInner.slice(sOpen + 1, sClose))) {
            const name = suiteName(block.header);
            if (!name) continue;
            readSuiteConfig(block.inner, name, open + 1 + sOpen + 1 + block.innerStart);
          }
          suitesRe.lastIndex = sClose + 1;
        }
        testingRe.lastIndex = close + 1;
      }
      const suiteDotRe = /(?:register|create)\s*<\s*JvmTestSuite\s*>\s*\(\s*(['"])([A-Za-z_]\w*)\1\s*\)\s*\{/g;
      while ((sm = suiteDotRe.exec(scopeText))) {
        const open = scopeText.indexOf('{', sm.index);
        const close = matchingBrace(scopeText, open);
        if (close === -1) continue;
        readSuiteConfig(scopeText.slice(open + 1, close), sm[2], open + 1);
        suiteDotRe.lastIndex = close + 1;
      }
      // testing.suites.register("archUnit", JvmTestSuite::class) { ... }
      const suiteArgRe = /(?:register|create)\s*\(\s*(['"])([\w-]+)\1\s*,\s*JvmTestSuite::class\s*\)/g;
      while ((sm = suiteArgRe.exec(scopeText))) {
        let i = suiteArgRe.lastIndex;
        while (i < scopeText.length && /\s/.test(scopeText[i])) i++;
        if (scopeText[i] === '{') {
          const close = matchingBrace(scopeText, i);
          if (close === -1) continue;
          readSuiteConfig(scopeText.slice(i + 1, close), sm[2], i + 1);
          suiteArgRe.lastIndex = close + 1;
        } else {
          suiteOps(sm[2]);
        }
      }
      // Compile-task patterns (batch 144): a JavaCompile
      // task's own include/exclude patterns filter its
      // source set's files at compile time, on top of the
      // set's patterns. compileJava / compileTestJava /
      // compile<Set>Java map to their sets; withType
      // <JavaCompile> applies to every Java compile.
      // KotlinCompile pattern support is not modelled —
      // its presence voids the proof instead.
      const taskPatternSink = (setName) => {
        if (!st.taskPatterns.has(setName)) st.taskPatterns.set(setName, []);
        return st.taskPatterns.get(setName);
      };
      const readTaskPatterns = (text, sink, offset) => {
        const kwRe = /\b(setExcludes|setIncludes|excludes|includes|exclude|include)\b/g;
        let km;
        while ((km = kwRe.exec(text))) {
          kwRe.lastIndex = Math.max(kwRe.lastIndex, recordSourceStatement(text, km[1], kwRe.lastIndex, null, offset, sink));
        }
      };
      const setNameForTask = (task) => {
        const m = /^compile(.*)Java$/.exec(task);
        if (!m) return null;
        if (!m[1]) return 'main';
        return m[1][0].toLowerCase() + m[1].slice(1);
      };
      const javaTaskRe = /\b(?:tasks\s*\.\s*)?(compile[A-Za-z]*Java)\s*\{/g;
      while ((sm = javaTaskRe.exec(scopeText))) {
        const setName = setNameForTask(sm[1]);
        if (!setName) continue;
        const open = scopeText.indexOf('{', sm.index);
        const close = matchingBrace(scopeText, open);
        if (close === -1) continue;
        readTaskPatterns(scopeText.slice(open + 1, close), taskPatternSink(setName), open + 1);
        javaTaskRe.lastIndex = close + 1;
      }
      const javaTaskNamedRe = /\btasks\s*\.\s*(?:named|register|create)\s*(?:<[^>]*>)?\s*\(\s*(['"])(compile[A-Za-z]*Java)\1\s*\)\s*\{/g;
      while ((sm = javaTaskNamedRe.exec(scopeText))) {
        const setName = setNameForTask(sm[2]);
        if (!setName) continue;
        const open = scopeText.indexOf('{', sm.index);
        const close = matchingBrace(scopeText, open);
        if (close === -1) continue;
        readTaskPatterns(scopeText.slice(open + 1, close), taskPatternSink(setName), open + 1);
        javaTaskNamedRe.lastIndex = close + 1;
      }
      const javaTaskDotRe = /\b(?:tasks\s*\.\s*)?(compile[A-Za-z]*Java)\s*\.\s*(setExcludes|setIncludes|excludes|includes|exclude|include)\b/g;
      while ((sm = javaTaskDotRe.exec(scopeText))) {
        const setName = setNameForTask(sm[1]);
        if (!setName) continue;
        javaTaskDotRe.lastIndex = Math.max(javaTaskDotRe.lastIndex,
          recordSourceStatement(scopeText, sm[2], javaTaskDotRe.lastIndex, null, 0, taskPatternSink(setName)));
      }
      const withTypeJavaRe = /\bwithType\s*(?:<\s*JavaCompile\s*>|\(\s*JavaCompile\s*\))\s*(?:\.\s*configureEach\s*)?\{/g;
      while ((sm = withTypeJavaRe.exec(scopeText))) {
        const open = scopeText.indexOf('{', sm.index);
        const close = matchingBrace(scopeText, open);
        if (close === -1) continue;
        readTaskPatterns(scopeText.slice(open + 1, close), st.allJavaTaskPatterns, open + 1);
        withTypeJavaRe.lastIndex = close + 1;
      }
      const kotlinTaskRe = /\b(?:tasks\s*\.\s*)?compile[A-Za-z]*Kotlin\s*\{|\bwithType\s*(?:<\s*KotlinCompile\s*>|\(\s*KotlinCompile\s*\))/g;
      while ((sm = kotlinTaskRe.exec(scopeText))) {
        const open = scopeText.indexOf('{', sm.index);
        if (open === -1) continue;
        const close = matchingBrace(scopeText, open);
        if (close === -1) continue;
        if (/\b(exclude|include|setExcludes|setIncludes)\b/.test(scopeText.slice(open + 1, close))) st.unreadable = true;
        kotlinTaskRe.lastIndex = close + 1;
      }
      // Top-level Kotlin delegate blocks (batch 145): a
      // `val checks by sourceSets.creating { ... }` (or
      // getting) outside a sourceSets block configures
      // the named set the same way a block inside does —
      // unread, its srcDirs never became compiled roots
      // and the set's files graded not-compiled.
      const valBlockRe = /\bval\s+([A-Za-z_]\w*)\s+by\s+(?:sourceSets\s*\.\s*)?(?:getting|creating)\s*\{/g;
      while ((sm = valBlockRe.exec(scopeText))) {
        const open = scopeText.indexOf('{', sm.index);
        const close = matchingBrace(scopeText, open);
        if (close === -1) continue;
        readSetConfig(scopeText.slice(open + 1, close), setOps(sm[1]), open + 1);
        recordDeps(sm[1], scopeText.slice(open + 1, close));
        valBlockRe.lastIndex = close + 1;
      }
      // Custom source-set roles (batch 145, step 3): a
      // Test task wired to a set (testClassesDirs or
      // classpath naming the set's output) runs that
      // set's classes, and a set whose output another
      // set's compile/runtime classpath consumes ships
      // with the consuming set. Set references come in
      // every spelling: sourceSets.<name>,
      // sourceSets["<name>"], getByName("<name>"), and a
      // val bound to one of those (val checks =
      // sourceSets["checks"], val checks by
      // sourceSets.getting). A Test task merely named
      // like a set wires nothing — only the output
      // reference counts.
      const setVarOf = new Map();
      for (const vm of scopeText.matchAll(/\b(?:val|var|def)\s+([A-Za-z_]\w*)\s*(?:by\s+(?:sourceSets\s*\.\s*)?(?:getting|creating)\b|=\s*sourceSets\s*(?:\.\s*([A-Za-z_]\w*)|\[\s*(['"])([A-Za-z_]\w*)\3\s*\]|(?:getByName|named)\s*\(\s*(['"])([A-Za-z_]\w*)\5\s*\)))/g)) {
        setVarOf.set(vm[1], vm[2] || vm[4] || vm[6] || vm[1]);
      }
      const setsReferencedIn = (text) => {
        const names = new Set();
        for (const rm of text.matchAll(/\bsourceSets\s*(?:\.\s*([A-Za-z_]\w*)|\[\s*(['"])([A-Za-z_]\w*)\2\s*\]|(?:getByName|named)\s*\(\s*(['"])([A-Za-z_]\w*)\4\s*\))/g)) {
          const name = rm[1] || rm[3] || rm[5];
          if (name && name !== 'configureEach' && name !== 'all') names.add(name);
        }
        for (const [v, name] of setVarOf) {
          if (new RegExp(`\\b${v}\\s*\\.\\s*(?:output|runtimeClasspath|compileClasspath)\\b`).test(text)) names.add(name);
        }
        return names;
      };
      const recordWiring = (blockText) => {
        for (const line of blockText.split('\n')) {
          if (!/\b(testClassesDirs|classpath)\b/.test(line)) continue;
          for (const name of setsReferencedIn(line)) st.testWired.add(name);
        }
      };
      const testTaskRes = [
        /\btasks\s*\.\s*(?:register|create|named)\s*(?:<\s*Test\s*>|\(\s*(['"])[^'"]*\1\s*,\s*Test\s*\)|<\s*Test\s*>\s*\(\s*(['"])[^'"]*\2\s*\))\s*(?:\.\s*configure\s*)?\{/g,
        /\btasks\s*\.\s*(?:register|create|named)\s*\(\s*(['"])[^'"]*\1\s*,\s*Test\s*\)\s*\{/g,
        /\btask\s+(?:[A-Za-z_]\w*\s*\(\s*type\s*:\s*Test\s*\)|\(\s*(['"])[^'"]*\1\s*,\s*type\s*:\s*Test\s*\))\s*\{/g,
        /\bval\s+[A-Za-z_]\w*\s+by\s+tasks\s*\.\s*(?:registering|getting)\s*(?:<\s*Test\s*>|\(\s*Test::class\s*\))\s*\{/g,
        /\btasks\s*\.\s*(?:named|getByName)\s*\(\s*(['"])test\1\s*\)\s*(?:\.\s*configure\s*)?\{/g,
        /\b(?:tasks\s*\.\s*)?test\s*\{/g,
        /\bwithType\s*(?:<\s*Test\s*>|\(\s*Test\s*\))\s*(?:\.\s*configureEach\s*)?\{/g,
      ];
      for (const re of testTaskRes) {
        while ((sm = re.exec(scopeText))) {
          const open = scopeText.indexOf('{', sm.index);
          const close = matchingBrace(scopeText, open);
          if (close === -1) continue;
          recordWiring(scopeText.slice(open + 1, close));
          re.lastIndex = close + 1;
        }
      }
      // Classpath consumption: `compileClasspath +=
      // sourceSets.checks.output` inside the test (or
      // main) set's block, and dependency declarations
      // on a set's output (testImplementation
      // sourceSets.checks.output) — the consumed set
      // ships with the consumer.
      const consumedFrom = (text, sink) => {
        for (const line of text.split('\n')) {
          if (!/\b(compileClasspath|runtimeClasspath)\b/.test(line)) continue;
          for (const name of setsReferencedIn(line)) sink.add(name);
        }
      };
      for (const sm2 of scopeText.matchAll(/\bsourceSets\s*\{/g)) {
        const open = scopeText.indexOf('{', sm2.index);
        const close = matchingBrace(scopeText, open);
        if (close === -1) continue;
        for (const block of scanBlocks(scopeText.slice(open + 1, close))) {
          const name = blockName(block.header);
          if (name === 'test') consumedFrom(block.inner, st.testConsumed);
          else if (name === 'main') consumedFrom(block.inner, st.mainConsumed);
        }
      }
      for (const dm of scopeText.matchAll(/\b(testImplementation|testCompileOnly|testRuntimeOnly|testCompile|implementation|api|compileOnly|runtimeOnly|compile)\b[^\n;]*?\bsourceSets\s*(?:\.\s*([A-Za-z_]\w*)|\[\s*(['"])([A-Za-z_]\w*)\3\s*\])/g)) {
        const name = dm[2] || dm[4];
        if (!name) continue;
        if (/^test/.test(dm[1])) st.testConsumed.add(name);
        else st.mainConsumed.add(name);
      }
      pending.sort((a, b) => a.index - b.index);
      for (const op of pending) {
        if (op.pattern) op.patternSink.push({ kind: op.kind, list: op.list, patterns: op.patterns, unreadable: op.unreadable });
        else op.sink.push({ mode: op.mode, dirs: op.dirs, unreadable: op.unreadable });
      }
    }
    const addCommand = (cmd, source) => {
      if (!cmd) return;
      const found = new Set();
      shellScriptEntries(dir, cmd.cwd, cmd.command, found);
      for (const file of found) out.push({ file, reason: `Gradle build command (${source}${scopeLabel})` });
    };
    const addMainClass = (fqcn, source) => {
      // Declared main roots win over the /src/main/ heuristic
      // (batch 143): the roots collected for this project so
      // far in this reading — a root declared later in the
      // same script narrows nothing yet, which only keeps the
      // heuristic's registration (fail-open).
      const roots = sourceState
        ? gradleProjectSourceRoots(sourceState.get(baseDir), baseDir)
        : null;
      for (const file of resolveJavaMainClass(baseDir, fqcn, codeFiles, roots && roots.main, roots && roots.custom)) {
        out.push({ file, reason: `Gradle main class (${source}${scopeLabel})`, mainClass: String(fqcn || '').trim() });
      }
    };
    const taskBlock = (openIdx) => {
      const end = matchingBrace(scopeText, openIdx);
      return end === -1 ? null : scopeText.slice(openIdx + 1, end);
    };
    const execSpans = [];
    const taskPatterns = [
      /\btasks\.(?:register|create|named)\s*<Exec>\s*\(\s*['"][^'"]*['"]\s*\)\s*\{/g,
      /\btasks\.(?:register|create|named)\s*\(\s*['"][^'"]*['"]\s*,\s*Exec\s*\)\s*\{/g,
      /\btask\s+[A-Za-z_]\w*\s*\(\s*type\s*:\s*Exec\s*\)\s*\{/g,
      /\btask\s*\(\s*['"][^'"]*['"]\s*,\s*type\s*:\s*Exec\s*\)\s*\{/g,
      /\btasks\.withType\s*(?:<Exec>|\(\s*Exec\s*\))\s*\{/g,
    ];
    for (const re of taskPatterns) {
      let m;
      while ((m = re.exec(scopeText))) {
        const open = scopeText.indexOf('{', m.index);
        const block = taskBlock(open);
        if (block === null) continue;
        execSpans.push([m.index, open + block.length]);
        addCommand(gradleExecCommand(block, vars, baseDir, rootDir, resolveExpr), 'Exec task');
      }
    }
    const execBlockRe = /\bexec\s*\{/g;
    let em;
    while ((em = execBlockRe.exec(scopeText))) {
      if (execSpans.some(([a, b]) => em.index >= a && em.index < b)) continue;
      const open = scopeText.indexOf('{', em.index);
      const block = taskBlock(open);
      if (block === null) continue;
      addCommand(gradleExecCommand(block, vars, baseDir, rootDir, resolveExpr), 'exec block');
    }
    const antExecRe = /\bant\.exec\s*\(/g;
    while ((em = antExecRe.exec(scopeText))) {
      const open = scopeText.indexOf('(', em.index);
      const close = matchingParen(scopeText, open);
      if (close === -1) continue;
      const attrs = scopeText.slice(open + 1, close);
      const exe = /executable\s*:\s*(['"])((?:\\.|[^\\])*?)\1/.exec(attrs);
      if (!exe) continue;
      const parts = [exe[2]];
      let cwd = baseDir;
      const dirAttr = /\bdir\s*:\s*(['"])((?:\\.|[^\\])*?)\1/.exec(attrs);
      if (dirAttr) cwd = path.resolve(baseDir, dirAttr[2]);
      let j = close + 1;
      while (j < scopeText.length && /\s/.test(scopeText[j])) j++;
      if (scopeText[j] === '{') {
        const block = taskBlock(j);
        if (block !== null) {
          const argRe = /\barg\s*\(\s*(?:value|line)\s*:\s*(['"])((?:\\.|[^\\])*?)\1/g;
          let am;
          while ((am = argRe.exec(block))) parts.push(am[2]);
        }
      }
      addCommand({ cwd, command: parts.map((a) => (/\s/.test(a) ? `'${a}'` : a)).join(' ') }, 'ant.exec');
    }
    const antJavaRe = /\bant\.java\s*\(\s*classname\s*:\s*(['"])([\w$.]+)\1/g;
    while ((em = antJavaRe.exec(scopeText))) addMainClass(em[2], 'ant.java');
    const nodePatterns = [
      /\btasks\.(?:register|create|named)\s*<NodeTask>\s*\(\s*['"][^'"]*['"]\s*\)\s*\{/g,
      /\btasks\.(?:register|create|named)\s*\(\s*['"][^'"]*['"]\s*,\s*NodeTask\s*\)\s*\{/g,
      /\btask\s+[A-Za-z_]\w*\s*\(\s*type\s*:\s*NodeTask\s*\)\s*\{/g,
    ];
    for (const re of nodePatterns) {
      let m;
      while ((m = re.exec(scopeText))) {
        const open = scopeText.indexOf('{', m.index);
        const block = taskBlock(open);
        if (block === null) continue;
        if (/\benabled\s*=\s*false\b/.test(block)) continue;
        const scriptM = /\bscript\s*(?:\.set\s*\(\s*)?(?:=\s*)?(?:project\.)?file\s*\(\s*(['"])((?:\\.|[^\\])*?)\1/.exec(block)
          || /\bscript\s*=\s*(['"])((?:\\.|[^\\])*?)\1/.exec(block);
        let v = null;
        if (scriptM) {
          v = scriptM[2] !== undefined ? scriptM[2] : scriptM[1];
        } else {
          // script = file(findProperty('node.script') ?: 'x.js')
          for (const call of gradleCallArgs(block, 'script')) {
            const resolved = resolveExpr(call.text.trim());
            if (resolved !== null) v = resolved;
          }
        }
        if (v === null) continue;
        const p = path.resolve(baseDir, vars.has(v) ? vars.get(v) : v);
        if (fs.existsSync(p) && fs.statSync(p).isFile()) {
          out.push({ file: p, reason: `Gradle build command (NodeTask script${scopeLabel})` });
        }
      }
    }
    // mainClass declarations (batch 139): the value is an
    // expression — a literal, a variable, findProperty with
    // a ?: fallback, providers.gradleProperty(...).set(...)
    // — resolved through the scope's property layers. The
    // legacy `main =` and jar-manifest Main-Class forms keep
    // their literal reading.
    const mainClassRe = /\b(?:mainClass|getMainClass\s*\(\s*\))/g;
    let mm;
    while ((mm = mainClassRe.exec(scopeText))) {
      let i = mainClassRe.lastIndex;
      while (i < scopeText.length && (scopeText[i] === ' ' || scopeText[i] === '\t')) i++;
      let expr = null;
      const setM = /^\.(?:set|convention)\s*\(/.exec(scopeText.slice(i));
      if (setM) {
        const open = i + setM[0].length - 1;
        const close = matchingParen(scopeText, open);
        if (close === -1) continue;
        expr = scopeText.slice(open + 1, close);
        mainClassRe.lastIndex = close + 1;
      } else if (scopeText[i] === '=' && scopeText[i + 1] !== '=') {
        const lineEnd = scopeText.indexOf('\n', i);
        expr = scopeText.slice(i + 1, lineEnd === -1 ? scopeText.length : lineEnd);
        mainClassRe.lastIndex = lineEnd === -1 ? scopeText.length : lineEnd;
      } else {
        continue;
      }
      const resolved = resolveExpr(expr);
      if (resolved && /^[\w$]+(\.[\w$]+)+$/.test(resolved.trim())) {
        addMainClass(resolved.trim(), 'build.gradle mainClass');
      }
    }
    const mainClassRes = [
      /\bmain\s*=\s*(['"])([\w$]+(?:\.[\w$]+)+)\1/g,
      // Every manifest launch attribute (batch 140), not only
      // Main-Class: a jar manifest Bundle-Activator or
      // Premain-Class names a class the framework starts.
      /(['"])(?:Main-Class|Premain-Class|Agent-Class|Launcher-Agent-Class|Bundle-Activator)\1\s*(?::|to|=)\s*(['"])([\w$.]+)\2/g,
    ];
    for (const re of mainClassRes) {
      let m;
      while ((m = re.exec(scopeText))) addMainClass(m[m.length - 1], 'build.gradle mainClass');
    }
    // GraalVM native plugin build arguments: a
    // -H:Preserve in graalvmNative binaries buildArgs is
    // the native-image command line the properties file
    // cannot carry. The main and all binaries (and a
    // custom-named binary) build the application image;
    // the test binary builds a test image and registers
    // nothing. Arguments keep textual order so a
    // -H:Preserve=none resets only earlier selections.
    {
      const collected = [];
      const collectBuildArgs = (block, offset) => {
        const re = /\bbuildArgs\s*(?:\.\s*(addAll|add)\s*\(|\+=)/g;
        let bm;
        while ((bm = re.exec(block))) {
          let exprs = [];
          if (bm[1]) {
            const open = re.lastIndex - 1;
            const close = matchingParen(block, open);
            if (close === -1) continue;
            exprs = splitTopLevel(block.slice(open + 1, close), ',');
            re.lastIndex = close + 1;
          } else {
            const lineEnd = block.indexOf('\n', re.lastIndex);
            exprs = [block.slice(re.lastIndex, lineEnd === -1 ? block.length : lineEnd)];
          }
          for (const expr of exprs) {
            for (const item of gradleArgList(expr, vars, baseDir, rootDir, resolveExpr)) {
              if (item) collected.push({ index: offset + bm.index, arg: item });
            }
          }
        }
      };
      const binaryBlocks = (binariesInner, offset) => {
        const headerRe = /\b(main|test|all)\s*\{|\b(?:named|create|register)\s*\(\s*(['"])([^'"]+)\2\s*\)\s*\{/g;
        let hm;
        while ((hm = headerRe.exec(binariesInner))) {
          const name = hm[1] || hm[3];
          const open = binariesInner.indexOf('{', hm.index);
          const close = matchingBrace(binariesInner, open);
          if (close === -1) continue;
          if (name !== 'test') {
            collectBuildArgs(binariesInner.slice(open + 1, close), offset + open + 1);
          }
          headerRe.lastIndex = close + 1;
        }
      };
      for (const gm of scopeText.matchAll(/\bgraalvmNative\s*\{/g)) {
        const open = scopeText.indexOf('{', gm.index);
        const close = matchingBrace(scopeText, open);
        if (close === -1) continue;
        const inner = scopeText.slice(open + 1, close);
        for (const bm2 of inner.matchAll(/\bbinaries\s*(?:\.\s*(main|test|all)\s*\{|\.\s*(?:named|create|register)\s*\(\s*(['"])([^'"]+)\2\s*\)\s*\{|\{)/g)) {
          const bOpen = inner.indexOf('{', bm2.index);
          const bClose = matchingBrace(inner, bOpen);
          if (bClose === -1) continue;
          const directName = bm2[1] || bm2[3] || null;
          if (directName === null) {
            binaryBlocks(inner.slice(bOpen + 1, bClose), open + 1 + bOpen + 1);
          } else if (directName !== 'test') {
            collectBuildArgs(inner.slice(bOpen + 1, bClose), open + 1 + bOpen + 1);
          }
        }
      }
      if (collected.length) {
        collected.sort((a, b) => a.index - b.index);
        const roots = sourceState
          ? gradleProjectSourceRoots(sourceState.get(baseDir), baseDir)
          : null;
        // An @argument file in buildArgs expands in
        // place, relative to the project directory,
        // bounded by the settings root.
        const expandedArgs = expandNativeImageArgFiles(
          collected.map((c) => c.arg),
          { baseDir, rootDir: rootDir || baseDir });
        out.push(...preserveEntries(
          baseDir,
          expandedArgs,
          codeFiles,
          roots && roots.main,
          `GraalVM native-image preserve registration (-H:Preserve in build.gradle graalvmNative buildArgs${scopeLabel})`,
        ));
        // The same buildArgs are the builder command
        // line, so a main class named there (bare,
        // --module, -H:Class) and the class-list options
        // register like a shipped native-image.properties
        // Args.
        for (const entry of nativeImageArgClasses(expandedArgs, true)) {
          for (const file of resolveJavaMainClass(baseDir, entry.name, codeFiles, roots && roots.main, roots && roots.custom)) {
            out.push({
              file,
              reason: `GraalVM native-image build registration (build.gradle graalvmNative buildArgs${scopeLabel})`,
              mainClass: entry.name,
              nativeImage: entry,
            });
          }
        }
      }
    }
    // Checked-in manifest files (batch 140): manifest.from
    // merges a manifest file into the jar manifest (the merged
    // file's entries win), so a Main-Class only that file names
    // is a launcher. Read `from` calls inside manifest blocks
    // and direct manifest.from(...) calls; paths resolve like
    // every other build-script path (literals, file(...),
    // variables, property expressions, $projectDir). A `from`
    // in a jar copy spec is not a manifest merge and registers
    // nothing here.
    const addManifestFile = (rawPath) => {
      const resolvedPath = path.resolve(baseDir, rawPath);
      if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) return;
      let mtext = '';
      try { mtext = fs.readFileSync(resolvedPath, 'utf8'); } catch (_) { return; }
      for (const { attr, fqcn } of manifestLaunchClasses(mtext)) {
        addMainClass(fqcn, `${path.basename(resolvedPath)} <${attr}> via build.gradle manifest.from`);
      }
      const scValue = serviceComponentHeaderValue(mtext).trim();
      if (scValue) {
        out.push({
          file: resolvedPath,
          osgiHeader: {
            moduleDir: baseDir, value: scValue,
            label: `${path.basename(resolvedPath)} via build.gradle manifest.from`,
            kind: 'manifest',
          },
        });
      }
    };
    const readManifestFromArgs = (argsText) => {
      for (const item of gradleArgList(argsText, vars, baseDir, rootDir, resolveExpr)) {
        if (item) addManifestFile(item);
      }
    };
    // A Service-Component manifest attribute names the DS
    // descriptors the jar manifest lists; the bnd
    // instruction form (bnd('Service-Component': ...)) can
    // also declare a component class directly.
    for (const m of scopeText.matchAll(/(['"])Service-Component\1\s*(?::|to|=)\s*(['"])((?:\\.|[^\\])*?)\2/g)) {
      const before = scopeText.slice(Math.max(0, m.index - 40), m.index);
      out.push({
        file: path.join(baseDir, 'build.gradle'),
        osgiHeader: {
          moduleDir: baseDir,
          value: m[3],
          label: /\bbnd\s*\(\s*$/.test(before)
            ? 'build.gradle bnd Service-Component instruction'
            : 'build.gradle manifest Service-Component attribute',
          kind: /\bbnd\s*\(\s*$/.test(before) ? 'instruction' : 'manifest',
        },
      });
    }
    // A Gradle bnd instruction opting into DS annotation
    // inheritance: bnd('-dsannotations-options': 'inherit')
    // or the Kotlin `"-dsannotations-options" to "inherit"`.
    for (const m of scopeText.matchAll(/(['"])-dsannotations-options\1\s*(?::|to|=)\s*(['"])((?:\\.|[^\\])*?)\2/g)) {
      if (dsAnnotationsInheritValue(m[3])) {
        out.push({ file: path.join(baseDir, 'build.gradle'), dsInheritDir: baseDir });
      }
    }
    const manifestBlockRe = /\bmanifest\s*\{/g;
    let mb;
    while ((mb = manifestBlockRe.exec(scopeText))) {
      const open = scopeText.indexOf('{', mb.index);
      const block = taskBlock(open);
      if (block === null) continue;
      for (const call of gradleCallArgs(block, 'from')) readManifestFromArgs(call.text);
    }
    const manifestFromRe = /\bmanifest\s*\.\s*from\s*\(/g;
    while ((mb = manifestFromRe.exec(scopeText))) {
      const open = scopeText.indexOf('(', mb.index);
      const close = matchingParen(scopeText, open);
      if (close === -1) continue;
      readManifestFromArgs(scopeText.slice(open + 1, close));
    }
    // The webapp surface (batch 147): the war plugin copies
    // webAppDirName / the war task's webAppDirectory
    // (default src/main/webapp) to the archive root, and
    // the war task's webXml file replaces the directory's
    // WEB-INF/web.xml as the deployment descriptor. The
    // default directory registers only when this scope
    // applies the war plugin (a java-only project's
    // src/main/webapp ships nothing); an explicit
    // webAppDirName / webAppDirectory / webXml assignment
    // is itself evidence the plugin is applied somewhere
    // the reader cannot see (a convention plugin), so the
    // custom surface registers regardless. An unreadable
    // assignment cannot prove the default unshipped — it
    // registers too (fail-open, batch 142). A directory
    // inside build/ names generated files.
    {
      const warApplied = /\bid\s*(?:\(\s*)?['"]war['"]|\bapply\s+plugin\s*:\s*['"]war['"]|\bapply\s*\(\s*plugin\s*=\s*['"]war['"]|\bplugins\s*\{[^}]*\bwar\b|\b(?:tasks\s*\.\s*)?war\s*\{/.test(scopeText);
      const assignedValues = (keyword) => {
        const values = [];
        let unreadable = false;
        const re = new RegExp(`\\b${keyword}\\b`, 'g');
        let am;
        while ((am = re.exec(scopeText))) {
          let i = re.lastIndex;
          while (i < scopeText.length && (scopeText[i] === ' ' || scopeText[i] === '\t')) i++;
          let expr = null;
          const setM = /^\.(?:set|convention)\s*\(/.exec(scopeText.slice(i));
          if (setM) {
            const open = i + setM[0].length - 1;
            const close = matchingParen(scopeText, open);
            if (close === -1) continue;
            expr = scopeText.slice(open + 1, close);
            re.lastIndex = close + 1;
          } else if (scopeText[i] === '=' && scopeText[i + 1] !== '=') {
            const lineEnd = scopeText.indexOf('\n', i);
            expr = scopeText.slice(i + 1, lineEnd === -1 ? scopeText.length : lineEnd);
            re.lastIndex = lineEnd === -1 ? scopeText.length : lineEnd;
          } else {
            continue;
          }
          // layout.projectDirectory.dir('web') and
          // layout.buildDirectory... name a path under the
          // project (or build) directory.
          const layoutM = /layout\s*\.\s*(projectDirectory|buildDirectory)\s*(?:\.\s*dir\s*\(([\s\S]*)\)\s*)?$/.exec(expr.trim());
          if (layoutM) {
            if (layoutM[1] === 'buildDirectory') { unreadable = true; continue; }
            expr = layoutM[2] !== undefined ? layoutM[2] : "'.'";
          }
          const resolved = resolveExpr(expr);
          if (resolved === null || resolved === '') unreadable = true;
          else values.push(resolved);
        }
        return { values, unreadable };
      };
      const dirAssign = assignedValues('webAppDirName');
      const directoryAssign = assignedValues('webAppDirectory');
      const webXmlAssign = assignedValues('webXml');
      const customDirs = [...dirAssign.values, ...directoryAssign.values];
      const webappDirs = customDirs.map((d) => path.resolve(baseDir, d));
      if ((warApplied && !customDirs.length)
        || dirAssign.unreadable || directoryAssign.unreadable) {
        webappDirs.push(path.join(baseDir, 'src', 'main', 'webapp'));
      }
      const webXmlFiles = webXmlAssign.values.map((f) => path.resolve(baseDir, f));
      if (webappDirs.length || webXmlFiles.length) {
        const roots = sourceState
          ? gradleProjectSourceRoots(sourceState.get(baseDir), baseDir)
          : null;
        const buildDir = path.join(baseDir, 'build');
        const surfaces = webappDirs.length ? webappDirs : [null];
        for (const webappDir of surfaces) {
          if (webappDir && (webappDir === buildDir || webappDir.startsWith(buildDir + path.sep))) continue;
          const relDir = webappDir ? toPosix(path.relative(baseDir, webappDir)) : '';
          const label = relDir || '.';
          out.push(...webappEntries({
            webappDir,
            webXmlFiles,
            label,
            webXmlLabel: 'build.gradle webXml',
            fileReason: `Gradle webapp (${label})${scopeLabel}`,
            codeFiles: codeFiles || [],
            allFileSet: null,
            substitute: null,
            resolveClass: (fqcn) => resolveJavaMainClass(baseDir, fqcn, codeFiles, roots && roots.main, roots && roots.custom),
            includes: [],
            excludes: [],
            excludeDirs: [buildDir],
            metadataCompleteDir: baseDir,
          }));
        }
      }
    }
    // Resource roots (batch 142): the main source set's
    // resources SourceDirectorySet decides which checked-in
    // files processResources ships — a META-INF/MANIFEST.MF
    // under a root becomes the archive manifest, a
    // META-INF/services file registers its providers, and a
    // code file under a root is shipped product surface.
    // srcDirs assignment (and setSrcDirs) replaces the
    // default src/main/resources; srcDir/srcDirs calls and
    // += append to it. include/exclude patterns filter every
    // root. The test and jvmTest sets' resources copy to
    // the test classpath (batch 148: their services files
    // name test providers); custom source sets register
    // nothing here. Operations collect
    // per project across every build file of one reading
    // (a subprojects block in the root script configures the
    // child before the child's own script runs — the
    // dispatch order the state accumulates in), and
    // registerGradleResources applies them after the
    // reading's files are read. Kotlin multiplatform
    // projects ship jvmMain resources from
    // src/jvmMain/resources (plus src/commonMain/resources,
    // which the JVM artifact also carries).
    if (resourceState) {
      let st = resourceState.get(baseDir);
      if (!st) {
        st = { mainOps: [], jvmOps: [], testOps: [], jvmTestOps: [], mainIncludes: [], mainExcludes: [], jvmIncludes: [], jvmExcludes: [], testIncludes: [], testExcludes: [], jvmTestIncludes: [], jvmTestExcludes: [], kmp: false };
        resourceState.set(baseDir, st);
      }
      if (/\bkotlin\s*\(\s*['"]multiplatform['"]\s*\)|\bkotlin-multiplatform\b|org\.jetbrains\.kotlin\.multiplatform/.test(scopeText)) st.kmp = true;
      const parseDirList = (exprText) => {
        let t = String(exprText || '').trim();
        const wrap = /^(?:listOf|setOf|arrayOf|files)\s*\(/.exec(t);
        if (wrap) {
          const open = t.indexOf('(');
          const close = matchingParen(t, open);
          if (close === t.length - 1) t = t.slice(open + 1, close);
        }
        const items = gradleArgList(t, vars, baseDir, rootDir, resolveExpr);
        return { dirs: items.filter((i) => i !== null), unreadable: items.some((i) => i === null) };
      };
      const pendingOps = [];
      // Record one srcDirs/srcDir/setSrcDirs/include/exclude
      // statement whose keyword ends at `afterKw` in `text`
      // (scopeText index = offset + afterKw). Returns the
      // index just past the statement.
      const recordStatement = (text, kw, afterKw, target, offset) => {
        let i = afterKw;
        while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
        let mode = null;
        let expr = null;
        let end = afterKw;
        if (text[i] === '(') {
          const close = matchingParen(text, i);
          if (close === -1) return end;
          expr = text.slice(i + 1, close);
          end = close + 1;
          mode = kw === 'setSrcDirs' ? 'set' : 'append';
        } else if ((text[i] === '=' && text[i + 1] !== '=') || (text[i] === '+' && text[i + 1] === '=')) {
          mode = text[i] === '+' ? 'append' : 'set';
          let j = i + (mode === 'append' ? 2 : 1);
          while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++;
          if (text[j] === '[') {
            const close = matchingBracket(text, j);
            if (close === -1) return end;
            expr = text.slice(j + 1, close);
            end = close + 1;
          } else {
            const callOpen = /^[A-Za-z_][\w.]*\s*\(/.exec(text.slice(j));
            if (callOpen) {
              const open = j + callOpen[0].length - 1;
              const close = matchingParen(text, open);
              if (close === -1) return end;
              expr = text.slice(j, close + 1);
              end = close + 1;
            } else {
              const lineEnd = text.indexOf('\n', j);
              expr = text.slice(j, lineEnd === -1 ? text.length : lineEnd);
              end = lineEnd === -1 ? text.length : lineEnd;
            }
          }
        } else if (text[i] === "'" || text[i] === '"') {
          // Paren-less Groovy call: srcDir 'conf'
          const lineEnd = text.indexOf('\n', i);
          expr = text.slice(i, lineEnd === -1 ? text.length : lineEnd);
          end = lineEnd === -1 ? text.length : lineEnd;
          mode = 'append';
        } else {
          return end;
        }
        if (kw === 'exclude' || kw === 'include') {
          const patterns = gradleArgList(expr, vars, baseDir, rootDir, resolveExpr)
            .filter((p) => p !== null);
          const sink = target === 'jvm'
            ? (kw === 'exclude' ? st.jvmExcludes : st.jvmIncludes)
            : target === 'test'
              ? (kw === 'exclude' ? st.testExcludes : st.testIncludes)
              : target === 'jvmTest'
                ? (kw === 'exclude' ? st.jvmTestExcludes : st.jvmTestIncludes)
                : (kw === 'exclude' ? st.mainExcludes : st.mainIncludes);
          sink.push(...patterns);
        } else {
          const { dirs, unreadable } = parseDirList(expr);
          pendingOps.push({ index: offset + afterKw, target, mode, dirs, unreadable });
        }
        return end;
      };
      // Keyword scan over a resources block's inner text.
      const readResourcesConfig = (text, target, offset) => {
        const kwRe = /\b(setSrcDirs|srcDirs|srcDir|exclude|include)\b/g;
        let km;
        while ((km = kwRe.exec(text))) {
          kwRe.lastIndex = Math.max(kwRe.lastIndex, recordStatement(text, km[1], kwRe.lastIndex, target, offset));
        }
      };
      // One source set's configuration text (a main/jvmMain
      // block inner): resources blocks and resources.xxx dot
      // statements configure the resources set; a java {}
      // block's own srcDirs/exclude configure sources, not
      // resources, and are never read here.
      const readSourceSetConfig = (text, target, offset) => {
        const resRe = /\bresources\s*\{/g;
        let rm;
        while ((rm = resRe.exec(text))) {
          const open = text.indexOf('{', rm.index);
          const close = matchingBrace(text, open);
          if (close === -1) continue;
          readResourcesConfig(text.slice(open + 1, close), target, offset + open + 1);
          resRe.lastIndex = close + 1;
        }
        const dotRe = /\bresources\s*\.\s*(setSrcDirs|srcDirs|srcDir|exclude|include)\b/g;
        while ((rm = dotRe.exec(text))) {
          dotRe.lastIndex = Math.max(dotRe.lastIndex, recordStatement(text, rm[1], dotRe.lastIndex, target, offset));
        }
      };
      const targetOf = (name) => (name === 'jvmMain' ? 'jvm' : name);
      const readSourceSetsBlock = (inner, offset) => {
        const blockRe = /\b(main|jvmMain|test|jvmTest)\s*\{/g;
        let bm;
        while ((bm = blockRe.exec(inner))) {
          const open = inner.indexOf('{', bm.index);
          const close = matchingBrace(inner, open);
          if (close === -1) continue;
          readSourceSetConfig(inner.slice(open + 1, close), targetOf(bm[1]), offset + open + 1);
          blockRe.lastIndex = close + 1;
        }
        const namedRe = /\b(?:named|getByName|create)\s*(?:<[^>]*>)?\s*\(\s*(['"])(main|jvmMain|test|jvmTest)\1\s*\)\s*\{/g;
        while ((bm = namedRe.exec(inner))) {
          const open = inner.indexOf('{', bm.index);
          const close = matchingBrace(inner, open);
          if (close === -1) continue;
          readSourceSetConfig(inner.slice(open + 1, close), targetOf(bm[2]), offset + open + 1);
          namedRe.lastIndex = close + 1;
        }
        const gettingRe = /\bval\s+(main|jvmMain|test|jvmTest)\s+by\s+getting\s*\{/g;
        while ((bm = gettingRe.exec(inner))) {
          const open = inner.indexOf('{', bm.index);
          const close = matchingBrace(inner, open);
          if (close === -1) continue;
          readSourceSetConfig(inner.slice(open + 1, close), targetOf(bm[1]), offset + open + 1);
          gettingRe.lastIndex = close + 1;
        }
      };
      const ssRe = /\bsourceSets\s*\{/g;
      let sm;
      while ((sm = ssRe.exec(scopeText))) {
        const open = scopeText.indexOf('{', sm.index);
        const close = matchingBrace(scopeText, open);
        if (close === -1) continue;
        readSourceSetsBlock(scopeText.slice(open + 1, close), open + 1);
        ssRe.lastIndex = close + 1;
      }
      // Dot chains: sourceSets.main.resources... (also
      // kotlin.sourceSets.jvmMain... — the \b before
      // sourceSets matches after the dot).
      const chainRe = /\bsourceSets\s*\.\s*(main|jvmMain|test|jvmTest)\s*\.\s*resources\b/g;
      while ((sm = chainRe.exec(scopeText))) {
        const target = targetOf(sm[1]);
        let i = chainRe.lastIndex;
        while (i < scopeText.length && (scopeText[i] === ' ' || scopeText[i] === '\t')) i++;
        if (scopeText[i] === '{') {
          const close = matchingBrace(scopeText, i);
          if (close === -1) continue;
          readResourcesConfig(scopeText.slice(i + 1, close), target, i + 1);
          chainRe.lastIndex = close + 1;
        } else if (scopeText[i] === '.') {
          const kw = /^\.\s*(setSrcDirs|srcDirs|srcDir|exclude|include)\b/.exec(scopeText.slice(i));
          if (!kw) continue;
          chainRe.lastIndex = recordStatement(scopeText, kw[1], i + kw[0].length, target, 0);
        }
      }
      pendingOps.sort((a, b) => a.index - b.index);
      for (const op of pendingOps) {
        (op.target === 'jvm' ? st.jvmOps
          : op.target === 'test' ? st.testOps
            : op.target === 'jvmTest' ? st.jvmTestOps
              : st.mainOps).push(op);
      }
    }
  };
  // Split a scope into its own text and the project-scoped blocks
  // it declares; read the scope's own text once per project it
  // applies to, then each block under its own project(s).
  const processScope = (scopeText, baseDirs, scopeLabel, depth) => {
    const blocks = [];
    const projectRe = /\bproject\s*\(\s*(['"])([^'"]+)\1\s*\)\s*\{/g;
    let m;
    while ((m = projectRe.exec(scopeText))) {
      if (m[2].includes('$')) continue;
      const open = scopeText.indexOf('{', m.index);
      const end = matchingBrace(scopeText, open);
      if (end === -1) continue;
      const pdir = projectDirFor(m[2]);
      if (!pdir) continue;
      blocks.push({ start: m.index, end: end + 1, inner: scopeText.slice(open + 1, end), baseDirs: [pdir], label: `, project '${m[2]}'` });
    }
    const bulkBlocks = [
      [/\bsubprojects\s*\{/g, () => subprojectDirs(), ', subprojects'],
      [/\ballprojects\s*\{/g, () => [settingsDir || dir, ...subprojectDirs()], ', allprojects'],
    ];
    for (const [re, dirsFn, label] of bulkBlocks) {
      while ((m = re.exec(scopeText))) {
        const open = scopeText.indexOf('{', m.index);
        const end = matchingBrace(scopeText, open);
        if (end === -1) continue;
        blocks.push({ start: m.index, end: end + 1, inner: scopeText.slice(open + 1, end), baseDirs: dirsFn(), label });
      }
    }
    blocks.sort((a, b) => a.start - b.start);
    const outer = [];
    let coveredUntil = -1;
    for (const b of blocks) {
      if (b.start < coveredUntil) continue; // nested: the recursion reads it
      outer.push(b);
      coveredUntil = b.end;
    }
    let masked = scopeText;
    if (outer.length) {
      const chars = masked.split('');
      for (const b of outer) {
        for (let i = b.start; i < b.end; i++) if (chars[i] !== '\n') chars[i] = ' ';
      }
      masked = chars.join('');
    }
    for (const baseDir of [...new Set(baseDirs)]) readScope(masked, baseDir, scopeLabel);
    if (depth < 4) {
      for (const b of outer) processScope(b.inner, b.baseDirs, b.label, depth + 1);
    }
  };
  processScope(src, [dir], '', 0);
  return out;
}

function buildPyWorkspacePackages(allFiles, manifestDirs, pyPackageDirs) {
  const index = new Map();
  const initDirs = [...new Set(
    (allFiles || []).filter((f) => path.basename(f) === '__init__.py').map((f) => path.dirname(f)),
  )].sort();
  for (const mdir of [...(manifestDirs || [])].sort()) {
    const roots = [mdir];
    for (const r of (pyPackageDirs && pyPackageDirs.get(mdir)) || []) roots.push(path.join(mdir, r));
    roots.push(path.join(mdir, 'src'));
    for (const rootDir of roots) {
      for (const pkgDir of initDirs) {
        if (path.dirname(pkgDir) !== rootDir) continue;
        const name = path.basename(pkgDir);
        if (!index.has(name)) index.set(name, pkgDir);
      }
    }
  }
  return index;
}

function discover(root, opts) {
  const absRoot = path.resolve(root);
  // Maven invocations the shell readers record during this run
  // (batch 136), applied after the file dispatch below.
  mavenInvocationCollector = [];
  // Gradle invocations likewise (batch 139).
  gradleInvocationCollector = [];
  // Bare native-image invocations likewise.
  nativeImageInvocationCollector = [];
  const includeFixtures = Boolean(opts && opts.includeFixtures);
  const respectGitignore = !(opts && opts.noGitignore);
  let allFiles = walk(absRoot, [], includeFixtures, respectGitignore, []);

  const excludeFiles = opts && Array.isArray(opts.excludeFiles) ? opts.excludeFiles : [];
  if (excludeFiles.length) {
    const excluded = new Set(excludeFiles.map((p) => path.resolve(absRoot, p)));
    allFiles = allFiles.filter((f) => !excluded.has(f));
  }
  // Config-supplied ignore patterns (path prefixes or regexes).
  const ignorePatterns = opts && Array.isArray(opts.ignorePatterns) ? opts.ignorePatterns : [];
  if (ignorePatterns.length) {
    const compiledIgnores = [];
    for (const pat of ignorePatterns) {
      try { compiledIgnores.push(new RegExp(pat)); } catch (_) {}
    }
    if (compiledIgnores.length) {
      allFiles = allFiles.filter((f) => {
        const rel = toPosix(path.relative(absRoot, f));
        return !compiledIgnores.some((re) => re.test(rel));
      });
    }
  }
  const codeFiles = allFiles.filter(isCodeFile);
  // Gradle Kotlin-DSL build scripts stay out of the text set too
  // (batch 126): they are build configuration read directly by the
  // Gradle entry readers, and their string contents (task names,
  // script paths) must not count as string references — a path a
  // build file names is registered as an entry by gradleEntries,
  // not kept alive by a string mention.
  const textFiles = allFiles.filter((f) => ALL_EXTS.has(path.extname(f).toLowerCase()) && !/\.gradle\.kts$/i.test(f));
  const pkgPath = path.join(absRoot, 'package.json');
  const pkg = fs.existsSync(pkgPath) ? readJson(pkgPath) : null;

  const jsManifests = new Map();
  const pyManifests = new Map();
  const manageDirs = new Set();
  // Config-declared Python package dirs (batch 67): manifest dir ->
  // [relative dirs] holding the importable packages (maturin
  // python-source, setuptools where / package-dir, hatch packages,
  // poetry packages ... from, setup.cfg package_dir). graph.js tries
  // each as an import root for that package only.
  const pyPackageDirs = new Map();
  // Entry files named by a manifest or a workflow, path -> reason.
  // The reason is carried so a workflow entry does not read as a
  // package.json entry in the finding evidence.
  const pkgEntries = new Map();
  // Main classes a build file registers (batch 138): file -> the
  // launcher class names the build names (outer and inner simple
  // names for an Outer$Inner main class). graph.js marks those
  // class definitions isMainClass, so the grader suppresses the
  // class finding of a pom/Gradle-registered launcher class the
  // way it already suppresses an entry-main holding class — a
  // JavaFX Application subclass has no main method, and entry
  // registration alone did not stop it reading as an uncalled
  // public class. Methods still grade normally.
  const mainClasses = new Map();
  // ServiceLoader providers named by a services file on a
  // test classpath (batch 148): file -> provider class
  // names. The test runner instantiates them by name, so
  // they are JVM cascade roots like test code — but they
  // ship nothing, so the file is no entry and the module
  // gains no entry-module signal.
  const testServiceClasses = new Map();
  // Modules whose effective deployment descriptor (or a
  // shipped web fragment) declares metadata-complete="true"
  // (batch 149): the container does not scan servlet
  // annotations there, so graph.js registers no annotated
  // component in these modules. Readers report it as a
  // marker on the entry list; it is never an entry itself.
  const metadataCompleteDirs = new Set();
  // Checked-in OSGi DS descriptors and Service-Component
  // headers, collected per module from every shipped
  // surface as markers (never entries themselves) and
  // matched after the CI invocation drain below: a
  // descriptor registers only when a header in its own
  // module names its shipped path.
  const osgiDescriptors = [];
  const osgiHeaders = [];
  // Modules whose build opts into DS annotation
  // inheritance (-dsannotations-options: inherit): graph.js
  // then reads superclass @Activate / @Reference members
  // of a registered component as framework-invoked.
  const dsInheritDirs = new Set();
  // Classes a shipped spring.factories names: file ->
  // class names. They register main-class-shaped like the
  // imports-file classes, and graph.js additionally marks
  // their non-private method parameters framework contract.
  const springFactoriesClassNames = new Map();
  // Classes a shipped native-image config names: file ->
  // class simple name -> the reflectively accessed members
  // the entry declares. They register main-class-shaped
  // like the factories classes, and graph.js additionally
  // marks the named members framework-invoked.
  const nativeImageClassMembers = new Map();
  const noteBuildEntry = (e, reason) => {
    if (e.metadataComplete) {
      metadataCompleteDirs.add(e.metadataComplete);
      return;
    }
    if (e.osgiDescriptor) { osgiDescriptors.push(e.osgiDescriptor); return; }
    if (e.osgiHeader) { osgiHeaders.push(e.osgiHeader); return; }
    if (e.dsInheritDir) { dsInheritDirs.add(e.dsInheritDir); return; }
    if (e.testServiceClass) {
      const simple = String(e.testServiceClass).split('.').pop() || '';
      if (!testServiceClasses.has(e.file)) testServiceClasses.set(e.file, new Set());
      for (const name of simple.split('$')) if (name) testServiceClasses.get(e.file).add(name);
      return;
    }
    if (!pkgEntries.has(e.file)) pkgEntries.set(e.file, reason || e.reason);
    if (e.factoriesClass) {
      const simple = String(e.factoriesClass).split('.').pop() || '';
      if (!springFactoriesClassNames.has(e.file)) springFactoriesClassNames.set(e.file, new Set());
      for (const name of simple.split('$')) if (name) springFactoriesClassNames.get(e.file).add(name);
    }
    if (e.nativeImage) {
      const simple = String(e.mainClass || e.nativeImage.name || '').split('.').pop() || '';
      if (!nativeImageClassMembers.has(e.file)) nativeImageClassMembers.set(e.file, new Map());
      const byClass = nativeImageClassMembers.get(e.file);
      for (const name of simple.split('$')) {
        if (!name) continue;
        if (!byClass.has(name)) byClass.set(name, { methods: new Set(), fields: new Set(), flags: new Set() });
        const slot = byClass.get(name);
        for (const m of e.nativeImage.methods || []) slot.methods.add(m);
        for (const f of e.nativeImage.fields || []) slot.fields.add(f);
        for (const f of e.nativeImage.flags || []) slot.flags.add(f);
      }
    }
    if (!e.mainClass) return;
    const simple = String(e.mainClass).split('.').pop() || '';
    if (!mainClasses.has(e.file)) mainClasses.set(e.file, new Set());
    for (const name of simple.split('$')) if (name) mainClasses.get(e.file).add(name);
  };
  // Next.js detection for the route-directory entry rule and the
  // next.json pack gate (batch 54 — same rule in both places: a
  // `next` entry in a package.json dependency block, or a
  // next.config.* file). Per package, not repo-wide (batch 55): a
  // directory is a Next.js app when its own package.json names
  // `next` or it holds a next.config.* file, and a file is a Next.js
  // route only when its NEAREST package is one — so a plain package
  // inside a Next.js monorepo is scanned as ordinary code. The
  // repo-wide hasNextDependency / hasNextConfig of batch 54 are gone:
  // nextDirs is the per-directory form of the same two signals.
  const nextDirs = new Set(); // dirs that are Next.js apps
  const routeDirs = new Set(); // dirs that are SvelteKit / Remix / Ember apps (batch 56)
  const remixDirs = new Set(); // dirs that are Remix apps (batch 59)
  const sveltekitDirs = new Set(); // dirs that are SvelteKit apps (batch 60)
  const emberDirs = new Set(); // dirs that are Ember apps / addons (batch 63)
  const emberAddonDirs = new Set(); // dirs that declare the ember-addon keyword (batch 65)
  const nuxtDirs = new Set(); // dirs that are Nuxt apps (batch 114)
  const gatsbyDirs = new Set(); // dirs that are Gatsby packages (batch 119)
  const gatsbyConfigByDir = new Map(); // gatsby dir -> its gatsby-config file
  const gatsbyDepsByDir = new Map(); // dir -> dependency names (the MDX-plugin signal)
  const kitDepDirs = new Set(); // dirs depending on @nuxt/kit (batch 117: module packages)
  // Config-directory entries (batch 79): { kind, dir (absolute),
  // recursive, nested, reason } — a config file names a directory
  // whose code files the framework loads by path (Netlify functions,
  // Cloudflare Pages functions, Drizzle schema files). `nested`
  // (batch 85, Netlify only) marks the directory-per-function shape:
  // a file directly under a first-level subdirectory is an entry
  // only when it is named `index` or after the subdirectory — a
  // helper inside the subdirectory, or a file two levels down, is
  // not a function. The file-entry rule below and the framework packs
  // (loadFrameworks configEntryDirs) read the same list, so a file
  // and its symbols never split.
  const configEntryDirs = [];
  // Config-file entries (batch 80): { kind, file (absolute),
  // reason } — a config file names a single file the framework
  // loads by path (Astro image-service entrypoint). Same shape as
  // configEntryDirs, but file-valued: the file-entry rule below and
  // the framework packs (loadFrameworks configEntryFiles) read the
  // same list, so a file and its symbols never split.
  const configEntryFiles = [];
  const terraformDirsSeen = new Set(); // batch 109: one read per Terraform directory
  // Netlify Server entry (batch 86): registered when a package
  // shows either Netlify signal — a netlify.toml, or the
  // @netlify/server dependency the docs tell you to install for
  // its types (a server project need not carry a netlify.toml;
  // Knip's plugin enablers are the same two signals). Deduped:
  // a package with both signals registers the file once. The
  // frameworks/netlify-server.json pack carries the same two
  // signals in its requires, so file and symbols never split.
  // Registration is deferred until after the walk (batch 88): the
  // entry file's own config.includedFiles replaces the toml
  // [server] list, and either signal (netlify.toml, @netlify/server
  // dependency) may be seen first, so neither list can be settled
  // while the walk is still running.
  const netlifyServerTriggers = new Map(); // dir -> trigger
  const registerNetlifyServer = (dir, trigger) => {
    if (!netlifyServerTriggers.has(dir)) netlifyServerTriggers.set(dir, trigger);
  };
  // Angular workspace entries (batch 118): register one reader
  // result's files and directories under the 'angular' kind,
  // deduped — a file named by two targets (a build and a test
  // polyfills, say) registers once. The frameworks/angular.json
  // pack receives the same list as computed entry patterns, so a
  // file and its symbols never split.
  const registerAngularEntries = (result) => {
    for (const e of result.files) {
      if (!configEntryFiles.some((x) => x.file === e.file)) {
        configEntryFiles.push({ kind: 'angular', file: e.file, reason: e.reason });
      }
    }
    for (const e of result.dirs) {
      if (!configEntryDirs.some((x) => x.kind === 'angular' && x.dir === e.dir)) {
        configEntryDirs.push({ kind: 'angular', dir: e.dir, recursive: true, reason: e.reason });
      }
    }
  };
  const netlifyTomlIncluded = []; // { dir, groups } per netlify.toml
  const netlifyFunctionDirs = []; // { dir, fnsDir } per netlify.toml (batch 89)
  // Subpath-import targets (package.json `imports`), target -> Set<'#name'>.
  // Entry status is decided in graph.js, once the parsed imports are known.
  const subpathEntries = new Map();
  // Raw package.json `imports` maps, one entry per manifest:
  // { dir, imports }. graph.js resolves `#` specifiers through the
  // nearest manifest's map (exact keys, wildcard patterns, conditional
  // objects) — the raw map is needed, not just the entry targets.
  const subpathImports = [];
  // Dockerfiles an Earthfile `FROM DOCKERFILE` names with a build
  // context other than their own directory (batch 104): their
  // COPY sources resolve from that context, so the standalone
  // reading (context = own directory) must not also register —
  // it kept a same-named file that is never copied. A reference
  // whose context IS the Dockerfile's directory keeps the
  // standalone reading.
  const earthDockerfileContexts = new Map(); // dockerfile -> Set<context>
  for (const f of allFiles) {
    if (path.basename(f) !== 'Earthfile') continue;
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
    for (const ref of earthfileDockerfileRefs(path.dirname(f), text)) {
      if (!earthDockerfileContexts.has(ref.dockerfile)) {
        earthDockerfileContexts.set(ref.dockerfile, new Set());
      }
      earthDockerfileContexts.get(ref.dockerfile).add(ref.context);
    }
  }
  // Gradle multi-project builds (batch 124): each settings.gradle
  // (.kts) declares one build's subprojects. A build file belongs
  // to the nearest settings file at or above its directory (an
  // included build carries its own settings), and gradleEntries
  // resolves its project-scoped blocks against that build's map.
  // Build files Gradle loads under a custom buildFileName are not
  // named build.gradle, so the walk below never reads them — they
  // are read here, with their project's directory as the base.
  const gradleBuilds = new Map(); // settingsDir -> { settingsDir, projects, rootBuildFileName }
  for (const f of allFiles) {
    const base = path.basename(f);
    if (base !== 'settings.gradle' && base !== 'settings.gradle.kts') continue;
    const sdir = path.dirname(f);
    if (gradleBuilds.has(sdir)) continue;
    gradleBuilds.set(sdir, { settingsDir: sdir, ...gradleSettingsProjects(sdir, readText(f)) });
  }
  const gradleBuildFor = (fileDir) => {
    let cur = fileDir;
    for (;;) {
      if (gradleBuilds.has(cur)) return gradleBuilds.get(cur);
      if (cur === absRoot) return null;
      const parent = path.dirname(cur);
      if (parent === cur) return null;
      cur = parent;
    }
  };
  const gradleAllFileSet = new Set(allFiles);
  // Per-reading Gradle resource-root state (batch 142): the
  // bare reading accumulates here from the first build file
  // read; registerGradleResources applies it after dispatch.
  const bareGradleResourceState = new Map();
  // Per-reading Gradle source-root state (batch 143), the
  // source twin of the resource state above; Maven roots
  // collect into mavenSourceSink from every mavenEntries
  // reading (bare, .mvn modes, CI invocations).
  const bareGradleSourceState = new Map();
  const gradleSourceStateList = [bareGradleSourceState];
  const mavenSourceSink = new Map();
  // The property layers a Gradle project builds under (batch
  // 139): its gradle.properties chain from the build root,
  // with forProject resolving scoped blocks per project.
  const gradleLayersFor = (rootDir, projectDir) => {
    const layers = gradlePropertyLayersFor(rootDir, projectDir, gradleAllFileSet);
    layers.forProject = (baseDir) => gradlePropertyLayersFor(rootDir, baseDir, gradleAllFileSet);
    return layers;
  };
  // The build file Gradle loads for one project by default
  // (batch 139): the settings buildFileName when set, else
  // build.gradle, then build.gradle.kts, then <project
  // name>.gradle(.kts) — the root project's name from
  // rootProject.name or its directory, a subproject's from
  // its project path. Returns the absolute file or null.
  const gradleBuildFileIn = (projectDir, build, isRoot, projectKey) => {
    if (isRoot && build && build.rootBuildFileName) {
      const named = path.resolve(projectDir, build.rootBuildFileName);
      return gradleAllFileSet.has(named) ? named : null;
    }
    if (!isRoot && build && projectKey && build.projects.has(projectKey)) {
      const buildFileName = build.projects.get(projectKey).buildFileName;
      if (buildFileName) {
        const named = path.resolve(projectDir, buildFileName);
        return gradleAllFileSet.has(named) ? named : null;
      }
    }
    for (const name of ['build.gradle', 'build.gradle.kts']) {
      const candidate = path.join(projectDir, name);
      if (gradleAllFileSet.has(candidate)) return candidate;
    }
    const projectName = isRoot
      ? ((build && build.rootProjectName) || path.basename(projectDir))
      : ((projectKey ? projectKey.split(':').filter(Boolean).pop() : null) || path.basename(projectDir));
    for (const name of [`${projectName}.gradle`, `${projectName}.gradle.kts`]) {
      const candidate = path.join(projectDir, name);
      if (gradleAllFileSet.has(candidate)) return candidate;
    }
    return null;
  };
  if (gradleBuilds.size) {
    for (const build of gradleBuilds.values()) {
      const custom = [];
      if (build.rootBuildFileName) custom.push({ dir: build.settingsDir, name: build.rootBuildFileName });
      else {
        // No buildFileName: a root build file under the
        // <project name>.gradle default (batch 139) is not
        // named build.gradle, so the walk never reads it.
        const named = gradleBuildFileIn(build.settingsDir, build, true, null);
        if (named && path.basename(named) !== 'build.gradle' && path.basename(named) !== 'build.gradle.kts') {
          custom.push({ dir: build.settingsDir, name: path.basename(named) });
        }
      }
      for (const [key, p] of build.projects) {
        if (p.buildFileName) custom.push({ dir: p.dir, name: p.buildFileName });
        else {
          const named = gradleBuildFileIn(p.dir, build, false, key);
          if (named && path.basename(named) !== 'build.gradle' && path.basename(named) !== 'build.gradle.kts') {
            custom.push({ dir: p.dir, name: path.basename(named) });
          }
        }
      }
      for (const c of custom) {
        const base = path.basename(c.name);
        if (base === 'build.gradle' || base === 'build.gradle.kts') continue;
        const file = path.resolve(c.dir, c.name);
        if (!gradleAllFileSet.has(file)) continue;
        for (const e of gradleEntries(c.dir, readText(file), codeFiles, absRoot, build, gradleLayersFor(build.settingsDir, c.dir), bareGradleResourceState, bareGradleSourceState)) noteBuildEntry(e);
      }
    }
  }
  // Maven .mvn directories (batch 125): each .mvn directory is
  // one invocation mode's configuration — Maven finds the
  // project base directory by walking up from the working
  // directory to a .mvn directory, so a pom can be built under
  // its own directory's .mvn (standalone) or an ancestor's
  // (reactor build from the root). Both modes are real, so a
  // pom's entries are the union over every .mvn at or above its
  // directory, each mode applying its own property layers
  // (maven.config -D > settings > pom > jvm.config -D). A -f in
  // a mode's maven.config names an alternate POM that mode
  // builds; the source wrapper's MavenWrapperDownloader.java is
  // compiled and run by mvnw and registers as an entry. See
  // parseMavenConfig / mavenSettingsProperties.
  const mavenModes = []; // { dir, layers: { user, settings, system }, file }
  const mavenAltPomModes = new Map(); // abs pom file -> mode[]
  // Maven parent resolution (batch 135): a pom's parent chain
  // inside the scan. The relativePath (a pom file or a directory
  // holding pom.xml; default ../pom.xml) is used only when its
  // coordinates match the <parent> element; otherwise a pom in
  // the same checkout whose effective coordinates match stands
  // in for the repository copy a reactor build resolves (the
  // nearest ancestor directory wins). An empty relativePath
  // skips the file system, so only the coordinate match
  // applies. A parent outside the scan root is unreadable and
  // contributes nothing. Chains are cycle-safe.
  const mavenPomXmlCache = new Map();
  const mavenPomXml = (file) => {
    if (!mavenPomXmlCache.has(file)) mavenPomXmlCache.set(file, stripPomXml(readText(file)));
    return mavenPomXmlCache.get(file);
  };
  const mavenPomFiles = allFiles.filter((f) => path.basename(f) === 'pom.xml');
  const mavenAllFileSet = new Set(allFiles);
  const mavenGavCache = new Map();
  const mavenEffectiveGav = (file, seen) => {
    if (mavenGavCache.has(file)) return mavenGavCache.get(file);
    const coords = mavenPomCoordinates(mavenPomXml(file));
    if ((!coords.groupId || !coords.version) && !seen.has(file)) {
      const parentFile = mavenResolveParentFile(file, new Set([...seen, file]));
      if (parentFile) {
        const parentGav = mavenEffectiveGav(parentFile, new Set([...seen, file]));
        if (!coords.groupId) coords.groupId = parentGav.groupId;
        if (!coords.version) coords.version = parentGav.version;
      }
    }
    mavenGavCache.set(file, coords);
    return coords;
  };
  const mavenGavMatches = (file, ref, seen) => {
    if (!ref.artifactId) return true;
    const gav = mavenEffectiveGav(file, seen);
    if (gav.artifactId !== ref.artifactId) return false;
    if (ref.groupId && gav.groupId !== ref.groupId) return false;
    if (ref.version && !ref.version.includes('${') && gav.version !== ref.version) return false;
    return true;
  };
  const mavenResolveParentFile = (file, seen) => {
    const ref = mavenParentRef(mavenPomXml(file));
    if (!ref) return null;
    const dir = path.dirname(file);
    if (ref.relativePath) {
      const cand = path.resolve(dir, ref.relativePath);
      let candFile = null;
      if (mavenAllFileSet.has(cand)) candFile = cand;
      else if (mavenAllFileSet.has(path.join(cand, 'pom.xml'))) candFile = path.join(cand, 'pom.xml');
      if (candFile && candFile !== file && !seen.has(candFile) && mavenGavMatches(candFile, ref, seen)) {
        return candFile;
      }
    }
    if (!ref.artifactId) return null;
    let best = null;
    let bestRank = null;
    for (const cand of mavenPomFiles) {
      if (cand === file || seen.has(cand)) continue;
      if (!mavenGavMatches(cand, ref, seen)) continue;
      const candDir = path.dirname(cand);
      const isAncestor = dir === candDir || dir.startsWith(candDir + path.sep);
      const common = (() => {
        const a = dir.split(path.sep);
        const b = candDir.split(path.sep);
        let n = 0;
        while (n < a.length && n < b.length && a[n] === b[n]) n++;
        return n;
      })();
      const rank = [isAncestor ? 0 : 1, -common, cand.length];
      if (!bestRank || rank[0] < bestRank[0]
        || (rank[0] === bestRank[0] && (rank[1] < bestRank[1]
          || (rank[1] === bestRank[1] && rank[2] < bestRank[2])))) {
        best = cand;
        bestRank = rank;
      }
    }
    return best;
  };
  const mavenAncestorsCache = new Map();
  const mavenAncestors = (file) => {
    if (mavenAncestorsCache.has(file)) return mavenAncestorsCache.get(file);
    const chain = [];
    const seen = new Set([file]);
    let cur = file;
    for (let depth = 0; depth < 10; depth++) {
      const parentFile = mavenResolveParentFile(cur, seen);
      if (!parentFile || seen.has(parentFile)) break;
      chain.push({ dir: path.dirname(parentFile), text: readText(parentFile) });
      seen.add(parentFile);
      cur = parentFile;
    }
    mavenAncestorsCache.set(file, chain);
    return chain;
  };
  // Main-class resolution scope (batch 135): a module's own
  // tree — code files whose nearest pom directory is this
  // module's. Without it, a parent pom's mainClass resolves by
  // suffix into child modules' sources and registers a child's
  // same-named class the child's own effective model replaced.
  const mavenModuleFilesCache = new Map();
  const mavenModuleFiles = (pomFile) => {
    const pomDir = path.dirname(pomFile);
    if (mavenModuleFilesCache.has(pomDir)) return mavenModuleFilesCache.get(pomDir);
    const pomDirs = new Set(mavenPomFiles.map((f) => path.dirname(f)));
    for (const f of mavenAltPomModes.keys()) pomDirs.add(path.dirname(f));
    const scoped = codeFiles.filter((f) => {
      let d = path.dirname(f);
      while (d !== absRoot && d.startsWith(absRoot)) {
        if (pomDirs.has(d)) return d === pomDir;
        const parent = path.dirname(d);
        if (parent === d) break;
        d = parent;
      }
      return pomDirs.has(absRoot) ? absRoot === pomDir : false;
    });
    const result = scoped.length ? scoped : codeFiles;
    mavenModuleFilesCache.set(pomDir, result);
    return result;
  };
  // JVM module directories (batches 140/142): every directory
  // holding a pom.xml, a Gradle build file or a build.xml —
  // the module a manifest or a resource root belongs to.
  // Manifest classes resolve inside their own module, so one
  // module's manifest never keeps a sibling module's
  // same-named class.
  const jvmModuleDirs = new Set();
  const mavenModuleDirs = new Set();
  const gradleProjectDirs = new Set();
  for (const f of allFiles) {
    const base = path.basename(f);
    const dir = path.dirname(f);
    if (base === 'pom.xml') {
      jvmModuleDirs.add(dir);
      mavenModuleDirs.add(dir);
    } else if (base === 'build.gradle' || base === 'build.gradle.kts') {
      jvmModuleDirs.add(dir);
      gradleProjectDirs.add(dir);
    } else if (base === 'build.xml') {
      jvmModuleDirs.add(dir);
    } else if (base === `${path.basename(dir)}.gradle` || base === `${path.basename(dir)}.gradle.kts`) {
      gradleProjectDirs.add(dir);
    }
  }
  for (const build of gradleBuilds.values()) {
    gradleProjectDirs.add(build.settingsDir);
    for (const p of build.projects.values()) {
      if (p.dir === absRoot || p.dir.startsWith(absRoot + path.sep)) gradleProjectDirs.add(p.dir);
    }
  }
  const nearestJvmModuleDir = (file) => {
    let dir = path.dirname(file);
    for (;;) {
      if (jvmModuleDirs.has(dir)) return dir;
      if (dir === absRoot || path.dirname(dir) === dir) return null;
      dir = path.dirname(dir);
    }
  };
  // Gradle resource roots (batch 142): gradleEntries collects
  // each project's sourceSets resources operations into a
  // per-reading state (the bare reading here, one state per
  // CI invocation reading later); this applies them — a
  // srcDirs assignment replaces the default root, appends
  // add to it, an unreadable assignment fails open to the
  // default — and registers what the roots ship: the
  // archive manifest's launcher classes, ServiceLoader
  // providers, and non-JVM code files (the Maven resources
  // rule in mavenEntries). Gradle's pattern matching treats
  // a pattern without a slash as a file-name pattern at any
  // depth; a pattern with a slash matches the relative path.
  const gradlePatternMatch = (pattern, rel) => {
    const p = pattern.replace(/^\//, '');
    if (!p.includes('/')) {
      const base = rel.split('/').pop();
      return netlifyGlobMatch(p, base);
    }
    return netlifyGlobMatch(p, rel);
  };
  const registerGradleResources = (state, suffix, sourceState) => {
    const projectDirs = new Set([...gradleProjectDirs, ...state.keys()]);
    for (const projectDir of projectDirs) {
      const st = state.get(projectDir) || { mainOps: [], jvmOps: [], testOps: [], jvmTestOps: [], mainIncludes: [], mainExcludes: [], jvmIncludes: [], jvmExcludes: [], testIncludes: [], testExcludes: [], jvmTestIncludes: [], jvmTestExcludes: [], kmp: false };
      const scoped = codeFiles.filter((cf) => (nearestJvmModuleDir(cf) || absRoot) === projectDir);
      const applyOps = (defaults, ops) => {
        let roots = defaults.map((d) => path.resolve(projectDir, d));
        for (const op of ops) {
          const dirs = op.dirs.map((d) => path.resolve(projectDir, d));
          if (op.mode === 'set') {
            roots = dirs;
            // An unreadable assignment cannot prove the
            // default root unshipped — it ships too.
            if (op.unreadable) roots.push(...defaults.map((d) => path.resolve(projectDir, d)));
          } else {
            roots.push(...dirs);
          }
        }
        return [...new Set(roots)];
      };
      const registerRoots = (roots, includes, excludes) => {
        const ships = (rel) => {
          if (includes.length && !includes.some((p) => gradlePatternMatch(p, rel))) return false;
          if (excludes.some((p) => gradlePatternMatch(p, rel))) return false;
          return true;
        };
        for (const root of roots) {
          const relDir = toPosix(path.relative(projectDir, root));
          const label = relDir === 'src/main/resources' ? 'src/main/resources' : `resources ${relDir || '.'}`;
          const manifestFile = path.join(root, 'META-INF', 'MANIFEST.MF');
          if (ships('META-INF/MANIFEST.MF') && gradleAllFileSet.has(manifestFile)) {
            const mtext = readText(manifestFile);
            for (const { attr, fqcn } of manifestLaunchClasses(mtext)) {
              const resolved = fqcn.trim();
              const mainRoots = sourceState
                ? gradleProjectSourceRoots(sourceState.get(projectDir), projectDir).main
                : undefined;
              for (const file of resolveJavaMainClass(projectDir, resolved, scoped, mainRoots)) {
                noteBuildEntry({ file, reason: `MANIFEST.MF (${label}) <${attr}>${suffix}`, mainClass: resolved });
              }
            }
            const scValue = serviceComponentHeaderValue(mtext).trim();
            if (scValue) {
              noteBuildEntry({
                file: manifestFile,
                osgiHeader: { moduleDir: projectDir, value: scValue, label: `MANIFEST.MF (${label})`, kind: 'manifest' },
              });
            }
          }
          const prefix = `${root}${path.sep}`;
          for (const f of allFiles) {
            if (!f.startsWith(prefix)) continue;
            const rel = toPosix(path.relative(root, f));
            // A shipped META-INF/web-fragment.xml (batch
            // 149) registers its classes like a web.xml;
            // its metadata-complete gates annotation
            // scanning for the project.
            if (rel === 'META-INF/web-fragment.xml' && ships(rel)) {
              const ftext = readText(f);
              if (webXmlMetadataComplete(ftext)) metadataCompleteDirs.add(projectDir);
              const mainRoots = sourceState
                ? gradleProjectSourceRoots(sourceState.get(projectDir), projectDir).main
                : undefined;
              for (const { tag, fqcn } of webXmlClasses(ftext)) {
                const resolved = fqcn.trim();
                for (const file of resolveJavaMainClass(projectDir, resolved, scoped, mainRoots)) {
                  noteBuildEntry({ file, reason: `web-fragment.xml (<${tag}> in ${label})${suffix}`, mainClass: resolved });
                }
              }
              continue;
            }
            // A shipped Spring imports file registers the
            // classes it names.
            const importsAnnotation = springImportsAnnotation(rel);
            if (importsAnnotation && ships(rel)) {
              const mainRoots = sourceState
                ? gradleProjectSourceRoots(sourceState.get(projectDir), projectDir).main
                : undefined;
              for (const name of springImportsClasses(readText(f))) {
                for (const file of resolveJavaMainClass(projectDir, name, scoped, mainRoots)) {
                  noteBuildEntry({ file, reason: `${springImportsReasonHead(importsAnnotation)} in ${label})${suffix}`, mainClass: name });
                }
              }
              continue;
            }
            // A shipped replacements file registers its
            // replacement class the same way.
            if (rel === SPRING_AUTOCONFIG_REPLACEMENTS && ships(rel)) {
              const mainRoots = sourceState
                ? gradleProjectSourceRoots(sourceState.get(projectDir), projectDir).main
                : undefined;
              for (const name of springReplacementClasses(readText(f))) {
                for (const file of resolveJavaMainClass(projectDir, name, scoped, mainRoots)) {
                  noteBuildEntry({ file, reason: `Spring Boot auto-configuration replacement (AutoConfiguration.replacements in ${label})${suffix}`, mainClass: name });
                }
              }
              continue;
            }
            // A shipped META-INF/spring.factories registers
            // the classes its live keys name.
            if (rel === SPRING_FACTORIES && ships(rel)) {
              const mainRoots = sourceState
                ? gradleProjectSourceRoots(sourceState.get(projectDir), projectDir).main
                : undefined;
              for (const { key, name } of springFactoriesClasses(readText(f))) {
                for (const file of resolveJavaMainClass(projectDir, name, scoped, mainRoots)) {
                  noteBuildEntry({ file, reason: `Spring factories registration (${key} in spring.factories in ${label})${suffix}`, mainClass: name, factoriesClass: name });
                }
              }
              continue;
            }
            // A shipped aot.factories / spring.handlers
            // registers the classes it names the same way.
            if (rel === SPRING_AOT_FACTORIES && ships(rel)) {
              const mainRoots = sourceState
                ? gradleProjectSourceRoots(sourceState.get(projectDir), projectDir).main
                : undefined;
              for (const { key, name } of springAotFactoriesClasses(readText(f))) {
                for (const file of resolveJavaMainClass(projectDir, name, scoped, mainRoots)) {
                  noteBuildEntry({ file, reason: `Spring AOT factories registration (${key} in aot.factories in ${label})${suffix}`, mainClass: name, factoriesClass: name });
                }
              }
              continue;
            }
            if (rel === SPRING_HANDLERS && ships(rel)) {
              const mainRoots = sourceState
                ? gradleProjectSourceRoots(sourceState.get(projectDir), projectDir).main
                : undefined;
              for (const { namespace, name } of springHandlersClasses(readText(f))) {
                for (const file of resolveJavaMainClass(projectDir, name, scoped, mainRoots)) {
                  noteBuildEntry({ file, reason: `Spring namespace handler (${namespace} in spring.handlers in ${label})${suffix}`, mainClass: name, factoriesClass: name });
                }
              }
              continue;
            }
            // A shipped native-image config registers the
            // classes it names the same way.
            const nativeKind = nativeImageConfigKind(rel);
            if (nativeKind && ships(rel)) {
              const mainRoots = sourceState
                ? gradleProjectSourceRoots(sourceState.get(projectDir), projectDir).main
                : undefined;
              for (const entry of nativeImageClasses(readText(f), nativeKind,
                nativeImageArgFileContext(f, rel))) {
                for (const file of resolveJavaMainClass(projectDir, entry.name, scoped, mainRoots)) {
                  noteBuildEntry({ file, reason: `${nativeImageReasonHead(nativeKind)} in ${label})${suffix}`, mainClass: entry.name, nativeImage: entry });
                }
              }
              continue;
            }
            if (rel.toLowerCase().endsWith('.xml') && ships(rel)) {
              const components = osgiComponentDescriptors(readText(f));
              if (components.length) {
                noteBuildEntry({
                  file: f,
                  osgiDescriptor: { moduleDir: projectDir, shipped: rel, label, components },
                });
              }
              continue;
            }
            const svc = /^META-INF\/services\/([^/]+)$/.exec(rel);
            if (!svc || !ships(rel)) continue;
            for (const line of readText(f).split(/\r?\n/)) {
              const name = line.replace(/#.*$/, '').trim();
              if (!name) continue;
              const mainRoots = sourceState
                ? gradleProjectSourceRoots(sourceState.get(projectDir), projectDir).main
                : undefined;
              for (const file of resolveJavaMainClass(projectDir, name, scoped, mainRoots)) {
                noteBuildEntry({ file, reason: `ServiceLoader provider (META-INF/services/${svc[1]} in ${label})${suffix}`, mainClass: name });
              }
            }
          }
          for (const file of codeFiles) {
            if (!file.startsWith(prefix)) continue;
            const ext = path.extname(file).toLowerCase();
            if (ext === '.java' || ext === '.kt') continue;
            const rel = toPosix(path.relative(root, file));
            if (!ships(rel)) continue;
            noteBuildEntry({ file, reason: `Gradle resources (${label})${suffix}` });
          }
        }
      };
      registerRoots(applyOps(['src/main/resources'], st.mainOps), st.mainIncludes, st.mainExcludes);
      if (st.kmp) {
        registerRoots(
          applyOps(['src/jvmMain/resources', 'src/commonMain/resources'], st.jvmOps),
          st.jvmIncludes,
          st.jvmExcludes,
        );
      }
      // Test resource roots (batch 148): the test source
      // set's resources copy to the test classpath, so a
      // META-INF/services file there names providers the
      // test runner instantiates — test-service classes,
      // never shipped entries. JvmTestSuite suites,
      // testFixtures and androidTest carry their default
      // resources directories the same way; their declared
      // srcDirs operations are unread (recorded limit).
      const registerTestRoots = (roots, includes, excludes) => {
        const ships = (rel) => {
          if (includes.length && !includes.some((p) => gradlePatternMatch(p, rel))) return false;
          if (excludes.some((p) => gradlePatternMatch(p, rel))) return false;
          return true;
        };
        for (const root of roots) {
          const relDir = toPosix(path.relative(projectDir, root));
          const label = relDir === 'src/test/resources' ? 'src/test/resources' : `test resources ${relDir || '.'}`;
          const prefix = `${root}${path.sep}`;
          for (const f of allFiles) {
            if (!f.startsWith(prefix)) continue;
            const rel = toPosix(path.relative(root, f));
            const svc = /^META-INF\/services\/([^/]+)$/.exec(rel);
            if (!svc || !ships(rel)) continue;
            for (const line of readText(f).split(/\r?\n/)) {
              const name = line.replace(/#.*$/, '').trim();
              if (!name) continue;
              const testRoots = sourceState
                ? gradleProjectSourceRoots(sourceState.get(projectDir), projectDir).test
                : undefined;
              for (const file of resolveJavaMainClass(projectDir, name, scoped, testRoots)) {
                noteBuildEntry({ file, reason: `ServiceLoader test provider (META-INF/services/${svc[1]} in ${label})${suffix}`, testServiceClass: name });
              }
            }
          }
        }
      };
      registerTestRoots(applyOps(['src/test/resources'], st.testOps || []), st.testIncludes || [], st.testExcludes || []);
      if (st.kmp) {
        registerTestRoots(
          applyOps(['src/jvmTest/resources', 'src/commonTest/resources'], st.jvmTestOps || []),
          st.jvmTestIncludes || [],
          st.jvmTestExcludes || [],
        );
      }
      const srcSt = sourceState ? sourceState.get(projectDir) : null;
      if (srcSt) {
        const extraTestRoots = [];
        for (const suite of (srcSt.suites || new Map()).keys()) {
          extraTestRoots.push(path.join(projectDir, 'src', suite, 'resources'));
        }
        if (srcSt.testFixtures) extraTestRoots.push(path.join(projectDir, 'src', 'testFixtures', 'resources'));
        if (srcSt.android) extraTestRoots.push(path.join(projectDir, 'src', 'androidTest', 'resources'));
        if (extraTestRoots.length) registerTestRoots(extraTestRoots, [], []);
      }
    }
  };
  {
    const allFileSet = new Set(allFiles);
    const mvnDirs = new Map(); // configDir -> { config, jvm, settings, wrapperProps }
    for (const f of allFiles) {
      const rel = toPosix(path.relative(absRoot, f));
      const parts = rel.split('/');
      const mvnAt = parts.indexOf('.mvn');
      if (mvnAt === -1 || mvnAt === parts.length - 1) continue;
      const configDir = mvnAt === 0 ? absRoot : path.join(absRoot, ...parts.slice(0, mvnAt));
      if (!mvnDirs.has(configDir)) mvnDirs.set(configDir, {});
      const slot = mvnDirs.get(configDir);
      const rest = parts.slice(mvnAt + 1).join('/');
      if (rest === 'maven.config') slot.config = f;
      else if (rest === 'jvm.config') slot.jvm = f;
      else if (rest === 'settings.xml') slot.settings = f;
      else if (rest === 'wrapper/maven-wrapper.properties') slot.wrapperProps = f;
      else if (rest === 'wrapper/MavenWrapperDownloader.java') {
        if (!pkgEntries.has(f)) {
          pkgEntries.set(f, 'Maven wrapper downloader (compiled and run by mvnw when the wrapper jar is missing)');
        }
      }
    }
    const readSettingsProps = (configDir, value) => {
      if (!value || value.includes('$')) return null;
      const file = path.resolve(configDir, value);
      return allFileSet.has(file) ? mavenSettingsProperties(readText(file)) : null;
    };
    for (const [configDir, slot] of mvnDirs) {
      const parsed = slot.config ? parseMavenConfig(readText(slot.config)) : { properties: new Map(), file: null, settings: null, globalSettings: null };
      const settingsProps = new Map();
      const mergeInto = (props) => { if (props) for (const [k, v] of props) settingsProps.set(k, v); };
      mergeInto(readSettingsProps(configDir, parsed.globalSettings));
      // Project settings (.mvn/settings.xml) are read by Maven 4
      // only; the wrapper's pinned major version decides. With
      // no wrapper properties the installed Maven is unknown, so
      // the file is read (entry registration is the safe
      // direction).
      const wrapperMajor = slot.wrapperProps ? mavenWrapperMajorVersion(readText(slot.wrapperProps)) : null;
      if (slot.settings && wrapperMajor !== 3) mergeInto(mavenSettingsProperties(readText(slot.settings)));
      mergeInto(readSettingsProps(configDir, parsed.settings));
      const mode = {
        dir: configDir,
        layers: {
          user: parsed.properties,
          settings: settingsProps,
          system: slot.jvm ? mavenJvmProperties(readText(slot.jvm)) : new Map(),
        },
        file: parsed.file,
      };
      mavenModes.push(mode);
      if (parsed.file && !parsed.file.includes('$')) {
        let pomFile = path.resolve(configDir, parsed.file);
        try {
          if (fs.existsSync(pomFile) && fs.statSync(pomFile).isDirectory()) pomFile = path.join(pomFile, 'pom.xml');
        } catch (_) { /* unreadable -f target registers nothing */ }
        if (allFileSet.has(pomFile)) {
          if (!mavenAltPomModes.has(pomFile)) mavenAltPomModes.set(pomFile, []);
          mavenAltPomModes.get(pomFile).push(mode);
        }
      }
    }
    // Alternate POMs not named pom.xml are never dispatched by
    // the walk below; read each under the modes whose -f names
    // it, with its own directory as the basedir.
    for (const [pomFile, modes] of mavenAltPomModes) {
      if (path.basename(pomFile) === 'pom.xml') continue;
      for (const mode of modes) {
        for (const e of mavenEntries(path.dirname(pomFile), readText(pomFile), codeFiles, mode.layers, mavenAncestors(pomFile), mavenModuleFiles(pomFile), mavenAllFileSet, mavenSourceSink)) noteBuildEntry(e);
      }
    }
  }
  const mavenModesFor = (pomDir, pomFile) => {
    const modes = new Set();
    for (const mode of mavenModes) {
      if (pomDir === mode.dir || pomDir.startsWith(mode.dir + path.sep)) modes.add(mode);
    }
    for (const mode of mavenAltPomModes.get(pomFile) || []) modes.add(mode);
    return [...modes];
  };
  for (const f of allFiles) {
    const base = path.basename(f);
    const dir = path.dirname(f);
    if (/^next\.config\./.test(base)) nextDirs.add(dir);
    if (/^nuxt\.config\./.test(base)) nuxtDirs.add(dir);
    if (GATSBY_CONFIG_FILE.test(base)) {
      gatsbyDirs.add(dir);
      if (!gatsbyConfigByDir.has(dir)) gatsbyConfigByDir.set(dir, f);
    }
    if (base === 'package.json') {
      const manifest = readJson(f);
      if (!manifest) continue;
      for (const p of packageJsonEntries(dir, manifest)) pkgEntries.set(p, 'package.json entry point');
      for (const p of scriptEntries(dir, manifest)) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'package.json entry point');
      }
      for (const [target, name] of subpathImportEntries(dir, manifest)) {
        if (!subpathEntries.has(target)) subpathEntries.set(target, new Set());
        subpathEntries.get(target).add(name);
      }
      if (manifest.imports && typeof manifest.imports === 'object' && Object.keys(manifest.imports).length > 0) {
        subpathImports.push({ dir, imports: manifest.imports });
      }
      const deps = { ...(manifest.dependencies || {}), ...(manifest.devDependencies || {}) };
      if ('next' in deps) nextDirs.add(dir);
      if ([...ROUTE_FRAMEWORK_DEPS].some((d) => d in deps)) routeDirs.add(dir);
      if ([...REMIX_DEPS].some((d) => d in deps)) remixDirs.add(dir);
      if ('@sveltejs/kit' in deps) sveltekitDirs.add(dir);
      if ([...EMBER_DEPS].some((d) => d in deps)) emberDirs.add(dir);
      if ([...NUXT_DEPS].some((d) => d in deps)) nuxtDirs.add(dir);
      if ('gatsby' in deps || 'gatsby-cli' in deps) gatsbyDirs.add(dir);
      gatsbyDepsByDir.set(dir, new Set(Object.keys(deps)));
      if ('@nuxt/kit' in deps) kitDepDirs.add(dir);
      if ('@netlify/server' in deps) registerNetlifyServer(dir, '@netlify/server dependency');
      if (Array.isArray(manifest.keywords) && manifest.keywords.includes(EMBER_ADDON_KEYWORD)) emberAddonDirs.add(dir);
      // Nx targets declared in package.json (batch 118): Nx also
      // reads targets from a package.json `nx` block — the same
      // Angular-executor-gated reading as project.json, with this
      // directory as the project root.
      if (manifest.nx && typeof manifest.nx === 'object' && manifest.nx.targets) {
        registerAngularEntries(nxProjectEntries(angularWorkspaceRootFor(dir, absRoot), dir, manifest.nx, 'package.json nx.targets', codeFiles));
      }
      jsManifests.set(dir, {
        name: typeof manifest.name === 'string' ? manifest.name : '',
        hasExports: Boolean(manifest.exports),
        isPrivate: manifest.private === true,
        hasMain: typeof manifest.main === 'string' || typeof manifest.module === 'string',
        isAppFramework: [...APP_FRAMEWORK_DEPS].some((d) => d in deps),
        hasAppDir: fs.existsSync(path.join(dir, 'app')) || fs.existsSync(path.join(dir, 'src', 'app')),
      });
    } else if (base === 'angular.json') {
      // Angular workspace entries (batch 118): the files the
      // workspace's build/test targets name (browser/main, server,
      // polyfills, scripts, fileReplacements, setupFiles,
      // providersFile, karmaConfig, assets) are loaded by the
      // builders by path, never imported — every existing code
      // file they name is an entry. Paths resolve from this
      // directory, the workspace root. See angularWorkspaceEntries.
      const config = parseAngularJson(readText(f));
      if (config) registerAngularEntries(angularWorkspaceEntries(dir, config, 'angular.json', codeFiles));
    } else if (base === 'project.json') {
      // Nx project entries (batch 118): the same target reading
      // over project.json targets, gated on the Angular executor
      // packages inside angularTargetEntries — a project.json
      // whose targets run other executors registers nothing.
      const config = parseAngularJson(readText(f));
      if (config && config.targets) {
        registerAngularEntries(nxProjectEntries(angularWorkspaceRootFor(dir, absRoot), dir, config, 'project.json', codeFiles));
      }
    } else if (base === 'ng-package.json') {
      // ng-packagr library entries (batch 118): lib.entryFile is
      // the public API surface and assets are copied into the
      // package — both load by path, never by in-repo imports.
      const config = parseAngularJson(readText(f));
      if (config) registerAngularEntries(ngPackageEntries(dir, config, 'ng-package.json', codeFiles));
    } else if (base === 'pom.xml') {
      // Maven entries (batch 121): files a pom.xml build executes
      // (exec/antrun/frontend plugin commands) and its main classes
      // (jar manifest, spring-boot, exec:java) are entry points —
      // the build and the JVM load them by path and name, never by
      // import. Batch 125: the pom is read once per applicable
      // .mvn mode (its own directory's and ancestors'), each
      // mode's property layers applied, and the entries unioned.
      // Batch 135: the pom is read as its effective model — the
      // parent chain's properties and plugins fold in, and main
      // classes resolve inside this module's own tree. Batch 138:
      // plugins Maven binds to the lifecycle for the module's
      // packaging run with their managed configuration even with
      // no build declaration. See mavenEntries / mavenAncestors.
      const modes = mavenModesFor(dir, f);
      const text = readText(f);
      if (!modes.length) {
        for (const e of mavenEntries(dir, text, codeFiles, null, mavenAncestors(f), mavenModuleFiles(f), mavenAllFileSet, mavenSourceSink)) noteBuildEntry(e);
      } else {
        for (const mode of modes) {
          for (const e of mavenEntries(dir, text, codeFiles, mode.layers, mavenAncestors(f), mavenModuleFiles(f), mavenAllFileSet, mavenSourceSink)) noteBuildEntry(e);
        }
      }
    } else if (base === 'build.xml') {
      // Ant manifest entries (batch 140): a jar/war/ear task's
      // manifest="path" attribute and nested <manifest>
      // <attribute> children name the archive's launch class —
      // the JVM starts it by name, exactly like a pom
      // <mainClass>. See antManifestEntries.
      for (const e of antManifestEntries(dir, readText(f), codeFiles, mavenAllFileSet)) noteBuildEntry(e);
    } else if (base === 'build.gradle' || base === 'build.gradle.kts') {
      // Gradle entries (batch 121): files an Exec task, exec block,
      // ant.exec or NodeTask executes, and the build's main classes
      // (application / JavaExec mainClass, jar Main-Class), are
      // entry points. Batch 124: project-scoped blocks resolve
      // against the owning subproject (the nearest settings
      // file's map). Batch 139: property expressions resolve
      // against the project's gradle.properties layers. See
      // gradleEntries.
      const build = gradleBuildFor(dir);
      const layers = gradleLayersFor(build ? build.settingsDir : dir, dir);
      for (const e of gradleEntries(dir, readText(f), codeFiles, absRoot, build, layers, bareGradleResourceState, bareGradleSourceState)) noteBuildEntry(e);
    } else if (base === `${path.basename(dir)}.gradle` || base === `${path.basename(dir)}.gradle.kts`) {
      // A standalone build under Gradle's <project name>.gradle
      // default build-file name (batch 139): no settings file
      // names it and no build.gradle(.kts) sits beside it, so
      // this is the build file Gradle loads for the directory.
      // A settings buildFileName for this project wins instead
      // (the custom loop above already read that file).
      const build = gradleBuildFor(dir);
      let projectKey = null;
      if (build) {
        for (const [key, p] of build.projects) if (p.dir === dir) projectKey = key;
      }
      // A directory under a settings build that is not one
      // of its projects loads no build file in that build,
      // and Gradle's upward settings search finds the
      // ancestor settings from there too — so the standalone
      // <name>.gradle default does not apply (an alternate
      // -c settings that does include it reads it through
      // the invocation instead).
      const isProject = !build || build.settingsDir === dir || projectKey !== null;
      const expected = isProject ? gradleBuildFileIn(dir, build, !build || build.settingsDir === dir, projectKey) : null;
      // Settings often name this file through a loop the
      // settings parser does not evaluate (junit5 sets
      // buildFileName per project in a forEach): when no
      // build.gradle(.kts) sits beside it, the
      // <project>.gradle(.kts) file is the build file in
      // practice, and reading it is fail-open.
      const noDefaultBuildFile = !mavenAllFileSet.has(path.join(dir, 'build.gradle'))
        && !mavenAllFileSet.has(path.join(dir, 'build.gradle.kts'));
      if (expected === f || (isProject && noDefaultBuildFile)) {
        const layers = gradleLayersFor(build ? build.settingsDir : dir, dir);
        for (const e of gradleEntries(dir, readText(f), codeFiles, absRoot, build, layers, bareGradleResourceState, bareGradleSourceState)) noteBuildEntry(e);
      }
    } else if (base === 'pyproject.toml') {
      const text = readText(f);
      pyManifests.set(dir, { isLibrary: pyprojectHasProjectName(text) });
      const roots = pyPackageRootsFromPyproject(text);
      if (roots.length) pyPackageDirs.set(dir, roots);
    } else if (base === 'setup.py' || base === 'setup.cfg') {
      const text = readText(f);
      if (setupHasName(f, text)) pyManifests.set(dir, { isLibrary: true });
      if (base === 'setup.cfg') {
        const roots = pyPackageRootsFromSetupCfg(text);
        if (roots.length) pyPackageDirs.set(dir, roots);
      }
    } else if (base === 'manage.py') {
      manageDirs.add(dir);
    } else if (base === 'netlify.toml') {
      // Netlify functions (batch 79): [build] functions /
      // [functions] directory, default netlify/functions — every
      // code file directly in it is an entry (Netlify loads it by
      // path, never imported). The directory is registered even when
      // it does not exist yet in the checkout: no file can match it
      // then, so the registration is inert.
      // Netlify edge functions (batch 85): [build] edge_functions,
      // default netlify/edge-functions — same loading model, same
      // entry treatment (Knip's netlify plugin applies its
      // toFunctionPatterns to both dirs).
      const value = netlifyFunctionsDir(readText(f));
      configEntryDirs.push({
        kind: 'netlify',
        dir: path.resolve(dir, value),
        recursive: false,
        nested: true,
        reason: `Netlify functions directory (netlify.toml: functions = "${value}")`,
      });
      netlifyFunctionDirs.push({ dir, fnsDir: path.resolve(dir, value) });
      const edgeValue = netlifyEdgeFunctionsDir(readText(f));
      configEntryDirs.push({
        kind: 'netlify',
        dir: path.resolve(dir, edgeValue),
        recursive: false,
        nested: true,
        reason: `Netlify edge functions directory (netlify.toml: edge_functions = "${edgeValue}")`,
      });
      // Netlify Server entry (batch 86): netlify/server/index.*
      // beside the netlify.toml — see registerNetlifyServer above.
      registerNetlifyServer(dir, 'netlify.toml present');
      // Netlify included files (batch 87): [functions]
      // included_files / [server] includedFiles globs name files
      // Netlify bundles for runtime reads — a matched code file is
      // shipped unimported, so it registers as an exact-file entry
      // (the frameworks/netlify-included.json pack keeps its symbols
      // the same way; the file rule alone would leave them SAFE).
      // Patterns are relative to the netlify.toml directory; a `!`
      // negation cancels only its own table's matches. Non-code
      // matches (the usual content files) register nothing — only
      // code files are ever graded. Collected here, registered
      // after the walk (batch 88): the server entry file's own
      // config.includedFiles replaces the [server] list, and the
      // entry file is only known once both signals are seen.
      const groups = netlifyIncludedGroups(readText(f));
      if (groups.length) netlifyTomlIncluded.push({ dir, groups });
      // Netlify build commands (batch 99): the files a [build] /
      // [context.*] command or ignore command executes are entry
      // points (the shared shell scan, rooted at the config
      // directory plus the build base — resolved config-relative;
      // echo/printf/rm segments register nothing, and a same-named
      // file outside the base is never kept). See
      // netlifyBuildCommands.
      for (const build of netlifyBuildCommands(readText(f))) {
        if (build.base && (build.base.includes('$') || path.isAbsolute(build.base))) continue;
        const cwd = build.base ? path.resolve(dir, build.base) : dir;
        const out = new Set();
        shellScriptEntries(dir, cwd, build.command, out);
        for (const p of out) {
          if (!pkgEntries.has(p)) pkgEntries.set(p, `Netlify build command (${build.source})`);
        }
      }
      // Netlify dev command + local plugins (batch 100): the
      // [dev] command executes by path like a build command, and
      // a local [[plugins]] package's entry file is loaded by
      // path with its lifecycle exports called by name — it
      // registers as an exact-file entry under the
      // netlify-plugin kind (its own ungated pack: a local
      // plugin commonly carries its own package.json, so the
      // netlify.toml gate would not reach it), so the pack
      // pattern keeps its symbols the same way netlify.json
      // keeps a function's handler. See netlifyDevCommands /
      // netlifyLocalPlugins.
      for (const dev of netlifyDevCommands(readText(f))) {
        const out = new Set();
        shellScriptEntries(dir, dir, dev.command, out);
        for (const p of out) {
          if (!pkgEntries.has(p)) pkgEntries.set(p, `Netlify dev command (${dev.source})`);
        }
      }
      for (const value of netlifyLocalPlugins(readText(f))) {
        const entry = netlifyLocalPluginEntry(dir, value);
        if (entry && !configEntryFiles.some((e) => e.file === entry)) {
          configEntryFiles.push({
            kind: 'netlify-plugin',
            file: entry,
            reason: `Netlify local plugin entry (netlify.toml: [[plugins]] package = "${value}")`,
          });
        }
      }
    } else if (/^wrangler\.(?:toml|json|jsonc)$/.test(base)) {
      // Cloudflare Pages functions (batch 79): the functions/ dir
      // under the wrangler config directory is an entry at any depth
      // (Pages routing maps the file path to a route). No config
      // value names it — the convention + config presence is the
      // signal, and a bare functions/ dir with no wrangler config
      // registers nothing. Batch 94: wrangler.json / wrangler.jsonc
      // are the same config in the newer formats (Cloudflare's Vite
      // plugin looks for wrangler.jsonc, wrangler.json, or
      // wrangler.toml) — measured first: a live Pages function under
      // either graded file + symbol SAFE. The Worker `main`
      // entrypoint (top-level and per-environment) registers as an
      // exact-file entry for the same reason: the runtime loads it
      // by path and its named exports by name.
      configEntryDirs.push({
        kind: 'wrangler',
        dir: path.join(dir, 'functions'),
        recursive: true,
        reason: `Cloudflare Pages functions/ directory (${base} present)`,
      });
      for (const value of wranglerMainValues(f, readText(f))) {
        const resolved = resolveAstroEntrypoint(dir, value);
        if (resolved && !configEntryFiles.some((e) => e.file === resolved)) {
          configEntryFiles.push({
            kind: 'wrangler',
            file: resolved,
            reason: `Cloudflare Worker entrypoint (${base}: main = "${value}")`,
          });
        }
      }
      // Wrangler build command + static assets (batch 98): the
      // files a `build.command` executes are entry points (the
      // shared shell scan, rooted at the config directory plus
      // `build.cwd` — resolved config-relative, the same ruling
      // as `main`; echo/printf/rm segments register nothing, and a
      // same-named file outside the cwd is never kept), and the
      // `assets.directory` folder is served by path, so its code
      // files are entries at any depth. A bare `public/` with no
      // wrangler config registers nothing. See wranglerScopes.
      for (const build of wranglerBuildValues(f, readText(f))) {
        if (build.cwd && (build.cwd.includes('$') || path.isAbsolute(build.cwd))) continue;
        const cwd = build.cwd ? path.resolve(dir, build.cwd) : dir;
        const out = new Set();
        shellScriptEntries(dir, cwd, build.command, out);
        for (const p of out) {
          if (!pkgEntries.has(p)) pkgEntries.set(p, 'Wrangler build command');
        }
      }
      for (const value of wranglerAssetsValues(f, readText(f))) {
        configEntryDirs.push({
          kind: 'wrangler',
          dir: path.resolve(dir, value),
          recursive: true,
          reason: `Cloudflare static assets directory (${base}: assets.directory = "${value}")`,
        });
      }
    } else if (/^drizzle(?:-[^./]+)?\.config(?:\.[A-Za-z0-9_-]+)?\.(?:ts|js|mjs|cjs|mts|cts|json)$/.test(base)) {
      // Drizzle schema files (batch 79): a directory-valued schema
      // is an entry dir (drizzle-kit reads the files directly inside
      // it); a file-valued schema registers nothing — it is a file
      // path and is kept by the string mention instead. A schema
      // that resolves to nothing (typo, generated dir) registers
      // nothing either. Batch 91: the config name set is wider
      // than drizzle.config.ts/.js/.json — a real project carries
      // drizzle.config.mjs (MakerKit) and the docs' multiple-config
      // shape is drizzle-dev.config.ts / drizzle-prod.config.ts
      // passed via --config — and a glob-valued schema
      // ('./src/schema/*.ts', './src/**/*.schema.ts') registers
      // every code file it matches as an exact-file entry, since
      // the glob string mentions no single file path. Measured
      // first: all six shapes left the live schema file SAFE.
      // Batch 94: the variant-after shape (drizzle.config.dev.ts,
      // passed via --config like drizzle-dev.config.ts) grades KEEP
      // as a config file since batch 92, but its schema value was
      // unread — measured: the live schema file + symbol SAFE.
      for (const value of drizzleSchemaValues(f, readText(f))) {
        if (/[*?{]/.test(value)) {
          const pattern = value.replace(/^\.\//, '');
          for (const codeFile of codeFiles) {
            const rel = toPosix(path.relative(dir, codeFile));
            if (!rel || !netlifyGlobMatch(pattern, rel)) continue;
            if (configEntryFiles.some((e) => e.file === codeFile)) continue;
            configEntryFiles.push({
              kind: 'drizzle',
              file: codeFile,
              reason: `Drizzle schema file (${base}: schema = "${value}")`,
            });
          }
          continue;
        }
        const dirAbs = path.resolve(dir, value);
        if (fs.existsSync(dirAbs) && fs.statSync(dirAbs).isDirectory()) {
          configEntryDirs.push({
            kind: 'drizzle',
            dir: dirAbs,
            recursive: false,
            reason: `Drizzle schema directory (${base}: schema = "${value}")`,
          });
        }
      }
    } else if (/^astro\.config\.(mjs|js|cjs|ts|mts)$/.test(base)) {
      // Astro image-service entrypoints (batch 80): the entrypoint
      // values in astro.config are files Astro loads by path, never
      // imported — every existing code file they name is an entry.
      // The extension set is Knip's astro config glob (no .cts:
      // neither Knip nor Astro lists it). A value that resolves to
      // nothing (typo, missing file) or to a non-code file registers
      // nothing; an extensionless value tries the JS/TS extensions,
      // the same order the import resolver tries them. A bare
      // package name never reaches here — astroEntrypointValues
      // keeps relative paths only.
      for (const value of astroEntrypointValues(f, readText(f))) {
        const resolved = resolveAstroEntrypoint(dir, value);
        if (resolved) {
          configEntryFiles.push({
            kind: 'astro',
            file: resolved,
            reason: `Astro image service entrypoint (astro.config: entrypoint = "${value}")`,
          });
        }
      }
    } else if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(toPosix(path.relative(absRoot, f)))) {
      // GitHub Actions workflow entries (batch 93): files a `run:`
      // step executes are entry points — CI invokes them by path and
      // nothing imports them, so without this a CI-only script grades
      // file SAFE and its imported util cascades. Only the repo-root
      // .github/workflows directory counts: that is the only place
      // GitHub reads workflows from, so a nested copy (a fixture, a
      // vendored example) registers nothing. See workflowEntries.
      for (const p of workflowEntries(absRoot, readText(f))) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'GitHub Actions workflow run step');
      }
    } else if (/^(GNUmakefile|makefile|Makefile)$/.test(base) || /\.mk$/.test(base)) {
      // Makefile recipe entries (batch 95): files a recipe executes
      // are entry points. Every Makefile in the tree counts, each
      // resolving from its own directory (the `-C subdir` shape);
      // fixture directories are already excluded from the walk
      // unless --include-fixtures, same as every other reader.
      // See makefileEntries.
      for (const p of makefileEntries(dir, readText(f))) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'Makefile recipe');
      }
    } else if (/^\.gitlab-ci\.ya?ml$/.test(toPosix(path.relative(absRoot, f)))) {
      // GitLab CI entries (batch 96): files a job script executes
      // are entry points — the runner invokes them by path and
      // nothing imports them, so without this a CI-only script
      // grades file SAFE and its imported util cascades. Only the
      // repo-root config counts (the only place GitLab reads the
      // pipeline from by default); `include: - local:` files are
      // followed from there. See gitlabCiEntries.
      for (const p of gitlabCiEntries(absRoot, readText(f))) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'GitLab CI script');
      }
    } else if (/^\.circleci\/config\.ya?ml$/.test(toPosix(path.relative(absRoot, f)))) {
      // CircleCI entries (batch 106): files a job run step (or an
      // invoked reusable command) executes are entry points. Only
      // the repo-root .circleci/config.yml counts — the only place
      // CircleCI reads it. See circleCiEntries.
      for (const p of circleCiEntries(absRoot, readText(f))) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'CircleCI run step');
      }
    } else if (/^azure-pipelines\.ya?ml$/.test(base)) {
      // Azure Pipelines entries (batch 106): files a step command
      // executes are entry points. The file may sit anywhere
      // (Azure lets a pipeline point at any path); commands
      // resolve from its directory. See azurePipelinesEntries.
      for (const p of azurePipelinesEntries(dir, readText(f))) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'Azure Pipelines step');
      }
    } else if (/^bitbucket-pipelines\.ya?ml$/.test(toPosix(path.relative(absRoot, f)))) {
      // Bitbucket Pipelines entries (batch 106): files a step
      // script executes are entry points. Only the repo-root
      // config counts. See bitbucketPipelinesEntries.
      for (const p of bitbucketPipelinesEntries(absRoot, readText(f))) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'Bitbucket Pipelines step script');
      }
    } else if (/^\.travis\.ya?ml$/.test(toPosix(path.relative(absRoot, f)))) {
      // Travis CI entries (batch 106): files a lifecycle command
      // executes are entry points. Only the repo-root config
      // counts. See travisEntries.
      for (const p of travisEntries(absRoot, readText(f))) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'Travis CI lifecycle command');
      }
    } else if (/^\.?appveyor\.ya?ml$/.test(toPosix(path.relative(absRoot, f)))) {
      // AppVeyor entries (batch 106): files a lifecycle command
      // executes are entry points. Only the repo-root config
      // counts. See appveyorEntries.
      for (const p of appveyorEntries(absRoot, readText(f))) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'AppVeyor lifecycle command');
      }
    } else if (/^Jenkinsfile(?:\..+)?$/.test(base)) {
      // Jenkins entries (batch 108): files an sh / bat /
      // powershell / pwsh step executes are entry points. The
      // Jenkinsfile may sit anywhere (a job's script path can
      // point at it); commands resolve from the scan root, the
      // workspace, with dir() blocks moving the directory. See
      // jenkinsEntries.
      for (const p of jenkinsEntries(absRoot, readText(f))) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'Jenkins pipeline shell step');
      }
    } else if (/^\.buildkite\/pipeline\.(?:ya?ml|json)$/.test(toPosix(path.relative(absRoot, f)))) {
      // Buildkite entries (batch 108): files a step command
      // executes are entry points. Only the repo-root
      // .buildkite/pipeline.* counts — the default upload path.
      // See buildkiteEntries.
      for (const p of buildkiteEntries(absRoot, readText(f), base)) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'Buildkite step command');
      }
    } else if (/^\.drone\.ya?ml$/.test(toPosix(path.relative(absRoot, f)))) {
      // Drone entries (batch 108): files a pipeline step or
      // service command executes are entry points; only
      // kind: pipeline documents count. See droneEntries.
      for (const p of droneEntries(absRoot, readText(f), true)) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'Drone pipeline step command');
      }
    } else if (/^\.woodpecker\.ya?ml$/.test(toPosix(path.relative(absRoot, f)))
      || /^\.woodpecker\/[^/]+\.ya?ml$/.test(toPosix(path.relative(absRoot, f)))) {
      // Woodpecker entries (batch 108): the Drone fork's config,
      // as a single file or a directory of workflow files, with
      // no kind header. See droneEntries.
      for (const p of droneEntries(absRoot, readText(f), false)) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'Woodpecker pipeline step command');
      }
    } else if (/^action\.ya?ml$/.test(base)) {
      // GitHub Actions action entries (batch 97): files an
      // action.yml executes — composite run steps, a JavaScript
      // action's main/pre/post — are entry points. The file may
      // sit anywhere (repo root for a published action,
      // .github/actions/<name>/ for a local one); only a real
      // runs: block with a composite or Node using: registers
      // anything. See actionEntries.
      for (const p of actionEntries(absRoot, dir, readText(f))) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'GitHub Actions action entry point');
      }
    } else if (base === 'vercel.json' || base === 'vercel.toml'
      || /^vercel\.(?:ts|mts|js|mjs|cjs)$/.test(base)) {
      // Vercel command entries (batch 100 json, batch 102
      // config-as-code, batch 110 toml + Services + composed
      // config objects): files a build/dev/install/ignore
      // command executes are entry points — Vercel runs them by
      // path and nothing imports them. Top-level commands
      // resolve from the config directory (the project root); a
      // service's commands resolve from its root, and its
      // entrypoint registers as an exact file so the entry
      // symbol grades with it. See vercelCommands /
      // vercelTomlCommands / vercelConfigCommands.
      const text = readText(f);
      const commands = base === 'vercel.json' ? vercelCommands(text)
        : base === 'vercel.toml' ? vercelTomlCommands(text)
          : vercelConfigCommands(text, base, dir);
      for (const cmd of commands) {
        const out = new Set();
        shellScriptEntries(dir, cmd.root ? path.resolve(dir, cmd.root) : dir, cmd.command, out);
        for (const p of out) {
          if (!pkgEntries.has(p)) pkgEntries.set(p, `Vercel command (${cmd.source})`);
        }
      }
      const services = base === 'vercel.json' ? vercelJsonServices(text)
        : base === 'vercel.toml' ? vercelTomlServices(text)
          : vercelConfigServices(text, base, dir);
      for (const service of services) {
        const file = resolveVercelEntrypoint(dir, service);
        if (file && !configEntryFiles.some((e) => e.file === file)) {
          configEntryFiles.push({
            kind: 'function-handler',
            file,
            reason: `Vercel service entrypoint (${service.source}.entrypoint = "${service.entrypoint}")`,
          });
        }
      }
    } else if (/^Procfile(?:\.(?:dev|local|test|windows|staging|production))?$/.test(base)) {
      // Procfile entries (batch 100, variants batch 105): files a
      // Procfile process command executes are entry points. See
      // procfileEntries.
      for (const p of procfileEntries(dir, readText(f))) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'Procfile process command');
      }
    } else if (/^render\.ya?ml$/.test(base)) {
      // Render Blueprint entries (batch 105): files a service
      // build/start/pre-deploy/docker command executes are entry
      // points, resolving from the service rootDir. See
      // renderEntries.
      for (const p of renderEntries(dir, readText(f))) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'Render Blueprint command');
      }
    } else if (base === 'fly.toml') {
      // Fly.io entries (batch 105): files a [processes] command,
      // the release command or the console command executes are
      // entry points. See flyEntries.
      for (const p of flyEntries(dir, readText(f))) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'Fly.io command');
      }
    } else if (/^(\.?justfile|Justfile)$/.test(base) || /\.just$/.test(base)) {
      // justfile recipe entries (batch 100): files a recipe
      // executes are entry points. Every justfile / *.just in
      // the tree counts (import / mod files included, the *.mk
      // shape), each resolving from its own directory — just
      // runs recipes from the justfile directory unless
      // working-directory says otherwise. See justfileEntries.
      for (const p of justfileEntries(dir, readText(f))) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'justfile recipe');
      }
    } else if (/^(?:[Tt]askfile(?:\.dist)?\.ya?ml)$/.test(base)) {
      // Taskfile entries (batch 101): files a go-task task command
      // executes are entry points. Every Taskfile in the tree
      // counts (a member Taskfile can be run directly), each
      // resolving from its own directory; includes are followed
      // from there with the caller's directory as their default
      // cwd. See taskfileEntries.
      for (const p of taskfileEntries(dir, readText(f))) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'Taskfile task command');
      }
    } else if (base === 'deno.json' || base === 'deno.jsonc') {
      // Deno task entries (batch 101): files a deno.json task
      // command executes are entry points, resolving from the
      // config directory. See denoTaskCommands.
      for (const cmd of denoTaskCommands(readText(f))) {
        const out = new Set();
        shellScriptEntries(dir, dir, cmd.command, out);
        for (const p of out) {
          if (!pkgEntries.has(p)) pkgEntries.set(p, `Deno task command (${cmd.source})`);
        }
      }
    } else if (/^(?:Dockerfile|Containerfile)(?:\..+)?$/.test(base) || /\.(?:dockerfile|containerfile)$/i.test(base)) {
      // Dockerfile entries (batch 102): RUN / CMD / ENTRYPOINT
      // commands execute COPYed files by container path. See
      // containerFileEntries. Skipped when an Earthfile names
      // this Dockerfile with a different build context (batch
      // 104) — that reading registers through the Earthfile.
      const earthContexts = earthDockerfileContexts.get(f);
      if (earthContexts && !earthContexts.has(dir)) continue;
      for (const p of containerFileEntries(dir, readText(f), 'dockerfile')) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'Dockerfile command');
      }
    } else if (/^(?:docker-|podman-)?compose(?:\..+)?\.ya?ml$/.test(base)) {
      // Docker Compose entries (batch 103): files a service
      // command / entrypoint / healthcheck executes are entry
      // points, resolved through bind-mount volumes and the build
      // context. Override and named variants (docker-compose.
      // override.yml, compose.prod.yaml) count the same way.
      // See composeEntries.
      for (const p of composeEntries(dir, readText(f))) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'Docker Compose service command');
      }
    } else if (base === 'Earthfile') {
      // Earthfile entries (batch 102): target RUN / LOCALLY
      // commands, resolved through the COPY mapping. See
      // containerFileEntries.
      for (const p of containerFileEntries(dir, readText(f), 'earthfile')) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'Earthfile command');
      }
    } else if (/^serverless\.(?:ya?ml|json|ts|mts|js|mjs|cjs)$/.test(base)) {
      // Serverless Framework handler entries (batch 107): the file
      // a functions.<name>.handler names is loaded by the platform
      // by name. A JS/TS config that declares a handler is itself
      // loaded by name, so it registers too; one that declares
      // none (an adapter template named serverless.js) registers
      // nothing. See serverlessHandlerValues.
      const handlers = serverlessHandlerValues(dir, readText(f), base);
      for (const h of handlers) {
        const file = resolveHandlerFile(dir, h.handler, h.runtime);
        if (file && !configEntryFiles.some((e) => e.file === file)) {
          configEntryFiles.push({
            kind: 'function-handler',
            file,
            reason: `Serverless Framework handler (${base}: functions${h.name ? `.${h.name}` : ''}.handler = "${h.handler}")`,
          });
        }
      }
      if (handlers.length && /\.(?:ts|mts|js|mjs|cjs)$/.test(base)
        && !configEntryFiles.some((e) => e.file === f)) {
        configEntryFiles.push({
          kind: 'function-handler',
          file: f,
          reason: `Serverless Framework config (${base} declares function handlers)`,
        });
      }
    } else if (/^template\.(?:ya?ml|json)$/.test(base)) {
      // AWS SAM handler entries (batch 107): a template carrying
      // the SAM Transform resolves each function's Handler inside
      // its CodeUri. See samHandlerEntries.
      for (const h of samHandlerEntries(dir, readText(f), base)) {
        if (!configEntryFiles.some((e) => e.file === h.file)) {
          configEntryFiles.push({
            kind: 'function-handler',
            file: h.file,
            reason: `AWS SAM function handler (${base}: ${h.name} Handler = "${h.handler}")`,
          });
        }
      }
    } else if (base === 'firebase.json') {
      // Firebase entries (batch 107): predeploy commands execute
      // files by path, and the functions source entry file is
      // loaded by name. See firebaseConfigEntries.
      const firebase = firebaseConfigEntries(dir, readText(f));
      for (const cmd of firebase.commands) {
        const out = new Set();
        shellScriptEntries(dir, dir, cmd.command, out);
        for (const p of out) {
          if (!pkgEntries.has(p)) pkgEntries.set(p, `Firebase predeploy command (${cmd.source})`);
        }
      }
      for (const entry of firebase.entries) {
        if (!configEntryFiles.some((e) => e.file === entry.file)) {
          configEntryFiles.push({
            kind: 'function-handler',
            file: entry.file,
            reason: `Firebase functions entry (firebase.json: functions source = "${entry.source}")`,
          });
        }
      }
    } else if (base === 'function.json') {
      // Azure Functions handler entries (batch 107): scriptFile
      // names the file the runtime loads. See azureFunctionEntries.
      for (const h of azureFunctionEntries(dir, readText(f))) {
        if (!configEntryFiles.some((e) => e.file === h.file)) {
          configEntryFiles.push({
            kind: 'function-handler',
            file: h.file,
            reason: `Azure Functions handler (function.json: scriptFile = "${h.handler}")`,
          });
        }
      }
    } else if (/\.tf(?:\.json)?$/.test(base)) {
      // Terraform Lambda handler entries (batch 109): a Terraform
      // directory is read as one unit, so the first .tf file seen
      // in a directory registers for the whole directory. See
      // terraformHandlerEntries.
      if (!terraformDirsSeen.has(dir)) {
        terraformDirsSeen.add(dir);
        for (const h of terraformHandlerEntries(dir)) {
          if (!configEntryFiles.some((e) => e.file === h.file)) {
            configEntryFiles.push({
              kind: 'function-handler',
              file: h.file,
              reason: `Terraform Lambda handler (${h.source}: ${h.name} handler = "${h.handler}")`,
            });
          }
        }
      }
    } else if (/^Pulumi\.ya?ml$/.test(base)) {
      // Pulumi YAML Lambda entries (batch 111): an
      // aws:lambda:Function resource's handler resolves inside
      // its fn::fileArchive. See pulumiYamlFunctionEntries.
      for (const h of pulumiYamlFunctionEntries(dir, readText(f))) {
        if (!configEntryFiles.some((e) => e.file === h.file)) {
          configEntryFiles.push({
            kind: 'function-handler',
            file: h.file,
            reason: `Pulumi YAML Lambda handler (${base}: handler = "${h.handler}")`,
          });
        }
      }
    } else if (isCodeFile(f)) {
      // AWS CDK Lambda entries (batch 109): only a file importing
      // the CDK is read, and only inside a *Function construct's
      // props. See cdkFunctionEntries. SST + Pulumi Lambda
      // entries (batch 111) share the branch: each reader gates
      // on its own import/global marker. See sstFunctionEntries
      // and pulumiFunctionEntries.
      const text = readText(f);
      if (/aws-cdk-lib|@aws-cdk\/|\baws_cdk\b/.test(text)) {
        for (const h of cdkFunctionEntries(dir, absRoot, text, base)) {
          if (!configEntryFiles.some((e) => e.file === h.file)) {
            configEntryFiles.push({
              kind: 'function-handler',
              file: h.file,
              reason: `AWS CDK ${h.construct} handler (${base}${h.handler ? `: handler = "${h.handler}"` : ''})`,
            });
          }
        }
      }
      if (/\bsst\.aws\.|\$config\s*\(/.test(text)) {
        for (const h of sstFunctionEntries(dir, absRoot, text, base)) {
          if (!configEntryFiles.some((e) => e.file === h.file)) {
            configEntryFiles.push({
              kind: 'function-handler',
              file: h.file,
              reason: `SST ${h.construct} handler (${base}: handler = "${h.handler}")`,
            });
          }
        }
      }
      if (/@pulumi\/(?:pulumi|aws)\b|\bpulumi_aws\b|\bimport\s+pulumi\b/.test(text)) {
        for (const h of pulumiFunctionEntries(dir, absRoot, text, base)) {
          if (!configEntryFiles.some((e) => e.file === h.file)) {
            configEntryFiles.push({
              kind: 'function-handler',
              file: h.file,
              reason: `Pulumi ${h.construct} handler (${base}: handler = "${h.handler}")`,
            });
          }
        }
      }
    } else if (/^mkdocs.*\.ya?ml$/.test(base)) {
      for (const p of configFileEntries(f)) {
        if (!pkgEntries.has(p)) pkgEntries.set(p, 'package.json entry point');
      }
    }
  }
  // Netlify Server + included files, settled after the walk
  // (batches 86-88). First the server entry files themselves and
  // their exported config.includedFiles (entry-relative patterns);
  // then the toml lists, with the [server] list dropped for a
  // directory whose entry file sets a complete includedFiles of
  // its own — the docs' replace rule. A functions list is never
  // replaced. The plain-package shape (no toml, no dependency)
  // never reaches here: no trigger, no registration.
  const registerIncluded = (baseDir, group, reasonFor) => {
    for (const codeFile of codeFiles) {
      const rel = toPosix(path.relative(baseDir, codeFile));
      if (!rel) continue;
      // A pattern that does not reach up with ../ only matches
      // files under its base directory — `**` in the entry config
      // is everything under netlify/server/, not the whole repo.
      const matched = group.include.find((pat) => (rel.startsWith('../') === pat.startsWith('../'))
        && netlifyGlobMatch(pat, rel));
      if (!matched) continue;
      if (group.exclude.some((pat) => netlifyGlobMatch(pat, rel))) continue;
      if (configEntryFiles.some((e) => e.file === codeFile)) continue;
      configEntryFiles.push({ kind: 'netlify-included', file: codeFile, reason: reasonFor(matched) });
    }
  };
  const serverConfigByDir = new Map(); // dir -> included | null
  for (const [dir, trigger] of netlifyServerTriggers) {
    const file = netlifyServerEntryFile(dir);
    if (!file) continue;
    if (!configEntryFiles.some((e) => e.file === file)) {
      configEntryFiles.push({
        kind: 'netlify-server',
        file,
        reason: `Netlify Server entry file (${trigger})`,
      });
    }
    serverConfigByDir.set(dir, netlifyInlineConfigIncludedFiles(readText(file)));
  }
  // Netlify Function inline config.includedFiles (batch 89): every
  // function entry file in the configured functions directory (the
  // three batch-85 shapes) may declare its own list, relative to
  // the function file. A complete inline list overrides the toml
  // included_files set for that function: its [functions."name"]
  // table never registers, and the global [functions] list only
  // registers while at least one function has no complete inline
  // list of its own (it still ships with that function). With no
  // function files at all the global list keeps registering, as
  // before — generated functions may live outside the checkout.
  const fnInlineByDir = new Map(); // toml dir -> { overridden, allOverridden, lists }
  for (const { dir, fnsDir } of netlifyFunctionDirs) {
    const entryFiles = codeFiles.filter((f) => path.dirname(f) === fnsDir || isNetlifyNestedEntry(f, fnsDir));
    const overridden = new Set();
    const lists = [];
    let allOverridden = entryFiles.length > 0;
    for (const file of entryFiles) {
      const parent = path.dirname(file);
      const name = parent === fnsDir
        ? path.basename(file).replace(/\.[^.]+$/, '')
        : path.basename(parent);
      const included = netlifyInlineConfigIncludedFiles(readText(file));
      if (!included || !included.complete) allOverridden = false;
      else overridden.add(name);
      if (included && (included.include.length || included.exclude.length)) {
        lists.push({ baseDir: parent, included });
      }
    }
    fnInlineByDir.set(dir, { overridden, allOverridden, lists });
  }
  for (const { dir, groups } of netlifyTomlIncluded) {
    const entryIncluded = serverConfigByDir.get(dir);
    const fnInline = fnInlineByDir.get(dir);
    for (const group of groups) {
      if (group.server && entryIncluded && entryIncluded.complete) continue;
      if (!group.server && fnInline) {
        if (group.fn && fnInline.overridden.has(group.fn)) continue;
        if (!group.fn && fnInline.allOverridden) continue;
      }
      registerIncluded(dir, group, (pat) => `Netlify included file (netlify.toml: ${group.source} = "${pat}")`);
    }
  }
  for (const { lists } of fnInlineByDir.values()) {
    for (const { baseDir, included } of lists) {
      registerIncluded(baseDir, included, (pat) => `Netlify included file (function config: includedFiles = "${pat}")`);
    }
  }
  for (const [dir, included] of serverConfigByDir) {
    if (!included || (!included.include.length && !included.exclude.length)) continue;
    const entryDir = path.join(dir, 'netlify', 'server');
    registerIncluded(entryDir, included, (pat) => `Netlify included file (server entry config: includedFiles = "${pat}")`);
  }
  // Nuxt framework-resolved entries (batch 114): registered after
  // the walk, when every nuxtDirs signal is known. The srcDir is
  // app/ when it holds a srcDir marker (a pages/components/
  // composables/middleware/plugins/layouts/utils/assets directory,
  // or an app.vue / error.vue / app.config.* file — the Nuxt 4
  // layout); a Nuxt 3 app/ holds only router.options, so it is
  // not a srcDir and the package root is. Everything registers as
  // exact files: middleware, plugins and modules at top-level and
  // */index only; the Nitro server directories and
  // components/global recursively. Only JS/TS files register:
  // Nuxt loads no other language from these paths.
  const nuxtSrcDir = (dir) => {
    const appDir = path.join(dir, 'app');
    try {
      if (!fs.statSync(appDir).isDirectory()) return dir;
    } catch (_) { return dir; }
    for (const name of NUXT_SRCDIR_MARKER_DIRS) {
      try {
        if (fs.statSync(path.join(appDir, name)).isDirectory()) return appDir;
      } catch (_) { /* marker absent — keep looking */ }
    }
    let names = [];
    try { names = fs.readdirSync(appDir); } catch (_) { return dir; }
    for (const name of names) {
      if (name === 'app.vue' || name === 'error.vue' || /^app\.config\./.test(name)) return appDir;
    }
    return dir;
  };
  const isNuxtTopOrIndex = (abs, baseDir) => {
    const rel = path.relative(baseDir, abs);
    if (!rel || rel.startsWith('..')) return false;
    const parts = rel.split(path.sep);
    if (parts.length === 1) return true;
    return parts.length === 2 && path.basename(abs, path.extname(abs)) === 'index';
  };
  // The packages and their resolved directories, for the
  // auto-import name credit in src/graph.js (batch 115): the name
  // map is built from parsed exports there, but the package gate,
  // the srcDir rule and the nuxt.config reading (batch 116) live
  // here, next to the entry registration they share.
  const nuxtPackages = [];
  const nuxtRecordByDir = new Map();
  // Batch 117: record building is a function, because a layer
  // root is a package record too — an extends target with no
  // nuxt.config and no nuxt dependency never enters nuxtDirs,
  // yet Nuxt loads its framework files exactly like an app's.
  const buildNuxtRecord = (dir) => {
    if (nuxtRecordByDir.has(dir)) return nuxtRecordByDir.get(dir);
    // Batch 116: the package's nuxt.config.* (when one exists) is
    // read before any directory resolves — srcDir / serverDir /
    // dir.* overrides move the conventional directories, and the
    // config names entry files of its own (modules, plugins,
    // serverHandlers). A package gated by its nuxt dependency
    // alone reads as the conventional defaults.
    const configFile = codeFiles.find((f) => path.dirname(f) === dir
      && /^nuxt\.config\./.test(path.basename(f))
      && NUXT_JS_EXTS.has(path.extname(f).toLowerCase())) || null;
    const cfg = configFile
      ? nuxtConfigValues(readText(configFile) || '', dir)
      : nuxtConfigValues('', dir);
    const srcDir = cfg.srcDir ? path.resolve(dir, cfg.srcDir) : nuxtSrcDir(dir);
    const serverDir = cfg.serverDir ? path.resolve(dir, cfg.serverDir) : path.join(dir, 'server');
    const sharedDir = path.join(dir, 'shared');
    const dirOf = (key, fallback) => (cfg.dir[key] ? path.resolve(srcDir, cfg.dir[key]) : fallback);
    const pagesDir = dirOf('pages', path.join(srcDir, 'pages'));
    const layoutsDir = dirOf('layouts', path.join(srcDir, 'layouts'));
    const middlewareDir = dirOf('middleware', path.join(srcDir, 'middleware'));
    const pluginsDir = dirOf('plugins', path.join(srcDir, 'plugins'));
    const appDir = dirOf('app', srcDir);
    // dir.modules is root-relative in the Nuxt 4 layout (modules/
    // sits beside server/); a Nuxt 3 app whose srcDir is a custom
    // directory keeps it under the srcDir. The root form wins
    // when both exist.
    let modulesDir = path.join(dir, 'modules');
    if (cfg.dir.modules) {
      const atRoot = path.resolve(dir, cfg.dir.modules);
      const atSrc = path.resolve(srcDir, cfg.dir.modules);
      let rootExists = false;
      try { rootExists = fs.statSync(atRoot).isDirectory(); } catch (_) { /* absent */ }
      modulesDir = rootExists ? atRoot : atSrc;
    }
    // Aliases (nuxt.com/docs/api/nuxt-config, alias): ~ and @ name
    // the srcDir, ~~ and @@ the rootDir, #shared and #server
    // their directories. Config `alias` entries override or
    // extend the defaults; their values resolve from the rootDir.
    const aliases = new Map([
      ['~~', dir], ['@@', dir], ['~', srcDir], ['@', srcDir],
      ['#shared', sharedDir], ['#server', serverDir],
    ]);
    for (const [key, spec] of cfg.aliases) {
      aliases.set(key, path.isAbsolute(spec) ? spec : path.resolve(dir, spec));
    }
    const aliasBase = (spec) => {
      // Longest alias key first, so ~~ wins over ~ and a custom
      // `images` key never eats a `~` specifier.
      const keys = [...aliases.keys()].sort((a, b) => b.length - a.length);
      for (const key of keys) {
        if (spec === key) return aliases.get(key);
        if (spec.startsWith(`${key}/`)) return path.join(aliases.get(key), spec.slice(key.length + 1));
      }
      return null;
    };
    const resolveNuxtFile = (spec, bases) => {
      if (!spec || /[\s${}]/.test(spec)) return null;
      const candidates = [];
      const aliased = aliasBase(spec);
      if (aliased) candidates.push(aliased);
      if (path.isAbsolute(spec)) candidates.push(spec);
      for (const base of bases) candidates.push(path.resolve(base, spec));
      for (const cand of candidates) {
        if (isCodeFile(cand) && fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
        for (const ext of ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']) {
          const file = cand + ext;
          if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
        }
        for (const ext of ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']) {
          const file = path.join(cand, `index${ext}`);
          if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
        }
      }
      return null;
    };
    // An imports.dirs spec is a directory or a glob over one:
    // '~/composables/**' scans recursively, a plain directory
    // scans its top level (the composables rule). The resolved
    // form is { dir, recursive } for the name credit in graph.js.
    const resolveScanDir = (spec) => {
      let recursive = false;
      let cleaned = String(spec || '').trim();
      if (cleaned.endsWith('/**')) { recursive = true; cleaned = cleaned.slice(0, -3); }
      else if (cleaned.endsWith('/*')) cleaned = cleaned.slice(0, -2);
      if (!cleaned || cleaned.includes('*')) return null;
      const aliased = aliasBase(cleaned);
      const abs = aliased || (path.isAbsolute(cleaned) ? cleaned : path.resolve(srcDir, cleaned));
      return { dir: abs, recursive };
    };
    const componentsDirs = cfg.componentsDirs === null
      ? [{ dir: path.join(srcDir, 'components'), prefix: '', pathPrefix: true, global: false }]
      : cfg.componentsDirs
        .map((entry) => {
          const resolved = resolveScanDir(entry.path);
          return resolved
            ? { dir: resolved.dir, prefix: entry.prefix, pathPrefix: entry.pathPrefix, global: entry.global }
            : null;
        })
        .filter(Boolean);
    // shared/utils + shared/types auto-import in both contexts
    // (nuxt.com/docs/directory-structure/shared) — on Nuxt 3 only
    // with future.compatibilityVersion: 4. The major comes from
    // the package's own nuxt dependency spec; a config-only
    // package has no spec and reads as current.
    let nuxtMajor = null;
    try {
      const pkgJson = JSON.parse(readText(path.join(dir, 'package.json')) || '{}');
      const spec = (pkgJson.dependencies && pkgJson.dependencies.nuxt)
        || (pkgJson.devDependencies && pkgJson.devDependencies.nuxt) || '';
      const major = String(spec).match(/(\d+)\s*\./);
      if (major) nuxtMajor = parseInt(major[1], 10);
    } catch (_) { /* no readable package.json — current */ }
    const sharedAutoImport = !(nuxtMajor === 3 && cfg.compatVersion !== 4);
    const record = {
      dir, srcDir, serverDir, sharedDir,
      pagesDir, layoutsDir, middlewareDir, pluginsDir, appDir, modulesDir,
      componentsDirs,
      importsDirs: cfg.importsDirs.map(resolveScanDir).filter(Boolean),
      nitroImportsDirs: cfg.nitroImportsDirs.map(resolveScanDir).filter(Boolean),
      autoImport: cfg.autoImport, scan: cfg.scan,
      serverAutoImport: cfg.serverAutoImport, serverScan: cfg.serverScan,
      aliases, sharedAutoImport,
      cfg, resolveNuxtFile, aliasBase,
      stack: [dir], layerDirs: [], topDir: dir,
      layerName: cfg.metaName || null,
      moduleImports: [], moduleServerImports: [], moduleComponents: [],
      serverScanDirs: [], serverScopeDirs: [serverDir], serverScopeFiles: [],
    };
    nuxtRecordByDir.set(dir, record);
    nuxtPackages.push(record);
    return record;
  };
  for (const dir of nuxtDirs) buildNuxtRecord(dir);
  // Nuxt layers (batch 117, measured in
  // hidden_files/nuxt-layers-modules-measure-2026-12-17/): a
  // layer is a partial Nuxt app whose framework files and
  // auto-import registries merge into the project extending it
  // (nuxt.com/docs/3.x/guide/going-further/layers). Layers
  // arrive two ways: auto-registered from the project's
  // layers/ directory (each subdirectory with a nuxt.config —
  // the config is what makes it a layer, so a config-less
  // layers/* directory registers nothing), and named in the
  // config's extends (local paths, [spec, options] pairs, and
  // workspace package names; a remote scheme like github:
  // names no local directory). An extends target needs no
  // config of its own to be a layer root — c12 loads it with
  // an empty config — so it becomes a record here even when
  // nuxtDirs never saw it. Layers extend layers: resolution
  // is transitive and cycle-guarded. The stack order is
  // project, auto layers, extends entries (Nuxt's priority
  // order); priority decides which same-name file Nuxt loads,
  // but credit goes to every same-name candidate (batch 115's
  // ruling — crediting both never deletes live code, and an
  // overridden layer file is still the layer package's live
  // code for its other consumers).
  const workspacePkgByName = new Map();
  for (const [d, m] of jsManifests) {
    if (m.name && !workspacePkgByName.has(m.name)) workspacePkgByName.set(m.name, d);
  }
  const statKind = (p) => {
    try { return fs.statSync(p).isDirectory() ? 'dir' : 'file'; } catch (_) { return null; }
  };
  const resolveLayerDir = (spec, fromRecord) => {
    const s = String(spec || '').trim();
    if (!s || /[\s${}]/.test(s)) return null;
    if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return null; // remote scheme (github:, https:, ...)
    // Local forms: ./ ../ / ~/ ~~/ @/ @@/ #... — a scoped
    // package name (@scope/layer) is NOT local: its second
    // character is not '/', so it falls to the workspace
    // branch below.
    if (/^(?:\.\.?\/|\/|~~?\/|@@?\/|#)/.test(s)) {
      const candidates = [];
      const aliased = fromRecord.aliasBase(s);
      if (aliased) candidates.push(aliased);
      if (path.isAbsolute(s)) candidates.push(s);
      candidates.push(path.resolve(fromRecord.dir, s));
      for (const cand of candidates) {
        const kind = statKind(cand);
        if (kind === 'dir') return cand;
        if (kind === 'file') return path.dirname(cand);
        for (const ext of ['.ts', '.js', '.mjs', '.cjs', '.mts', '.cts']) {
          if (statKind(cand + ext) === 'file') return path.dirname(cand);
        }
      }
      return null;
    }
    // A bare package name resolves through the workspace
    // manifests the walk saw (node_modules layers are not
    // walked, so they name no scannable directory).
    const parts = s.split('/');
    const nameLen = s.startsWith('@') ? 2 : 1;
    const pkgDir = workspacePkgByName.get(parts.slice(0, nameLen).join('/'));
    if (!pkgDir) return null;
    const sub = parts.slice(nameLen).join('/');
    if (sub) {
      const joined = path.join(pkgDir, sub);
      const kind = statKind(joined);
      if (kind === 'dir') return joined;
      if (kind === 'file') return path.dirname(joined);
    }
    return pkgDir;
  };
  const layerDirsOf = (record) => {
    const out = [];
    let names = [];
    try { names = fs.readdirSync(path.join(record.dir, 'layers')).sort(); } catch (_) { /* no layers/ */ }
    for (const name of names) {
      const layerDir = path.join(record.dir, 'layers', name);
      if (statKind(layerDir) !== 'dir') continue;
      let files = [];
      try { files = fs.readdirSync(layerDir); } catch (_) { continue; }
      if (!files.some((n) => /^nuxt\.config\./.test(n))) continue;
      out.push(layerDir);
      const layerRecord = buildNuxtRecord(layerDir);
      if (!layerRecord.layerName) layerRecord.layerName = name;
    }
    for (const spec of record.cfg.extends) {
      const layerDir = resolveLayerDir(spec, record);
      if (layerDir && layerDir !== record.dir && !out.includes(layerDir)) out.push(layerDir);
    }
    return out;
  };
  const layerQueue = [...nuxtPackages];
  const layersProcessed = new Set();
  while (layerQueue.length) {
    const record = layerQueue.shift();
    if (layersProcessed.has(record.dir)) continue;
    layersProcessed.add(record.dir);
    record.layerDirs = layerDirsOf(record);
    for (const layerDir of record.layerDirs) {
      const layerRecord = buildNuxtRecord(layerDir);
      if (!layersProcessed.has(layerDir)) layerQueue.push(layerRecord);
    }
  }
  for (const record of nuxtPackages) {
    const seen = new Set();
    const stack = [];
    const visit = (rec) => {
      if (seen.has(rec.dir)) return;
      seen.add(rec.dir);
      stack.push(rec.dir);
      for (const layerDir of rec.layerDirs) {
        const layerRecord = nuxtRecordByDir.get(layerDir);
        if (layerRecord) visit(layerRecord);
      }
    };
    visit(record);
    record.stack = stack;
  }
  // The merged alias map a record's files resolve imports
  // through: ~/ and @/ name the TOP consumer's srcDir (global
  // aliases in layer code resolve relative to the user's
  // project — the layers guide's explicit warning), #shared
  // and #server keep the record's own directories, config
  // aliases merge across the stack with the higher-priority
  // layer winning, and #layers/<name> names each named
  // layer's srcDir. The build-time map above stays for the
  // record's own config resolutions.
  for (const record of nuxtPackages) {
    const consumers = nuxtPackages.filter((p) => p !== record
      && p.stack.includes(record.dir) && !record.stack.includes(p.dir));
    consumers.sort((a, b) => (a.dir < b.dir ? -1 : 1));
    const top = consumers.length ? consumers[0] : record;
    record.topDir = top.dir;
    const aliases = new Map([
      ['~~', top.dir], ['@@', top.dir], ['~', top.srcDir], ['@', top.srcDir],
      ['#shared', record.sharedDir], ['#server', record.serverDir],
    ]);
    for (const memberDir of [...top.stack].reverse()) {
      const member = nuxtRecordByDir.get(memberDir);
      if (!member) continue;
      for (const [key, spec] of member.cfg.aliases) {
        aliases.set(key, path.isAbsolute(spec) ? spec : path.resolve(member.dir, spec));
      }
    }
    for (const memberDir of top.stack) {
      const member = nuxtRecordByDir.get(memberDir);
      if (member && member.layerName) aliases.set(`#layers/${member.layerName}`, member.srcDir);
    }
    record.aliases = aliases;
  }
  const registerNuxtRecord = (record) => {
    const {
      dir, srcDir, serverDir, pagesDir, layoutsDir, middlewareDir,
      pluginsDir, appDir, modulesDir, componentsDirs, cfg, resolveNuxtFile,
    } = record;
    const registerNuxtFile = (abs, label, allowVue) => {
      const ext = path.extname(abs).toLowerCase();
      if (!NUXT_JS_EXTS.has(ext) && !(allowVue && ext === '.vue')) return;
      if (configEntryFiles.some((e) => e.file === abs)) return;
      const rel = toPosix(path.relative(dir, abs));
      configEntryFiles.push({
        kind: 'nuxt',
        file: abs,
        reason: `Nuxt ${label} (${rel} is loaded by path)`,
      });
    };
    for (const [baseDir, label] of [[middlewareDir, 'route middleware'], [pluginsDir, 'plugin']]) {
      for (const f of codeFiles) {
        if (isNuxtTopOrIndex(f, baseDir)) registerNuxtFile(f, label);
      }
    }
    for (const f of codeFiles) {
      if (isNuxtTopOrIndex(f, modulesDir)) registerNuxtFile(f, 'local module');
    }
    for (const f of codeFiles) {
      const parent = path.dirname(f);
      if ((parent === appDir || parent === srcDir || parent === path.join(dir, 'app'))
        && /^router\.options\.[^.]+$/.test(path.basename(f))) {
        registerNuxtFile(f, 'router options');
      }
    }
    // The recursive directories register as exact files, not
    // configEntryDirs: the directory mechanism matches every code
    // language, but Nitro loads only JS/TS from server/ — a .py
    // file under server/api/ is ordinary dead code and must
    // surface. Enumerating the walked code files keeps the
    // JS/TS filter exact, the same shape Netlify included files
    // use.
    for (const sub of NUXT_SERVER_ENTRY_DIRS) {
      const baseDir = path.join(serverDir, sub);
      for (const f of codeFiles) {
        if (f.startsWith(baseDir + path.sep)) registerNuxtFile(f, `server/${sub} file`);
      }
    }
    // Batch 116: the .vue files Nuxt loads by path are entries
    // too — app.vue / error.vue at the srcDir, every page and
    // layout (dir.pages / dir.layouts resolved above), and
    // global components (components/global/ recursively, or a
    // whole components dir declared global). A component nobody
    // tags is not an entry: it surfaces as a dead file (the
    // .vue parse in src/parse-vue.js makes that provable).
    for (const f of codeFiles) {
      if (path.extname(f).toLowerCase() !== '.vue') continue;
      const parent = path.dirname(f);
      if (parent === srcDir && (path.basename(f) === 'app.vue' || path.basename(f) === 'error.vue')) {
        registerNuxtFile(f, 'app shell', true);
      } else if (f.startsWith(pagesDir + path.sep)) {
        registerNuxtFile(f, 'page', true);
      } else if (f.startsWith(layoutsDir + path.sep)) {
        registerNuxtFile(f, 'layout', true);
      }
    }
    for (const entry of componentsDirs) {
      const globalDir = entry.global ? entry.dir : path.join(entry.dir, 'global');
      for (const f of codeFiles) {
        if (f.startsWith(globalDir + path.sep)) registerNuxtFile(f, 'global component', true);
      }
    }
    // Batch 116: files the config names. A local module path
    // resolves from the rootDir (a bare package name names no
    // local file and registers nothing); a plugin src resolves
    // through the aliases, then the srcDir, then the rootDir; a
    // serverHandlers handler resolves from the rootDir.
    for (const spec of cfg.modules) {
      if (!/^(?:\.|~|@|#|\/)/.test(spec)) continue;
      const file = resolveNuxtFile(spec, [dir]);
      if (file) registerNuxtFile(file, 'config module');
    }
    for (const spec of cfg.plugins) {
      const file = resolveNuxtFile(spec, [srcDir, dir]);
      if (file) registerNuxtFile(file, 'config plugin');
    }
    for (const spec of cfg.serverHandlers) {
      const file = resolveNuxtFile(spec, [dir]);
      if (file) registerNuxtFile(file, 'server handler');
    }
  };
  for (const record of nuxtPackages) registerNuxtRecord(record);

  // Module runtime registrations applied (batch 117): entry
  // forms register exact files; name forms register into the
  // consuming packages. A consumer is a package whose
  // modules/ directory holds the module file, whose config
  // modules name it by local path, or whose config modules
  // name its package. A local module in the consumer's own
  // package credits by name, so an unused registration still
  // surfaces; a separate module package's registered files
  // are its public runtime surface (the Ember-addon ruling,
  // batch 65) and register as entries, as do a module's when
  // no consuming app is in the scan.
  const nuxtModulePackages = [];
  if (nuxtPackages.length > 0 || kitDepDirs.size > 0) {
    const manifestDirOf = (abs) => {
      let dir = path.dirname(abs);
      for (;;) {
        if (jsManifests.has(dir)) return dir;
        if (dir === absRoot || path.dirname(dir) === dir) return null;
        dir = path.dirname(dir);
      }
    };
    const resolveModuleFile = (resolved, consumer) => {
      if (!resolved) return null;
      const candidates = [];
      if (resolved.abs) candidates.push(resolved.abs);
      if (resolved.spec && consumer) {
        const aliased = consumer.aliasBase(resolved.spec);
        if (aliased) candidates.push(aliased);
      }
      for (const cand of candidates) {
        if (statKind(cand) === 'file') return cand;
        for (const ext of [...NUXT_JS_EXTS, '.vue']) {
          if (statKind(cand + ext) === 'file') return cand + ext;
        }
        for (const ext of [...NUXT_JS_EXTS, '.vue']) {
          const file = path.join(cand, `index${ext}`);
          if (statKind(file) === 'file') return file;
        }
      }
      return null;
    };
    const resolveModuleDir = (resolved, consumer) => {
      if (!resolved) return null;
      const candidates = [];
      if (resolved.abs) candidates.push(resolved.abs);
      if (resolved.spec && consumer) {
        const aliased = consumer.aliasBase(resolved.spec);
        if (aliased) candidates.push(aliased);
      }
      for (const cand of candidates) if (statKind(cand) === 'dir') return cand;
      return null;
    };
    const registerModuleEntry = (abs, label, moduleFile) => {
      const ext = path.extname(abs).toLowerCase();
      if (!NUXT_JS_EXTS.has(ext) && ext !== '.vue') return;
      if (configEntryFiles.some((e) => e.file === abs)) return;
      const rel = toPosix(path.relative(absRoot, abs));
      const moduleRel = toPosix(path.relative(absRoot, moduleFile));
      configEntryFiles.push({
        kind: 'nuxt',
        file: abs,
        reason: `Nuxt module ${label} (${rel} is registered by ${moduleRel})`,
      });
    };
    const registerModuleSurfaceDir = (dirAbs, recursive, label, moduleFile) => {
      for (const f of codeFiles) {
        const inside = recursive ? f.startsWith(dirAbs + path.sep) : isNuxtTopOrIndex(f, dirAbs);
        if (inside) registerModuleEntry(f, label, moduleFile);
      }
    };
    const serverRootOf = (p) => {
      let dir = statKind(p) === 'dir' ? p : path.dirname(p);
      for (;;) {
        if (path.basename(dir) === 'server') return dir;
        if (dir === absRoot || path.dirname(dir) === dir) break;
        dir = path.dirname(dir);
      }
      return statKind(p) === 'dir' ? p : path.dirname(p);
    };
    for (const f of codeFiles) {
      if (!NUXT_JS_EXTS.has(path.extname(f).toLowerCase())) continue;
      const text = readText(f);
      if (!text || (!text.includes('@nuxt/kit') && !text.includes('nuxt/kit'))) continue;
      const regs = nuxtModuleRegistrations(text, f);
      if (!regs) continue;
      let pm = manifestDirOf(f);
      if (!pm) {
        const containing = nuxtPackages
          .filter((p) => f.startsWith(p.dir + path.sep))
          .sort((a, b) => b.dir.length - a.dir.length)[0];
        pm = containing ? containing.dir : null;
      }
      const pmName = pm && jsManifests.get(pm) ? jsManifests.get(pm).name : '';
      const consumers = [];
      for (const record of nuxtPackages) {
        let consumer = f.startsWith(record.modulesDir + path.sep);
        if (!consumer) {
          for (const spec of record.cfg.modules) {
            if (/^(?:\.|~|@|#|\/)/.test(spec)) {
              const target = record.resolveNuxtFile(spec, [record.dir]);
              if (target && (target === f || (pm && manifestDirOf(target) === pm))) { consumer = true; break; }
            } else if (pmName && spec === pmName) { consumer = true; break; }
          }
        }
        if (consumer) consumers.push(record);
      }
      if (pm && consumers.length) {
        const existing = nuxtModulePackages.find((p) => p.dir === pm);
        if (existing) {
          for (const c of consumers) if (!existing.consumers.includes(c.dir)) existing.consumers.push(c.dir);
        } else {
          nuxtModulePackages.push({ dir: pm, consumers: consumers.map((c) => c.dir) });
        }
      }
      const creditConsumers = consumers.filter((c) => pm && c.dir === pm);
      const surface = consumers.length === 0 || consumers.some((c) => !pm || c.dir !== pm);
      const firstConsumer = consumers[0] || null;
      for (const entry of regs.entries) {
        const file = resolveModuleFile(entry.resolved, firstConsumer);
        if (!file) continue;
        registerModuleEntry(file, entry.label, f);
        if (entry.server) {
          for (const c of consumers) {
            c.serverScopeFiles.push(file);
            const root = serverRootOf(file);
            if (root && !c.serverScopeDirs.includes(root)) c.serverScopeDirs.push(root);
          }
        }
      }
      for (const imp of regs.imports) {
        const file = resolveModuleFile(imp.resolved, firstConsumer);
        if (!file) continue;
        if (surface) registerModuleEntry(file, 'runtime import', f);
        for (const c of creditConsumers) c.moduleImports.push({ name: imp.name, local: imp.local, file });
      }
      for (const imp of regs.serverImports) {
        const file = resolveModuleFile(imp.resolved, firstConsumer);
        if (!file) continue;
        if (surface) registerModuleEntry(file, 'runtime server import', f);
        for (const c of creditConsumers) c.moduleServerImports.push({ name: imp.name, local: imp.local, file });
        for (const c of consumers) {
          const root = serverRootOf(file);
          if (root && !c.serverScopeDirs.includes(root)) c.serverScopeDirs.push(root);
        }
      }
      for (const comp of regs.components) {
        const file = resolveModuleFile(comp.resolved, firstConsumer);
        if (!file) continue;
        if (surface) registerModuleEntry(file, 'runtime component', f);
        for (const c of creditConsumers) c.moduleComponents.push({ name: comp.name, exportName: comp.exportName, file });
      }
      for (const entry of regs.componentsDirs) {
        const dirAbs = resolveModuleDir(entry.resolved, firstConsumer);
        if (!dirAbs) continue;
        if (surface) registerModuleSurfaceDir(dirAbs, true, 'runtime component', f);
        for (const c of creditConsumers) {
          c.componentsDirs.push({ dir: dirAbs, prefix: entry.prefix, pathPrefix: entry.pathPrefix, global: entry.global });
        }
      }
      for (const resolved of regs.importsDirs) {
        const dirAbs = resolveModuleDir(resolved, firstConsumer);
        if (!dirAbs) continue;
        if (surface) registerModuleSurfaceDir(dirAbs, false, 'runtime import', f);
        for (const c of creditConsumers) c.importsDirs.push({ dir: dirAbs, recursive: false });
      }
      for (const resolved of regs.serverImportsDirs) {
        const dirAbs = resolveModuleDir(resolved, firstConsumer);
        if (!dirAbs) continue;
        if (surface) registerModuleSurfaceDir(dirAbs, false, 'runtime server import', f);
        for (const c of creditConsumers) c.nitroImportsDirs.push({ dir: dirAbs, recursive: false });
        for (const c of consumers) {
          const root = serverRootOf(dirAbs);
          if (root && !c.serverScopeDirs.includes(root)) c.serverScopeDirs.push(root);
        }
      }
      for (const resolved of regs.serverScanDirs) {
        const dirAbs = resolveModuleDir(resolved, firstConsumer);
        if (!dirAbs) continue;
        for (const sub of NUXT_SERVER_ENTRY_DIRS) {
          const baseDir = path.join(dirAbs, sub);
          for (const cf of codeFiles) {
            if (cf.startsWith(baseDir + path.sep)) registerModuleEntry(cf, `server/${sub} file`, f);
          }
        }
        if (surface) {
          registerModuleSurfaceDir(path.join(dirAbs, 'utils'), false, 'runtime server import', f);
          registerModuleSurfaceDir(path.join(dirAbs, 'types'), false, 'runtime server import', f);
        }
        for (const c of creditConsumers) c.serverScanDirs.push(dirAbs);
        for (const c of consumers) {
          if (!c.serverScopeDirs.includes(dirAbs)) c.serverScopeDirs.push(dirAbs);
        }
      }
    }
  }

  const isLibrary = Boolean(pkg && pkg.exports);

  // Package-boundary directories: every directory holding a package
  // manifest — a package.json, a named pyproject.toml / setup.py /
  // setup.cfg, or a Django manage.py. graph.js tries each ancestor
  // boundary as a Python import root (batch 57): a nested package's
  // absolute import (`from app.util import x` inside packages/plain-lib/)
  // resolves from its own package root, not only from the scan root.
  const manifestDirs = new Set([...jsManifests.keys(), ...pyManifests.keys(), ...manageDirs]);

  // Cross-package Python imports (batch 68): the workspace-package
  // index, built from the walk above — no extra filesystem reads.
  const pyWorkspacePackages = buildPyWorkspacePackages(allFiles, manifestDirs, pyPackageDirs);

  const kindCache = new Map();
  function fileKind(abs) {
    if (kindCache.has(abs)) return kindCache.get(abs);
    let kind = 'unknown';
    const ext = path.extname(abs).toLowerCase();
    let dir = path.dirname(abs);
    let sawPrivate = false;
    let exhausted = false;
    while (true) {
      if (ext === '.py' || ext === '.pyi') {
        if (pyManifests.has(dir)) {
          kind = pyManifests.get(dir).isLibrary ? 'library' : 'unknown';
          break;
        }
        if (manageDirs.has(dir)) { kind = 'app'; break; }
      } else if (jsManifests.has(dir)) {
        const m = jsManifests.get(dir);
        if (m.hasExports) { kind = 'library'; break; }
        if (m.isAppFramework || (!m.hasMain && m.hasAppDir)) { kind = 'app'; break; }
        if (m.isPrivate) { sawPrivate = true; }
        else { kind = 'unknown'; break; }
      }
      if (dir === absRoot || path.dirname(dir) === dir) { exhausted = true; break; }
      dir = path.dirname(dir);
    }
    if (kind === 'unknown' && sawPrivate && exhausted) kind = 'app';
    kindCache.set(abs, kind);
    return kind;
  }

  // Gradle resource roots (batch 142): apply the bare
  // reading's sourceSets operations now that every build
  // file has been read.
  registerGradleResources(bareGradleResourceState, '', bareGradleSourceState);
  // Declared main roots per module (batch 143), for main-class
  // preference in the manifest registration below: Maven roots
  // from every reading so far, Gradle roots from the bare
  // reading. CI-invocation roots union into the final
  // classification later; a preference they would add can
  // only narrow a registration the heuristic already made
  // (fail-open), so the bare roots suffice here.
  const bareGradleRoots = new Map();
  for (const d of new Set([...gradleProjectDirs, ...bareGradleSourceState.keys()])) {
    bareGradleRoots.set(d, gradleProjectSourceRoots(bareGradleSourceState.get(d), d));
  }
  const mainRootsForModule = (moduleDir) => {
    const roots = [];
    const ms = mavenSourceSink.get(moduleDir);
    if (ms) roots.push(...ms.main);
    const gr = bareGradleRoots.get(moduleDir);
    if (gr) roots.push(...gr.main);
    return roots.length ? roots : undefined;
  };
  // Checked-in manifest files (batch 140): a MANIFEST.MF the
  // build ships without any plugin configuration naming it —
  // under src/main/resources (or src/main/webapp), where the
  // resources step copies it into the archive and the archiver
  // merges its entries, or at a module root's META-INF (the
  // Eclipse/OSGi shape, and the plain `jar cfm` shape at the
  // scan root). Its launch attributes name classes the JVM or
  // the OSGi framework starts by name. A manifest anywhere else
  // (docs, src/test/resources) is not shipped and registers
  // nothing. Classes resolve inside the manifest's own module
  // (the nearest pom/Gradle/Ant directory), so one module's
  // manifest never keeps a sibling module's same-named class.
  // A Maven module's resources manifest may carry ${...} values
  // the resources filtering step substitutes, so the module's
  // effective properties substitute here too (fail-open: a
  // registration can only hide a REVIEW). A .bnd instruction
  // file at a module root is the same shape in bnd syntax.
  // Batch 142: a Maven or Gradle module's resources manifest
  // registers through its effective resource roots
  // (mavenEntries / registerGradleResources), never through
  // this shape alone — a replaced or excluded default root
  // ships no manifest. The shape still registers for
  // modules with neither build system (Ant-only and
  // build-file-free layouts keep batch 140's reading), and
  // the module-root shape is independent of resource roots
  // in every module. Batch 147: the webapp shape follows
  // the same rule — a Maven or Gradle module's webapp
  // surface registers through its effective war
  // configuration (warSourceDirectory / webAppDirName /
  // webXml), so a moved directory's stale default, or a
  // non-war module's src/main/webapp, ships nothing; a
  // module with neither build system keeps the default
  // shape, descriptor and served files included.
  {
    const altPomDirs = new Set([...mavenAltPomModes.keys()].map((f) => path.dirname(f)));
    const mavenPropsCache = new Map();
    const mavenSubstituteFor = (moduleDir) => {
      if (!mavenPropsCache.has(moduleDir)) {
        let substitute = (s) => String(s || '');
        const pomFile = path.join(moduleDir, 'pom.xml');
        if (mavenAllFileSet.has(pomFile)) {
          const props = new Map();
          for (const a of [...mavenAncestors(pomFile)].reverse()) {
            for (const [k, v] of mavenPomProperties(stripPomXml(a.text))) props.set(k, v);
          }
          for (const [k, v] of mavenPomProperties(stripPomXml(readText(pomFile)))) props.set(k, v);
          substitute = (s) => String(s || '').replace(/\$\{([^}]+)\}/g, (whole, name) => {
            if (name === 'project.basedir' || name === 'basedir' || name === 'pom.basedir') return moduleDir;
            return props.has(name) ? props.get(name) : whole;
          });
        }
        mavenPropsCache.set(moduleDir, substitute);
      }
      return mavenPropsCache.get(moduleDir);
    };
    const registerManifestLaunches = (launches, moduleDir, source) => {
      if (!launches.length) return;
      const substitute = mavenSubstituteFor(moduleDir);
      const scoped = codeFiles.filter((cf) => (nearestJvmModuleDir(cf) || absRoot) === moduleDir);
      for (const { attr, fqcn } of launches) {
        const resolved = substitute(fqcn).trim();
        for (const file of resolveJavaMainClass(moduleDir, resolved, scoped, mainRootsForModule(moduleDir))) {
          noteBuildEntry({ file, reason: `${source} <${attr}>`, mainClass: resolved });
        }
      }
    };
    for (const f of allFiles) {
      const base = path.basename(f);
      if (base === 'MANIFEST.MF') {
        const rel = toPosix(path.relative(absRoot, f));
        const parts = rel.split('/');
        let moduleDir = null;
        let shape = '';
        for (let i = 0; i + 4 < parts.length; i++) {
          if (parts[i] === 'src' && parts[i + 1] === 'main'
            && (parts[i + 2] === 'resources' || parts[i + 2] === 'webapp')
            && parts[i + 3] === 'META-INF' && i + 4 === parts.length - 1) {
            moduleDir = i === 0 ? absRoot : path.join(absRoot, ...parts.slice(0, i));
            shape = `src/main/${parts[i + 2]}`;
            break;
          }
        }
        if (!moduleDir && path.basename(path.dirname(f)) === 'META-INF') {
          const grand = path.dirname(path.dirname(f));
          if (jvmModuleDirs.has(grand) || grand === absRoot) {
            moduleDir = grand;
            shape = 'module root';
          }
        }
        if (!moduleDir) continue;
        // A Maven/Gradle module's resources manifest is
        // gated on its effective resource roots (batch 142),
        // and its webapp manifest on its effective war
        // configuration (batch 147).
        if ((shape === 'src/main/resources' || shape === 'src/main/webapp')
          && (mavenModuleDirs.has(moduleDir) || altPomDirs.has(moduleDir) || gradleProjectDirs.has(moduleDir))) continue;
        registerManifestLaunches(manifestLaunchClasses(readText(f)), moduleDir, `MANIFEST.MF (${shape})`);
        const scValue = mavenSubstituteFor(moduleDir)(serviceComponentHeaderValue(readText(f))).trim();
        if (scValue) {
          osgiHeaders.push({ moduleDir, value: scValue, label: `MANIFEST.MF (${shape})`, kind: 'manifest' });
        }
      } else if (base.endsWith('.bnd')) {
        const dir = path.dirname(f);
        if (!jvmModuleDirs.has(dir)) continue;
        registerManifestLaunches(manifestLaunchClasses(readText(f), true), dir, `${base} (bnd instructions)`);
        const scValue = serviceComponentHeaderValue(readText(f), true).trim();
        if (scValue) {
          osgiHeaders.push({ moduleDir: dir, value: scValue, label: `${base} (bnd instructions)`, kind: 'instruction' });
        }
        if (dsAnnotationsInherit(readText(f))) dsInheritDirs.add(dir);
      }
    }
    // The no-build webapp surface (batch 147): a module
    // with neither Maven nor Gradle keeps the default
    // src/main/webapp shape whole — its WEB-INF/web.xml
    // descriptor classes and its served code files
    // register beside the manifest above.
    const shapeWebapps = new Map(); // webappDir -> moduleDir
    for (const f of [...allFiles, ...codeFiles]) {
      const rel = toPosix(path.relative(absRoot, f));
      const parts = rel.split('/');
      for (let i = 0; i + 2 < parts.length; i++) {
        if (parts[i] === 'src' && parts[i + 1] === 'main' && parts[i + 2] === 'webapp') {
          const moduleDir = i === 0 ? absRoot : path.join(absRoot, ...parts.slice(0, i));
          if (mavenModuleDirs.has(moduleDir) || altPomDirs.has(moduleDir)
            || gradleProjectDirs.has(moduleDir)) break;
          shapeWebapps.set(path.join(moduleDir, 'src', 'main', 'webapp'), moduleDir);
          break;
        }
      }
    }
    for (const [webappDir, moduleDir] of shapeWebapps) {
      const scoped = codeFiles.filter((cf) => (nearestJvmModuleDir(cf) || absRoot) === moduleDir);
      for (const e of webappEntries({
        webappDir,
        webXmlFiles: [],
        label: 'src/main/webapp',
        fileReason: 'webapp (src/main/webapp)',
        codeFiles,
        allFileSet: new Set(allFiles),
        substitute: mavenSubstituteFor(moduleDir),
        resolveClass: (fqcn) => resolveJavaMainClass(moduleDir, fqcn, scoped, mainRootsForModule(moduleDir)),
        includes: [],
        excludes: [],
        excludeDirs: [],
        metadataCompleteDir: moduleDir,
      })) noteBuildEntry(e);
    }
    // Checked-in web fragments (batch 149): the same
    // shipped shapes as the services files below — a
    // module-root META-INF/web-fragment.xml (the plain jar
    // shape) registers in every module, and a
    // src/main/resources fragment only where neither Maven
    // nor Gradle decides shipping through resource roots.
    // Its classes register like web.xml classes; its
    // metadata-complete gates annotation scanning.
    for (const f of allFiles) {
      if (path.basename(f) !== 'web-fragment.xml'
        || path.basename(path.dirname(f)) !== 'META-INF') continue;
      const rel = toPosix(path.relative(absRoot, f));
      const parts = rel.split('/');
      let moduleDir = null;
      let label = '';
      const grand = path.dirname(path.dirname(f));
      if (jvmModuleDirs.has(grand) || grand === absRoot) {
        moduleDir = grand;
        label = 'module root';
      } else {
        for (let i = 0; i + 4 < parts.length; i++) {
          if (parts[i] === 'src' && parts[i + 1] === 'main'
            && parts[i + 2] === 'resources' && parts[i + 3] === 'META-INF'
            && i + 4 === parts.length - 1) {
            const dir = i === 0 ? absRoot : path.join(absRoot, ...parts.slice(0, i));
            if (mavenModuleDirs.has(dir) || altPomDirs.has(dir)
              || gradleProjectDirs.has(dir)) break;
            moduleDir = dir;
            label = 'src/main/resources';
            break;
          }
        }
      }
      if (!moduleDir) continue;
      const substitute = mavenSubstituteFor(moduleDir);
      const ftext = readText(f);
      if (webXmlMetadataComplete(substitute(ftext))) {
        metadataCompleteDirs.add(moduleDir);
      }
      const scoped = codeFiles.filter((cf) => (nearestJvmModuleDir(cf) || absRoot) === moduleDir);
      for (const { tag, fqcn } of webXmlClasses(ftext)) {
        const resolved = substitute(fqcn).trim();
        if (!resolved || resolved.includes('${')) continue;
        for (const file of resolveJavaMainClass(moduleDir, resolved, scoped, mainRootsForModule(moduleDir))) {
          noteBuildEntry({ file, reason: `web-fragment.xml (<${tag}> in ${label})`, mainClass: resolved });
        }
      }
    }
    // Checked-in DS descriptors in the shapes a build
    // ships without resource-root configuration naming
    // them: a module-root OSGI-INF/*.xml (the Eclipse PDE
    // bundle shape, shipped by build.properties) in every
    // module, and a src/main/resources/OSGI-INF/*.xml only
    // where neither Maven nor Gradle decides shipping
    // through resource roots. Registration still needs a
    // Service-Component header naming the shipped path.
    for (const f of allFiles) {
      if (!f.toLowerCase().endsWith('.xml')
        || path.basename(path.dirname(f)) !== 'OSGI-INF') continue;
      const rel = toPosix(path.relative(absRoot, f));
      const parts = rel.split('/');
      let moduleDir = null;
      let label = '';
      const grand = path.dirname(path.dirname(f));
      if (jvmModuleDirs.has(grand) || grand === absRoot) {
        moduleDir = grand;
        label = 'module root';
      } else {
        for (let i = 0; i + 4 < parts.length; i++) {
          if (parts[i] === 'src' && parts[i + 1] === 'main'
            && parts[i + 2] === 'resources' && parts[i + 3] === 'OSGI-INF'
            && i + 4 === parts.length - 1) {
            const dir = i === 0 ? absRoot : path.join(absRoot, ...parts.slice(0, i));
            if (mavenModuleDirs.has(dir) || altPomDirs.has(dir)
              || gradleProjectDirs.has(dir)) break;
            moduleDir = dir;
            label = 'src/main/resources';
            break;
          }
        }
      }
      if (!moduleDir) continue;
      const components = osgiComponentDescriptors(readText(f));
      if (!components.length) continue;
      const substitute = mavenSubstituteFor(moduleDir);
      osgiDescriptors.push({
        moduleDir,
        shipped: `OSGI-INF/${path.basename(f)}`,
        label,
        components: components.map((c) => ({
          impl: substitute(c.impl).trim(),
          members: c.members,
          services: c.services.map((v) => substitute(v).trim()),
        })),
      });
    }
    // Checked-in Spring imports, replacements,
    // spring.factories, aot.factories and spring.handlers
    // files: the same
    // shipped shapes
    // as the web fragments
    // above — a module-root META-INF/spring/...imports
    // (the plain jar shape) registers in every module, and
    // a src/main/resources one only where neither Maven
    // nor Gradle decides shipping through resource roots.
    // A test-resources or docs copy ships in no artifact
    // Boot reads and registers nothing.
    for (const f of allFiles) {
      const isFactories = path.basename(f) === 'spring.factories'
        && path.basename(path.dirname(f)) === 'META-INF';
      const isHandlers = path.basename(f) === 'spring.handlers'
        && path.basename(path.dirname(f)) === 'META-INF';
      const isAotFactories = path.basename(f) === 'aot.factories'
        && path.basename(path.dirname(f)) === 'spring'
        && path.basename(path.dirname(path.dirname(f))) === 'META-INF';
      const isReplacements = path.basename(f) === 'org.springframework.boot.autoconfigure.AutoConfiguration.replacements'
        && path.basename(path.dirname(f)) === 'spring'
        && path.basename(path.dirname(path.dirname(f))) === 'META-INF';
      const importsAnnotation = springImportsAnnotation(
        `META-INF/spring/${path.basename(f)}`);
      if (!isFactories && !isHandlers && !isAotFactories && !isReplacements
        && (!importsAnnotation
          || path.basename(path.dirname(f)) !== 'spring'
          || path.basename(path.dirname(path.dirname(f))) !== 'META-INF')) continue;
      const rel = toPosix(path.relative(absRoot, f));
      const parts = rel.split('/');
      let moduleDir = null;
      let label = '';
      const grand = (isFactories || isHandlers)
        ? path.dirname(path.dirname(f))
        : path.dirname(path.dirname(path.dirname(f)));
      if (jvmModuleDirs.has(grand) || grand === absRoot) {
        moduleDir = grand;
        label = 'module root';
      } else {
        for (let i = 0; i + 4 < parts.length; i++) {
          if (parts[i] === 'src' && parts[i + 1] === 'main'
            && parts[i + 2] === 'resources' && parts[i + 3] === 'META-INF'
            && ((isFactories || isHandlers)
              ? i + 4 === parts.length - 1
              : parts[i + 4] === 'spring' && i + 5 === parts.length - 1)) {
            const dir = i === 0 ? absRoot : path.join(absRoot, ...parts.slice(0, i));
            if (mavenModuleDirs.has(dir) || altPomDirs.has(dir)
              || gradleProjectDirs.has(dir)) break;
            moduleDir = dir;
            label = 'src/main/resources';
            break;
          }
        }
      }
      if (!moduleDir) continue;
      const substitute = mavenSubstituteFor(moduleDir);
      const scoped = codeFiles.filter((cf) => (nearestJvmModuleDir(cf) || absRoot) === moduleDir);
      if (isFactories) {
        for (const { key, name } of springFactoriesClasses(readText(f))) {
          const resolved = substitute(name).trim();
          if (!resolved || resolved.includes('${')) continue;
          for (const file of resolveJavaMainClass(moduleDir, resolved, scoped, mainRootsForModule(moduleDir))) {
            noteBuildEntry({ file, reason: `Spring factories registration (${key} in spring.factories in ${label})`, mainClass: resolved, factoriesClass: resolved });
          }
        }
        continue;
      }
      if (isAotFactories) {
        for (const { key, name } of springAotFactoriesClasses(readText(f))) {
          const resolved = substitute(name).trim();
          if (!resolved || resolved.includes('${')) continue;
          for (const file of resolveJavaMainClass(moduleDir, resolved, scoped, mainRootsForModule(moduleDir))) {
            noteBuildEntry({ file, reason: `Spring AOT factories registration (${key} in aot.factories in ${label})`, mainClass: resolved, factoriesClass: resolved });
          }
        }
        continue;
      }
      if (isHandlers) {
        for (const { namespace, name } of springHandlersClasses(readText(f))) {
          const resolved = substitute(name).trim();
          if (!resolved || resolved.includes('${')) continue;
          for (const file of resolveJavaMainClass(moduleDir, resolved, scoped, mainRootsForModule(moduleDir))) {
            noteBuildEntry({ file, reason: `Spring namespace handler (${namespace} in spring.handlers in ${label})`, mainClass: resolved, factoriesClass: resolved });
          }
        }
        continue;
      }
      if (isReplacements) {
        for (const name of springReplacementClasses(readText(f))) {
          const resolved = substitute(name).trim();
          if (!resolved || resolved.includes('${')) continue;
          for (const file of resolveJavaMainClass(moduleDir, resolved, scoped, mainRootsForModule(moduleDir))) {
            noteBuildEntry({ file, reason: `Spring Boot auto-configuration replacement (AutoConfiguration.replacements in ${label})`, mainClass: resolved });
          }
        }
        continue;
      }
      for (const name of springImportsClasses(readText(f))) {
        const resolved = substitute(name).trim();
        if (!resolved || resolved.includes('${')) continue;
        for (const file of resolveJavaMainClass(moduleDir, resolved, scoped, mainRootsForModule(moduleDir))) {
          noteBuildEntry({ file, reason: `${springImportsReasonHead(importsAnnotation)} in ${label})`, mainClass: resolved });
        }
      }
    }
    // Checked-in native-image configs: the same shipped
    // shapes as the Spring registries above — a module-root
    // META-INF/native-image/... config (the plain jar shape)
    // registers in every module, and a src/main/resources
    // one only where neither Maven nor Gradle decides
    // shipping through resource roots. The config may sit
    // directly under META-INF/native-image or in
    // subdirectories below it.
    for (const f of allFiles) {
      const rel = toPosix(path.relative(absRoot, f));
      const parts = rel.split('/');
      const metaIdx = parts.indexOf('META-INF');
      if (metaIdx < 0) continue;
      const kind = nativeImageConfigKind(parts.slice(metaIdx).join('/'));
      if (!kind) continue;
      let moduleDir = null;
      let label = '';
      const before = parts.slice(0, metaIdx);
      if (before.length >= 3
        && before[before.length - 3] === 'src'
        && before[before.length - 2] === 'main'
        && before[before.length - 1] === 'resources') {
        const dirParts = before.slice(0, -3);
        const dir = dirParts.length ? path.join(absRoot, ...dirParts) : absRoot;
        if (!mavenModuleDirs.has(dir) && !altPomDirs.has(dir)
          && !gradleProjectDirs.has(dir)) {
          moduleDir = dir;
          label = 'src/main/resources';
        }
      } else {
        const dir = before.length ? path.join(absRoot, ...before) : absRoot;
        if (jvmModuleDirs.has(dir) || dir === absRoot) {
          moduleDir = dir;
          label = 'module root';
        }
      }
      if (!moduleDir) continue;
      const substitute = mavenSubstituteFor(moduleDir);
      const scoped = codeFiles.filter((cf) => (nearestJvmModuleDir(cf) || absRoot) === moduleDir);
      for (const entry of nativeImageClasses(readText(f), kind,
        nativeImageArgFileContext(f, parts.slice(metaIdx).join('/')))) {
        const resolved = substitute(entry.name).trim();
        if (!resolved || resolved.includes('${')) continue;
        for (const file of resolveJavaMainClass(moduleDir, resolved, scoped, mainRootsForModule(moduleDir))) {
          noteBuildEntry({ file, reason: `${nativeImageReasonHead(kind)} in ${label})`, mainClass: resolved, nativeImage: entry });
        }
      }
    }
    // Checked-in services files (batch 148): the shapes a
    // build ships without resource-root configuration
    // naming them, mirroring the manifest shapes above. A
    // module-root META-INF/services file is the Eclipse/
    // OSGi bundle shape (and the plain `jar` shape at the
    // scan root) and registers in every module, like the
    // module-root manifest. A src/main/resources services
    // file registers only for a module with neither Maven
    // nor Gradle — those modules' effective resource
    // roots already decided (batch 142), so a replaced or
    // excluded default root ships nothing. A
    // src/test/resources services file in such a module
    // names test-classpath providers. Anywhere else
    // (docs, a nested testservices directory no build
    // adds to the classpath) registers nothing: until
    // this batch the JVM cascade seeded providers from
    // every META-INF/services path in the scan, shipped
    // or not, matched by simple name across modules.
    for (const f of allFiles) {
      const rel = toPosix(path.relative(absRoot, f));
      const parts = rel.split('/');
      if (parts.length < 3 || parts[parts.length - 3] !== 'META-INF'
        || parts[parts.length - 2] !== 'services') continue;
      const iface = parts[parts.length - 1];
      let moduleDir = null;
      let kind = null;
      let label = '';
      if (parts.length === 3) {
        moduleDir = absRoot; kind = 'main'; label = 'module root';
      } else {
        // <module>/META-INF/services/<iface>
        const grand = path.dirname(path.dirname(path.dirname(f)));
        if (jvmModuleDirs.has(grand)) { moduleDir = grand; kind = 'main'; label = 'module root'; }
      }
      if (!moduleDir) {
        for (let i = 0; i + 5 < parts.length; i++) {
          if (parts[i] === 'src' && (parts[i + 1] === 'main' || parts[i + 1] === 'test')
            && parts[i + 2] === 'resources' && parts[i + 3] === 'META-INF'
            && parts[i + 4] === 'services' && i + 5 === parts.length - 1) {
            const dir = i === 0 ? absRoot : path.join(absRoot, ...parts.slice(0, i));
            if (mavenModuleDirs.has(dir) || altPomDirs.has(dir)
              || gradleProjectDirs.has(dir)) break;
            moduleDir = dir;
            kind = parts[i + 1] === 'main' ? 'main' : 'test';
            label = `src/${parts[i + 1]}/resources`;
            break;
          }
        }
      }
      if (!moduleDir) continue;
      const substitute = mavenSubstituteFor(moduleDir);
      const scoped = codeFiles.filter((cf) => (nearestJvmModuleDir(cf) || absRoot) === moduleDir);
      for (const line of readText(f).split(/\r?\n/)) {
        const name = substitute(line.replace(/#.*$/, '').trim()).trim();
        if (!name || name.includes('${')) continue;
        for (const file of resolveJavaMainClass(moduleDir, name, scoped, mainRootsForModule(moduleDir))) {
          if (kind === 'main') {
            noteBuildEntry({ file, reason: `ServiceLoader provider (META-INF/services/${iface} in ${label})`, mainClass: name });
          } else {
            noteBuildEntry({ file, reason: `ServiceLoader test provider (META-INF/services/${iface} in ${label})`, testServiceClass: name });
          }
        }
      }
    }
    // JPMS service providers (batch 150): a modular jar's
    // module-info `provides <service> with <provider>`
    // directive is the module system's META-INF/services —
    // ServiceLoader instantiates the provider by name from
    // the module descriptor, no services file needed. No
    // reader looked at it, so a provider named only there
    // graded like the no-services control (measured on
    // hidden_files/provider-registration-2026-12-22/: 11
    // findings against the 7-finding shipped-services
    // control; junit5's engine/console/launcher modules
    // all declare provides directives). Only a descriptor
    // the build compiles registers: under a declared main
    // source root, in the default src/main/java (or
    // java9-style multi-release / jvmMain) layout, or at
    // the module's src/ or root (the guava shape). A
    // descriptor under docs/ or src/test/ ships in no
    // artifact and registers nothing; `uses` names a
    // consumer, never a provider. Providers resolve inside
    // the descriptor's own module, like every other
    // registration here; a nested provider
    // (com.example.Outer.Inner) resolves to the outer
    // file with the inner class named.
    for (const f of allFiles) {
      if (path.basename(f) !== 'module-info.java') continue;
      // The module a descriptor belongs to is read from its
      // layout first: <module>/src/main/java/module-info.java
      // (or src/module-info.java) names its module even when
      // no build file marks the directory — junit5's
      // subprojects carry renamed build files, so the
      // nearest-build-file walk lands on the root and the
      // layout is the only module signal. A descriptor with
      // no such layout registers only at a JVM module's root
      // or under its declared main roots.
      const parts = toPosix(path.relative(absRoot, f)).split('/');
      let moduleDir = null;
      if (parts.length >= 4 && parts[parts.length - 4] === 'src'
        && (parts[parts.length - 3] === 'main' || parts[parts.length - 3] === 'jvmMain')) {
        moduleDir = parts.length === 4 ? absRoot
          : path.join(absRoot, ...parts.slice(0, -4));
      } else if (parts.length >= 2 && parts[parts.length - 2] === 'src') {
        moduleDir = parts.length === 2 ? absRoot
          : path.join(absRoot, ...parts.slice(0, -2));
      } else {
        const nearest = nearestJvmModuleDir(f) || absRoot;
        const relToModule = toPosix(path.relative(nearest, f));
        const mainRoots = mainRootsForModule(nearest) || [];
        if (relToModule === 'module-info.java' || mainRoots.includes(path.dirname(f))) {
          moduleDir = nearest;
        }
      }
      if (!moduleDir) continue;
      const text = readText(f)
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/\/\/[^\n]*/g, ' ');
      const scoped = codeFiles.filter((cf) => {
        if (!cf.startsWith(moduleDir + path.sep)) return false;
        const nearest = nearestJvmModuleDir(cf) || absRoot;
        // A file whose nearest build module is an ancestor of
        // this module (renamed build files again) still
        // belongs to the layout module; a nearer sibling
        // module's files never do.
        return nearest === moduleDir || moduleDir.startsWith(nearest + path.sep);
      });
      for (const m of text.matchAll(/\bprovides\s+([\w$]+(?:\.[\w$]+)*)\s+with\s+([\w$.,\s]+?);/g)) {
        const service = m[1];
        for (const rawProvider of m[2].split(',')) {
          const provider = rawProvider.trim();
          if (!/^[\w$]+(\.[\w$]+)+$/.test(provider)) continue;
          let resolved = [];
          let candidate = provider;
          while (candidate.includes('.')) {
            resolved = resolveJavaMainClass(moduleDir, candidate, scoped, mainRootsForModule(moduleDir));
            if (resolved.length) break;
            candidate = candidate.slice(0, candidate.lastIndexOf('.'));
          }
          for (const file of resolved) {
            noteBuildEntry({
              file,
              reason: `JPMS service provider (module-info provides ${service} with ${provider})`,
              mainClass: provider,
            });
          }
        }
      }
    }
  }

  const entries = new Map();
  // A file under pages/ or app/ is a Next.js route (an entry point)
  // only when its nearest package is a Next.js app (batch 55) —
  // otherwise those directories hold ordinary code, and their dead
  // files must surface. The nearest package boundary is the nearest
  // ancestor directory with a package.json; a directory holding a
  // next.config.* file with no package.json is a boundary of its own
  // (batch 54's config-only control). A package.json dir wins over a
  // config file above it: the nearer package is the file's package.
  // The same walk answers the routes/ gate (batch 56) against
  // routeDirs: a file under routes/ is a framework route only when
  // its nearest package declares a route framework.
  const isFrameworkDirForFile = (abs, dirs) => {
    let dir = path.dirname(abs);
    for (;;) {
      if (jsManifests.has(dir)) return dirs.has(dir);
      if (dirs.has(dir)) return true;
      if (dir === absRoot || path.dirname(dir) === dir) return false;
      dir = path.dirname(dir);
    }
  };
  // Gatsby registrations (batch 119): every file Gatsby loads by
  // path in a Gatsby package registers as an exact config-entry
  // file under the 'gatsby' kind, with its registration kind
  // recorded in gatsbyEntryKinds so frameworks/gatsby.json can
  // keep only the exports the framework resolves in that kind.
  // The composition is read from each package's exported
  // gatsby-config: plugins resolve by name to plugins/<name> or
  // a workspace package, by path or require.resolve to that
  // directory, and recurse into their own configs (themes
  // compose the same way). A package under another Gatsby
  // package's plugins/ directory that no config names gets no
  // base registrations — Gatsby has no local-plugin
  // auto-detection, so an unregistered plugin is dead code.
  const gatsbyEntryKinds = new Map(); // file -> registration kind
  const gatsbyShadowExports = new Map(); // shadow file -> Set of kept export names, or 'all'
  if (gatsbyDirs.size > 0) {
    const codeFileSet = new Set(codeFiles);
    const registerGatsbyFile = (abs, kind, reason) => {
      if (!codeFileSet.has(abs)) return;
      if (!configEntryFiles.some((x) => x.file === abs)) {
        configEntryFiles.push({ kind: 'gatsby', file: abs, reason });
      }
      if (!gatsbyEntryKinds.has(abs)) gatsbyEntryKinds.set(abs, kind);
    };
    const filesUnder = (dirAbs) => codeFiles.filter((f) => f.startsWith(dirAbs + path.sep));
    const isGatsbyPageFile = (abs, pageExts) => {
      const base = path.basename(abs);
      if (base.startsWith('.')) return false;
      if (/\.(test|spec)\.[^.]+$/.test(base)) return false;
      return pageExts.includes(path.extname(abs).toLowerCase());
    };
    const resolveBareComponent = (arg) => {
      const parts = arg.split('/');
      const nameLen = arg.startsWith('@') ? 2 : 1;
      const pkgDir = workspacePkgByName.get(parts.slice(0, nameLen).join('/'));
      if (pkgDir) {
        const hit = resolveGatsbyComponent(path.join(pkgDir, ...parts.slice(nameLen)));
        if (hit) return hit;
      }
      return resolveGatsbyComponent(path.join(absRoot, 'node_modules', arg));
    };
    const gatsbyConfigFileOf = (dir) => {
      if (gatsbyConfigByDir.has(dir)) return gatsbyConfigByDir.get(dir);
      for (const f of codeFiles) {
        if (path.dirname(f) === dir && GATSBY_CONFIG_FILE.test(path.basename(f))) return f;
      }
      return null;
    };
    const resolveGatsbyPlugin = (resolve, configDir) => {
      // Returns { dir|null, name }: dir null for an external
      // plugin whose source is not on disk (its name still
      // drives theme shadowing).
      if (resolve.form === 'name') {
        const local = path.join(configDir, 'plugins', resolve.value);
        if (statKind(local) === 'dir') return { dir: local, name: resolve.value };
        const ws = workspacePkgByName.get(resolve.value);
        if (ws) return { dir: ws, name: resolve.value };
        return { dir: null, name: resolve.value };
      }
      const raw = resolve.form === 'requireResolve' && !resolve.value.startsWith('.') && !path.isAbsolute(resolve.value)
        ? null
        : path.resolve(configDir, resolve.value);
      if (!raw) return resolveGatsbyPlugin({ form: 'name', value: resolve.value }, configDir);
      if (statKind(raw) === 'file') {
        const dir = path.dirname(raw);
        const manifest = jsManifests.get(dir);
        return { dir, name: (manifest && manifest.name) || path.basename(dir) };
      }
      if (statKind(raw) === 'dir') {
        const manifest = jsManifests.get(raw);
        return { dir: raw, name: (manifest && manifest.name) || path.basename(raw) };
      }
      return { dir: null, name: path.basename(raw) };
    };
    const listedPluginDirs = new Set();
    const processedNodes = new Set();
    const processedDirs = new Set();
    const processGatsbyNode = (dir, siteRoot, isSite) => {
      const nodeKey = `${dir}|${siteRoot}|${isSite ? 'site' : 'plugin'}`;
      if (processedNodes.has(nodeKey)) return [];
      processedNodes.add(nodeKey);
      processedDirs.add(dir);
      const nodeFiles = [];
      for (const spec of GATSBY_ROOT_FILES) {
        for (const ext of spec.exts) {
          const abs = path.join(dir, spec.base + ext);
          if (codeFileSet.has(abs)) {
            registerGatsbyFile(abs, spec.kind, `Gatsby ${spec.base} file — loaded by name, never imported`);
            if (spec.kind === 'gatsby-node') nodeFiles.push(abs);
          }
        }
      }
      for (const ext of ['.js', '.jsx', '.ts', '.tsx']) {
        registerGatsbyFile(path.join(dir, 'src', `html${ext}`), 'gatsby-html', 'Gatsby src/html — replaces the default HTML shell');
      }
      const configFile = gatsbyConfigFileOf(dir);
      const plugins = configFile ? gatsbyConfigPlugins(readText(configFile) || '', dir) : [];
      const resolvedPlugins = plugins.map((p) => ({ ...p, ...resolveGatsbyPlugin(p.resolve, dir) }));
      const deps = gatsbyDepsByDir.get(dir) || new Set();
      const mdxPlugin = resolvedPlugins.find((p) => p.name === 'gatsby-plugin-mdx');
      const mdxEnabled = deps.has('gatsby-plugin-mdx') || Boolean(mdxPlugin);
      const pageExts = [...GATSBY_PAGE_EXTS];
      if (mdxEnabled) {
        pageExts.push('.mdx');
        if (mdxPlugin && mdxPlugin.options && mdxPlugin.options.has('extensions')) {
          for (const ext of gatsbyStringArray(mdxPlugin.options.get('extensions'))) {
            const e = ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
            if (!pageExts.includes(e)) pageExts.push(e);
          }
        }
      }
      const pageDirs = [{ dir: path.join(dir, 'src', 'pages'), ignore: [], label: 'src/pages' }];
      for (const p of resolvedPlugins) {
        if (p.name !== 'gatsby-plugin-page-creator' || !p.options || !p.options.has('path')) continue;
        const raw = gatsbyPathValue(p.options.get('path'), dir);
        if (!raw) continue;
        const ignore = p.options.has('ignore') ? gatsbyStringArray(p.options.get('ignore')) : [];
        pageDirs.push({ dir: path.resolve(dir, raw), ignore, label: 'gatsby-plugin-page-creator path' });
      }
      for (const pd of pageDirs) {
        for (const f of filesUnder(pd.dir)) {
          if (!isGatsbyPageFile(f, pageExts)) continue;
          const rel = toPosix(path.relative(pd.dir, f));
          if (pd.ignore.some((g) => netlifyGlobMatch(g, rel) || netlifyGlobMatch(g, path.basename(f)))) continue;
          registerGatsbyFile(f, 'gatsby-page', `Gatsby page (${pd.label}) — every page file becomes a route`);
        }
      }
      if (isSite) {
        for (const f of filesUnder(path.join(dir, 'src', 'api'))) {
          const base = path.basename(f);
          if (base.startsWith('.') || /\.(test|spec)\.[^.]+$/.test(base)) continue;
          if (!GATSBY_API_EXTS.includes(path.extname(f).toLowerCase())) continue;
          registerGatsbyFile(f, 'gatsby-api', 'Gatsby Function (src/api) — every file becomes an /api route');
        }
      }
      for (const nodeFile of nodeFiles) {
        for (const comp of gatsbyNodeComponentFiles(readText(nodeFile) || '', path.dirname(nodeFile), siteRoot, resolveBareComponent)) {
          registerGatsbyFile(comp, 'gatsby-template', 'Gatsby createPage/createSlice component — named by gatsby-node, never imported');
        }
      }
      const themes = [];
      for (const p of resolvedPlugins) {
        if (p.dir) listedPluginDirs.add(p.dir);
        const isTheme = p.name.startsWith('gatsby-theme-') || (p.dir && gatsbyConfigFileOf(p.dir));
        if (isTheme) themes.push({ name: p.name, dir: p.dir });
        if (!p.dir) continue;
        const subThemes = processGatsbyNode(p.dir, siteRoot, false);
        themes.push(...subThemes);
        for (const f of filesUnder(path.join(p.dir, 'src', 'api', ...p.name.split('/')))) {
          const base = path.basename(f);
          if (base.startsWith('.') || /\.(test|spec)\.[^.]+$/.test(base)) continue;
          if (!GATSBY_API_EXTS.includes(path.extname(f).toLowerCase())) continue;
          registerGatsbyFile(f, 'gatsby-api', `Gatsby plugin Function (src/api/${p.name}) — routed under the plugin namespace`);
        }
      }
      // Theme shadowing: src/<theme-name>/** replaces the
      // theme's src/ file of the same relative path. With the
      // theme source on disk the counterpart must exist — a
      // shadow with no counterpart shadows nothing and still
      // surfaces, and the counterpart registers too (theme
      // importers resolve to the shadow, so the original is
      // live surface). Without the theme source every shadow
      // file registers and its exports keep ('all') — the
      // documented over-keep.
      for (const theme of themes) {
        const shadowRoot = path.join(dir, 'src', ...theme.name.split('/'));
        for (const f of filesUnder(shadowRoot)) {
          const rel = path.relative(shadowRoot, f);
          if (!theme.dir) {
            registerGatsbyFile(f, 'gatsby-shadow', `Gatsby theme shadow (src/${theme.name}) — replaces the theme file at build time`);
            gatsbyShadowExports.set(f, 'all');
            continue;
          }
          const counterpart = path.join(theme.dir, 'src', rel);
          if (!codeFileSet.has(counterpart)) continue;
          registerGatsbyFile(f, 'gatsby-shadow', `Gatsby theme shadow (src/${theme.name}) — replaces the theme file at build time`);
          gatsbyShadowExports.set(f, gatsbyExportNames(readText(counterpart) || ''));
          registerGatsbyFile(counterpart, 'gatsby-theme-file', 'Gatsby theme file shadowed by the site — theme importers resolve to the shadow');
        }
      }
      return themes;
    };
    const isUnderPluginsDir = (dir) => {
      for (const g of gatsbyDirs) {
        if (dir.startsWith(path.join(g, 'plugins') + path.sep)) return true;
      }
      return false;
    };
    for (const dir of gatsbyDirs) {
      if (!isUnderPluginsDir(dir)) processGatsbyNode(dir, dir, true);
    }
    for (const dir of gatsbyDirs) {
      if (processedDirs.has(dir)) continue;
      if (isUnderPluginsDir(dir) && !listedPluginDirs.has(dir)) continue;
      processGatsbyNode(dir, dir, true);
    }
  }
  const isNextJsForFile = (abs) => isFrameworkDirForFile(abs, nextDirs);
  const isRouteFrameworkForFile = (abs) => isFrameworkDirForFile(abs, routeDirs);
  const isRemixForFile = (abs) => isFrameworkDirForFile(abs, remixDirs);
  const isSvelteKitForFile = (abs) => isFrameworkDirForFile(abs, sveltekitDirs);
  const isEmberForFile = (abs) => isFrameworkDirForFile(abs, emberDirs);
  const isEmberAddonForFile = (abs) => isFrameworkDirForFile(abs, emberAddonDirs);
  // Config-directory entries (batch 79): a file is an entry when it
  // sits in a registered config directory — directly in it, or at
  // any depth for the recursive (Wrangler) shape. Netlify nested
  // entries (batch 85): a file directly under a first-level
  // subdirectory of a nested-marked dir is an entry only when it is
  // the subdirectory's entry file — named `index`, or named after
  // the subdirectory (docs.netlify.com/build/functions/get-started/;
  // Knip's toFunctionPatterns uses the same three shapes). A helper
  // inside the subdirectory, or a file two levels down, is NOT a
  // function and must still surface — that is why this is a third
  // mode and not the recursive one. Absolute-path based, so a config
  // in one package never keeps files in another.
  // Config-file entries (batch 80): a file is an entry when a config
  // names that exact file (Astro image-service entrypoint) — checked
  // first, so a file named by a config wins over any directory rule.
  const configEntryReasonForFile = (abs) => {
    for (const e of configEntryFiles) {
      if (abs === e.file) return e.reason;
    }
    const parent = path.dirname(abs);
    for (const e of configEntryDirs) {
      if (e.recursive) {
        if (abs.startsWith(e.dir + path.sep)) return e.reason;
      } else if (parent === e.dir) {
        return e.reason;
      } else if (e.nested && isNetlifyNestedEntry(abs, e.dir)) {
        return e.reason;
      }
    }
    return '';
  };
  // Maven invocation modes (batch 136): each recorded CI /
  // Makefile / script `mvn` invocation builds its pom under its
  // own property layers — the nearest .mvn mode at or above the
  // invocation's working directory (the configuration Maven
  // itself finds walking up from there), with the invocation's
  // -D properties winning over maven.config's and its -s/-gs
  // settings merging over the mode's. Entries union with the
  // bare and .mvn-mode readings above: a CI -D override keeps
  // its target live without killing the pom default a bare
  // local build still uses, while an alternate pom only the
  // invocation builds is read under the invocation alone, so
  // its overridden default stays dead. Applying an invocation
  // can record more (an exec plugin command that itself runs
  // mvn), so the queue drains under a dedupe key.
  const appliedMavenInvocations = new Set();
  mavenModuleFilesCache.clear();
  const applyMavenInvocations = () => {
    while (mavenInvocationCollector.length) {
      const invocation = mavenInvocationCollector.shift();
      let pomFile = invocation.fileGiven ? invocation.file : path.join(invocation.cwd, 'pom.xml');
      try {
        if (fs.existsSync(pomFile) && fs.statSync(pomFile).isDirectory()) pomFile = path.join(pomFile, 'pom.xml');
      } catch (_) { continue; }
      if (!mavenAllFileSet.has(pomFile)) continue;
      let mode = null;
      for (const candidate of mavenModes) {
        if (invocation.cwd === candidate.dir || invocation.cwd.startsWith(candidate.dir + path.sep)) {
          if (!mode || candidate.dir.length > mode.dir.length) mode = candidate;
        }
      }
      const user = new Map(mode ? mode.layers.user : []);
      for (const [name, value] of invocation.properties) user.set(name, value);
      const settings = new Map(mode ? mode.layers.settings : []);
      for (const settingsFile of [invocation.globalSettingsFile, invocation.settingsFile]) {
        if (settingsFile && mavenAllFileSet.has(settingsFile)) {
          for (const [name, value] of mavenSettingsProperties(readText(settingsFile))) settings.set(name, value);
        }
      }
      const execJavaGoal = invocation.goals.some((g) => g === 'exec:java'
        || /^org\.codehaus\.mojo:exec-maven-plugin(:[^:]*)?:java$/.test(g));
      const layers = {
        user,
        settings,
        system: mode ? mode.layers.system : new Map(),
        execJavaGoal,
      };
      const key = [pomFile, execJavaGoal ? 'exec:java' : '',
        [...user.entries()].sort().map(([k, v]) => `${k}=${v}`).join('&'),
        [...settings.entries()].sort().map(([k, v]) => `${k}=${v}`).join('&')].join('|');
      if (appliedMavenInvocations.has(key)) continue;
      appliedMavenInvocations.add(key);
      if (path.basename(pomFile) !== 'pom.xml' && !mavenAltPomModes.has(pomFile)) {
        mavenAltPomModes.set(pomFile, []);
        mavenModuleFilesCache.clear();
      }
      for (const e of mavenEntries(path.dirname(pomFile), readText(pomFile), codeFiles, layers, mavenAncestors(pomFile), mavenModuleFiles(pomFile), mavenAllFileSet, mavenSourceSink)) noteBuildEntry(e, `${e.reason} via CI mvn invocation`);
    }
  };
  // Gradle invocation modes (batch 139): each recorded CI /
  // Makefile / script `gradle` invocation selects its build
  // the way Gradle does — -c names the settings file (its
  // directory is the build root), -b names the root build
  // file (with no -c the settings file is not used and the
  // build file's directory is the project directory), -p
  // moves the start directory the settings search begins
  // from (upward, inside the scan root). The invocation's
  // -D system properties and -P project properties layer
  // over the selected build's gradle.properties chain
  // (-P wins; org.gradle.project.* system properties feed
  // project properties below -P). Every build file of the
  // selected build — root and subprojects — is re-read
  // under those layers, and -I init scripts are read as
  // build logic for the selected build. Entries union with
  // the bare readings: a CI -P override keeps its target
  // live without killing the gradle.properties default a
  // bare local build still uses, while a build file only
  // the invocation selects (-b, a -c settings' custom
  // buildFileName) is read under the invocation alone.
  // Task-path selection and -x exclusion narrow one
  // invocation and are not modelled (entries union, so
  // they could only remove). Applying an invocation can
  // record more (an Exec task that itself runs gradle or
  // mvn), so both queues drain together under dedupe keys.
  const appliedGradleInvocations = new Set();
  const applyGradleInvocations = () => {
    while (gradleInvocationCollector.length) {
      const invocation = gradleInvocationCollector.shift();
      const startDir = invocation.projectDir || invocation.cwd;
      let build = null;
      let rootDir = startDir;
      if (invocation.settingsFile) {
        if (!gradleAllFileSet.has(invocation.settingsFile)) continue;
        rootDir = path.dirname(invocation.settingsFile);
        build = { settingsDir: rootDir, ...gradleSettingsProjects(rootDir, readText(invocation.settingsFile)) };
      } else if (invocation.buildFile) {
        if (!gradleAllFileSet.has(invocation.buildFile)) continue;
        rootDir = path.dirname(invocation.buildFile);
      } else {
        let cur = startDir;
        for (;;) {
          if (gradleBuilds.has(cur)) { build = gradleBuilds.get(cur); rootDir = cur; break; }
          if (cur === absRoot) break;
          const parent = path.dirname(cur);
          if (parent === cur) break;
          cur = parent;
        }
      }
      if (!build) {
        build = { settingsDir: rootDir, projects: new Map(), rootBuildFileName: null, rootProjectName: null };
      }
      const layersForBuild = (buildRoot, projectDir) => {
        const layers = gradlePropertyLayersFor(buildRoot, projectDir, gradleAllFileSet);
        for (const [name, value] of invocation.systemProps) layers.system.set(name, value);
        for (const [name, value] of layers.system) {
          if (name.startsWith('org.gradle.project.')) {
            layers.project.set(name.slice('org.gradle.project.'.length), value);
          }
        }
        for (const [name, value] of invocation.projectProps) layers.project.set(name, value);
        layers.forProject = (baseDir) => layersForBuild(buildRoot, baseDir);
        return layers;
      };
      const propsSignature = [
        [...invocation.projectProps.entries()].sort().map(([k, v]) => `P:${k}=${v}`).join('&'),
        [...invocation.systemProps.entries()].sort().map(([k, v]) => `D:${k}=${v}`).join('&'),
      ].join('|');
      const reads = [];
      const collectBuildReads = (buildRoot, buildMap, rootBuildFile) => {
        if (rootBuildFile) {
          reads.push({ dir: buildRoot, file: rootBuildFile, build: buildMap, root: buildRoot });
        } else {
          const rootFile = gradleBuildFileIn(buildRoot, buildMap, true, null);
          if (rootFile) reads.push({ dir: buildRoot, file: rootFile, build: buildMap, root: buildRoot });
        }
        for (const [key, p] of buildMap.projects) {
          if (!(p.dir === absRoot || p.dir.startsWith(absRoot + path.sep))) continue;
          const file = gradleBuildFileIn(p.dir, buildMap, false, key);
          if (file) reads.push({ dir: p.dir, file, build: buildMap, root: buildRoot });
        }
      };
      collectBuildReads(rootDir, build, invocation.buildFile);
      for (const includedDir of invocation.includeBuilds) {
        let incBuild = null;
        let incRoot = includedDir;
        let cur = includedDir;
        for (;;) {
          if (gradleBuilds.has(cur)) { incBuild = gradleBuilds.get(cur); incRoot = cur; break; }
          if (cur === absRoot) break;
          const parent = path.dirname(cur);
          if (parent === cur) break;
          cur = parent;
        }
        if (!incBuild) {
          incBuild = { settingsDir: incRoot, projects: new Map(), rootBuildFileName: null, rootProjectName: null };
        }
        collectBuildReads(incRoot, incBuild, null);
      }
      // Resource roots under this invocation's layers (batch
      // 142): a -P override can move a root, so the
      // invocation's reading collects its own state and
      // registers its roots beside the bare reading's.
      const invocationResourceState = new Map();
      const invocationSourceState = new Map();
      for (const read of reads) {
        const key = [read.file, read.root, propsSignature].join('|');
        if (appliedGradleInvocations.has(key)) continue;
        appliedGradleInvocations.add(key);
        const layers = layersForBuild(read.root, read.dir);
        for (const e of gradleEntries(read.dir, readText(read.file), codeFiles, absRoot, read.build, layers, invocationResourceState, invocationSourceState)) {
          noteBuildEntry(e, `${e.reason} via CI gradle invocation`);
        }
      }
      for (const initScript of invocation.initScripts) {
        if (!gradleAllFileSet.has(initScript)) continue;
        const key = ['init', initScript, rootDir, propsSignature].join('|');
        if (appliedGradleInvocations.has(key)) continue;
        appliedGradleInvocations.add(key);
        const layers = layersForBuild(rootDir, rootDir);
        for (const e of gradleEntries(rootDir, readText(initScript), codeFiles, absRoot, build, layers, invocationResourceState, invocationSourceState)) {
          noteBuildEntry(e, `${e.reason} via CI gradle init script`);
        }
      }
      registerGradleResources(invocationResourceState, ' via CI gradle invocation', invocationSourceState);
      gradleSourceStateList.push(invocationSourceState);
    }
  };
  while (gradleInvocationCollector.length || mavenInvocationCollector.length) {
    applyGradleInvocations();
    applyMavenInvocations();
  }
  gradleInvocationCollector = null;
  mavenInvocationCollector = null;
  // Bare native-image command lines the shell readers
  // recorded: the builder's own command line, so a bare or
  // --module main class, -H:Class, the class-list options
  // and -H:Preserve register exactly as they do from the
  // Maven/Gradle buildArgs, and an @argument file expands
  // relative to the command's working directory, bounded
  // by the scan root. Classes resolve under the working
  // directory first — a step that cd's into a module names
  // that module's class, not a sibling's — and fall back
  // to the scan root when nothing resolves there (a step
  // that cd's into target/ still builds the sources above
  // it). A working directory outside the scan root names
  // sources this checkout cannot see and registers
  // nothing. A plain shell script file is not a command
  // surface here (the same limit the Maven/Gradle
  // invocation recording has): only commands a scanned
  // surface declares are read.
  {
    const appliedNativeImage = new Set();
    while (nativeImageInvocationCollector.length) {
      const invocation = nativeImageInvocationCollector.shift();
      const key = `${invocation.cwd}\n${invocation.args.join(' ')}`;
      if (appliedNativeImage.has(key)) continue;
      appliedNativeImage.add(key);
      const cwd = invocation.cwd;
      if (!(cwd === absRoot || cwd.startsWith(absRoot + path.sep))) continue;
      const expandedArgs = expandNativeImageArgFiles(invocation.args, {
        baseDir: cwd,
        rootDir: absRoot,
      });
      let preserved = preserveEntries(
        cwd,
        expandedArgs,
        codeFiles,
        null,
        'GraalVM native-image preserve registration (-H:Preserve on native-image command line)',
      );
      if (!preserved.length && cwd !== absRoot) {
        preserved = preserveEntries(
          absRoot,
          expandedArgs,
          codeFiles,
          null,
          'GraalVM native-image preserve registration (-H:Preserve on native-image command line)',
        );
      }
      for (const e of preserved) noteBuildEntry(e);
      for (const entry of nativeImageArgClasses(expandedArgs, true)) {
        let files = resolveJavaMainClass(cwd, entry.name, codeFiles);
        if (!files.length && cwd !== absRoot) {
          files = resolveJavaMainClass(absRoot, entry.name, codeFiles);
        }
        for (const file of files) {
          noteBuildEntry({
            file,
            reason: 'GraalVM native-image command registration (native-image command line)',
            mainClass: entry.name,
            nativeImage: entry,
          });
        }
      }
    }
    nativeImageInvocationCollector = null;
  }
  // OSGi DS descriptor matching: a shipped descriptor
  // registers its implementation classes only when a
  // Service-Component header in the same module names its
  // shipped path (exact or last-segment wildcard); an
  // instruction-form header clause naming a class
  // declares that component directly (bnd syntax), while
  // a manifest header clause is a path and a class name
  // there reads nothing. Candidates ride to graph.js,
  // which validates the class before registering it.
  const osgiRegistrations = [];
  {
    const headersByModule = new Map();
    for (const h of osgiHeaders) {
      if (!headersByModule.has(h.moduleDir)) headersByModule.set(h.moduleDir, []);
      headersByModule.get(h.moduleDir).push(h);
    }
    const seenReg = new Set();
    const addRegistration = (moduleDir, impl, members, services, reason) => {
      if (!impl || impl.includes('${') || impl.includes('*')) return;
      const scoped = codeFiles.filter((cf) => {
        if (moduleDir !== absRoot && !cf.startsWith(moduleDir + path.sep)) return false;
        const nearest = nearestJvmModuleDir(cf) || absRoot;
        return nearest === moduleDir || moduleDir.startsWith(nearest + path.sep);
      });
      let resolved = [];
      let candidate = impl;
      while (candidate.includes('.')) {
        resolved = resolveJavaMainClass(moduleDir, candidate, scoped, mainRootsForModule(moduleDir));
        if (resolved.length) break;
        candidate = candidate.slice(0, candidate.lastIndexOf('.'));
      }
      for (const file of resolved) {
        const key = `${file}\0${impl}\0${reason}`;
        if (seenReg.has(key)) continue;
        seenReg.add(key);
        osgiRegistrations.push({ file, impl, members, services, reason });
      }
    };
    for (const d of osgiDescriptors) {
      const headers = headersByModule.get(d.moduleDir) || [];
      const matched = headers.find((h) => serviceComponentClauses(h.value)
        .some((c) => serviceComponentMatches(c.name, d.shipped)));
      if (!matched) continue;
      for (const c of d.components) {
        addRegistration(d.moduleDir, c.impl, c.members, c.services,
          `OSGi Declarative Services component (${d.shipped} in ${d.label}, Service-Component header in ${matched.label})`);
      }
    }
    for (const h of osgiHeaders) {
      if (h.kind !== 'instruction') continue;
      for (const clause of serviceComponentClauses(h.value)) {
        const impl = clause.implementation || clause.name;
        // A path clause names a descriptor (matched above);
        // a wildcard clause scans annotations (graph.js
        // already registers those). Only a plain class name
        // declares a component here.
        if (impl.includes('/') || impl.toLowerCase().endsWith('.xml') || impl.includes('*')) continue;
        if (!/^[\w$]+(\.[\w$]+)+$/.test(impl)) continue;
        addRegistration(h.moduleDir, impl, clause.members, [],
          `OSGi Declarative Services component (Service-Component instruction in ${h.label})`);
      }
    }
  }
  for (const f of codeFiles) {
    const rel = toPosix(path.relative(absRoot, f));
    const r = looksLikeEntry(rel, f, pkgEntries, isNextJsForFile(f), isRouteFrameworkForFile(f), isRemixForFile(f), isSvelteKitForFile(f), isEmberForFile(f), isEmberAddonForFile(f), configEntryReasonForFile(f));
    if (r.entry) entries.set(f, r.reason);
  }
  // Config-supplied extra entry points (exact paths or regexes over code files).
  const extraEntries = opts && Array.isArray(opts.extraEntries) ? opts.extraEntries : [];
  for (const entry of extraEntries) {
    if (typeof entry !== 'string') continue;
    const direct = path.resolve(absRoot, entry);
    if (fs.existsSync(direct)) {
      entries.set(direct, 'project config entry point');
      continue;
    }
    try {
      const re = new RegExp(entry);
      for (const f of codeFiles) {
        if (re.test(toPosix(path.relative(absRoot, f)))) {
          entries.set(f, `project config entry pattern ${entry}`);
        }
      }
    } catch (_) {}
  }
  // Source roots (batch 143): per-module declared main/test
  // compilation roots, unioned across every reading (bare,
  // .mvn modes, CI invocations — an override root a CI build
  // uses classifies beside the bare build's, never instead
  // of it). Classification unions across modules: a file
  // under ANY module's main root stays main (okio's
  // android-test points its srcDirs into sibling modules
  // whose main roots cover the same files), and a file under
  // a test root but no main root is test code. A file only
  // a bare custom set's root covers is custom code (batch
  // 145): main-like grading without the library conduit.
  // Only JVM
  // sources classify; the path regexes in confidence.js stay
  // as the fail-open fallback for layouts the roots do not
  // describe, so a replaced test root never un-tests the
  // src/test/java files a regex still catches.
  const sourceModules = new Map();
  const unionModuleRoots = (dir, roots) => {
    let slot = sourceModules.get(dir);
    if (!slot) { slot = { main: new Set(), test: new Set(), custom: new Set() }; sourceModules.set(dir, slot); }
    for (const r of roots.main) slot.main.add(r);
    for (const r of roots.test) slot.test.add(r);
    for (const r of roots.custom || []) slot.custom.add(r);
  };
  for (const [dir, slot] of mavenSourceSink) {
    unionModuleRoots(dir, { main: [...slot.main], test: [...slot.test] });
  }
  for (const state of gradleSourceStateList) {
    for (const d of new Set([...gradleProjectDirs, ...state.keys()])) {
      const roots = gradleProjectSourceRoots(state.get(d), d);
      const st = state.get(d);
      if (st && st.kmp) {
        // Multiplatform target sets the script never names
        // (iosMain, androidUnitTest, ...) still compile from
        // src/<set>/(kotlin|java): derive their default
        // roots from the directories present.
        const prefix = `${d}${path.sep}src${path.sep}`;
        const names = new Set();
        for (const f of codeFiles) {
          if (!f.startsWith(prefix)) continue;
          const parts = toPosix(f.slice(prefix.length)).split('/');
          if (parts.length >= 2 && (parts[1] === 'kotlin' || parts[1] === 'java')) names.add(parts[0]);
        }
        for (const name of names) {
          if (st.sets.has(name)) continue;
          const dirs = [path.join(d, 'src', name, 'kotlin'), path.join(d, 'src', name, 'java')];
          if (/Test/.test(name)) roots.test.push(...dirs);
          else if (/Main$/.test(name)) roots.main.push(...dirs);
        }
      }
      unionModuleRoots(d, roots);
    }
  }
  const flatMainRoots = [];
  const flatTestRoots = [];
  const flatCustomRoots = [];
  for (const slot of sourceModules.values()) {
    flatMainRoots.push(...slot.main);
    flatTestRoots.push(...slot.test);
    flatCustomRoots.push(...slot.custom);
  }
  const underAnyRoot = (roots, f) => roots.some((r) => f === r || f.startsWith(r + path.sep));
  const sourceTestFiles = new Set();
  const sourceMainFiles = new Set();
  const sourceCustomFiles = new Set();
  for (const f of codeFiles) {
    if (!/\.(java|kt)$/i.test(f)) continue;
    if (underAnyRoot(flatMainRoots, f)) sourceMainFiles.add(f);
    else if (underAnyRoot(flatTestRoots, f)) sourceTestFiles.add(f);
    else if (underAnyRoot(flatCustomRoots, f)) sourceCustomFiles.add(f);
  }
  // Not-compiled JVM files (batch 144, step 2): a JVM file
  // in a module whose declared build compiles it through
  // no root — outside every root (a replaced
  // sourceDirectory/srcDirs leaves the old tree behind)
  // or filtered out by compiler/source-set patterns — is
  // never compiled by the declared build. The proof
  // needs every build system present in the module to
  // agree (roots union across Maven and Gradle, across
  // readings, and across modules: a sibling module's
  // srcDirs can compile the file) and to be completely
  // read (an unresolved parent, an unreadable root
  // value, bulk Gradle configuration, a buildSrc or
  // included-build convention plugin, an Ant or Bazel
  // build beside it — each voids the proof, fail-open).
  // A file a build registers as a launcher (mainClasses,
  // a build-file entry) is never not-compiled: the
  // registration is the stronger evidence. Grading
  // (confidence.js) still lets live callers rescue a
  // candidate — javac implicitly compiles a referenced
  // excluded source — so this map is the candidate set,
  // not the verdict.
  const notCompiled = (() => {
    const out = new Map();
    const scanFileSet = new Set(allFiles);
    const modules = new Map(); // dir -> { roots: [], complete: true, systems: [] }
    const moduleSlot = (d) => {
      let slot = modules.get(d);
      if (!slot) { slot = { roots: [], complete: true, systems: [] }; modules.set(d, slot); }
      return slot;
    };
    for (const [d, slot] of mavenSourceSink) {
      const m = moduleSlot(d);
      m.roots.push(...(slot.compiledRoots || []));
      m.complete = m.complete && slot.complete !== false;
      m.systems.push('pom.xml');
    }
    // Gradle builds whose convention plugins live in
    // buildSrc or an included build configure source sets
    // from code the readers do not apply: void.
    const voidBuildRoots = new Set();
    const buildRootOf = new Map();
    for (const [settingsDir, build] of gradleBuilds) {
      buildRootOf.set(settingsDir, settingsDir);
      for (const p of build.projects.values()) buildRootOf.set(p.dir, settingsDir);
      const buildSrcGradle = path.join(settingsDir, 'buildSrc', 'build.gradle');
      const buildSrcKts = path.join(settingsDir, 'buildSrc', 'build.gradle.kts');
      if (gradleAllFileSet.has(buildSrcGradle) || gradleAllFileSet.has(buildSrcKts)) voidBuildRoots.add(settingsDir);
      for (const name of ['settings.gradle', 'settings.gradle.kts']) {
        const settingsFile = path.join(settingsDir, name);
        if (gradleAllFileSet.has(settingsFile) && /\bincludeBuild\s*\(/.test(readText(settingsFile))) {
          voidBuildRoots.add(settingsDir);
        }
      }
    }
    const gradleModuleDirs = new Set(gradleProjectDirs);
    for (const state of gradleSourceStateList) for (const d of state.keys()) gradleModuleDirs.add(d);
    const buildRootFor = (d) => {
      if (buildRootOf.has(d)) return buildRootOf.get(d);
      // A project the settings parser did not map still
      // belongs to the nearest ancestor build (junit5's
      // documentation project is included through a
      // settings loop the parser does not evaluate).
      for (let cur = d; ; cur = path.dirname(cur)) {
        if (gradleBuilds.has(cur)) return cur;
        if (path.dirname(cur) === cur) return null;
      }
    };
    for (const d of gradleModuleDirs) {
      const m = moduleSlot(d);
      m.systems.push('Gradle build');
      const buildRoot = buildRootFor(d);
      if (buildRoot && voidBuildRoots.has(buildRoot)) m.complete = false;
      // A module-root .gradle script the readers did not
      // load as the build file (an apply-from script, a
      // settings-named file in a form the parser missed)
      // can declare source sets: void.
      const knownGradle = new Set(['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts',
        `${path.basename(d)}.gradle`, `${path.basename(d)}.gradle.kts`]);
      for (const f of allFiles) {
        if (path.dirname(f) !== d) continue;
        const base = path.basename(f);
        if (/\.gradle(\.kts)?$/.test(base) && !knownGradle.has(base)) { m.complete = false; break; }
      }
      const derivedNames = new Set();
      let derives = false;
      for (const state of gradleSourceStateList) {
        const st = state.get(d);
        if (st && (st.kmp || st.android)) derives = true;
      }
      if (derives) {
        const prefix = `${d}${path.sep}src${path.sep}`;
        for (const f of codeFiles) {
          if (!f.startsWith(prefix)) continue;
          const parts = toPosix(f.slice(prefix.length)).split('/');
          if (parts.length >= 2 && (parts[1] === 'kotlin' || parts[1] === 'java')) derivedNames.add(parts[0]);
        }
      }
      for (const state of gradleSourceStateList) {
        const compiled = gradleProjectCompiledRoots(state.get(d), d, derivedNames);
        m.roots.push(...compiled.roots);
        m.complete = m.complete && compiled.complete;
      }
    }
    if (!modules.size) return out;
    const allRoots = [];
    for (const m of modules.values()) allRoots.push(...m.roots);
    const rootCompiles = (root, file) => {
      if (!(file === root.dir || file.startsWith(root.dir + path.sep))) return null;
      const rel = toPosix(path.relative(root.dir, file));
      const match = root.kind === 'gradle' ? gradlePatternMatch : (p, r) => netlifyGlobMatch(p, r);
      const ext = path.extname(file).toLowerCase();
      if (!root.exts.includes(ext)) {
        return { compiled: false, fail: `${root.sourceLabel} compiles only ${root.exts.join('/')} files` };
      }
      if (root.sourceIncludes.length && !root.sourceIncludes.some((p) => match(p, rel))) {
        return { compiled: false, fail: `not matched by ${root.sourceLabel} <includes>` };
      }
      const srcExc = root.sourceExcludes.find((p) => match(p, rel));
      if (srcExc) return { compiled: false, fail: `excluded by ${root.sourceLabel} <excludes> pattern "${srcExc}"` };
      if (!root.sets.length) {
        return { compiled: false, fail: `${root.sourceLabel}: no live compiler execution compiles this root` };
      }
      let fail = null;
      for (const set of root.sets) {
        const exc = set.excludes.find((p) => match(p, rel));
        if (exc) {
          fail = root.kind === 'gradle'
            ? `excluded by ${root.sourceLabel} exclude pattern "${exc}"`
            : `excluded by maven-compiler-plugin <${root.scope === 'test' ? 'testExcludes' : 'excludes'}> pattern "${exc}"`;
          continue;
        }
        if (set.includes.length && !set.includesUnreadable && !set.includes.some((p) => match(p, rel))) {
          fail = root.kind === 'gradle'
            ? `not matched by ${root.sourceLabel} include patterns`
            : `not matched by maven-compiler-plugin <${root.scope === 'test' ? 'testIncludes' : 'includes'}>`;
          continue;
        }
        if (set.andIncludes && set.andIncludes.length && !set.andIncludesUnreadable
          && !set.andIncludes.some((p) => match(p, rel))) {
          fail = `not matched by ${root.sourceLabel} compile-task include patterns`;
          continue;
        }
        return { compiled: true };
      }
      return { compiled: false, fail };
    };
    const moduleDirsSorted = [...modules.keys()].sort((a, b) => b.length - a.length);
    const buildRegisteredEntry = (file) => {
      if (mainClasses.has(file)) return true;
      const reason = entries.get(file);
      return Boolean(reason && /project config|Maven|Gradle|assembly|MANIFEST|services|AndroidManifest|Ktor|Ant|bnd/i.test(reason));
    };
    // A GWT module file makes its module's sources GWT
    // input (super-source trees included): void.
    const gwtModuleDirs = new Set();
    for (const f of allFiles) {
      if (!f.endsWith('.gwt.xml')) continue;
      const md = moduleDirsSorted.find((d) => f === d || f.startsWith(d + path.sep));
      if (md) gwtModuleDirs.add(md);
    }
    for (const file of codeFiles) {
      if (!/\.(java|kt)$/i.test(file)) continue;
      // module-info.java is a JPMS descriptor builds
      // compile separately (ModiTect, --release
      // executions): never a candidate.
      if (path.basename(file) === 'module-info.java') continue;
      const moduleDir = moduleDirsSorted.find((d) => file === d || file.startsWith(d + path.sep));
      if (!moduleDir) continue;
      const mod = modules.get(moduleDir);
      if (!mod.complete) continue;
      if (gwtModuleDirs.has(moduleDir)) continue;
      const relToModule = toPosix(path.relative(moduleDir, file));
      const firstSeg = relToModule.split('/')[0];
      if (firstSeg === 'target' || firstSeg === 'build') continue;
      // An Ant or Bazel build beside the file compiles
      // through a model the readers do not apply: void.
      let voided = false;
      for (let d = path.dirname(file); ; d = path.dirname(d)) {
        if (scanFileSet.has(path.join(d, 'build.xml'))
          || scanFileSet.has(path.join(d, 'BUILD'))
          || scanFileSet.has(path.join(d, 'BUILD.bazel'))) { voided = true; break; }
        if (d === moduleDir || path.dirname(d) === d) break;
      }
      if (voided) continue;
      if (buildRegisteredEntry(file)) continue;
      let compiled = false;
      let failDetail = null;
      for (const root of allRoots) {
        const verdict = rootCompiles(root, file);
        if (!verdict) continue;
        if (verdict.compiled) { compiled = true; break; }
        if (!failDetail && verdict.fail) failDetail = verdict.fail;
      }
      if (compiled) continue;
      const relModule = toPosix(path.relative(absRoot, moduleDir)) || '.';
      out.set(file, {
        module: relModule,
        kind: failDetail ? 'excluded' : 'outside',
        detail: failDetail
          || `outside the declared source roots of ${relModule} (${mod.systems.join(' + ')})`,
      });
    }
    return out;
  })();
  const sourceRoots = {
    modules: new Map([...sourceModules.entries()].map(([d, s]) => [d, { main: [...s.main], test: [...s.test], custom: [...s.custom] }])),
    mainRoots: [...new Set(flatMainRoots)],
    testRoots: [...new Set(flatTestRoots)],
    customRoots: [...new Set(flatCustomRoots)],
    testFiles: sourceTestFiles,
    mainFiles: sourceMainFiles,
    customFiles: sourceCustomFiles,
    notCompiled,
  };
  // Kotlin module proofs (batch 128): per .kt/.java file, whether
  // its Gradle/Maven module is proven completely scanned, so an
  // internal member with no in-module caller can grade SAFE.
  const kotlinModules = kotlinModuleProofs(absRoot, allFiles, codeFiles, gradleBuilds, sourceRoots);
  // Ktor application modules (batch 130): application.conf /
  // application.yaml name module functions by fully-qualified name
  // (`com.example.ApplicationKt.module`); Ktor loads them by
  // reflection at startup, so the named function is a framework
  // entry point and its file an entry. ktorModules maps each
  // resolved file to the function names the config names; graph.js
  // marks those definitions isFrameworkEntry.
  const ktorModules = new Map();
  for (const f of allFiles) {
    const base = path.basename(f);
    if (base !== 'application.conf' && base !== 'application.yaml' && base !== 'application.yml') continue;
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
    for (const fqName of ktorModuleNames(text, base)) {
      const resolved = resolveKtorModule(absRoot, fqName, codeFiles, sourceRoots.mainRoots);
      if (!resolved) continue;
      if (!entries.has(resolved.file)) entries.set(resolved.file, `Ktor application module (${base})`);
      if (!ktorModules.has(resolved.file)) ktorModules.set(resolved.file, new Set());
      ktorModules.get(resolved.file).add(resolved.fn);
    }
  }
  // AndroidManifest components (batch 130): the manifest names the
  // Application / Activity / Service / Receiver / Provider classes
  // the Android framework instantiates by name. androidComponents
  // maps each resolved file to the component class names; the
  // grader keeps those classes (the manifest is the evidence) and
  // the file is an entry.
  const androidComponents = new Map();
  for (const f of allFiles) {
    if (path.basename(f) !== 'AndroidManifest.xml') continue;
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
    for (const fqcn of androidManifestComponents(text)) {
      for (const file of resolveJavaMainClass(absRoot, fqcn, codeFiles, sourceRoots.mainRoots)) {
        if (!entries.has(file)) entries.set(file, 'AndroidManifest component');
        if (!androidComponents.has(file)) androidComponents.set(file, new Set());
        androidComponents.get(file).add(fqcn.split('.').pop());
      }
    }
  }
  return { root: absRoot, allFiles, codeFiles, textFiles, pkg, pkgEntries, subpathEntries, subpathImports, isLibrary, entries, fileKind, manifestDirs, pyPackageDirs, pyWorkspacePackages, configEntryDirs, configEntryFiles, nuxtPackages, nuxtModulePackages, gatsbyEntryKinds, gatsbyShadowExports, kotlinModules, ktorModules, androidComponents, mainClasses, springFactoriesClasses: springFactoriesClassNames, nativeImageClasses: nativeImageClassMembers, testServiceClasses, metadataCompleteDirs, jvmModuleDirs, sourceRoots, osgiRegistrations, dsInheritDirs };
}

const PROJECT_ROOT_MARKERS = [
  'package.json', 'pyproject.toml', 'setup.py', 'setup.cfg',
  'tsconfig.json', 'jsconfig.json', 'pom.xml',
  'build.gradle', 'build.gradle.kts', 'go.mod', 'Cargo.toml',
  'composer.json', 'Gemfile', '.git',
];

/**
 * Resolve the project root for a single file: the nearest ancestor
 * directory (starting at the file's own directory) that contains a
 * project marker. Falls back to the file's parent directory when no
 * marker is found above it. Single-file mode scans this root so the
 * reachability graph is complete, then reports only the target file.
 */
function resolveProjectRoot(filePath) {
  const start = path.dirname(path.resolve(filePath));
  let dir = start;
  for (;;) {
    for (const marker of PROJECT_ROOT_MARKERS) {
      if (fs.existsSync(path.join(dir, marker))) return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return start;
    dir = parent;
  }
}

module.exports = { discover, isCodeFile, CODE_EXTS, readJson, FIXTURE_DIRS, isManualScriptPath, toPosix, resolveProjectRoot, pyPackageRootsFromPyproject, pyPackageRootsFromSetupCfg, buildPyWorkspacePackages, netlifyFunctionsDir, netlifyEdgeFunctionsDir, netlifyBuildCommands, netlifyServerEntryFile, netlifyIncludedGroups, netlifyGlobMatch, netlifyInlineConfigIncludedFiles, netlifyServerConfigIncludedFiles: netlifyInlineConfigIncludedFiles, drizzleSchemaValues, wranglerMainValues, wranglerBuildValues, wranglerAssetsValues, astroEntrypointValues, workflowEntries, parseWorkflowSteps, actionEntries, parseAction, makefileEntries, gitlabCiEntries, parseGitlabCi, vercelCommands, vercelConfigCommands, vercelTomlCommands, vercelJsonServices, vercelTomlServices, vercelConfigServices, resolveVercelEntrypoint, procfileEntries, renderEntries, flyEntries, justfileEntries, containerFileEntries, earthfileDockerfileRefs, parseEarthfile, netlifyDevCommands, netlifyLocalPlugins, netlifyLocalPluginEntry, parseTaskfile, taskfileEntries, denoTaskCommands, composeEntries, parseComposeYaml, circleCiEntries, azurePipelinesEntries, bitbucketPipelinesEntries, travisEntries, appveyorEntries, jenkinsEntries, buildkiteEntries, droneEntries, resolveHandlerFile, serverlessHandlerValues, samHandlerEntries, azureFunctionEntries, firebaseConfigEntries, terraformHandlerEntries, cdkFunctionEntries, sstFunctionEntries, pulumiFunctionEntries, pulumiYamlFunctionEntries, nuxtConfigValues, nuxtModuleRegistrations, parseAngularJson, angularWorkspaceEntries, nxProjectEntries, ngPackageEntries, gatsbyConfigObject, gatsbyConfigPlugins, gatsbyNodeComponentFiles, gatsbyExportNames, mavenEntries, mavenParentRef, mavenPomCoordinates, mavenPackaging, mavenLifecycleBindings, mergeXmlConfig, parseMavenConfig, parseMavenArgs, mavenJvmProperties, mavenSettingsProperties, mavenWrapperMajorVersion, gradleEntries, gradleSettingsProjects, parseGradleArgs, parseGradleProperties, gradlePropertyLayersFor, mavenPomSourceDirs, applyGradleSourceOps, gradleProjectSourceRoots, kotlinModuleProofs, resolveJavaMainClass, ktorModuleNames, resolveKtorModule, androidManifestComponents, manifestLaunchClasses, parseManifestHeaders, antManifestEntries, webXmlClasses, webXmlMetadataComplete, osgiComponentDescriptors, serviceComponentClauses, serviceComponentMatches, dsAnnotationsInherit, dsAnnotationsInheritValue };
