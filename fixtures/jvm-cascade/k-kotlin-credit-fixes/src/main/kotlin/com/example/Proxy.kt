package com.example

import java.io.Externalizable
import java.io.ObjectInput
import java.io.ObjectOutput

class Value {
    private fun writeReplace(): Any = Proxy()
}

class Proxy : Externalizable {
    override fun writeExternal(out: ObjectOutput) {
        out.writeInt(SerHelper.tag())
    }

    override fun readExternal(input: ObjectInput) {
        SerHelper.restore(input.readInt())
    }
}

object SerHelper {
    fun tag(): Int = 1
    fun restore(tag: Int): Int = tag
}

@PublishedApi
internal fun shim(): String = ShimHelper.shim()

object ShimHelper {
    fun shim(): String = "s"
}
