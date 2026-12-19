
package com.example
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.boot.context.properties.ConfigurationProperties
import jakarta.annotation.PostConstruct
import org.springframework.scheduling.annotation.Scheduled
@Configuration
class AppConfig {
    @Bean
    fun greeter(): String = beanHelper()
    private fun beanHelper(): String = "b"
    private fun deadConfigHelper(): String = "dead"
}
@ConfigurationProperties(prefix = "app")
class AppProps {
    var title: String = ""
    var retries: Int = 0
}
@Configuration
class Lifecycle {
    @PostConstruct
    fun init() { initHelper() }
    @Scheduled(fixedRate = 5000)
    fun tick() { tickHelper() }
    private fun initHelper() {}
    private fun tickHelper() {}
    private fun deadLifecycleHelper() {}
}
