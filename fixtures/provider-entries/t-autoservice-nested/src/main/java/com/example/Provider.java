package com.example;
import com.google.auto.service.AutoService;
public class Provider {
  @AutoService(Api.class)
  public static class Inner implements Api {
    public void run() { Helper.help(); }
    private void deadPrivate() {}
  }
  private void deadOuter() {}
}
