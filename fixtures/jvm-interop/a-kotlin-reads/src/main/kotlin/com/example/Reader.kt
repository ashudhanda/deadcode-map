package com.example

fun main() {
    val h = Holder()
    println(topVal)
    println(h.memberProp)
    h.mutableProp = 42
    println(Holder.companionProp)
    println(Singleton.singletonProp)
    val j = JavaHolder()
    println(j.javaField)
    println(JavaHolder.javaStaticField)
    println(j.label)
}
