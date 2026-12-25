// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import android.accessibilityservice.AccessibilityService
import android.app.ActivityManager
import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.provider.Settings
import android.view.accessibility.AccessibilityEvent
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.ViewModelProvider
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openmasjidos.kiosk.kiosk.RemoteScreen
import org.openmasjidos.kiosk.kiosk.ShadeGuardService
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowToast

/** The real activity: what it starts by itself, when it pulls itself back, and how it leaves. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w800dp-h1280dp")
class MainActivityTest {
    @get:Rule val compose = createEmptyComposeRule()

    private lateinit var controller: ActivityController<MainActivity>
    private val activity get() = controller.get()
    private val vm get() = ViewModelProvider(activity)[KioskViewModel::class.java]

    @Before fun setUp() {
        startWorkManager()
        addLauncher(isDefault = true)
    }

    @After fun tearDown() {
        if (::controller.isInitialized) controller.pause().stop().destroy()
        onStore { clear() }
        clearWorkManager()
    }

    private val homeFilter = IntentFilter(Intent.ACTION_MAIN).apply {
        addCategory(Intent.CATEGORY_HOME)
        addCategory(Intent.CATEGORY_DEFAULT)
    }

    /** The tablet's own launcher, and which of it and the kiosk is the Home app. */
    private fun addLauncher(isDefault: Boolean) {
        val launcher = ComponentName("com.example.launcher", "com.example.launcher.Home")
        shadowOf(testApp().packageManager).apply {
            addActivityIfNotPresent(launcher)
            addIntentFilterForActivity(launcher, homeFilter)
        }
        setHome(if (isDefault) launcher else ComponentName(testApp(), MainActivity::class.java))
    }

    @Suppress("DEPRECATION")
    private fun setHome(home: ComponentName) = testApp().packageManager.run {
        clearPackagePreferredActivities("com.example.launcher")
        clearPackagePreferredActivities(testApp().packageName)
        addPreferredActivity(homeFilter, IntentFilter.MATCH_CATEGORY_EMPTY, null, home)
    }

    private fun kioskIsHome() = setHome(ComponentName(testApp(), MainActivity::class.java))

    private fun launchUnpaired() {
        controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        waitUntil("the pairing screen") { vm.ui.value.phase == Phase.Unpaired }
    }

    private fun launchPaired(pinHash: String = TEST_CONFIG.pinHash) {
        onStore { saveConfig(TEST_CONFIG.copy(pinHash = pinHash)); savePairing(CLOSED_PORT, "token", "device", "00") }
        controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        waitUntil("the giving screen") { vm.ui.value.phase == Phase.Paired && vm.ui.value.config != null }
        compose.waitForIdle()
    }

    private fun started(): Intent? = shadowOf(activity).nextStartedActivity

    /** Android's "the user is leaving" signal. True when the kiosk brought itself straight back. */
    private fun leavingIsUndone(): Boolean {
        controller.userLeaving()
        val back = started() ?: return false
        assertEquals(ComponentName(activity, MainActivity::class.java), back.component)
        return true
    }

    private fun tap(text: Int) {
        compose.onNodeWithText(activity.getString(text)).performScrollTo().performClick()
        compose.waitForIdle()
    }

    // ---- Launch ----

    @Test fun `an unpaired launch asks for nothing and opens nothing`() {
        launchUnpaired()
        settleAWhile()
        passTime(5_000)
        assertNull(started())
        assertNull(shadowOf(activity).lastRequestedPermission)
        assertNull(shadowOf(testApp()).nextStartedActivity)
    }

    @Test fun `a paired launch asks for nothing either`() {
        launchPaired()
        passTime(5_000)
        assertNull(started())
        assertNull(shadowOf(activity).lastRequestedPermission)
    }

    @Test fun `starting closes any other copy of the kiosk but not itself`() {
        val manager = testApp().getSystemService(ActivityManager::class.java)
        controller = Robolectric.buildActivity(MainActivity::class.java)
        val mine = FakeTask(activity.taskId)
        val other = FakeTask(activity.taskId + 1)
        shadowOf(manager).setAppTasks(listOf(mine.task, other.task))
        controller.setup()
        assertFalse(mine.finished)
        assertTrue(other.finished)
    }

    // ---- The leave-watchdog ----

    @Test fun `leaving a locked kiosk brings it straight back`() {
        launchPaired()
        assertTrue(leavingIsUndone())
    }

    @Test fun `leaving is allowed before pairing, during setup and in PIN-verified maintenance`() {
        launchUnpaired()
        assertFalse("unpaired", leavingIsUndone())
        onStore { saveConfig(TEST_CONFIG); savePairing(CLOSED_PORT, "token", "device", "00") }
        waitUntil("the pairing") { vm.ui.value.phase == Phase.Paired }
        vm.poke("overlay" to Overlay.Setup)
        assertFalse("setup", leavingIsUndone())
        vm.poke("overlay" to Overlay.Maintenance, "maintUnlockedViaPin" to true)
        assertFalse("PIN-verified maintenance", leavingIsUndone())
        vm.poke("maintUnlockedViaPin" to false)
        assertTrue("control: maintenance opened without a PIN is still held", leavingIsUndone())
        vm.poke("overlay" to Overlay.None, "rePair" to RePairReason.CertChanged)
        assertFalse("the re-pair lockout", leavingIsUndone())
    }

    /** The admin's Notifications button opens the shade; nothing may close it again, until the kiosk is back. */
    @Test fun `the shade stays shut on a locked kiosk, opens for an admin, and is shut again afterwards`() {
        launchPaired()
        val service = Robolectric.buildService(ShadeGuardService::class.java).create().get()
        fun shadeIsClosed(): Boolean {
            val before = shadowOf(service).globalActionsPerformed.size
            @Suppress("DEPRECATION")
            service.onAccessibilityEvent(AccessibilityEvent.obtain(AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED).apply { packageName = "com.android.systemui" })
            return shadowOf(service).globalActionsPerformed.drop(before) == listOf(AccessibilityService.GLOBAL_ACTION_DISMISS_NOTIFICATION_SHADE)
        }
        assertTrue("locked", shadeIsClosed())
        RemoteScreen.leaveKiosk!!()
        assertFalse("the admin's own shade", shadeIsClosed())
        controller.pause()
        passTime(5_000)
        assertFalse("still theirs", shadeIsClosed())
        controller.resume()
        assertTrue("back in the kiosk", shadeIsClosed())
    }

    /** With no PIN set, so that only the excursion is what lets go. */
    @Test fun `Android settings is left in front, and coming back locks again`() {
        launchPaired(pinHash = "")
        vm.poke("overlay" to Overlay.Maintenance)
        compose.onNodeWithText(activity.getString(R.string.tab_tablet)).performClick()
        tap(R.string.maintenance_android_settings)
        assertEquals(Settings.ACTION_SETTINGS, started()?.action)
        assertFalse("pulled itself over Settings", leavingIsUndone())
        controller.pause()
        passTime(60_000)
        assertFalse("pulled itself over Settings", leavingIsUndone())
        controller.resume()
        assertTrue("did not lock again on return", leavingIsUndone())
    }

    @Test fun `Set as Home app opens Android's Home settings every time`() {
        launchPaired()
        vm.poke("overlay" to Overlay.Setup)
        repeat(3) {
            tap(R.string.kiosk_set_home_app)
            assertEquals(Settings.ACTION_HOME_SETTINGS, started()?.action)
            assertNull("opened more than one screen", started())
            controller.pause()
            passTime(5_000)
            controller.resume()
        }
    }

    @Test fun `updating in the browser locks again on return`() {
        launchPaired()
        vm.poke("openUpdatePending" to true)
        compose.waitForIdle()
        val browser = started()
        assertEquals(Intent.ACTION_VIEW, browser?.action)
        assertEquals("$CLOSED_PORT/download/openmasjidkiosk.apk", browser?.dataString)
        assertFalse("pulled itself over the browser", leavingIsUndone())
        controller.pause()
        passTime(60_000)
        controller.resume()
        assertTrue("a cancelled update left the kiosk open", leavingIsUndone())
    }

    // ---- Exit ----

    private fun assertLeft(destination: Intent?) {
        assertNull("opened more than one screen", started())
        assertTrue(activity.isFinishing)
        assertNotNull(destination)
        assertFalse("came back after Exit", leavingIsUndone())
    }

    @Test fun `Exit goes straight to the launcher when the kiosk is not Home`() {
        launchUnpaired()
        tap(R.string.pairing_exit)
        val to = started()
        assertEquals(Intent.ACTION_MAIN, to?.action)
        assertTrue(to!!.hasCategory(Intent.CATEGORY_HOME))
        assertNull(ShadowToast.getTextOfLatestToast())
        assertLeft(to)
    }

    @Test fun `Exit opens Home settings, saying why, when the kiosk is Home`() {
        kioskIsHome()
        launchPaired()
        vm.poke("overlay" to Overlay.Maintenance, "maintUnlockedViaPin" to true)
        compose.onNodeWithText(activity.getString(R.string.maintenance_exit)).performClick() // the fixed bar never scrolls
        compose.waitForIdle()
        val to = started()
        assertEquals(Settings.ACTION_HOME_SETTINGS, to?.action)
        assertEquals(activity.getString(R.string.exit_choose_home), ShadowToast.getTextOfLatestToast())
        assertLeft(to)
    }

    @Test fun `Exit closes every task we have`() {
        launchUnpaired()
        val tasks = listOf(FakeTask(activity.taskId), FakeTask(activity.taskId + 1))
        shadowOf(testApp().getSystemService(ActivityManager::class.java)).setAppTasks(tasks.map { it.task })
        tap(R.string.pairing_exit)
        assertTrue(tasks.all { it.finished })
    }

    // ---- After a reboot ----

    private fun boot(): Intent? {
        BootReceiver().onReceive(testApp(), Intent(Intent.ACTION_BOOT_COMPLETED))
        return shadowOf(testApp()).nextStartedActivity
    }

    @Test fun `a reboot starts the kiosk only when Android won't`() {
        assertEquals(MainActivity::class.java.name, boot()?.component?.className)
        kioskIsHome()
        assertNull("Android starts the Home app itself", boot())
    }

    @Test fun `after an update the new version starts, as the Home button would when it is Home`() {
        fun updated(): Intent? {
            BootReceiver().onReceive(testApp(), Intent(Intent.ACTION_MY_PACKAGE_REPLACED))
            return shadowOf(testApp()).nextStartedActivity
        }
        assertEquals(MainActivity::class.java.name, updated()?.component?.className)
        kioskIsHome()
        assertTrue(updated()!!.hasCategory(Intent.CATEGORY_HOME))
        BootReceiver().onReceive(testApp(), Intent("something.else"))
        assertNull(shadowOf(testApp()).nextStartedActivity)
        val asked = testApp().packageManager.queryBroadcastReceivers(Intent(Intent.ACTION_MY_PACKAGE_REPLACED).setPackage(testApp().packageName), 0)
        assertEquals(listOf(BootReceiver::class.java.name), asked.map { it.activityInfo.name })
    }
}
