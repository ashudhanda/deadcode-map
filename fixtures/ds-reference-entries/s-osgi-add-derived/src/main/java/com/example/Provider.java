package com.example;
import org.osgi.service.component.annotations.Component;
import org.osgi.service.component.annotations.Reference;
@Component
public class Provider implements Api {
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}
  @Reference private void addApi(Api a) { Helper.help(); }
  private void removeApi(Api a) { Helper.help(); }
  private void updatedApi(Api a) { Helper.help(); }
}
