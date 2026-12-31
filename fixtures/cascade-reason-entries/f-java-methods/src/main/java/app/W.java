package app;
public class W {
  public int used() { return 1; }
  private int deadCaller() { return helper() + publicHelper(); }
  private int helper() { return 2; }
  public int publicHelper() { return 3; }
  private int neverCalled() { return 4; }
}
