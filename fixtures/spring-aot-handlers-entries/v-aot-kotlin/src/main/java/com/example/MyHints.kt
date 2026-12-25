package com.example
import org.springframework.aot.hint.RuntimeHints
import org.springframework.aot.hint.RuntimeHintsRegistrar
class MyHints : RuntimeHintsRegistrar {
    override fun registerHints(hints: RuntimeHints, classLoader: ClassLoader) {
        println(Helper().greet())
    }
    fun unusedPublic(): String = "x"
    private fun deadPrivate(): String = "y"
}
