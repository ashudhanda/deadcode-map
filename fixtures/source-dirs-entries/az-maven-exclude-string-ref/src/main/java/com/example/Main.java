package com.example;

public class Main {
    public static void main(String[] args) throws Exception {
        Helper.help();
        Class.forName("com.example.Excluded");
    }
}
