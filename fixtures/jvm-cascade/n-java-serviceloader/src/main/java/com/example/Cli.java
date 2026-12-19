package com.example;

@Command
public class Cli {
    public Integer call() {
        return CliHelper.help();
    }
}
