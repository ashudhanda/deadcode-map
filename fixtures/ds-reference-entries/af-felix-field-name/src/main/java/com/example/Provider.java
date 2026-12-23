package com.example;
import org.apache.felix.scr.annotations.Component;
import org.apache.felix.scr.annotations.Reference;
@Component
public class Provider implements Api {
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}
  @Reference(name = "svc") private Api api;
  private void bindSvc(Api a) { Helper.help(); }
  private void unbindSvc(Api a) { Helper.help(); }
  private void bindApi(Api a) { Helper.help(); }
}
