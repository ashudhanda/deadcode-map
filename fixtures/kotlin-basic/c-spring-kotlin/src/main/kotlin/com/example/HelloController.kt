package com.example

import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RestController

@RestController
class HelloController(private val service: GreeterService) {
    private val unusedField = "unused"

    @GetMapping("/hello")
    fun hello(): String = service.greet() + greet()

    private fun greet(): String = "hi"

    private fun deadHandlerHelper(): String = "dead"
}
