package com.example;
import org.osgi.service.component.annotations.Component;
@Component(immediate = true)
public class Provider {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
