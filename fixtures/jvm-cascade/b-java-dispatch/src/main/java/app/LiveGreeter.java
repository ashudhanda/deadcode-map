package app;
public class LiveGreeter implements Greeter {
  public int greet() { return LiveHelper.help(); }
}
