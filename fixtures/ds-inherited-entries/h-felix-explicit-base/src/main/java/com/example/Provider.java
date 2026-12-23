package com.example;
import org.apache.felix.scr.annotations.Component;
import org.apache.felix.scr.annotations.Reference;
@Component
@Reference(name = "api", referenceInterface = Api.class, bind = "gotApi", unbind = "lostApi")
public class Provider extends Base implements Api {
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}

}
