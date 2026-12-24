package com.example;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.AutoConfigureAfter;
import org.springframework.context.annotation.Bean;
@AutoConfiguration
@AutoConfigureAfter(Helper.class)
public class LibAutoConfiguration {
    @Bean
    public Helper helper() { return new Helper(); }
    public String unusedPublic() { return "x"; }
    private String deadPrivate() { return "y"; }
}
