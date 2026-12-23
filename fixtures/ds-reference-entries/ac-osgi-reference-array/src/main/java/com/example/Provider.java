package com.example;
import org.osgi.service.component.annotations.Component;
import org.osgi.service.component.annotations.Reference;
@Component(reference = {
  @Reference(name = "api", service = Api.class, bind = "gotApi", unbind = "lostApi"),
  @Reference(name = "svc", service = Api.class, bind = "gotSvc", updated = "changedSvc")
})
public class Provider implements Api {
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}
  private void gotApi(Api a) { Helper.help(); }
  private void lostApi(Api a) { Helper.help(); }
  private void gotSvc(Api a) { Helper.help(); }
  private void changedSvc(Api a) { Helper.help(); }
}
