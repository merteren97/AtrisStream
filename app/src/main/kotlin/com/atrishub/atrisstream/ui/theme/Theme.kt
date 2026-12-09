package com.atrishub.atrisstream.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/**
 * Theme 1: Obsidian & Ice — 10-foot Android TV color palette for AtrisStream.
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
    val AccentCyan = Color(0xFF38BDF8)
    val IceTintBg = Color(0xFF38BDF8).copy(alpha = 0.14f)
    val IceTintBorder = Color(0xFF38BDF8).copy(alpha = 0.40f)
    val SecondaryIndigo = Color(0xFF818CF8)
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
}

private val AtrisDarkColorScheme = darkColorScheme(
    primary = AtrisColors.AccentCyan,
    onPrimary = AtrisColors.PrimaryCtaInk,
    secondary = AtrisColors.SecondaryIndigo,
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

private val AtrisTypography = Typography(
    headlineLarge = TextStyle(
        fontSize = 32.sp,
        fontWeight = FontWeight.Bold,
        color = AtrisColors.TextPrimary,
        letterSpacing = (-0.5).sp
    ),
    headlineMedium = TextStyle(
        fontSize = 24.sp,
        fontWeight = FontWeight.Bold,
        color = AtrisColors.TextPrimary
    ),
    titleLarge = TextStyle(
        fontSize = 20.sp,
        fontWeight = FontWeight.SemiBold,
        color = AtrisColors.TextPrimary
    ),
    titleMedium = TextStyle(
        fontSize = 16.sp,
        fontWeight = FontWeight.SemiBold,
        color = AtrisColors.TextPrimary
    ),
    bodyLarge = TextStyle(
        fontSize = 15.sp,
        color = AtrisColors.TextPrimary,
        lineHeight = 22.sp
    ),
    bodyMedium = TextStyle(
        fontSize = 14.sp,
        color = AtrisColors.TextSecondary,
        lineHeight = 20.sp
    ),
    labelLarge = TextStyle(
        fontSize = 13.sp,
        fontWeight = FontWeight.SemiBold,
        color = AtrisColors.TextPrimary
    ),
    labelSmall = TextStyle(
        fontSize = 11.sp,
        fontWeight = FontWeight.Medium,
        color = AtrisColors.TextSecondary
    )
)

@Composable
fun AtrisStreamTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = AtrisDarkColorScheme,
        typography = AtrisTypography,
        content = content
    )
}
