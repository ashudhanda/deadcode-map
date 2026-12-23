package com.example;
import org.kohsuke.stapler.JavaScriptMethod;
public class Provider {
  @JavaScriptMethod public String checkName(String n) { Helper.help(); return n; }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
