fun includeProject(name: String) {
    include(name)
    project(":$name").projectDir = file("modules/$name")
    project(":$name").buildFileName = "${name}.gradle.kts"
}

includeProject("app")
