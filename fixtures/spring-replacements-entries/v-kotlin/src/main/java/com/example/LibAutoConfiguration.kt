package com.example
import org.springframework.boot.autoconfigure.AutoConfiguration
import org.springframework.context.annotation.Bean
@AutoConfiguration
class LibAutoConfiguration {
    @Bean
    fun helper(): Helper = Helper()
    fun unusedPublic(): String = "x"
    private fun deadPrivate(): String = "y"
}
