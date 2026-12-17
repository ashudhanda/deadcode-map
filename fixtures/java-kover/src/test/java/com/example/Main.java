package com.example;

import java.lang.reflect.Constructor;
import java.lang.reflect.Method;

public class Main {
    public static void main(String[] args) throws Exception {
        Constructor<Worker> ctor = Worker.class.getDeclaredConstructor();
        ctor.setAccessible(true);
        Worker worker = ctor.newInstance();
        System.out.println(worker.run());
        invoke(worker, "reflec" + "tiveMulti");
        invoke(worker, "reflec" + "tiveOneLine");
        Method process = Worker.class.getDeclaredMethod("pro" + "cess", int.class);
        process.setAccessible(true);
        System.out.println(process.invoke(worker, 21));
        Method pick = Worker.class.getDeclaredMethod("pi" + "ck", int.class);
        pick.setAccessible(true);
        System.out.println(pick.invoke(worker, 7));
    }

    private static void invoke(Worker worker, String name) throws Exception {
        Method method = Worker.class.getDeclaredMethod(name);
        method.setAccessible(true);
        System.out.println(method.invoke(worker));
    }
}
