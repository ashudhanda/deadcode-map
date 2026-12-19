package g

external object TzModule

private val tzKeepAlive = TzModule

object PlainModule

private val plainDead = PlainModule

fun useIt(): Boolean = true
