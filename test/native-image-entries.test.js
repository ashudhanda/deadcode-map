'use strict';

/**
 * GraalVM native-image reachability metadata registration.
 * The native-image builder searches META-INF/native-image
 * and any subdirectory below it (conventionally
 * <group.id>/<artifact.id>) for reflect-config.json and
 * proxy-config.json and includes every file it finds. A
 * reflect entry names a class plus the methods and fields
 * accessed reflectively — private members included — or
 * the allDeclared and allPublic flags covering whole member
 * sets; a proxy entry names the interfaces a JDK dynamic
 * proxy implements, as an object with an interfaces list
 * or, in the legacy form, as a bare array of interface
 * names. Nothing in code needs to reference a named class:
 * a DTO a framework deserializes reflectively in the
 * native binary is named only here. Both files register
 * each named class main-class-shaped (class finding
 * suppressed, non-private methods cascade roots, dead
 * private members the entry does not name still SAFE) and
 * the members a reflect entry names are framework-invoked,
 * never findings, their parameters part of the reflective
 * signature. The same shipped surfaces as the
 * spring.factories reader carry both files: effective
 * Maven/Gradle resource roots (targetPath landing on the
 * Maven side), module-root META-INF, no-build
 * src/main/resources, a war's WEB-INF/classes classpath,
 * and assembly descriptors shipping them under
 * META-INF/native-image.
 *
 * Controls: an unshipped copy (docs, test resources, a
 * replaced or excluded resource root, a targetPath landing
 * elsewhere) registers nothing; malformed JSON registers
 * nothing; a resource-config.json pattern or bundle base
 * name names classpath resources, not classes, while a
 * bundle entry's classNames name the ResourceBundle
 * subclasses the runtime loads by name; a condition only gates
 * when an entry applies and does not stop registration.
 *
 * Measured first on
 * hidden_files/native-image-measure-2026-12-25/
 * (9 packages): both files were completely unread,
 * shipped, docs and test-resources copies identical
 * (reflect 9 findings, proxy 4), the named class REVIEW
 * with no entry evidence, a named private method REVIEW
 * only through string mention, 0 false SAFE. The two
 * remaining legacy files register the same way: a
 * jni-config.json entry has the reflect-config shape
 * (native code looks the class and its named methods
 * and fields up by name), and a
 * serialization-config.json object registers each
 * types entry (plus its customTargetConstructorClass,
 * whose constructor deserialization calls) and each
 * proxies interface, while lambdaCapturingTypes name
 * where a serialized lambda is defined and register
 * nothing. Measured first on
 * hidden_files/jni-serialization-measure-2026-12-25/
 * (9 packages): both files completely unread, shipped
 * identical to docs (jni 9 findings, serialization 9),
 * 0 false SAFE. A shipped resource-config.json registers
 * each bundles entry's classNames the same way (the
 * locale bundle classes, e.g. Messages_en); its
 * resources patterns and the bundle base name register
 * nothing. Measured first on
 * hidden_files/resource-bundle-measure-2026-12-25/
 * (8 packages): shipped identical to docs and no-file
 * (9 findings), 0 false SAFE. The builder also picks up
 * native-image.properties anywhere below
 * META-INF/native-image and turns its Args property into
 * command-line options: -H:Class names the entry-point
 * class (its main method is framework-invoked),
 * --initialize-at-build-time / --initialize-at-run-time
 * and --link-at-build-time list packages and classes,
 * --trace-class-initialization lists class names, and
 * --features lists the feature implementation classes
 * the builder instantiates — those register the same
 * way. -H:IncludeResourceBundles names bundle base
 * names (not classes, the resource-config name rule),
 * -H:Name and ImageName name the output executable, and
 * JavaArgs goes to the builder JVM, so none of those
 * register; a package entry registers only an exact
 * class-name match (packages are not expanded), and a
 * repeated Args key keeps only its last value (Java
 * properties semantics). Measured first on
 * hidden_files/native-image-properties-measure-2026-12-26/
 * (9 packages): shipped identical to docs and no-file
 * (9 findings), 0 false SAFE. -H:Preserve (GraalVM 25,
 * keep whole packages/modules/classpath in the
 * executable) is command-line only and cannot be
 * embedded in native-image.properties, so it registers
 * from where the repo declares the command line: the
 * Maven native-maven-plugin's <buildArgs> and the
 * Gradle graalvmNative main/all binaries' buildArgs
 * (the test binary and the Maven test goal build a
 * test image; skipNativeBuild builds none). Selectors:
 * all, none (resets previous selections),
 * module=<module> (ALL-UNNAMED is the classpath),
 * package=<package> and package=<package>.* (the
 * package and its subpackages); path=<cp-entry> names
 * build output, not sources, and registers nothing.
 * Preserved classes register like a serialization types
 * entry. Measured first on
 * hidden_files/preserve-measure-2026-12-26/
 * (8 packages): Preserve unread on every surface,
 * 0 false SAFE. The main class itself is named on the
 * builder command line as a bare positional class
 * (native-image [options] class [imagename] [options]),
 * as -jar <jarfile> [imagename], or as --module / -m
 * <module>[/<mainclass>]. Those are command-line forms:
 * the properties Args property is documented as
 * command-line options (the in-properties main-class
 * form is -H:Class, what Spring AOT and Micronaut emit)
 * and module options are considered before the module
 * path is scanned, so a bare class or --module in Args
 * registers nothing. The Maven and Gradle native
 * plugins' buildArgs are the declared command line, so
 * there the bare and --module forms register the main
 * class (its main method framework-invoked), a second
 * bare token is the image name, -jar's jarfile and
 * image name register nothing, a module alone names no
 * class, and an option value (-cp and friends) is never
 * taken for the main class; -H:Class and the class-list
 * options register from buildArgs too. Measured first
 * on hidden_files/main-class-args-measure-2026-12-26/
 * (15 packages): every main-class form unread, shipped
 * identical to no-file, 0 false SAFE. Either surface
 * can name an @argument file instead of spelling the
 * options out: the file holds options in Java launcher
 * argument-file syntax (comments, quoted tokens), a
 * first-line value-continuations marker lets an option
 * ending in =... join the following values with
 * commas, and an @file in properties Args resolves
 * relative to the properties file's directory inside
 * the same classpath entry, keeping the properties
 * restrictions (a bare class, --module or -H:Preserve
 * there registers nothing), while the same file named
 * from buildArgs is command line and registers all
 * three. An escaping properties reference, a missing
 * or unreferenced file, another plugin's buildArgs and
 * a nested @file register nothing. Measured first on
 * hidden_files/native-image-argfile-measure-2026-12-26/
 * (12 packages): no @file shape registered, 0 false
 * SAFE. The builder also runs directly from a command
 * surface — a workflow run step, Makefile recipe, GitLab
 * script, Dockerfile RUN, package.json script or
 * justfile recipe spelling out `native-image -cp
 * target/classes com.example.Main` — and that bare
 * command line registers through the same argument
 * readers: bare/--module main class, -H:Class, the
 * class-list options, --features, -H:Preserve (none
 * resets earlier selections) and @argument files
 * relative to the working directory, classes resolved
 * under that directory first so a cd into a module
 * names its class, not a sibling's. The token must sit
 * in command position (a $GRAALVM_HOME/bin/native-image
 * path counts by basename; an echo segment, a docker
 * run argument and --version register nothing), a shell
 * variable is never taken for a class name, and a plain
 * shell script file is not a command surface. Measured
 * first on
 * hidden_files/native-image-command-measure-2026-12-26/
 * (14 packages): every shape graded exactly like the
 * no-file control, 0 false SAFE. The web
 * analyzer registers none of the files (pinned in
 * test/web-batch15.test.js, not ported — web work is
 * deprioritized, 1 Dec 2026).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { scan } = require('../src/index');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixtures', 'native-image-entries');

const DTO_LIB = 'com/example/MyDto.java';
// Named by a shipped reflect-config.json: the class finding
// is suppressed, the named setName/secret/field are
// framework-invoked, getName and the unused public method
// grade REVIEW, Helper is live through the cascade and
// only the two dead private methods are SAFE.
const REFLECT_REGISTERED = { total: 4, grades: { REVIEW: 2, SAFE: 2 }, registered: true, libFile: DTO_LIB, reason: /reflect-config\.json/ };
// No shipped registration and no build file: the class,
// its methods and Helper grade REVIEW, the private
// methods SAFE.
const REFLECT_UNREGISTERED = {
  total: 9, grades: { REVIEW: 6, SAFE: 3 }, registered: false, libFile: DTO_LIB,
};
// A Maven/Gradle module whose build ships nothing from
// the file's location: the string mention keeps the named
// private method at REVIEW, but nothing registers.
const REFLECT_UNSHIPPED_BUILD = {
  total: 7, grades: { REVIEW: 5, SAFE: 2 }, registered: false, libFile: DTO_LIB,
};
// An unshipped copy with no build file grades like the
// docs shape: string mention only.
const REFLECT_UNSHIPPED = {
  total: 9, grades: { REVIEW: 7, SAFE: 2 }, registered: false, libFile: DTO_LIB,
};
const PROXY_LIB = 'com/example/MyService.java';
const PROXY_REGISTERED = { total: 3, grades: { REVIEW: 2, SAFE: 1 }, registered: true, libFile: PROXY_LIB, reason: /proxy-config\.json/ };
const PROXY_UNREGISTERED = {
  total: 4, grades: { REVIEW: 3, SAFE: 1 }, registered: false, libFile: PROXY_LIB,
};
const PACKAGES = {
  'a-reflect-no-file': { ...REFLECT_UNREGISTERED },
  'b-reflect-no-build': { ...REFLECT_REGISTERED },
  'c-reflect-maven': { ...REFLECT_REGISTERED },
  'd-reflect-maven-replaced-root': { ...REFLECT_UNSHIPPED_BUILD },
  'e-reflect-maven-custom-root': { ...REFLECT_REGISTERED },
  'f-reflect-maven-targetpath': { ...REFLECT_REGISTERED },
  'g-reflect-maven-targetpath-off': { ...REFLECT_UNSHIPPED_BUILD },
  'h-reflect-maven-excluded': { ...REFLECT_UNSHIPPED_BUILD },
  'i-reflect-gradle': { ...REFLECT_REGISTERED },
  'j-reflect-gradle-replaced-root': { ...REFLECT_UNSHIPPED_BUILD },
  'k-reflect-gradle-custom-root': { ...REFLECT_REGISTERED },
  'l-reflect-module-root': { ...REFLECT_REGISTERED },
  'm-reflect-docs': { ...REFLECT_UNSHIPPED },
  'n-reflect-test-resources': { ...REFLECT_UNSHIPPED },
  'o-reflect-assembly-file': { ...REFLECT_REGISTERED },
  'p-reflect-assembly-fileset': { ...REFLECT_REGISTERED },
  'q-reflect-war-webinf-classes': { ...REFLECT_REGISTERED },
  // A nested class named with '$' resolves to the outer
  // file; the outer class's own members still grade.
  'r-reflect-nested': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: 'com/example/Outer.java', reason: /reflect-config\.json/,
  },
  's-reflect-kotlin': { ...REFLECT_REGISTERED, libFile: 'com/example/MyDto.kt' },
  // Only the module shipping the file registers; the
  // sibling's same-named class stays unregistered.
  't-reflect-sibling-modules': {
    total: 15, grades: { REVIEW: 11, SAFE: 4 },
    registered: true, libFile: 'one/src/main/java/com/example/MyDto.java',
    siblingUnregistered: 'two/src/main/java/com/example/MyDto.java',
    reason: /reflect-config\.json/,
  },
  // allDeclaredMethods/Fields cover the whole member set:
  // every MyDto member is framework-invoked and only
  // Helper's dead private method remains.
  'u-reflect-all-declared': {
    total: 1, grades: { SAFE: 1 },
    registered: true, libFile: DTO_LIB, reason: /reflect-config\.json/,
  },
  // A typeReachable condition gates when the entry
  // applies; it does not stop registration.
  'v-reflect-condition': { ...REFLECT_REGISTERED },
  // Malformed JSON registers nothing.
  'w-reflect-malformed': { ...REFLECT_UNSHIPPED },
  // A resource-config.json pattern names classpath
  // resources, not classes.
  'x-resource-only': { ...REFLECT_UNREGISTERED },
  'y-proxy-object': { ...PROXY_REGISTERED },
  // The legacy bare-array proxy form registers the same.
  'z-proxy-array-legacy': { ...PROXY_REGISTERED },
  'aa-proxy-no-file': { ...PROXY_UNREGISTERED },
  'ab-proxy-docs': { ...PROXY_UNREGISTERED },
  'ac-proxy-maven': { ...PROXY_REGISTERED },
  // A config directly under META-INF/native-image, with
  // no group/artifact subdirectory, registers the same.
  'ad-reflect-direct-root': { ...REFLECT_REGISTERED },
  // The unified reachability-metadata.json (the format
  // current GraalVM writes; the per-feature files above
  // are deprecated since JDK 23) registers the same way:
  // reflection entries name a type plus its reflective
  // members, a proxy type object names the interfaces,
  // and foreign.directUpcalls names a method native code
  // calls. Measured first on
  // hidden_files/reachability-metadata-measure-2026-12-25/
  // (10 packages): the shipped file graded exactly like
  // the docs copy, 0 false SAFE.
  'ae-reachability-no-build': { ...REFLECT_REGISTERED, reason: /reachability-metadata\.json/ },
  'af-reachability-maven': { ...REFLECT_REGISTERED, reason: /reachability-metadata\.json/ },
  'ag-reachability-docs': { ...REFLECT_UNSHIPPED },
  'ah-reachability-test-resources': { ...REFLECT_UNSHIPPED },
  'ai-reachability-direct-root': { ...REFLECT_REGISTERED, reason: /reachability-metadata\.json/ },
  'aj-reachability-nested': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: 'com/example/Outer.java', reason: /reachability-metadata\.json/,
  },
  'ak-reachability-kotlin': { ...REFLECT_REGISTERED, libFile: 'com/example/MyDto.kt', reason: /reachability-metadata\.json/ },
  'al-reachability-proxy': { ...PROXY_REGISTERED, reason: /reachability-metadata\.json/ },
  // jniAccessible / serializable / unsafeAllocated are
  // flags on a reflection entry; the type registers
  // either way.
  'am-reachability-jni-serializable': { ...REFLECT_REGISTERED, reason: /reachability-metadata\.json/ },
  'an-reachability-all-declared': {
    total: 1, grades: { SAFE: 1 },
    registered: true, libFile: DTO_LIB, reason: /reachability-metadata\.json/,
  },
  // A condition.typeReached gate does not stop
  // registration, and the condition type itself is not
  // an entry.
  'ao-reachability-condition': { ...REFLECT_REGISTERED, reason: /reachability-metadata\.json/ },
  // resources entries name classpath resources and bundle
  // base names, not classes.
  'ap-reachability-resources-only': { ...REFLECT_UNREGISTERED },
  // A lambda type object names where a lambda is defined,
  // not a reflectively loaded entry.
  'aq-reachability-lambda': { ...REFLECT_UNREGISTERED },
  // Top-level jni / serialization arrays are absent from
  // the schema (additionalProperties: false); JNI and
  // serialization are flags on a reflection entry.
  'ar-reachability-toplevel-jni': { ...REFLECT_UNSHIPPED },
  'as-reachability-malformed': { ...REFLECT_UNREGISTERED },
  // foreign.directUpcalls: native code calls the named
  // method, so the class registers and the method is
  // framework-invoked; unnamed public methods still
  // grade REVIEW and dead privates stay SAFE.
  'at-reachability-foreign-upcall': {
    total: 5, grades: { REVIEW: 3, SAFE: 2 },
    registered: true, libFile: DTO_LIB, reason: /reachability-metadata\.json/,
  },
  'au-reachability-assembly-file': { ...REFLECT_REGISTERED, reason: /reachability-metadata\.json/ },
  'av-reachability-war': { ...REFLECT_REGISTERED, reason: /reachability-metadata\.json/ },
  'aw-reachability-sibling-modules': {
    total: 15, grades: { REVIEW: 11, SAFE: 4 },
    registered: true, libFile: 'one/src/main/java/com/example/MyDto.java',
    siblingUnregistered: 'two/src/main/java/com/example/MyDto.java',
    reason: /reachability-metadata\.json/,
  },
  'ax-reachability-gradle': { ...REFLECT_REGISTERED, reason: /reachability-metadata\.json/ },
  'ay-reachability-maven-replaced-root': { ...REFLECT_UNSHIPPED_BUILD },
  // The legacy jni-config.json has the reflect-config
  // shape: native code looks the named class and its
  // methods and fields up by name.
  'az-jni-no-build': { ...REFLECT_REGISTERED, reason: /jni-config\.json/ },
  'ba-jni-docs': { ...REFLECT_UNSHIPPED },
  'bb-jni-maven': { ...REFLECT_REGISTERED, reason: /jni-config\.json/ },
  'bc-jni-gradle': { ...REFLECT_REGISTERED, reason: /jni-config\.json/ },
  'bd-jni-assembly-file': { ...REFLECT_REGISTERED, reason: /jni-config\.json/ },
  'be-jni-war': { ...REFLECT_REGISTERED, reason: /jni-config\.json/ },
  'bf-jni-nested': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: 'com/example/Outer.java', reason: /jni-config\.json/,
  },
  'bg-jni-kotlin': { ...REFLECT_REGISTERED, libFile: 'com/example/MyDto.kt', reason: /jni-config\.json/ },
  'bh-jni-all-declared': {
    total: 1, grades: { SAFE: 1 },
    registered: true, libFile: DTO_LIB, reason: /jni-config\.json/,
  },
  // A typeReachable condition gates when the entry
  // applies; it does not stop registration.
  'bi-jni-condition': { ...REFLECT_REGISTERED, reason: /jni-config\.json/ },
  'bj-jni-malformed': { ...REFLECT_UNSHIPPED },
  'bk-jni-maven-replaced-root': { ...REFLECT_UNSHIPPED_BUILD },
  'bl-jni-sibling-modules': {
    total: 15, grades: { REVIEW: 11, SAFE: 4 },
    registered: true, libFile: 'one/src/main/java/com/example/MyDto.java',
    siblingUnregistered: 'two/src/main/java/com/example/MyDto.java',
    reason: /jni-config\.json/,
  },
  // A serialization types entry names no members: the
  // class registers, its public methods grade REVIEW,
  // and the unnamed private members stay SAFE.
  'bm-serialization-no-build': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /serialization-config\.json/,
  },
  'bn-serialization-maven': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /serialization-config\.json/,
  },
  // An unshipped serialization copy names no members, so
  // it grades exactly like the no-file control.
  'bo-serialization-docs': { ...REFLECT_UNREGISTERED },
  'bp-serialization-test-resources': { ...REFLECT_UNREGISTERED },
  // customTargetConstructorClass names the class whose
  // constructor deserialization calls; it registers too.
  'bq-serialization-custom-ctor': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: 'com/example/Helper.java', reason: /serialization-config\.json/,
  },
  // lambdaCapturingTypes name where a serialized lambda
  // is defined, not a loaded entry.
  'br-serialization-lambda-capturing': { ...REFLECT_UNREGISTERED },
  // A serializable dynamic proxy registers its
  // interfaces like proxy-config.json.
  'bs-serialization-proxies': { ...PROXY_REGISTERED, reason: /serialization-config\.json/ },
  'bt-serialization-nested': {
    total: 7, grades: { REVIEW: 3, SAFE: 4 },
    registered: true, libFile: 'com/example/Outer.java', reason: /serialization-config\.json/,
  },
  'bu-serialization-malformed': { ...REFLECT_UNREGISTERED },
  'bv-serialization-direct-root': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /serialization-config\.json/,
  },
  // A bundles entry's classNames name the ResourceBundle
  // subclasses the runtime loads by name (the locale
  // classes of a bundle); no members are named, so the
  // class registers like a serialization types entry.
  'bw-resource-no-build': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /resource-config\.json/,
  },
  'bx-resource-docs': { ...REFLECT_UNREGISTERED },
  'by-resource-maven': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /resource-config\.json/,
  },
  'bz-resource-gradle': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /resource-config\.json/,
  },
  'ca-resource-assembly-file': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /resource-config\.json/,
  },
  'cb-resource-assembly-fileset': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /resource-config\.json/,
  },
  'cc-resource-war': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /resource-config\.json/,
  },
  'cd-resource-nested': {
    total: 7, grades: { REVIEW: 3, SAFE: 4 },
    registered: true, libFile: 'com/example/Outer.java', reason: /resource-config\.json/,
  },
  'ce-resource-kotlin': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: 'com/example/MyDto.kt', reason: /resource-config\.json/,
  },
  // The bundle base name (with locales) is a lookup key,
  // not a class registration.
  'cf-resource-name-only': { ...REFLECT_UNREGISTERED },
  // Only classNames register: a base name that happens to
  // match a class registers nothing for that class.
  'cg-resource-name-is-not-class': {
    total: 8, grades: { REVIEW: 5, SAFE: 3 },
    registered: true, libFile: 'com/example/Helper.java', reason: /resource-config\.json/,
  },
  // A typeReachable condition gates when the entry
  // applies; it does not stop registration.
  'ch-resource-condition': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /resource-config\.json/,
  },
  'ci-resource-malformed': { ...REFLECT_UNREGISTERED },
  'cj-resource-test-resources': { ...REFLECT_UNREGISTERED },
  'ck-resource-maven-replaced-root': {
    total: 7, grades: { REVIEW: 4, SAFE: 3 },
    registered: false, libFile: DTO_LIB,
  },
  'cl-resource-sibling-modules': {
    total: 17, grades: { REVIEW: 11, SAFE: 6 },
    registered: true, libFile: 'one/src/main/java/com/example/MyDto.java',
    siblingUnregistered: 'two/src/main/java/com/example/MyDto.java',
    reason: /resource-config\.json/,
  },
  'cm-resource-direct-root': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /resource-config\.json/,
  },
  'cn-resource-module-root': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /resource-config\.json/,
  },
  // Every classNames entry registers.
  'co-resource-multiple-classnames': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /resource-config\.json/,
  },
  // A shipped native-image.properties is picked up by
  // the builder automatically; its Args options that
  // name classes register them like a serialization
  // types entry (no members named, public methods
  // REVIEW, unnamed privates SAFE).
  'cp-properties-init-build-time': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  'cq-properties-init-run-time': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  'cr-properties-link-at-build-time': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  'cs-properties-trace-class-init': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  'ct-properties-features': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  // -H:Class names the entry-point class: main is
  // framework-invoked and getName is live through it, so
  // only setName and unusedPublic grade REVIEW.
  'cu-properties-h-class': {
    total: 5, grades: { REVIEW: 2, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  'cv-properties-docs': { ...REFLECT_UNREGISTERED },
  'cw-properties-test-resources': { ...REFLECT_UNREGISTERED },
  'cx-properties-maven': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  'cy-properties-gradle': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  'cz-properties-assembly-file': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  'da-properties-assembly-fileset': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  'db-properties-war': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  'dc-properties-nested': {
    total: 7, grades: { REVIEW: 3, SAFE: 4 },
    registered: true, libFile: 'com/example/Outer.java', reason: /native-image\.properties/,
  },
  'dd-properties-kotlin': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: 'com/example/MyDto.kt', reason: /native-image\.properties/,
  },
  'de-properties-sibling-modules': {
    total: 17, grades: { REVIEW: 11, SAFE: 6 },
    registered: true, libFile: 'one/src/main/java/com/example/MyDto.java',
    siblingUnregistered: 'two/src/main/java/com/example/MyDto.java',
    reason: /native-image\.properties/,
  },
  'df-properties-direct-root': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  'dg-properties-module-root': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  // -H:IncludeResourceBundles names bundle base names
  // and -H:IncludeResources resource patterns, not
  // classes.
  'dh-properties-include-bundles': { ...REFLECT_UNREGISTERED },
  // A package entry registers only an exact class-name
  // match; packages are not expanded.
  'di-properties-package-only': { ...REFLECT_UNREGISTERED },
  // ImageName and -H:Name name the output executable,
  // not a class.
  'dj-properties-imagename': { ...REFLECT_UNREGISTERED },
  // A repeated Args key keeps only its last value (Java
  // properties semantics).
  'dk-properties-duplicate-args': { ...REFLECT_UNREGISTERED },
  // Backslash continuations join the Args value, and
  // every class in a comma list registers.
  'dl-properties-continuation': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  'dm-properties-maven-replaced-root': {
    total: 7, grades: { REVIEW: 4, SAFE: 3 },
    registered: false, libFile: DTO_LIB,
  },
  // JavaArgs goes to the builder JVM, not the image.
  'dn-properties-javaargs': { ...REFLECT_UNREGISTERED },
  // -H:Preserve (GraalVM 25) keeps whole packages,
  // modules or the classpath in the executable, but it
  // is command-line only and cannot be embedded in
  // native-image.properties, so a Preserve token in
  // Args registers nothing.
  'do-properties-preserve': { ...REFLECT_UNREGISTERED },
  // The preserve reader reads the declared command
  // line instead: the Maven native plugin's buildArgs.
  // package=com.example keeps MyDto and Helper (the
  // subpackage's SubDto still grades unregistered);
  // the .* form keeps the subpackage too. Preserved
  // classes register like a serialization types entry:
  // public methods REVIEW, dead privates SAFE.
  'dp-maven-preserve-package': {
    total: 9, grades: { REVIEW: 5, SAFE: 4 },
    registered: true, libFile: DTO_LIB, reason: /-H:Preserve in pom\.xml/,
  },
  'dq-maven-preserve-wildcard': {
    total: 8, grades: { REVIEW: 4, SAFE: 4 },
    registered: true, libFile: DTO_LIB, reason: /-H:Preserve in pom\.xml/,
  },
  'dr-gradle-preserve-package': {
    total: 9, grades: { REVIEW: 5, SAFE: 4 },
    registered: true, libFile: DTO_LIB, reason: /-H:Preserve in build\.gradle/,
  },
  'ds-maven-preserve-all': {
    total: 8, grades: { REVIEW: 4, SAFE: 4 },
    registered: true, libFile: DTO_LIB, reason: /-H:Preserve in pom\.xml/,
  },
  // -H:Preserve=none disables every previous selection;
  // a build file's presence alone seeds the Helper
  // cascade, so the controls grade 10, not 12.
  'dt-maven-preserve-none': {
    total: 10, grades: { REVIEW: 6, SAFE: 4 },
    registered: false, libFile: DTO_LIB,
  },
  // Only the GraalVM native plugin's buildArgs reach
  // the builder; another plugin's buildArgs do not.
  'du-maven-other-plugin-preserve': {
    total: 10, grades: { REVIEW: 6, SAFE: 4 },
    registered: false, libFile: DTO_LIB,
  },
  // The Gradle test binary builds a test image.
  'dv-gradle-preserve-test-binary': {
    total: 10, grades: { REVIEW: 6, SAFE: 4 },
    registered: false, libFile: DTO_LIB,
  },
  // module=<name> keeps the classes under the
  // module-info.java declaring that module.
  'dw-maven-preserve-module': {
    total: 8, grades: { REVIEW: 4, SAFE: 4 },
    registered: true, libFile: DTO_LIB, reason: /-H:Preserve in pom\.xml/,
  },
  'dx-gradle-kts-preserve-wildcard': {
    total: 8, grades: { REVIEW: 4, SAFE: 4 },
    registered: true, libFile: DTO_LIB, reason: /-H:Preserve in build\.gradle/,
  },
  // The <arg> child form and ${property} substitution.
  'dy-maven-preserve-arg-property': {
    total: 9, grades: { REVIEW: 5, SAFE: 4 },
    registered: true, libFile: DTO_LIB, reason: /-H:Preserve in pom\.xml/,
  },
  // Preserve in Args beside a real Args registration:
  // only the initialize list registers.
  'dz-properties-preserve-with-init': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  'ea-maven-skip-native-build': {
    total: 10, grades: { REVIEW: 6, SAFE: 4 },
    registered: false, libFile: DTO_LIB,
  },
  // The Maven test goal builds a test image.
  'eb-maven-preserve-test-goal': {
    total: 10, grades: { REVIEW: 6, SAFE: 4 },
    registered: false, libFile: DTO_LIB,
  },
  'ec-gradle-preserve-all-binaries': {
    total: 8, grades: { REVIEW: 4, SAFE: 4 },
    registered: true, libFile: DTO_LIB, reason: /-H:Preserve in build\.gradle/,
  },
  // path=<cp-entry> names build output or a dependency
  // jar, not checked-in sources.
  'ed-maven-preserve-path': {
    total: 10, grades: { REVIEW: 6, SAFE: 4 },
    registered: false, libFile: DTO_LIB,
  },
  // A bare class or --module in properties Args is not
  // a command-line option and registers nothing; the
  // documented in-properties form is -H:Class. A real
  // Args option beside the bare token still registers.
  'ee-properties-bare-main': { ...REFLECT_UNREGISTERED },
  'ef-properties-module-main': { ...REFLECT_UNREGISTERED },
  'eg-properties-m-short-main': { ...REFLECT_UNREGISTERED },
  'eh-properties-bare-with-init': {
    total: 8, grades: { REVIEW: 5, SAFE: 3 },
    registered: false, libFile: DTO_LIB,
  },
  // buildArgs is the declared builder command line: a
  // bare positional class, or the class part of
  // --module / -m, is the main class. A module alone, a
  // -jar image name, a second positional (the image
  // name) and a -cp value name no main class.
  'ei-maven-buildarg-bare': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-maven-plugin <buildArgs>/,
  },
  'ej-maven-buildarg-bare-with-options': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-maven-plugin <buildArgs>/,
  },
  'ek-maven-buildarg-module-eq': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-maven-plugin <buildArgs>/,
  },
  'el-maven-buildarg-module-space': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-maven-plugin <buildArgs>/,
  },
  'em-maven-buildarg-m-short': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-maven-plugin <buildArgs>/,
  },
  'en-maven-buildarg-module-no-class': {
    total: 7, grades: { REVIEW: 4, SAFE: 3 },
    registered: false, libFile: DTO_LIB,
  },
  'eo-maven-buildarg-jar-imagename': {
    total: 7, grades: { REVIEW: 4, SAFE: 3 },
    registered: false, libFile: DTO_LIB,
  },
  'ep-maven-buildarg-second-positional': {
    total: 8, grades: { REVIEW: 5, SAFE: 3 },
    registered: false, libFile: DTO_LIB,
  },
  'eq-maven-buildarg-cp-value': {
    total: 7, grades: { REVIEW: 4, SAFE: 3 },
    registered: false, libFile: DTO_LIB,
  },
  'er-maven-buildarg-cp-then-bare': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-maven-plugin <buildArgs>/,
  },
  // -H:Class and the class-list options register from
  // buildArgs the same way they register from Args.
  'es-maven-buildarg-h-class': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-maven-plugin <buildArgs>/,
  },
  'et-maven-buildarg-init-list': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-maven-plugin <buildArgs>/,
  },
  'eu-maven-other-plugin-bare': {
    total: 7, grades: { REVIEW: 4, SAFE: 3 },
    registered: false, libFile: DTO_LIB,
  },
  'ev-gradle-buildarg-bare': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /graalvmNative buildArgs/,
  },
  'ew-gradle-buildarg-module': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /graalvmNative buildArgs/,
  },
  'ex-gradle-buildarg-features': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /graalvmNative buildArgs/,
  },
  'ey-gradle-test-binary-bare': {
    total: 7, grades: { REVIEW: 4, SAFE: 3 },
    registered: false, libFile: DTO_LIB,
  },
  'ez-maven-buildarg-nested': {
    total: 7, grades: { REVIEW: 3, SAFE: 4 },
    registered: true, libFile: 'com/example/Outer.java', reason: /native-maven-plugin <buildArgs>/,
  },
  'fa-maven-buildarg-kotlin': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: 'com/example/MyDto.kt', reason: /native-maven-plugin <buildArgs>/,
  },  // An @argument file named from buildArgs expands in
  // place, relative to the module/project directory:
  // the class-list options, a bare or --module main
  // class, -H:Class and --features register like the
  // direct buildArgs forms, and -H:Preserve registers
  // like the direct selector (the subpackage still
  // grades unregistered). The value-continuations
  // marker joins an option ending in =... with the
  // following values; comments and quoted tokens read
  // as Java launcher argument files spell them.
  'fb-maven-argfile-init': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-maven-plugin <buildArgs>/,
  },
  'fc-gradle-argfile-init': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /graalvmNative buildArgs/,
  },
  'fd-maven-argfile-bare-main': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-maven-plugin <buildArgs>/,
  },
  'fe-maven-argfile-module': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-maven-plugin <buildArgs>/,
  },
  'ff-maven-argfile-preserve': {
    total: 9, grades: { REVIEW: 5, SAFE: 4 },
    registered: true, libFile: DTO_LIB, reason: /-H:Preserve in pom\.xml/,
  },
  'fg-maven-argfile-preserve-continuation': {
    total: 9, grades: { REVIEW: 5, SAFE: 4 },
    registered: true, libFile: DTO_LIB, reason: /-H:Preserve in pom\.xml/,
  },
  'fh-maven-argfile-quoted-comment': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-maven-plugin <buildArgs>/,
  },
  // An @file in properties Args resolves relative to
  // the properties file's shipped directory (a parent
  // directory inside the classpath entry included) on
  // every shipped surface.
  'fi-properties-argfile-init': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  'fj-properties-argfile-parent': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  // A reference escaping the classpath entry is
  // rejected by the builder and registers nothing;
  // expanded options keep the properties restrictions,
  // so -H:Preserve and a bare class there register
  // nothing either.
  'fk-properties-argfile-escape': { ...REFLECT_UNREGISTERED },
  'fl-properties-argfile-preserve': { ...REFLECT_UNREGISTERED },
  'fm-properties-argfile-bare-main': { ...REFLECT_UNREGISTERED },
  // Only a buildArgs/Args reference makes an .args
  // file part of the command line; another plugin's
  // buildArgs, a missing file and a nested @file
  // (recursion is not opened) register nothing.
  'fn-argfile-unreferenced': { ...REFLECT_UNREGISTERED },
  'fo-maven-other-plugin-argfile': {
    total: 7, grades: { REVIEW: 4, SAFE: 3 },
    registered: false, libFile: DTO_LIB,
  },
  'fp-maven-argfile-missing': {
    total: 7, grades: { REVIEW: 4, SAFE: 3 },
    registered: false, libFile: DTO_LIB,
  },
  'fq-maven-argfile-nested': {
    total: 7, grades: { REVIEW: 4, SAFE: 3 },
    registered: false, libFile: DTO_LIB,
  },
  'fr-maven-argfile-subdir': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-maven-plugin <buildArgs>/,
  },
  'fs-gradle-argfile-preserve': {
    total: 9, grades: { REVIEW: 5, SAFE: 4 },
    registered: true, libFile: DTO_LIB, reason: /-H:Preserve in build\.gradle/,
  },
  'ft-properties-argfile-maven': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  'fu-properties-argfile-gradle': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  'fv-properties-argfile-war': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  'fw-properties-argfile-assembly-fileset': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image\.properties/,
  },
  'fx-maven-argfile-kotlin': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: 'com/example/MyDto.kt', reason: /native-maven-plugin <buildArgs>/,
  },
  'fy-maven-argfile-h-class': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-maven-plugin <buildArgs>/,
  },
  'fz-maven-argfile-init-continuation': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-maven-plugin <buildArgs>/,
  },
  // Expansion is in place: a -H:Preserve=none inside
  // the file resets the selection before it.
  'ga-maven-argfile-preserve-none': {
    total: 10, grades: { REVIEW: 6, SAFE: 4 },
    registered: false, libFile: DTO_LIB,
  },
  'gb-maven-argfile-features': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-maven-plugin <buildArgs>/,
  },
  // A bare native-image command line on a command
  // surface the shell readers already scan (workflow run
  // step, Makefile recipe, GitLab script, Dockerfile
  // RUN, package.json script, justfile recipe) is the
  // builder's own command line: a bare or --module main
  // class, -H:Class, the class-list options, --features
  // and -H:Preserve register like the buildArgs forms,
  // and an @argument file expands relative to the
  // command's working directory. Measured first on
  // hidden_files/native-image-command-measure-2026-12-26/
  // (14 packages): every shape graded exactly like the
  // no-file control (9 findings, no entry), 0 false SAFE.
  'gc-workflow-bare': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image command line/,
  },
  'gd-workflow-preserve': {
    total: 9, grades: { REVIEW: 5, SAFE: 4 },
    registered: true, libFile: DTO_LIB, reason: /-H:Preserve on native-image command line/,
  },
  'ge-makefile-argfile': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image command line/,
  },
  'gf-workflow-module': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image command line/,
  },
  'gg-workflow-init-hclass': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image command line/,
  },
  'gh-dockerfile-bare': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image command line/,
  },
  'gi-package-json-bare': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image command line/,
  },
  // A $GRAALVM_HOME/bin/native-image path counts by
  // basename.
  'gj-workflow-env-path': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image command line/,
  },
  // A step that cd's into a module names that module's
  // class; the sibling's same-named class stays
  // unregistered.
  'gk-workflow-cd-module': {
    total: 17, grades: { REVIEW: 11, SAFE: 6 },
    registered: true, libFile: 'one/src/main/java/com/example/MyDto.java',
    siblingUnregistered: 'two/src/main/java/com/example/MyDto.java',
    reason: /native-image command line/,
  },
  'gl-gitlab-bare': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image command line/,
  },
  'gm-workflow-kotlin': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: 'com/example/MyDto.kt', reason: /native-image command line/,
  },
  'gn-workflow-nested': {
    total: 7, grades: { REVIEW: 3, SAFE: 4 },
    registered: true, libFile: 'com/example/Outer.java', reason: /native-image command line/,
  },
  'go-workflow-features': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image command line/,
  },
  // -H:Preserve=none resets the earlier selection, on
  // the bare command line too.
  'gp-workflow-preserve-none': {
    total: 12, grades: { REVIEW: 8, SAFE: 4 },
    registered: false, libFile: DTO_LIB,
  },
  // -jar's manifest names the class; the image-name
  // positional registers nothing.
  'gq-workflow-jar': { ...REFLECT_UNREGISTERED },
  // An echo segment only prints the command.
  'gr-workflow-echo': { ...REFLECT_UNREGISTERED },
  // The second positional is the image name, not a
  // class: Helper registers, MyDto does not.
  'gs-workflow-second-positional': {
    total: 8, grades: { REVIEW: 5, SAFE: 3 },
    registered: true, libFile: 'com/example/Helper.java', reason: /native-image command line/,
  },
  // A shell variable names a value this checkout cannot
  // see; it is never taken for a class name.
  'gt-workflow-variable': { ...REFLECT_UNREGISTERED },
  // native-image as another command's argument (a
  // docker run image command) is not in command
  // position and registers nothing.
  'gu-workflow-docker-run': { ...REFLECT_UNREGISTERED },
  // An unreferenced shell script file registers nothing;
  // a script a command surface names is followed (see
  // test/shell-script-entries.test.js), but nothing names
  // this one.
  'gv-shell-script': { ...REFLECT_UNREGISTERED },
  // --version builds no image.
  'gw-workflow-version': { ...REFLECT_UNREGISTERED },
  // An @argument file on the bare command line expands
  // in place, value-continuations included.
  'gx-workflow-argfile-preserve': {
    total: 9, grades: { REVIEW: 5, SAFE: 4 },
    registered: true, libFile: DTO_LIB, reason: /-H:Preserve on native-image command line/,
  },
  // A -cp value that looks like a class name is a
  // classpath entry, never the main class.
  'gy-workflow-cp-value': { ...REFLECT_UNREGISTERED },
  'gz-justfile-bare': {
    total: 6, grades: { REVIEW: 3, SAFE: 3 },
    registered: true, libFile: DTO_LIB, reason: /native-image command line/,
  },
};

for (const [pkg, spec] of Object.entries(PACKAGES)) {
  test(`native-image-entries ${pkg}: shipped native-image config registers the named class`, () => {
    const dir = path.join(FIXTURE, pkg);
    const result = scan(dir, { javaSafe: true, kotlinSafe: true });
    assert.equal(result.findings.length, spec.total, `${pkg} total`);
    const grades = {};
    for (const f of result.findings) grades[f.grade] = (grades[f.grade] || 0) + 1;
    assert.deepEqual(grades, spec.grades, `${pkg} grades`);
    const libEntry = [...result.discovery.entries.entries()]
      .find(([f]) => f.endsWith(spec.libFile));
    assert.equal(Boolean(libEntry), spec.registered,
      `${pkg}: named class ${spec.registered ? 'registers' : 'registers nothing'}`);
    if (spec.registered) {
      assert.match(libEntry[1], spec.reason,
        `${pkg}: entry reason names the config file`);
    }
    if (spec.siblingUnregistered) {
      const sibling = [...result.discovery.entries.keys()]
        .find((f) => f.endsWith(spec.siblingUnregistered));
      assert.equal(sibling, undefined,
        `${pkg}: the sibling module's class registers nothing`);
    }
  });
}
