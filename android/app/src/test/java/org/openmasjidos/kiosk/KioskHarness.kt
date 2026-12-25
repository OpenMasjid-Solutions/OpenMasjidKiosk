// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import android.os.Looper
import androidx.work.Configuration
import androidx.work.WorkManager
import java.io.File
import java.net.ServerSocket
import java.security.KeyStore
import java.security.cert.X509Certificate
import java.time.Duration
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import kotlin.concurrent.thread
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import org.openmasjidos.kiosk.local.Campaign
import org.openmasjidos.kiosk.local.DeviceStore
import org.openmasjidos.kiosk.local.KioskConfig
import org.openmasjidos.kiosk.net.PinnedHttp
import org.openmasjidos.kiosk.readers.ReaderConn
import org.openmasjidos.kiosk.readers.ReaderManager
import org.openmasjidos.kiosk.readers.ReaderUiState
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf

/*
 * What the setup and exit tests share. NO PAYMENT CAN HAPPEN in any of them: the only server is
 * [FakeServer], on this machine, which answers pairing and heartbeats and refuses everything else, and
 * there is no Stripe key or reader anywhere.
 */

internal const val CLOSED_PORT = "https://127.0.0.1:1"

internal val TEST_CONFIG = KioskConfig(
    version = 1,
    pinHash = "scrypt\$unused",
    currency = "USD",
    locationId = "",
    masjidName = null,
    campaigns = listOf(Campaign(id = "c", title = "Appeal", presetsMinor = listOf(5_000L), isMain = true)),
)

internal fun settle() = shadowOf(Looper.getMainLooper()).idle()

internal fun passTime(ms: Long) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))

internal fun waitUntil(what: String, done: () -> Boolean) {
    val deadline = System.nanoTime() + 10_000_000_000L
    while (true) {
        settle()
        if (done()) return
        check(System.nanoTime() < deadline) { "timed out waiting for $what" }
        Thread.sleep(10)
    }
}

/** Give background work a moment to (wrongly) land. */
internal fun settleAWhile() = repeat(20) { settle(); Thread.sleep(10) }

internal fun testApp() = RuntimeEnvironment.getApplication() as KioskApp

/** Run [work] off the main thread while the main looper keeps turning (see KioskViewModelOverlayTest). */
@OptIn(ExperimentalCoroutinesApi::class)
internal fun onStore(work: suspend DeviceStore.() -> Unit) {
    val job = CoroutineScope(Dispatchers.IO).async { testApp().repository.store.work() }
    waitUntil("the store") { job.isCompleted }
    job.getCompletionExceptionOrNull()?.let { throw it }
}

internal fun field(owner: Any, name: String) = owner.javaClass.getDeclaredField(name).apply { isAccessible = true }

/** Force private ViewModel state that only a PIN, a server or a download can produce. */
internal fun KioskViewModel.poke(vararg values: Pair<String, Any?>) {
    val local = (field(this, "local").get(this) as MutableStateFlow<*>).value!!
    for ((name, value) in values) field(local, name).set(local, value)
    onUrlChange("https://poke-${pokes++}") // any change, so the edited snapshot is published
    settle()
}
private var pokes = 0

/** The app's own start-up provider does this on a tablet; Robolectric does not run it. The instance is
 *  static and outlives a test, so [clearWorkManager] drops it again for whichever test comes next. */
internal fun startWorkManager() {
    clearWorkManager()
    WorkManager.initialize(testApp(), Configuration.Builder().build())
}

internal fun clearWorkManager() {
    val impl = Class.forName("androidx.work.impl.WorkManagerImpl")
    for (name in listOf("sDelegatedInstance", "sDefaultInstance")) {
        impl.getDeclaredField(name).apply { isAccessible = true }.set(null, null)
    }
}

/** Whether [ReaderManager] has been told to start Stripe's SDK. (Not `Terminal.isInitialized()`: that is
 *  false here unless a test says otherwise, see [ShadowTerminal].) */
internal var readerStarted: Boolean
    get() = field(ReaderManager, "repo").get(ReaderManager) != null
    set(value) { check(!value); field(ReaderManager, "repo").set(ReaderManager, null) }

/** Pretend a reader is connected, or not. There is none, and [ShadowTerminal] keeps Stripe's SDK off. */
@Suppress("UNCHECKED_CAST")
internal fun pretendReader(conn: ReaderConn) {
    (field(ReaderManager, "_state").get(ReaderManager) as MutableStateFlow<ReaderUiState>).value = ReaderUiState(conn = conn)
    settle()
}

/** A masjid server, as far as pairing and heartbeats go, with a throwaway certificate. */
internal class FakeServer : AutoCloseable {
    @Volatile var pairStatus = 200
    @Volatile var revoked = false
    /** While set, /pair is received but not answered. */
    @Volatile var holdPairing = false
    /** A path that is received but not answered while set. */
    @Volatile var held: String? = null
    /** What to answer for a path instead of the below: status and body (for a 307, where to go). */
    val answers = ConcurrentHashMap<String, Pair<Int, String>>()
    val requests = CopyOnWriteArrayList<String>()
    /** Every check-in's body, oldest first. */
    val said = CopyOnWriteArrayList<String>()
    /** How long each byte of the app takes to arrive. */
    @Volatile var apkByteMs = 1_000L

    private val tls = SSLContext.getInstance("TLS").apply { init(keys, null, null) }.socketFactory
    private val socket = ServerSocket(0)
    val url = "https://127.0.0.1:${socket.localPort}"

    init {
        thread(isDaemon = true) {
            runCatching {
                while (true) {
                    val client = socket.accept()
                    thread(isDaemon = true) { runCatching { client.use { answer(secured(it)) } } }
                }
            }
        }
    }

    /** Named outright: left to look the client's name up, Robolectric's TLS fails on a current JDK. */
    private fun secured(client: java.net.Socket) =
        (tls.createSocket(client, "localhost", client.port, true) as SSLSocket).apply { useClientMode = false }

    private fun answer(client: java.net.Socket) {
        val input = client.getInputStream().buffered()
        fun line() = buildString { while (true) { val c = input.read(); if (c < 0 || c == '\n'.code) break; append(c.toChar()) } }.trim()
        val path = line().split(' ')[1]
        val length = generateSequence { line().ifEmpty { null } }.toList()
            .firstOrNull { it.startsWith("content-length:", true) }?.substringAfter(':')?.trim()?.toInt() ?: 0
        val body = ByteArray(length) { input.read().toByte() }.decodeToString()
        if (path == "/api/kiosk/heartbeat") said += body
        requests += path
        while (path == held) Thread.sleep(5)
        if (path == "/download/openmasjidkiosk.apk") return trickle(client.getOutputStream())
        val (status, reply) = answers[path] ?: when (path) {
            "/api/kiosk/pair" -> {
                while (holdPairing) Thread.sleep(5)
                pairStatus to """{"deviceToken":"t","deviceId":"d","configVersion":1}"""
            }
            "/api/kiosk/heartbeat" -> 200 to """{"ok":true,"revoked":$revoked,"configVersion":1}"""
            else -> 404 to "{}"
        }
        client.getOutputStream().apply {
            write("HTTP/1.1 $status X\r\n${if (status == 307) "Location: $reply\r\n" else ""}Content-Type: application/json\r\nContent-Length: ${reply.toByteArray().size}\r\nConnection: close\r\n\r\n$reply".toByteArray())
            flush()
        }
    }

    /** A byte a second, unless told otherwise: slow, but never stalled. */
    private fun trickle(out: java.io.OutputStream) {
        out.write("HTTP/1.1 200 X\r\nContent-Length: $APK_BYTES\r\nConnection: close\r\n\r\n".toByteArray())
        repeat(APK_BYTES) { Thread.sleep(apkByteMs); out.write(0); out.flush() }
    }

    override fun close() { holdPairing = false; held = null; socket.close() }

    companion object {
        const val APK_BYTES = 13

        /** What a tablet paired with this server has pinned. Set once there is a server. */
        lateinit var fingerprint: String
            private set

        private val keys by lazy {
            val file = File.createTempFile("kiosk", ".p12").apply { delete() }
            val made = ProcessBuilder(
                File(System.getProperty("java.home"), "bin/keytool").path, "-genkeypair", "-keyalg", "RSA",
                "-storetype", "PKCS12", "-dname", "CN=test", "-storepass", "password", "-keystore", file.path,
            ).redirectErrorStream(true).start()
            val output = made.inputStream.bufferedReader().readText()
            check(made.waitFor() == 0) { output }
            val store = KeyStore.getInstance("PKCS12").apply { file.inputStream().use { load(it, "password".toCharArray()) } }
            file.delete()
            fingerprint = PinnedHttp.fingerprint(store.getCertificate(store.aliases().nextElement()) as X509Certificate)
            KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm())
                .apply { init(store, "password".toCharArray()) }.keyManagers
        }
    }
}

/** One of the app's tasks, as Android would list it. */
internal class FakeTask(id: Int) {
    val task: android.app.ActivityManager.AppTask = org.robolectric.shadows.ShadowAppTask.newInstance()
    val finished get() = shadowOf(task).isFinishedAndRemoved

    init {
        @Suppress("DEPRECATION")
        shadowOf(task).setTaskInfo(android.app.ActivityManager.RecentTaskInfo().apply { persistentId = id })
    }
}
