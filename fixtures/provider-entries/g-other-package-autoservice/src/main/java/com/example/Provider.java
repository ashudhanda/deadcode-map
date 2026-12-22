package com.example;
import org.other.AutoService;
@AutoService(Api.class)
public class Provider implements Api {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
