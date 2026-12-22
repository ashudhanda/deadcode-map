package com.example;
import hudson.Extension;
@Extension(optional = true)
public class Provider implements Api {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
