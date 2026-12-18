package com.example.internal

import com.example.Box
import com.example.Circle
import com.example.Crate
import com.example.Gauge
import com.example.Scope
import com.example.Shape

internal fun Box.bump() {
    count += 1
    reset()
}

internal fun Crate.bump() {
    n += 1
}

internal fun Box.tag(v: Int): String = "int:$v"

internal fun Box.tag(v: String): String = "str:$v"

internal fun Gauge.read(): Int = 9

internal fun Shape.area(): Int = 1

internal fun Circle.area(): Int = 2

internal fun Scope.collectAll() {
    sequence {
        emit(1)
    }
}

private suspend fun SequenceScope<Int>.emitTwice() {
    yield(1)
    yield(2)
}

private suspend fun SequenceScope<Int>.neverEmitted() {
    yield(3)
}

internal fun String.announce(): String {
    val s = sequence {
        emitTwice()
    }
    return s.first().toString()
}
