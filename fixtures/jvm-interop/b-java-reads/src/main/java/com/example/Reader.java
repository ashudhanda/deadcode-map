package com.example;

public class Reader {
    public static void main(String[] args) {
        KotlinHolder k = new KotlinHolder();
        System.out.println(KotlinHolderKt.getKtTopVal());
        System.out.println(k.getKtProp());
        k.setKtMutable(42);
        System.out.println(KotlinHolder.ktCompanion);
        System.out.println(KotlinHolder.Companion.getKtCompanionProp());
        System.out.println(KtSingleton.INSTANCE.getKtSingletonProp());
        JavaHolder2 j = new JavaHolder2();
        System.out.println(j.field);
        System.out.println(JavaHolder2.staticField);
    }
}
