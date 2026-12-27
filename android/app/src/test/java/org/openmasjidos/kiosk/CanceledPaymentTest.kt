// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import androidx.lifecycle.viewModelScope
import com.stripe.stripeterminal.Terminal
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.openmasjidos.kiosk.local.Campaign
import org.openmasjidos.kiosk.readers.ReaderConn
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * A request that fails after the donor has canceled must leave the next gift alone.
 *
 * Each test holds the server's answer, cancels, starts the next gift, and only then lets the request fail.
 * NO PAYMENT CAN HAPPEN: [FakeServer] refuses every payment request and Stripe's SDK never starts.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class CanceledPaymentTest {
    private lateinit var vm: KioskViewModel
    private lateinit var server: FakeServer
    private val scope = CoroutineScope(Dispatchers.Main.immediate)

    @Before fun setUp() {
        startWorkManager()
        server = FakeServer()
        onStore { saveConfig(CONFIG) }
        vm = KioskViewModel(testApp())
        scope.launch { vm.ui.collect {} }
        vm.start()
        waitUntil("the pairing screen") { vm.ui.value.phase == Phase.Unpaired && vm.ui.value.config == CONFIG }
        vm.onUrlChange(server.url)
        vm.onCodeChange("123456")
        vm.pair()
        waitUntil("pairing to finish") { vm.ui.value.phase == Phase.Paired && !vm.ui.value.form.busy }
        vm.closeOverlay()
        passTime(500) // the half second in which a tap after a screen change is ignored
    }

    @After fun tearDown() {
        vm.viewModelScope.cancel()
        server.held = null
        pretendReader(ReaderConn.NotConnected)
        onStore { clear() }
        scope.cancel()
        server.close()
        clearWorkManager()
    }

    /** [start] a request to [path], cancel it, start a $250 gift, then let the request fail. */
    private fun assertNextGiftUntouched(path: String, start: () -> Unit) {
        server.held = path
        start()
        waitUntil("the request") { path in server.requests }
        val request = field(vm, "givingJob").get(vm) as Job
        vm.cancelGiving()
        vm.selectCampaign("c")
        passTime(500)
        vm.chooseAmount(25_000)
        settle()
        val next = vm.ui.value.giving
        assertEquals(GivingStep.Details, next.step)

        server.held = null
        waitUntil("the canceled request to end") { request.isCompleted }
        settle()
        assertEquals(next, vm.ui.value.giving)
        assertFalse(Terminal.isInitialized())
    }

    @Test fun `a typed-card payment`() =
        assertNextGiftUntouched("/api/kiosk/payment-intents") { vm.chooseAmount(5_000) }

    @Test fun `a reader payment`() {
        pretendReader(ReaderConn.Connected)
        assertNextGiftUntouched("/api/kiosk/payment-intents") { vm.chooseAmount(5_000) }
    }

    @Test fun `a tuition payment`() {
        pretendReader(ReaderConn.Connected)
        openTuition()
        assertNextGiftUntouched("/api/kiosk/tuition/payment-intents") { vm.payTuition() }
    }

    @Test fun `a Student ID check`() {
        openTuition()
        assertNextGiftUntouched("/api/kiosk/tuition/identify") { vm.tuitionIdentify() }
    }

    @Test fun `a tuition balance lookup`() {
        openTuition()
        assertNextGiftUntouched("/api/kiosk/tuition/lookup") { vm.tuitionConfirmStudent() }
    }

    /** The control: a failure nobody canceled is still shown. */
    @Test fun `a payment that fails while the donor waits still says so`() {
        vm.chooseAmount(5_000)
        waitUntil("the error") { vm.ui.value.giving.step == GivingStep.Error }
        assertEquals("Couldn’t start card entry. Please try again.", vm.ui.value.giving.error)
    }

    /** The reader is on another Stripe account than the school's: the office has to fix it, so never "try again". */
    @Test fun `tuition the server has paused says to ask the office`() {
        val paused = "Tuition payments aren’t available at this kiosk right now. Nothing was charged. Please ask the office."
        server.answers["/api/kiosk/tuition/payment-intents"] = 409 to """{"error":"$paused"}"""
        pretendReader(ReaderConn.Connected)
        openTuition()
        vm.payTuition()
        waitUntil("the error") { vm.ui.value.giving.step == GivingStep.Error }
        assertEquals(paused, vm.ui.value.giving.error)
        assertFalse(Terminal.isInitialized())
    }

    @Test fun `tuition comes back by itself once the office has fixed it`() {
        val available = { vm.ui.value.giving.tuition?.available }
        server.answers["/api/kiosk/tuition/info"] = 200 to """{"data":{"enabled":false}}"""
        openTuition()
        waitUntil("the notice") { available() == false }
        server.answers["/api/kiosk/tuition/info"] = 200 to """{"data":{"enabled":true,"schoolName":"An-Noor"}}"""
        vm.onTuitionStart()
        waitUntil("the Student ID box") { available() == true }
    }

    private fun openTuition() {
        vm.selectCampaign("school")
        passTime(500)
        vm.onTuitionStart()
        vm.setTuitionStudentCode("YUS1234")
        settle()
    }

    private companion object {
        val CONFIG = TEST_CONFIG.copy(
            namePolicy = "off",
            emailPolicy = "off",
            campaigns = listOf(
                Campaign(id = "c", title = "Appeal", presetsMinor = listOf(5_000L, 25_000L), isMain = true, donorInfoThresholdMinor = 25_000),
                Campaign(id = "school", title = "Tuition", type = "tuition"),
            ),
        )
    }
}
