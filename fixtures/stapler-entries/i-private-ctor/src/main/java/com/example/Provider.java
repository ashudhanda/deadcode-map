package com.example;
import org.kohsuke.stapler.DataBoundConstructor;
import org.kohsuke.stapler.DataBoundSetter;
public class Provider {
  @DataBoundConstructor private Provider(String name) { Helper.help(); }
  @DataBoundSetter public void setTimeout(int t) { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
