package org.bramble.wallet

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.bramble.core.DeploymentState
import org.bramble.core.NetworkInfo
import org.bramble.core.deploymentStatusRequest
import org.bramble.core.judgeDeploymentStatus
import org.bramble.core.rpcBalanceRequest
import org.bramble.core.rpcChainIdRequest
import org.bramble.core.rpcParseBalance
import org.bramble.core.rpcVerifyChainId
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import javax.net.ssl.HttpsURLConnection

/**
 * Moves one JSON-RPC body to an endpoint and returns the reply, throwing on any transport failure.
 * The app uses [RpcClient.https]; instrumented tests pass an offline fixture node, so the core
 * judges fixture replies exactly as live ones. Implementations must post a [write] at most once.
 */
fun interface RpcPost {
    /** Posts [body] to [url]; a [write] is a signed transaction and is never retried here. */
    fun post(
        url: URL,
        body: String,
        write: Boolean,
    ): String
}

/**
 * A write answered with a non-200 HTTP [status]; [body] is its reply text (empty past the bound).
 * The core judges it (a gateway's coded refusal or a 429 proves nothing was sent), so the send
 * driver reports it as `StepReply.Rpc` with the status and URL rather than a transport failure.
 */
class RefusedWriteException(
    val status: Int,
    val body: String,
) : IOException("http $status")

/**
 * Moves JSON-RPC bytes for the Rust core, which builds every request and judges every response.
 * HTTPS only (the manifest also forbids cleartext); an endpoint is trusted only after it proves
 * it serves the expected chain, and failures fall through to the next bundled endpoint. A response
 * body is read up to [MAX_RESPONSE_BYTES] and refused beyond it, so a hostile endpoint cannot make
 * the app buffer an unbounded body before the core judges it. [post] is the one HTTP path: the
 * send driver (`send/SendDriver.kt`) moves every plan step through it too.
 */
class RpcClient(
    /** How bytes move: HTTPS in the app ([https]), a fixture node in instrumented tests. */
    val transport: RpcPost = https,
) {
    /**
     * Base-unit balances of [network]'s tokens for [account], by symbol, from the first bundled
     * endpoint that proves the chain and answers every read. Throws when no endpoint does.
     */
    suspend fun balances(
        account: String,
        network: NetworkInfo,
    ): Map<String, String> =
        withContext(Dispatchers.IO) {
            network.rpcUrls.firstNotNullOfOrNull { url ->
                runCatching { balancesAt(URL(url), account, network) }.getOrNull()
            } ?: error("no endpoint reachable")
        }

    private fun balancesAt(
        url: URL,
        account: String,
        network: NetworkInfo,
    ): Map<String, String> {
        check(rpcVerifyChainId(transport.post(url, rpcChainIdRequest(1u), false), 1u, network.network)) {
            "wrong chain"
        }
        return network.tokens
            .mapIndexed { offset, token ->
                val id = (offset + 2).toULong()
                val body = transport.post(url, rpcBalanceRequest(id, token.address, account), false)
                token.symbol to rpcParseBalance(body, id)
            }.toMap()
    }

    /**
     * The core's judgement of whether [account] is deployed, from the first endpoint that proves
     * [network]'s chain; `UNKNOWN` when none answers, so the Deploy account screen quotes anyway
     * and the privacy gates ask again. Never throws.
     */
    suspend fun deploymentState(
        account: String,
        network: NetworkInfo,
    ): DeploymentState =
        withContext(Dispatchers.IO) {
            val request = deploymentStatusRequest(DEPLOYMENT_REQUEST_ID, account)
            val judged =
                request?.let { body ->
                    network.rpcUrls.firstNotNullOfOrNull { url ->
                        runCatching { deploymentAt(URL(url), body, network) }.getOrNull()
                    }
                }
            judged ?: DeploymentState.UNKNOWN
        }

    /** Proves [url] serves [network]'s chain, then has the core judge its deployment-status reply. */
    private fun deploymentAt(
        url: URL,
        request: String,
        network: NetworkInfo,
    ): DeploymentState {
        check(rpcVerifyChainId(transport.post(url, rpcChainIdRequest(1u), false), 1u, network.network)) {
            "wrong chain"
        }
        return judgeDeploymentStatus(transport.post(url, request, false), DEPLOYMENT_REQUEST_ID)
    }

    /** The one bounded HTTPS path every JSON-RPC byte in the app goes through. */
    companion object {
        /** 64 KiB, the core's `MAX_RESPONSE_BYTES` (`maxRpcResponseBytes()`): far above any reply. */
        const val MAX_RESPONSE_BYTES = 64 * 1024
        private const val TIMEOUT_MS = 15_000

        /** The deployment-status read's id, after the chain-id request's id 1. */
        private const val DEPLOYMENT_REQUEST_ID: ULong = 2u

        /** The app's transport: [post] over HTTPS, bounded to [MAX_RESPONSE_BYTES]. */
        val https: RpcPost = RpcPost { url, body, write -> post(url, body, write) }
        private const val READ_CHUNK_BYTES = 8 * 1024
        private const val HTTP_TOO_MANY = 429
        private const val NANOS_PER_MS = 1_000_000L

        /**
         * POSTs one JSON-RPC [body] and returns the reply, bounded to [maxBytes] (the core's
         * `RpcRequest.maxResponseBytes` for a sans-IO read; [MAX_RESPONSE_BYTES] otherwise). Throws
         * on any transport failure or non-200 status; a [write]'s non-200 reply is thrown as
         * [RefusedWriteException] with its status and body for the core to judge. A [write] (a
         * signed transaction) is posted once and never follows a redirect, which would hand it to
         * an endpoint that never proved its chain; retrying is the caller's (the core plan's)
         * decision, never this function's.
         */
        fun post(
            url: URL,
            body: String,
            write: Boolean = false,
            maxBytes: Int = MAX_RESPONSE_BYTES,
        ): String {
            val connection = url.openConnection() as HttpsURLConnection
            val started = System.nanoTime()
            var status = 0
            var timedOut = false
            try {
                connection.requestMethod = "POST"
                connection.connectTimeout = TIMEOUT_MS
                connection.readTimeout = TIMEOUT_MS
                connection.useCaches = false
                connection.instanceFollowRedirects = !write
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                GatewayAnalytics.apply(connection)
                connection.outputStream.use { it.write(body.toByteArray()) }
                val code = connection.responseCode
                if (code == HTTP_TOO_MANY) status = code
                if (write && code != HttpURLConnection.HTTP_OK) {
                    throw RefusedWriteException(code, errorBody(connection, maxBytes))
                }
                check(code == HttpURLConnection.HTTP_OK) { "http $code" }
                check(connection.contentLengthLong <= maxBytes) { "reply too large" }
                return connection.inputStream.use { readBounded(it, maxBytes) }.also { status = code }
            } catch (timeout: SocketTimeoutException) {
                timedOut = true
                throw timeout
            } finally {
                ReliabilityDiagnostics.recordRpc(url, status, timedOut, (System.nanoTime() - started) / NANOS_PER_MS)
                connection.disconnect()
            }
        }

        /** A refused write's error body, bounded to [max]; empty when absent or larger. */
        private fun errorBody(
            connection: HttpURLConnection,
            max: Int,
        ): String = runCatching { connection.errorStream?.use { readBounded(it, max) } }.getOrNull() ?: ""

        /** Reads at most [max] bytes as UTF-8; throws once the stream has more. */
        fun readBounded(
            input: InputStream,
            max: Int,
        ): String {
            val out = ByteArrayOutputStream()
            val buffer = ByteArray(READ_CHUNK_BYTES)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                if (out.size() + read > max) throw IOException("response larger than $max bytes")
                out.write(buffer, 0, read)
            }
            return out.toByteArray().decodeToString()
        }
    }
}
