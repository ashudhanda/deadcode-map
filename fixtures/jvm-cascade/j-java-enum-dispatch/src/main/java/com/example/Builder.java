package com.example;
public class Builder {
    private Policy policy = Policy.A;
    public String build() { return policy.make(); }
}
