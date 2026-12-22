package com.example;
import com.google.auto.service.AutoService;
@AutoService(Api.class)
public abstract class Provider implements Api {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
