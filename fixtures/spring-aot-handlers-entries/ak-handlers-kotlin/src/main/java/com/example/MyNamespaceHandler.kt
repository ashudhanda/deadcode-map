package com.example
import org.springframework.beans.factory.xml.NamespaceHandlerSupport
import org.springframework.beans.factory.xml.ParserContext
import org.w3c.dom.Element
class MyNamespaceHandler : NamespaceHandlerSupport() {
    override fun init() {
        println(Helper().greet())
    }
    fun parse(element: Element, parserContext: ParserContext): Any? = null
    fun unusedPublic(): String = "x"
    private fun deadPrivate(): String = "y"
}
