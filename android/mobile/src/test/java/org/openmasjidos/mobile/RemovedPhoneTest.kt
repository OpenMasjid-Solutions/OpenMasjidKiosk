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
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.openmasjidos.kiosk.local.DeviceStore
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

/** A phone an admin removed says so when it is opened. No reader connects to it any more, so waiting for
 *  a payment to fail would mean never saying it. The "server" is an interceptor: nothing leaves here. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], shadows = [ShadowTerminal::class])
class RemovedPhoneTest {
    private val app: Application get() = RuntimeEnvironment.getApplication()
    private lateinit var vm: MobileViewModel

    @After fun tearDown() {
        vm.viewModelScope.cancel()
        onStore { clear() }
    }

    private fun openPairedPhone(status: Int) {
        vm = MobileViewModel(app)
        val client = OkHttpClient.Builder().addInterceptor {
            Response.Builder().request(it.request()).protocol(Protocol.HTTP_1_1).code(status).message("X")
                .body("""{"error":"no"}""".toResponseBody()).build()
        }.build()
        val repo = MobileViewModel::class.java.getDeclaredField("repo").apply { isAccessible = true }.get(vm)!!
        @Suppress("UNCHECKED_CAST")
        (repo.javaClass.getDeclaredField("cachedClient").apply { isAccessible = true }.get(repo) as AtomicReference<Any>)
            .set("test" to client)
        onStore { savePairing("https://masjid.test", "token", "device", "test") }
        waitUntil { vm.screen.value is Screen.Ready }
    }

    private fun onStore(work: suspend DeviceStore.() -> Unit) {
        val job = CoroutineScope(Dispatchers.IO).launch { DeviceStore(app).work() }
        waitUntil { job.isCompleted }
    }

    private fun waitUntil(done: () -> Boolean) {
        val deadline = System.nanoTime() + 10_000_000_000L
        while (true) {
            shadowOf(Looper.getMainLooper()).idle()
            if (done()) return
            check(System.nanoTime() < deadline) { "timed out" }
            Thread.sleep(10)
        }
    }

    @Test fun `a removed phone says so as soon as it is opened, until it is disconnected`() {
        openPairedPhone(401)
        waitUntil { vm.collect.value != Collect.Idle }
        assertEquals(Collect.Failed(PHONE_REMOVED), vm.collect.value)
        vm.unpair()
        waitUntil { vm.screen.value == Screen.Pair && vm.collect.value == Collect.Idle }
    }

    @Test fun `any other trouble at opening stays quiet`() {
        openPairedPhone(503)
        repeat(30) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(10) }
        assertEquals(Collect.Idle, vm.collect.value)
    }
}
