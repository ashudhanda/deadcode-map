package com.example.app

import com.example.lib.LibWorker

private fun m(vararg parts: String): String = parts.joinToString("")

fun main() {
    val libClass = LibWorker::class.java
    val w = libClass.getDeclaredConstructor().newInstance()

    fun callMangled(prefix: String): Any? {
        val method = libClass.declaredMethods.first { it.name.startsWith(prefix) }
        method.isAccessible = true
        return method.invoke(w)
    }

    println(callMangled(m("internal", "One", "$")))
    println(callMangled(m("internal", "Multi", "$")))
    println(callMangled(m("get", "Internal", "Computed", "$")))

    val privateOne = libClass.getDeclaredMethod(m("private", "One"))
    privateOne.isAccessible = true
    println(privateOne.invoke(w))
}
