package org.bramble.wallet

import java.net.HttpURLConnection

/**
 * Sends [body] as this connection's one POST body. Every body the app posts goes through here.
 *
 * The fixed length is what makes it once. Without it Android buffers the body, and when a reused
 * connection drops before the reply it sends the request again by itself, though the server may
 * have acted on the first copy: a signed request would go out twice and only the second answer
 * would be seen. With it a dropped connection throws, so the core judges the reply as lost.
 */
internal fun HttpURLConnection.postOnce(body: ByteArray) {
    doOutput = true
    setFixedLengthStreamingMode(body.size)
    outputStream.use { it.write(body) }
}
