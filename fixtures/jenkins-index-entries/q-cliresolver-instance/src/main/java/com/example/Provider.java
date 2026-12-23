package com.example;
import hudson.cli.declarative.CLIResolver;
public class Provider {
  @CLIResolver public Provider resolve() { Helper.help(); return new Provider(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
