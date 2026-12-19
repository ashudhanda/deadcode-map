package com.example;

public class WorkBenchmark {
    public static void main(String[] args) {
        Runner.run(WorkBenchmark.class, args);
    }

    public void timeWork() {
        new Worker().work();
    }
}
