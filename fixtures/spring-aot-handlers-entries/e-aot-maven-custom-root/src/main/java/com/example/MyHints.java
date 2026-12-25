package com.example;
import org.springframework.aot.hint.RuntimeHints;
import org.springframework.aot.hint.RuntimeHintsRegistrar;
public class MyHints implements RuntimeHintsRegistrar {
    @Override
    public void registerHints(RuntimeHints hints, ClassLoader classLoader) {
        System.out.println(new Helper().greet());
    }
    public String unusedPublic() { return "x"; }
    private String deadPrivate() { return "y"; }
}
