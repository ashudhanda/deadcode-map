package com.example;
import jakarta.servlet.annotation.WebFilter;
import jakarta.servlet.Filter;
@WebFilter(servletNames = "boot")
public class Boot implements Filter {
    @Override
    public void doFilter(Object req, Object res, Object chain) { Helper.help(); }
    public void unusedPublic() { }
    private void deadPrivate() { }
}
