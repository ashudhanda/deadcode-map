package com.example

interface Greeter {
    fun greet(): String
}

class FriendlyGreeter : Greeter {
    override fun greet(): String = "hi"
}

interface UnusedGreeter {
    fun greet(): String
}

class UnusedGreeterImpl : UnusedGreeter {
    override fun greet(): String = "unused"
}

open class Base {
    protected fun protectedDead(): Int = 1
}

class Child : Base() {
    fun run(): Int = 2
}
