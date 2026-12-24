package com.example;
import org.apache.felix.scr.annotations.Component;
@Component(activate = "startUp", deactivate = "shutDown", modified = "configChanged")
public class Provider implements Api {
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}
  private void startUp(java.util.Map<String, Object> props) { Helper.help(); }
  private void shutDown() { Helper.help(); }
  private void configChanged(java.util.Map<String, Object> props) { Helper.help(); }
}
