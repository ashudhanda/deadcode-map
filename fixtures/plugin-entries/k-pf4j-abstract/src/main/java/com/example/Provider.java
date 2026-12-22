package com.example;
import org.pf4j.Extension;
@Extension
public abstract class Provider implements Api {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
