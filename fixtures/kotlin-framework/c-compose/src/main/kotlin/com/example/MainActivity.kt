
package com.example
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.Composable
import androidx.compose.ui.tooling.preview.Preview
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
class MainActivity : ComponentActivity() {
    override fun onCreate() { setContent { AppNav() } }
}
@Composable
fun AppNav() {
    val nav = rememberNavController()
    NavHost(nav, startDestination = "home") {
        composable("home") { HomeScreen() }
        composable("detail") { DetailScreen() }
    }
}
@Composable
fun HomeScreen() { HomeHeader() }
@Composable
private fun HomeHeader() { headerHelper() }
private fun headerHelper() {}
@Composable
fun DetailScreen() {}
@Preview
@Composable
fun HomePreview() { PreviewOnlyHelper() }
@Composable
private fun PreviewOnlyHelper() {}
@Composable
private fun DeadComposable() {}
private fun deadComposeHelper() {}
