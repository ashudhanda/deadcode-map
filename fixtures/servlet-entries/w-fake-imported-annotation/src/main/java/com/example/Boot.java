package com.example;
import com.example.anno.WebServlet;
import jakarta.servlet.http.HttpServlet;
@WebServlet("/hello")
public class Boot extends HttpServlet {
    @Override
    protected void doGet(Object req, Object res) { Helper.help(); }
    public void unusedPublic() { }
    private void deadPrivate() { }
}
