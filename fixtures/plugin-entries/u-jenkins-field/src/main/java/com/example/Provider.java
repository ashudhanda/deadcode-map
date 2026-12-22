package com.example;
import hudson.Extension;
public class Provider implements Api {
  @Extension
  public static final Api INSTANCE = new Provider();
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
