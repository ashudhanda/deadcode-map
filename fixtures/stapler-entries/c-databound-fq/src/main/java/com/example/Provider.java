package com.example;
public class Provider {
  @org.kohsuke.stapler.DataBoundConstructor public Provider(String name) { Helper.help(); }
  @org.kohsuke.stapler.DataBoundSetter public void setTimeout(int t) { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
