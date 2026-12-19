package com.atrishub.atrisstream.feature.player

import android.graphics.BitmapFactory
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import kotlin.math.floor
import kotlin.math.roundToInt

/**
 * Pure geometry describing letterbox/pillarbox margins for a video inside a viewport.
 */
data class AmbientBarGeometry(
    val isVertical: Boolean,
    val barSizePx: Int
)

/**
 * Computes whether pillarbox (vertical) or letterbox (horizontal) bars exist for [videoAspect]
 * inside a [containerWidth] x [containerHeight] viewport.
 * Returns null if the video fills the viewport or dimensions are invalid.
 */
fun computeAmbientBarGeometry(
    containerWidth: Float,
    containerHeight: Float,
    videoAspect: Float
): AmbientBarGeometry? {
    if (containerWidth <= 0f || containerHeight <= 0f || videoAspect <= 0f || !videoAspect.isFinite()) {
        return null
    }
    val containerAspect = containerWidth / containerHeight
    val isVertical = containerAspect > videoAspect
    val rawSize = if (isVertical) {
        (containerWidth - containerHeight * videoAspect) / 2f
    } else {
        (containerHeight - containerWidth / videoAspect) / 2f
    }
    val sizePx = floor(rawSize).toInt()
    return if (sizePx > 1) AmbientBarGeometry(isVertical = isVertical, barSizePx = sizePx) else null
}

/**
 * Low-RAM-safe ambient edge bars.
 *
 * Uses NO `RenderEffect` blur, NO continuous `PixelCopy`, and NO per-frame allocations.
 * When enabled on non-low-RAM TVs, samples a single <= 32x32 artwork thumbnail once per episode
 * on [Dispatchers.IO] and draws subtle static edge gradients inside the letterbox/pillarbox margins.
 */
@Composable
fun PlayerAmbientBars(
    enabled: Boolean,
    isLowRamDevice: Boolean,
    artworkUrl: String?,
    videoAspectRatio: Float,
    aspectMode: PlayerAspectMode,
    accentColor: Color,
    okHttpClient: OkHttpClient,
    modifier: Modifier = Modifier
) {
    if (!enabled || isLowRamDevice || aspectMode != PlayerAspectMode.FIT || videoAspectRatio <= 0f) {
        return
    }

    var palette by remember(artworkUrl, accentColor) {
        val fallback = AmbientPalette(
            start = accentColor.copy(alpha = 0.24f),
            end = accentColor.copy(alpha = 0.14f)
        )
        mutableStateOf(fallback)
    }

    LaunchedEffect(artworkUrl, accentColor) {
        if (artworkUrl.isNullOrBlank()) return@LaunchedEffect
        val sampled = withContext(Dispatchers.IO) {
            sampleArtworkPalette(okHttpClient, artworkUrl)
        }
        if (sampled != null) {
            palette = sampled
        }
    }

    Canvas(modifier = modifier.fillMaxSize()) {
        val geometry = computeAmbientBarGeometry(size.width, size.height, videoAspectRatio)
            ?: return@Canvas
        val barSize = geometry.barSizePx.toFloat().coerceAtLeast(0f)
        if (barSize <= 1f) return@Canvas

        if (geometry.isVertical) {
            // Left pillarbox bar
            drawRect(
                brush = Brush.horizontalGradient(
                    colors = listOf(Color(0xB3000000), palette.start),
                    startX = 0f,
                    endX = barSize
                ),
                topLeft = Offset.Zero,
                size = Size(barSize, size.height)
            )
            // Right pillarbox bar
            val rightX = size.width - barSize
            drawRect(
                brush = Brush.horizontalGradient(
                    colors = listOf(palette.end, Color(0xB3000000)),
                    startX = rightX,
                    endX = size.width
                ),
                topLeft = Offset(rightX, 0f),
                size = Size(barSize, size.height)
            )
        } else {
            // Top letterbox bar
            drawRect(
                brush = Brush.verticalGradient(
                    colors = listOf(Color(0xB3000000), palette.start),
                    startY = 0f,
                    endY = barSize
                ),
                topLeft = Offset.Zero,
                size = Size(size.width, barSize)
            )
            // Bottom letterbox bar
            val bottomY = size.height - barSize
            drawRect(
                brush = Brush.verticalGradient(
                    colors = listOf(palette.end, Color(0xB3000000)),
                    startY = bottomY,
                    endY = size.height
                ),
                topLeft = Offset(0f, bottomY),
                size = Size(size.width, barSize)
            )
        }
    }
}

private data class AmbientPalette(
    val start: Color,
    val end: Color
)

private fun sampleArtworkPalette(okHttpClient: OkHttpClient, url: String): AmbientPalette? {
    return runCatching {
        val request = Request.Builder().url(url).get().build()
        okHttpClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) return@use null
            val bytes = response.body?.bytes() ?: return@use null
            if (bytes.isEmpty() || bytes.size > 2 * 1024 * 1024) return@use null

            val boundsOpts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, boundsOpts)
            if (boundsOpts.outWidth <= 0 || boundsOpts.outHeight <= 0) return@use null

            var sampleSize = 1
            while (boundsOpts.outWidth / sampleSize > 32 || boundsOpts.outHeight / sampleSize > 32) {
                sampleSize *= 2
            }

            val decodeOpts = BitmapFactory.Options().apply {
                inSampleSize = sampleSize
                inPreferredConfig = android.graphics.Bitmap.Config.RGB_565
            }
            val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts)
                ?: return@use null
            try {
                val w = bitmap.width
                val h = bitmap.height
                if (w <= 0 || h <= 0) return@use null

                var leftR = 0L; var leftG = 0L; var leftB = 0L; var leftCount = 0
                var rightR = 0L; var rightG = 0L; var rightB = 0L; var rightCount = 0
                val midX = (w / 2).coerceAtLeast(1)

                for (y in 0 until h) {
                    for (x in 0 until w) {
                        val px = bitmap.getPixel(x, y)
                        val r = (px shr 16) and 0xFF
                        val g = (px shr 8) and 0xFF
                        val b = px and 0xFF
                        if (x < midX) {
                            leftR += r; leftG += g; leftB += b; leftCount++
                        } else {
                            rightR += r; rightG += g; rightB += b; rightCount++
                        }
                    }
                }
                if (leftCount == 0 || rightCount == 0) return@use null

                val startColor = Color(
                    red = (leftR.toFloat() / leftCount).roundToInt().coerceIn(0, 255),
                    green = (leftG.toFloat() / leftCount).roundToInt().coerceIn(0, 255),
                    blue = (leftB.toFloat() / leftCount).roundToInt().coerceIn(0, 255),
                    alpha = 88
                )
                val endColor = Color(
                    red = (rightR.toFloat() / rightCount).roundToInt().coerceIn(0, 255),
                    green = (rightG.toFloat() / rightCount).roundToInt().coerceIn(0, 255),
                    blue = (rightB.toFloat() / rightCount).roundToInt().coerceIn(0, 255),
                    alpha = 88
                )
                AmbientPalette(start = startColor, end = endColor)
            } finally {
                bitmap.recycle()
            }
        }
    }.getOrNull()
}
