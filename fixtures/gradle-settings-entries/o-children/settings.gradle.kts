include("app")
rootProject.children.forEach {
    it.buildFileName = "${it.name}.build.gradle.kts"
}
