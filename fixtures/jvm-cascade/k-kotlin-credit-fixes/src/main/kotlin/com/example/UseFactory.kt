package com.example

import com.example.internal.*

fun useFactory(): String = MakeThing() + Circle().label
