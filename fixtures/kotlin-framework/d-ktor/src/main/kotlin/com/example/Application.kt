
package com.example
import io.ktor.server.application.Application
import io.ktor.server.routing.routing
import io.ktor.server.routing.get
fun Application.module() {
    configureRouting()
    configurePlugins()
}
private fun Application.configureRouting() {
    routing {
        get("/") { homeHandler() }
        get("/about") { aboutHandler() }
    }
}
private fun Application.configurePlugins() { pluginHelper() }
private fun pluginHelper() {}
private fun homeHandler(): String = "home"
private fun aboutHandler(): String = "about"
private fun deadKtorHelper(): String = "dead"
