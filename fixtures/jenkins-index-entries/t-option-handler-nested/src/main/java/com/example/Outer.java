package com.example;
import hudson.cli.declarative.OptionHandlerExtension;
public class Outer {
  @OptionHandlerExtension
  static final class Provider extends OptionHandler {
    public void run() { Helper.help(); }
    public void unusedPublic() {}
    private void deadPrivate() {}
  }
}
