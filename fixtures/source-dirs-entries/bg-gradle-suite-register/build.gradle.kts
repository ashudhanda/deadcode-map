plugins {
    java
}

testing {
    suites {
        val archUnit = register("archUnit", JvmTestSuite::class) {
        }
    }
}
