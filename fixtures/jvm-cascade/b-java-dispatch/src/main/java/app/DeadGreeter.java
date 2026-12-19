package app;
public class DeadGreeter implements Greeter {
  public int greet() { return DeadHelper.help(); }
}
