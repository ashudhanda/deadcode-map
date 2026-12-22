package com.example;
import com.google.auto.service.AutoService;
@AutoService(Api.class)
public class Provider extends Base {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
