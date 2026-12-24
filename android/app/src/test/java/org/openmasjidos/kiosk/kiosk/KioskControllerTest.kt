// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk.kiosk

import android.Manifest
import android.app.Activity
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.openmasjidos.kiosk.KioskAdminReceiver
import org.openmasjidos.kiosk.MainActivity
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowDevicePolicyManager

/** Robolectric leaves giving up device owner out; this is Android's behaviour for the real owner. */
@Implements(DevicePolicyManager::class)
class ShadowOwnerThatCanLeave : ShadowDevicePolicyManager() {
    @Implementation
    fun clearDeviceOwnerApp(@Suppress("UNUSED_PARAMETER") packageName: String) {
        if (!refuse) setDeviceOwner(null)
    }

    companion object { var refuse = false }
}

/** Who owns the Home button on a device-owner tablet, before, during and after the kiosk. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], shadows = [ShadowOwnerThatCanLeave::class], application = android.app.Application::class)
class KioskControllerTest {
    private val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
    private val dpm = activity.getSystemService(DevicePolicyManager::class.java)
    private val admin = ComponentName(activity, KioskAdminReceiver::class.java)
    private val kiosk = ComponentName(activity, MainActivity::class.java)
    private val launcher = ComponentName("com.example.launcher", "com.example.launcher.Home")

    @Before fun setUp() {
        ShadowOwnerThatCanLeave.refuse = false
        shadowOf(dpm).setDeviceOwner(admin)
        shadowOf(activity.packageManager).apply {
            addActivityIfNotPresent(launcher)
            addIntentFilterForActivity(launcher, IntentFilter(Intent.ACTION_MAIN).apply {
                addCategory(Intent.CATEGORY_HOME)
                addCategory(Intent.CATEGORY_DEFAULT)
            })
        }
    }

    private fun homePreferences(): Set<ComponentName> {
        val found = mutableListOf<ComponentName>()
        for (pkg in listOf(activity.packageName, launcher.packageName)) {
            shadowOf(activity.packageManager).getPersistentPreferredActivities(mutableListOf(), found, pkg)
        }
        return found.toSet()
    }

    private fun locationGrant() =
        dpm.getPermissionGrantState(admin, activity.packageName, Manifest.permission.ACCESS_FINE_LOCATION)

    @Test fun `exit gives Home to the launcher and opening the kiosk takes it back`() {
        KioskController.provisionHome(activity)
        assertEquals(setOf(kiosk), homePreferences())
        assertTrue(KioskController.exitKioskFully(activity))
        assertEquals(setOf(launcher), homePreferences())
        KioskController.provisionHome(activity)
        assertEquals("both kept Home, so either could win", setOf(kiosk), homePreferences())
    }

    @Test fun `without device owner nothing is claimed`() {
        shadowOf(dpm).setDeviceOwner(null)
        KioskController.provisionHome(activity)
        assertEquals(emptySet<ComponentName>(), homePreferences())
        assertFalse(KioskController.exitKioskFully(activity))
    }

    @Test fun `removing the full lock leaves nothing of ours behind`() {
        KioskController.provisionHome(activity)
        KioskController.grantReaderPermissions(activity)
        assertEquals(DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED, locationGrant())
        assertTrue(KioskController.removeDeviceOwner(activity))
        assertFalse(KioskController.isDeviceOwner(activity))
        assertEquals(emptySet<ComponentName>(), homePreferences())
    }

    @Test fun `if Android refuses, the kiosk stays fully set up and says so`() {
        ShadowOwnerThatCanLeave.refuse = true
        KioskController.provisionHome(activity)
        assertFalse(KioskController.removeDeviceOwner(activity))
        assertTrue(KioskController.isDeviceOwner(activity))
        assertEquals(setOf(kiosk), homePreferences())
        assertEquals(DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED, locationGrant())
    }
}
