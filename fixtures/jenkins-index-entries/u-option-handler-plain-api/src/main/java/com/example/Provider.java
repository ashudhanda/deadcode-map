package com.example;
import hudson.cli.declarative.OptionHandlerExtension;
@OptionHandlerExtension
public class Provider implements Api {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
