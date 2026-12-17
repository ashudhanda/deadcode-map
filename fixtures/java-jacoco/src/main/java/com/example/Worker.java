package com.example;

public class Worker {
    public Worker() {
    }

    public int run() {
        return liveHelper();
    }

    private int liveHelper() {
        return 1;
    }

    private int executedPrivate() {
        int a = 2;
        return a + 1;
    }

    private int deadPrivate() {
        int b = 3;
        return b + 1;
    }

    private int oneLineExecuted() { return 7; }

    private int oneLineDead() { return 8; }

    private int process(int x) {
        return x + 1;
    }

    private int process(
        String s) {
        return s.length();
    }

    private int pick(int x) { return x; }

    private int pick(String s) { return 0; }

    private String bareField;

    private String deadBareField;

    private String initField = "ab" +
        "cd";
}
