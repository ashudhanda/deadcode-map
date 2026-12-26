package com.example;
public class MyDto {
    private String name;
    public String getName() { return name; }
    public void setName(String name) { this.name = name; }
    public String unusedPublic() { return new Helper().greet(); }
    private String secret() { return "s"; }
    private String deadPrivate() { return "y"; }
}
