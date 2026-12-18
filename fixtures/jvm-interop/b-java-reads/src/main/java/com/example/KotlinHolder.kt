package com.example

val ktTopVal: Int = 1

val ktTopDead: Int = 2

class KotlinHolder {
    val ktProp: Int = 3
    val ktDeadProp: Int = 4
    var ktMutable: Int = 5

    companion object {
        @JvmField
        val ktCompanion: Int = 6

        val ktCompanionProp: Int = 10

        val ktCompanionDead: Int = 7
    }
}

object KtSingleton {
    val ktSingletonProp: Int = 8
    val ktSingletonDead: Int = 9
}
