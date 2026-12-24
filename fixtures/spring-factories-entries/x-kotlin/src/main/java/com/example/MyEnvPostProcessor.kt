package com.example
import org.springframework.boot.SpringApplication
import org.springframework.boot.env.EnvironmentPostProcessor
import org.springframework.core.env.ConfigurableEnvironment
class MyEnvPostProcessor : EnvironmentPostProcessor {
    override fun postProcessEnvironment(environment: ConfigurableEnvironment, application: SpringApplication) {
        println(Helper().greet())
    }
    fun unusedPublic(): String = "x"
    private fun deadPrivate(): String = "y"
}
