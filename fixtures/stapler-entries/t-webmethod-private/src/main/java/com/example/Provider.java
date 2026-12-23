package com.example;
import org.kohsuke.stapler.WebMethod;
public class Provider {
  @WebMethod private void doIndex() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
