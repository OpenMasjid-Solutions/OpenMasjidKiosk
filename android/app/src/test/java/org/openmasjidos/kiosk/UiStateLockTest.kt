// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openmasjidos.kiosk.local.KioskConfig

/** The lock rule, in every combination: when the tablet is locked, and when leaving the app is undone. */
class UiStateLockTest {
    private data class Case(val ui: UiState, val exiting: Boolean, val excursion: Boolean)

    private val cases = buildList {
        for (phase in Phase.entries) for (rePair in listOf(null, RePairReason.CertChanged))
            for (overlay in Overlay.entries) for (pinEntered in listOf(false, true))
                for (exiting in listOf(false, true)) for (excursion in listOf(false, true))
                    add(Case(UiState(phase = phase, rePair = rePair, overlay = overlay, exitAllowed = pinEntered), exiting, excursion))
    }

    @Test fun `only a paired kiosk past setup, with no lockout, is locked`() {
        val locked = cases.map { it.ui }.filter { it.locked }.map { Triple(it.phase, it.rePair, it.overlay) }.toSet()
        assertEquals(
            setOf(
                Triple(Phase.Paired, null, Overlay.None),
                Triple(Phase.Paired, null, Overlay.Pin),
                Triple(Phase.Paired, null, Overlay.Maintenance),
            ),
            locked,
        )
    }

    @Test fun `leaving is undone only for a locked kiosk nobody was allowed to leave`() {
        for ((ui, exiting, excursion) in cases) {
            val verifiedMaintenance = ui.overlay == Overlay.Maintenance && ui.exitAllowed
            assertEquals(
                "$ui exiting=$exiting excursion=$excursion",
                ui.locked && !exiting && !excursion && !verifiedMaintenance,
                ui.returnsWhenLeft(exiting, excursion),
            )
        }
        // The rows that matter, spelled out rather than computed.
        val giving = UiState(phase = Phase.Paired)
        assertTrue(giving.returnsWhenLeft(exiting = false, onExcursion = false))
        assertTrue(giving.copy(overlay = Overlay.Pin).returnsWhenLeft(exiting = false, onExcursion = false))
        assertTrue(giving.copy(overlay = Overlay.Maintenance).returnsWhenLeft(exiting = false, onExcursion = false))
        assertFalse(giving.copy(overlay = Overlay.Maintenance, exitAllowed = true).returnsWhenLeft(exiting = false, onExcursion = false))
        assertFalse(giving.copy(overlay = Overlay.Setup).returnsWhenLeft(exiting = false, onExcursion = false))
        assertFalse(giving.returnsWhenLeft(exiting = true, onExcursion = false))
        assertFalse(giving.returnsWhenLeft(exiting = false, onExcursion = true))
        assertFalse(UiState(phase = Phase.Unpaired).returnsWhenLeft(exiting = false, onExcursion = false))
    }

    @Test fun `the full lock can be removed with the PIN, or when no PIN is set, but not before we know`() {
        fun config(hash: String) = KioskConfig(version = 1, pinHash = hash, currency = "USD", locationId = "", masjidName = null)
        assertFalse(UiState(config = null).mayRemoveFullLock)
        assertFalse(UiState(config = config("scrypt\$x")).mayRemoveFullLock)
        assertTrue(UiState(config = config("scrypt\$x"), exitAllowed = true).mayRemoveFullLock)
        assertTrue(UiState(config = config("")).mayRemoveFullLock)
    }
}
