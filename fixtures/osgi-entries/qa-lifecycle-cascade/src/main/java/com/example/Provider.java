package com.example;
import org.osgi.service.component.annotations.Component;
import org.osgi.service.component.annotations.Activate;
@Component
public class Provider implements Api {
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}
  @Activate private void activate() { Helper.help(); }
}
