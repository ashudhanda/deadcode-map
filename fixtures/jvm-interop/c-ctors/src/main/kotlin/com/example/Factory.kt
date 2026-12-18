package com.example

fun main() {
    val a = Widget(3)
    val b = Widget()
    val s = SecondaryOnly(1)
    val g = Gadget(2)
    val v = Varargs(1)
    val sub = Sub()
    println(a.size + b.size + g.hashCode() + s.hashCode() + v.hashCode() + sub.hashCode())
}
