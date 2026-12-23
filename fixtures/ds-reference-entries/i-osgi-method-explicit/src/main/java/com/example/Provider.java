package com.example;
import org.osgi.service.component.annotations.Component;
import org.osgi.service.component.annotations.Reference;
@Component
public class Provider implements Api {
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}
  @Reference(unbind = "lostApi", updated = "changedApi") private void bindApi(Api a) { Helper.help(); }
  private void lostApi(Api a) { Helper.help(); }
  private void changedApi(Api a) { Helper.help(); }
  private void unbindApi(Api a) { Helper.help(); }
  private void updatedApi(Api a) { Helper.help(); }
}
