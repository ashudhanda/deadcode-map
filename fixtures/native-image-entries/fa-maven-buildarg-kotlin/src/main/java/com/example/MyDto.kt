package com.example
class MyDto {
    private var name: String = ""
    fun getName(): String = name
    fun setName(value: String) { name = value }
    fun unusedPublic(): String = Helper().greet()
    private fun secret(): String = "s"
    private fun deadPrivate(): String = "y"
}
