package com.example;

public class StaleData {
    public static void use() {
        TestOnlyTarget.target();
    }

    public void unusedStale() {
    }

    private void deadStale() {
    }
}
