fun includeProject(name: String) {
    include(name)
    project(":$name").buildFileName = "${name}.gradle.kts"
}

val names = listOf("app")
names.forEach { includeProject(it) }
