package com.example;

public class CtorMulti {
    private CtorMulti() {
        int z = 9;
        System.out.println(z);
    }

    public String label() {
        return "multi";
    }
}
