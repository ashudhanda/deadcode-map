package com.example

internal fun plainDead(): String = "dead"

private class HiddenPlain {
    internal fun hiddenPlainInternal(): String = "hidden"
}
