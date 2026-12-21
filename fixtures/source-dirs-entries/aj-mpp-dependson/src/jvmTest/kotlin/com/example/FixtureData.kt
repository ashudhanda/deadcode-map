package com.example

object FixtureData {
    fun use() {
        Shared.testOnly()
    }

    fun unusedFixture() {
    }

    private fun deadFixture() {
    }
}
