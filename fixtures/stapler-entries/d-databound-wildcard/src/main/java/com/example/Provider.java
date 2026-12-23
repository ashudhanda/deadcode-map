package com.example;
import org.kohsuke.stapler.*;
public class Provider {
  @DataBoundConstructor public Provider(String name) { Helper.help(); }
  @DataBoundSetter public void setTimeout(int t) { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
