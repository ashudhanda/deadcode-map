package com.example;
public class Provider {
  @CLIResolver public static Provider resolve() { Helper.help(); return new Provider(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
