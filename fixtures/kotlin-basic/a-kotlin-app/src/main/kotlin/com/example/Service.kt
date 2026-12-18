package com.example

class Service {
    private var liveField = 0
    private var writeOnlyField = 0
    private val deadField = 1

    fun live(): Int {
        liveField += 1
        writeOnlyField = 5
        return helper() + tick() + liveField
    }

    private fun helper(): Int {
        val unusedLocal = 1
        return 5
    }

    private fun tick(): Int = 1

    private fun deadMethod(): Int = 6

    internal fun internalDeadMethod(): Int = 7

    fun publicDeadMethod(): Int = 8

    private class NestedDead

    companion object {
        @JvmStatic
        fun create(): Service = Service()
    }
}

class OtherService {
    fun go(): Int = 1

    private fun tick(): Int = 2
}
