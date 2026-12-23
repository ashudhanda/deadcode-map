package com.example;
public class Provider {
  @hudson.init.Initializer public static void init() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
