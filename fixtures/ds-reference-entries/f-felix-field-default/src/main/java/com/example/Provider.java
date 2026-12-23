package com.example;
import org.apache.felix.scr.annotations.Component;
import org.apache.felix.scr.annotations.Reference;
@Component
public class Provider implements Api {
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}
  @Reference private Api api;
  private void bindApi(Api a) { Helper.help(); }
  private void unbindApi(Api a) { Helper.help(); }
}
