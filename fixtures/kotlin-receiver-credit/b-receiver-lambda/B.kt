package b

class Worker {
    fun run(): Sequence<Int> = sequence {
        compute()?.let { yield(it) }
        yield(plain())
    }
    private fun compute(): Int? = 42
    private fun plain(): Int = 7
    private fun deadMember(): Int = 9
    fun useIt(): Sequence<Int> = run()
}

class Holder<T>(private val check: T.() -> Boolean) {
    fun test(obj: T): Boolean = obj.check()
    fun useIt(obj: T): Boolean = test(obj)
}

class DeadHolder(private val deadCheck: () -> Boolean) {
    fun useIt(): Boolean = true
}
