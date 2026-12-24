package com.example;
import org.springframework.context.ApplicationEvent;
import org.springframework.context.ApplicationListener;
public class MyListener implements ApplicationListener<ApplicationEvent> {
    @Override
    public void onApplicationEvent(ApplicationEvent event) {
        System.out.println(new Helper().greet());
    }
    public String unusedPublic() { return "x"; }
    private String deadPrivate() { return "y"; }
}
