package com.nexus.assistant.v2.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

val NexusBg = Color(0xFF0B0F14)
val NexusSurface = Color(0xFF121821)
val NexusSurfaceHigh = Color(0xFF19222E)
val NexusTeal = Color(0xFF19E6D4)
val NexusTealDim = Color(0xFF0D9488)
val NexusAmber = Color(0xFFFFB020)
val NexusDanger = Color(0xFFFF5C5C)
val NexusText = Color(0xFFE6EDF5)
val NexusTextMuted = Color(0xFF8B9AAF)
val NexusOutline = Color(0xFF233042)

private val NexusDarkColorScheme = darkColorScheme(
    primary = NexusTeal,
    onPrimary = Color(0xFF04201E),
    primaryContainer = Color(0xFF0B3A37),
    onPrimaryContainer = NexusTeal,
    secondary = NexusAmber,
    onSecondary = Color(0xFF221600),
    background = NexusBg,
    onBackground = NexusText,
    surface = NexusSurface,
    onSurface = NexusText,
    surfaceVariant = NexusSurfaceHigh,
    onSurfaceVariant = NexusTextMuted,
    error = NexusDanger,
    onError = Color.White,
    outline = NexusOutline,
)

@Composable
fun NexusTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = NexusDarkColorScheme,
        content = content,
    )
}
