package com.example;
import jakarta.servlet.annotation.WebServlet;
import jakarta.servlet.http.HttpServlet;
public class Boot extends HttpServlet {
    @WebServlet("/hello")
    public static class Inner extends HttpServlet {
        protected void doGet(Object req, Object res) { Helper.help(); }
    }
    @Override
    protected void doGet(Object req, Object res) { Helper.help(); }
    public void unusedPublic() { }
    private void deadPrivate() { }
}
