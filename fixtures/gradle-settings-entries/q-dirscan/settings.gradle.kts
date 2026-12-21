file("apps").listFiles().filter { it.isDirectory }.forEach {
    include(it.name)
    project(":${it.name}").projectDir = it
    project(":${it.name}").buildFileName = "${it.name}.gradle.kts"
}
