
project(":core") {
    application {
        mainClass.set("com.example.CoreMain")
    }
    tasks.register<Exec>("seed") {
        commandLine("node", "automation/seed.js")
    }
}
