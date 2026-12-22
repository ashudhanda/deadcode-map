package com.example;
import jakarta.servlet.annotation.WebListener;
import jakarta.servlet.ServletContextListener;
@WebListener
public class Boot implements ServletContextListener {
    @Override
    public void contextInitialized(Object event) { Helper.help(); }
    public void unusedPublic() { }
    private void deadPrivate() { }
}
