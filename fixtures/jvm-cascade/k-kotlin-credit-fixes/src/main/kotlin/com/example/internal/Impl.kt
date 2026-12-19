package com.example.internal

import com.example.api.Maker

class Impl : Maker {
    companion object Factory : Maker {
        override fun make(): String = Helper.help()
    }

    override fun make(): String = Factory.make()
}

object Helper {
    fun help(): String = "h"
}
