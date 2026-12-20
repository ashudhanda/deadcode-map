plugins {
    application
}

val scriptPath = providers.gradleProperty("script.path").orElse("automation/default.js").get()
val barePath: String by project

application {
    mainClass.set(providers.gradleProperty("main.class").orElse("com.example.DefaultMain"))
}

tasks.register<Exec>("gen") {
    commandLine("node", scriptPath)
}

tasks.register<Exec>("genBare") {
    commandLine("node", barePath)
}
