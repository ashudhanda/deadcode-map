package app;
public class Main {
  public static void main(String[] args) {
    Greeter g = new LiveGreeter();
    System.out.println(g.greet());
  }
}
