package com.example;
public class Provider {
  public static class Inner implements Api {
    public void run() { Helper.help(); }
    private void deadPrivate() {}
  }
  private void deadOuter() {}
}
