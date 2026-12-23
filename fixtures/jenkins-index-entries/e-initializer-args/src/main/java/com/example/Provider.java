package com.example;
import hudson.init.Initializer;
import hudson.init.InitMilestone;
public class Provider {
  @Initializer(after = InitMilestone.JOB_LOADED) public static void init() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
