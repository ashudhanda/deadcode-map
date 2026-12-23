package com.example;
import org.kohsuke.stapler.DataBoundConstructor;
import org.kohsuke.stapler.DataBoundSetter;
public class Provider {
  public static class Inner {
    @DataBoundConstructor public Inner(String name) { Helper.help(); }
    @DataBoundSetter public void setTimeout(int t) { Helper.help(); }
    private void deadInner() {}
  }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
