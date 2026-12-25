// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.view.WindowManager
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.lifecycle.ViewModelProvider
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openmasjidos.kiosk.kiosk.RemoteScreen
import org.openmasjidos.kiosk.kiosk.RemoteState
import org.openmasjidos.kiosk.kiosk.TabletScreen
import org.openmasjidos.kiosk.kiosk.kioskPermissionRows
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config

/** The real kiosk under a remote screen: what an admin's touch can't do, what stays hidden while the
 *  kiosk is behind Android's settings, and that everything locks again. No payment can happen (KioskHarness). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w800dp-h1280dp")
class RemoteKioskTest {
    @get:Rule val compose = createEmptyComposeRule()

    private lateinit var controller: ActivityController<MainActivity>
    private val activity get() = controller.get()
    private val vm get() = ViewModelProvider(activity)[KioskViewModel::class.java]
    private val remote get() = RemoteScreen.kiosk!!
    private val giving get() = settle().let { vm.ui.value.giving }

    private object Tablet : TabletScreen {
        override fun size() = TabletScreen.Size(800, 1280)
        override suspend fun picture() = TabletScreen.Shot(byteArrayOf(1), size())
        override suspend fun stroke(x: Float, y: Float, x2: Float, y2: Float, ms: Long) = Unit
        override fun press(key: TabletScreen.Key) = Unit
        override fun closeShade() = Unit
        override fun pill(watched: Boolean?, rotation: Int) = Unit
        override fun asleep() = false
        override fun mayShow(app: String) = app == "settings"
        override fun isPrompt(app: String) = false
        override fun kioskIsHome() = false
        override fun alwaysComesBack() = true
        override fun nameOf(app: String) = app
        override fun canType() = true
        override fun type(text: String) = Unit
        override fun enter() = Unit
        override fun backspace() = Unit
    }

    @Before fun setUp() {
        startWorkManager()
        RemoteScreen.look() // blocked: the clock starts again with each test
        RemoteScreen.tablet = Tablet
    }

    @After fun tearDown() {
        if (::controller.isInitialized) controller.pause().stop().destroy()
        RemoteScreen.tablet = null
        onStore { clear() }
        clearWorkManager()
    }

    private fun launch(url: String = CLOSED_PORT, cert: String = "00") {
        onStore { saveConfig(TEST_CONFIG); savePairing(url, "token", "device", cert) }
        controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        waitUntil("the giving screen") { vm.ui.value.phase == Phase.Paired && vm.ui.value.config != null }
        passTime(2_000)
        compose.waitForIdle()
    }

    private fun press(text: String) {
        compose.onNodeWithText(text).performClick()
        compose.waitForIdle()
        settle()
    }

    private fun shown(text: Int) = compose.onAllNodes(hasText(activity.getString(text))).fetchSemanticsNodes().isNotEmpty()

    @Test fun `an admin's touch on the giving home starts nothing, and a donor's still does`() {
        launch()
        assertEquals(RemoteState.Live, RemoteScreen.look())
        remote.remoteTouch(true)
        passTime(3_000) // however long Android takes over it
        fun everything() {
            press("$50")
            press("Choose your own amount")
            vm.chooseAmount(5_000)
            vm.setMonthly(true)
            vm.setCoverFees(true)
            vm.setTuitionStudentCode("YUS1234")
            vm.tuitionIdentify()
            repeat(12) { vm.onSecretTap() }
        }
        everything()
        assertEquals(GivingState(), giving)
        assertEquals(Overlay.None, vm.ui.value.overlay)
        remote.remoteTouch(false)
        press("$50") // the end of the touch, arriving late
        assertEquals(GivingState(), giving)
        passTime(1_100)
        press("$50")
        assertNotEquals(GivingStep.Amount, giving.step)
        assertEquals(RemoteState.Payment, RemoteScreen.look())
    }

    @Test fun `the amount pad hides the screen, and an abandoned one goes away`() {
        launch()
        press("Choose your own amount")
        assertTrue(giving.enteringAmount)
        assertEquals(RemoteState.Payment, RemoteScreen.look())
        press("Back")
        passTime(2_000)
        assertEquals(RemoteState.Live, RemoteScreen.look())
        press("Choose your own amount")
        passTime(46_000)
        assertFalse(giving.enteringAmount)
    }

    /** `ui` stops being kept up to date a few seconds after the kiosk is out of sight. */
    @Test fun `a donor's state still hides the screen while Android's settings are in front`() {
        launch()
        controller.pause().stop()
        RemoteScreen.appInFront("settings")
        passTime(20_000)
        assertEquals(RemoteState.Live, RemoteScreen.look())
        vm.poke("giving" to GivingState(step = GivingStep.Card, amountMinor = 5_000))
        assertEquals("the snapshot the screen is drawn from is stale", GivingStep.Amount, vm.ui.value.giving.step)
        assertEquals(RemoteState.Payment, RemoteScreen.look())
        vm.poke("giving" to GivingState(), "overlay" to Overlay.Pin)
        assertEquals(RemoteState.Private, RemoteScreen.look())
        controller.start().resume()
    }

    @Test fun `opened remotely, Kiosk Settings has no Exit, no Re-pair and no way to remove the lock`() {
        launch()
        remote.openSettingsRemotely()
        settle()
        compose.waitForIdle()
        assertEquals(Overlay.Maintenance, vm.ui.value.overlay)
        assertEquals(RemoteState.Live, RemoteScreen.look())
        assertTrue(shown(R.string.maintenance_return))
        assertFalse(shown(R.string.maintenance_exit))
        press(activity.getString(R.string.tab_tablet))
        assertTrue(shown(R.string.maintenance_android_settings))
        assertFalse(shown(R.string.maintenance_repair))
        vm.rePair()
        settleAWhile()
        assertEquals(Phase.Paired, vm.ui.value.phase)
        assertTrue("still held", leavingIsUndone())
    }

    @Test fun `a touch from elsewhere takes away what the PIN had opened`() {
        launch()
        vm.poke("overlay" to Overlay.Maintenance, "maintUnlockedViaPin" to true)
        compose.waitForIdle()
        assertTrue(shown(R.string.maintenance_exit))
        remote.remoteTouch(true)
        remote.remoteTouch(false)
        settle()
        compose.waitForIdle()
        assertFalse(shown(R.string.maintenance_exit))
        vm.rePair()
        settleAWhile()
        assertEquals(Phase.Paired, vm.ui.value.phase)
    }

    private fun leavingIsUndone(): Boolean {
        while (shadowOf(activity).nextStartedActivity != null) Unit
        controller.userLeaving()
        return shadowOf(activity).nextStartedActivity?.component == ComponentName(activity, MainActivity::class.java)
    }

    @Test fun `stepping out is left alone, and closing puts the giving screen back and locks it`() {
        launch()
        remote.openSettingsRemotely()
        settle()
        RemoteScreen.leaveKiosk!!()
        assertFalse("pulled itself over the admin", leavingIsUndone())
        controller.pause()
        passTime(60_000)
        remote.closeSettings()
        controller.resume()
        settle()
        assertEquals(Overlay.None, vm.ui.value.overlay)
        assertTrue("did not lock again", leavingIsUndone())
    }

    @Test fun `Android's settings open from the giving screen, stay in front, and it locks again after`() {
        launch()
        while (shadowOf(activity).nextStartedActivity != null) Unit
        assertTrue(RemoteScreen.openAndroidSettings!!())
        assertEquals(android.provider.Settings.ACTION_SETTINGS, shadowOf(activity).nextStartedActivity?.action)
        assertFalse("pulled itself over Android's settings", leavingIsUndone())
        controller.pause()
        passTime(60_000)
        controller.resume()
        settle()
        assertTrue("did not lock again", leavingIsUndone())
    }

    @Test fun `closing doesn't disturb a donor`() {
        launch()
        press("Choose your own amount")
        remote.closeSettings()
        assertTrue(giving.enteringAmount)
    }

    @Test fun `every hidden kiosk screen is kept out of screenshots too`() {
        launch()
        fun secure() = activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0
        fun wait() = compose.mainClock.advanceTimeBy(2_000) // the screen's own clock, not the tablet's
        fun after(vararg to: Pair<String, Any?>): Boolean { vm.poke(*to); compose.waitForIdle(); return secure() }
        wait()
        assertFalse("the giving home", secure())
        assertFalse("Kiosk Settings", after("overlay" to Overlay.Maintenance))
        for (o in listOf(Overlay.Pin, Overlay.Setup)) assertTrue("$o", after("overlay" to o))
        assertTrue("still fading out", after("overlay" to Overlay.None))
        wait()
        assertFalse(secure())
        for (s in listOf(GivingStep.Details, GivingStep.Card, GivingStep.Thanks)) {
            assertTrue("$s", after("giving" to GivingState(step = s)))
        }
    }

    @Test fun `an admin's session is joined from the check-in, and the background one leaves it alone`() {
        FakeServer().use { server ->
            server.answers["/api/kiosk/heartbeat"] = 200 to """{"data":{"configVersion":1,"revoked":false,"remote":"abc123"}}"""
            launch(server.url, cert = FakeServer.fingerprint)
            waitUntil("the tablet to report its screen") {
                passTime(500)
                server.requests.any { it.startsWith("/api/kiosk/remote/abc123?state=live&picture=1&rotation=0&wait=") }
            }
        }
    }

    @Test fun `the permission is offered on a fully locked tablet as well, with Android 13's extra step`() {
        val dpm = testApp().getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
        fun row() = kioskPermissionRows(testApp()).single { it.id == "shade" }
        assertFalse(row().required)
        shadowOf(dpm).setDeviceOwner(ComponentName(testApp(), KioskAdminReceiver::class.java))
        assertEquals(R.string.perm_shade_title, row().title)
        assertTrue(testApp().getString(row().detail).contains("Allow restricted settings"))
        assertEquals(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS, row().settings?.action)
    }
}
