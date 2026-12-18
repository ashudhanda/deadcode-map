package com.example

// This file is deliberately not valid Kotlin (the parameter list
// below is malformed), so the parser reports ERROR nodes and the
// file must fail open: no findings at all, not even for the
// planted dead private function.
fun classify(value: Any, : String = when (value) {
    is String -> "text"
    else -> "other"
}

private fun deadInBroken(): Int = 1
