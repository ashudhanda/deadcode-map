package com.example;
import hudson.init.Initializer;
public abstract class Provider {
  @Initializer public static void init() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
