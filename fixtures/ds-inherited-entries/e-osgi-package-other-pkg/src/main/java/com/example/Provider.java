package com.example;
import org.osgi.service.component.annotations.Component;
import org.osgi.service.component.annotations.Reference;
import com.other.Base;
@Component
public class Provider extends Base implements Api {
  public void run() {}
  public void unusedPublic() {}
  private void deadPrivate() {}
  @Reference private void bindApi(Api a) { Helper.help(); }
}
