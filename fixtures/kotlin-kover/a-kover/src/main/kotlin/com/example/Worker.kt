package com.example

class Worker private constructor(seed: Int) {
    private var initField: Int = computeInit()
    private var bareField: Int = 3

    init {
        initField += seed
    }

    private constructor(seed: Int, tag: String) : this(seed) {
        initField += tag.length
    }

    fun run(): Int = initField + inlineCalled()

    private fun computeInit(): Int = 3

    private fun reflectiveMulti(): Int {
        val x = 1
        return x + 1
    }

    private fun reflectiveOne(): Int = 5

    private fun deadMulti(): Int {
        val y = 2
        return y
    }

    private fun deadOne(): Int = 9

    private suspend fun suspendOne(): Int = 7

    private suspend fun suspendMulti(): Int {
        val z = 3
        return z
    }

    private suspend fun suspendDead(): Int = 1

    private fun String.extOne(): Int = length

    private fun String.extDead(): Int = 0

    private fun withDefaults(a: Int = 1, b: Int = 2): Int = a + b

    private fun defaultsDead(a: Int = 1): Int = a

    internal fun internalOne(): Int = 11

    internal fun internalMulti(): Int {
        val q = 4
        return q
    }

    internal fun internalDead(): Int = 2

    private fun process(v: Int): Int = v * 2

    private fun process(t: String): Int = t.length

    private val computed: Int get() = 42

    private val computedDead: Int get() = 0

    private val computedMulti: Int
        get() {
            val v = 6
            return v
        }

    private val isReady: Boolean get() = true

    private var backed: Int = 0
        set(value) {
            field = value + 1
        }

    private inline fun inlineCalled(): Int {
        val v = 2
        return v
    }

    private inline fun inlineReflective(): Int {
        val v = 4
        return v
    }

    private inline fun inlineDead(): Int {
        val v = 0
        return v
    }

    @JvmName("renamedLive")
    private fun renamed(): Int = 13

    @JvmName("renamedDead")
    private fun renamedD(): Int = 0

    private fun hostLive(): Int {
        fun localHelper(): Int = 21
        return localHelper()
    }

    private fun hostDead(): Int {
        fun localDeadHelper(): Int = 0
        return localDeadHelper()
    }

    private fun lambdaHost(): Int {
        val f = { 33 }
        return f()
    }

    companion object {
        private fun companionOne(): Int = 17

        private fun companionDead(): Int = 0
    }
}

class Second {
    private fun reflectiveOne(): Int = 0
}

class Outer {
    class Inner {
        private fun innerOne(): Int = 41

        private fun innerDead(): Int = 0
    }
}

object Singleton {
    private fun objOne(): Int = 43

    private fun objDead(): Int = 0
}

private fun topCompute(): Int = 3

private val topInit: Int = topCompute()

private fun topOne(): Int = 23

private fun topDead(): Int = 0

private fun String.topExtOne(): Int = length + 1

private fun String.topExtDead(): Int = 0

internal fun topInternalOne(): Int = 29

internal fun topInternalDead(): Int = 0

private val topComputed: Int get() = 31

private suspend fun topSuspendOne(): Int = 37
