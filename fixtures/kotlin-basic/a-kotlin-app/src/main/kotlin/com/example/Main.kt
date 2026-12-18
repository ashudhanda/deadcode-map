package com.example

import com.example.math.Vec
import com.example.math.plus
import java.io.File
import java.time.LocalDate
import java.util.*
import java.util.HashMap as HMap
import java.util.UUID
import kotlin.math.abs

// Hand-written fixture for the Kotlin analyzer (not copied from any
// repo): planted dead items plus known live items, including the
// visibility, overload, operator-import and string-template traps.
// The Gradle mainClass names Launcher, so this file is an entry
// only through its top-level main function.

fun main() {
    println(usedHelper())
    println(Service().live())
    println(liveTopVal)
    println(File("data.txt").name)
    println(format("x"))
    println(formatTag())
    println("label=${templateLabel()}")
    val ref: () -> Int = ::refTarget
    println(ref())
    runTwice { println("twice") }
    println(withParam(21, 0))
    val v = Vec(1) + Vec(2)
    println(v.x)
    val p = Point(1, 2, "origin")
    val (px, py) = p
    println(px + py + p.doubledX())
    val g: Greeter = FriendlyGreeter()
    println(g.greet())
    println(Child().run())
    println(opsDemo())
}

/** The real app formats dates with [LocalDate]; the import is used only here. */
fun usedHelper(): Int = 1

private fun deadTopLevel(): Int = 42

private val deadTopVal = 3

private val liveTopVal = 4

internal fun internalDead(): Int = 7

fun publicDead(): Int = 9

private const val DEAD_CONST = 7

const val PUBLIC_CONST = 8

private fun recursiveDead(n: Int): Int = if (n <= 0) 0 else recursiveDead(n - 1)

private fun format(s: String): String = s

private fun format(a: String, b: String): String = a + b

private fun formatTag(): String = "main"

private fun cascadeOuter(): Int = cascadeInner()

private fun cascadeInner(): Int = 5

private fun templateLabel(): String = "live"

private fun refTarget(): Int = 6

private fun runTwice(block: () -> Unit) {
    block()
    block()
}

private fun withParam(used: Int, unusedParam: Int): Int = used * 2

private suspend fun suspendLive(): Int = 1

suspend fun entrySuspend(): Int = suspendLive()

private suspend fun suspendDead(): Int = 2

private inline fun inlineDead(): Int = 3

private val lazyDead: Int by lazy { 42 }

@Suppress("unused")
private val suppressedVal = 1

@Deprecated("use usedHelper instead")
private fun annotatedDead(): Int = 0
