package com.example;
import hudson.Extension;
@Extension
public class Provider {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
