package com.example

fun main() {
    useBox(Box())
    println(useTag(Box()))
    println(useGauge(Gauge()))
    println(useCircle(Circle()))
    useScope(Scope())
    println(useAnnounce("hi"))
    println(Tools.useIt(2))
}
