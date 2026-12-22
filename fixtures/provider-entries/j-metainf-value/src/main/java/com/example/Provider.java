package com.example;
import org.kohsuke.metainf_services.MetaInfServices;
@MetaInfServices(Api.class)
public class Provider implements Api {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
