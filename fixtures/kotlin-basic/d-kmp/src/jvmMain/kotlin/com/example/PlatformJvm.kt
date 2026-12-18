package com.example

actual fun platformName(): String = "JVM"

actual val platformVersion: String = "1.0"

actual fun unusedPlatform(): String = "unused"

private fun deadJvm(): Int = 3
