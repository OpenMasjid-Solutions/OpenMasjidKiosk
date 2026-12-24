// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import android.Manifest.permission.ACCESS_COARSE_LOCATION
import android.Manifest.permission.ACCESS_FINE_LOCATION
import android.Manifest.permission.BLUETOOTH_SCAN
import org.junit.Assert.assertEquals
import org.junit.Test
import org.openmasjidos.kiosk.readers.withCoarseLocation

class ReaderPermissionRequestTest {
    @Test fun `precise location is always asked for together with approximate`() {
        assertEquals(listOf(ACCESS_FINE_LOCATION, ACCESS_COARSE_LOCATION), withCoarseLocation(listOf(ACCESS_FINE_LOCATION)))
        assertEquals(listOf(BLUETOOTH_SCAN), withCoarseLocation(listOf(BLUETOOTH_SCAN)))
    }
}
