
package com.example
import io.kotest.core.spec.style.FunSpec
class CalcSpec : FunSpec({
    test("adds") { check(specHelper() == 3) }
    test("subtracts") { check(2 - 1 == 1) }
}) {
    private fun specHelper(): Int = 1 + 2
}
