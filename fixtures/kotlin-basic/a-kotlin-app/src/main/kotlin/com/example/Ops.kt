package com.example

class Meter(private val n: Int) {
    fun value(): Int = n

    fun doubled(): Meter = this + this

    private operator fun plus(other: Meter): Meter = Meter(n + other.n)

    private operator fun minus(other: Meter): Meter = Meter(n - other.n)
}

fun opsDemo(): Int {
    val m = Meter(2).doubled()
    return m.value() + (1 shl2 3) + "hi".bang().length
}

private infix fun Int.shl2(count: Int): Int = this shl count

private infix fun Int.unusedInfix(count: Int): Int = this + count

private fun String.bang(): String = this + "!"

private fun String.unusedExt(): String = this

fun String.publicExt(): String = this

fun objectDemo(): Int {
    val counter = object {
        private var n = 0

        fun next(): Int = ++n

        private fun deadObjectHelper(): Int = 9
    }
    return counter.next()
}
