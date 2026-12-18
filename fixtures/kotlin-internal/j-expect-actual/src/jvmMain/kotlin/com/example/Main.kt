package com.example

fun main() {
    val w = Widget()
    println(useWidget(w))
    println(readState(w))
    println(gadgetSize(makeGadget()))
    println(readInner(Outer.Inner()))
}
