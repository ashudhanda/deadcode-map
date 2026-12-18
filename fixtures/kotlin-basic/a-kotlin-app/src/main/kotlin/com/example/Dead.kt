package com.example

fun orphanFunction(): Int = 11

private fun orphanPrivate(): Int = 12

private val orphanVal = 13

class OrphanClass {
    fun orphanMethod(): Int = 14

    private fun orphanPrivateMethod(): Int = 15
}

private class PrivateOrphanClass
