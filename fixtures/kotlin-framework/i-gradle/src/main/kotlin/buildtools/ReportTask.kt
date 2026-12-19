package buildtools

import org.gradle.api.DefaultTask
import org.gradle.api.tasks.CacheableTask
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.TaskAction

@CacheableTask
abstract class ReportTask : DefaultTask() {
    @get:Input
    abstract val title: String

    @TaskAction
    fun run() {
        helper()
    }

    private fun helper() {}

    private fun deadHelper() {}
}
