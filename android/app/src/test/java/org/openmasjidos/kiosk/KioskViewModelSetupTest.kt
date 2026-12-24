// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import androidx.lifecycle.viewModelScope
import java.util.concurrent.CopyOnWriteArrayList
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
import org.openmasjidos.kiosk.net.PairResult
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Pairing opens the setup step, unpairing takes back everything, and Stripe waits for a pairing. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class KioskViewModelSetupTest {
    private lateinit var vm: KioskViewModel
    private lateinit var server: FakeServer
    private val scope = CoroutineScope(Dispatchers.Main.immediate)
    private val seen = CopyOnWriteArrayList<UiState>()

    @Before fun setUp() {
        readerStarted = false
        startWorkManager()
        server = FakeServer()
        vm = KioskViewModel(testApp())
        scope.launch { vm.ui.collect { seen += it } }
        vm.start()
        waitUntil("the pairing screen") { vm.ui.value.phase == Phase.Unpaired }
    }

    @After fun tearDown() {
        vm.viewModelScope.cancel()
        onStore { clear() }
        scope.cancel()
        server.close()
        clearWorkManager()
    }

    private fun pair(url: String = server.url, code: String = "123456") {
        vm.onUrlChange(url)
        vm.onCodeChange(code)
        vm.pair()
    }

    private fun pairAndWait() {
        pair()
        waitUntil("pairing to finish") { vm.ui.value.phase == Phase.Paired && !vm.ui.value.form.busy }
    }

    private fun assertRefused(reason: PairResult.Reason) {
        waitUntil("the refusal") { vm.ui.value.form.error != null }
        assertEquals(reason, vm.ui.value.form.error)
        assertEquals(Phase.Unpaired, vm.ui.value.phase)
        assertEquals(Overlay.None, vm.ui.value.overlay)
        assertFalse(vm.ui.value.form.busy)
    }

    @Test fun `pairing opens the setup step and never shows the giving screen first`() {
        pairAndWait()
        assertEquals(Overlay.Setup, vm.ui.value.overlay)
        assertFalse(vm.ui.value.locked)
        val paired = seen.filter { it.phase == Phase.Paired }
        assertTrue(paired.isNotEmpty())
        assertTrue("the giving screen flashed up", paired.all { it.overlay == Overlay.Setup })
    }

    @Test fun `Start the kiosk leaves setup and locks`() {
        pairAndWait()
        vm.closeOverlay()
        settle()
        assertEquals(Overlay.None, vm.ui.value.overlay)
        assertTrue(vm.ui.value.locked)
    }

    @Test fun `no payment can start behind the setup step`() {
        onStore { saveConfig(TEST_CONFIG) }
        pairAndWait()
        vm.chooseAmount(5_000)
        settleAWhile()
        assertEquals(GivingState(), vm.ui.value.giving)
        assertFalse(server.requests.any { "payment" in it })
    }

    @Test fun `a refused code leaves no setup step behind`() {
        server.pairStatus = 401
        pair()
        assertRefused(PairResult.Reason.CODE_REJECTED)
    }

    @Test fun `too many tries says so`() {
        server.pairStatus = 429
        pair()
        assertRefused(PairResult.Reason.TOO_MANY_TRIES)
    }

    @Test fun `a short code or an unreachable server leaves no setup step behind`() {
        pair(code = "123")
        assertRefused(PairResult.Reason.INVALID_CODE)
        pair(url = CLOSED_PORT)
        assertRefused(PairResult.Reason.UNREACHABLE)
    }

    /** Every write to the store repeats "unpaired", and one can land while the server is thinking. */
    @Test fun `a store write while pairing does not close the setup step`() {
        server.holdPairing = true
        pair()
        waitUntil("the request") { "/api/kiosk/pair" in server.requests }
        onStore { savePinLockout(1, 5L) }
        settleAWhile()
        server.holdPairing = false
        waitUntil("the pairing") { vm.ui.value.phase == Phase.Paired }
        assertEquals(Overlay.Setup, vm.ui.value.overlay)
    }

    @Test fun `pairing clears what an earlier session left open`() {
        vm.poke("overlay" to Overlay.Maintenance, "maintUnlockedViaPin" to true, "pin" to PinState(attempts = 4))
        pairAndWait()
        assertEquals(Overlay.Setup, vm.ui.value.overlay)
        assertFalse(vm.ui.value.exitAllowed)
        assertEquals(PinState(), vm.ui.value.pin)
    }

    private fun openMaintenanceWithPin() {
        pairAndWait()
        vm.poke("overlay" to Overlay.Maintenance, "maintUnlockedViaPin" to true)
        assertTrue(vm.ui.value.exitAllowed)
    }

    private fun assertBackToSquareOne() {
        waitUntil("the pairing screen") { vm.ui.value.phase == Phase.Unpaired && vm.ui.value.overlay == Overlay.None }
        assertFalse(vm.ui.value.exitAllowed)
        assertFalse(vm.ui.value.locked)
        // …and none of it comes back with the next pairing.
        server.revoked = false
        pairAndWait()
        assertEquals(Overlay.Setup, vm.ui.value.overlay)
        assertFalse(vm.ui.value.exitAllowed)
    }

    @Test fun `Re-pair takes back maintenance and exit rights`() {
        openMaintenanceWithPin()
        vm.rePair()
        assertBackToSquareOne()
    }

    @Test fun `a revoke from the server takes back maintenance and exit rights`() {
        openMaintenanceWithPin()
        server.revoked = true
        // A heartbeat already in flight has to land before the next one is due.
        waitUntil("the revoke") { passTime(1_000); vm.ui.value.phase == Phase.Unpaired }
        assertBackToSquareOne()
    }

    @Test fun `Stripe is not started until the kiosk is paired`() {
        settleAWhile()
        assertFalse(readerStarted)
        server.pairStatus = 401
        pair()
        assertRefused(PairResult.Reason.CODE_REJECTED)
        assertFalse(readerStarted)
        assertFalse(server.requests.any { "connection-token" in it })

        server.pairStatus = 200
        pairAndWait()
        assertTrue("control: pairing should start it", readerStarted)
    }
}
