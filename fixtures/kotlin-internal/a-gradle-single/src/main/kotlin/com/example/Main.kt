package com.example

fun main() {
    println(liveInternal())
    println(Service().liveMethod())
    println(readLiveProp())
}

internal fun liveInternal(): String = "live"

internal fun deadInternal(): String = "dead"

internal val liveProp: String = "live"

internal val deadProp: String = "dead"

fun readLiveProp(): String = liveProp

internal fun testOnlyInternal(): String = "test"

internal fun refTarget(): String = "ref"

internal fun helperOfDead(): String = "helper"

private fun deadPrivateCaller(): String = helperOfDead()

class Service {
    fun liveMethod(): String = "live"

    internal fun deadMethod(): String = "dead"

    internal val deadMemberProp: String = "dead"

    internal fun writtenOnly(): String {
        var x = "a"
        x = "b"
        return "done"
    }
}

class WithCtor {
    internal constructor(x: Int) : this() {}
    constructor() {}
}

open class Base {
    internal open fun openInternal(): String = "base"
}

class Sub : Base() {
    internal override fun openInternal(): String = "sub"
}

class Annotated {
    @Deprecated("old")
    internal fun annotatedInternal(): String = "old"
}

data class Point(internal val x: Int, val y: Int)

class Stringy {
    internal fun mentionedByName(): String = "s"
    fun lookup(): String = "mentionedByName"
}

class Effectful {
    internal val effectProp: String = compute()

    fun compute(): String = "c"
}

class Cascade {
    internal fun cascadeTarget(): String = "t"

    internal fun cascadeCaller(): String = cascadeTarget()
}

class PrivateOuter {
    internal fun innerInternal(): String = "inner"
}

private class Hidden {
    internal fun hiddenInternal(): String = "hidden"
    internal val hiddenProp: String = "hidden"
}
