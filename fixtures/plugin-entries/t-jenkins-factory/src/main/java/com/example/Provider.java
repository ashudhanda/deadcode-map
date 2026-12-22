package com.example;
import hudson.Extension;
public class Provider implements Api {
  @Extension
  public static Api create() { Helper.help(); return new Provider(); }
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}
}
