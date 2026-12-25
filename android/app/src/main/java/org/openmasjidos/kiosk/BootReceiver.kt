// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import org.openmasjidos.kiosk.kiosk.isDefaultHome

/**
 * Brings the kiosk back up after a reboot so a wall tablet self-heals without a human.
 * This works even when the app is not provisioned as device owner. On a device-owner tablet,
 * KioskController's Lock Task hardening is layered on top once the activity is up.
 *
 * When we are the Home app Android starts us itself, so this stays out of the way: a second start is
 * how a tablet ended up with two copies of the kiosk.
 *
 * And after an update of the app itself, which closes it. Android doesn't reliably restart a Home app it
 * has just replaced, so then we do ask, as the Home button would, which never makes a second copy.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED -> if (isDefaultHome(context) == true) return
            Intent.ACTION_MY_PACKAGE_REPLACED -> Unit
            else -> return
        }
        startKiosk(context)
    }
}

/** When none is running. As the Home button would if that is us, which never makes a second copy. */
internal fun startKiosk(context: Context) {
    val home = isDefaultHome(context) == true
    val launch = if (home) Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME) else Intent(context, MainActivity::class.java)
    context.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
}
