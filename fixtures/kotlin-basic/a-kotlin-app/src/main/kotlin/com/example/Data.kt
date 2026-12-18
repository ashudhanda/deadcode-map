package com.example

data class Point(val x: Int, val y: Int, val label: String) {
    fun doubledX(): Int = x * 2

    private fun deadPointHelper(): Int = 0
}

data class UnusedData(val a: Int)
