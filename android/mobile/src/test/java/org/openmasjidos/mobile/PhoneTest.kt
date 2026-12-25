// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.mobile

import android.app.Application
import android.content.Context
import android.os.Looper
import androidx.lifecycle.viewModelScope
import com.stripe.stripeterminal.Terminal
import com.stripe.stripeterminal.external.callable.ConnectionTokenProvider
import com.stripe.stripeterminal.external.callable.OfflineListener
import com.stripe.stripeterminal.external.callable.TerminalListener
import com.stripe.stripeterminal.log.LogLevel
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.runner.RunWith
import org.openmasjidos.kiosk.local.DeviceStore
import org.openmasjidos.kiosk.readers.ReaderConn
import org.openmasjidos.kiosk.readers.ReaderManager
import org.openmasjidos.kiosk.readers.ReaderUiState
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements

/** Stripe's reader SDK never starts here (the kiosk's ShadowTerminal says why). */
@Implements(Terminal.Companion::class)
class ShadowTerminal {
    @Implementation
    @Suppress("unused", "UNUSED_PARAMETER")
    fun init(context: Context, logLevel: LogLevel, tokens: ConnectionTokenProvider, listener: TerminalListener, offline: OfflineListener?) = Unit
}

/**
 * One phone, paired to a masjid. The "server" is an interceptor that answers with [respond]: nothing leaves
 * this machine, and Stripe's SDK never starts, so no payment can happen.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], shadows = [ShadowTerminal::class])
abstract class PhoneTest {
    private val app: Application get() = RuntimeEnvironment.getApplication()
    protected lateinit var vm: MobileViewModel

    @After fun closePhone() {
        vm.viewModelScope.cancel()
        pretendReader(ReaderConn.NotConnected)
        onStore { clear() }
    }

    /** Status and body for a request to this path. */
    protected fun openPairedPhone(respond: (path: String) -> Pair<Int, String>) {
        vm = MobileViewModel(app)
        val client = OkHttpClient.Builder().addInterceptor {
            val (status, body) = respond(it.request().url.encodedPath)
            Response.Builder().request(it.request()).protocol(Protocol.HTTP_1_1).code(status).message("X")
                .body(body.toResponseBody()).build()
        }.build()
        val repo = field(vm, "repo").get(vm)!!
        @Suppress("UNCHECKED_CAST")
        (field(repo, "cachedClient").get(repo) as AtomicReference<Any>).set("test" to client)
        onStore { savePairing("https://masjid.test", "token", "device", "test") }
        waitUntil { vm.screen.value is Screen.Ready }
    }

    protected fun field(owner: Any, name: String) = owner.javaClass.getDeclaredField(name).apply { isAccessible = true }

    protected fun pretendReader(conn: ReaderConn) {
        @Suppress("UNCHECKED_CAST")
        (field(ReaderManager, "_state").get(ReaderManager) as MutableStateFlow<ReaderUiState>).value = ReaderUiState(conn = conn)
    }

    protected fun onStore(work: suspend DeviceStore.() -> Unit) {
        val job = CoroutineScope(Dispatchers.IO).launch { DeviceStore(app).work() }
        waitUntil { job.isCompleted }
    }

    protected fun waitUntil(done: () -> Boolean) {
        val deadline = System.nanoTime() + 10_000_000_000L
        while (true) {
            shadowOf(Looper.getMainLooper()).idle()
            if (done()) return
            check(System.nanoTime() < deadline) { "timed out" }
            Thread.sleep(10)
        }
    }

    /** Give background work a moment to (wrongly) land. */
    protected fun settleAWhile() = repeat(30) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(10) }
}
