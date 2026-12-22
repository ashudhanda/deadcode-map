package com.example;
import org.osgi.service.component.annotations.Component;
public class Outer {
  @Component
  public static class Provider implements Api {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
}
