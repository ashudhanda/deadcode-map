package com.example.internal

interface Shape {
    val label: String
}

class Circle : Shape {
    override val label: String get() = LabelHelper.label()
}

object LabelHelper {
    fun label(): String = "c"
}

fun describe(s: Shape): String = s.label
