package com.example;
import org.kohsuke.stapler.WebMethod;
public class Provider {
  @WebMethod(name = "config.xml") public void doConfigDotXml() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
