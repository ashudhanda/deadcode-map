package com.example

// No top-level main here: this file is an entry only because the
// Gradle application mainClass names com.example.Launcher.
object Launcher {
    @JvmStatic
    fun main(args: Array<String>) {
        println(args.size + launcherHelper())
    }
}

private fun launcherHelper(): Int = 1

private fun launcherDead(): Int = 2
