package com.example;

public class FixtureData {
    public static void use() {
        TestOnlyTarget.target();
    }

    public void unusedFixture() {
    }

    private void deadFixture() {
    }
}
