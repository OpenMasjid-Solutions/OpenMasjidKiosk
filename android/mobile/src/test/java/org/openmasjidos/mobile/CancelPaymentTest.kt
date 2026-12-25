// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.mobile

import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Test
import org.openmasjidos.kiosk.readers.PaymentController
import org.openmasjidos.kiosk.readers.ReaderConn

/** Cancel means the gift is over: not a reader still waiting for the last donor's card, and not a late
 *  error on top of the next donor's gift. */
class CancelPaymentTest : PhoneTest() {
    private val asked = AtomicInteger()

    /** Cancel while the server is still starting the payment, then let it answer. */
    private fun cancelThenAnswer(answer: Pair<Int, String>) {
        val hold = CountDownLatch(1)
        openPairedPhone { path ->
            if (path == "/api/kiosk/payment-intents") {
                asked.incrementAndGet()
                hold.await()
                answer
            } else {
                503 to "{}"
            }
        }
        pretendReader(ReaderConn.Connected)
        vm.takePayment(5_000)
        waitUntil { asked.get() == 1 }
        vm.cancelCollect()
        hold.countDown()
        settleAWhile()
    }

    @Test fun `a payment that starts after Cancel never reaches the reader`() {
        cancelThenAnswer(200 to """{"data":{"paymentIntentId":"pi_1","clientSecret":"s","chargeMinor":5000}}""")
        assertEquals(Collect.Idle, vm.collect.value)
    }

    @Test fun `a payment that fails after Cancel says nothing`() {
        cancelThenAnswer(502 to "{}")
        assertEquals(Collect.Idle, vm.collect.value)
    }

    @Test fun `control - a failure nobody canceled is shown`() {
        openPairedPhone { 502 to "{}" }
        pretendReader(ReaderConn.Connected)
        vm.takePayment(5_000)
        waitUntil { vm.collect.value is Collect.Failed }
    }

    @Test fun `Cancel is too late once the card has been read`() {
        openPairedPhone { 503 to "{}" }
        val tapped = Collect.Tap(5_000, null)
        @Suppress("UNCHECKED_CAST")
        (field(vm, "_collect").get(vm) as kotlinx.coroutines.flow.MutableStateFlow<Collect>).value = tapped
        val confirming = field(PaymentController, "confirming")
        confirming.set(PaymentController, true)
        try {
            vm.cancelCollect()
            assertEquals(tapped, vm.collect.value)
        } finally {
            confirming.set(PaymentController, false)
        }
        vm.cancelCollect()
        assertEquals(Collect.Idle, vm.collect.value)
    }
}
