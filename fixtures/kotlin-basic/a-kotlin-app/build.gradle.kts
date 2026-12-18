plugins {
    kotlin("jvm") version "2.0.21"
    application
}
application {
    mainClass.set("com.example.Launcher")
}
dependencies {
    implementation(kotlin("stdlib"))
}
