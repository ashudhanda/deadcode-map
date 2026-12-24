package com.example;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Bean;
@Configuration
public class LibAutoConfiguration {
    @Bean
    public Helper helper() { return new Helper(); }
    public String unusedPublic() { return "x"; }
    private String deadPrivate() { return "y"; }
}
