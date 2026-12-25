// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk.ui

import android.Manifest
import android.app.Application
import android.content.Context
import android.content.Intent
import android.location.LocationManager
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.Lifecycle
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openmasjidos.kiosk.R
import org.openmasjidos.kiosk.kiosk.playProtect
import org.openmasjidos.kiosk.kiosk.playProtectIntent
import org.openmasjidos.kiosk.local.Diagnostics
import org.openmasjidos.kiosk.readers.ReaderConn
import org.openmasjidos.kiosk.readers.ReaderTransport
import org.openmasjidos.kiosk.readers.ReaderUiState
import org.openmasjidos.kiosk.ui.theme.SakinaTheme
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The settings screen a maintainer gets after the PIN, and the same checklist on the setup step. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w1280dp-h720dp-land")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class KioskSettingsTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val app: Application get() = RuntimeEnvironment.getApplication()
    private val events = mutableListOf<String>()
    private val opened = mutableListOf<Intent>()

    private fun show(reader: ReaderUiState = ReaderUiState(), latest: String = "") {
        compose.setContent {
            SakinaTheme(darkTheme = true) {
                MaintenanceScreen(
                    diagnostics = Diagnostics(online = true, battery = 50, charging = false, appVersion = "1.0.0", latestAppVersion = latest),
                    reader = reader, locationId = "tml_x", exitAllowed = true, isDeviceOwner = false,
                    canRemoveFullLock = false, updating = false, onScanReaders = { events += "scan $it" },
                    onStopReaderScan = {}, onConnectReader = {}, onDisconnectReader = { events += "disconnect" },
                    onInstallReaderUpdate = {}, onDismissReaderError = {}, onReaderPermissionDenied = {},
                    onUpdateApp = { events += "update" }, onOpenSettings = {}, onLeaveLockdown = { events += "unlock" },
                    onOpenIntent = { events += "open"; opened += it }, onReturn = { events += "return" },
                    onRePair = { events += "re-pair" }, onExit = { events += "exit" }, onRemoveFullLock = {},
                )
            }
        }
        compose.waitForIdle()
    }

    private fun tap(text: String) {
        compose.onNodeWithText(text).performClick()
        compose.waitForIdle()
    }

    private fun allow(vararg permissions: String) = shadowOf(app).grantPermissions(*permissions)

    private val location = arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
    private val bluetooth = arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)

    private fun appUpdates(allowed: Boolean) = shadowOf(app.packageManager).setCanRequestPackageInstalls(allowed)

    private fun locationSwitch(on: Boolean) =
        shadowOf(app.getSystemService(Context.LOCATION_SERVICE) as LocationManager).setLocationEnabled(on)

    /** A tab, as opposed to the card of the same name. */
    private fun tab(title: String) =
        compose.onNode(hasText(title) and SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Tab))

    private fun openTab(title: String) {
        tab(title).performClick()
        compose.waitForIdle()
    }

    private fun top(text: String) = compose.onNodeWithText(text).top()
    private fun SemanticsNodeInteraction.top() = getUnclippedBoundsInRoot().top.value
    private fun SemanticsNodeInteraction.left() = getUnclippedBoundsInRoot().left.value

    @Test fun `with something missing it opens on Permissions, the missing ones on top`() {
        allow(*location)
        appUpdates(allowed = true)
        locationSwitch(on = false)
        show()
        tab("Permissions").assertIsSelected()
        compose.onNodeWithText("2 needed").assertIsDisplayed()
        for (missing in listOf("Nearby devices (Bluetooth)", "Location switch")) {
            for (set in listOf("App updates", "Location permission")) {
                assertTrue("$missing below $set", top(missing) < top(set))
            }
        }
    }

    @Test fun `with nothing missing it opens on the card reader, and stays put when that changes`() {
        allow(*location, *bluetooth)
        appUpdates(allowed = true)
        locationSwitch(on = true)
        show()
        tab("Card reader").assertIsSelected()
        compose.onNodeWithText("✓ All 5 required permissions are set").assertIsDisplayed()
        locationSwitch(on = false)
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED).moveToState(Lifecycle.State.RESUMED)
        compose.waitForIdle()
        compose.onNodeWithText("1 required permission missing").assertIsDisplayed() // re-read on return
        tab("Card reader").assertIsSelected()
    }

    @Test fun `Fix next missing unlocks first, then opens the first missing item`() {
        appUpdates(allowed = false)
        show()
        tap("Fix next missing")
        assertEquals(listOf("unlock", "open"), events)
        assertEquals(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, opened.single().action)
    }

    @Test fun `Fix next missing asks for Bluetooth and location in one prompt`() {
        appUpdates(allowed = true)
        show()
        tap("Fix next missing")
        assertEquals(listOf("unlock"), events)
        val asked = shadowOf(compose.activity).lastRequestedPermission.requestedPermissions.toSet()
        assertEquals((bluetooth + location).toSet(), asked)
    }

    @Test fun `each row's own button unlocks first too`() {
        allow(*location, *bluetooth)
        appUpdates(allowed = true)
        locationSwitch(on = false)
        show()
        tap("Open setting")
        assertEquals(listOf("unlock", "open"), events)
        assertEquals(Settings.ACTION_LOCATION_SOURCE_SETTINGS, opened.single().action)
    }

    @Test fun `the optional extras and the long notes stay folded until asked for`() {
        show()
        compose.onNodeWithText("Remote screen and shade lock").assertDoesNotExist()
        compose.onNodeWithText("BOTTOM NAVIGATION BAR", substring = true).assertDoesNotExist()
        compose.onNodeWithText("optional ▾", substring = true).performScrollTo().performClick()
        compose.onNodeWithText("Remote screen and shade lock").assertExists()
        compose.onNodeWithText("BOTTOM NAVIGATION BAR", substring = true).assertExists()
        tap("Hide ▴")
        compose.onNodeWithText("Remote screen and shade lock").assertDoesNotExist()
    }

    private fun assertBarIsThere() {
        for (text in listOf("Kiosk Settings", "Server connected", "Battery 50% · Check power cable", "Exit kiosk", "Return to kiosk")) {
            compose.onNodeWithText(text).assertIsDisplayed()
        }
    }

    @Test fun `a wide screen has the tabs beside the content, and the bar on every tab`() {
        show()
        for (tab in listOf("Card reader", "Permissions", "App & tablet", "Advanced")) {
            openTab(tab)
            tab(tab).assertIsSelected()
            assertBarIsThere()
        }
        assertEquals(tab("Permissions").left(), tab("Advanced").left(), 1f)
        assertTrue(tab("Permissions").top() < tab("Advanced").top())
        assertTrue(compose.onNodeWithText("Diagnostics").left() > tab("Advanced").left())
    }

    @Test
    @Config(qualifiers = "w600dp-h960dp-port")
    fun `a narrow screen has the tabs in a strip above the content`() {
        show()
        assertBarIsThere()
        assertEquals(tab("Card reader").top(), tab("App & tablet").top(), 1f)
        assertTrue(tab("Card reader").left() < tab("App & tablet").left())
        assertTrue(top("Required permissions") > tab("App & tablet").top())
        tab("Advanced").performScrollTo()
        openTab("Advanced")
        compose.onNodeWithText("Diagnostics").assertIsDisplayed()
        assertBarIsThere()
    }

    @Test fun `the connected reader can be let go, or changed for a Bluetooth one`() {
        allow(*location, *bluetooth)
        appUpdates(allowed = false)
        show(ReaderUiState(transport = ReaderTransport.Usb, conn = ReaderConn.Connected, connectedLabel = "Card reader (STRM1)", battery = 85, charging = true))
        openTab("Card reader")
        compose.onNodeWithText("Reader M2 ready").assertIsDisplayed()
        compose.onNodeWithText("Connected via USB · Ready for tap or chip · Battery 85% (Charging)").assertIsDisplayed()
        tap("Disconnect")
        tap("Find Bluetooth reader")
        assertEquals(listOf("disconnect", "scan Bluetooth"), events)
        compose.onNodeWithText("1 required permission missing").assertIsDisplayed()
        tap("Fix permissions")
        compose.onNodeWithText("Required permissions").assertIsDisplayed()
    }

    /** [consent] is what Android has written down: null = it won't say. */
    private fun playStore(consent: Int?) {
        shadowOf(app.packageManager).installPackage(android.content.pm.PackageInfo().apply { packageName = "com.android.vending" })
        if (consent != null) Settings.Global.putInt(app.contentResolver, "package_verifier_user_consent", consent)
    }

    @Test fun `Play Protect is read as Android writes it down`() {
        assertEquals("no Play Store", "none", playProtect(app))
        playStore(null)
        assertEquals("unknown", playProtect(app))
        for ((consent, said) in listOf(1 to "on", 0 to "off", -1 to "off", 7 to "unknown")) {
            playStore(consent)
            assertEquals(said, playProtect(app))
        }
        Settings.Global.putString(app.contentResolver, "package_verifier_user_consent", "yes")
        assertEquals("unknown", playProtect(app))
    }

    private val playProtectPage = android.content.ComponentName("com.google.android.gms", "com.google.android.gms.security.settings.VerifyAppsSettingsActivity")

    @Test fun `with Play Protect on, the checklist says so and opens its page`() {
        playStore(1)
        shadowOf(app.packageManager).addOrUpdateActivity(android.content.pm.ActivityInfo().apply {
            packageName = playProtectPage.packageName; name = playProtectPage.className; exported = true
        })
        show()
        compose.onNodeWithText(app.getString(R.string.play_protect_body)).assertExists()
        compose.onNodeWithText(" of 5 set", substring = true).assertExists()
        events.clear()
        tap(app.getString(R.string.play_protect_open))
        assertEquals(listOf("unlock", "open"), events)
        assertEquals(playProtectPage, opened.single().component)
    }

    @Test fun `without that page it opens the Play Store, and nothing is shown with Play Protect off`() {
        playStore(null)
        val store = android.content.ComponentName("com.android.vending", "com.android.vending.Store")
        shadowOf(app.packageManager).apply {
            addActivityIfNotPresent(store)
            addIntentFilterForActivity(store, android.content.IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) })
        }
        assertEquals("com.android.vending", playProtectIntent(app)?.component?.packageName)
        show()
        compose.onNodeWithText(app.getString(R.string.play_protect_body_unknown)).assertExists()
        playStore(0)
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.waitForIdle()
        compose.onNodeWithText(app.getString(R.string.play_protect_title)).assertDoesNotExist()
    }

    @Test fun `re-pairing takes a second, separate tap`() {
        show()
        openTab("App & tablet")
        tap("Re-pair this kiosk")
        assertEquals(emptyList<String>(), events)
        tap("Keep it paired")
        tap("Re-pair this kiosk")
        tap("Yes, unpair it")
        assertEquals(listOf("re-pair"), events)
    }

    @Test fun `a new version is announced on its tab`() {
        show(latest = "1.1.0")
        compose.onNodeWithText("Update").assertIsDisplayed()
        openTab("App & tablet")
        tap("Update app")
        assertEquals(listOf("update"), events)
    }
}
