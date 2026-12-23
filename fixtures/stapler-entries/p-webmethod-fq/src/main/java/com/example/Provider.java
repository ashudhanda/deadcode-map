package com.example;
public class Provider {
  @org.kohsuke.stapler.WebMethod public void doIndex() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
