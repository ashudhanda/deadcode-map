package com.example

fun main() {
    println(internalUsed())
    println(internalValUsed)
    val s = Service()
    println(s.internalMethodUsed())
    println(s.internalPropUsed)
}
