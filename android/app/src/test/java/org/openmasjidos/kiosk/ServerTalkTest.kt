// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import java.io.IOException
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.openmasjidos.kiosk.net.KioskApi
import org.openmasjidos.kiosk.net.PinnedHttp
import org.openmasjidos.kiosk.net.TuitionPay
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Where the device token goes, and how long an answer is waited for. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ServerTalkTest {
    private val masjid = FakeServer()
    private val elsewhere = FakeServer()
    private val api = KioskApi(PinnedHttp.pinnedClient(FakeServer.fingerprint))

    @After fun tearDown() {
        masjid.close()
        elsewhere.close()
    }

    private fun askForReaderToken() = api.connectionToken(masjid.url, "device-token")

    /** Both have the certificate this tablet pinned, so only the address tells them apart. */
    @Test fun `a redirect to another host is refused, and the device token never reaches it`() {
        masjid.answers[TOKEN] = 307 to elsewhere.url.replace("127.0.0.1", "localhost") + TOKEN
        assertThrows(IOException::class.java) { askForReaderToken() }
        assertEquals(listOf(TOKEN), masjid.requests)
        assertTrue("${elsewhere.requests}", elsewhere.requests.isEmpty())
    }

    /** The server sends these to a kiosk outside the masjid just after a restart. */
    @Test fun `a redirect on the same host is followed`() {
        masjid.answers[TOKEN] = 307 to "/again"
        masjid.answers["/again"] = 200 to """{"data":{"secret":"s"}}"""
        assertEquals("s", askForReaderToken().secret)
    }

    @Test fun `tuition waits as long as a donation does`() {
        val waits = mutableListOf<Int>()
        val counting = KioskApi(
            OkHttpClient.Builder().readTimeout(8, TimeUnit.SECONDS).addInterceptor { waits += it.readTimeoutMillis(); throw IOException("not sent") }.build(),
        )
        for (ask in listOf<() -> Unit>(
            { counting.tuitionIdentify(masjid.url, "t", "school", "YUS1234") },
            { counting.tuitionLookup(masjid.url, "t", "school", "YUS1234") },
            { counting.createTuitionPaymentIntent(masjid.url, "t", "session", TuitionPay.Full, "key") },
        )) assertThrows(IOException::class.java) { ask() }
        assertEquals(listOf(45_000, 45_000, 45_000), waits)
    }

    private companion object {
        const val TOKEN = "/api/kiosk/connection-token"
    }
}
