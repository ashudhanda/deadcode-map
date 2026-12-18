package com.example

import com.example.internal.announce
import com.example.internal.area
import com.example.internal.bump
import com.example.internal.collectAll
import com.example.internal.read
import com.example.internal.tag

class Box {
    internal var count: Int = 0

    internal fun reset() {
        count = 0
    }
}

class Crate {
    internal var n: Int = 0
}

open class Shape

class Circle : Shape()

class Gauge {
    internal fun read(): Int = 7
}

class Scope {
    internal fun emit(v: Int) {
        println(v)
    }
}

object Tools {
    internal fun Int.twice(): Int = this * 2

    fun useIt(v: Int): Int = v.twice()
}

object OtherTools {
    internal fun Int.thrice(): Int = this * 3
}

fun useBox(b: Box) {
    b.bump()
}

fun useTag(b: Box): String = b.tag(3)

fun useGauge(g: Gauge): Int = g.read()

fun useCircle(c: Circle): Int = c.area()

fun useScope(s: Scope) {
    s.collectAll()
}

fun useAnnounce(s: String): String = s.announce()
