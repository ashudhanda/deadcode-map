package com.example;
import hudson.cli.declarative.OptionHandlerExtension;
@OptionHandlerExtension
public abstract class Provider extends OptionHandler {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
