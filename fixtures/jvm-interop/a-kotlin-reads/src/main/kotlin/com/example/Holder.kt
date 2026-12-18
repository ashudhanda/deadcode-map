package com.example

val topVal: Int = 1

val topDeadVal: Int = 2

class Holder {
    val memberProp: Int = 3
    val memberDeadProp: Int = 4
    var mutableProp: Int = 5

    companion object {
        val companionProp: Int = 6
        val companionDead: Int = 7
    }
}

object Singleton {
    val singletonProp: Int = 8
    val singletonDead: Int = 9
}
