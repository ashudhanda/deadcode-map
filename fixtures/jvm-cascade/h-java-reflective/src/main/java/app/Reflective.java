package app;
public class Reflective {
  public int dead(String name) throws Exception {
    Object m = Reflective.class.getDeclaredMethod(name);
    return Helper.help() + m.hashCode();
  }
}
