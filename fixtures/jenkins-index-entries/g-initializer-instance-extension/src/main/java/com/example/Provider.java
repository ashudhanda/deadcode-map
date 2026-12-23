package com.example;
import hudson.Extension;
import hudson.init.Initializer;
@Extension
public class Provider implements Api {
  public void run() {}
  @Initializer public void init() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
