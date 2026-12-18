package com.example

fun useRef(): () -> String = ::refTarget

class Reader {
    fun read(): String = Service().liveMethod()
}
