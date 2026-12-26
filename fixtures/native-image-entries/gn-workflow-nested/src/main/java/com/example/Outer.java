package com.example;
public class Outer {
    public static class NestedDto {
        public String getName() { return new Helper().greet(); }
        public String unusedPublic() { return "x"; }
        private String secret() { return "s"; }
        private String deadPrivate() { return "y"; }
    }
    public String unusedPublic() { return "x"; }
    private String deadPrivate() { return "y"; }
}
