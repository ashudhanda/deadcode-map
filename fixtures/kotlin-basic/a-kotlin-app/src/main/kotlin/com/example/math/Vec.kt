package com.example.math

class Vec(val x: Int)

operator fun Vec.plus(other: Vec): Vec = Vec(x + other.x)

operator fun Vec.minus(other: Vec): Vec = Vec(x - other.x)
