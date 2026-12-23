package com.example;
public class Provider {
  @hudson.cli.declarative.CLIMethod(name = "do-thing") public static void runCli() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
