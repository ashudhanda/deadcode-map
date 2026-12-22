package com.example;
import com.google.auto.service.AutoService;
@AutoService(String.class)
public class Provider implements Api {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
