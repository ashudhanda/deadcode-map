package com.example

class ServiceTest {
    fun testLive() {
        val s = Service()
        check(s.live() == 7)
        check(testHelper() == 1)
    }

    private fun testHelper(): Int = 1

    private fun deadInTest(): Int = 2
}
