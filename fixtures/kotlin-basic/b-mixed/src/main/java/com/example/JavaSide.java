package com.example;

public class JavaSide {
    public int javaField = 10;

    public int calledFromKotlin() {
        return 1;
    }

    int packagePrivateFromKotlin() {
        return 2;
    }

    private int deadPrivate() {
        return 3;
    }

    public int callsKotlin() {
        return KotlinSideKt.kotlinHelper();
    }

    public int callsFacade() {
        return MathFacade.facadeHelper();
    }

    public static int javaStatic() {
        return 6;
    }
}
