val liveScriptVal = runJob()

println(liveScriptVal)

fun runJob(): Int = 1

fun scriptPublicDead(): Int = 2

private fun deadScriptHelper(): Int = 3
