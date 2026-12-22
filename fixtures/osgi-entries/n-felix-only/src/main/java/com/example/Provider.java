package com.example;
import org.apache.felix.scr.annotations.Component;
@Component(immediate = true)
public class Provider implements Api {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
