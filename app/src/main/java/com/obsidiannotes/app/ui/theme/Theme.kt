package com.obsidiannotes.app.ui.theme

import android.app.Activity
import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat

private val DarkColors = darkColorScheme(
    primary = MdDarkPrimary,
    secondary = MdDarkSecondary,
    background = MdDarkBackground,
    surface = MdDarkSurface,
    surfaceVariant = MdDarkSurfaceVariant,
    onPrimary = MdDarkBackground,
    onSecondary = MdDarkBackground,
    onBackground = MdOnDark,
    onSurface = MdOnDark,
    onSurfaceVariant = MdOnDarkMuted,
)

private val LightColors = lightColorScheme(
    primary = MdLightPrimary,
    secondary = MdLightSecondary,
    background = MdLightBackground,
    surface = MdLightSurface,
    surfaceVariant = MdLightSurfaceVariant,
    onPrimary = MdLightSurface,
    onSecondary = MdLightSurface,
    onBackground = MdOnLight,
    onSurface = MdOnLight,
    onSurfaceVariant = MdOnLightMuted,
)

@Composable
fun ObsidianNotesTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    dynamicColor: Boolean = false, // off by default to keep the Obsidian look
    content: @Composable () -> Unit,
) {
    val colors = when {
        dynamicColor && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> {
            val ctx = LocalContext.current
            if (darkTheme) dynamicDarkColorScheme(ctx) else dynamicLightColorScheme(ctx)
        }
        darkTheme -> DarkColors
        else -> LightColors
    }

    val view = LocalView.current
    if (!view.isInEditMode) {
        SideEffect {
            val window = (view.context as Activity).window
            window.statusBarColor = colors.background.toArgb()
            WindowCompat.getInsetsController(window, view).isAppearanceLightStatusBars = !darkTheme
        }
    }

    MaterialTheme(
        colorScheme = colors,
        typography = AppTypography,
        content = content,
    )
}
