val appName = "app"
include(appName)
project(":$appName").buildFileName = "${appName}.gradle.kts"
