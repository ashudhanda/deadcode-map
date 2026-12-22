package com.example;
@org.osgi.service.component.annotations.Component
public class Provider implements Api {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
