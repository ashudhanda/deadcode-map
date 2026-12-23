package com.example;
public class Provider {
  @WebMethod public void doIndex() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
