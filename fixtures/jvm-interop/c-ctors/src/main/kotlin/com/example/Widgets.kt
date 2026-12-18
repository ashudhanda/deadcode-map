package com.example

class Widget(val size: Int) {
    constructor() : this(0)
}

class DeadWidget(val size: Int)

class SecondaryOnly {
    constructor(x: Int)
    constructor(x: Int, y: Int)
}

open class Base {
    constructor(x: Int)
    constructor(x: Int, y: Int)
}

class Sub : Base(1)

class Varargs {
    constructor(x: Int)
    constructor(vararg xs: Int)
}
