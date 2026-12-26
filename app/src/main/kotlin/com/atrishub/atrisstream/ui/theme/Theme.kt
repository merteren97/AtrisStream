package com.atrishub.atrisstream.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import com.atrishub.atrisstream.core.model.AtrisAccentSpec
import com.atrishub.atrisstream.core.model.AtrisAccentThemes

/**
 * Obsidian & Ice — 10-foot Android TV color palette for AtrisStream with reactive accent themes.
 */
object AtrisColors {
    val Background = Color(0xFF08090C)
    val RailSurface = Color(0xFF0B0C10)
    val Surface = Color(0xFF111318)
    val ElevatedCard = Color(0xFF171A21)
    val ActiveControl = Color(0xFF1F242E)
    val CardBorder = Color.White.copy(alpha = 0.09f)
    val GlassFill = Color.White.copy(alpha = 0.06f)
    val GlassBorder = Color.White.copy(alpha = 0.12f)

    var AccentCyan: Color by mutableStateOf(Color(0xFF38BDF8))
        private set
    var IceTintBg: Color by mutableStateOf(Color(0xFF38BDF8).copy(alpha = 0.14f))
        private set
    var IceTintBorder: Color by mutableStateOf(Color(0xFF38BDF8).copy(alpha = 0.42f))
        private set
    var SecondaryIndigo: Color by mutableStateOf(Color(0xFF818CF8))
        private set

    val TextPrimary = Color(0xFFF8FAFC)
    val TextSecondary = Color(0xFF8B95A7)
    val PrimaryCtaFill = Color(0xFFF8FAFC)
    val PrimaryCtaInk = Color(0xFF090B10)
    val SavedEmerald = Color(0xFF6EE7B7)
    val SavedEmeraldBg = Color(0xFF34D399).copy(alpha = 0.13f)
    val SavedEmeraldBorder = Color(0xFF34D399).copy(alpha = 0.30f)
    val Success = SavedEmerald
    val Error = Color(0xFFEF4444)
    val Warning = Color(0xFFF59E0B)

    internal fun applyAccent(spec: AtrisAccentSpec) {
        val primary = Color(spec.primaryArgb.toInt())
        val secondary = Color(spec.secondaryArgb.toInt())
        if (AccentCyan == primary && SecondaryIndigo == secondary) return
        AccentCyan = primary
        IceTintBg = primary.copy(alpha = 0.14f)
        IceTintBorder = primary.copy(alpha = 0.42f)
        SecondaryIndigo = secondary
    }
}

val LocalAtrisAccent = compositionLocalOf { AtrisAccentThemes.CYAN }

private val AtrisTypography = Typography(
    headlineLarge = TextStyle(
        fontSize = 34.sp,
        fontWeight = FontWeight.Bold,
        color = AtrisColors.TextPrimary,
        letterSpacing = (-0.5).sp
    ),
    headlineMedium = TextStyle(
        fontSize = 26.sp,
        fontWeight = FontWeight.Bold,
        color = AtrisColors.TextPrimary
    ),
    titleLarge = TextStyle(
        fontSize = 20.sp,
        fontWeight = FontWeight.SemiBold,
        color = AtrisColors.TextPrimary
    ),
    titleMedium = TextStyle(
        fontSize = 17.sp,
        fontWeight = FontWeight.SemiBold,
        color = AtrisColors.TextPrimary
    ),
    bodyLarge = TextStyle(
        fontSize = 16.sp,
        color = AtrisColors.TextPrimary,
        lineHeight = 23.sp
    ),
    bodyMedium = TextStyle(
        fontSize = 14.sp,
        color = AtrisColors.TextSecondary,
        lineHeight = 20.sp
    ),
    labelLarge = TextStyle(
        fontSize = 14.sp,
        fontWeight = FontWeight.SemiBold,
        color = AtrisColors.TextPrimary
    ),
    labelSmall = TextStyle(
        fontSize = 12.sp,
        fontWeight = FontWeight.Medium,
        color = AtrisColors.TextSecondary
    )
)

@Composable
fun AtrisStreamTheme(
    accentThemeId: String = AtrisAccentThemes.CYAN.id,
    content: @Composable () -> Unit
) {
    val accentSpec = remember(accentThemeId) {
        AtrisAccentThemes.resolve(accentThemeId).also { AtrisColors.applyAccent(it) }
    }

    val colorScheme = remember(accentSpec) {
        darkColorScheme(
            primary = Color(accentSpec.primaryArgb.toInt()),
            onPrimary = AtrisColors.PrimaryCtaInk,
            secondary = Color(accentSpec.secondaryArgb.toInt()),
            onSecondary = AtrisColors.PrimaryCtaInk,
            background = AtrisColors.Background,
            onBackground = AtrisColors.TextPrimary,
            surface = AtrisColors.Surface,
            onSurface = AtrisColors.TextPrimary,
            surfaceVariant = AtrisColors.ElevatedCard,
            onSurfaceVariant = AtrisColors.TextSecondary,
            error = AtrisColors.Error,
            onError = AtrisColors.TextPrimary
        )
    }

    CompositionLocalProvider(LocalAtrisAccent provides accentSpec) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = AtrisTypography,
            content = content
        )
    }
}
