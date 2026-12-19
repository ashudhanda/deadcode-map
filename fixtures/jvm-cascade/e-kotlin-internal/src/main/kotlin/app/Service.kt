package app

internal fun liveFn(): Int = shared() + 1

internal fun deadFn(): Int = helper() + 2
