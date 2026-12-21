rootProject.name = "probe-a"

run {
    fun includeProject(name: String, mavenized: Boolean = false) {
        include(name)
        project(rootDir.resolve(name)).buildFileName = "${name}.gradle.kts"
    }

    includeProject("app")
    includeProject("lib", mavenized = true)
}
