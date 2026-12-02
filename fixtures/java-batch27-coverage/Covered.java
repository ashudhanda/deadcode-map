public class Covered {
    public void run() {
    }

    private void coveredMethod() {
        int x = 1;
        int y = x + 2;
        System.out.println(y);
    }

    private void oneLiner() { }

    private String greeting = "hello " +
        "world";

    private Covered() {
        int z = 3;
        System.out.println(z);
    }
}
