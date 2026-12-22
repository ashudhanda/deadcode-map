package com.example;
import org.openide.util.lookup.ServiceProvider;
@ServiceProvider
public class Provider implements Api {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
