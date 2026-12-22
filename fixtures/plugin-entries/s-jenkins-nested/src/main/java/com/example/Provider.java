package com.example;
import hudson.Extension;
public class Provider {
  @Extension
  public static class Inner implements Api {
    public void run() { Helper.help(); }
    public void unusedPublic() {}
    private void deadPrivate() {}
  }
  private void deadPrivate() {}
}
