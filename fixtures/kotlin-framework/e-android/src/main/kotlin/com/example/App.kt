
package com.example
import android.app.Application
import dagger.hilt.android.HiltAndroidApp
import dagger.hilt.android.AndroidEntryPoint
import androidx.activity.ComponentActivity
import javax.inject.Inject
@HiltAndroidApp
class MyApp : Application()
@AndroidEntryPoint
class MainActivity : ComponentActivity() {
    @Inject lateinit var repo: UserRepo
    override fun onCreate() { repo.load() }
}
class UserRepo @Inject constructor() {
    fun load(): String = loadHelper()
    private fun loadHelper(): String = "l"
    private fun deadRepoHelper(): String = "dead"
}
class HomeViewModel {
    fun state(): String = stateHelper()
    private fun stateHelper(): String = "s"
    private fun deadVmHelper(): String = "dead"
}
class SyncService {
    fun start(): String = startHelper()
    private fun startHelper(): String = "s"
    private fun deadServiceHelper(): String = "dead"
}
