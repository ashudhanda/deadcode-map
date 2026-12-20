package com.example

import javafx.application.Application
import javafx.stage.Stage

class Boot : Application() {
    override fun start(stage: Stage) {
        Helper.help()
    }

    fun unusedPublic() {
    }

    private fun deadPrivate() {
    }
}
