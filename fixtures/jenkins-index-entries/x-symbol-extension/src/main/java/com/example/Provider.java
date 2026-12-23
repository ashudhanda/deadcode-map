package com.example;
import hudson.Extension;
import org.jenkinsci.Symbol;
@Extension @Symbol("thing")
public class Provider implements Api {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
