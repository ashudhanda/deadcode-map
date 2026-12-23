package com.example;
@OptionHandlerExtension
public class Provider extends OptionHandler {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
