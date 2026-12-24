package com.example;
import org.apache.felix.scr.annotations.*;
@Component
public class Provider extends Base implements Api {
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}
}
