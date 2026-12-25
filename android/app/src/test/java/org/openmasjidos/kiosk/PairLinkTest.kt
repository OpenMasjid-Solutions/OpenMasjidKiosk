// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import android.content.Intent
import android.net.Uri
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openmasjidos.kiosk.ui.PairOfferScreen
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowToast

/** "Open and pair": a link can offer an address to an unpaired tablet, and can do nothing else. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w800dp-h1280dp")
class PairLinkTest {
    @get:Rule val compose = createComposeRule()
    private lateinit var vm: KioskViewModel
    private lateinit var server: FakeServer
    private val scope = CoroutineScope(Dispatchers.Main.immediate)

    @Before fun setUp() {
        startWorkManager()
        PairLink.offered.value = null
        server = FakeServer()
        vm = KioskViewModel(testApp())
        scope.launch { vm.ui.collect {} }
        vm.start()
        waitUntil("the pairing screen") { vm.ui.value.phase == Phase.Unpaired }
    }

    @After fun tearDown() {
        PairLink.offered.value = null
        vm.viewModelScope.cancel()
        onStore { clear() }
        scope.cancel()
        server.close()
        clearWorkManager()
    }

    private fun link(server: String) = Uri.parse("openmasjidkiosk://pair?server=" + Uri.encode(server))

    /** Opens the link as a browser would, and says what it started, once it has gone. */
    private fun open(link: Uri): Intent? {
        val controller = Robolectric.buildActivity(PairLinkActivity::class.java, Intent(Intent.ACTION_VIEW, link)).setup()
        waitUntil("it to go away") { controller.get().isFinishing }
        settle()
        return shadowOf(controller.get()).nextStartedActivity
    }

    @Test fun `only a plain https address gets through`() {
        for (good in listOf("https://192.168.1.50:7879", "https://omos.example.org/kiosk", "https://masjid.local", "https://[fd00::1]:8443")) {
            assertEquals(good, PairLink.addressIn(link(good)))
        }
        assertEquals("https://masjid.local", PairLink.addressIn(link("https://masjid.local/")))
        for (bad in listOf(
            "http://192.168.1.50", "https://", "https://omos.example.org@evil.example", "https://a.example?x=1",
            "https://a.example#x", "https://a.example/../b", "https://a.example\\b", "https://m\u0430sjid.org",
            "https://a.example/ b", "javascript:alert(1)", "https://" + "a".repeat(300),
        )) assertNull(bad, PairLink.addressIn(link(bad)))
        assertNull(PairLink.addressIn(Uri.parse("openmasjidkiosk://other?server=https%3A%2F%2Fa.example")))
        assertNull(PairLink.addressIn(Uri.parse("openmasjidkiosk:pair")))
        assertNull(PairLink.addressIn(null))
    }

    @Test fun `an unpaired tablet is offered the address, and nothing is contacted until the code is in`() {
        assertEquals(MainActivity::class.java.name, open(link(server.url))?.component?.className)
        waitUntil("the offer") { vm.ui.value.pairOffer == server.url }
        assertEquals("the box is untouched until there is a yes", "https://", vm.ui.value.form.url)

        vm.answerPairOffer(true)
        waitUntil("the form") { vm.ui.value.pairOffer == null && vm.ui.value.form.url == server.url }
        assertEquals("", vm.ui.value.form.code)
        vm.pair()
        waitUntil("the missing code") { vm.ui.value.form.error != null }
        assertEquals(Phase.Unpaired, vm.ui.value.phase)
        assertTrue(server.requests.isEmpty())

        vm.onCodeChange("123456")
        vm.pair()
        waitUntil("pairing") { vm.ui.value.phase == Phase.Paired }
    }

    @Test fun `a no leaves the box as it was`() {
        open(link(server.url))
        waitUntil("the offer") { vm.ui.value.pairOffer != null }
        vm.answerPairOffer(false)
        waitUntil("the form") { vm.ui.value.pairOffer == null }
        assertEquals("https://", vm.ui.value.form.url)
    }

    @Test fun `a paired tablet ignores it, now and after it is unpaired`() {
        onStore { savePairing(CLOSED_PORT, "token", "device", "00") }
        waitUntil("the pairing") { vm.ui.value.phase == Phase.Paired }
        assertNull(open(link(server.url)))
        assertEquals(testApp().getString(R.string.pair_link_paired), ShadowToast.getTextOfLatestToast())
        assertNull(PairLink.offered.value)
        assertEquals(Phase.Paired, vm.ui.value.phase)
    }

    @Test fun `a bad address opens nothing`() {
        assertNull(open(link("http://192.168.1.50")))
        assertNull(PairLink.offered.value)
        assertEquals(testApp().getString(R.string.pair_link_bad), ShadowToast.getTextOfLatestToast())
    }

    @Test fun `the address is shown whole, with a yes and a no`() {
        val answers = mutableListOf<Boolean>()
        compose.setContent { PairOfferScreen(address = "https://omos.example.org/kiosk", onAnswer = { answers += it }) }
        compose.onNodeWithText("https://omos.example.org/kiosk").assertExists()
        compose.onNodeWithText(testApp().getString(R.string.pair_offer_yes)).performClick()
        compose.onNodeWithText(testApp().getString(R.string.pair_offer_no)).performClick()
        assertEquals(listOf(true, false), answers)
    }
}
