package com.example;
public class Outer {
  public static class Inner implements Api {
    public void run() { Helper.help(); }
    public void unusedPublic() {}
    private void deadPrivate() {}
  }
}
