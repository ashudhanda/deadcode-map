package com.example;
import aQute.bnd.annotation.component.Component;
@Component(provide = Api.class)
public class Provider implements Api {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
