package com.example;
public enum Policy {
    A { String make() { return Helper.makeA(); } },
    B { String make() { return Helper.makeB(); } };
    abstract String make();
}
