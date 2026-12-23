package com.example;
import hudson.init.Terminator;
public class Provider {
  @Terminator public static void init() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
