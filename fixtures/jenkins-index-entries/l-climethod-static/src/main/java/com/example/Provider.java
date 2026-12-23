package com.example;
import hudson.cli.declarative.CLIMethod;
public class Provider {
  @CLIMethod(name = "do-thing") public static void runCli() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
