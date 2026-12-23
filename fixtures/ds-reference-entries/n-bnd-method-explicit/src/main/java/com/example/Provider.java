package com.example;
import aQute.bnd.annotation.component.Component;
import aQute.bnd.annotation.component.Reference;
@Component
public class Provider implements Api {
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}
  @Reference(unbind = "lostApi") private void setApi(Api a) { Helper.help(); }
  private void lostApi(Api a) { Helper.help(); }
  private void unsetApi(Api a) { Helper.help(); }
}
