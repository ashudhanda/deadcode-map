package com.example;

import java.lang.reflect.Field;
import java.lang.reflect.Method;

public class WorkerTest {
    public void exercise() throws Exception {
        Worker w = new Worker();
        w.run();
        String cls = "com.example." + "Worker";
        Method m1 = Class.forName(cls).getDeclaredMethod("executed" + "Private");
        m1.setAccessible(true);
        m1.invoke(w);
        Method m2 = Class.forName(cls).getDeclaredMethod("oneLine" + "Executed");
        m2.setAccessible(true);
        m2.invoke(w);
        Method m3 = Class.forName(cls).getDeclaredMethod("pro" + "cess", int.class);
        m3.setAccessible(true);
        m3.invoke(w, 1);
        Method m4 = Class.forName(cls).getDeclaredMethod("pi" + "ck", int.class);
        m4.setAccessible(true);
        m4.invoke(w, 2);
        Field f = Class.forName(cls).getDeclaredField("bare" + "Field");
        f.setAccessible(true);
        f.get(w);
        Class.forName("com.example." + "Ctor").getDeclaredConstructor().newInstance();
        Class.forName("com.example." + "CtorMulti").getDeclaredConstructor().newInstance();
    }
}
