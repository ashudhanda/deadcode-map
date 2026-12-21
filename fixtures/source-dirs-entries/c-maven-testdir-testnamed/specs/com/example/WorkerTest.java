package com.example;

public class WorkerTest {
    public static void use() {
        TestOnlyTarget.target();
    }

    public void unusedFixture() {
    }

    private void deadFixture() {
    }
}
