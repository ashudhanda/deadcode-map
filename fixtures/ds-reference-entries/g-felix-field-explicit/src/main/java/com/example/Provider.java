package com.example;
import org.apache.felix.scr.annotations.Component;
import org.apache.felix.scr.annotations.Reference;
@Component
public class Provider implements Api {
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}
  @Reference(bind = "gotApi", unbind = "lostApi", updated = "changedApi") private Api api;
  private void gotApi(Api a) { Helper.help(); }
  private void lostApi(Api a) { Helper.help(); }
  private void changedApi(Api a) { Helper.help(); }
}
