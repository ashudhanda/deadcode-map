package f

class Projection(val typeName: String)

private val Projection.label: String
    get() = typeName

private val Projection.deadLabel: String
    get() = "dead"

fun labels(items: List<Projection>): List<String> = items.map(Projection::label)
