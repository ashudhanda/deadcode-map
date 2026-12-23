package com.example;
public class Provider implements Api {
  private Api api;
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
  private void start() { Helper.help(); }
  private void stop() {}
  private void changed() {}
  private void bindApi(Api a) { this.api = a; }
  private void unbindApi(Api a) { System.out.println(a); }
  private void updatedApi(Api a) { System.out.println(a); }
}
