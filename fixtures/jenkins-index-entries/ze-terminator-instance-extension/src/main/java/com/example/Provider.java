package com.example;
import hudson.Extension;
import hudson.init.Terminator;
@Extension
public class Provider implements Api {
  public void run() {}
  @Terminator public void init() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
