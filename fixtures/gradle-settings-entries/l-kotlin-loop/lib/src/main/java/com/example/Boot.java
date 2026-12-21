package com.example;

public class Boot {
    public void start() {
        Helper.live();
    }

    private void deadMethod() {
        System.out.println("dead");
    }
}
