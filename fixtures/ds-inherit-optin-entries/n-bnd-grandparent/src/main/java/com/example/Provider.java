package com.example;
import org.osgi.service.component.annotations.Component;
@Component
public class Provider extends Mid implements Api {
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}
}
