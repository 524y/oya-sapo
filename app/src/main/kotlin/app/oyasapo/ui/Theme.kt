package app.oyasapo.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

// 閲覧ページ(web/src/style.css)と同じ配色
private val LightColors = lightColorScheme(
    primary = Color(0xFF1F5F5B),
    onPrimary = Color.White,
    background = Color(0xFFF4F6F5),
    onBackground = Color(0xFF1B2523),
    surface = Color(0xFFF4F6F5),
    onSurface = Color(0xFF1B2523),
    onSurfaceVariant = Color(0xFF55635F),
    error = Color(0xFFB3261E),
    onError = Color.White,
)
private val DarkColors = darkColorScheme(
    primary = Color(0xFF7FD0C8),
    onPrimary = Color(0xFF0D2422),
    background = Color(0xFF131817),
    onBackground = Color(0xFFE8EEEC),
    surface = Color(0xFF131817),
    onSurface = Color(0xFFE8EEEC),
    onSurfaceVariant = Color(0xFFA3B1AD),
    error = Color(0xFFFF8F87),
    onError = Color(0xFF3A0905),
)

@Composable
fun OyaSapoTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = if (isSystemInDarkTheme()) DarkColors else LightColors) {
        Surface(content = content)
    }
}
