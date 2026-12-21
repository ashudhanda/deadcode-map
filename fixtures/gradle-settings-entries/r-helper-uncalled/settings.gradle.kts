fun includeProject(name: String) {
    include(name)
    project(":$name").buildFileName = "${name}.gradle.kts"
}
