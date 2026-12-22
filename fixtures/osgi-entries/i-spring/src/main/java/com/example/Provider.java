package com.example;
import org.springframework.stereotype.Component;
@Component
public class Provider implements Api {
  public void run() { Helper.help(); }
  public void unusedPublic() {}
  private void deadPrivate() {}
}
