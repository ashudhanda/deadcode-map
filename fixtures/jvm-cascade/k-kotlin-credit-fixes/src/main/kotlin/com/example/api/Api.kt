package com.example.api

interface Maker {
    fun make(): String
}

object Makers {
    fun makeAll(m: Maker): String = m.make()
}
