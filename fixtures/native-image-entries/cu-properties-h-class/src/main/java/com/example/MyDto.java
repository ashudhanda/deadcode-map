package com.example;
public class MyDto {
    private String name;
    public static void main(String[] args) { System.out.println(new MyDto().getName()); }
    public String getName() { return name; }
    public void setName(String name) { this.name = name; }
    public String unusedPublic() { return new Helper().greet(); }
    private String secret() { return "s"; }
    private String deadPrivate() { return "y"; }
}
