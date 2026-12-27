# AGENTS.md — deadcode-map

Guide for CLI agents (human or AI) working in this repo.

## What this repo is

deadcode-map finds dead code, proves it is dead, and shows it on a map.
JS / TypeScript, Python, and Java (private-only SAFE, off by default —
opt in with `--java-safe` while measuring; see README "Java scope").
Every finding is graded `SAFE` / `REVIEW` / `KEEP`
and carries its evidence (importers, callers, string mentions, git age, coverage).
`--fix` / `--prove` act on SAFE only. The map is a single self-contained HTML file.

- `src/discover.js` — file walk + entry-point detection.
- `src/parse-js.js`, `src/parse-py.js` — tree-sitter parsers;
  `src/parse-vue.js` / `src/parse-svelte.js` / `src/parse-gjs.js` —
  single-file-component parsers over them.
- `src/graph.js` — import resolution + reachability from entry points.
- `src/confidence.js` — SAFE / REVIEW / KEEP grading with evidence.
- `src/git.js`, `src/coverage.js` — git age/churn and coverage evidence (Cobertura / JaCoCo XML, lcov).
- `src/map.js` — single-file offline HTML map.
- `src/fix.js` — SAFE-only deletion, one file at a time.
- `src/prove.js` — isolated git worktree + test run.
- `src/baseline.js` — `.deadcode-map.json` grandfathering for CI.
- `src/mcp-server.js` — MCP server (stdio): tools `scan_repo`, `explain_finding`,
  `prove_safe`, `fix_safe`, `get_map`, `status`; prompt `cleanup-dead-code`; resource
  `deadcode://map/{path}`. Stdout is the JSON-RPC channel — never `console.log`
  in MCP mode, `console.error` only.
- `plugins/deadcode-map/` — Claude Code plugin (skill, slash command, MCP launcher).
- `docs/` — web checker (regex-based analyzer, not the full engine).
- `fixtures/` — planted dead items + known live items. Fixture directories are
  excluded from scans by default; use `--include-fixtures` to scan them.

## How to run things

```sh
npm install          # install dependencies (Node 18+)
npm test             # fixtures + CLI + MCP tests (node --test)
node --test test/web-analyzer.test.js   # web checker tests
node bin/deadcode-map.js .              # dogfood: scan this repo
npm run mcp          # start the MCP server on stdio
```

## Dogfood

Run the tool on itself before claiming a change is clean:

```sh
node bin/deadcode-map.js .
```

It must report **0 findings**. If your change introduces a finding, fix the
code (or the analyzer) — do not add a baseline to hide it. With
`--include-fixtures` the planted fixture data still reports (14416 findings,
76 SAFE / 13341 REVIEW / 999 KEEP, 0 in `src/`); that is expected.
(Remaining script-launch spellings — a PowerShell encoded
command (`pwsh -EncodedCommand <base64 UTF-16LE>`), a batch
`start [/wait] ci\build.bat` launch and a fish script
(`fish ci/build.fish`, a `shell: fish` step) were never
read: a code file only the launched script runs graded
file + symbol SAFE. An encoded command now decodes exactly
(strict base64, UTF-16LE; invalid or UTF-8 payloads register
nothing) and scans as PowerShell in a child process, so a
script it names follows and -WorkingDirectory / Set-Location
resolve its commands. Batch `start` launches a batch file
or an interpreter command in a new process — /wait, /b, a
quoted title, /d <dir> and /affinity are read, a bare batch
name resolves in the current directory, and naming a .ps1
or .fish file only opens its file association. A fish
script is followed and parsed as fish: comments and echo
register nothing, cd moves the working directory, (status
dirname) and a variable set from it name the script's
directory, `fish -n` executes nothing, and an interpreter
handed another language's script (bash ci/build.fish, fish
ci/build.sh) registers nothing. Measured first on
hidden_files/script-launch-measure-2026-12-27/ (20
packages): every shape graded exactly like the
unreferenced-script control (4 findings, 2 false SAFE).
Fixture script-launch-entries (58 packages); 59 tests, 40
bite-checked failing pre-fix (19 controls pass by design).
Suite 2289 (2288 pass, 1 skipped); dogfood 0;
--include-fixtures 14416 (76/13341/999), 0 in src/.
--fix smoke on the fish native-image package without its
workflow removes exactly the 3 planted SAFEs, MyDto
intact, re-scan 0 SAFE. Bench clones not on disk this
run, so no bench re-scan. Limits recorded: PowerShell
`start` (the Start-Process alias) is not read as a batch
launch, fish function bodies are read line-wise like every
command surface, and the web analyzer does not follow
script files.)
(PowerShell and batch script files named by a command
surface — the shell-script reader followed `bash
ci/build.sh`, but the Windows spellings (`pwsh -File
ci/build.ps1`, `powershell -ExecutionPolicy Bypass -File
ci\build.ps1`, a `shell: pwsh` step's `./ci/build.ps1`,
`pwsh -Command`, an Azure PowerShell task's filePath,
`call ci\build.bat`, `cmd /c ci\build.bat`, Import-Module)
were never read: a code file only the script runs graded
file + symbol SAFE, and a Maven/Gradle/native-image
invocation inside it recorded nothing. Each followed file
is now parsed in its own language — PowerShell comments,
Write-Host and Get-Content register nothing, batch rem /
:: comments, echo and type register nothing, $PSScriptRoot
/ %~dp0 and a variable assigned from them (and Join-Path)
name the script's directory, Set-Location / Push-Location
/ Pop-Location and cd /d move the working directory, and a
dot-sourced or called script's cd moves the caller while a
pwsh -File child process's does not. A bare `build.ps1` is
a PATH lookup and follows nothing; a bare `build.bat`
inside a batch file or after `call` does run, cmd searches
the current directory first. Workflow and composite-action
`shell:` values (step, job and workflow defaults), Azure
pwsh/powershell/CmdLine kinds, Jenkins bat/powershell,
AppVeyor cmd/ps maps and a Dockerfile SHELL
powershell/cmd now scan in their own language, and an
Azure Bash/PowerShell task's filePath script is followed.
Measured first on
hidden_files/powershell-batch-measure-2026-12-27/ (35
packages): every shape graded exactly like the
unreferenced-script control (4 findings, 2 false SAFE, no
entry) and native-image inside a .ps1 registered nothing;
only dot-sourcing registered, by accident. Fixture
powershell-batch-entries (79 packages); 80 tests, 57
bite-checked failing pre-fix (23 controls pass by design).
Suite 2230 (2229 pass, 1 skipped); dogfood 0;
--include-fixtures 14278 (76/13203/999), 0 in src/.
--fix smoke on the native-image .ps1 package without its
workflow removes exactly the 3 planted SAFEs, MyDto
intact, re-scan 0 SAFE. Bench clones not on disk this
run, so no bench re-scan. Limits recorded: an encoded
command is not decoded, `start` and batch subroutine
reachability are read line-wise like every command
surface, and the web analyzer does not follow script
files.)
(Shell script files named by a command surface — a
workflow step, Makefile recipe, package.json script,
justfile recipe, GitLab script or Dockerfile RUN that
runs `bash ci/build.sh`, `./ci/build.sh` or
`source ci/env.sh` executes the commands inside that
file, but the file itself was never read: a code file
only the script runs graded file + symbol SAFE, and a
Maven/Gradle/native-image invocation inside it recorded
nothing. Only a script in command position is followed
(env assignments and command prefixes may precede it, an
interpreter with flags or `source` / `.` names it, a
direct invocation must carry a path — a bare `build.sh`
is a PATH lookup); echo/cat/chmod/comment/docker-run
arguments, a variable and a missing file follow nothing.
The script's commands resolve from the invoking
command's working directory, a sourced script's `cd`
moves the caller and an executed script's does not,
`$(dirname "$0")` and a variable assigned from it name
the script's own directory, and nesting is bounded with
include cycles terminating. Measured first on
hidden_files/shell-script-follow-measure-2026-12-26/
(26 packages): every script-named shape graded exactly
like the unreferenced-script control (4 findings, 2
false SAFE, no entry) and native-image inside a script
registered nothing. Fixture shell-script-entries (34
packages); 35 tests, 24 bite-checked failing pre-fix
(11 controls pass by design). Suite 2150 (2149 pass, 1
skipped); dogfood 0; --include-fixtures 14100
(76/13025/999), 0 in src/. --fix smoke on the
unreferenced-script Java package removes exactly the 3
planted SAFEs, MyDto intact, re-scan 0 SAFE. Bench
clones not on disk this run, so no bench re-scan.
Limits recorded: heredoc bodies and function-call
reachability inside a script are read line-wise like
every command surface; the web analyzer does not follow
script files.)
(Bare GraalVM native-image command lines — the builder
also runs directly from a command surface: a workflow
run step, Makefile recipe, GitLab script, Dockerfile
RUN, package.json script or justfile recipe spelling
out `native-image -cp target/classes com.example.Main`
names the main class on a command line no build file
declares, and it was completely unread. The shell
readers now record a native-image invocation in command
position (a $GRAALVM_HOME/bin/native-image path counts
by basename; an echo segment, a docker run argument
and --version register nothing) and discover() applies
it through the same argument readers as the
Maven/Gradle buildArgs: a bare or --module main class,
-H:Class, the class-list options, --features and
-H:Preserve (none resets earlier selections) register,
an @argument file expands relative to the command's
working directory bounded by the scan root, and
classes resolve under that directory first — a step
that cd's into a module names its class, not a
sibling's — falling back to the scan root. A shell
variable is never taken for a class name, and a plain
shell script file is not a command surface (the same
limit the Maven/Gradle invocation recording has).
Measured first on
hidden_files/native-image-command-measure-2026-12-26/
(14 packages): every shape graded exactly like the
no-file control (9 findings, no entry), 0 false SAFE.
Fixture native-image-entries grows to 208 packages
(24 new); 24 tests, 16 bite-checked failing pre-fix
(8 controls pass by design), plus the web pin. Suite
2115 (2114 pass, 1 skipped); dogfood 0;
--include-fixtures 14023 (76/12948/999), 0 in src/.
--fix smoke on gq-workflow-jar removes exactly the 3
planted SAFEs, MyDto intact, re-scan 0 SAFE. Bench
clones not on disk this run, so no bench re-scan.
Limits recorded: a plain shell script file a CI step
names is not followed; the web analyzer registers
none of the files (web pin).)
(GraalVM native-image @argument files — either surface
that names builder options can name an @file instead:
the Maven native plugin's and the Gradle graalvmNative
main/all binaries' buildArgs, and a shipped
native-image.properties Args. The file holds options
in Java launcher argument-file syntax (comments,
quoted tokens), a first-line value-continuations
marker joins an option ending in =... to the following
values with commas, and expansion is in place, so a
-H:Preserve=none inside a file resets only earlier
selections. From buildArgs the file is command line:
a bare or --module main class, -H:Class, the
class-list options and -H:Preserve register like the
direct forms, resolved relative to the module/project
directory. From properties Args the reference resolves
relative to the properties file's shipped directory
inside the same classpath entry on every shipped
surface, and expanded options keep the properties
restrictions — a bare class, --module or -H:Preserve
there registers nothing. An escaping properties
reference, a missing or unreferenced file, another
plugin's buildArgs and a nested @file (recursion is
dev-docs only so far) register nothing. Measured
first on
hidden_files/native-image-argfile-measure-2026-12-26/
(12 packages): no @file shape registered, 0 false
SAFE. Fixture native-image-entries grows to 184
packages (27 new); 27 tests, 20 bite-checked failing
pre-fix (7 controls pass by design), plus the web
pin. Suite 2091 (2090 pass, 1 skipped); dogfood 0;
--include-fixtures 13768 (76/12693/999), 0 in src/.
--fix smoke on fk-properties-argfile-escape removes
exactly the 3 planted SAFEs, MyDto intact, re-scan
0 SAFE. Bench clones not on disk this run, so no
bench re-scan. Limits recorded: nested @file
recursion and --disable-@files are unread; a
properties-referenced .args file is read beside the
source properties file whether or not the build ships
it (over-credit only hides REVIEWs); the web analyzer
registers none of the files (web pin).)
(GraalVM -H:Preserve build arguments — GraalVM 25 keeps
whole packages, modules or the classpath in the
executable with -H:Preserve, but the option is
command-line only: GraalVM's PreserveHelp says it
"cannot be embedded in the native-image.properties
files", so the ranked properties-Args surface is a
control, pinned as one. The reader reads the declared
command line instead — the Maven native-maven-plugin's
<buildArgs> (<buildArg> and <arg> forms, property
substitution, parent-inherited config) and the Gradle
graalvmNative main/all binaries' buildArgs.add/addAll
(Groovy and Kotlin DSL) — and registers every class a
selector keeps main-class-shaped, resolved inside the
owning module, Kotlin included: all, module=<module>
(the module-info.java declaring it; ALL-UNNAMED is the
classpath), package=<package> and package=<package>.*
(the package and its subpackages); none resets earlier
selections in order. The test binary, the Maven test
goal and skipNativeBuild build no application image
and register nothing; another plugin's buildArgs never
reach the builder; path=<cp-entry> names build output
or a dependency jar, not checked-in sources. Measured
first on hidden_files/preserve-measure-2026-12-26/
(8 packages): Preserve unread on every surface, the
properties copy identical to no-file, 0 false SAFE.
Fixture native-image-entries grows to 134 packages
(16 new); 16 tests, 8 bite-checked failing pre-fix
(8 controls pass by design), plus the web pin. Suite
2041 (2040 pass, 1 skipped); dogfood 0;
--include-fixtures 13292 (76/12217/999), 0 in src/.
--fix smoke on dt-maven-preserve-none removes exactly
the 4 planted SAFEs, MyDto intact, re-scan 0 SAFE.
Bench clones not on disk this run, so no bench
re-scan. Limits recorded: path= selectors, Preserve
on a bare native-image command line in CI/scripts,
and preserved members beyond the class shape (public
methods REVIEW, dead privates SAFE) are unread; the
web analyzer registers none of the files (web pin).)
(GraalVM native-image.properties Args — the builder picks
up native-image.properties anywhere below
META-INF/native-image automatically and turns its Args
property into command-line options, but the file was
completely unread: a shipped copy graded exactly like
the docs copy. The Args options that name classes now
register them main-class-shaped on every surface the
other native-image readers use, nested '$' names to the
outer file, Kotlin included, resolved inside the owning
module: -H:Class (the entry-point class, its main
method framework-invoked), --initialize-at-build-time
and --initialize-at-run-time, --link-at-build-time,
--trace-class-initialization and --features (the
feature implementation classes the builder
instantiates). -H:IncludeResourceBundles names bundle
base names, not classes (the resource-config name
rule), -H:IncludeResources names resource patterns,
-H:Name and the ImageName property name the output
executable, and JavaArgs goes to the builder JVM — none
register. A package entry in an initialization or link
list registers only an exact class-name match (packages
are not expanded), a repeated Args key keeps only its
last value (Java properties semantics), and unshipped
copies register nothing. Measured first on
hidden_files/native-image-properties-measure-2026-12-26/
(9 packages): shipped identical to docs and no-file
(9 findings), 0 false SAFE. Fixture
native-image-entries grows to 118 packages (25 new);
25 tests, 17 bite-checked failing pre-fix (8 controls
pass by design), plus the web pin. Suite 2025 (2024
pass, 1 skipped); dogfood 0; --include-fixtures 13111
(76/12036/999), 0 in src/. --fix smoke on
cv-properties-docs removes exactly the 3 planted SAFEs,
MyDto intact, re-scan 0 SAFE. Bench corpus not
re-scanned this run (execution-risk notice on the
external clones); a filename-only check found no
META-INF/native-image/native-image.properties in the
bench clones, so the reader cannot fire there. Limits
recorded: package entries are not expanded to their
classes; -H:Preserve and bare positional / --module
main-class Args are unread; the web analyzer registers
none of the files (web pin).)
(Legacy GraalVM resource-config.json bundle classNames —
the last legacy per-feature native-image file was read
only as a control: its resources patterns and bundle
base name name classpath resources, but a bundles
entry's classNames name the ResourceBundle subclasses
(the locale classes, e.g. Messages_en) the runtime
loads by name, and a shipped copy graded exactly like
the docs copy. Each classNames entry now registers
main-class-shaped on every surface the other
native-image readers use, nested '$' names to the
outer file, Kotlin included, resolved inside the
owning module; patterns, the bundle base name (with
locales), unshipped copies and malformed JSON
register nothing, a condition only gates when an entry
applies. Measured first on
hidden_files/resource-bundle-measure-2026-12-25/
(8 packages), 0 false SAFE. Fixture
native-image-entries grows to 93 packages (19 new);
19 tests, 14 bite-checked failing pre-fix (5 controls
pass by design), plus the web pin. Suite 2000 (1999
pass, 1 skipped); dogfood 0; --include-fixtures 12859
(76/11784/999), 0 in src/. --fix smoke on
bx-resource-docs removes exactly the 3 planted SAFEs,
MyDto intact, re-scan 0 SAFE. Bench corpus
byte-identical before/after, findings and reasons
hashed (gson 3086, junit5 12587, okio 1598, moshi
1676, kotlinx-datetime 1515, vue2 1116,
flask-sqlalchemy 413, commons-lang 8524, guava 43094;
no bench repo ships a resource-config.json — find
this run). Limits recorded: the unified file's
resources bundle entry names only a base name (no
classNames in the current schema), so it stays a
control; the web analyzer registers none of the
files (web pin).)
(Legacy GraalVM jni/serialization config — the last two
per-feature native-image files, deprecated since the
JDK 23 consolidation but still accepted, were
completely unread: a shipped copy graded exactly like
the docs copy. A jni-config.json entry has the
reflect-config shape (the JDK 21 reference says its
example is the same), because native code looks the
class and its named methods and fields up by name; a
serialization-config.json object registers each types
entry plus its customTargetConstructorClass (whose
constructor deserialization calls) and each proxies
interface, while lambdaCapturingTypes name where a
serialized lambda is defined and register nothing.
Both register main-class-shaped on every surface the
other native-image readers use, nested '$' names to
the outer file, Kotlin included, resolved inside the
owning module; unshipped copies and malformed JSON
register nothing, a condition only gates when an entry
applies. Measured first on
hidden_files/jni-serialization-measure-2026-12-25/
(9 packages), 0 false SAFE. Fixture native-image-entries
grows to 74 packages (23 new); 23 tests, 16
bite-checked failing pre-fix (7 controls pass by
design), plus the web pin. Suite 1981 (1980 pass, 1
skipped); dogfood 0; --include-fixtures 12666
(76/11591/999), 0 in src/. --fix smoke on ba-jni-docs
removes exactly the 2 planted SAFEs, DTO intact,
re-scan 0 SAFE. Bench corpus byte-identical
before/after, findings and reasons hashed (gson 3086,
junit5 12587, okio 1598, moshi 1676,
kotlinx-datetime 1515, vue2 1116, flask-sqlalchemy
413, commons-lang 8524, guava 43094; no bench repo
ships either file — find this run). Limits recorded:
parameterTypes classes register nothing beyond string
mention; the web analyzer registers none of the files
(web pin).)
(Unified GraalVM reachability metadata — the
per-feature native-image files were consolidated into
reachability-metadata.json in GraalVM for JDK 23 and
are deprecated but still accepted, and the tracing
agent now writes the unified file, but it was
completely unread: a shipped copy graded exactly like
the docs copy. Its schema allows exactly reflection,
resources and foreign top-level keys — JNI and
serialization are jniAccessible / serializable flags
on a reflection entry, not top-level arrays. A shipped
META-INF/native-image/**/reachability-metadata.json
now registers each reflection entry's type (named
methods, fields and allDeclared/allPublic member sets
framework-invoked, private included), each interface
of a proxy type object, and each
foreign.directUpcalls class with the method native
code calls, main-class-shaped on every surface the
legacy reader uses, nested '$' names to the outer
file, Kotlin included, resolved inside the owning
module. Resources entries (classpath resources and
bundle base names), a lambda type object, top-level
jni/serialization arrays, unshipped copies and
malformed JSON register nothing; a condition only
gates when an entry applies. Measured first on
hidden_files/reachability-metadata-measure-2026-12-25/
(10 packages), 0 false SAFE. Fixture
native-image-entries grows to 51 packages; 21 new
tests, 14 bite-checked failing pre-fix (7 controls
pass by design), plus the web pin. Suite 1958 (1957
pass, 1 skipped); dogfood 0; --include-fixtures 12447
(76/11372/999), 0 in src/. --fix smoke on
ag-reachability-docs removes exactly the 2 planted
SAFEs, the DTO class intact, re-scan 0 SAFE. Bench
corpus byte-identical before/after, findings and
reasons hashed (gson 3086, junit5 12587, okio 1598,
moshi 1676, kotlinx-datetime 1515, vue2 1116,
flask-sqlalchemy 413, commons-lang 8524, guava 43094;
junit5 ships a real unified file naming
UniqueId$SerializedForm, which now registers — the
class was already referenced in code, so findings are
unchanged). Limits recorded: legacy jni-config.json /
serialization-config.json are unread;
parameterTypes classes register nothing beyond string
mention; the web analyzer registers none of the files
(web pin).)
(GraalVM native-image metadata — the native-image builder
searches META-INF/native-image and any subdirectory below
it (conventionally <group.id>/<artifact.id>) for
reflect-config.json and proxy-config.json and includes
every file it finds, but neither registered. A reflect
entry names a class plus the methods and fields accessed
reflectively, private members included, or the
allDeclared and allPublic flags covering whole member
sets; a proxy entry names the interfaces a JDK dynamic
proxy implements, as an interfaces object or the legacy
bare array. Measured first on
hidden_files/native-image-measure-2026-12-25/
(9 packages): both files were completely unread —
shipped, docs and test-resources copies identical
(reflect 9 findings, proxy 4), the named class REVIEW
with no entry evidence, a named private method REVIEW
only through string mention, 0 false SAFE. Both files
now register each named class main-class-shaped on
every surface the spring.factories reader uses —
effective Maven/Gradle resource roots (targetPath
landing on the Maven side), module-root META-INF,
no-build src/main/resources, a war's WEB-INF/classes
classpath, and assembly descriptors shipping them
under META-INF/native-image (<file> and <fileSet>) —
resolved inside its own module, nested '$' names to
the outer file, Kotlin included. The members a reflect
entry names are framework-invoked via the nativeImage
entry flag, their parameters part of the reflective
signature; unnamed dead private members stay SAFE.
Unshipped copies and malformed JSON register nothing;
a typeReachable condition only gates when an entry
applies; the companion resource-config.json names
classpath resources, not classes. Fixture
native-image-entries (30 packages); 30 tests, 19
bite-checked failing pre-fix (11 controls pass by
design), plus the web pin. Suite 1937 (1936 pass, 1
skipped); dogfood 0; --include-fixtures 12248
(76/11173/999), 0 in src/. --fix smoke on
m-reflect-docs removes exactly the 2 planted SAFEs,
the DTO class intact, re-scan 0 SAFE. Bench corpus
byte-identical before/after, findings and reasons
(gson 3086, junit5 12587, okio 1598, moshi 1676,
kotlinx-datetime 1515, vue2 1116, flask-sqlalchemy
413, commons-lang 8524, guava 43094; no bench repo
ships either file — gson's reflect-config.json sits in
src/test/resources and junit5 carries the unified
reachability-metadata.json, both found this run).
Limits recorded: jni-config.json, serialization-config
and the unified reachability-metadata.json are unread;
parameterTypes classes register nothing beyond string
mention; the web analyzer registers neither file
(web pin).)
(Spring AOT factories and namespace handlers — a shipped
META-INF/spring/aot.factories is the AOT engine's reflective
registry (RuntimeHintsRegistrar,
BeanRegistrationAotProcessor,
BeanFactoryInitializationAotProcessor and library keys
alike are loaded from it by interface name at build time)
and a shipped META-INF/spring.handlers maps an XML schema
namespace URI to the NamespaceHandler class Spring's XML
parsing instantiates by name, but neither registered.
Measured first on
hidden_files/spring-aot-handlers-measure-2026-12-25/
(9 packages): both files were completely unread, shipped
and absent shapes identical (aot 9 findings, handlers 10),
interface-method parameters REVIEW, 0 false SAFE. Both
files now register each named class main-class-shaped on
every surface the spring.factories reader uses — effective
Maven/Gradle resource roots (targetPath landing on the
Maven side), module-root META-INF, no-build
src/main/resources, a war's WEB-INF/classes classpath, and
assembly descriptors shipping them to META-INF (<file> and
<fileSet>) — resolved inside its own module, nested '$'
names to the outer file, Kotlin included, properties
syntax honored ('#'/'!' comments, '=' or ':' separators,
backslash continuations; the properties parser now reads
backslash-escaped key characters, which is how a handlers
URI spells its ':' delimiter). Non-private method
parameters are framework contract via the factoriesClass
entry flag. Unshipped copies register nothing; an
unescaped ':' in a handlers URI is a properties separator
and names no class, a comma in a handlers value is not a
class name, and the companion spring.schemas file maps
schema locations to classpath resources, not classes.
Fixture spring-aot-handlers-entries (41 packages); 41
tests, 27 bite-checked failing pre-fix (14 controls pass
by design), plus the web pin. Suite 1906 (1905 pass, 1
skipped); dogfood 0; --include-fixtures 12002
(76/10927/999), 0 in src/. --fix smoke on
ae-handlers-docs removes exactly the 2 planted SAFEs, the
handler class intact, re-scan 0 SAFE. Bench corpus
byte-identical before/after, findings and reasons (gson
3086, junit5 12587, okio 1598, moshi 1676,
kotlinx-datetime 1515, vue2 1116, flask-sqlalchemy 413,
commons-lang 8524, guava 43094; no bench repo carries an
aot.factories or spring.handlers file — find this run).
Limits recorded: the web analyzer registers neither file
(web pin).)
(Generic Spring import candidates — ImportCandidates
(org.springframework.boot.context.annotation, since Boot
2.7) is not auto-configuration-specific:
ImportCandidates.load(annotation, classLoader) reads
META-INF/spring/<fully-qualified annotation name>.imports
from every jar on the classpath, and a library's
ImportSelector imports the named configuration classes
the same way Boot's selector imports the classes in
AutoConfiguration.imports, so a starter for a custom
@Enable* annotation names its entry classes only there.
Measured first on
hidden_files/spring-imports-measure-2026-12-25/
(9 packages): a custom-annotation imports file graded
exactly like the no-file control (7 findings, no entry),
0 false SAFE. A shipped META-INF/spring/*.imports file
now registers each named class main-class-shaped on
every surface the auto-configuration reader uses —
effective Maven/Gradle resource roots (targetPath
landing on the Maven side), module-root META-INF/spring,
no-build src/main/resources, a war's WEB-INF/classes
classpath, and assembly descriptors shipping it to
META-INF/spring (<file> and <fileSet>) — resolved inside
its own module, nested '$' class and annotation names
included, Kotlin included. The file name must be a
dotted annotation name: a name with no package, or a
malformed segment, registers nothing, and one dotted
name is dead — EnableAutoConfiguration, since Boot's
selector loads candidates for the AutoConfiguration
annotation, never for EnableAutoConfiguration (the
classic starter mistake, pinned as a control like the
legacy spring.factories key). Unshipped copies (docs,
test resources, a replaced or excluded resource root, a
targetPath landing elsewhere) register nothing. The
spring-autoconfig s-other-imports-file package now
registers through this reader. Fixture
spring-imports-entries (28 packages); 28 tests, 17
bite-checked failing pre-fix (11 controls pass by
design, one already registering through the
AutoConfiguration file), plus the web pin. Suite 1864
(1863 pass, 1 skipped); dogfood 0; --include-fixtures
11647 (76/10572/999), 0 in src/. --fix smoke on e-docs
removes exactly the 1 planted SAFE, the named class
intact, re-scan 0 SAFE. Bench corpus byte-identical
before/after, findings and reasons (gson 3086, junit5
12587, okio 1598, moshi 1676, kotlinx-datetime 1515,
vue2 1116, flask-sqlalchemy 413, commons-lang 8524,
guava 43094; no bench repo carries a META-INF/spring
imports file — find this run). Limits recorded: a
shipped imports file whose selector was dropped still
registers its classes (over-credit only hides REVIEWs);
the web analyzer registers no import candidates (web
pin).)
(Spring Boot auto-configuration replacements — when a
starter renames an auto-configuration class, Boot reads
META-INF/spring/org.springframework.boot.autoconfigure.AutoConfiguration.replacements
from the jar to resolve the old name in excludes and
before/after ordering to the new class (old=new,
properties syntax), and the docs say the imports file
should also only reference the replacement class.
Measured first on the spring-autoconfig fixture:
y-replacements-only graded exactly like the no-file
control (7 findings, no entry), 0 false SAFE. A shipped
replacements file now registers its replacement class
main-class-shaped on every surface the imports reader
uses — effective Maven/Gradle resource roots (targetPath
landing on the Maven side), module-root META-INF/spring,
no-build src/main/resources, a war's WEB-INF/classes
classpath, and assembly descriptors shipping it to
META-INF/spring (<file> and <fileSet>) — resolved inside
its own module, nested '$' names to the outer file,
Kotlin included, properties syntax honored ('#'/'!'
comments, '=' or ':' or whitespace separators, backslash
continuations; the properties parser is shared with
spring.factories). The old name is only a lookup key: a
class still present under it registers nothing, and
unshipped copies (docs, test resources, a replaced or
excluded resource root, a targetPath landing elsewhere),
a different META-INF/spring/*.replacements file and a
malformed entry register nothing. Fixture
spring-replacements-entries (26 packages); 26 tests, 16
bite-checked failing pre-fix (10 controls pass by
design), plus the web pin. Suite 1835 (1834 pass,
1 skipped); dogfood 0; --include-fixtures 11423
(76/10393/954), 0 in src/. --fix smoke on d-docs
removes exactly the 1 planted SAFE, the replacement
class intact, re-scan 0 SAFE. Bench corpus
byte-identical before/after, findings and reasons (gson
3086, junit5 12587, okio 1598, moshi 1676,
kotlinx-datetime 1515, vue2 1116, flask-sqlalchemy 413,
commons-lang 8524, guava 43094; no bench repo carries a
replacements file — find this run). Limits recorded: a
replacements file whose imports entry was dropped still
registers the replacement class (over-credit only hides
REVIEWs); the web analyzer registers no replacement
classes (web pin).)
(Spring factories registration — a shipped
META-INF/spring.factories is the reflective registry Boot
and Spring Framework read from the jar:
EnvironmentPostProcessor, ApplicationListener,
ApplicationContextInitializer, FailureAnalyzer,
SpringApplicationRunListener, BootstrapRegistryInitializer
and AutoConfigurationImportFilter are still loaded from
it, and libraries define their own keys the same way, so
every key's comma-separated class list names classes
nothing in code references. Measured first on the
spring-autoconfig probe (g/h packages): the file was
completely unread, shipped and absent shapes identical,
interface-method parameters REVIEW, 0 false SAFE. A
shipped file now registers each named class
main-class-shaped on every surface the imports reader
uses — effective Maven/Gradle resource roots (targetPath
landing on the Maven side), module-root META-INF,
no-build src/main/resources, a war's WEB-INF/classes
classpath, and assembly descriptors shipping it to
META-INF (<file> and <fileSet>) — resolved inside its
own module, nested '$' names to the outer file, Kotlin
included, properties syntax honored ('#'/'!' comments,
'=' or ':' separators, backslash continuations). Its
non-private method parameters are framework contract,
never unused-parameter findings (graph.js marks them via
the factoriesClass entry flag). The legacy
EnableAutoConfiguration key registers nothing: Boot 2.7
moved auto-configuration to the imports file and Boot 3
removed the factories key, so a class named only there
stays unregistered rather than hiding a class current
Boot never loads. Unshipped copies (docs, test
resources, a replaced or excluded resource root, a
targetPath landing elsewhere) register nothing. Fixture
spring-factories-entries (26 packages); 26 tests, 18
bite-checked failing pre-fix (8 controls pass by
design), plus the web pin. Suite 1808 (1807 pass,
1 skipped); dogfood 0; --include-fixtures 11211
(76/10224/911), 0 in src/. --fix smoke on m-docs
removes exactly the 2 planted SAFEs, the processor
class intact, re-scan 0 SAFE. Bench corpus
byte-identical before/after, findings and reasons (gson
3086, junit5 12587, okio 1598, moshi 1676,
kotlinx-datetime 1515, vue2 1116, flask-sqlalchemy 413,
commons-lang 8524, guava 43094; no bench repo carries a
spring.factories file — find this run). Limits recorded:
a Boot 2.x-only starter's legacy-key entry stays a
false REVIEW; the AutoConfiguration.replacements file
registers nothing; the web analyzer registers no
factories classes (web pin).)
(Spring Boot auto-configuration registration — Boot loads an
@AutoConfiguration class only when the published jar names it in
META-INF/spring/org.springframework.boot.autoconfigure.AutoConfiguration.imports
(one class name per line, '#' comments, nested classes with '$')
and never component-scans it, so nothing in code references a
starter library's entry class, and @AutoConfiguration was also
missing from frameworks/spring.json, grading REVIEW where the
@Configuration twin graded KEEP. Measured first on
hidden_files/spring-autoconfig-measure-2026-12-24/ (9 packages):
the imports file was completely unread, shipped and unshipped
shapes identical, 0 false SAFE. A shipped imports file now
registers each named class main-class-shaped on every surface a
build ships it from — effective Maven/Gradle resource roots
(targetPath landing on the Maven side), module-root
META-INF/spring, no-build src/main/resources, a war's
WEB-INF/classes classpath, and assembly descriptors shipping it
to META-INF/spring (<file> and <fileSet>; a '.' outputDirectory
segment no longer breaks the shipped path) — resolved inside
its own module, nested '$' names to the outer file, Kotlin
included. @AutoConfiguration and the AutoConfigureBefore/After/
Order ordering annotations join the spring pack (and the web
pack copy) as stereotypes: the annotation alone registers
nothing, since Boot loads only through the file, but the class
grades KEEP and its private members REVIEW at most. An
unshipped copy (docs, test resources, a replaced or excluded
resource root, a targetPath landing elsewhere), a different
META-INF/spring/*.imports file, and the companion
AutoConfiguration.replacements lookup file register nothing.
Fixture spring-autoconfig-entries (26 packages); 26 tests, all
26 bite-checked failing pre-fix (the pack change bites the
controls too), plus the web pin. Suite 1781 (1780 pass,
1 skipped); dogfood 0; --include-fixtures 10999
(76/10012/911), 0 in src/. --fix smoke on e-imports-in-docs
removes exactly the 1 planted SAFE, the auto-configuration
class intact, re-scan 0 SAFE. Bench corpus byte-identical
before/after, findings and reasons (gson 3086, junit5 12587,
okio 1598, moshi 1676, kotlinx-datetime 1515, vue2 1116,
flask-sqlalchemy 413, commons-lang 8524, guava 43094; no bench
repo carries an AutoConfiguration imports file or annotation —
grep this run). Limits recorded: spring.factories registration
(EnvironmentPostProcessor and friends) is unread; the
replacements file registers nothing; the web analyzer
registers no auto-configurations (web pin).)
(Felix @Component validity attributes — ds = false
generates no Declarative Services descriptor and
componentAbstract = true marks an abstract service
description that is not added to the descriptor, only
reused through inheritance, so on a concrete class
both register nothing while a subclass still inherits
the declarations; only the literal values count, a
constant expression still registers. The annotation's
activate / deactivate / modified attributes name the
lifecycle methods the runtime calls by name on the
component instance — private included, through the
superclass chain under the DS accessibility table —
and a bare @Component carrying a Felix-only element
(componentAbstract, ds, activate, deactivate,
modified, inherit) is Felix's, since the OSGi and bnd
annotations declare none of them; an OSGi @Component
with an activate attribute names nothing, and
enabled = false still registers. Measured first on
hidden_files/felix-validity-2026-12-24/ (21 packages
at HEAD 6f409b7): ds = false and componentAbstract =
true registered exactly like the plain control and
every named lifecycle method graded REVIEW with its
parameter, 0 false SAFE. Fixture felix-validity-entries
(21 packages); 21 tests, 14 bite-checked failing
pre-fix (7 controls pass by design), plus the web pin.
Suite 1754 (1753 pass, 1 skipped); dogfood 0;
--include-fixtures 10791 (76/9845/870), 0 in src/.
--fix smoke on c-ds-false removes exactly the 2
planted SAFEs, Provider intact, re-scan 0 SAFE. Bench
corpus byte-identical before/after, findings and
reasons (gson 3086, junit5 12587, okio 1598, moshi
1676, kotlinx-datetime 1515, vue2 1116,
flask-sqlalchemy 413, commons-lang 8524, guava 43094;
no bench repo carries Felix SCR annotations — grep
this run). Limits recorded: a ds / componentAbstract
constant expression still registers; lifecycle
attributes on a base class are not inherited; the
default activate / deactivate method names are not
credited without the attribute or an annotation; the
web analyzer registers no DS components (web pin).)
(Felix @Component inheritance defaults — the Felix SCR
annotation's inherit attribute defaults to true, so a
plain subclass inherits the service, property and
reference declarations of base classes that themselves
carry @Component, and inherit = false opts out; batch
158 read only an explicit inherit = true, so a plain
subclass graded its base reference members REVIEW.
An inherited @Service naming a type the component does
not provide now registers nothing, exactly like an own
one, while an own or inherited declaration naming a
provided type registers and a superclass that is not a
component ends the walk. Measured first on
hidden_files/felix-inherit-default-2026-12-24/ (15
packages at HEAD 6a613b8): plain shapes 15 findings
against the 8-finding inheriting shape, inherited
unprovided @Service still registered, 0 false SAFE.
Fixture felix-inherit-entries (15 packages); 15 tests,
10 bite-checked failing pre-fix (5 controls pass by
design), the corrected f-felix-plain-inherit package
in ds-inherit-optin-entries also bite-checked, plus
the web pin. Suite 1732 (1731 pass, 1 skipped);
dogfood 0; --include-fixtures 10482 (76/9547/859), 0
in src/. --fix smoke on b-inherit-false removes
exactly the 2 planted SAFEs, companions intact,
re-scan 0 SAFE. Bench corpus byte-identical
before/after, findings and reasons (gson 3086, junit5
12587, okio 1598, moshi 1676, kotlinx-datetime 1515,
vue2 1116, flask-sqlalchemy 413, commons-lang 8524,
guava 43094; no bench repo carries Felix SCR
annotations — grep this run). Limits recorded: an
inherit value that is neither absent nor the literal
true/false inherits reference members but does not
unregister on an inherited @Service; a bare
@Component on a base class with no Felix import proof
ends the walk; the web analyzer registers no DS
components (web pin).)
(DS members inherited from a superclass — a name the
descriptor or a reference declares (lifecycle names,
derived/explicit bind/unbind/updated companions, a
reference field) is looked up by SCR on the component
instance, walking the superclass chain under the DS
accessibility table: public/protected from any
superclass, package-private only from a superclass in
the component's package, private only in the
implementation class itself; nearest accessible level
wins, interface defaults ride along. Annotations on
superclass members register nothing by default — bnd
does not inspect superclasses unless the build opts
into inheritance (unread). Measured first on
hidden_files/ds-inherited-2026-12-23/ (18 packages at
HEAD cce67ac): every inherited member graded REVIEW
with its parameter, 0 false SAFE. Java method/field
definitions record protectedMember (cache v31; web
Java parser ported for parity). Fixture
ds-inherited-entries (23 packages); 23 tests, 16
bite-checked failing pre-fix (7 controls pass by
design), plus the web pin. Suite 1699 (1698 pass, 1
skipped); dogfood 0; --include-fixtures 10003
(76/9090/837), 0 in src/. --fix smoke on
b-osgi-protected-base removes exactly the 2 planted
SAFEs, companions intact, re-scan 0 SAFE. Bench corpus
byte-identical before/after, findings and reasons (gson
3086, junit5 12587, okio 1598, moshi 1676,
kotlinx-datetime 1515, vue2 1116, flask-sqlalchemy 413,
commons-lang 8524, guava 43094; no bench repo carries DS
annotations — grep this run). Limits recorded:
superclass annotations under an inheritance opt-in
(-dsannotations-options: inherit, Felix inherit) are
unread; the web analyzer registers no DS members (web
pin).)
(DS reference companion methods — a Declarative Services
reference names its bind/unbind/updated event methods
without annotating them, and SCR calls them by name:
Felix class-level/field @Reference bind=/unbind= names
with bind<Name>/unbind<Name> defaults (strategy LOOKUP
calls none), OSGi @Reference on the bind method deriving
unbind/updated by prefix replacement ("-" declares none),
explicit names on a field or in @Component(reference =
...), bnd deriving or naming only the unbind method.
Measured first on hidden_files/ds-reference-2026-12-23/
(26 packages at HEAD 39e4f09): every companion graded
REVIEW with its parameter, default-named ones cascading
Helper REVIEW, the Kotlin bind method stayed KEEP (Kotlin
member definitions recorded no annotationDetails), 0
false SAFE. Companions of a registered component are now
framework-invoked, parameters included in the contract;
Kotlin method/property definitions record
annotationDetails with named arguments (cache v30).
Provenance mirrors the DS member gate; a bare name takes
the family its placement proves. Fixture
ds-reference-entries (32 packages); 32 tests, 25
bite-checked failing pre-fix (7 controls pass by
design), plus the web pin. Suite 1675 (1674 pass, 1
skipped); dogfood 0; --include-fixtures 9671
(76/8758/837), 0 in src/. --fix smoke on
b-felix-class-explicit removes exactly the 2 planted
SAFEs, companions intact, re-scan 0 SAFE. Bench corpus
byte-identical before/after, findings and reasons (gson
3086, junit5 12587, okio 1598, moshi 1676,
kotlinx-datetime 1515, vue2 1116, flask-sqlalchemy 413,
commons-lang 8524, guava 43094; no bench repo carries DS
annotations — grep this run). Limits recorded: a
companion inherited from a superclass is unread; the web
analyzer registers no DS companions (web pin).)
(Stapler databinding and web methods — Jenkins constructs
a Describable through its single public
@DataBoundConstructor (org.kohsuke.stapler) and calls its
public @DataBoundSetter methods for optional fields, and
a public @WebMethod is bound to HTTP by name while a
public @JavaScriptMethod (org.kohsuke.stapler.bind) is
callable from client-side proxies, but none registered.
Measured first on
hidden_files/stapler-databound-2026-12-23/ (9 packages at
HEAD ca0af83): the databound class reported the
11-finding unannotated control, web-method shapes kept
method + Helper cascade REVIEW, and a nested @Extension
DescriptorImpl did not root the outer databound members,
0 false SAFE. Databinding now registers main-class-shaped
on a concrete public class (nested only static) with a
public constructor; its public setters are
framework-invoked, a lone setter registers nothing, and
framework parameters are form fields, never
unused-parameter findings. Web/JavaScript methods must
be public and non-static, owner reached by traversal.
Provenance: fully qualified/single-type/wildcard/bare; a
local fake, javax.jws @WebMethod, or JavaScriptMethod
imported from org.kohsuke.stapler instead of .bind
registers nothing; bare doXxx and @RequirePOST alone
register nothing. Fixture stapler-entries (26 packages);
26 tests, 12 bite-checked failing pre-fix (14 controls
pass by design), plus the web pin. Suite 1642 (1641
pass, 1 skipped); dogfood 0; --include-fixtures 9292
(76/8380/836), 0 in src/. --fix smoke on a-control
removes exactly the 3 planted SAFEs, Provider intact,
re-scan 0 SAFE. Bench corpus byte-identical
before/after, findings and reasons (gson 3086, junit5
12587, okio 1598, moshi 1676, kotlinx-datetime 1515,
vue2 1116, flask-sqlalchemy 413, commons-lang 8524,
guava 43094; no bench repo carries these annotations —
grep this run). Limits recorded: Kotlin Stapler classes
are unread; doXxx/getXxx traversal and Jelly views are
unread; the web analyzer registers no Stapler surfaces
(web pin).)
(Checked-in OSGi DS descriptors + Service-Component header —
the @Component form registers through the descriptor the
build generates, but a hand-written or Eclipse PDE
descriptor names its implementation class only in XML,
and the Service Component Runtime reads it only when the
bundle manifest's Service-Component header lists the
shipped descriptor path. Measured first on
hidden_files/osgi-descriptor-2026-12-23/ (21 packages at
HEAD ca0af83): every header+descriptor shape reported the
8-finding descriptor-only shape, the bnd class-name
instruction the 11-finding control, 0 false SAFE. Shipped
descriptors collect from the effective Maven/Gradle
resource roots (targetPath landing on the Maven side),
the module-root OSGI-INF shape, the no-build
src/main/resources shape, and an assembly descriptor
shipping the XML; headers collect from the shipped
MANIFEST.MF on the same surfaces, a pom
<Service-Component> instruction, a bnd.bnd instruction,
and a Gradle manifest attribute / bnd instruction;
matching is per module, wildcards in the last path
segment. An instruction clause naming a class declares
that component directly. The implementation must be
concrete and public (nested only static/non-inner) and
provide any <provide> interface; enabled=false still
registers; lifecycle/reference members (activate/
deactivate/modified, reference bind/unbind/updated/
field, private included) are framework-invoked. Fixture
osgi-descriptor-entries (27 packages); 29 tests, 20
bite-checked failing pre-fix (9 controls pass by
design), plus the web pin. Suite 1615 (1614 pass, 1
skipped); dogfood 0; --include-fixtures 9010
(76/8106/828), 0 in src/. --fix smoke on c-no-header
removes exactly the 3 planted SAFEs, Provider intact,
re-scan 0 SAFE. Bench corpus byte-identical
before/after, findings and reasons (gson 3086, junit5
12587, okio 1598, moshi 1676, kotlinx-datetime 1515,
vue2 1116, flask-sqlalchemy 413, commons-lang 8524,
guava 43094; no bench repo carries a Service-Component
header or OSGI-INF descriptor — grep this run). Limits
recorded: Ant/webapp manifest headers and descriptors
shipped only by Ant copy tasks are unread; Felix
class-level @Reference bind= names are unread; the web
analyzer registers no DS descriptors (web pin).)
(Jenkins SezPoz indexes beyond @Extension — @Initializer /
@Terminator (hudson.init) run at startup / shutdown,
@CLIMethod / @CLIResolver (hudson.cli.declarative) expose a
method as a CLI command and resolve its instance, and
@OptionHandlerExtension auto-discovers an OptionHandler
class, all from the SezPoz index under META-INF/annotations,
but none registered. Measured first on
hidden_files/jenkins-index-2026-12-23/ (32 packages at HEAD
d5d8c9c): every registering shape reported the 12-finding
unannotated control (+4 false REVIEW), 0 false SAFE.
@Symbol only names an extension for DSL lookup (discovery
stays @Extension's job) and CLICommand is an ExtensionPoint
class, not an annotation — both pinned as controls. A
qualifying method is framework-invoked and its owner
registers main-class-shaped, gated on the real annotation's
provenance (fully qualified, single-type, wildcard or bare;
a same-named local annotation or another package's import
registers nothing) and each index's validity rule (an
initializer/terminator is static, or an instance method on
a class @Extension already registers; a @CLIMethod needs
its command name; a @CLIResolver is static and returns the
instance it resolves; an option handler reaches
OptionHandler through its supertype chain — unknown
external supertype fails open — and may be package-private
nested, Jenkins core's own shape), and not test code.
Fixture jenkins-index-entries (32 packages); 32 tests, 15
bite-checked failing pre-fix (17 controls pass by design),
plus the web pin. Suite 1585 (1584 pass, 1 skipped);
dogfood 0; --include-fixtures 8729 (76/7825/828), 0 in
src/. --fix smoke on w-symbol-only removes exactly the 3
planted SAFEs, Provider intact, re-scan 0 SAFE. Bench
corpus byte-identical before/after, findings and reasons
(gson 3086, junit5 12587, okio 1598, moshi 1676,
kotlinx-datetime 1515, vue2 1116, flask-sqlalchemy 413,
commons-lang 8524, guava 43094; no bench repo carries
these annotations — grep this run). Limits recorded:
Kotlin Jenkins classes are unread; @DataBoundConstructor /
Stapler @WebMethod surfaces are unread; the web analyzer
registers none of these indexes (web pin).)
(OSGi Declarative Services component registration —
@Component (org.osgi.service.component.annotations) is
processed at build time into an OSGI-INF component
descriptor, and the legacy Apache Felix SCR annotations
(org.apache.felix.scr.annotations, service declared by a
separate @Service) and bnd's aQute.bnd.annotation.component
(provide=) generate the same descriptor, but none
registered: the @Component name earned only a
Spring-stereotype KEEP for the class, with no entry.
Measured first on hidden_files/osgi-component-2026-12-23/
(27 packages at HEAD fe049b2): every registering shape
reported 8 findings against the 7-finding registered
shape, 0 false SAFE. A qualifying class now registers
main-class-shaped (class finding suppressed — a proven
registration outranks the name-based framework KEEP in
confidence.js — non-private methods cascade roots, dead
private methods REVIEW under the @Component ceiling),
gated on the real annotation's provenance (fully
qualified, single-type, wildcard or aliased import; a
same-named local annotation or another package's import
registers nothing; Spring/Dagger @Component imports
register nothing; a bare name registers generically),
each framework's validity rule (service types default to
the directly implemented interfaces and a serviceless
component is still activated, so no supertype is
required; an explicit service= / provide= / Felix
@Service naming a type the class does not provide
registers nothing; enabled=false still registers), a
concrete public class (nested only static/non-inner),
and not test/custom-set/not-compiled code. A registered
component's @Activate/@Deactivate/@Modified/@Reference
members (private included) are framework-invoked, never
findings. Fixture osgi-entries (27 packages); 27 tests,
15 bite-checked failing pre-fix (12 controls pass by
design), plus the web pin. Suite 1552 (1551 pass, 1
skipped); dogfood 0; --include-fixtures 8371
(76/7473/822), 0 in src/. --fix smoke on
f-osgi-unrelated removes exactly the 2 planted SAFEs,
Provider intact, re-scan 0 SAFE. Bench corpus
byte-identical before/after, findings and reasons (gson
3086, junit5 12587, okio 1598, moshi 1676,
kotlinx-datetime 1515, vue2 1116, flask-sqlalchemy 413,
commons-lang 8524, guava 43094; no bench repo carries
these annotations — grep this run). Limits recorded:
checked-in OSGI-INF component XML / Service-Component
manifest header and Felix class-level @Reference bind=
names are unread; the web analyzer registers no DS
components (web pin).)
(Plugin-framework registration annotations — PF4J's
@Extension (org.pf4j.Extension, published by its processor
in META-INF/extensions.idx), NetBeans' @ServiceProvider /
@ServiceProviders (org.openide.util.lookup.*, generating
META-INF/services/<service>), and Jenkins' @Extension
(hudson.Extension) plus @OptionalExtension (SezPoz-indexed
under META-INF/annotations, static factory method and
static field forms included) — registered nowhere, so an
extension named only by its annotation graded like the
no-annotation control. Measured first on
hidden_files/plugin-annotations-2026-12-22/ (31 packages):
every registering shape reported 11 findings against the
7-finding registered shape (+4 false REVIEW), 0 false
SAFE. A qualifying class now registers main-class-shaped,
gated on the real annotation's provenance (fully
qualified, single-type, wildcard or aliased import; a
same-named local annotation or another package's import
registers nothing; a bare @Extension registers
generically, PF4J and Jenkins sharing the name), each
framework's validity rule (NetBeans' required service=
naming a provided type; a PF4J/Jenkins extension reaching
an ExtensionPoint through its supertype chain — unknown
external supertype fails open, a chain visible whole that
never reaches one registers nothing — or PF4J points=
naming a provided type), a concrete public class (nested
only static/non-inner), and not test/custom-set/
not-compiled code. Jenkins factory/field forms must be
static and non-private; the member is framework-invoked
and its class registers main-class-shaped. Parse records
annotationDetails on Java method/field definitions (cache
v29; web Java parser ported for parity). Fixture
plugin-entries (33 packages); 33 tests, 16 bite-checked
failing pre-fix (17 controls pass by design), plus the web
pin. Suite 1524 (1523 pass, 1 skipped); dogfood 0;
--include-fixtures 8083 (76/7200/807), 0 in src/. --fix
smoke on o-netbeans-unrelated removes exactly the 3
planted SAFEs, Provider intact, re-scan 0 SAFE. Bench
corpus byte-identical before/after, findings and reasons
(gson 3086, junit5 12587, okio 1598, moshi 1676,
kotlinx-datetime 1515, vue2 1116, flask-sqlalchemy 413,
commons-lang 8524, guava 43094; no bench repo carries
these annotations — grep this run). Limits recorded:
@OptionalPackage package conditions and other SezPoz
indexes (@Symbol, @CLICommand) are unread; a Jenkins
extension whose point is a plain interface with no
ExtensionPoint in its visible chain registers nothing;
the web analyzer registers no plugin extensions (web
pin).)
(Batch 150: ServiceLoader provider registration beyond the
checked-in services file — @AutoService (Google Auto) and
@MetaInfServices (metainf-services) processors generate the
META-INF/services file at compile time (build output, never
checked in), and a JPMS module-info `provides ... with ...`
directive is the module system's services file, but neither
registered, so a provider named only there graded like the
no-services control. Measured first on
hidden_files/provider-registration-2026-12-22/ (28 packages
at HEAD ffb358d): every annotated/provides-named provider
reported 11 findings against the 7-finding shipped-services
control (+4 false REVIEW), 0 false SAFE, Java and Kotlin
alike (moshi's JsonClassSymbolProcessorProvider is a real
Kotlin @AutoService provider; junit5's modules declare
provides directives). A qualifying class now registers
main-class-shaped (class suppressed, non-private methods
cascade roots, dead private SAFE), gated on the real
annotation's provenance (fully qualified/single-type/
wildcard/aliased import; a same-named local annotation or
another package's import registers nothing), @AutoService's
required value naming a service the class provides through
its supertype chain (unknown external supertype fails open;
@MetaInfServices without a value needs a supertype), a
concrete public class (nested only when static/non-inner),
and not test/custom-set/not-compiled code. JPMS: only a
descriptor the build compiles registers (layout-read module:
src/main or jvmMain layout, src/module-info, module root, or
declared main root — junit5's renamed-build-file subprojects
resolve by layout), providers resolve inside its module,
nested providers resolve to the outer file, `uses` and
docs/test descriptors register nothing. Parse records
Kotlin annotationDetails/abstractClass/topLevelClass/
ownClassKind/innerClass and Java staticClass (cache v28;
web Java parser ported for parity). Fixture provider-entries
(29 packages); 29 tests, 16 bite-checked failing pre-fix
(12 controls pass by design), plus the batch150 web pin.
Suite 1490 (1489 pass, 1 skipped); dogfood 0;
--include-fixtures 7726 (76/6847/803), 0 in src/. --fix
smoke on v-autoservice-unrelated-value removes exactly the
3 planted SAFEs, Provider intact, re-scan 0 SAFE. Bench:
junit5 12589 -> 12587 (21 JPMS entries; the 2 removals are
true provider classes, 0 added), the other eight repos
byte-identical (gson 3086, okio 1598, moshi 1676 — its
@AutoService entry now registers, findings unchanged —
kotlinx-datetime 1515, vue2 1116, flask-sqlalchemy 413,
commons-lang 8524, guava 43094). Limits recorded: other
provider annotations (Micronaut @Introspected-style service
registration, PF4J @Extension) are unread; a provider whose
service is implemented only through a generic supertype
binding may miss the chain walk's simple-name match and
fail open instead; the web analyzer registers no providers
(batch150 pin).)
(Batch 149: servlet annotation registration + shipped
web-fragment.xml reading — the container scans
WEB-INF/classes and WEB-INF/lib jars for @WebServlet /
@WebFilter / @WebListener classes and instantiates them
by annotation, like the web.xml classes batch 147
registers, but no reader looked at the annotations, and a
shipped META-INF/web-fragment.xml registered nothing.
Measured first on
hidden_files/servlet-annotations-measure-2026-12-22/ (17
packages at HEAD 5b70169): every annotated component
graded +3 false REVIEW (class + Helper cascade), 0 false
SAFE, in war/jar/no-build/Spring/Gradle shapes alike; the
fragment package reported 12 against the 9-finding web.xml
control. A qualifying class now registers main-class-
shaped (graph.js: class finding suppressed, non-private
methods cascade roots, dead private methods still SAFE),
packaging-blind (a jar may land in WEB-INF/lib; embedded
containers are unprovable — over-credit only hides
REVIEWs), gated on jakarta/javax servlet.annotation
provenance (single-type/wildcard/fully-qualified; a
same-named local annotation or another package's import
registers nothing), a URL mapping for servlet/filter
(name-only and empty mappings register nothing), a
concrete top-level class, not test/custom-set/not-compiled
code, and no proven metadata-complete="true" on the
module's effective web.xml or a shipped fragment
(discovery.metadataCompleteDirs, collected from the
Maven/Gradle/Ant/no-build descriptor readers;
descriptor-declared classes still register). A shipped
fragment (effective resource roots, module-root META-INF,
no-build src/main/resources, an assembly descriptor
shipping it to META-INF) registers its classes like a
web.xml; docs/replaced-root fragments register nothing.
Parse records annotationDetails/abstractClass/
topLevelClass (cache v27; web parser ported for parity).
Fixture servlet-entries (37 packages), 37 tests, 20
bite-checked failing pre-fix (17 controls pass by design),
plus the batch149 web pin. Suite 1460 (1459 pass,
1 skipped); dogfood 0; --include-fixtures 7417
(76/6542/799), 0 in src/. --fix smoke on
f-webservlet-metadata-complete removes exactly the 3
planted SAFEs, Boot intact, re-scan 0 SAFE. Bench corpus
byte-identical before/after, findings and reasons (gson
3086, junit5 12589, okio 1598, moshi 1676,
kotlinx-datetime 1515, vue2 1116, flask-sqlalchemy 413,
commons-lang 8524, guava 43094; no bench repo carries a
servlet annotation, web.xml or web-fragment.xml — grep
this run). Limits recorded: Kotlin servlet classes are
unread; @HandlesTypes/ServletContainerInitializer and
programmatic registration beyond class literals are
unread; fragment ordering/absolute-ordering exclusion is
unmodelled, and a fragment's metadata-complete gates the
whole module (not just that jar's classes); a
WEB-INF/classes/META-INF/web-fragment.xml in a war is
unread; the web analyzer registers no servlet components
(batch149 pin).)
(Batch 148: ServiceLoader cascade seeding gated on shipped
services files — batch 133 seeded the JVM cascade from every
META-INF/services path in the scan, matched by simple name, so
a services file in docs, in a replaced or excluded resource
root, or nested under a testservices directory no build adds
to the classpath kept its provider's helpers live, and a
same-named class in a sibling module seeded too. The ungated
reader is gone; every genuine classpath shape registers in
discovery, resolved inside its own module. Shipped main:
effective resource roots (batch 142), a war's
WEB-INF/classes, an assembly descriptor shipping
META-INF/services/<iface> (<file> and <fileSet>), the
module-root META-INF/services shape, and src/main/resources
in a module with neither Maven nor Gradle — the provider is
an entry, its class never a finding, dead private methods
still SAFE. Test classpath: Maven <testResources> (parent
merge, default src/test/resources, includes/excludes,
targetPath, profile union, goal skip/phase-none) and Gradle
test/jvmTest source-set resources (srcDirs ops, patterns),
JvmTestSuite/testFixtures/androidTest default resources
directories, and src/test/resources in a no-build module —
the provider is a test-service class (discovery.
testServiceClasses, graph isTestServiceClass): cascade root
like test code, class finding suppressed, no entry and no
entry-module signal. Measured first on
hidden_files/services-gating-2026-12-22/ (18 packages at HEAD
5b70169): every services file anywhere reported 8 against
the 11-finding no-services control, sibling collision hid
OtherHelper; after, shipped/test packages report 7,
unshipped match the control at 11, collision surfaces
cascade REVIEW (8). Fixture services-gating-entries (27
packages), 28 tests, all bite-checked failing pre-fix.
Suite 1422 (1421 pass, 1 skipped); dogfood 0;
--include-fixtures 6947 (74/6080/793), 0 in src/. --fix
smoke on b-maven-docs-services removes exactly the 3 planted
SAFEs, Provider/Helper intact, re-scan 0 SAFE. Bench corpus
byte-identical before/after, findings and reasons (gson
3086, junit5 12589, okio 1598, moshi 1676,
kotlinx-datetime 1515, vue2 1116, flask-sqlalchemy 413,
commons-lang 8524, guava 43094; junit5's main services
register through resource roots and its test services
through test roots, nested testservices shapes seed
nothing). Limits recorded: JPMS module-info provides...with
and @AutoService-generated services files are unread (next
ranked); Gradle suite/testFixtures/androidTest resources
srcDirs ops and custom source-set resources are unread; Ant
fileset resources are unread (the no-build shapes cover the
default layout); the web analyzer reads no build files
(batch148 pin).)
(Batch 147: custom webapp directory reading — a war build
copies one directory to the archive root (Maven
warSourceDirectory, Gradle webAppDirName/webAppDirectory,
default src/main/webapp) and ships a deployment
descriptor (explicit webXml replaces WEB-INF/web.xml),
but only the default directory's MANIFEST.MF was read,
unconditionally: moved directories' descriptors and
manifests were invisible, web.xml was not read at all
(live servlet/filter/listener classes graded REVIEW with
no entry evidence, served JS graded file SAFE), and a
stale default manifest in a moved or non-war module
registered anyway. The effective surface now registers
whole — manifest launch classes, descriptor classes
(container-instantiated like a Main-Class), served
non-JVM code files (never WEB-INF/META-INF) — from
Maven's effective war-plugin config (declared, inherited,
managed under war packaging, or war packaging alone;
warSourceIncludes/Excludes filter the copied surface),
Gradle assignments (default gated on the war plugin),
Ant's war webxml attribute, and the default shape for
modules with neither build system. Measured first on
hidden_files/webapp-2026-12-22/ (18 packages): 11 missed
a live entry, 2 served scripts file SAFE, 3 false keeps;
after, registering packages report 8, controls 9.
Fixture webapp-entries (24 packages), 28 tests,
24 bite-checked failing pre-fix. Bench corpus
byte-identical before/after, findings and reasons (gson
3086, junit5 12589, okio 1598, moshi 1676,
kotlinx-datetime 1515, vue2 1116, flask-sqlalchemy 413,
commons-lang 8524, guava 43094 — no bench repo ships a
web.xml or war config). Suite 1394 (1393 pass,
1 skipped); dogfood 0; --include-fixtures 6658
(74/5791/793), 0 in src/. --fix smoke on
n-maven-custom-webapp-js removes exactly the 3 planted
Java SAFEs, served web/run.js and Boot intact, re-scan
0 SAFE. Limits recorded: Maven webResources and Gradle
war from/webInf copy specs and task excludes are unread;
web-fragment.xml in shipped jars and @WebServlet-style
annotations are unread; descriptor lifecycle methods
still grade REVIEW; the web analyzer reads no build
files (batch147 pin).)
(Batch 146: settings computed-include reading — real
settings files name subprojects through helper functions
(junit5's includeProject, which also derives each
buildFileName from a template), loops over literal lists,
variables, directory scans and rootProject.children
derivation, none of which the literal reader saw: every
renamed build file stayed unread, its live scripts graded
file SAFE, and the old descriptor regexes even created
bogus ':$name' projects from templates. gradleSettings
Projects now evaluates string/list bindings (val/var/def),
helper calls with their parameters bound, forEach/each
and for loops, file(...).listFiles() directory scans,
string templates and concatenation in include paths,
project descriptors (including project(rootDir.resolve
(name))) and buildFileName/projectDir values, and
children buildFileName derivation; the literal scans skip
helper/loop ranges, and anything unresolvable (an unbound
template segment, an uncalled helper) registers nothing.
Measured first on hidden_files/settings-computed-2026-12-
22/ (13 packages): 10 packages missed their entries (live
run.js file SAFE, launcher class REVIEW), controls k/i
behaved; after, every registering package matches the
direct-literal control (6 findings; two-project packages
16) and r/s stay unread. The gradle-settings-entries
fixture gains packages j-v (22 total); 14 tests
bite-checked failing pre-fix (r/t pass by design); the
batch-124 web pin moves 53 -> 87 web / 50 -> 174 CLI
(new packages; e-buildfilename's run.js demotes SAFE ->
REVIEW in web through the new build files' string
mentions). junit5's 24 projects now resolve with their
derived build files: ApiReportGenerator and
ConsoleLauncher register through real Gradle main-class
entries and the documentation tools set classifies
through its actual sourceSets.create (9 customFiles).
Bench corpus byte-identical before/after, findings and
reasons (gson 3086, junit5 12589, okio 1598, moshi
1676, kotlinx-datetime 1515, vue2 1116, flask-sqlalchemy
413, commons-lang 8524, guava 43094). Suite 1366 (1365
pass, 1 skipped); dogfood 0; --include-fixtures 6388
(74/5521/793), 0 in src/. --fix smoke on
j-kotlin-helper removes exactly the 4 planted Java
SAFEs, live run.js and Boot intact. Limits recorded:
settings values built from properties, providers or
filesystem state beyond a plain directory listing stay
unread; a project(File) outside the settings directory
names no project; helper overloads and recursion beyond
depth 4 are not modelled; the web analyzer reads no
build files (batch146 pin in test/web-batch15.test.js).)
(Batch 145: custom source directories, step 3 — bare custom
source-set roles. A declared Gradle set beyond main/test is
classified by how the build uses it: testFixtures is test
code; a set a Test task is wired to (testClassesDirs or
classpath naming its output, in every spelling —
sourceSets.<name>, sourceSets["<name>"], getByName, a val
bound to one) or whose output the test set's classpath
consumes is a test root; a set whose output the main set
consumes ships with main (main wins); an Android build's
other declared sets are main variants. Any other declared
set is bare custom (discovery.sourceRoots.customFiles):
compiled on demand, never shipped, never test-run — it
grades main-like (no test KEEP, private SAFE eligible) but
its public surface gets no library conduit, so what only
its public members call cascades REVIEW, and an entry main
inside it stays a cascade root without making its module
an entry module, so the shipped library keeps its conduit.
Main-class resolution prefers a custom-root match over the
/src/main/ heuristic after main roots. A Test task merely
named like a set wires nothing. The reader also learns
top-level Kotlin delegate blocks (`val checks by
sourceSets.creating { ... }`): their srcDirs previously
never became compiled roots, so the set's files graded
not-compiled SAFE. Measured first on the batch-143 probe
shape plus eight new packages (probe-output-before.txt in
hidden_files/custom-sets-2026-12-21/): the Test-wired,
test-consumed and testFixtures packages graded their
FixtureData as main code (11 findings, a policy-false
SAFE), the Kotlin wired package graded its fixture file
not-compiled SAFE, the library+tools package hid a
tool-only helper behind the conduit, and the tool-main
package stripped the library conduit (Deep cascade
REVIEW). After: every wired/consumed/testFixtures package
matches the src/test/java control (9 findings, FixtureData
KEEP x4), the Kotlin package is 5 (KEEP x4 + deadHelper
SAFE), the library package surfaces Helper.toolOnly as
cascade REVIEW (10 findings), the tool-main package keeps
Deep live (7 findings), and the unwired-Test-task control
stays main-like with customFiles classification. The
source-dirs-entries fixture's 67 packages report 9 (23) /
13 (10) / 12 (12) / 14 (6) / 5 (6) / 11 (3) / 6, 10 (2
each) / 4, 7, 8 (1 each) standalone; whole-repo they
contribute +101
findings over batch 144 (81 REVIEW / 20 KEEP, SAFE
unchanged — test files name their symbols as strings).
10 tests bite-checked failing pre-fix (8 new packages plus
the r/bb custom-classification assertions). Suite 1351
(1350 pass, 1 skipped); dogfood 0; --include-fixtures 6264
(74/5397/793), 0 in src/. --fix smoke on
bk-gradle-test-wired removes exactly the 3 planted main
SAFEs, the wired set's deadFixture intact, re-scan 0 SAFE.
Bench corpus byte-identical before/after (gson 3086,
junit5 12589, okio 1598, moshi 1676, kotlinx-datetime
1515, vue2 1116, flask-sqlalchemy 413, commons-lang 8524,
guava 43094). Limits recorded: junit5's documentation
build file is still unread — its settings includeProject
helper is unparsed, so the renamed documentation.gradle
.kts never dispatches and its tools set classifies only
through the manual-script pattern (settings computed
includes are the next ranked item); a custom set wired
only through a convention plugin or a computed task
configuration stays bare custom; a Kotlin custom set's
internal members keep the unproven-module REVIEW ceiling
(cross-set friend visibility is not modelled per set);
the web analyzer reads no build files (batch145 pin in
test/web-batch15.test.js).)
(Batch 144: custom source directories, step 2 — not-compiled
grading. A JVM file in a module with declared roots that no
compiled root covers (outside every root, or filtered out by
a compiler include/exclude pattern) is not compiled by the
build. Discovery computes the candidates under a completeness
proof — every build system present in the module must agree
on the root union (roots union across Maven+Gradle, readings
and sibling modules), and the proof voids on an unresolved
Maven parent, an unreadable root or replacing-pattern value,
tycho, bulk sourceSets configuration, KotlinCompile
patterns, a buildSrc/composite build, an unread module-root
.gradle script, an Ant/Bazel build beside the file, a GWT
module or antrun javac/copy, or a build-registered launcher
(module-info.java is never a candidate: builds compile it
separately). Grading decides liveness through the JVM
cascade: a candidate live code reaches is implicitly
compiled (javac compiles a referenced excluded source) and
grades normally, while an unreferenced candidate's file and
members grade SAFE on the build proof — bypassing the JVM
ceilings, test KEEPs and the --java-safe/--kotlin-safe
gates — demoted to REVIEW by a live string mention, coverage
or an author suppression marker; a registered launcher
class's non-private methods are cascade roots, so what only
they call stays live. Maven patterns come from the
non-profile effective model (per-goal sets; an execution
list replaces the plugin list unless
combine.children="append"); Maven 4 per-source
includes/excludes filter their root; the kotlin, gmavenplus
and scala plugins add their roots (joint compilation also
compiles .kt files in the java dirs, both build systems).
Gradle reads per-set include/exclude ops in script order,
JavaCompile task patterns, sourceSets.create/register and
testing.suites.register("name", JvmTestSuite::class); every
declared set compiles, bare custom sets included. Measured
on the batch-143 probe (probe-output-after-step2.txt): the
five replaced-root/exclude packages' stale files flip from
REVIEW-like-live-code to file+class+methods SAFE, the
gson-trap/build-helper moved fixtures grade not-compiled,
every control unchanged. The source-dirs-entries fixture's
59 packages report 9 (19) / 12 (12) / 13 (10) / 14 (6) /
5 (5) / 6 (2) / 11 (2) / 4, 8, 10 (1 each) standalone;
whole-repo they contribute 865 findings (644 REVIEW /
217 KEEP / 4 SAFE — two StaleData methods whose names no
test file mentions as strings). Two older pins move on
verified truths: maven-gradle-entries a-maven 29 -> 31 (its
build-helper execution declares no goals, so src-gen is
never a source root and Generated.java is not compiled;
the batch-121 web pin 142 -> 144), and the plugin-less
Kotlin poms in manifest-entries q-kotlin (5 -> 8) and
maven-lifecycle-entries x-kotlin-launcher (10 -> 13) grade
their unreferenced .kt files not-compiled. Bench corpus
byte-identical before/after (gson 3086, junit5 12589, okio
1598, moshi 1676, kotlinx-datetime 1515, vue2 1116,
flask-sqlalchemy 413, commons-lang 8524, guava 43094) —
the first bench pass caught four false-SAFE classes, all
fixed and fixture-pinned: gson's module-info (ModiTect
compiles it separately), moshi's .kt files under
src/main/java (Kotlin joint compilation), junit5's
documentation tools set (sourceSets.create in a renamed
build file the settings loop names; the composite build
voids the proof there), and guava-gwt's super-source trees
(antrun copies them into the build output; GWT modules
void). Suite 1342 (1341 pass, 1 skipped); dogfood 0; --include-fixtures
6163 (74/5316/773), 0 in src/. --fix smoke on
i-maven-maindir-replace unlinks Old.java and removes the 3
planted main SAFEs, re-scan 0 SAFE. Limits recorded: step 3
(bare custom source-set role policy) is still pinned;
KotlinCompile patterns void rather than model; Gradle
convention-plugin source sets void via the composite/
buildSrc rule; annotation-processor generated sources are
not modelled (a generated file under target/ is skipped);
the web analyzer reads no build files (batch144 pin in
test/web-batch15.test.js).)
(Batch 143: custom source directories, step 1 — a per-module
source-root model (discovery.sourceRoots: per-module main/test
roots, plus the JVM files under them) now feeds main/test
classification. A JVM file under a declared test root — and
no module's main root — is test code everywhere the path
regexes used to decide alone: KEEP, a JVM cascade root, and
never an entry-module signal (a main method in a test root
does not make its module an entry module); the regexes stay
as the fail-open fallback, and a root value the reader
cannot resolve falls back to the defaults, so roots never
shrink on unverifiable input. Main-class resolution prefers
a match under a declared main root over the /src/main/
heuristic, and Kotlin module proofs split main/test by the
roots without ever removing a proof blocker (roots never
make a module proven that was not). Maven: build-level
<sourceDirectory>/<testSourceDirectory> fold down the parent
chain (declaring replaces the src/main/java / src/test/java
default, nearer wins), Maven 4 <sources> by scope, and
build-helper add-source/add-test-source executions
(build-declared only — pluginManagement alone and phase-none
are inert); a <sourceDirectory> inside another plugin's
<configuration> (gson's templating trap) is never a root,
profile source dirs union fail-open, an unreadable ${}
value keeps the default root, and roots under target/ are
generated and dropped. Gradle: sourceSets java/kotlin
srcDirs assignment and setSrcDirs replace src/<set>/java,
srcDir/srcDirs calls and += append (an unreadable set-op
keeps the default too); JvmTestSuite suites are test roots
at src/<suite>/java plus their declared srcDirs; Android
androidTest is a test root only with an Android signal;
Kotlin multiplatform sets split by name ("Test" test,
"Main" main, standard commonMain/jvmMain/commonTest/jvmTest
defaults when the plugin is applied) and dependsOn edges
carry the role — a set a main set depends on ships as main
code (okio's hashFunctions), main wins the union; bare
custom source sets and testFixtures stay unclassified.
Measured first on hidden_files/source-dirs-measure-2026-12-21/
(20 packages at HEAD 7756f23): nine moved test roots graded
their FixtureData as main code (3 REVIEW + a policy-false
SAFE --fix would delete) and surfaced TestOnlyTarget/target()
as cascade REVIEW; the suite root regex saved target() but
not the fixture KEEP. After: every moved root matches the
src/test/java control (9 findings, FixtureData KEEP x4),
every control unchanged. The source-dirs-entries fixture's
36 packages report 9 (16) / 11 (4 step-2/3 pins) / 12 (5
replaced-root pins) / 13 (3) / 5 (7) / 4 (1 cross-module
union) standalone; whole-repo they contribute 473 REVIEW/
KEEP and 0 SAFE (net +476 — the maven-gradle-entries
packages' declared src/it test roots flip their helpers
REVIEW/SAFE -> KEEP, moving that fixture's pins to 29/28/29
and the batch-121 web pin 139 -> 142). Bench: gson 3086,
junit5 12589, moshi 1676, kotlinx-datetime 1515, vue2 1116,
flask-sqlalchemy 413 and commons-lang 8524 byte-identical;
okio 1594 -> 1598 (52 rows, all in src/commonTest and
src/jvmTest: 23 REVIEW -> KEEP plus 4 new KEEP records,
SAFE 33 unchanged, hashFunctions untouched); guava 43090 ->
43094 (the guava-tests benchmark trees: 308 REVIEW + 2 SAFE
-> KEEP, the unused-import SAFEs included). Suite 1318
(1317 pass, 1 skipped); dogfood 0; --include-fixtures 5760
(67/5019/674), 0 in src/. --fix smoke on b-maven-testdir
removes exactly the 3 planted main SAFEs, the test root's
deadFixture intact, re-scan 0 SAFE. Limits recorded: step 2
(not-compiled grading for replaced roots and excludes) and
step 3 (bare custom source-set roles) are pinned unchanged;
Ant/Bazel/Eclipse roots, Maven kotlin-plugin sourceDirs,
Gradle configureEach/all sourceSets and
sourceSets.named().configure{} are unread; the web analyzer
reads no build files (batch143 pin in
test/web-batch15.test.js).)
(Batch 142: custom resources directories — the resources step
copies every file under each effective resource root into the
build output, so the roots decide which checked-in files
ship. A META-INF/MANIFEST.MF shipped to the archive root
registers its launcher classes (batch 140's registration, now
gated on the roots instead of the src/main/resources shape),
a shipped META-INF/services file registers its ServiceLoader
providers (the provider class is never a class finding; its
interface methods still grade), and a non-JVM code file under
a root is shipped product surface like an assembly fileSet
file (JVM sources register only through the manifest).
Maven: declaring <resources> replaces the super POM's
default src/main/resources; entries merge down the parent
chain keyed by directory + targetPath (ModelMerger's
getResourceKey merge), includes/excludes filter by Ant
pattern, targetPath moves the shipped path (the manifest
registers only when it lands exactly on
META-INF/MANIFEST.MF); <testResources> register nothing;
profile resources union fail-open and never suppress the
default alone; an unreadable directory fails open to the
default root; a skipped or phase-none resources goal ships
nothing; a resource without <directory> ships
src/main/resources. Gradle: srcDirs assignment and
setSrcDirs replace the default root, srcDir/srcDirs calls
and += append, include/exclude patterns filter every root
(a pattern without a slash matches the file name at any
depth); test and custom source sets register nothing; KMP
projects ship src/jvmMain/resources plus
src/commonMain/resources; operations collect per project
across one reading's build files (subprojects blocks
configure the child first) and CI invocations re-read them
under their -P/-D layers. The batch-140 shape registration
now applies only to modules with neither build system; the
webapp and module-root shapes stay independent of roots.
Measured first on hidden_files/resources-measure-2026-12-21/
(41 packages at HEAD 7930d03): 16 live launcher classes
graded REVIEW with no entry evidence, 7 manifests in
replaced/excluded default roots registered anyway, services
providers kept their class finding, and a shipped script
graded file SAFE. After: every shipped file registers,
every control unchanged. The resources-entries fixture's 49
packages report 8 (30 registering) / 9 (14 controls) / 12
(3 services) / 10 (2 code-resource) standalone; whole-repo
they contribute 568 REVIEW and 0 SAFE (net +567 — one
com.example Helper finding in an older fixture is credited
by the new packages' callers). Bench corpus byte-identical
before/after, findings and reasons (gson 3086, junit5
12589, okio 1594, moshi 1676, kotlinx-datetime 1515, vue2
1116, flask-sqlalchemy 413), and commons-lang byte-identical
at 8524. Suite 1281 (1280 pass, 1 skipped); dogfood 0;
--include-fixtures 5284 (67/4682/535), 0 in src/. --fix
smoke on u-maven-code-resource removes exactly the 3
planted SAFEs, shipped payload/run.js intact, re-scan 0
SAFE. Limits recorded: warSourceDirectory and Gradle
processResources disabling (enabled=false, filter specs)
are unread; resources register regardless of packaging (a
pom-packaging module's roots ship nothing in a real build —
over-credit only hides REVIEWs); the JVM cascade's
ServiceLoader seeding still reads any META-INF/services
path fail-open; the web analyzer reads no build files
(batch142 pin in test/web-batch15.test.js).)
(Batch 141: Maven assembly descriptor reading — the assembly
plugin builds a distribution from a descriptor file no other
reader opened. A <file> <source> names one checked-in file the
build copies into the archive (deleting it fails the build, so
it is a build input, never dead); a <fileSet> ships every code
file under its <directory> matching its Ant-style
<includes>/<excludes> (no <includes> ships the whole tree;
*.py top level only, **/*.js every depth, sub/*.js one level),
and shipped scripts are product surface like served assets.
JVM sources are the exception: a fileSet over src/main/java
ships sources for reference, and a JVM class becomes live
through the archive manifest, never by being copied —
.java/.kt register only through an explicit <file> or a
shipped META-INF/MANIFEST.MF (its launch attributes register
like batch 140). <componentDescriptors> merge shared
collections (paths relative to basedir),
<descriptorSourceDirectory> runs every assembly descriptor in
a directory (component files there ship nothing alone),
<inlineDescriptors> carries descriptors in the pom,
archiveBaseDirectory prepends to fileSet directories, and
descriptor values interpolate through the effective model;
the execution config merges over the plugin config (the
common shape puts <descriptors> at plugin level, goals only
in the execution). The predefined descriptorRefs register
nothing (bin/jar-with-dependencies ship no local code files;
src/project ship sources for reference); skipAssembly (or
-Dassembly.skipAssembly), phase-none and pluginManagement-only
assemblies register nothing. Measured first on
hidden_files/assembly-measure-2026-12-21/ (26 packages at
HEAD 974f63b): shipped scripts graded file SAFE (a --fix
would delete distribution files) or file REVIEW with no entry
evidence, 0 registered; the assembly <archive> mainClass
already registered through the generic reading. After: every
registering package reports the entry and no shipped-file
finding, every control unchanged (h-component's stray file
demotes SAFE -> REVIEW: now-live shipped code string-mentions
its name). The assembly-entries fixture's 26 packages report
13/16/14/13/11/11/11/13/8/8/9/13/9/12/12/14/12/11/11/12/10/12/
14/10/11/12 standalone; whole-repo they contribute 380 REVIEW
and 0 SAFE. Bench corpus byte-identical before/after,
findings and reasons (gson 3086, junit5 12589, okio 1594,
moshi 1676, kotlinx-datetime 1515, vue2 1116,
flask-sqlalchemy 413), and commons-lang (real src/assembly
bin+src descriptors) byte-identical at 8524 with 0 assembly
entries — its descriptors ship licenses, target jars and
Java sources only. Suite 1231 (1230 pass, 1 skipped);
dogfood 0; --include-fixtures 4717 (67/4115/535), 0 in src/.
--fix smoke on a-file-js removes exactly the 3 planted Java
SAFEs, shipped run.js/util.js intact. Limits recorded:
<moduleSets>/<dependencySets> register nothing (module
artifacts and dependencies, never local code files);
classpath descriptorRefs beyond the predefined four are
unread; descriptorSourceDirectory scans one directory level;
the web analyzer reads no build files (batch141 pin in
test/web-batch15.test.js).)
(Batch 140: manifest-file Main-Class reading — a checked-in
MANIFEST.MF is a build input no plugin configuration names:
Maven Archiver merges a <manifestFile> (and a resources
META-INF/MANIFEST.MF) into the archive manifest, Gradle merges
manifest.from files, Ant's jar task takes a manifest attribute
or nested <manifest> attributes, and an OSGi bundle's
META-INF/MANIFEST.MF or bnd.bnd names its Bundle-Activator.
The launch attributes (Main-Class, Premain-Class, Agent-Class,
Launcher-Agent-Class, Bundle-Activator) now register as
main-class entries from every shipped shape: src/main/resources
and src/main/webapp manifests, module-root META-INF manifests
(scan root included), Maven <manifestFile> (values interpolated
through the effective model; a manifestFile pointing at
generated build output — the gson/bnd shape — registers
nothing), Gradle manifest.from (literals, file(...), variables,
property expressions, Kotlin DSL), Ant manifest=/<manifest>
attributes with Ant property substitution, and bnd.bnd
instruction files; Maven launch tags (<Bundle-Activator>
bundle-plugin instructions, archiver manifest entries) and
Gradle manifest launch attributes register directly. Manifest
parsing follows the JAR specification (main section only,
single-space continuations, CRLF/LF/CR, case-insensitive names;
bnd backslash continuations); classes resolve inside the
manifest's own module, so a child's manifest never keeps a
sibling's same-named class. Measured first on
hidden_files/manifest-measure-2026-12-20/ (26 packages at HEAD
64d258f): 20 live launcher classes graded REVIEW with no entry
evidence, 0 false SAFE; after, every registering package
reports the entry and no launcher-class finding and every
control (generated manifestFile, test-resources and docs
manifests, per-entry-section Main-Class, no-launch-attribute
manifest, sibling module) is unchanged. The manifest-entries
fixture's 26 packages report 8 (21 registering, 5 controls 9;
g/h/o/p/y 14, q 5, r 21) standalone; whole-repo they
contribute 330 REVIEW and 0 SAFE (test files name their symbols
as strings). Bench corpus byte-identical before/after,
findings and reasons (gson 3086, junit5 12589, okio 1594,
moshi 1676, kotlinx-datetime 1515, vue2 1116,
flask-sqlalchemy 413 — no bench repo ships a checked-in
MANIFEST.MF; gson's manifestFile points at bnd build output).
Suite 1201 (1200 pass, 1 skipped); dogfood 0;
--include-fixtures 4337 (67/3735/535), 0 in src/. --fix smoke
on a-maven-resources removes exactly the 3 planted SAFEs,
launcher class and start() intact, re-scan 0 SAFE. Limits
recorded: custom resources directories (pom <resources> /
Gradle sourceSets srcDirs) and Maven assembly descriptors are
unread; a manifest named only by a `jar cfm` shell command at
an arbitrary path is unread (module-root and resources shapes
cover the checked-in forms); Gradle resources-manifest values
are not property-substituted (processResources expand is
unmodelled); the web analyzer reads no manifests or build
files (batch140 pin in test/web-batch15.test.js).)
(Batch 139: CI Gradle invocation reading, the Gradle twin of
batch 136 — a `gradle`/`gradlew` invocation on any shell
surface the readers scan (CI run steps, Makefile recipes,
package.json scripts, container and compose commands, an
Azure Gradle@ task's structured inputs) is recorded with
its working directory and applied after the file dispatch
the way Gradle selects a build: -c names the settings file
(its directory is the build root), -b names the root build
file (with no -c the settings file is not used and the
build file's directory is the project directory), -p moves
the start directory the settings search begins from
(upward), -I init scripts read as build logic for the
selected build, --include-build builds read under the
same layers. The invocation's -P project properties and
-D system properties layer over the selected build's
gradle.properties chain (project directory up to the build
root, nearest wins; systemProp.* only in the root file;
org.gradle.project.* feeds project properties below -P),
every build file of the selected build is re-read under
those layers, and entries union with the bare readings (a
CI -P override never kills the gradle.properties default a
bare build uses; a build file only the invocation selects
is read under the invocation alone). Build scripts resolve
property expressions per project scope — findProperty /
property, providers.gradleProperty / systemProperty,
System.getProperty, bare Groovy property names, Kotlin
`by project` delegates, ?: fallbacks, concatenation,
GString expressions, def/val/ext bindings — in Exec
commandLine / executable / args / workingDir, NodeTask
scripts and mainClass declarations; subprojects blocks
resolve each subproject's own layers. A build file under
Gradle's default <project name>.gradle name
(rootProject.name, else the directory / path segment) is
read like build.gradle, except in a directory under a
settings build that is not one of its projects. Measured
first on hidden_files/gradle-ci-measure-2026-12-20/ (14
packages at HEAD 43906a0): 14 live files graded file SAFE,
13 false REVIEW file findings, 5 main classes without
entry evidence; after, every live file is an entry and
every control stays SAFE. The gradle-ci-entries fixture's
17 packages report 6 / 9 / 6 / 5 / 4 / 3 / 2 / 3 / 7 / 2 /
3 / 3 / 5 / 3 / 4 / 6 / 6 standalone; whole-repo they
contribute 93 REVIEW and 0 SAFE (nested workflows register
nothing there, test files name their symbols as strings).
Bench corpus byte-identical before/after, findings and
reasons (gson 3086, junit5 12589, okio 1594, moshi 1676,
kotlinx-datetime 1515, vue2 1116, flask-sqlalchemy 413).
Suite 1172 (1171 pass, 1 skipped); dogfood 0;
--include-fixtures 4007 (67/3405/535), 0 in src/. --fix
smoke on b-prop-cli removes exactly the 3 planted SAFEs,
launcher classes and start() intact, re-scan 0 SAFE.
Limits recorded: task-path selection and -x exclusion are
not modelled (entries union, so they could only remove);
GRADLE_USER_HOME / GRADLE_HOME gradle.properties and
ORG_GRADLE_PROJECT_* environment properties are unread;
settings-script property reads (computed includes) stay
unread; a def inside a scoped block resolves its property
RHS in the file's own project scope; GitHub
gradle-build-action `arguments:` inputs are unread (run:
steps cover the common shape); -b/-c are deprecated in
current Gradle but still select builds under pinned
older versions; the web analyzer reads no build files
(batch139 pin in test/web-batch15.test.js).)
(Batch 138: lifecycle-bound managed-only Maven plugins + the
registered-launcher class suppression — Maven binds core
plugins to lifecycle phases by packaging, and a bound plugin's
pluginManagement configuration and executions take effect with
no build declaration, so a managed maven-jar-plugin manifest
mainClass is written into the jar. mavenEffectivePlugins now
synthesizes an effective record from the managed one for every
plugin the module's packaging binds (packaging read from the
own pom only, property-substituted, absent/unresolved = jar,
unknown packaging gets the jar bindings fail-open), and every
bound plugin carries its default-<goal> executions, so
phase-none on default-jar unbinds jar creation while a
phase-none on a custom execution leaves the default live.
Companion fix: a class a build file registers as its main
class (Maven or Gradle) suppresses its class finding like an
entry-main holding class — a JavaFX Application subclass has
no main method and graded REVIEW even when registered; its
methods still grade normally, and the class counts as a JVM
cascade root and an entry-module signal. Measured first on
hidden_files/maven-lifecycle-measure-2026-12-20/ (17 packages
at HEAD 4be2e3c): 8 packages missed a live managed main-class
entry, 1 lost its entry evidence, the build-declared control's
launcher class graded REVIEW, 0 false SAFE; after, every
registering package reports the entry and no launcher-class
finding and every control is unchanged. The
maven-lifecycle-entries fixture's 24 packages report 10
(17 registering) / 11 (7 controls) standalone; whole-repo
they contribute 318 REVIEW and 0 SAFE (the test file names
their symbols as strings), and the batch-121 web pin drops
141 -> 139 (the two JavaExec-registered Worker classes).
Bench corpus byte-identical before/after, findings and
reasons (gson 3086, junit5 12589, okio 1594, moshi 1676,
kotlinx-datetime 1515, vue2 1116, flask-sqlalchemy 413);
junit5 scans in 19s, closing batch 137's bench re-run limit.
Suite 1147 (1146 pass, 1 skipped); dogfood 0;
--include-fixtures 3914 (67/3312/535), 0 in src/. --fix smoke
on a-managed-jar-boot removes exactly the 4 planted SAFEs,
launcher class and start() intact, re-scan 0 SAFE. Limits
recorded: custom-packaging lifecycles are not modelled from
plugin extensions (jar bindings fail-open instead); war/ear
Main-Class registers for consistency with the build-declared
reading, though a plain war Main-Class launches nothing
without a loader; execution ids beyond default-jar/
default-test are pattern-inferred (no mvn on this VM); the
web analyzer reads no build files.)
(Batch 137: parse-worker throughput — each parser converts its
tree-sitter tree to plain objects in one cursor pass
(src/tree-snapshot.js: type, indexes, named/missing flags and
field names read once per node; positions computed lazily from
a line-offset table, verified identical to the cursor's points
on CRLF, lone CR, tabs and multi-byte text), so the five to
eight per-file passes run with zero native node marshalling,
which a CPU profile put at ~75% of parse time (get type 28%,
unmarshalNode 14%, get parent 10%, namedChild 9%) against ~3%
for the parse itself. Occurrence attribution is a containment
sweep (src/attribute.js) with the original linear scan as the
exact fallback when definition ranges do not nest, and the
parser pool dispatches 24-file batches from a shared queue
(results folded in as batches land, one retry on a fresh
worker, content hashes only when a cache session records
them). Measured on hidden_files/parse-throughput-2026-12-20/
(1,020 generated files, 25 MiB, 344k definitions): single-
threaded parse 295s -> 37s (Java 166s -> 21s, JS/TS 62s -> 8s,
Kotlin 37s -> 6s, Python 30s -> 3s), full corpus scan 4m32s
-> 1m17s, findings byte-identical (58,614; hash equal minus
generatedAt); parse outputs byte-identical on 2,638 unchanged
files (fixtures + src + test + corpus sample). Suite 1119
(1118 pass, 1 skipped); dogfood 0; --include-fixtures 3598
(67/2996/535), 0 in src/. Limits recorded: snapshot
construction is now ~38% of a large file's parse time (cursor
getters are the floor in this binding; no typeId-to-name table
is exposed), the web analyzer is untouched, and bench-corpus
repos were not re-run this batch (execution-risk hold on the
clones), so the corpus evidence is synthetic plus the full
fixture suite.)
(Batch 136: CI Maven invocation reading — a `mvn`/`mvnw`
invocation on any shell surface the readers scan (CI run
steps, Makefile recipes, package.json scripts, container and
compose commands, an Azure Maven@3 task's structured inputs)
is recorded with its working directory and applied as an
invocation mode after the file dispatch: -f names the pom
(an alternate POM not named pom.xml is read under the
invocation alone, so its overridden default stays SAFE),
-D properties win over the nearest .mvn mode's maven.config,
-s/-gs settings merge over that mode's, and entries union
with the bare/.mvn readings (a CI override never kills the
pom default a bare build uses). An exec:java goal registers
the exec.mainClass class even with no exec plugin declared,
and a java-goal execution with no <mainClass> element runs
that property's class; shell backslash continuations join
before segment splitting. Measured first on
hidden_files/maven-ci-measure-2026-12-20/: 5 live files
graded file SAFE, 7 false REVIEW file findings, 3 main
classes without entry evidence; after, every live file is
an entry and every control stays SAFE. The maven-ci-entries
fixture's 13 packages report 3 / 7 / 4 / 7 / 3 / 3 / 5 / 6 /
3 / 3 / 3 / 4 / 4 standalone; whole-repo they contribute 70
REVIEW and 1 KEEP and 0 SAFE (nested workflows register
nothing there, test files name their symbols as strings).
Bench corpus byte-identical (gson/junit5/okio/moshi/
kotlinx-datetime/vue2/flask-sqlalchemy). Limits recorded:
-pl module narrowing is not modelled (entries union, so it
could only remove), MAVEN_OPTS and workflow env: -D values
are unread, spring-boot:run's main-class property default
is not registered, and the web analyzer reads no build
files (batch136 pin in test/web-batch15.test.js).)
(Batch 135: Maven parent-POM inheritance — a pom is read as its
effective model: properties, build plugins, executions merged
by id, and plugin configuration fold down the parent chain,
pluginManagement configures only referenced plugins
(precedence child build > parent build > child
pluginManagement > parent pluginManagement, configuration
merging element by element with combine.children="append" /
combine.self="override"), inherited=false and phase=none stop
an execution, ${project.basedir} and relative paths resolve in
the child module, parents resolve through relativePath with a
coordinate check (else a same-checkout coordinate match), and
main classes resolve inside the module's own tree. Measured
first on hidden_files/maven-parent-measure-2026-12-20/: 15
live files graded file SAFE before, 2 missing main-class
entries, 1 false-keep entry; after, every live file is an
entry and every control stays SAFE. The maven-parent-entries
fixture's 13 packages report 7 / 6 / 10 / 11 / 11 / 3 / 1 / 3 /
3 / 2 / 4 / 2 / 2 standalone; whole-repo they contribute 72
REVIEW and 0 SAFE. Bench corpus byte-identical (gson/junit5/
okio/moshi/kotlinx-datetime/vue2/flask-sqlalchemy — no
in-repo Maven parent in the corpus). Limits recorded:
lifecycle-bound managed-only plugins (a managed jar-plugin
manifest mainClass with no build declaration) are not read;
parent resolution stays inside the scan root; the web
analyzer reads no build files.)
(Batch 134: JVM resolution memoization — candidate resolution is
memoized per (caller file, name, arity), import eligibility reads
per-caller import structures instead of rescanning import lists
(it was 73% of junit5's scan time), type resolution checks a
class-FQCN set instead of scanning every JVM file per name, the
bare-reference/componentN loops read name indexes, caller-def
attribution binary-searches nesting scope ranges, and the JVM
cascade's static structure (edges, supertype chains, roots) is
built once per scan instead of per fixpoint iteration. Findings
are byte-identical before/after on the whole bench corpus
(gson/okio/moshi/kotlinx-datetime/junit5/vue2/flask-sqlalchemy,
full JSON minus generatedAt); junit5 scans 561s -> 52s and the
main thread is now parse-bound (71% idle waiting on parse
workers). The jvm-interop fixture gains f-call-shapes (identical
call shapes from three packages; bite-checked against a
caller-less memo key). Limits recorded: memo tables grow with
distinct call shapes (bounded by the scan's own definitions);
the web analyzer is untouched.)
(Batch 133: JVM caller-def cascade — batch 132's caller-def
anchoring extended to Java/Kotlin (measured first on
hidden_files/jvm-cascade-measure-2026-12-19/: 11 cascade symbols
invisible, 0 false SAFE). Roots: entry mains, test/IT source
sets, benchmark and Java-serialization callbacks, ServiceLoader
providers, @ExtendWith extension classes, picocli @Command
classes, framework entries,
coverage, and library-module public API conduits (nearest
pom/Gradle module with no entry main; renamed Gradle build
files count). The probe also found Java supertypes were never
recorded (tree-sitter wrappers), so dispatch-family credit
never fired for Java — fixed in both parsers (cache v25; v26
for backticked Kotlin constructor names). Bench (before =
batch-132 worktree): gson 3175 -> 3086 (0 added, 89 true
removals), okio 1331 (0/0), moshi 982 -> 980 (0/2),
kotlinx-datetime 1599 -> 1515 (0/84, SAFE 15 -> 15), vue2 /
flask-sqlalchemy / umami byte-identical; junit5 13025 ->
12589 (27 added REVIEW in engine internals behind
visitor/executor dispatch chains, 463 removed, SAFE 1 -> 1). The jvm-cascade fixture's 14 packages report
9 / 3 / 7 / 7 / 6 / 3 / 3 / 4 / 1 / 2 / 13 / 5 / 2 / 4
standalone; whole-repo they contribute 81 REVIEW/KEEP and
0 SAFE (test files name their symbols as strings). Limits
recorded: dispatch-family credit is not construction-aware,
framework-internal visitor/executor dispatch chains can
still cascade REVIEW (junit5 engine internals), same-file
private helpers of cascade-REVIEW methods stay
live, type-reference attribution is name-based (fail-open),
and the web analyzer has no JVM cascade (pinned in
test/web-batch15.test.js, not ported).)
(Batch 132: def-level cross-file cascade — cross-file credit is
now attributed to the caller definition that makes the use, so a
dead chain behind a live file surfaces (measured first on
hidden_files/def-cascade-measure-2026-12-19/: 10 cascade symbols
invisible, 0 false SAFE). The def-cascade fixture's 15 packages
report 4 / 3 / 4 / 1 / 0 / 2 / 1 / 3 / 2 / 1 / 2 / 2 / 2 / 0 / 2
standalone; the cascade also surfaces true findings in the
entry fixtures (CI tools' utils REVIEW, makefile/command utils
SAFE, dead .vue import targets SAFE, a consumer-less Angular
re-export REVIEW). Bench corpus (gson/junit5/vue2/
flask-sqlalchemy/axios/typer/umami) is byte-identical
before/after — 21110 findings, 51 SAFE, 0 added, 0 removed;
scan time +7% on umami. Limits recorded: methods and
locals are not cascade targets, namespace bare-value widening
uses a crude source scan, and the web analyzer has no cascade
(pinned in test/web-batch15.test.js, not ported). JVM
caller-def anchoring was step 3 then; batch 133 closed it.)
(Batch 131: the kotlin-receiver-credit fixture's packages report
3 / 8 / 4 / 2 / 3 / 2 / 3 standalone, 0% SAFE false positives;
whole-repo they contribute 25 REVIEW and 0 SAFE — the test files
name their symbols as strings, so the standalone SAFEs read
REVIEW there.)
(Batch 130: the kotlin-framework fixture's packages report
22 / 19 / 5 / 2 / 1 / 17 / 12 / 2 / 2 / 8 standalone; whole-repo they
contribute 90 REVIEW/KEEP and 0 SAFE — test files name their
symbols as strings, and the Ktor/AndroidManifest registrations
resolve the same way in both scans. The batch-130 Java entry-main
and annotated-arity-guard changes remove 45 findings from the
older fixtures' whole-repo contribution, all main/args/class or
called-annotated REVIEW/KEEPs.)
(Batch 129: the kotlin-kover fixture's packages report 60 / 60 / 7
standalone; whole-repo they contribute 133 REVIEW/KEEP and 0 SAFE —
the test files name their symbols as strings, and fixture coverage
reports are never auto-discovered from the repo root, so the batch-129
demotions show only in the standalone scans.)
(Correction: the 921 figure quoted here until batch 72 was stale since
batch 70 — the batch-71 baseline, measured in the batch-72 run by
stashing the batch-72 change, was 933 findings, 48 SAFE / 671 REVIEW /
214 KEEP.)
(Batch 55: detection is per package, so the gate fixture's items surface
in this whole-repo scan too — as REVIEW, because the test files name
them as strings; scanned on its own it reports 10 SAFE / 18 REVIEW /
0 KEEP. Batch 56: the routes-gate fixture's 7 standalone SAFEs read
REVIEW in the whole-repo scan for the same reason; scanned on its own
it reports 7 SAFE / 1 REVIEW / 10 KEEP. Batch 57: the nested-imports
fixture's 8 findings all read REVIEW in the whole-repo scan for the same
reason — its standalone SAFE (plain-js dead.py file) included; scanned on
its own it reports 8 findings, 1 SAFE / 7 REVIEW. Batch 58: the
src-layout fixture's 6 findings all read REVIEW in the whole-repo scan
for the same reason; scanned on its own it reports 6 findings, 0 SAFE /
6 REVIEW.) Batch 59: the routes-gate fixture's Remix shell files add
15 findings (6 KEEP + 9 REVIEW in the whole-repo scan — the 9 standalone
SAFEs read REVIEW for the same reason; scanned on its own the fixture
reports 33 findings, 16 SAFE / 1 REVIEW / 16 KEEP). Batch 60: the
routes-gate fixture's SvelteKit app gains a dead plain helper
(`src/routes/helpers.js`, file + 2 symbols SAFE), a dead nested helper
(`src/routes/blog/helpers.js`, file + 1 symbol SAFE), a nested live
route (`src/routes/blog/+page.js`, load KEEP) and a live helper
imported by `+page.js` (`live-helper.js`, no finding); scanned on its
own the fixture reports 39 findings, 21 SAFE / 1 REVIEW / 17 KEEP.
Batch 63: the routes-gate fixture gains the SvelteKit hooks / params /
instrumentation files and the Ember resolver modules (plus plain-package
controls with the same filenames and an Ember `app/utils/` control);
scanned on its own the fixture reports 89 findings, 36 SAFE / 5 REVIEW /
48 KEEP. The 15 new standalone SAFEs read REVIEW in the whole-repo scan
for the same reason as above (the 4 new standalone REVIEWs — plain-app
`init` / `register` via the string net — read REVIEW there too), so the
whole-repo figure moves only +19 REVIEW / +31 KEEP, with SAFE unchanged.
Batch 64: the svelte-remote fixture (`fixtures/svelte-remote/`, a
production-shaped SvelteKit app: remote-function files imported from
`+page.svelte`, from route code, and via an extensionless specifier,
plus namespace / `lang="ts"` / module-script component imports and an
orphan component) reports 11 findings standalone, 7 SAFE / 2 KEEP /
2 REVIEW. In the whole-repo scan it adds +7 REVIEW / +2 KEEP with SAFE
unchanged: the 7 standalone SAFEs read REVIEW for the documented
string-mention reason (test/svelte.test.js names them), and the 2 dep
REVIEWs do not appear at all — the same test file string-mentions both
dep names (`@sveltejs/kit`, `svelte`), so the depsnap sees them as
referenced. No finding names a `.svelte` file, in either scan.
Batch 65: the ember-addon fixture (`fixtures/framework-ember-addon/`, a
production-shaped Ember addon + a plain package + an Ember app with a
stray addon/ dir, all with the same layout) reports 28 findings
standalone, 9 SAFE / 2 REVIEW / 17 KEEP. In the whole-repo scan it
adds +11 REVIEW / +17 KEEP with SAFE unchanged: the 9 standalone
SAFEs read REVIEW for the same string-mention reason
(test/framework-ember-addon.test.js names them). The planted dead
addon modules (dead-widget.js, dead-util.js, deadHelperInLiveFile)
grade KEEP in both scans — the gate's hiding cost, recorded in the
batch log.
Batch 68: the py-workspace-imports fixture (`fixtures/py-workspace-imports/`, a monorepo root with a maturin `core-lib` package, an `app` package importing it, duplicate-name `dup-a` / `dup-b` packages providing `shared`, and a no-config `plain` package with an undeclared `python/` dir) reports 9 findings standalone, 0 SAFE / 6 REVIEW / 3 KEEP. In the whole-repo scan it adds +6 REVIEW / +3 KEEP with SAFE unchanged: all 9 standalone findings appear with identical grades (the fixture's live cross-package imports resolve in both scans).
Batch 69: the workspace-exports-subpath fixture (`fixtures/workspace-exports-subpath/`, a v2 Ember addon + a plain library + a bare-name barrel variant, all consumed by subpath imports from a test-app, plus a flat-wins control and a no-exports control; the addon packages are named `my-addon-v2` / `my-addon2-v2` because the batch-65 fixture already provides two packages named `my-addon` and first-manifest-wins would shadow this fixture's in the whole-repo scan) reports 45 findings standalone, 1 SAFE / 41 REVIEW / 3 KEEP (47 / 1 / 43 / 3 at batch 69; batch 70 credits the 2 barrel constructors). In the whole-repo scan it adds +42 REVIEW / +3 KEEP with SAFE unchanged: the 1 standalone SAFE (the no-exports control file) reads REVIEW for the documented string-mention reason (test/workspace-exports-subpath.test.js names it); every other finding appears with identical grades (the live subpath imports resolve in both scans).
Batch 71: the gjs-template-tag fixture (`fixtures/gjs-template-tag/`, a
production-shaped v2 Ember addon + Ember test-app + plain package, all
with `.gjs`/`.gts` components) reports 12 findings standalone, 3 SAFE /
7 REVIEW / 2 KEEP. In the whole-repo scan it adds +10 REVIEW / +2 KEEP
with SAFE unchanged: the 3 standalone SAFEs read REVIEW for the
documented string-mention reason (test/gjs-template-tag.test.js names
them); every other finding appears with identical grades. The fixture's
sharp proofs are the live modules imported only from a `.gjs` file
(`live-only-from-gjs.js`, `only-from-gjs.js`, `helper.js` — no finding),
the barrel re-export (`gallery-only.js` — no finding, live only through
`gallery.gjs`'s re-export) and the dynamic import (`dynamic-target.js`
— no finding, live only via `import()` from `helper-user.gjs`); the
template-less `.gts` modules grade normally (`deadFormatInLiveFile` /
`deadTypedInLiveFile` REVIEW, `dead-util.gts` file + symbol REVIEW),
while no finding names any `.gjs` file (the import-only trade-off:
planted dead components produce no finding).
Batch 72: the same fixture reports 29 findings standalone, 5 SAFE /
14 REVIEW / 10 KEEP — the transform grades the components, so the
planted dead ones surface (dead-widget.gjs file + class + helper
REVIEW via the library floor, dead-only.gjs file REVIEW, dead-local.gjs
class KEEP via the resolver gate, widget.gjs file SAFE in the plain
package) and the live ones stay live (avatar.gjs, typed.gts class,
badge.gjs class — no finding; only the markup-only `label` getters
grade REVIEW). In the whole-repo scan it contributes 27 findings (20 REVIEW /
7 KEEP, SAFE unchanged — +15 on batch 71's 12): the 2 standalone
findings on helper.js read as no finding at all — in the whole-repo
scan widget.gjs reads REVIEW via the test files' string mentions, so
it counts as a live importer there and the cascade does not fire; the
other standalone SAFEs (dead-local-util.js file + symbol, dead-plain2.js
file, widget.gjs file) read REVIEW for the documented string-mention
reason. The plain-package cascade is the honest grade, not a false
SAFE: widget.gjs is itself dead, so helper.js loses its only live
importer (see the batch-72 test header).
Batch 75: the py-stubs fixture (`fixtures/py-stubs/`, a compiled-extension
package mirroring the 2026-12-09 measurement probe — `mylib/_ext/__init__.pyi`
stub with a live `Foo` class / `helper` + planted dead `dead_stub_fn` and
private `_private_stub_fn`, a `mylib/both.py` + `mylib/both.pyi` control, an
unimported `mylib/unused.pyi`, a planted dead `mylib/dead.py`, and two apps
consuming them) reports 12 findings standalone, 0 SAFE / 10 REVIEW / 2 KEEP.
In the whole-repo scan it contributes exactly those 12 with identical grades
(SAFE unchanged at 48): the test file's string mentions change nothing here,
since the fixture carries no SAFE to demote. The sharp proofs are the live
stub symbols imported only through the stub (`Foo`, `helper` — no finding),
the `.py`-wins control (`both_fn` live from `both.py`, the stub's
`both_stub_fn` REVIEW), the REVIEW floor pin (`_private_stub_fn` REVIEW with
the stub reason — SAFE without the floor), and the file exemption (no finding
names any `.pyi` file, not even the unimported stub).
Batch 70: the ctor-barrel fixture (`fixtures/ctor-barrel/`, a lib with
five barrels — aliased default, named, default, star and CJS-require
re-exports — plus a planted dead class and a function/class precision
pair, consumed by four app files under a package.json main entry)
reports 7 findings standalone, 0 SAFE / 7 REVIEW / 0 KEEP. In the
whole-repo scan it adds exactly those 7 REVIEWs with identical grades
(the batch-69 fixture loses its 2 barrel-constructor REVIEWs to the
fix, so the whole-repo total moves 916 → 921: +7 new, −2 credited).
The 3 sharp proofs are the cart, plain and cjsonly constructors
(REVIEW without the fix, no finding with it); badge / mixed / star
are pinned non-regressions (already credited pre-fix via the
namespace / star blanket credits — the probe at
`hidden_files/ctor-barrel-measure-2026-12-08/` isolates the barrel
channel for them, its consumers dead there so the blanket does not
apply).
Batch 67: the py-package-dirs fixture (`fixtures/py-package-dirs/`, one
sub-app per config-declared Python package dir — maturin `python-source`,
setuptools `packages.find where` / `package-dir`, hatch `packages`,
poetry `packages ... from`, setup.cfg `package_dir` — plus a flat-wins
control and a no-config `python/` control) reports 29 findings
standalone, 0 SAFE / 21 REVIEW / 8 KEEP. In the whole-repo scan it
adds +21 REVIEW / +8 KEEP with SAFE unchanged (the 8 KEEP are the
fixture's test files; there are no standalone SAFEs to re-read).

Batch 77: the ts-import-type-arg fixture (`fixtures/ts-import-type-arg/`, a
plain package: the umami `vi.mock` importOriginal shape + chained /
awaited / multi-arg generic calls with an import type as the first type
argument + second-position / annotation controls + a .tsx copy + a
typeof-only module with a plain-dead control) reports 21 findings
standalone, 5 SAFE / 14 REVIEW / 2 KEEP. In the whole-repo scan it
adds +19 REVIEW / +2 KEEP with SAFE unchanged: the 5 standalone SAFEs
read REVIEW for the documented string-mention reason
(test/ts-import-type-arg.test.js names them). The sharp proofs are the
recovered mock files (their dead exports surface; pre-fix the files
were invisible), the live modules imported only from them (`flags.ts`,
`mock-factory.ts` — no finding), and the typeof-only module grading
identically to the plain-dead control (the typeof import creates no
importer edge). The web analyzer already recovered the same files
(regex-based, never choked), so web/CLI agree on 20 of 21 — the one
diff is the web missing the `annotated` variable (pinned in
test/web-batch15.test.js, not ported).

Batch 81: the py-test-namespace fixture (`fixtures/py-test-namespace/`,
a production-shaped package: src-layout `mylib` with a fixtures/live
split, `tests/` with conftest/hooks/helpers/test_imports, and
`examples/demo.py`) reports 30 findings standalone, 9 SAFE / 6 REVIEW /
15 KEEP. In the whole-repo scan it contributes exactly those 30 with
the grades 6 SAFE / 9 REVIEW / 15 KEEP: the 3 standalone SAFEs read
REVIEW for the documented string-mention reason
(test/py-test-namespace.test.js names them). The sharp proofs are the
dead test-file imports and locals grading SAFE (the Skylos 5.11.0
folder-roles port), the namespace imports KEEP with their own reasons
(TestCase subclass, test* name, pytest hook in conftest), the fixture
imports requested by parameter name (no finding), the
augmented-assignment control (`live_list += [1]`, no finding), the
decorated nested function KEEP (decorator guard) and the undecorated
one SAFE, and the four guard controls REVIEW (noqa, call-init,
string-forward-ref). The js-test-locals fixture
(`fixtures/js-test-locals/`, a vitest test file with the JS/TS guard
shapes) reports 6 findings standalone, 2 SAFE / 4 REVIEW / 0 KEEP; in
the whole-repo scan it contributes 6 REVIEW with SAFE unchanged (the 2
standalone SAFEs read REVIEW for the same string-mention reason). The
java-basic fixture gains a `@SuppressWarnings("unused")` local
(`suppressed`, REVIEW even with --java-safe — the stacked-annotation
walk pins the junit5 shape) inside a new unused private method
(`suppressedLocal`, SAFE standalone, REVIEW in the whole-repo scan).
The web analyzer has no test-file import/locals change and no guards,
so it false-KEEPS the 6 flipped findings and the 4 guard controls
(pinned in test/web-batch15.test.js, not ported), and it false-SAFEs
the suppressed Java local (pinned in test/web-analyzer.test.js, not
ported).

Batch 90: the mts-cts fixture (`fixtures/mts-cts/`, a plain package:
live `main.mts` entry, `vite.config.mts` config entry,
`widget.test.mts` test entry, `helper.mts` via an extensionless
import, `tool.cts` via `./tool.cjs`, the modules only they import,
and a planted dead `dead.mts` / `dead.cts` pair) reports 5 findings
standalone, 2 SAFE / 2 REVIEW / 1 KEEP. In the whole-repo scan it
contributes exactly those 5 with identical grades (SAFE unchanged at
54): the test file's string mentions change nothing, since the dead
pair's symbols already grade REVIEW and its files stay SAFE. The
sharp proofs are the live modules imported only from `.mts`/`.cts`
files (`live-util.ts`, `only-from-cts.ts` — no finding; both file
SAFE before this batch) and the `./tool.cjs` -> `tool.cts` resolver
rewrite the fixture caught. The web analyzer does not parse
`.mts`/`.cts`, so it false-SAFEs both live modules (pinned in
test/web-batch15.test.js, not ported).
Batch 91: the config-dir-entries fixture gains drizzle-mjs/,
drizzle-dev/ and drizzle-glob/ packages (a drizzle.config.mjs and
a drizzle-dev.config.ts naming a schema directory, and a
drizzle.config.ts with glob-valued schemas plus a non-matching
helper control). The fixture reports 74 findings standalone,
33 SAFE / 5 REVIEW / 36 KEEP; in the whole-repo scan it contributes
+2 REVIEW / +4 KEEP with SAFE unchanged at 54 (the helper's 2
standalone SAFEs read REVIEW for the documented string-mention
reason). The sharp proofs are the live schema symbols KEEP under
config names and glob schemas that graded file SAFE before this
batch, and the non-matching helper staying SAFE standalone. The
web analyzer reads no drizzle config, so it false-SAFEs the live
schema files (pinned in test/web-batch15.test.js, not ported).
Batch 92: the config-variant fixture (`fixtures/config-variant/`,
script-referenced variant-after configs, canonical + variant-before
controls, a CI-only `.mts` variant, a generic-tool variant, the
`foo.config.helper.ts` generic-pattern trade-off pin, and near-miss
controls with no `.config.` segment) reports 25 findings standalone,
6 SAFE / 0 REVIEW / 19 KEEP. In the whole-repo scan it contributes
exactly those 25 as 6 REVIEW / 19 KEEP with SAFE unchanged at 54: the
6 standalone SAFEs read REVIEW for the documented string-mention
reason (test/config-variant.test.js names them). The sharp proofs are
the variant-after configs grading identically to canonical ones (no
file finding, symbols KEEP — the CI-only config's util no longer
cascades SAFE) and the near-miss controls staying SAFE standalone.
The web analyzer has no variant-after pattern, so it false-SAFEs the
variant configs' symbols (pinned in test/web-batch15.test.js, not
ported).
Batch 93: the workflow-entries fixture (`fixtures/workflow-entries/`,
a repo whose `.github/workflows/ci.yml` + `extra.yaml` run plain
scripts by path — inline, dash-line, quoted, folded and block-scalar
`run:` values, step/job/workflow `working-directory` defaults, a
`cd` inside the script, `$GITHUB_WORKSPACE`, `python -m`, an
extensionless Node path and a `--loader=` flag value — plus controls
named only in a comment, echo, env value, `with:` input or step
name, same-named files outside the working directory, an expression
working directory, and a nested `.github/workflows` copy) reports
21 findings standalone, 20 SAFE / 1 REVIEW / 0 KEEP. In the
whole-repo scan it contributes 36 REVIEW with SAFE unchanged at 54:
the fixture's workflows are not at the repo root, so no entry
registers there and every live file reads REVIEW through the test
file's string mentions. The sharp proofs are the CI-only scripts and
the utils only they import (no finding standalone; the plain script
and its util graded file+symbol SAFE before this batch) and the
dead export inside a live entry file still surfacing SAFE. The web
analyzer does not parse workflows, so its live files read file
REVIEW (pinned in test/web-batch15.test.js, not ported).
Batch 94: the config-dir-entries fixture gains wrangler-json/
(Pages functions under wrangler.json), wrangler-jsonc/ (Pages
function + Worker main entrypoint, commented-out main control),
wrangler-main/ (toml main + [env.staging] main live, [vars] main
control) and drizzle-variant/ (drizzle.config.dev.ts schema)
packages; standalone it reports 91 findings, 36 SAFE / 6 REVIEW /
49 KEEP. In the whole-repo scan the new packages add +4 REVIEW /
+13 KEEP with SAFE unchanged at 54 (the 3 new standalone SAFEs read
REVIEW through the test file's string mentions). The sharp proofs
are the live Pages functions and Worker named exports (Durable
Object / queue classes) grading KEEP in all three wrangler formats
— file + symbol SAFE before this batch — and the commented-out /
[vars] main controls staying SAFE. The web analyzer reads no
wrangler config, so it false-SAFEs them (pinned, not ported).
Batch 95: the makefile-entries fixture (`fixtures/makefile-entries/`,
a repo whose root Makefile runs plain scripts by path, through
variables, `cd`, `--config=`, `python -m` and a semicolon recipe,
plus an included `extra.mk`, a `gnu/GNUmakefile`, a subdirectory
Makefile and an .ONESHELL Makefile — with controls named only in a
comment, echo, rm, prerequisite list, `define` body or unexpanded
variable, and same-named files outside the recipe directory) reports
44 findings standalone, 42 SAFE / 2 REVIEW / 0 KEEP. In the
whole-repo scan it contributes 44 REVIEW with SAFE unchanged at 54
(the test file names them as strings). The sharp proofs are the
recipe-executed scripts and the util only one imports (no file
finding standalone; file+symbol SAFE before this batch) and the
dead export inside a live entry file still surfacing SAFE. The web
analyzer does not parse Makefiles, so its live files read file SAFE
(pinned in test/web-batch15.test.js, not ported).
Batch 96: the gitlab-ci-entries fixture (`fixtures/gitlab-ci-entries/`,
a repo whose root `.gitlab-ci.yml` runs plain scripts by path — list,
string, block-scalar and flow-list `script:` values, before/after
scripts, a `default:` before_script, hidden templates inherited via
`extends:` and `!reference`, an anchored script list, hooks, global
and job variables with a mapped value and a `${VAR:-default}`
fallback, a cd carried from before_script into script, and
local-list / glob / child-pipeline `include:` files — plus controls
named only in a comment, echo, rm, artifacts list, unexpanded
variable or unused hidden template, same-named files outside the cd,
and a nested config copy) reports 52 findings standalone, 31 SAFE /
21 REVIEW / 0 KEEP. In the whole-repo scan it contributes 80 REVIEW
with SAFE unchanged at 54 (the config is not at the repo root, so no
entry registers there and every live file reads REVIEW through the
test file's string mentions). The sharp proofs are the CI-only
scripts and the util only one imports (no file finding standalone;
the plain script and its util graded file+symbol SAFE before this
batch) and the dead export inside a live entry file still surfacing
SAFE. The web analyzer does not parse GitLab CI configs, so its live
files read file REVIEW (pinned in test/web-batch15.test.js, not
ported).
Batch 97: the action-entries fixture (`fixtures/action-entries/`,
a repo whose root composite `action.yml` runs plain and bundled
scripts by path — workspace-relative, `${{ github.action_path }}`
and `$GITHUB_ACTION_PATH` forms, action-path and workspace
working directories, a dash-line run, a `cd $GITHUB_ACTION_PATH`
step and a block-scalar echo control — plus a local composite
action under `.github/actions/`, a JavaScript action with
pre/main/post, and controls named only in an input default, step
name, env, `with:` or echo, the helper beside the local
action.yml, an expression working directory, a Docker
entrypoint and an action.yml with no `runs:`) reports 22
findings standalone, 22 SAFE. In the whole-repo scan it
contributes 27 REVIEW with SAFE unchanged at 54 (the bundled and
JavaScript-action files register as entries there too, so they
produce no finding; the rest read REVIEW through the test file's
string mentions). The sharp proofs are the action-executed
scripts and the utils only they import (no file finding
standalone; 12 false SAFEs before this batch) and the
beside-action helper staying SAFE while the workspace copy is
kept. The web analyzer does not parse action.yml, so its live
files read file REVIEW (pinned in test/web-batch15.test.js, not
ported).
Batch 98: the config-dir-entries fixture gains wrangler-build/
(toml `[build] command` running a root script and a `ci/` script
that imports a util, plus `[assets] directory = "./public"` with a
nested widget and a planted dead asset), wrangler-build-json/
(json build with `cwd = "sub"`, a same-named root control, and
assets `./static`), wrangler-build-controls/ (echo command,
commented command, and `[vars]` command/directory — all outside
`scripts/`, so their SAFE grade proves the reader), wrangler-env/
(`[env.staging.build]` + `[env.staging.assets]`) and a plain/public
control; standalone it reports 110 findings, 49 SAFE / 6 REVIEW /
55 KEEP. In the whole-repo scan it adds +13 REVIEW / +6 KEEP with
SAFE unchanged at 54 (the 13 new standalone SAFEs read REVIEW
through the test file's string mentions). The sharp proofs are the
build-executed scripts and the util only one imports (no finding
standalone; 6 live files graded SAFE before this batch), the dead
export inside a live build entry still surfacing SAFE, the served
assets grading KEEP at any depth, and the same-named file outside
the build cwd staying SAFE. The web analyzer reads neither
wrangler value, so its live build scripts read file REVIEW and its
served assets false-SAFE (pinned in test/web-batch15.test.js, not
ported).
Batch 99: the config-dir-entries fixture gains netlify-build/
(`[build] command` running a root script and a `ci/` script that
imports a util, plus `[build] ignore`), netlify-base/ (`base =
"sub"`, same-named root control), netlify-context/
(`[context.production]` / `[context.staging]` commands),
netlify-dotted/ (dotted build/context keys) and
netlify-build-controls/ (echo command, commented command, and a
`[build.environment]` command variable); standalone it reports
129 findings, 68 SAFE / 6 REVIEW / 55 KEEP. In the whole-repo
scan it adds +19 REVIEW with SAFE unchanged at 54 (the 19 new
standalone SAFEs read REVIEW through the test file's string
mentions). The sharp proofs are the build/ignore/context/dotted
scripts and the util only one imports (no file finding
standalone; the root, ignore and base scripts graded file +
symbol SAFE before this batch), the dead export inside a live
build entry still surfacing SAFE, and the same-named file
outside the base staying SAFE. The web analyzer reads no
netlify.toml command, so its live build scripts false-SAFE /
read REVIEW (pinned in test/web-batch15.test.js, not ported).
Batch 100: the command-entries fixture (`fixtures/command-entries/`,
one package per command file — vercel.json build/dev/install/
ignore commands + a functions installCommand with env/rewrite/
null/echo controls, a Procfile + Procfile.dev with a comment
control, a justfile with variable interpolation, @ prefix,
backtick assignment and an extra.just, a set working-directory
justfile with a same-named root control, and a netlify.toml
[dev] command + local plugins (index.js and package.json-main
shapes) with registry/inputs controls); standalone it reports
79 findings, 67 SAFE / 7 REVIEW / 5 KEEP. In the whole-repo
scan it adds +74 REVIEW / +5 KEEP with SAFE unchanged at 54
(the 67 standalone SAFEs read REVIEW through the test file's
string mentions; the command files register as entries there
too). The sharp proofs are the command-executed scripts (no
file finding standalone; the root vercel/Procfile/justfile/
dev scripts graded file + symbol SAFE before this batch), the
local plugin lifecycle exports grading KEEP via the ungated
frameworks/netlify-plugin.json pack (a plugin with its own
package.json sits outside the netlify.toml gate), and the
env/rewrite/comment/unexpanded-variable/inputs controls
staying SAFE. The web analyzer reads none of these command
files, so its live scripts false-SAFE / read REVIEW (pinned
in test/web-batch15.test.js, not ported).
Batch 101: the command-entries fixture gains Taskfile
(task/ with cmds/cmd/string/array forms, {{.VAR}} + env $VAR
interpolation, a referenced sh: var, task dir:, defer, status,
preconditions, {{.ROOT_DIR}}, a block-scalar cmd, includes with
and without dir:, plus Taskfile.dist.yml and lowercase
taskfile.yaml packages) and Deno (deno/ string + object task
forms with imports/description/echo controls, deno-jsonc/);
standalone the fixture reports 132 findings, 72 SAFE / 55
REVIEW / 5 KEEP. In the whole-repo scan it adds +53 REVIEW
with SAFE unchanged at 54. The sharp proofs are the
task-executed scripts (11 live files graded SAFE before this
batch) and the comment/desc/sources/echo/unused-var/
unreferenced-sh/imports controls plus the same-named root
files outside the task/include dir staying SAFE. Included
Taskfiles resolve from the caller's directory by default
(go-task's documented model), include dir: forces another.
The web analyzer reads neither file (pinned, not ported).
Batch 102: the command-entries fixture gains Vercel
config-as-code (vercel-ts/ build/dev/install/ignore + functions
installCommand with env/rewrite/comment controls, vercel-mjs/
constant + ternary + concatenation commands, vercel-cjs/
exports.config, vercel-default/ default export with a nested-env
control), just recipe attributes (just-attr/ [working-directory]
colon + parenthesis + stacked forms, [no-cd], [script('python3')]
body control, shell [script] / shebang bodies with cd carrying;
just-set/ [no-cd] cancelling set working-directory) and container
files (docker/ Dockerfile RUN/CMD through the COPY mapping +
Dockerfile.dev multi-stage COPY --from, ARG, glob COPY, heredoc
RUN, python -m CMD, HEALTHCHECK; earth/ Earthfile target RUN,
LOCALLY, ENTRYPOINT, FROM +target and COPY +target artifact
shapes, comment/echo/rm controls); standalone the fixture
reports 267 findings, 198 SAFE / 62 REVIEW / 7 KEEP. In the
whole-repo scan it adds +133 REVIEW / +2 KEEP with SAFE unchanged
at 54. The sharp proofs are the command-executed scripts (no
file finding standalone; the vercel.ts, just-attribute and
container scripts graded file + symbol SAFE before this batch,
and the just recipes kept the same-named root file instead of
the sub one), vercel.ts grading as a config file (its `config`
export KEEP), and the controls staying SAFE — including a
COPYed-but-never-run file (COPY alone registers nothing, so
`COPY . .` cannot hide dead code) and a [script('python3')] body
naming a file. Container commands resolve only through the COPY
mapping under the stage WORKDIR; a token no COPY placed
registers nothing. The web analyzer reads none of these
(pinned, not ported).
Batch 103: the command-entries fixture gains Docker Compose
(compose-app/ relative + list + block-list + block-scalar
commands, entrypoint + command, entrypoint string, sh -c,
healthcheck, interpolation default, comment/environment/labels/
echo/unexpanded controls; compose-vol/ bind-mount absolute
paths, working_dir through a mount, long-syntax bind, unmapped
absolute control; compose-anchor/ merge anchor, unused x-
control, same-file + cross-file extends, override file;
compose-include/ top-level include; compose-ctx/ build-context
commands with same-named root controls); standalone the fixture
reports 440 findings, 316 SAFE / 117 REVIEW / 7 KEEP (318 /
206 / 105 / 7 at batch 103; batch 105 adds Render Blueprints
(render/ rootDir build/pre-deploy/start + worker + dockerCommand
+ cron, render-nested/ projects/environments), Fly.io (fly/
console/release/processes) and Procfile variants
(procfile-variants/ .local/.windows/.staging, .txt/.bak
controls); batch 104 adds the Earthfile
invocation graph — earth-vars/ SET + dynamic $(...) + FOR + IF,
earth-do/ DO bindings + unused/remote controls, earth-build/
BUILD/FROM/COPY --arg overrides, earth-import/ local IMPORT,
earth-dockerfile/ FROM DOCKERFILE with named context +
--build-arg and same-named sub/ controls). In the
whole-repo scan it adds +51 findings with SAFE unchanged at 54.
Relative tokens resolve from working_dir mapped through a bind
mount, else the build context, else the compose directory;
absolute container tokens resolve only through a bind-mount
mapping (a named volume maps nothing, a volume alone registers
nothing). Earthfile functions read only through a DO in the
caller's context; a Dockerfile named by FROM DOCKERFILE with a
different context is not also read standalone. The web analyzer
reads none of these (pinned, not ported).
Batch 106: the ci-entries fixture (`fixtures/ci-entries/`, one
package per other-CI system — circle/ with plain/block/reusable/
anchored/when run steps, a step working_directory, a `~/repo`
checkout-dir job and unused-command / expression-wd / orb-step
controls; azure/ with script/bash/pwsh steps under stages/jobs, a
workingDirectory, a Bash@3 filePath, a local template, a
PythonScript scriptPath and variables/external-template controls;
bitbucket/ with step/parallel/stage/branch script lists, an
after-script, a definitions anchor and unused-definition / pipe
controls; travis/ with lifecycle lists, jobs + matrix include, a
script-provider deploy and env/notifications controls; appveyor/
with cmd/sh/ps lifecycle items, a `for:` matrix override and
environment/notifications controls) reports per package, each
scanned as its own root: circle 21 findings (7 SAFE / 14 REVIEW),
azure 19 (6 / 13), bitbucket 14 (4 / 10), travis 15 (4 / 11),
appveyor 14 (4 / 10). In the whole-repo scan it adds +109 REVIEW
with SAFE unchanged at 54 (the root-anchored configs register
nothing there; the Azure one does, anywhere being its rule). The
sharp proofs are the CI-executed scripts and the utils only they
import (no file finding per package; 54 live files graded SAFE
before this batch) and the unused-command / unused-definition /
external-template / pipe controls staying SAFE. The walk now
descends into `.circleci` beside `.github`. The web analyzer
reads none of these configs (pinned in test/web-batch15.test.js,
not ported).
Batch 107: the function-entries fixture (`fixtures/function-entries/`,
one package per handler config — serverless/ with JS/Python/variable/
fallback handlers and env/custom/comment/image controls,
serverless-file/ with functions and one function loaded through
file() references, serverless-ts/ and serverless-json/, sam/ with
CodeUri + Handler, Globals defaults, an esbuild EntryPoints list and
image/bucket controls, sam-json/, firebase/ with predeploy commands
($RESOURCE_DIR substituted) and a TypeScript source entry behind a
compiled main, azure/ with JS and Python scriptFile handlers, and
plain/ controls — a custom-only handler, a no-Transform inline-ZipFile
template and a bindings-less function.json) reports per package, each
scanned as its own root: serverless 6 findings (4 SAFE / 2 KEEP),
serverless-file 1 (1 SAFE), serverless-ts 7 (4 REVIEW / 3 KEEP),
serverless-json 1 (1 SAFE), sam 6 (1 SAFE / 2 REVIEW / 3 KEEP),
sam-json 1 (1 SAFE), firebase 3 (2 SAFE / 1 KEEP), azure 2
(1 SAFE / 1 KEEP), plain 3 (2 SAFE / 1 REVIEW). In the whole-repo
scan it adds +20 REVIEW / +10 KEEP with SAFE unchanged at 54 (every
config counts anywhere; the standalone SAFEs read REVIEW there
because the test file names them). The sharp proofs are the handler
files and the utils only they import (no file finding per package;
the probe's live handlers graded SAFE before this batch) and the
env/custom/comment/image/no-Transform/no-bindings controls staying
SAFE. A JS/TS serverless config registers itself only when it
declares a handler, so adapter templates named serverless.js stay
ordinary code. The web analyzer reads none of these configs (pinned
in test/web-batch15.test.js, not ported).
Batch 108: the ci-entries fixture gains jenkins/ (sh plain +
script: named + triple-quoted block, dir('sub') with a same-named
root control, bat, powershell, echo/environment/comment/variable
controls), buildkite/ (.buildkite/pipeline.yml command, commands
list, block command, group steps, label/env/plugin controls),
drone/ (multi-document .drone.yml — two kind: pipeline documents
plus a kind: secret control, service commands, settings/
environment controls) and woodpecker/ (.woodpecker.yml map-form
steps plus a .woodpecker/extra.yml directory-form workflow)
packages; per package, each scanned as its own root: jenkins 27
findings (10 SAFE / 17 REVIEW), buildkite 24 (10 / 14), drone 23
(10 / 13), woodpecker 18 (8 / 10). In the whole-repo scan it
adds +68 REVIEW with SAFE unchanged at 54 (the root-anchored
configs register nothing there and the Jenkinsfile's commands
resolve from the repo root, where its scripts do not sit; the
standalone SAFEs read REVIEW through the test file's string
mentions). The sharp proofs are the CI-executed scripts and the
utils only they import (no file finding per package; 28 live
files graded SAFE before this batch) and the echo/environment/
comment/variable/label/plugin/settings/secret-document controls
staying SAFE. The walk now descends into `.buildkite` and
`.woodpecker` beside `.github` / `.circleci`. The web analyzer
reads none of these configs (pinned in test/web-batch15.test.js,
not ported).
Batch 109: the function-entries fixture gains terraform/ (archive
source_file + source_dir handlers, a lambda-module source_path, a
beside-the-.tf filename handler, var-default and locals-referenced
handlers split across main.tf/variables.tf, plus comment / env /
heredoc / image / S3 / unreferenced-local controls), terraform-json/
(.tf.json), cdk/ (lambda.Function fromAsset, NodejsFunction entry,
PythonFunction entry+index, a props-variable construct, plain-object
handler control), cdk-py/ (aws_cdk from_asset + PythonFunction) and
cdk-plain/ (CDK-shaped code with no CDK import) packages; per package,
each scanned as its own root: terraform 8 findings (7 SAFE / 1 KEEP),
terraform-json 1 SAFE, cdk 5 (2 SAFE / 2 KEEP / 1 REVIEW), cdk-py 4
(2 SAFE / 2 KEEP), cdk-plain 4 (3 SAFE / 1 REVIEW). In the whole-repo
scan it adds +22 findings with SAFE unchanged at 54. The sharp proofs
are the handler files and the utils only they import (no file finding
per package; 8 live files graded SAFE in the probe before this batch)
and the controls staying SAFE. A Terraform directory is read as one
unit; CDK reads only files importing the CDK, only inside a *Function
construct's props. The web analyzer reads neither (pinned in
test/web-batch15.test.js, not ported).
Batch 110: the command-entries fixture gains vercel-toml/
(vercel.toml build/dev/install/ignore + a functions installCommand
with comment/env/rewrite controls), vercel-services/ (vercel.json
services: web + server JS entrypoints and root-relative commands
with a same-named root-copy control, backend Python `main:app`),
vercel-spread/ (same-file `...base` with an overridden-key and an
unused-object control), vercel-import/ (imported `...shared` +
imported string constant, unused imported object control),
vercel-member/ (commands.build / commands['dev'] + a functions
spread), vercel-services-ts/ and vercel-toml-services/ packages;
standalone the fixture reports 554 findings, 408 SAFE / 120 REVIEW /
26 KEEP. In the whole-repo scan it adds +95 REVIEW / +19 KEEP with
SAFE unchanged at 54. The sharp proofs are the command-executed
scripts and service entrypoints (no file finding, entrypoint symbols
KEEP; 15 live files graded SAFE and entrypoint symbols SAFE in the
probe before this batch) and the comment/env/rewrite/overridden/
unused/same-named-root-copy controls staying SAFE. Spread merging is
order-aware, so an explicit key after a spread overrides it exactly
as JavaScript evaluates; only objects the exported config reaches
are read. The web analyzer reads none of these (pinned in
test/web-batch15.test.js, not ported).
Batch 111: the function-entries fixture gains sst/ (sst.aws.Function
JS + Python, Queue subscribe string/object/bare-root, CronV2
function, Cron job, ApiGatewayV2 route string/object, an infra/
file naming its own Function, environment/plain-object/comment/ARN
controls), pulumi/ (aws.lambda.Function FileArchive index + worker,
AssetArchive Python, inline StringAsset + S3 + environment/plain/
comment controls), pulumi-py/ (aws.lambda_.Function FileArchive),
pulumi-yaml/ (aws:lambda:Function fn::fileArchive Python + JS, S3
and non-Lambda controls) and sst-pulumi-plain/ (handler shapes with
no gate) packages; per package, each scanned as its own root: sst 21
findings (9 REVIEW / 12 KEEP; batch 112 removed the one SAFE, the
infra export), pulumi 12 (7/4/1),
pulumi-py 8 (7 REVIEW / 1 KEEP), pulumi-yaml 4 (3 SAFE / 1 KEEP),
sst-pulumi-plain 9 SAFE. In the whole-repo scan it adds +42 REVIEW /
+14 KEEP with SAFE unchanged at 54. The sharp proofs are the live
handler files and symbols (no file finding, symbol KEEP; the Pulumi
archive worker graded file SAFE and every live SST handler flagged
REVIEW in the probe before this batch) and the controls staying
SAFE/REVIEW unregistered. SST reads only sst.aws./$config files and
resolves handlers from the project root; Pulumi reads only
@pulumi/pulumi_aws files (Pulumi.yaml for the YAML program) and
resolves the handler inside its FileArchive. The web analyzer reads
none of these (pinned in test/web-batch15.test.js, not ported).
Batch 112: JS/TS member reads are recorded explicitly
(`memberRefs` in src/parse-js.js: member-expression properties,
subscript string/template keys, destructuring keys, qualified type
names; Svelte merges them; cache FORMAT_VERSION 16) and the graph's
member-use channel credits an imported module's export from that
set, plus `ns.default` to the isDefault definition. The old
inference (`references - bareReferences`) lost a non-call member
read whenever the same name was also used bare in the importer
(`extra.extra`, a local beside `ns.readVal` — live exports graded
SAFE; probe 25 findings / 23 SAFE -> 14, all controls) and
over-kept exports named only as object-literal keys. The
js-dynamic-import-destructure fixture gains the member-read shapes
(same-name, bare local, optional chain, assignment, direct await,
.then() member/destructured, promise + Promise.all destructuring,
computed, require(), ns.default, object-key control): 21 findings,
all SAFE planted/control. Bench: 9/13 byte-identical; umami +1
REVIEW, nestjs -8/+15, date-fns -1/+1, sveltekit -5/+9, all
REVIEW/KEEP, no SAFE change — lost findings are genuine member
reads (NestJS `testingModule['preloadLazyPackages']()`, Promise.all
dynamic-import destructuring in repl.ts, `App.Locals` qualified
types), gained ones were over-kept by object-key/interface-name
inference. The web analyzer credits none of this (pinned in
test/web-batch14.test.js, not ported).
Batch 113: the command-entries fixture gains Vercel
experimentalServices (vercel-exp-json/ directory + Python-file
+ JS-file + rooted entrypoints with env/dead-sibling controls,
vercel-exp-ts/, vercel-exp-toml/), container service commands
(vercel-services-command/ string + array + Dockerfile-entrypoint
forms with plain-service and top-level-command controls,
vercel-services-command-ts/, vercel-services-command-toml/)
and the unofficial defineConfig control (vercel-defineconfig/ —
no such export in @vercel/config, verified against the
registry exports map and the vercel.ts docs; dc-build.js stays
SAFE by design); standalone the fixture reports 600 findings,
444 SAFE / 122 REVIEW / 34 KEEP. In the whole-repo scan it
adds +38 REVIEW / +8 KEEP with SAFE unchanged at 54 (the new
standalone SAFEs read REVIEW through the test file's string
mentions). The sharp proofs are the experimental entrypoint
symbols grading KEEP (file + symbol SAFE / REVIEW before this
batch; a directory entrypoint resolves to its conventional
entry file, so the dead sibling still surfaces SAFE), the
container command files kept while a plain service's command
and a top-level command beside a services block stay SAFE
(Vercel ignores the first and rejects the second in services
mode), and the config-relative experimental entrypoint
winning over the root copy (svc/main.py REVIEW). The web
analyzer reads none of these (pinned in
test/web-batch15.test.js, not ported).
Batch 114: the framework-nuxt-gate fixture
(`fixtures/framework-nuxt-gate/`, a Nuxt 4 app with app/ srcDir,
a Nuxt 3 root-layout app, a config-only app with no nuxt
dependency, and a plain app with the same directory shapes)
reports 36 findings standalone, 22 SAFE / 7 REVIEW / 7 KEEP.
In the whole-repo scan it adds +4 SAFE / +25 REVIEW / +7 KEEP
(2277 -> 2313): most standalone SAFEs read REVIEW through the
test file's string mentions, but 4 stay SAFE — the plain app's
router.options file and the Nuxt 4 nested middleware, nested
plugin and nested module files, whose names the test never
string-mentions in a code/config string. The sharp proofs are
the framework files with no file finding (middleware, plugins,
router.options, modules, the five Nitro server directories,
components/global — file SAFE before this batch), the cascades
they rescue (auth-check, server/utils/db), the nested
non-index controls staying SAFE, the plain package surfacing
every shape SAFE when scanned alone, the vue dependency
credited in Nuxt packages only, and the auto-imported server
util still SAFE (name credit is step 2, deliberately not an
entry directory). The web analyzer has no Nuxt pack (pinned in
test/web-batch15.test.js, not ported).
Batch 115: the same fixture gains the auto-import shapes
(composables/utils/server-utils candidates referenced from
app.vue script and template expressions, a default export
under its camelCase filename, an index re-export, a */index
composable, MyButton/BaseCard/DeadWidget components, a JS
StatBadge component, unused/shadowed/cross-scope/member-only/
dead-referrer controls, and a Nuxt 3 root composable); it
reports 65 findings standalone, 49 SAFE / 9 REVIEW / 7 KEEP.
In the whole-repo scan it contributes 63 findings (4 SAFE /
52 REVIEW / 7 KEEP; 2313 -> 2340): the same 4 standalone SAFEs
stay SAFE (their names are never string-mentioned), the rest
read REVIEW through the test file's string mentions, and the
dead-ref pair vanishes there — the test file's mentions make
dead-referrer a live importer in that scan, so the cascade
does not fire (the batch-72 helper.js shape). The sharp proofs
are the credited names with no finding (formatServer from
parsed server code; useCounter/useFlag/useTheme/formatPrice/
slugify/baseCardLabel/useRoot from live .vue files; StatBadge
by tag) and the controls staying SAFE or REVIEW-without-credit
(unused candidates, dead exports in credited files, the
nested composable and the unrendered component's util REVIEW
through the string net, shadowed/cross-scope/member-only
names SAFE, dead-ref SAFE standalone through the cascade).
Name credit is an import-shaped edge in src/graph.js, never an
entry directory, so unused candidates keep surfacing. The web
analyzer has no name credit (pinned in
test/web-batch15.test.js, not ported).
Batch 116: the same fixture gains the config-driven and .vue
shapes (a nuxt.config naming a nested plugin, a nested module
and a server handler; imports.dirs extra scan dirs; shared
utils/types credited in both contexts; explicit #imports; a
config-app package with a custom srcDir, dir.pages and a
custom alias; a noauto-app package with
imports.autoImport: false; and a plain Vue package with an
imported component, a dead component and dead imports in .vue
script blocks); it reports 76 findings standalone, 61 SAFE /
7 REVIEW / 8 KEEP. In the whole-repo scan it contributes 72
findings (7 SAFE / 57 REVIEW / 8 KEEP; 2340 -> 2349): the 4
batch-114 SAFEs stay SAFE, joined by the two .vue dead imports
and the plain-Vue dead component (import findings do not
demote through the string net, and the dead component's path
is never string-mentioned in a code/config string). The sharp
proofs are the config-named files with no file finding
(only-config plugin, config-mod, custom-handler), the
imports.dirs and shared credits with no finding, the explicit
.vue import and ~/ alias edges (pageHelper, aliasUtil live),
DeadWidget.vue grading file SAFE with its util cascading SAFE
(both REVIEW through the raw-text net before .vue parsing),
and the noauto controls (a bare useThing() SAFE with
autoImport off, an explicit #imports credit live, component
tags unaffected). .vue files are parsed by src/parse-vue.js
(script blocks + template tags/expressions; definitions
dropped, so a component contributes no symbol findings, but
its file grades like any code file); cache FORMAT_VERSION 17.
The web analyzer reads no nuxt.config and parses no .vue
(pinned in test/web-batch15.test.js, not ported).
Batch 117: the same fixture gains the layer and module shapes
(layers-app with an auto-registered layers/theme layer, a
config-less layers/noconfig control, a local module using
every @nuxt/kit registration form and a fake module with no
kit import; shared-layer as the extends target, itself
extending a nested layer; modpkg, a module package consumed
by bare name; plain-layers, the same shapes with no Nuxt
signal); it reports 116 findings standalone, 89 SAFE /
13 REVIEW / 14 KEEP. In the whole-repo scan it contributes
109 findings (9 SAFE / 86 REVIEW / 14 KEEP; 2349 -> 2386):
most standalone SAFEs read REVIEW through the test file's
string mentions, 9 stay SAFE (files whose names the tests
never string-mention in a code/config string, plus the two
.vue dead imports). The sharp proofs are the layer names
credited from app code with no finding (useTheme,
formatTheme, serverTheme, useShared, useNestedLayer), the
app names credited from layer code (useAppThing, and appUtil
through the layer's ~/ import resolving to the consumer),
the #layers/theme import edge, the module registrations
(useModAlias through addImports `as`, useModDir through
addImportsDir, modServerUtil in server scope, ModWidget /
ModCard by tag, plugin/handler/middleware entries), the
module package's registered runtime grading KEEP as public
surface, and the controls staying SAFE (config-less layer
pair, unused layer/module candidates, commented-out
addPlugin, the fake module's runtime file REVIEW through
the string net only, every plain-layers shape). Layer
stacks resolve in discover.js (layers/* with a config +
extends local paths and workspace names, transitive,
cycle-guarded); credit merges over the stack in graph.js;
@nuxt/kit registrations read through nuxtModuleRegistrations
(kit-import gate, createResolver paths). The web analyzer
reads none of this (pinned in test/web-batch15.test.js, not
ported).
Batch 118: the framework-angular-gate fixture
(`fixtures/framework-angular-gate/`, an application-builder app
with SSR + a unit-test target, a legacy browser+Karma app, an
ng-packagr library with an explicit entryFile, a library on the
default entryFile, an Nx workspace with a non-Angular executor
control, a plain package with the same file shapes, and a
config-only app whose build options omit the browser entry)
reports 51 findings standalone, 17 SAFE / 15 REVIEW / 19 KEEP.
In the whole-repo scan it contributes 51 findings (2 SAFE /
30 REVIEW / 19 KEEP; 2386 -> 2437): most standalone SAFEs read
REVIEW through the test file's string mentions, 2 stay SAFE
(the two dead library files, whose paths the tests never
string-mention in a code/config string). The sharp proofs are
the config-named entries grading KEEP (SSR server exports,
test setup/providers exports, global-script exports,
fileReplacements targets in both spellings, asset scripts,
the application builder's default sourceRoot/main.ts entry),
the default-entryFile library's public_api.ts and its
component producing no finding (file + cascade SAFE before
this batch), and the controls staying SAFE (dead component/
service — decorators earn no blanket keep — plain dead files,
dead exports in live entry files, the custom-builder main,
the non-Angular Nx executor main, every plain-package shape
when scanned alone). Targets register only on an Angular
builder package; paths resolve from the workspace root (Nx:
nearest nx.json ancestor, {workspaceRoot}/{projectRoot}
tokens expanded); a whole copied assets directory registers
recursively, so its planted dead asset grades KEEP — the
batch-98 trade-off, pinned. The web analyzer reads no Angular
config (pinned in test/web-batch15.test.js, not ported).
Batch 119: the framework-gatsby-gate fixture
(`fixtures/framework-gatsby-gate/`, a full Gatsby site, a plain
package with the same shapes, a config-only package, a
TypeScript package, a theme site with its workspace theme, and
an MDX site) reports 104 findings standalone, 55 SAFE /
2 REVIEW / 47 KEEP. In the whole-repo scan it contributes 104
findings (1 SAFE / 56 REVIEW / 47 KEEP; 2437 -> 2541): most
standalone SAFEs read REVIEW through the test file's string
mentions, 1 stays SAFE (the dead plugin file, whose path the
tests never string-mention in a code/config string). The sharp
proofs are the framework-resolved exports grading KEEP (the
four root files' APIs, page/template default + Head +
getServerData + config, graphql-tagged page queries whatever
their name, Function handlers), the cascades they rescue
(config/node/browser/plugin helpers, the MDX-imported
components), and the controls staying SAFE (dead exports in
live entry files — the entry-kind-scoped keeps, unlike the
entryPatterns packs — the unreferenced and commented-out
templates, the unregistered and decoy-object plugins, the
page-creator draft behind its ignore glob, the plugin
Function outside its namespace, the counterpart-less theme
shadows, every plain-package shape when scanned alone).
Templates register only through createPage/createSlice
component: values and plugins only through the exported
gatsby-config plugins array (Knip's blanket patterns hide both
controls); theme shadows keep only the on-disk counterpart's
export names. `.mdx` files parse (src/parse-mdx.js, cache
FORMAT_VERSION 18): imports edge and credit their targets, a
`.mdx` file never gets a file finding. The web analyzer reads
no Gatsby config and parses no MDX (pinned in
test/web-batch15.test.js, not ported).
Batch 120: the java-jacoco fixture (`fixtures/java-jacoco/`, a
Maven-shaped project whose tests execute private members only
through computed-name reflection, with the JaCoCo report at
`target/site/jacoco/jacoco.xml`) reports 23 findings standalone
with `--java-safe`, 6 SAFE / 15 REVIEW / 2 KEEP. In the
whole-repo scan it contributes 24 findings (22 REVIEW / 2 KEEP;
2541 -> 2565): the standalone SAFEs read REVIEW through the
test file's string mentions and the Java SAFE gate, plus one
extra REVIEW (a `cls` local read as `.cls` in another fixture).
The sharp proofs are the executed members demoting on coverage
alone (`executedPrivate`, `oneLineExecuted`, `process(int)`,
`pick(int)`, both reflectively-constructed private constructors
— the one-line one only through its `<init>` record — and
`initField` through its covered initializer lines), the dead
overloads corroborating SAFE, and `bareField` staying SAFE
uncorroborated (JaCoCo emits no line for a bare field
declaration — the recorded limit). JaCoCo XML parses in
src/coverage.js (`parseJacocoXml`, sniffed by schema);
report paths resolve by suffix onto `src/main/java/...`
(Cobertura for Java writes source-root-relative filenames);
function records match by line range + descriptor arity;
`jacoco*.xml` is excluded from the string-reference index and
auto-discovered at the Maven/Gradle locations. The web
analyzer has no coverage input (pinned, not ported).
Batch 121: the maven-gradle-entries fixture
(`fixtures/maven-gradle-entries/`, six packages scanned as
their own roots: a Maven build with exec/antrun/jar-manifest
shapes, Groovy and Kotlin Gradle builds with Exec/JavaExec/
manifest shapes, a no-build-files plain control, and two
extra packages for commandlineArgs / frontend / profile /
plugin-level / <skip> and NodeTask / ant / withType / args
accumulation / onlyIf shapes) reports per package with
`--java-safe`: a-maven 36 (11 SAFE / 25 REVIEW), b-gradle 35
(11 / 24), c-gradle-kts 36 (12 / 24), d-plain 41 (16 / 25),
e-maven-extra 10 (2 / 8), f-gradle-extra 15 (3 / 12). In the
whole-repo scan it contributes 171 REVIEW with SAFE unchanged
at 66 (2565 -> 2736): the build files register their entries
there too (dispatch is by base name), and the standalone
SAFEs read REVIEW through the test file's string mentions.
The sharp proofs are the build-executed scripts and the util
only one imports (no file finding per package; seed_db.py,
sub/check.js, legacy.js and the asset-util cascade graded
file SAFE before this batch), the dead export inside a live
build script still surfacing, and the controls staying SAFE
(pluginManagement-only and commented-out plugins, <skip>,
echo, disabled and onlyIf-false tasks, same-named files
outside the declared working directory, an unresolvable
${var}). Main classes register by package-path suffix
(jar/spring-boot/exec <mainClass>, application/JavaExec
mainClass, jar Main-Class, antrun/ant java) — grade-inert
for Java's visibility-based roots, recorded as entry
evidence. Build source directories register nothing: Java
grading is directory-independent (measured — src-gen and
src/it findings identical with and without build files).
The web analyzer reads no build files (pinned in
test/web-batch15.test.js, not ported).
Batch 122: coverage auto-discovery finds per-module reports
(`findModuleCoverageFiles` in src/coverage.js — a bounded walk
for target/build dirs a few levels down, checking the Maven
site/jacoco + jacoco-aggregate + cobertura and Gradle
reports/jacoco/<task> layouts, skipping node_modules/.git/
hidden/fixture dirs) and merges them with the root locations;
self-closing XML elements (`<sourcefile name="X.java"/>` for
interfaces/annotations, and the Cobertura class/method shapes)
no longer swallow following siblings in the coverage parsers.
Measured on gson's real JaCoCo report (4,716 tests run offline
under the JaCoCo agent; hidden_files/gson-jacoco-measure-2026-12-17/):
auto-discovery attached coverage to 0 of 3,736 findings before
(664 explicit), 631 after both fixes, with 11 files regaining
line data the swallow had eaten (executed methods had reported
0%); function identity agreed 418/418 across 113 overload
groups. No new fixture — two tests in test/java-coverage.test.js
(multi-module discovery end to end, self-closing swallow);
whole-repo --include-fixtures unchanged at 2736 (66/2208/462):
the walk skips fixtures/, so the java-jacoco fixture's planted
report registers only when that fixture is the scan root. The
web analyzer has no coverage input (pinned, not ported).
Batch 123: Kover XML coverage. Kover writes JaCoCo-shaped XML
through the IntelliJ coverage engine, but its <method> elements
carry no `line` attribute and no METHOD counter (verified in the
writer's bytecode and on a real engine-generated report;
hidden_files/kover-measure-2026-12-18/). Before: auto-discovery
found no Kover report at any standard location (12 SAFE where an
explicit path gave 9), an explicit report parsed to 0 function
records so two executed one-line methods stayed SAFE with 100%
coverage evidence, and a root report.xml string-mentioned every
method it listed (dead ones included). Now: discovery covers
build/reports/kover/report*.xml (incl. the 0.6-era xml/
directory), target/site/kover/report.xml, per-module variants,
root report.xml (content-sniffed) and --coverage directories;
line-less methods parse into records keyed by class + name +
full descriptor with hits from the INSTRUCTION/LINE counters,
and match a definition only when (name, arity) is unique among
the file's line-less records — same-arity overloads fall back
to body lines, a lined JaCoCo record always wins; coverage
files are excluded from the string index by content as well as
by name; the source labels 'kover' (report name or kover/ path
segment); parseCoverage absolutizes its root once (a relative
root double-resolved auto-discovered paths and attached
nothing). The java-kover fixture carries the real generated
report: 19 findings standalone (7 SAFE / 9 REVIEW / 3 KEEP),
20 in the whole-repo scan (17 REVIEW / 3 KEEP, SAFE unchanged
at 66; whole-repo total 2736 -> 2756). Bench findings
byte-identical on all 7 repos. The web analyzer has no coverage
input (pinned, not ported).
Batch 124: the gradle-settings-entries fixture
(`fixtures/gradle-settings-entries/`, one package per
multi-project shape — a root `project(':app')` block with a
mainClass, Exec tasks, a workingDir, a `$projectDir` command and
a disabled control plus a same-FQCN lib class, `subprojects`
Exec + NodeTask, `allprojects`, a Kotlin custom `projectDir`, a
custom `buildFileName` for root and subproject, a nested
`libs:util` include whose intermediate `:libs` project also
runs the subprojects task, an own-build control, a plain
control, and a computed-include fallback) reports per package,
each scanned as its own root: a 19 findings (6 SAFE /
13 REVIEW), b 10 (3 / 7), c 4 (1 / 3), d 7 (2 / 5), e 4 (1 / 3),
f 7 (2 / 5), g 5 (1 / 4), h 6 (2 / 4), i 3 (1 / 2). In the
whole-repo scan it adds +65 REVIEW with SAFE unchanged at 66
(whole-repo total 2756 -> 2821): the standalone SAFEs read
REVIEW through the test file's string mentions. The sharp
proofs are the subproject scripts with no file finding (file
SAFE before this batch — the root build file's project blocks
resolved their paths from the root, keeping the same-named
root controls instead) and the root controls now staying SAFE.
Settings parsing (`gradleSettingsProjects`) reads `include` in
Groovy and Kotlin forms with intermediate projects,
`project(':x').projectDir` / `.buildFileName` and
`rootProject.buildFileName`; a build file belongs to the
nearest settings file at or above it, scoped blocks are masked
out of the enclosing scope and read once per project they
apply to, and a project path the settings parser did not see
falls back to its path-segment directory. Main-class
registration is now scoped to the owning project (lib's
same-FQCN class is an entry only by its own `main()` signature).
The web analyzer reads no settings file (pinned in
test/web-batch15.test.js, not ported).
Batch 125: the maven-config-entries fixture
(`fixtures/maven-config-entries/`, one package per .mvn shape —
a maven.config -D override of the exec script and main class, a
-f alternate pom, a root .mvn over a submodule pom, nested .mvn
modes, the wrapper downloader, a -s settings file, Maven 4
project settings and its Maven 3 inert twin, jvm.config system
properties, plain and comment/misplaced-config controls, the
--file=/--define/-D-separate token forms, and a -f directory)
reports per package, each scanned as its own root: a 11
findings (4 SAFE / 7 REVIEW), b 8 (4 / 4), c 4 (3 / 1), d 2
(1 / 1), e 4 (2 / 2), f 3 (2 / 1), g 1 (1 / 0), h 1 (1 / 0),
i 2 (2 / 0), j 9 (3 / 6), k 2 (2 / 0), l 4 (3 / 1), m 3
(2 / 1). In the whole-repo scan it adds +55 REVIEW with SAFE
unchanged at 66 (whole-repo total 2821 -> 2876): the standalone
SAFEs read REVIEW through the test file's string mentions, and
the downloader gains an `args` variable REVIEW through the
attribute-read channel (a `.args` read in the typer fixture).
The sharp proofs are the .mvn-configured scripts with no file
finding (file SAFE before this batch — the walk skipped .mvn
entirely, so maven.config -D overrides, alternate POMs,
settings profiles and jvm.config properties were all unread,
and the overridden pom-default controls were wrongly kept
instead) and the controls now staying SAFE. A pom is read once
per applicable .mvn mode (its own directory's and ancestors' —
standalone and reactor builds are both real), each mode's
layers applied in Maven's precedence (user > settings > pom >
system); .mvn/settings.xml counts only when the wrapper pins
Maven 4 or nothing; the source wrapper's
MavenWrapperDownloader.java registers as an entry. The web
analyzer reads no .mvn directory (pinned in
test/web-batch15.test.js, not ported).
Batch 126: Kotlin support step 1 (vendored fwcd/tree-sitter-kotlin
0.4.0 in `vendor/tree-sitter-kotlin/` with per-platform prebuilds;
`src/parse-kotlin.js` mirrors the Java parser's record shape;
`--kotlin-safe` opts in to private-only SAFE grades, off by
default). The kotlin-basic fixture (`fixtures/kotlin-basic/`,
six packages — visibility/overloads/operators, Java↔Kotlin
interop, Spring, multiplatform expect/actual, scripts, a
same-package control) reports per package, each scanned as its
own root with --kotlin-safe --java-safe: a 62 findings
(27 SAFE / 30 REVIEW / 5 KEEP), b 6 (3 / 3 / 0), c 8 (1 / 5 / 2),
d 7 (3 / 4 / 0), e 6 (3 / 3 / 0), f 2 (1 / 1 / 0); with
--kotlin-safe off, a reads 62 (0 / 57 / 5). The probe that
opened the batch measured .kt files as totally invisible (19
missed items, 0 false SAFE); after, the probe reports 29
findings (5 before, all Java) with every planted item graded as
designed. On square/okio (313 .kt files) the first scan found
175 SAFE, all false — object-literal members double-collected
as locals — then 10, each hand-diagnosed to a root cause
(companion members attributed to the outer class, function-typed
property invocation counting as a read, non-private accessor
properties as live roots, local extension calls credited through
navigation, nested-class scope reaching outer privates); after
those fixes okio reports 2653 findings (1851 REVIEW / 802 KEEP /
0 SAFE). The same batch added JVM cross-file call credit
(same-package or imported unique candidates, arity-compatible,
dispatch families through known receiver types, Kotlin facades):
gson fell 3736 -> 3410 with 312 REVIEW/KEEP removals hand-sampled
correct and 0 additions, and abstract/interface methods are no
longer flagged on the JVM. Recorded limits for step 2: no Kotlin
file-level findings, no constructor-call credit across files, no
cross-file property-read credit, `internal` grades REVIEW (no
module-boundary proof), Kotlin coverage corroboration unwired.
The web analyzer does not parse Kotlin (pinned in
test/web-batch15.test.js, not ported).
Batch 127: Kotlin step 2, interop half (the internal tier via
module boundaries stays for the next batch). Both JVM parsers
record member reads with receiver context (`memberReads`;
receiver typing from declarations, `super` reads bind the
supertype member and no longer leak into name-based channels;
cache FORMAT_VERSION 20), and graph.js gains three channels
under batch 126's unambiguous-target rule: member reads/writes
(receiver-typed, bare, statically imported, string-template),
accessor credit (Java `getX`/`setX`/`isX` calls credit the
Kotlin property; a Kotlin synthetic-property read credits the
Java getter), and constructor credit (`new`, Kotlin
construction, `super(...)`, `::new`; exact arity beats
varargs/default widening). JVM live-root seeding is now
per-definition instead of name-keyed, which removes a
name-leakage class (crediting `Widget.size` used to seed
`DeadWidget.size` as a root). The jvm-interop fixture
(`fixtures/jvm-interop/`, five packages — Kotlin reads,
Java reads, constructors, internal, ambiguity controls)
reports per package, each scanned as its own root with
--kotlin-safe --java-safe: a 7 REVIEW, b 9, c 20, d 4, e 9;
the probe that opened the batch measured 16/17/27/6 with
every live cross-file use uncredited. Bench (8 repos,
batch-126 code vs this batch): gson 3410 -> 3218 (208
removed, 16 added), junit5 13798 -> 13204 (643 removed, 49
added), okio 2653 -> 2583 (72 removed, 2 added, 25
reason-only noun fixes), vue2/flask-sqlalchemy/axios/typer/
umami byte-identical; 0 SAFE moved anywhere. Removed
findings hand-sampled correct (constructed constructors,
cross-file-read fields and Constants, dispatch-credited
methods); added findings are public/override methods the
name-keyed seeding used to hide, now REVIEW with no credited
in-repo caller — the honest grade. Recorded limits: implicit
`super()` earns no constructor credit, a member read through
a call-result receiver credits neither candidate, `internal`
still REVIEW (module boundaries unproven), no Kotlin
file-level findings, Kotlin coverage unwired. The web Java
parser was regenerated from src/parse-java.js (parity test
green); the web analyzer still does not parse Kotlin.

Batch 128: Kotlin step 2 remainder — the internal tier via
proven Gradle/Maven module boundaries, plus the
compiler-shaped credit resolution the okio bench demanded.
discover.js proves per-file Kotlin module completeness
(`kotlinModuleProofs`: settings/root/standalone Gradle
projects and Maven poms with parent chains; Kotlin plugin
signal required; friend-paths declarations, codegen markers
(KSP/KAPT/protobuf/SQLDelight/kotlinx-serialization), and
custom srcDirs outside the scan root block the proof with
the blocker named; the file must sit in a src/<set>/(kotlin|
java)/ layout or a declared srcDir). confidence.js grades an
`internal` member SAFE only when its module is proven, the
module has no parse error and no reflective lookup, and the
member is not open, not an override, not in an interface,
and not `external` (JNI); an internal inside a private class
is effectively private and grades SAFE without a proof.
Non-eligible internals keep REVIEW with the specific reason.
The first tier implementation produced ~141 false SAFEs on
okio, which exposed the credit gaps this batch also fixed:
expect/actual propagation to members of expect classes (and
pairing on the member-read and constructor channels),
extension-receiver contexts (all implicit receivers in
scope, including scope-function lambda receivers),
stdlib/external type names resolving to their bare simple
name, overload resolution by argument types with
most-specific selection and member > extension > top-level
tiers, call-result receivers resolved through declared
return types, member-extension dispatch scope, and same-file
shadowing. The kotlin-internal fixture
(`fixtures/kotlin-internal/`, eleven packages) pins the
proof cases, the blockers, expect/actual, and the
resolution shapes (22 tests; bite-check 6 pass / 16 fail
pre-fix). Bench (batch-127 code vs this batch): okio 2583
-> 1666 (942 removed, 25 added, 33 new SAFEs — all
hand-verified unused WASI preview1 constants plus one
compression constant), gson 3218 -> 3196 (28 removed, 6
added), junit5 13204 -> 13129 (90 removed, 15 added), 0
SAFE lost anywhere; vue2/flask-sqlalchemy/axios/typer/
umami byte-identical. Added findings on gson/junit5 are
dispatch-ambiguous overrides the name-keyed seeding used to
hide — REVIEW is the honest grade. Recorded limits: friend-
paths declarations block proof even when the friend consumer
is in-scan; convention-plugin Kotlin signals (buildSrc/
build-logic) may read unproven; open internals stay REVIEW
even with no override in the module; cross-file credit is
file-level (a dead def's writes still credit its targets —
def-level cascade is backlog); type filtering falls back to
unfiltered candidates when it would empty the set; scope-
function lambda receivers cover the named builders/scope
functions only. junit5 scans run slower under the pairwise
most-specific selection (memoizing resolution by call shape
is backlog). Cache FORMAT_VERSION 21. The web Java parser
was re-synced from src/parse-java.js (parity test green);
the web analyzer still does not parse Kotlin.
Batch 80: the astro-entrypoint fixture (`fixtures/astro-entrypoint/`,
a production-shaped repo: root astro.config.mjs with
image.service.entrypoint + the 3-function live service, an app2
package with a TS config naming entrypoint + build + runtime
services, a plain package with the same service filename but no
config, a broken package whose config names a missing file, and an
mts package with an astro.config.mts) reports 17 findings
standalone, 10 SAFE / 0 REVIEW / 7 KEEP. In the whole-repo scan it
adds +10 REVIEW / +7 KEEP with SAFE unchanged: the 10 standalone
SAFEs read REVIEW for the documented string-mention reason
(test/astro-entrypoint.test.js names them). The sharp proofs are the
live services (no file finding, symbols KEEP via the config-computed
pack patterns), the planted dead in every package (file + symbol
SAFE — an entrypoint file is an entry, not a gate, so dead files
next to it still surface), the plain-package control (file + symbol
SAFE — the same filename with no config), and the missing-file
control (registers nothing). The web analyzer has no Astro
entrypoint handling, so it false-SAFEs all 7 live service symbols
(pinned in test/web-batch15.test.js, not ported).

Batch 79: the config-dir-entries fixture (`fixtures/config-dir-entries/`,
a production-shaped repo: netlify.toml `[build] functions` + live and
planted-dead functions, wrangler.toml + live and planted-dead Pages
functions incl. a nested one, drizzle.config.ts `schema: './src/db/schema'`
+ live and planted-dead tables, a custom `[functions] directory`
netlify.toml in a sub-package, a file-valued drizzle schema control, and
a plain package with the same directory names but no config files)
reports 53 findings standalone, 24 SAFE / 3 REVIEW / 26 KEEP (17 / 6 / 2 / 9
at batch 79; batch 88 adds the entry-file config.includedFiles shapes —
entry-config/ (Fetchable config, data + ../shared live files, negated
and replaced-toml-only controls), a dep-only seed file, and a plain
entry-data control; batch 87 adds the Netlify included-files shapes —
included/live-included.js, exact/exact-included.js,
workers/included-worker.js, server-data/server-included.js, the
negated included/excluded-included.js and a plain included control;
batch 86 adds the Netlify Server shapes — root
netlify/server/index.js + dead sibling helper, a dep-only
(@netlify/server) package, and a plain server control; batch 85 adds the Netlify nested shapes — greet/greet.js,
users/index.js + util.js + dead-util.js, deep/a/b.js, dead-nested/ — the
edge-functions dir — auth.js + dead-edge.js — a nested live function in
the custom dir, and a plain nested control). In the
whole-repo scan it contributes those 53 findings as 27 REVIEW / 26 KEEP
with SAFE unchanged: the 24 standalone
SAFEs read REVIEW for the documented string-mention reason
(test/config-dir-entries.test.js names them). The sharp proofs are the
live functions and schema files (no file finding, symbols KEEP via the
config-computed pack patterns), the planted dead in the gated dirs
(no file finding, symbols KEEP — the gate hides the file, not the
symbol finding), the file-valued schema (file + symbol REVIEW via the
string mention, not the gate), and the plain-package controls (file +
symbol SAFE — the same directory names with no config file). The batch-85
precision proofs are the dead helper inside a function folder
(users/dead-util.js, file + symbol SAFE — a helper is not a function)
and the two-levels-deep file (deep/a/b.js, file + symbol SAFE), plus
the live nested entries (greet.js same-named, index.js index-form,
custom-fns/nested2.js in a custom dir, auth.js edge function — all
KEEP). The batch-86
sharp proofs are the live server config exports (root index.js via
netlify.toml, server-dep index.ts via the @netlify/server dependency
alone — both KEEP via frameworks/netlify-server.json, whose requires
is the OR of the two signals so the dependency does not widen the
functions gate), the dead sibling helper (file + symbol SAFE — only
the index file is loaded by path), and the plain server control
(config REVIEW via a string mention, not KEEP). The batch-87
sharp proofs are the included files (glob, exact, per-function and
server shapes — all KEEP via frameworks/netlify-included.json),
the negated file (file + symbol SAFE — a `!` exclusion cancels its
own table's glob) and the plain included control (file + symbol
SAFE). The batch-88 sharp proofs are the entry-config live files
(data + ../shared, KEEP via the entry file's config.includedFiles,
patterns relative to the entry file), the dep-only seed file
(KEEP), the negated entry file and the replaced toml-only file
(file + symbol SAFE — a complete entry list replaces the toml
[server] list), and the plain entry-data control (file + symbol
SAFE — no signal, no registration). The batch-89 sharp proofs are
the fn-config live files (exported-config + Fetchable shapes, KEEP
via each function file's config.includedFiles, patterns relative
to the function file), the negated draft and the overridden
per-function toml file (file + symbol SAFE — a complete inline
list overrides that function's [functions."name"] table, while the
global [functions] list still ships with a config-less function),
and the plain with-config control (handler SAFE — no netlify.toml,
no registration). The web
analyzer has no config-directory handling, so it false-SAFEs all 9
gated files and reads the live server configs REVIEW (pinned in
test/web-batch15.test.js, not ported).

## Rules for changes

- English only in code, comments, log messages, and docs. No other language
  anywhere in the repo.
- CommonJS only (`"type": "commonjs"`). Do not convert the repo to ESM.
- Keep the SAFE false-positive rate at 0% on the fixtures: every live symbol
  in `fixtures/` must never be flagged SAFE, every planted dead item must be
  found at SAFE or REVIEW. `npm test` enforces this.
- `--fix` and `fix_safe` are SAFE-only, always. Never widen them to REVIEW
  without an explicit user request, and never silently. They are also
  git-backed: both refuse outside a git repository unless the caller
  explicitly opts out (`--force` / `allowNoGit: true`), because deletions
  there cannot be reviewed with git diff or undone. Serve-mode in-UI
  deletes follow the same rule (batch 76): the server refuses deletes
  on a non-git project (409) and the served page hides the Delete
  buttons, unless serve was started with `--force`.
- Java policy (batch 10, see README "Java scope"): a private
  constructor of an all-static utility class is KEEP — it is an
  instantiation guard, not dead code (deleting it exposes a public
  default constructor). A private enum constructor no constant
  invokes is KEEP (the constructor is the wrong deletion unit for
  an enum); one the constants do invoke is live and gets no finding.
  Private Java serialization callbacks (`readObject` / `writeObject`
  arity 1, `readObjectNoData` / `readResolve` / `writeReplace` arity
  0) are KEEP — the runtime invokes them by reflection. An unused
  local whose initializer calls a method or creates an object is
  REVIEW, never SAFE — the call may have side effects; a pure unused
  local (`int x = 1;`) stays SAFE. The same rule applies to private
  fields (batch 11): an unused private field whose initializer calls
  a method or creates an object is REVIEW, never SAFE — the call runs
  when the class loads / an instance is created, so deleting the
  declaration would remove the call; a pure unused field stays SAFE.
- The HTML map must stay single-file and offline: no CDN, no external scripts.
- Do not break existing CLI flags or exit codes (0 ok, 1 `--fail-on`
  triggered, 2 usage error / no such directory).
- Verify MCP changes with `node --test test/mcp.test.js` (spawns the real
  server over stdio, no network).
