plugins {
    java
    application
}

application {
    mainClass.set("com.example.Main")
}

val seedScript = "automation/seed_db.py"

tasks.register<Exec>("genAssets") {
    commandLine("node", "automation/gen-assets.js")
}

tasks.register<Exec>("seedDb") {
    executable = "python3"
    args(seedScript)
}

tasks.register<Exec>("checkSub") {
    workingDir = file("automation/sub")
    commandLine("node", "check.js")
}

tasks.register<Exec>("echoOnly") {
    commandLine("echo", "automation/echo-only.js")
}

tasks.register<Exec>("disabledGen") {
    enabled = false
    commandLine("node", "automation/comment-only.js")
}

tasks.register<JavaExec>("runWorker") {
    mainClass.set("com.example.Worker")
}

tasks.jar {
    manifest {
        attributes("Main-Class" to "com.example.Main")
    }
}

sourceSets {
    main {
        java.srcDirs("src/main/java", "src-gen")
    }
    test {
        java.srcDirs("src/it/java")
    }
}
