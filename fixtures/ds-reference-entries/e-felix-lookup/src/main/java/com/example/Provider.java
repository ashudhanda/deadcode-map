package com.example;
import org.apache.felix.scr.annotations.Component;
import org.apache.felix.scr.annotations.Reference;
import org.apache.felix.scr.annotations.ReferenceStrategy;
@Component
@Reference(name = "api", referenceInterface = Api.class, strategy = ReferenceStrategy.LOOKUP)
public class Provider implements Api {
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}
  private void bindApi(Api a) { Helper.help(); }
  private void unbindApi(Api a) { Helper.help(); }
}
