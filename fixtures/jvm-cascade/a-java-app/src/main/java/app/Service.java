package app;
public class Service {
  public int live() { return Shared.shared() + 1; }
  public int deadPublic() { return Helper.helper() + 2; }
  private int deadPrivate() { return Helper.helper() + 3; }
  public int stringAnchored() { return StringHelper.help() + 4; }
}
