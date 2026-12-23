package com.example;
import org.kohsuke.stapler.verb.RequirePOST;
public class Provider {
  @RequirePOST public void doSubmit() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
