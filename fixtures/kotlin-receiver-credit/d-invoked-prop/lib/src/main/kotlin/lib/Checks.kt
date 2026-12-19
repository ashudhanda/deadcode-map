package lib

internal val String.shoutCheck: () -> Boolean
    get() = { isNotEmpty() }

internal val String.deadCheck: () -> Boolean
    get() = { isEmpty() }
