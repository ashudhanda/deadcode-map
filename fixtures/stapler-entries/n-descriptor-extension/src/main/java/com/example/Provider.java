package com.example;
import org.kohsuke.stapler.DataBoundConstructor;
import org.kohsuke.stapler.DataBoundSetter;
import hudson.Extension;
import hudson.model.Descriptor;
public class Provider {
  @DataBoundConstructor public Provider(String name) { Helper.help(); }
  @DataBoundSetter public void setTimeout(int t) { Helper.help(); }
  @Extension public static class DescriptorImpl extends Descriptor<Provider> {}
  public void unusedPublic() {}
  private void deadPrivate() {}
}
