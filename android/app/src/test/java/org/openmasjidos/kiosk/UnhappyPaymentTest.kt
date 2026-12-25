// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import androidx.lifecycle.viewModelScope
import com.stripe.stripeterminal.Terminal
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.openmasjidos.kiosk.local.Campaign
import org.openmasjidos.kiosk.readers.PaymentController
import org.openmasjidos.kiosk.readers.ReaderConn
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * What a donor is told, and what becomes of their money, when a payment doesn't end in a thank-you.
 *
 * NO PAYMENT CAN HAPPEN: [FakeServer] is on this machine and Stripe's SDK never starts.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class UnhappyPaymentTest {
    private lateinit var vm: KioskViewModel
    private lateinit var server: FakeServer
    private var scope = CoroutineScope(Dispatchers.Main.immediate)

    private val giving get() = settle().let { vm.ui.value.giving }

    @Before fun setUp() {
        startWorkManager()
        server = FakeServer()
        onStore { saveConfig(CONFIG) }
        open()
        vm.onUrlChange(server.url)
        vm.onCodeChange("123456")
        vm.pair()
        waitUntil("pairing to finish") { vm.ui.value.phase == Phase.Paired && !vm.ui.value.form.busy }
        vm.closeOverlay()
        passTime(500) // the half second in which a tap after a screen change is ignored
    }

    @After fun tearDown() {
        close()
        pretendReader(ReaderConn.NotConnected)
        onStore { clear() }
        server.close()
        clearWorkManager()
        assertFalse(Terminal.isInitialized())
    }

    private fun open() {
        scope = CoroutineScope(Dispatchers.Main.immediate)
        vm = KioskViewModel(testApp())
        scope.launch { vm.ui.collect {} }
        vm.start()
        waitUntil("the config") { vm.ui.value.config == CONFIG }
    }

    private fun close() {
        vm.viewModelScope.cancel()
        scope.cancel()
    }

    // ---- The card was read, but nobody can say whether it was charged ----

    private val completions get() = server.requests.count { it == COMPLETE }

    /** A typed card Stripe has accepted: the app has to finish it with the server. */
    private fun cardAccepted() {
        vm.poke("giving" to GivingState(step = GivingStep.Card, amountMinor = 5_000, manual = CARD_FORM))
        vm.onManualResult(ManualResult.Completed)
    }

    private fun waitForTheEnd() = waitUntil("the payment to end") {
        passTime(1_000)
        vm.ui.value.giving.step in listOf(GivingStep.Error, GivingStep.Thanks)
    }

    @Test fun `with no answer the donor is told not to pay again, and the payment is finished later`() {
        server.answers[COMPLETE] = 503 to """{"error":"not now"}"""
        cardAccepted()
        waitForTheEnd()
        assertEquals(GivingStep.Error, giving.step)
        assertTrue(giving.error!!, "Please don’t pay again" in giving.error!!)
        assertFalse(giving.error!!, "no charge" in giving.error!! || "refunded" in giving.error!!)

        // The tablet even restarts before the server is well again.
        close()
        val asked = completions
        server.answers[COMPLETE] = 200 to """{"data":{"status":"succeeded","succeeded":true,"amountMinor":5000,"currency":"USD"}}"""
        open()
        waitUntil("the payment to be finished") { passTime(1_000); completions > asked }
        settleAWhile()

        val done = completions
        repeat(30) { passTime(10_000); settle(); Thread.sleep(10) }
        assertEquals("asked about a payment that was already settled", done, completions)
    }

    @Test fun `when the server says no, it says no charge was made and forgets the payment`() {
        server.answers[COMPLETE] = 404 to """{"error":"That payment wasn’t found."}"""
        cardAccepted()
        waitForTheEnd()
        assertTrue(giving.error!!, "no charge was made" in giving.error!!)
        repeat(30) { passTime(10_000); settle(); Thread.sleep(10) }
        assertEquals(1, completions)
    }

    // ---- Monthly that can't be set up ----

    private fun startMonthly() {
        pretendReader(ReaderConn.Connected)
        vm.setMonthly(true)
        vm.chooseAmount(5_000)
        vm.setDonorName("A Donor")
        vm.setDonorEmail("donor@example.org")
        vm.submitDetails()
    }

    /** The reader can't be moved to this appeal's Stripe account. That used to open the card form instead,
     *  which charged the donor once under a "/ month" heading. */
    @Test fun `monthly never turns into one typed-card payment`() {
        server.answers["/api/kiosk/connection-token"] = 200 to """{"data":{"secret":"x","accountId":"another","locationId":"tml_x"}}"""
        startMonthly()
        waitForTheEnd()
        assertFalse("a payment was started", PAYMENTS in server.requests)
        assertTrue(giving.error!!, "Monthly giving couldn’t be set up, so nothing was charged" in giving.error!!)
        assertEquals(null, giving.manual)
    }

    @Test fun `the server's reason for refusing monthly reaches the donor`() {
        server.answers[PAYMENTS] = 409 to """{"error":"Monthly giving couldn’t be set up, so nothing was charged."}"""
        startMonthly()
        waitForTheEnd()
        assertEquals("Monthly giving couldn’t be set up, so nothing was charged.", giving.error)
    }

    @Test fun `a one-time gift still falls back to a typed card`() {
        server.answers["/api/kiosk/connection-token"] = 200 to """{"data":{"secret":"x","accountId":"another","locationId":"tml_x"}}"""
        pretendReader(ReaderConn.Connected)
        vm.chooseAmount(5_000)
        waitUntil("the typed-card payment") { passTime(1_000); PAYMENTS in server.requests }
    }

    // ---- Typing a card takes longer than tapping one ----

    private fun showCardForm() {
        vm.chooseAmount(5_000)
        waitUntil("the first try") { vm.ui.value.giving.step == GivingStep.Error } // the server has no Stripe
        vm.poke("giving" to GivingState(step = GivingStep.Card, amountMinor = 5_000, preparingManual = true))
        passTime(20_000) // the payment being created
        vm.poke("giving" to GivingState(step = GivingStep.Card, amountMinor = 5_000, manual = CARD_FORM))
    }

    @Test fun `the card form stays for two minutes, counted from the last touch`() {
        showCardForm()
        passTime(119_000)
        assertEquals(CARD_FORM, giving.manual)
        vm.onUserActivity()
        passTime(119_000)
        assertEquals("a touch on the form must start the two minutes again", CARD_FORM, giving.manual)
        passTime(1_000)
        assertEquals("an abandoned card form must still close", GivingState(), giving)
    }

    @Test fun `the card form does not close while the bank is checking the card`() {
        showCardForm()
        vm.onManualConfirming(true)
        passTime(290_000)
        assertEquals(CARD_FORM.piId, giving.manual?.piId)
        vm.onManualConfirming(false) // turned down: the donor may try another
        passTime(119_000)
        assertEquals(CARD_FORM, giving.manual)
        passTime(1_000)
        assertEquals(GivingState(), giving)
    }

    // ---- The card has been read: too late to change anything ----

    @Test fun `once the card is read, neither Cancel nor typing a card does anything`() {
        val paying = GivingState(step = GivingStep.Card, amountMinor = 5_000, busy = true)
        vm.poke("giving" to paying)
        field(PaymentController, "confirming").set(PaymentController, true)
        try {
            vm.cancelGiving()
            vm.enterManually()
            settleAWhile()
            assertEquals(paying, giving)
            assertFalse("a second payment was started", PAYMENTS in server.requests)
        } finally {
            field(PaymentController, "confirming").set(PaymentController, false)
        }
        vm.cancelGiving()
        assertEquals("the control", GivingState(), giving)
    }

    // ---- Someone chose Monthly and walked away ----

    @Test fun `Monthly does not wait there for the next donor`() {
        vm.setMonthly(true)
        passTime(44_000)
        assertTrue(giving.monthly)
        vm.onUserActivity()
        passTime(44_000)
        assertTrue("a touch must start the time again", giving.monthly)
        passTime(1_000)
        assertFalse(giving.monthly)
    }

    // ---- The server has forgotten this kiosk ----

    @Test fun `a kiosk its server doesn't know says so, and stays paired`() {
        server.answers["/api/kiosk/heartbeat"] = 401 to """{"error":"This kiosk isn’t paired."}"""
        server.answers[PAYMENTS] = 401 to """{"error":"This kiosk isn’t paired."}"""
        waitUntil("the check-in") { passTime(1_000); vm.ui.value.diagnostics.unknownToServer }
        vm.chooseAmount(5_000)
        waitUntil("the refusal") { vm.ui.value.giving.step == GivingStep.Error }
        assertTrue(giving.error!!, "Please tell a volunteer" in giving.error!!)
        assertEquals("one bad answer must not unpair a tablet", Phase.Paired, vm.ui.value.phase)

        server.answers.remove("/api/kiosk/heartbeat")
        waitUntil("the server to know it again") { passTime(1_000); vm.ui.value.diagnostics.online }
        assertFalse(vm.ui.value.diagnostics.unknownToServer)
    }

    private companion object {
        const val PAYMENTS = "/api/kiosk/payment-intents"
        const val COMPLETE = "$PAYMENTS/pi_typed/complete"
        val CARD_FORM = ManualEntry("pi_typed", "secret", "pk_test_x")
        val CONFIG = TEST_CONFIG.copy(
            namePolicy = "off",
            emailPolicy = "off",
            campaigns = listOf(Campaign(id = "c", title = "Appeal", presetsMinor = listOf(5_000L), isMain = true, monthlyEnabled = true)),
        )
    }
}
