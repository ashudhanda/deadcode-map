package com.example;
import org.pf4j.Extension;
@Extension(points = {Api.class})
public class Provider extends Base {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
