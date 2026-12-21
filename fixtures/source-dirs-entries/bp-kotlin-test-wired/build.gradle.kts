plugins { kotlin("jvm") }
val checks by sourceSets.creating {
    kotlin.srcDirs("checks")
}
tasks.register<Test>("checksTest") {
    testClassesDirs = sourceSets["checks"].output.classesDirs
    classpath = sourceSets["checks"].runtimeClasspath
}
