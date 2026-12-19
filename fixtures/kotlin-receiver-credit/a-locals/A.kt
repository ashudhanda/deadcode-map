package a

fun host(items: List<Int>): Int {
    fun helper(x: Int): Int = x + 1
    fun refHelper(x: Int): Int = x + 2
    fun deadLocal(x: Int): Int = x + 3
    fun write_(byte: Int): Int = byte
    fun write_(byte: UByte): Int = write_(byte.toInt())
    fun write_(text: String): Int = text.length
    fun deadWrite_(byte: Int): Int = byte
    var total = 0
    repeat(items.size) { total += helper(it) }
    total += write_(1)
    total += write_(2.toUByte())
    total += write_("abc")
    return items.sumOf(::refHelper) + total
}
