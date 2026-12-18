package com.example.lib

class LibWorker {
    internal fun internalOne(): Int = 11

    internal fun internalMulti(): Int {
        val q = 4
        return q
    }

    internal fun internalDead(): Int = 2

    internal fun internalDeadMulti(): Int {
        val q = 0
        return q
    }

    internal val internalComputed: Int get() = 42

    internal val internalComputedDead: Int get() = 0

    private fun privateOne(): Int = 5
}
