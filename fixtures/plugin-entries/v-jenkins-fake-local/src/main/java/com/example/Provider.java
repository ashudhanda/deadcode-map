package com.example;
@Extension
public class Provider implements Api {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
