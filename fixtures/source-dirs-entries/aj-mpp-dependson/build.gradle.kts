plugins { kotlin("multiplatform") }
kotlin {
    jvm()
    sourceSets {
        val commonMain by getting
        val shared by creating {
            dependsOn(commonMain)
        }
        val nonJvmMain by creating {
            dependsOn(shared)
        }
        val jvmTest by getting {
            kotlin.srcDir("src/shared")
        }
    }
}
