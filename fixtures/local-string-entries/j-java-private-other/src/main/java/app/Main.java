package app;
public class Main {
    private int deadPrivateField = 41;
    private int deadPrivateMethod() { return 1; }
    public static void main(String[] args) { System.out.println(Other.NOTE); }
}
