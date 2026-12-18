package com.example

class Child : Base() {
    override val baseProp: Int = 7

    fun readSuper(): Int = super.baseProp
}
