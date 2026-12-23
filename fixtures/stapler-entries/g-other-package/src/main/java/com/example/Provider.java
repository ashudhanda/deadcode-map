package com.example;
import com.other.DataBoundConstructor;
import com.other.DataBoundSetter;
public class Provider {
  @DataBoundConstructor public Provider(String name) { Helper.help(); }
  @DataBoundSetter public void setTimeout(int t) { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
