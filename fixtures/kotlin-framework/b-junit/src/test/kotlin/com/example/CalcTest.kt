
package com.example
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Nested
import org.junit.jupiter.api.TestFactory
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.MethodSource
import java.util.stream.Stream
class CalcTest {
    @BeforeEach fun setup() { setupHelper() }
    private fun setupHelper() {}
    @Test fun `adds numbers`() { check(addHelper() == 3) }
    private fun addHelper(): Int = 1 + 2
    @ParameterizedTest @MethodSource("cases")
    fun param(x: Int) { check(x > 0) }
    @TestFactory fun factory(): Stream<DynamicTest> = Stream.of(DynamicTest.dynamicTest("t") { check(true) })
    @Nested inner class Inner {
        @Test fun nestedTest() { check(nestedHelper() == 1) }
        private fun nestedHelper(): Int = 1
    }
    companion object {
        @JvmStatic fun cases(): Stream<Int> = Stream.of(1, 2)
    }
}
