package com.example

fun readTyped(left: Left): Int = left.shared

fun makeRight(): Right = Right()

// The receiver is a call result: its type is not tracked, so this
// read of `shared` is ambiguous between Left.shared and
// Right.shared and credits neither (fail-open limit).
fun readViaCall(): Int = makeRight().shared

fun main() {
    val l = Left()
    val r = Right()
    println(readTyped(l))
    println(r.rightOnly)
    println(Child().readSuper())
}
