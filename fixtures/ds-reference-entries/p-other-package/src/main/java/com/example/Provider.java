package com.example;
import org.apache.felix.scr.annotations.Component;
import com.other.Reference;
@Component
@Reference(name = "api", bind = "gotApi", unbind = "lostApi")
public class Provider implements Api {
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}
  private void gotApi(Api a) { Helper.help(); }
  private void lostApi(Api a) { Helper.help(); }
}
