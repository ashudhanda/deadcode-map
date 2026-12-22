package com.example;
import org.jenkinsci.plugins.variant.OptionalExtension;
@OptionalExtension(requirePlugins = "git")
public class Provider implements Api {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
