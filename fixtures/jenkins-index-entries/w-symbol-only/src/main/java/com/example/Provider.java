package com.example;
import org.jenkinsci.Symbol;
@Symbol("thing")
public class Provider implements Api {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
