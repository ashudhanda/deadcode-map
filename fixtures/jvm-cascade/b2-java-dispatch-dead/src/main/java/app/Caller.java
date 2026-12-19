package app;
public class Caller {
  public int deadCall() {
    Greeter g = new Impl();
    return g.greet();
  }
}
