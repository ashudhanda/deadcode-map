plugins { kotlin("multiplatform") }
kotlin {
    jvm()
    sourceSets {
        val jvmTest by getting {
            kotlin.srcDirs("specs")
        }
    }
}
