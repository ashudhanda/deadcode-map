package com.example.internal

internal fun MakeThing(): String = ThingHelper.thing()

object ThingHelper {
    fun thing(): String = "t"
}
