package com.example;

public class Worker {
    public String work() {
        return assist();
    }

    private String assist() {
        return "a";
    }

    private String neverCalled() {
        return "n";
    }
}
