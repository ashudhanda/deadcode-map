package com.example;
import org.springframework.beans.factory.xml.NamespaceHandlerSupport;
import org.springframework.beans.factory.xml.ParserContext;
import org.w3c.dom.Element;
public class MyNamespaceHandler extends NamespaceHandlerSupport {
    @Override
    public void init() {
        System.out.println(new Helper().greet());
    }
    public Object parse(Element element, ParserContext parserContext) { return null; }
    public String unusedPublic() { return "x"; }
    private String deadPrivate() { return "y"; }
}
