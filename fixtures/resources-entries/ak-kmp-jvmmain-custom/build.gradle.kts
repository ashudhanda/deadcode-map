plugins {
    kotlin("multiplatform")
}

kotlin {
    jvm()
    sourceSets {
        jvmMain {
            resources.srcDir("jconf")
        }
    }
}
