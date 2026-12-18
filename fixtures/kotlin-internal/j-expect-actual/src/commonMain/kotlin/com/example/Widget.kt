package com.example

expect class Widget {
    internal var state: Int
    internal fun compute(): Int
    internal fun deadExpect(): Int
}

expect class Gadget {
    internal constructor(size: Int)
    internal val size: Int
}

expect class Gizmo {
    internal constructor()
}

expect class Outer {
    class Inner {
        internal var v: Int
    }
}

fun useWidget(w: Widget): Int = w.compute()

fun readState(w: Widget): Int = w.state

fun makeGadget(): Gadget = Gadget(3)

fun gadgetSize(g: Gadget): Int = g.size

fun readInner(inner: Outer.Inner): Int = inner.v
