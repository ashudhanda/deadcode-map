package com.example;
import org.apache.felix.scr.annotations.Component;
import org.apache.felix.scr.annotations.Reference;
import org.apache.felix.scr.annotations.References;
@Component
@References({
  @Reference(name = "api", referenceInterface = Api.class, bind = "gotApi", unbind = "lostApi"),
  @Reference(name = "svc", referenceInterface = Api.class)
})
public class Provider implements Api {
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}
  private void gotApi(Api a) { Helper.help(); }
  private void lostApi(Api a) { Helper.help(); }
  private void bindSvc(Api a) { Helper.help(); }
  private void unbindSvc(Api a) { Helper.help(); }
}
