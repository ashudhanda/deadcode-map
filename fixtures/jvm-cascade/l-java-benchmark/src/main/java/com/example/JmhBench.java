package com.example;

public class JmhBench {
    @Benchmark
    public String bench() {
        return new JmhWorker().work();
    }
}
