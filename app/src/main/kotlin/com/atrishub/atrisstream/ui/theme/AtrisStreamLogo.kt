package com.atrishub.atrisstream.ui.theme

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp
import com.atrishub.atrisstream.core.model.AtrisAccentSpec

private const val LEFT_WING_PATH =
    "M8730 2659 l0 -675 -38 -57 c-21 -31 -56 -86 -77 -122 -40 -68 -48 -81 -192 -305 -49 -77 -109 -173 -132 -213 -24 -41 -84 -136 -134 -212 -51 -76 -119 -182 -152 -235 -33 -53 -90 -143 -126 -199 -37 -57 -85 -134 -108 -172 -23 -38 -70 -113 -104 -166 -34 -53 -113 -177 -176 -275 -113 -177 -193 -303 -265 -418 -21 -33 -91 -143 -155 -245 -167 -263 -337 -533 -495 -786 -28 -43 -89 -140 -137 -214 -47 -75 -96 -155 -108 -178 -12 -23 -30 -48 -41 -54 -11 -7 -20 -17 -20 -23 0 -5 -30 -57 -66 -115 -37 -58 -105 -168 -152 -245 -47 -77 -111 -178 -142 -225 -32 -47 -88 -134 -125 -195 -38 -60 -102 -160 -142 -222 -65 -99 -78 -113 -107 -119 -47 -8 -1383 -1 -1392 8 -4 4 4 25 18 45 14 21 60 94 102 163 43 69 87 139 98 155 11 17 71 113 134 215 62 102 145 235 184 295 181 282 326 511 401 635 46 74 124 198 174 275 50 77 115 181 145 230 29 50 83 135 120 190 58 88 174 273 254 405 15 25 59 95 99 156 40 60 86 131 102 158 112 177 363 572 431 678 35 54 71 112 80 130 9 18 67 110 129 203 157 239 210 328 197 333 -6 2 -48 26 -94 54 -46 28 -126 75 -178 103 -235 129 -301 166 -395 220 -155 91 -222 128 -330 184 -55 29 -101 54 -104 57 -2 2 43 26 100 53 57 27 216 103 353 170 137 66 250 121 252 121 2 0 108 51 236 114 128 62 361 175 518 251 440 212 959 464 1235 599 277 136 295 144 313 145 9 1 12 -140 12 -675z"
private const val ECHO_PRISM_PATH =
    "M846 1538 C846 1516 870 1502 889 1513 L1106 1638 C1125 1649 1125 1677 1106 1688 L889 1813 C870 1824 846 1810 846 1788 Z"
private const val FRONT_PRISM_PATH =
    "M760 1582 C760 1560 784 1546 803 1557 L1020 1682 C1039 1693 1039 1721 1020 1732 L803 1857 C784 1868 760 1854 760 1832 Z"
private const val INNER_CHEVRON_PATH =
    "M808 1634 L934 1707 L808 1780"

/**
 * V4 Prism Motion AtrisStream logo rendered natively in Compose with live accent theme gradients.
 */
@Composable
fun AtrisStreamLogo(
    modifier: Modifier = Modifier,
    accent: AtrisAccentSpec = LocalAtrisAccent.current,
    showTile: Boolean = true
) {
    val leftWingPath = remember { PathParser().parsePathString(LEFT_WING_PATH).toPath() }
    val echoPath = remember { PathParser().parsePathString(ECHO_PRISM_PATH).toPath() }
    val frontPath = remember { PathParser().parsePathString(FRONT_PRISM_PATH).toPath() }
    val chevronPath = remember { PathParser().parsePathString(INNER_CHEVRON_PATH).toPath() }

    val tileModifier = if (showTile) {
        modifier.clip(RoundedCornerShape(10.dp))
    } else {
        modifier
    }

    Canvas(modifier = tileModifier) {
        val uniformScale = minOf(size.width, size.height) / 1024f

        if (showTile) {
            drawRect(
                brush = Brush.radialGradient(
                    colorStops = arrayOf(
                        0.0f to Color(accent.tileTintArgb.toInt()),
                        0.68f to Color(0xFF0A0D14),
                        1.0f to Color(0xFF05070C)
                    ),
                    center = Offset(size.width * 0.28f, size.height * 0.22f),
                    radius = size.maxDimension * 0.82f
                )
            )
        }

        withTransform({
            scale(uniformScale, uniformScale, pivot = Offset.Zero)
            if (showTile) {
                translate(178f, 206f)
                scale(0.90f, 0.90f, pivot = Offset.Zero)
            } else {
                translate(128f, 158f)
                scale(1.04f, 1.04f, pivot = Offset.Zero)
            }
            translate(-394f, -1205f)
        }) {
            withTransform({
                translate(0f, 1559f)
                scale(0.1f, -0.1f, pivot = Offset.Zero)
            }) {
                drawPath(
                    path = leftWingPath,
                    brush = Brush.linearGradient(
                        colors = listOf(Color(0xFFFFFFFF), Color(0xFFDCE8F8)),
                        start = Offset(3940f, 3334f),
                        end = Offset(8742f, -1082f)
                    )
                )
            }

            drawPath(
                path = echoPath,
                color = Color(accent.echoColorArgb.toInt()).copy(alpha = 0.54f)
            )

            drawPath(
                path = frontPath,
                brush = Brush.linearGradient(
                    colorStops = arrayOf(
                        0.0f to Color(accent.frontGradStartArgb.toInt()),
                        0.5f to Color(accent.frontGradMidArgb.toInt()),
                        1.0f to Color(accent.frontGradEndArgb.toInt())
                    ),
                    start = Offset(760f, 1552f),
                    end = Offset(1034f, 1862f)
                )
            )

            drawPath(
                path = chevronPath,
                color = Color.White.copy(alpha = 0.48f),
                style = Stroke(
                    width = 22f,
                    cap = StrokeCap.Round,
                    join = StrokeJoin.Round
                )
            )
        }
    }
}
