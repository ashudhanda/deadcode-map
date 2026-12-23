package com.example;
import hudson.init.Initializer;
public class Provider {
  @Initializer private static void init() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
