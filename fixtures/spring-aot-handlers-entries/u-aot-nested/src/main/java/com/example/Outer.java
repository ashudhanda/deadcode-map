package com.example;
import org.springframework.aot.hint.RuntimeHints;
import org.springframework.aot.hint.RuntimeHintsRegistrar;
public class Outer {
    public static class NestedHints implements RuntimeHintsRegistrar {
        @Override
        public void registerHints(RuntimeHints hints, ClassLoader classLoader) {
            System.out.println(new Helper().greet());
        }
        public String unusedPublic() { return "x"; }
        private String deadPrivate() { return "y"; }
    }
    public String unusedPublic() { return "x"; }
    private String deadPrivate() { return "y"; }
}
