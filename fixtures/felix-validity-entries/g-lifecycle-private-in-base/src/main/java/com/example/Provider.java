package com.example;
import org.apache.felix.scr.annotations.Component;
@Component(activate = "startUp")
public class Provider extends Base implements Api {
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}
}
