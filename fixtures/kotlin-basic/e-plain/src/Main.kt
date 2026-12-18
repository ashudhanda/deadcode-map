package com.example

fun main() {
    println(live())
}

fun live(): Int = 1

fun deadPublic(): Int = 2

private fun deadPrivate(): Int = 3

private val deadVal = 4
