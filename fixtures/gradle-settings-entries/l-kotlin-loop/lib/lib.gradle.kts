plugins {
    application
}

application {
    mainClass = "com.example.Boot"
}

tasks.register<Exec>("runScript") {
    commandLine("node", "automation/run.js")
}
