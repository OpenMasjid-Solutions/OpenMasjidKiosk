// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.mobile

import org.junit.Assert.assertEquals
import org.junit.Test

/** A phone an admin removed says so when it is opened. No reader connects to it any more, so waiting for
 *  a payment to fail would mean never saying it. */
class RemovedPhoneTest : PhoneTest() {
    @Test fun `a removed phone says so as soon as it is opened, until it is disconnected`() {
        openPairedPhone { 401 to NO }
        waitUntil { vm.collect.value != Collect.Idle }
        assertEquals(Collect.Failed(PHONE_REMOVED), vm.collect.value)
        vm.unpair()
        waitUntil { vm.screen.value == Screen.Pair && vm.collect.value == Collect.Idle }
    }

    @Test fun `any other trouble at opening stays quiet`() {
        openPairedPhone { 503 to NO }
        settleAWhile()
        assertEquals(Collect.Idle, vm.collect.value)
    }

    private companion object {
        const val NO = """{"error":"no"}"""
    }
}
