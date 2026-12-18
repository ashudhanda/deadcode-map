package com.example

internal fun internalUsed(): Int = 1

internal fun internalDead(): Int = 2

internal val internalValUsed: Int = 3

internal val internalValDead: Int = 4

class Service {
    internal fun internalMethodUsed(): Int = 5
    internal fun internalMethodDead(): Int = 6
    internal val internalPropUsed: Int = 7
    internal val internalPropDead: Int = 8
}
