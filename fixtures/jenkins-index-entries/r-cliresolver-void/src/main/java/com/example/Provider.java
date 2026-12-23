package com.example;
import hudson.cli.declarative.CLIResolver;
public class Provider {
  @CLIResolver public static void resolve() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
