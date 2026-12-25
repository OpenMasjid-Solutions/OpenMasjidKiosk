// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.openmasjidos.kiosk.readers.ReaderConn
import org.openmasjidos.kiosk.readers.ReaderManager
import org.openmasjidos.kiosk.readers.ReaderTransport
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** A scan for a new reader runs until the person who started it is done, and no longer. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ReaderScanTest {
    private lateinit var vm: KioskViewModel

    @Before fun setUp() {
        startWorkManager()
        vm = KioskViewModel(testApp())
        vm.start()
        settle()
        ShadowTerminal.saysStarted = true
    }

    @After fun tearDown() {
        ShadowTerminal.saysStarted = false
        vm.viewModelScope.cancel()
        ReaderManager.reset()
        onStore { clear() }
        clearWorkManager()
    }

    /** The state is set before the SDK is asked, which is as far as this gets. */
    private fun scan(transport: ReaderTransport, auto: Boolean = false) {
        runCatching { ReaderManager.startDiscovery(transport, auto) }
        assertEquals(ReaderConn.Discovering, ReaderManager.state.value.conn)
    }

    @Test fun `the reader health check leaves a Bluetooth scan alone while auto-connect is on USB`() {
        field(ReaderManager, "autoEnabled").set(ReaderManager, true)
        field(ReaderManager, "autoLocationId").set(ReaderManager, "tml_test")
        scan(ReaderTransport.Bluetooth)
        val healthCheck = ReaderManager.javaClass.getDeclaredMethod("healthCheck").apply { isAccessible = true }
        runCatching { healthCheck.invoke(ReaderManager) }
        assertEquals(ReaderConn.Discovering, ReaderManager.state.value.conn)
        assertEquals(ReaderTransport.Bluetooth, ReaderManager.state.value.transport)
    }

    /** Giving up on the change must not cost the kiosk its reader. */
    @Test fun `looking for another reader lets go of this one, and remembers it if it is on USB`() {
        ShadowTerminal.saysStarted = false // so that the scan says it was asked for, in an error
        for ((current, remembered) in listOf(ReaderTransport.Usb to true, ReaderTransport.Bluetooth to false)) {
            field(ReaderManager, "autoEnabled").set(ReaderManager, true)
            field(ReaderManager, "connectedTransport").set(ReaderManager, current)
            pretendReader(ReaderConn.Connected)
            vm.scanForReaders(ReaderTransport.Bluetooth)
            settle()
            assertEquals(ReaderConn.NotConnected, ReaderManager.state.value.conn)
            assertNull(ReaderManager.state.value.error)
            passTime(300)
            assertNotNull("no scan was started", ReaderManager.state.value.error)
            assertEquals("$current", remembered, field(ReaderManager, "autoEnabled").get(ReaderManager))
        }
    }

    @Test fun `leaving maintenance ends a scan left running, but not the kiosk's own`() {
        for ((auto, after) in listOf(false to ReaderConn.NotConnected, true to ReaderConn.Discovering)) {
            vm.poke("overlay" to Overlay.Maintenance)
            scan(ReaderTransport.Bluetooth, auto)
            settle()
            assertEquals("still in maintenance", ReaderConn.Discovering, ReaderManager.state.value.conn)
            vm.closeOverlay()
            settle()
            assertEquals("auto=$auto", after, ReaderManager.state.value.conn)
        }
    }
}
