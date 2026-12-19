package app;
public class Caller {
  public int deadCall() {
    Greeter g = new DeadGreeter();
    return g.greet();
  }
}
