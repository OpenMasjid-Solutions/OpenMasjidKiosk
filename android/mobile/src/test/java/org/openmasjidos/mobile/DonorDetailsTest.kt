// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.mobile

import android.app.Application
import android.os.Looper
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.lifecycle.viewModelScope
import java.io.IOException
import java.security.cert.CertificateException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openmasjidos.kiosk.local.Campaign
import org.openmasjidos.kiosk.local.DeviceStore
import org.openmasjidos.kiosk.local.KioskConfig
import org.openmasjidos.kiosk.net.ApiException
import org.openmasjidos.kiosk.net.PinnedHttp
import org.openmasjidos.kiosk.readers.ReaderConn
import org.openmasjidos.kiosk.readers.ReaderManager
import org.openmasjidos.kiosk.readers.ReaderUiState
import org.openmasjidos.kiosk.ui.theme.SakinaTheme
import org.openmasjidos.mobile.ui.CollectScreen
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * A gift large enough that the campaign requires a name and email asks for them before the reader.
 *
 * NO PAYMENT CAN HAPPEN: the phone is unpaired, so starting one fails with "Not paired" before any
 * network, and the connected reader is only a value set by the test.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class DonorDetailsTest {
    @get:Rule val compose = createComposeRule()

    private lateinit var vm: MobileViewModel
    private val app: Application get() = RuntimeEnvironment.getApplication()

    @Before fun setUp() {
        onStore { saveConfig(CONFIG) }
        reader(ReaderConn.Connected)
        vm = MobileViewModel(app)
        waitUntil("the campaigns") { vm.campaigns.value.size == 2 }
    }

    /** See KioskViewModelOverlayTest.tearDown: the DataStore outlives each test. */
    @After fun tearDown() {
        vm.viewModelScope.cancel()
        onStore { clear() }
        reader(ReaderConn.NotConnected)
    }

    @Suppress("UNCHECKED_CAST")
    private fun reader(conn: ReaderConn) {
        val state = ReaderManager.javaClass.getDeclaredField("_state").apply { isAccessible = true }.get(ReaderManager)
        (state as MutableStateFlow<ReaderUiState>).value = ReaderUiState(conn = conn)
    }

    private fun onStore(work: suspend DeviceStore.() -> Unit) {
        val job = CoroutineScope(Dispatchers.IO).async { DeviceStore(app).work() }
        waitUntil("the store") { job.isCompleted }
        job.getCompletionExceptionOrNull()?.let { throw it }
    }

    private fun waitUntil(what: String, done: () -> Boolean) {
        val deadline = System.nanoTime() + 10_000_000_000L
        while (true) {
            shadowOf(Looper.getMainLooper()).idle()
            if (done()) return
            check(System.nanoTime() < deadline) { "timed out waiting for $what" }
            Thread.sleep(10)
        }
    }

    /** The payment was attempted (and, unpaired, went no further). */
    private fun assertWentAhead() = waitUntil("the payment to be tried") { vm.collect.value is Collect.Failed }

    @Test fun `asks at the amount and above, not below`() {
        vm.takePayment(24_999)
        assertWentAhead()
        for (amount in listOf(25_000L, 25_001L)) {
            vm.resetCollect()
            vm.takePayment(amount)
            assertEquals(Collect.Details(amount, CONFIG.campaigns[0]), vm.collect.value)
        }
    }

    @Test fun `only the fund on screen counts`() {
        vm.chooseCampaign("off")
        vm.takePayment(1_000_000)
        assertWentAhead()
    }

    @Test fun `with nothing picked it is the first fund shown, not the server's main one`() {
        assertEquals("on", shownCampaign(CONFIG.campaigns, "")?.id)
        assertEquals("on", shownCampaign(CONFIG.campaigns, "gone")?.id)
        assertEquals("off", shownCampaign(CONFIG.campaigns, "off")?.id)
        assertEquals(null, shownCampaign(emptyList(), ""))
    }

    @Test fun `goes no further without a name and a valid email`() {
        vm.takePayment(25_000)
        fun refused(name: String, email: String): String {
            vm.submitDetails(name, email)
            val now = vm.collect.value as Collect.Details
            assertEquals(25_000L, now.amountMinor)
            return now.error!!
        }
        assertTrue(refused(" ", "a@b.co").contains("name"))
        assertTrue(refused("Aisha", "").contains("email"))
        assertTrue(refused("Aisha", "a@b.").contains("email"))
        reader(ReaderConn.NotConnected)
        assertTrue("typed details must survive a dropped reader", refused("Aisha", "a@b.co").contains("reader"))
        reader(ReaderConn.Connected)
        vm.submitDetails("Aisha", "a@b.co")
        assertWentAhead()
    }

    @Test fun `a fund that goes away while the details are typed keeps the gift`() {
        vm.takePayment(25_000)
        onStore { saveConfig(CONFIG.copy(version = 2, campaigns = listOf(CONFIG.campaigns[1]))) }
        waitUntil("the new config") { vm.campaigns.value.size == 1 }
        assertEquals("on", (vm.collect.value as Collect.Details).campaign.id)
        vm.submitDetails("Aisha", "a@")
        assertEquals("on", (vm.collect.value as Collect.Details).campaign.id)
    }

    @Test fun `details sent from any other step start nothing`() {
        vm.submitDetails("Aisha", "a@b.co")
        assertEquals(Collect.Idle, vm.collect.value)
        vm.takePayment(25_000)
        vm.cancelCollect()
        assertEquals(Collect.Idle, vm.collect.value)
    }

    @Test fun `the server's own words are shown only when it refused the gift`() {
        val asked = "Please add your name and a valid email for a gift of this size."
        assertEquals(asked, startFailure(ApiException(400, asked)))
    }

    @Test fun `a payment that can't start says whether it is the phone, the pairing or the server`() {
        assertTrue(startFailure(IOException("timeout")).startsWith("This phone is offline"))
        assertEquals(PHONE_REMOVED, startFailure(ApiException(401, "This kiosk isn’t paired.")))
        val server = startFailure(ApiException(502, "HTTP 502"))
        assertTrue(server, server.contains("server") && !server.contains("internet") && !server.contains("502"))
        assertTrue(startFailure(IOException(CertificateException(PinnedHttp.CERT_PIN_MISMATCH))).contains("pair again"))
    }

    @Test fun `the form says why and takes the details`() {
        compose.setContent {
            SakinaTheme {
                val state by vm.collect.collectAsState()
                CollectScreen(
                    CONFIG.campaigns, "on", "USD", state, true, {}, vm::takePayment, vm::submitDetails, vm::cancelCollect, vm::resetCollect,
                )
            }
        }
        compose.onNodeWithText("$250").performClick()
        compose.onNodeWithText("For gifts of $250 or more", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Continue").performClick()
        compose.onNodeWithText("Please enter the donor’s name.").assertIsDisplayed()
        compose.onNodeWithText("Name (required)").performTextInput("Aisha")
        compose.onNodeWithText("Email (required)").performTextInput("a@b.co")
        compose.onNodeWithText("Continue").performClick()
        assertWentAhead()
    }

    private companion object {
        val CONFIG = KioskConfig(
            version = 1,
            pinHash = "",
            currency = "USD",
            locationId = "",
            masjidName = null,
            campaigns = listOf(
                Campaign(id = "on", title = "Building fund", presetsMinor = listOf(25_000L), donorInfoThresholdMinor = 25_000),
                Campaign(id = "off", title = "General", presetsMinor = listOf(5_000L)),
            ),
        )
    }
}
