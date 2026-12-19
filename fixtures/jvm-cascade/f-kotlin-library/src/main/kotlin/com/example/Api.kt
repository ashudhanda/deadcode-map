package com.example

public fun api(): Int = publicHelper() + 1

public fun publicHelper(): Int = 10

internal fun deadInternal(): Int = internalHelper() + 2

internal fun internalHelper(): Int = 20
