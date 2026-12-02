public class ArityA {
    public String format(String s) {
        return s.trim();
    }

    private String format(int n) {
        return helper(String.valueOf(n));
    }

    private String helper(String s) {
        return s + "!";
    }
}
