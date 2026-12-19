rootProject.name = "renamed"
include("lib", "app")
project(":lib").buildFileName = "lib.gradle.kts"
