plugins {
    kotlin("jvm") version "2.0.21"
    application
}

sourceSets {
    main {
        kotlin.srcDirs("../shared-src")
    }
}
