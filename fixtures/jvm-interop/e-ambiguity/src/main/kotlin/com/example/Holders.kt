package com.example

class Left {
    val shared: Int = 1
    val leftOnly: Int = 2
}

class Right {
    val shared: Int = 3
    val rightOnly: Int = 4
}

open class Base {
    open val baseProp: Int = 5
    val baseDead: Int = 6
}
