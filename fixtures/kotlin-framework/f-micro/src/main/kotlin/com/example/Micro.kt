
package com.example
import jakarta.inject.Singleton
import jakarta.enterprise.context.ApplicationScoped
import jakarta.ws.rs.GET
import jakarta.ws.rs.Path
@Singleton
class Greeter {
    fun greet(): String = greetHelper()
    private fun greetHelper(): String = "g"
    private fun deadSingletonHelper(): String = "dead"
}
@ApplicationScoped
class Counter {
    fun next(): Int = nextHelper()
    private fun nextHelper(): Int = 1
    private fun deadScopedHelper(): Int = 0
}
@Path("/hello")
class HelloResource {
    @GET fun hello(): String = helloHelper()
    private fun helloHelper(): String = "h"
    private fun deadResourceHelper(): String = "dead"
}
class PlainMicro {
    fun live(): String = liveHelper()
    private fun liveHelper(): String = "l"
    private fun plainMicroDead(): String = "dead"
}
