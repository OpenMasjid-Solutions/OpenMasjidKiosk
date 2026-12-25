// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.net.Uri
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.core.content.FileProvider
import androidx.lifecycle.ViewModelProvider
import java.io.File
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openmasjidos.kiosk.kiosk.INSTALL_STATUS
import org.openmasjidos.kiosk.kiosk.RemoteScreen
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements

/** FileProvider compares paths by '/', so on a Windows computer it finds nothing. */
@Implements(FileProvider::class)
class ShadowFileProvider {
    companion object {
        @JvmStatic
        @Implementation
        @Suppress("unused", "UNUSED_PARAMETER")
        fun getUriForFile(context: Context, authority: String, file: File): Uri = Uri.parse("content://$authority/updates/${file.name}")
    }
}

/** An update asked for from the panel: never while someone is using the kiosk, by itself on a fully locked
 *  tablet, through Android's prompt on any other. The app it "installs" is a few zeros. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w800dp-h1280dp", shadows = [ShadowFileProvider::class])
class PanelUpdateTest {
    @get:Rule val compose = createEmptyComposeRule()

    private val server = FakeServer().apply { apkByteMs = 0 }
    private lateinit var controller: ActivityController<MainActivity>
    private val activity get() = controller.get()
    private val vm get() = ViewModelProvider(activity)[KioskViewModel::class.java]
    private val installer get() = testApp().packageManager.packageInstaller
    private var sessionsBefore = 0 // Robolectric keeps those of earlier tests
    private fun sessions() = installer.allSessions.drop(sessionsBefore)
    private val dpm get() = testApp().getSystemService(DevicePolicyManager::class.java)

    @Before fun setUp() {
        startWorkManager()
        // The factory keeps the first test's app for ever, and with it that test's cache folder.
        ViewModelProvider.AndroidViewModelFactory::class.java.getDeclaredField("_instance").apply { isAccessible = true }.set(null, null)
        shadowOf(testApp().packageManager).setCanRequestPackageInstalls(true)
        arrives(testApp().packageName)
        sessionsBefore = installer.allSessions.size
    }

    @After fun tearDown() {
        if (::controller.isInitialized) controller.pause().stop().destroy()
        onStore { clear() }
        clearWorkManager()
        server.close()
    }

    /** What Android will say the downloaded file is. */
    private fun arrives(app: String?) = shadowOf(testApp().packageManager)
        .setPackageArchiveInfo(File(testApp().cacheDir, "update.apk").path, app?.let { PackageInfo().apply { packageName = it } })

    private fun fullyLocked() = shadowOf(dpm).setDeviceOwner(ComponentName(testApp(), KioskAdminReceiver::class.java))

    private fun launch() {
        onStore { saveConfig(TEST_CONFIG); savePairing(server.url, "token", "device", FakeServer.fingerprint) }
        controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        waitUntil("the giving screen") { vm.ui.value.phase == Phase.Paired && vm.ui.value.config != null }
        compose.waitForIdle()
        while (shadowOf(activity).nextStartedActivity != null) Unit
    }

    private fun asked(version: String = "999.0.0") {
        server.answers["/api/kiosk/heartbeat"] = 200 to """{"data":{"configVersion":1,"revoked":false,"update":{"version":"$version"}}}"""
    }

    private fun downloads() = server.requests.count { it.startsWith("/download/") }

    /** Let the kiosk check in a few times. */
    private fun whileItChecksIn(what: String, done: () -> Boolean) = waitUntil(what) { passTime(500); compose.waitForIdle(); done() }
    private fun checkIns(n: Int = 2) = (server.said.size + n).let { until -> whileItChecksIn("check-ins") { server.said.size >= until } }
    /** (Compose is never idle while the kiosk is behind another app.) */
    private fun told(step: String) = waitUntil("the server to hear \"$step\"") { passTime(500); server.said.any { "\"updateStep\":\"$step\"" in it } }

    private fun prompt(): Intent? = generateSequence { shadowOf(activity).nextStartedActivity }.firstOrNull { it.action == Intent.ACTION_VIEW }
    private fun nothingInstalled() = sessions().isEmpty() && prompt() == null

    @Test fun `it waits for the donor, the PIN and setup, before downloading and again before installing`() {
        launch()
        asked()
        val busy = listOf(
            "giving" to GivingState(step = GivingStep.Card, amountMinor = 5_000),
            "giving" to GivingState(step = GivingStep.Processing, amountMinor = 5_000),
            "giving" to GivingState(step = GivingStep.Details, amountMinor = 5_000),
            "giving" to GivingState(manual = ManualEntry("pi_x", "pi_x_secret", "pk_test_x", 5_000)),
            "giving" to GivingState(tuition = TuitionState(studentCode = "YUS1234")),
            "giving" to GivingState(enteringAmount = true),
            "overlay" to Overlay.Pin,
            "overlay" to Overlay.Setup,
        )
        fun idle() = vm.poke("giving" to GivingState(), "overlay" to Overlay.None)
        for (b in busy) {
            idle()
            vm.poke(b)
            checkIns()
            assertEquals("downloaded during $b", 0, downloads())
        }
        assertTrue(server.said.any { "\"updateStep\":\"waiting\"" in it })

        server.held = "/download/openmasjidkiosk.apk"
        idle()
        whileItChecksIn("the download") { downloads() == 1 }
        vm.poke(busy[0]) // someone starts giving while it arrives
        server.held = null
        checkIns(3)
        assertTrue("installed over a donor", nothingInstalled())
        idle()
        whileItChecksIn("Android's prompt") { prompt() != null }
        assertEquals("asked for once, however often the server repeats it", 1, downloads())
    }

    @Test fun `an ordinary tablet opens Android's prompt, and says so when it is closed`() {
        launch()
        asked()
        var opened: Intent? = null
        whileItChecksIn("Android's prompt") { opened = prompt(); opened != null }
        assertEquals("application/vnd.android.package-archive", opened?.type)
        assertTrue(sessions().isEmpty())
        controller.userLeaving()
        assertEquals("pulled itself over the prompt", null, shadowOf(activity).nextStartedActivity)
        server.answers.clear()
        controller.pause()
        told("prompt")
        assertTrue(server.said.none { "closed" in it })
        controller.resume()
        told("closed")
        checkIns()
        assertFalse("said more than once", "updateStep" in server.said.last())
        assertFalse(vm.ui.value.updating)
    }

    @Test fun `a prompt nobody answers doesn't keep donors out for ever`() {
        launch()
        asked()
        whileItChecksIn("Android's prompt") { prompt() != null }
        server.answers.clear()
        controller.pause()
        fun broughtBack() = generateSequence { shadowOf(testApp()).nextStartedActivity }.any { it.component?.className == MainActivity::class.java.name }
        passTime(4 * 60_000)
        assertFalse(broughtBack())
        passTime(2 * 60_000)
        assertTrue(broughtBack())
        controller.resume()
    }

    @Test fun `a fully locked tablet installs by itself, and nobody can start a gift meanwhile`() {
        fullyLocked()
        launch()
        asked()
        whileItChecksIn("the install") { vm.ui.value.installing && sessions().size == 1 }
        assertEquals(null, prompt())
        assertEquals(testApp().packageName, sessions().single().appPackageName)
        assertTrue(compose.onAllNodes(hasText(activity.getString(R.string.kiosk_updating))).fetchSemanticsNodes().isNotEmpty())
        vm.chooseAmount(5_000)
        settle()
        assertEquals(GivingState(), vm.ui.value.giving)
        assertTrue(server.said.none { "failed" in it })
    }

    private fun androidAnswers(status: Int) {
        testApp().sendBroadcast(Intent(testApp().packageName + INSTALL_STATUS).setPackage(testApp().packageName).putExtra(PackageInstaller.EXTRA_STATUS, status))
        settle()
    }

    @Test fun `when Android refuses, the kiosk carries on and the panel hears about it`() {
        fullyLocked()
        launch()
        asked()
        whileItChecksIn("the install") { vm.ui.value.installing && sessions().size == 1 }
        server.answers.clear()
        androidAnswers(PackageInstaller.STATUS_FAILURE_INCOMPATIBLE)
        told("failed")
        assertFalse(vm.ui.value.installing)
        assertTrue(nothingInstalled())
        passTime(1_000)
        vm.chooseAmount(5_000)
        settle()
        assertTrue(vm.ui.value.giving != GivingState())
    }

    @Test fun `when Android wants a person after all, it gets the prompt`() {
        fullyLocked()
        launch()
        asked()
        whileItChecksIn("the install") { vm.ui.value.installing && sessions().size == 1 }
        androidAnswers(PackageInstaller.STATUS_PENDING_USER_ACTION)
        whileItChecksIn("Android's prompt") { prompt() != null }
    }

    @Test fun `a download that isn't this app is never installed, and no browser opens`() {
        arrives("com.example.other")
        launch()
        asked()
        told("failed")
        assertTrue(nothingInstalled())
    }

    @Test fun `asked for the version it already has, it does nothing`() {
        launch()
        asked("0.0.1")
        checkIns(3)
        assertEquals(0, downloads())
        assertTrue(server.said.none { "updateStep" in it })
        assertTrue(server.said.all { "\"playProtect\":\"none\"" in it && "\"isDeviceOwner\":false" in it })
    }

    @Test fun `from Kiosk Settings a fully locked tablet installs by itself too`() {
        fullyLocked()
        launch()
        vm.poke("overlay" to Overlay.Maintenance)
        vm.requestAppUpdate()
        whileItChecksIn("the install") { vm.ui.value.installing && sessions().size == 1 }
        assertEquals(null, prompt())
        androidAnswers(PackageInstaller.STATUS_FAILURE)
        whileItChecksIn("Android to tell the maintainer why") { prompt() != null }
    }

    @Test fun `removed from the masjid, it forgets the update`() {
        launch()
        vm.poke("overlay" to Overlay.Pin)
        asked()
        told("waiting")
        server.answers.clear()
        server.revoked = true
        whileItChecksIn("the pairing screen") { vm.ui.value.phase == Phase.Unpaired }
        passTime(10_000)
        settleAWhile()
        assertEquals(0, downloads())
        assertFalse(vm.ui.value.updating)
        assertFalse(RemoteScreen.look() == org.openmasjidos.kiosk.kiosk.RemoteState.Live)
    }
}
