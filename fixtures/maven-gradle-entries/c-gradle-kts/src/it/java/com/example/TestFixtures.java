package com.example;

public class TestFixtures {
    public static String sample() {
        return build();
    }

    private static String build() {
        return "s";
    }

    private static String unusedFixtureHelper() {
        return "u";
    }
}
