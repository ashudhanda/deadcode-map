package com.example;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.context.annotation.Bean;
public class Outer {
    @AutoConfiguration
    public static class NestedAutoConfiguration {
        @Bean
        public Helper helper() { return new Helper(); }
        public String unusedPublic() { return "x"; }
        private String deadPrivate() { return "y"; }
    }
    public String unusedPublic() { return "x"; }
    private String deadPrivate() { return "y"; }
}
