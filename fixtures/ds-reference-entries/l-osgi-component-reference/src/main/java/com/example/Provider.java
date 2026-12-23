package com.example;
import org.osgi.service.component.annotations.Component;
import org.osgi.service.component.annotations.Reference;
@Component(reference = @Reference(name = "api", service = Api.class, bind = "gotApi", unbind = "lostApi", updated = "changedApi"))
public class Provider implements Api {
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}
  private void gotApi(Api a) { Helper.help(); }
  private void lostApi(Api a) { Helper.help(); }
  private void changedApi(Api a) { Helper.help(); }
}
