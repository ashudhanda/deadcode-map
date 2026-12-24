package com.example;
public class LibAutoConfiguration {
    public Helper helper() { return new Helper(); }
    public String unusedPublic() { return "x"; }
    private String deadPrivate() { return "y"; }
}
