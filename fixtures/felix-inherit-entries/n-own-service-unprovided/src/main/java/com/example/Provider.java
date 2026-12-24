package com.example;
import org.apache.felix.scr.annotations.Component;
import org.apache.felix.scr.annotations.Service;
@Component
@Service(Other.class)
public class Provider extends Base implements Api {
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}
}
