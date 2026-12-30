package org.bramble.wallet

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import kotlinx.coroutines.runBlocking
import org.bramble.core.HttpMethod
import org.bramble.core.HttpRequest
import org.bramble.wallet.portfolio.BoundedHttp
import org.bramble.wallet.privacy.privacyHttpsPost
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.util.concurrent.CopyOnWriteArrayList
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManagerFactory
import kotlin.concurrent.thread

/**
 * Every sender posts a body at most once. Android's own HTTP stack resends a buffered body when a
 * reused connection drops, though the server may have acted on the first copy, and says nothing.
 * It must run on a device: the JVM's `HttpURLConnection` is a different implementation.
 */
class PostOnceTest {
    private lateinit var server: DroppingServer
    private lateinit var trusted: SSLSocketFactory
    private lateinit var verifier: HostnameVerifier

    @Before
    fun startServer() {
        trusted = HttpsURLConnection.getDefaultSSLSocketFactory()
        verifier = HttpsURLConnection.getDefaultHostnameVerifier()
        val tls = selfSignedTls()
        HttpsURLConnection.setDefaultSSLSocketFactory(tls.socketFactory)
        HttpsURLConnection.setDefaultHostnameVerifier { host, _ -> host == LOOPBACK }
        server = DroppingServer(tls.serverSocketFactory.createServerSocket(0, 0, InetAddress.getByName(LOOPBACK)))
    }

    @After
    fun stopServer() {
        server.close()
        HttpsURLConnection.setDefaultSSLSocketFactory(trusted)
        HttpsURLConnection.setDefaultHostnameVerifier(verifier)
    }

    @Test
    fun boundedHttpPostsOnce() {
        assertEquals(HTTP_OK, bounded(READ))
        assertEquals("a lost reply is unanswered, never another copy's answer", 0, bounded(SIGNED))
        assertSignedArrivedOnce()
    }

    @Test
    fun rpcWritePostsOnce() {
        assertEquals(REPLY, RpcClient.post(url(), READ))
        assertTrue(runCatching { RpcClient.post(url(), SIGNED, write = true) }.exceptionOrNull() is IOException)
        assertSignedArrivedOnce()
    }

    @Test
    fun privacyPostsOnce() {
        assertEquals(HTTP_OK, privacy(READ))
        assertTrue(runCatching { privacy(SIGNED) }.exceptionOrNull() is IOException)
        assertSignedArrivedOnce()
    }

    /** A gateway's refusal still reaches the core with its status and body. */
    @Test
    fun refusedWriteKeepsStatusAndBody() {
        val refused = runCatching { RpcClient.post(url(), REFUSED, write = true) }.exceptionOrNull()
        assertTrue(refused is RefusedWriteException)
        assertEquals(HTTP_FORBIDDEN to REPLY, (refused as RefusedWriteException).let { it.status to it.body })
    }

    // Connection 1 carried both, so the drop hit a reused connection: the case Android resends.
    private fun assertSignedArrivedOnce() {
        assertEquals(listOf(1 to READ, 1 to SIGNED), server.received.toList())
    }

    private fun url() = URL("https://$LOOPBACK:${server.port}/")

    private fun bounded(body: String): Int =
        runBlocking {
            BoundedHttp
                .perform(
                    HttpRequest(
                        method = HttpMethod.POST,
                        url = url().toString(),
                        headers = emptyList(),
                        body = body,
                        deadlineMs = DEADLINE_MS.toULong(),
                        maxBodyBytes = MAX_BYTES.toULong(),
                    ),
                ).status
                .toInt()
        }

    private fun privacy(body: String): Int =
        runBlocking { privacyHttpsPost(url().toString(), body.toByteArray(), DEADLINE_MS, MAX_BYTES).first }

    /** A context that serves with, and trusts only, a certificate made for this test. */
    private fun selfSignedTls(): SSLContext {
        KeyPairGenerator
            .getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE)
            .apply {
                initialize(
                    KeyGenParameterSpec
                        .Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                        .setDigests(KeyProperties.DIGEST_NONE, KeyProperties.DIGEST_SHA256)
                        .build(),
                )
            }.generateKeyPair()
        val keys = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        val anchors =
            KeyStore.getInstance(KeyStore.getDefaultType()).apply {
                load(null)
                setCertificateEntry(ALIAS, keys.getCertificate(ALIAS))
            }
        val keyManagers = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm())
        keyManagers.init(keys, null)
        val trustManagers = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
        trustManagers.init(anchors)
        return SSLContext.getInstance("TLS").apply {
            init(keyManagers.keyManagers, trustManagers.trustManagers, null)
        }
    }

    /**
     * Keeps connections open between requests. It reads the first [SIGNED] body in full and drops the
     * connection without a reply; a second copy would be answered, as a real server might.
     */
    private class DroppingServer(
        private val socket: ServerSocket,
    ) : AutoCloseable by socket {
        /** Each body received, with the number of the connection that carried it. */
        val received = CopyOnWriteArrayList<Pair<Int, String>>()
        val port: Int = socket.localPort

        init {
            thread(isDaemon = true) {
                runCatching {
                    var connections = 0
                    while (true) {
                        val client = socket.accept()
                        connections += 1
                        val number = connections
                        thread(isDaemon = true) { runCatching { client.use { serve(it, number) } } }
                    }
                }
            }
        }

        private fun serve(
            client: Socket,
            number: Int,
        ) {
            val input = client.getInputStream().buffered()
            while (true) {
                val body = nextBody(input) ?: return
                val first = received.none { it.second == body }
                received += number to body
                if (body == SIGNED && first) return
                val status = if (body == REFUSED) "$HTTP_FORBIDDEN Forbidden" else "$HTTP_OK OK"
                client.getOutputStream().apply {
                    val head = listOf("HTTP/1.1 $status", "$LENGTH_HEADER ${REPLY.length}", "", REPLY)
                    write(head.joinToString(CRLF).toByteArray())
                    flush()
                }
            }
        }

        /** One request's body, or null once the client has closed the connection. */
        private fun nextBody(input: InputStream): String? {
            val head = generateSequence { line(input) }.takeWhile { it.isNotEmpty() }.toList()
            if (head.isEmpty()) return null
            val length = head.first { it.startsWith(LENGTH_HEADER, ignoreCase = true) }.substringAfter(':')
            return String(CharArray(length.trim().toInt()) { input.read().toChar() })
        }

        private fun line(input: InputStream): String? {
            val text = StringBuilder()
            while (true) {
                val next = input.read()
                if (next < 0) return null
                if (next == '\n'.code) return text.toString().trimEnd()
                text.append(next.toChar())
            }
        }
    }

    private companion object {
        const val LOOPBACK = "127.0.0.1"
        const val KEYSTORE = "AndroidKeyStore"
        const val ALIAS = "post-once-test"
        const val READ = "read"
        const val SIGNED = "signed"
        const val REFUSED = "refused"
        const val REPLY = "{}"
        const val LENGTH_HEADER = "Content-Length:"
        val CRLF = String(charArrayOf(Char(13), Char(10)))
        const val HTTP_OK = 200
        const val HTTP_FORBIDDEN = 403
        const val DEADLINE_MS = 10_000
        const val MAX_BYTES = 1_024
    }
}
