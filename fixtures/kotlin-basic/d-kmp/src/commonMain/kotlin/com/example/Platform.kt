package com.example

expect fun platformName(): String

expect val platformVersion: String

expect fun unusedPlatform(): String

fun greet(): String = "Hello from " + platformName() + " " + platformVersion

private fun deadCommon(): Int = 1

private val deadCommonVal = 2
