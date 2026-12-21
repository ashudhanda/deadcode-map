listOf("app", "lib").forEach {
    include(it)
    project(":$it").buildFileName = "$it.gradle.kts"
}
