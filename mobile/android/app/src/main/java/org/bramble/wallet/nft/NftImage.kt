package org.bramble.wallet.nft

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.bramble.core.HttpMethod
import org.bramble.core.HttpRequest
import org.bramble.core.NftGalleryItem
import org.bramble.core.rpcLimits
import org.bramble.wallet.design.BrambleIcon
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleRadius
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.portfolio.PortfolioTransport

private const val BYTE_LIMIT = 4 * 1024 * 1024
private const val THUMBNAIL_EDGE = 1024
private val sourceEdges = 1..4096
private val successfulStatuses = 200..299
private val rasterFormats = setOf("image/png", "image/jpeg", "image/gif", "image/webp")

/** Load unsolicited HTTPS art on demand and give only raster thumbnails to Compose. */
@Composable
internal fun NftImage(
    item: NftGalleryItem,
    transport: PortfolioTransport,
) {
    var requested by remember(item.image) { mutableStateOf(false) }
    var image by remember(item.image) { mutableStateOf<Bitmap?>(null) }
    var finished by remember(item.image) { mutableStateOf(false) }
    LaunchedEffect(item.image, requested) {
        if (requested || item.image.startsWith("data:image/")) {
            image = readRaster(item.image, transport)
            finished = true
        }
    }
    val bitmap = image
    if (bitmap != null) {
        Image(bitmap.asImageBitmap(), contentDescription = null, modifier = Modifier.fillMaxWidth())
    } else {
        val skin = LocalSkin.current
        Box(
            Modifier
                .fillMaxWidth()
                .background(
                    skin.panel,
                    RoundedCornerShape(BrambleRadius.md),
                ).padding(BrambleSpace.xl),
            contentAlignment = Alignment.Center,
        ) { BrambleIcon(BrambleIconName.IMAGE, skin.muted) }
        when {
            item.artUnavailable || finished -> StatusLine("Art unavailable")
            requested -> CircularProgressIndicator(color = skin.accent)
            item.image.startsWith("https://") -> PillButton("Show art", kind = PillKind.SECONDARY) { requested = true }
        }
    }
}

private suspend fun readRaster(
    uri: String,
    transport: PortfolioTransport,
): Bitmap? =
    withContext(Dispatchers.Default) {
        val bytes =
            when {
                uri.startsWith("https://") -> {
                    val outcome =
                        transport.perform(
                            HttpRequest(
                                HttpMethod.GET,
                                uri,
                                emptyList(),
                                null,
                                BYTE_LIMIT.toULong(),
                                rpcLimits().deadlineMs,
                            ),
                        )
                    outcome.body?.takeIf { outcome.status.toInt() in successfulStatuses }
                }

                uri.startsWith("data:image/") &&
                    uri.length <= BYTE_LIMIT * 2 &&
                    uri.substringBefore(',').endsWith(";base64") -> {
                    runCatching { Base64.decode(uri.substringAfter(',', ""), Base64.DEFAULT) }.getOrNull()
                }

                else -> {
                    null
                }
            }
        bytes?.takeIf { it.size <= BYTE_LIMIT }?.let(::decodeRaster)
    }

private fun decodeRaster(bytes: ByteArray): Bitmap? {
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    if (options.outMimeType !in rasterFormats ||
        options.outWidth !in sourceEdges ||
        options.outHeight !in sourceEdges
    ) {
        return null
    }
    var scale = 1
    val edge = maxOf(options.outWidth, options.outHeight)
    while (edge / scale > THUMBNAIL_EDGE) scale *= 2
    options.inSampleSize = scale
    options.inJustDecodeBounds = false
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
}
