package com.example

fun kotlinHelper(): Int = 4

fun kotlinMain() {
    val j = JavaSide()
    println(j.calledFromKotlin())
    println(j.packagePrivateFromKotlin())
    println(j.javaField)
    println(JavaSide.javaStatic())
}

internal fun kotlinInternal(): Int = 5

private fun kotlinDead(): Int = 6
