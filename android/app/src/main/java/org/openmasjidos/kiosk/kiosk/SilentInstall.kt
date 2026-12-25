// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk.kiosk

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.os.Build
import androidx.core.content.ContextCompat
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** Why a silent install didn't happen. There is no "it worked": Android replaces this app, and
 *  BootReceiver starts the new one. */
data class NotInstalled(val needsPerson: Boolean, val why: String)

/**
 * Install [apk] over this app with nobody touching the tablet. Android allows that to the device owner
 * only; from anyone else it asks for a person ([NotInstalled.needsPerson]).
 */
suspend fun installSilently(context: Context, apk: File): NotInstalled {
    val action = context.packageName + INSTALL_STATUS
    val answer = CompletableDeferred<NotInstalled>()
    val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_SUCCESS)
            if (status == PackageInstaller.STATUS_SUCCESS) return // or no answer in it at all
            val why = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE).orEmpty()
            answer.complete(NotInstalled(status == PackageInstaller.STATUS_PENDING_USER_ACTION, "$status $why".trim()))
        }
    }
    ContextCompat.registerReceiver(context, receiver, IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED)
    val installer = context.packageManager.packageInstaller
    var id = -1
    return try {
        withContext(Dispatchers.IO) {
            id = installer.createSession(
                PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
                    setAppPackageName(context.packageName)
                },
            )
            installer.openSession(id).use { session ->
                session.openWrite("kiosk", 0, apk.length()).use { out ->
                    apk.inputStream().use { it.copyTo(out) }
                    session.fsync(out)
                }
                // Mutable: Android writes the answer into it.
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
                session.commit(PendingIntent.getBroadcast(context, id, Intent(action).setPackage(context.packageName), flags).intentSender)
            }
        }
        withTimeoutOrNull(INSTALL_TIMEOUT_MS) { answer.await() } ?: NotInstalled(false, "no answer from Android")
    } catch (e: Exception) {
        if (e is CancellationException) throw e
        NotInstalled(false, e.message ?: e.javaClass.simpleName)
    } finally {
        runCatching { context.unregisterReceiver(receiver) }
        runCatching { installer.abandonSession(id) }
    }
}

internal const val INSTALL_STATUS = ".INSTALL_STATUS"
private const val INSTALL_TIMEOUT_MS = 5 * 60_000L
