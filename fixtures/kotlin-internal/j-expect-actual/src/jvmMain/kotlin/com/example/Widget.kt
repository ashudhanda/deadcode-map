package com.example

actual class Widget {
    internal actual var state: Int = 0

    internal actual fun compute(): Int = state + 1

    internal actual fun deadExpect(): Int = 0
}

actual class Gadget {
    internal actual var size: Int = 0

    internal actual constructor(size: Int) {
        this.size = size
    }
}

actual class Gizmo {
    internal actual constructor()
}

actual class Outer {
    actual class Inner {
        internal actual var v: Int = 0
    }
}
