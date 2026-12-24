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
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED && isDefaultHome(context) != true) {
            val launch = Intent(context, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(launch)
        }
    }
}
