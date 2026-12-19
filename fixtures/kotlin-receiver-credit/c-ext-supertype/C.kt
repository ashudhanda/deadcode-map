package c

sealed class Directive {
    abstract fun render(): String
    class Year : Directive() {
        override fun render(): String = helper()
    }
    class Dead : Directive() {
        override fun render(): String = "dead"
    }
}

private fun Directive.helper(): String = "helped"
private fun Directive.deadHelper(): String = "dead"

fun useIt(d: Directive): String = d.render()
