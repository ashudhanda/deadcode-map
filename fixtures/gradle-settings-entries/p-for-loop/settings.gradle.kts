for (name in listOf("app")) {
    include(name)
    project(":$name").buildFileName = "$name.gradle.kts"
}
