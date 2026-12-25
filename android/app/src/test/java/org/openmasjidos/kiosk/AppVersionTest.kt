// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import org.junit.Assert.assertEquals
import org.junit.Test

/** The tablet's copy of the rule in server/src/config.test.ts. */
class AppVersionTest {
    @Test fun `an update is offered only for a newer app`() {
        for ((latest, installed, newer) in listOf(
            Triple("0.14.0", "0.15.0-dev.3", false), // the reported case: an older app offered as an update
            Triple("0.15.0-dev.3", "0.14.0", true),
            Triple("0.15.0-dev.10", "0.15.0-dev.9", true),
            Triple("0.15.0-dev.9", "0.15.0-dev.10", false),
            Triple("0.15.0", "0.15.0-dev.10", true),
            Triple("0.15.0-dev.10", "0.15.0", false),
            Triple("0.10.0", "0.9.34", true),
            Triple("0.15.0", "0.15.0", false),
        )) assertEquals("$latest over $installed", newer, isNewerVersion(latest, installed))
    }
}
