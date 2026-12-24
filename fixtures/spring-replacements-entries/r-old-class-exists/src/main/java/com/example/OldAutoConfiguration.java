package com.example;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.context.annotation.Bean;
@AutoConfiguration
public class OldAutoConfiguration {
    @Bean
    public Helper helper() { return new Helper(); }
    public String unusedPublic() { return "x"; }
    private String deadPrivate() { return "y"; }
}
