package com.example;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.env.EnvironmentPostProcessor;
import org.springframework.core.env.ConfigurableEnvironment;
public class Outer {
    public static class NestedProcessor implements EnvironmentPostProcessor {
        @Override
        public void postProcessEnvironment(ConfigurableEnvironment environment, SpringApplication application) {
            System.out.println(new Helper().greet());
        }
        public String unusedPublic() { return "x"; }
        private String deadPrivate() { return "y"; }
    }
    public String unusedPublic() { return "x"; }
    private String deadPrivate() { return "y"; }
}
