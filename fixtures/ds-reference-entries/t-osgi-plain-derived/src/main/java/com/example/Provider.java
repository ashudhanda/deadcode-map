package com.example;
import org.osgi.service.component.annotations.Component;
import org.osgi.service.component.annotations.Reference;
@Component
public class Provider implements Api {
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}
  @Reference private void gotApi(Api a) { Helper.help(); }
  private void ungotApi(Api a) { Helper.help(); }
  private void updatedgotApi(Api a) { Helper.help(); }
}
