package com.example

import kotlin.coroutines.Continuation
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.EmptyCoroutineContext

private fun m(vararg parts: String): String = parts.joinToString("")

private val cont: Continuation<Any?> = object : Continuation<Any?> {
    override val context: CoroutineContext = EmptyCoroutineContext
    override fun resumeWith(result: Result<Any?>) {}
}

fun main() {
    val workerClass = Worker::class.java
    val ctor = workerClass.getDeclaredConstructor(Int::class.javaPrimitiveType)
    ctor.isAccessible = true
    val w = ctor.newInstance(3)
    println(w.run())

    fun call(name: String, vararg types: Class<*>, args: Array<Any?> = emptyArray()): Any? {
        val method = workerClass.getDeclaredMethod(name, *types)
        method.isAccessible = true
        return method.invoke(w, *args)
    }

    println(call(m("reflective", "Multi")))
    println(call(m("reflective", "One")))
    println(call(m("suspend", "One"), Continuation::class.java, args = arrayOf(cont)))
    println(call(m("suspend", "Multi"), Continuation::class.java, args = arrayOf(cont)))
    println(call(m("ext", "One"), String::class.java, args = arrayOf("abcd")))
    println(call(m("with", "Defaults"), Int::class.javaPrimitiveType!!, Int::class.javaPrimitiveType!!, args = arrayOf(5, 6)))

    val internalOne = workerClass.declaredMethods.first { it.name.startsWith(m("internal", "One", "$")) }
    internalOne.isAccessible = true
    println(internalOne.invoke(w))
    val internalMulti = workerClass.declaredMethods.first { it.name.startsWith(m("internal", "Multi", "$")) }
    internalMulti.isAccessible = true
    println(internalMulti.invoke(w))

    println(call(m("pro", "cess"), Int::class.javaPrimitiveType!!, args = arrayOf(4)))
    println(call(m("get", "Computed")))
    println(call(m("get", "Computed", "Multi")))
    println(call(m("is", "Ready")))
    call(m("set", "Backed"), Int::class.javaPrimitiveType!!, args = arrayOf(5))

    val inlineMethod = workerClass.declaredMethods.firstOrNull { it.name == m("inline", "Reflective") }
    if (inlineMethod != null) {
        inlineMethod.isAccessible = true
        println(inlineMethod.invoke(w))
    } else {
        println("no inline method")
    }

    println(call(m("renamed", "Live")))
    println(call(m("host", "Live")))
    println(call(m("lambda", "Host")))

    val companionClass = Class.forName(m("com.example.Worker", "$", "Companion"))
    val companion = workerClass.getDeclaredField(m("Compan", "ion")).get(null)
    val companionOne = companionClass.getDeclaredMethod(m("companion", "One"))
    companionOne.isAccessible = true
    println(companionOne.invoke(companion))

    val innerClass = Class.forName(m("com.example.Outer", "$", "Inner"))
    val inner = innerClass.getDeclaredConstructor().newInstance()
    val innerOne = innerClass.getDeclaredMethod(m("inner", "One"))
    innerOne.isAccessible = true
    println(innerOne.invoke(inner))

    val singletonClass = Class.forName(m("com.example.Single", "ton"))
    val singleton = singletonClass.getDeclaredField(m("INST", "ANCE")).get(null)
    val objOne = singletonClass.getDeclaredMethod(m("obj", "One"))
    objOne.isAccessible = true
    println(objOne.invoke(singleton))

    val otherClass = Class.forName(m("com.example.Oth", "er"))
    val other = otherClass.getDeclaredConstructor().newInstance()
    val otherOne = otherClass.getDeclaredMethod(m("other", "One"))
    otherOne.isAccessible = true
    println(otherOne.invoke(other))

    val facade = Class.forName(m("com.example.Worker", "Kt"))
    fun topCall(name: String, vararg types: Class<*>, args: Array<Any?> = emptyArray()): Any? {
        val method = facade.getDeclaredMethod(name, *types)
        method.isAccessible = true
        return method.invoke(null, *args)
    }
    println(topCall(m("top", "One")))
    println(topCall(m("top", "Ext", "One"), String::class.java, args = arrayOf("xy")))
    println(topCall(m("top", "Internal", "One")))
    println(topCall(m("get", "Top", "Computed")))
    println(topCall(m("top", "Suspend", "One"), Continuation::class.java, args = arrayOf(cont)))
}
