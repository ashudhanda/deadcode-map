
package com.example
class Plain {
    fun live(): String = liveHelper()
    private fun liveHelper(): String = "l"
    private fun plainDead(): String = "dead"
}
