package com.example.internal

open class Base

class Sub : Base()

fun Base.shout(): String = ShoutHelper.shout()

object ShoutHelper {
    fun shout(): String = "s"
}
