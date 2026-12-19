public class Main {
    public static void main(String[] args) {
        helper();
        annotatedCalled();
    }
    private static void helper() {}
    @Deprecated
    private static void annotatedCalled() {}
    @Deprecated
    private static void annotatedDead() {}
    private static void deadHelper() {}
}
