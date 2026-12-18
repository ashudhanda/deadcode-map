plugins {
    kotlin("jvm") version "2.0.21"
    application
}

kotlin {
    compilerOptions {
        freeCompilerArgs.add("-Xfriend-paths=/elsewhere/out")
    }
}
