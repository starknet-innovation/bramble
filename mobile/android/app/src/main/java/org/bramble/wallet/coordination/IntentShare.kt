package org.bramble.wallet.coordination

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.bramble.core.MultisigIntent
import org.bramble.core.NostrPublishPlan
import org.bramble.core.NostrShareOutcome
import org.bramble.core.RelayPolicy
import org.bramble.core.RelayStep
import java.util.concurrent.TimeUnit

// "Share securely with co-signers" (audit A6), twin of the iOS `CoordinationStore.share` and
// `RelayTransport.publish`: the core builds and counts every gift wrap; this moves the frames.
// [publish] takes any `NostrPublishPlan`, so a later share reuses it as is.

/**
 * "Share securely with co-signers" (`shareIntent`): the core gift-wraps [intent]'s package for
 * every saved co-signer, [publish] moves the wraps, and the core counts what the relays
 * accepted. Returns the extension's success copy; a share that reached only some co-signers
 * throws [Refusal] with its retry copy, and the core's refusals propagate.
 */
suspend fun CoordinationStore.share(intent: MultisigIntent): String =
    coroutineScope {
        val now = (System.currentTimeMillis() / MILLIS_PER_SECOND).toULong()
        val job =
            async(Dispatchers.IO) {
                val plan = core.shareMultisigIntent(intent.id, now)
                publish(plan, core.relayPolicy())
                plan.outcome()
            }
        shareJob = job
        try {
            shareResult(job.await())
        } finally {
            shareJob = null
        }
    }

/**
 * A share's result (`data-ms-share`): the success copy once every co-signer was reached; a partial
 * delivery is an error, with the extension's retry copy.
 */
internal fun shareResult(outcome: NostrShareOutcome): String {
    if (outcome.recipients < outcome.totalRecipients) {
        throw CoordinationStore.Refusal(
            "Reached ${outcome.recipients} of ${outcome.totalRecipients} co-signers. " +
                "Share again to retry the remaining delivery.",
        )
    }
    val template = if (outcome.recipients == 1u) MultisigCopy.intentsSharedOne else MultisigCopy.intentsSharedMany
    return IntentCardText.fill(template, "count" to outcome.recipients.toString())
}

/**
 * Publishes the core's gift wraps ([NostrPublishPlan], `publish_many`) to every relay at once; the
 * core counts what each accepted, read afterwards through `plan.outcome()`. Never throws for a
 * relay: one that fails simply accepted nothing. Cancelling the caller closes every socket.
 */
internal suspend fun publish(
    plan: NostrPublishPlan,
    policy: RelayPolicy,
) = coroutineScope {
    plan
        .relayUrls()
        .mapIndexed { index, url -> async(Dispatchers.IO) { runPublishRelay(plan, index.toUInt(), url, policy) } }
        .awaitAll()
}

/**
 * One wss socket for a publish: sends every EVENT frame once open, then hands each text frame to
 * the core until it finishes the relay, every wrap is durable (`returnWhenDurable`, so the other
 * relays close too), or the request times out.
 */
internal suspend fun runPublishRelay(
    plan: NostrPublishPlan,
    relay: UInt,
    url: String,
    policy: RelayPolicy,
) {
    if (!url.startsWith("wss://", ignoreCase = true)) return
    val done = CompletableDeferred<Unit>()
    val deadline =
        System.nanoTime() +
            TimeUnit.MILLISECONDS.toNanos(policy.connectTimeoutMs.toLong() + policy.requestTimeoutMs.toLong())
    val client =
        OkHttpClient
            .Builder()
            .connectTimeout(policy.connectTimeoutMs.toLong(), TimeUnit.MILLISECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .build()
    val socket =
        client.newWebSocket(
            Request.Builder().url(url).build(),
            object : WebSocketListener() {
                override fun onOpen(
                    webSocket: WebSocket,
                    response: Response,
                ) {
                    plan.eventFrames().forEach { webSocket.send(it) }
                }

                override fun onMessage(
                    webSocket: WebSocket,
                    text: String,
                ) {
                    if (plan.acceptFrame(relay, text) is RelayStep.Finish || plan.durable()) {
                        webSocket.close(NORMAL_CLOSURE, null)
                        done.complete(Unit)
                    }
                }

                override fun onClosed(
                    webSocket: WebSocket,
                    code: Int,
                    reason: String,
                ) {
                    done.complete(Unit)
                }

                override fun onFailure(
                    webSocket: WebSocket,
                    t: Throwable,
                    response: Response?,
                ) {
                    done.complete(Unit)
                }
            },
        )
    try {
        // Short slices, so another relay making every wrap durable ends this one too.
        while (!done.isCompleted && !plan.durable()) {
            val left = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime())
            if (left <= 0) break
            withTimeoutOrNull(minOf(left, DEADLINE_POLL_MS)) { done.await() }
        }
    } finally {
        socket.cancel()
        client.dispatcher.executorService.shutdown()
    }
}
