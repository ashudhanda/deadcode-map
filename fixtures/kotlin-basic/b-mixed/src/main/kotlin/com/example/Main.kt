package com.example

fun main() {
    kotlinMain()
    println(JavaSide().callsKotlin())
    println(JavaSide().callsFacade())
}
