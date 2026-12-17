package com.example;

public class Worker {
    private int initField = computeInit();
    private int bareField;
    private static int deadStaticField = 7;

    private Worker() {
        initField = 42;
    }

    private Worker(int seed) {
        initField = seed;
    }

    public int run() {
        return initField;
    }

    private int computeInit() {
        return 3;
    }

    private int reflectiveMulti() {
        int x = 1;
        return x + 1;
    }

    private int reflectiveOneLine() { return 5; }

    private int deadMulti() {
        int y = 2;
        return y;
    }

    private int deadOneLine() { return 9; }

    private int process(int value) {
        return value * 2;
    }

    private int process(String text) {
        return text.length();
    }

    private int pick(int value) { return value; }

    private int pick(String text, int value) { return value; }
}
