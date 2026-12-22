package com.example;
import hudson.Extension;
import hudson.tasks.Builder;
@Extension
public class Provider extends Builder {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
