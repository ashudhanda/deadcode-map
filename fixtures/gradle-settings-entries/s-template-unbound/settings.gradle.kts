listOf("app").forEach {
    include(it)
    project(":$it").buildFileName = "${it}-${flavor}.gradle.kts"
}
