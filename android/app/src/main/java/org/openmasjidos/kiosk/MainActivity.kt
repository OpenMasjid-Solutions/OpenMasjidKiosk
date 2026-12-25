// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import android.app.ActivityManager
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import android.provider.Settings
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.core.content.FileProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.delay
import org.openmasjidos.kiosk.kiosk.KioskController
import org.openmasjidos.kiosk.kiosk.RemoteScreen
import org.openmasjidos.kiosk.kiosk.isDefaultHome
import java.io.File
import org.openmasjidos.kiosk.ui.KioskRoot
import org.openmasjidos.kiosk.ui.RotatedRoot
import org.openmasjidos.kiosk.ui.orientationDegrees
import org.openmasjidos.kiosk.ui.theme.SakinaTheme

/**
 * The single kiosk activity, and the device HOME launcher (see AndroidManifest), so a wall tablet
 * boots straight into the kiosk.
 *
 * It wires the full state machine: pairing → the giving screen, the hidden-gesture PIN unlock, the
 * maintenance screen, heartbeats, and kiosk lockdown. The lockdown (Lock Task Mode on a device-owner
 * tablet; immersive bars on a soft kiosk) follows [UiState.locked] and is re-asserted on every resume
 * (idempotently) so returning from maintenance re-locks the device.
 */
class MainActivity : ComponentActivity() {

    private val vm: KioskViewModel by viewModels()

    /** Set true only for a deliberate departure (Exit) so the leave-watchdog lets go. Never for a trip
     *  that comes back — that is an excursion, below — because nothing clears it. */
    private var exiting = false

    /** State, not a constant: maintenance can remove it while we are running. */
    private var deviceOwner by mutableStateOf(false)

    /**
     * A MAINTENANCE EXCURSION: the maintainer is deliberately in another system screen (Android
     * Settings, the package installer, a permission dialog) and we must stay out of their way until
     * they come back. [SystemClock.elapsedRealtime] when it started, or 0 when we are not out.
     *
     * WHY THIS EXISTS. Unpinning and then calling startActivity is not enough on its own, because
     * this activity runs three watchdogs whose whole job is to drag the kiosk back:
     *
     *   • [onWindowFocusChanged] re-enters lock task on every focus REGAIN. `stopLockTask()` brings
     *     the system bars back, which is itself a window change — so a focus event can land between
     *     the unpin and the startActivity, RE-PIN us, and then the launch is silently suppressed
     *     because a pinned app may not start another package. The button looks broken, which is
     *     exactly what "it keeps clashing with app pinning" looks like from the tablet.
     *   • [onUserLeaveHint] bounces this activity back to the front whenever the kiosk is backgrounded.
     *     When it fires on the way into Settings, Settings appears and is instantly covered.
     *   • [onResume] re-locks. Harmless on a real return, harmful mid-launch.
     *
     * So an excursion does two things. For [EXCURSION_SETTLING_MS] after it begins we ignore resume
     * and focus events entirely — that is the window in which the other app has not yet appeared and
     * re-locking would kill it. And for as long as we are out, the leave-watchdog stands down, so
     * Settings is allowed to actually be in front. The FIRST resume or focus-regain after the settling
     * window is treated as the maintainer returning: the excursion ends and the kiosk re-locks itself.
     */
    private var excursionSinceMs = 0L

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        closeOtherTasks()
        // The kiosk is dark in both system modes, so the bars' icons are always the light ones.
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
        KioskController.applyWindow(this)
        // Device owner: become the persistent HOME so pressing Home always reopens the kiosk (a real
        // single-app kiosk, not escapable screen-pinning), and silently grant the reader permission.
        KioskController.provisionHome(this)
        KioskController.grantReaderPermissions(this)
        // Nothing is ASKED for here. On an ordinary tablet every permission, and the Home app, is one tap
        // at a time on the setup step (or in maintenance): prompts stacked up at launch hid each other.
        deviceOwner = KioskController.isDeviceOwner(this)

        setContent {
            // The kiosk is a dark-by-design giving station: force dark so a tablet set to LIGHT
            // system theme still renders the (dark-scene) donor + maintenance screens legibly.
            SakinaTheme(darkTheme = true) {
                // Rotate the whole UI by the web-set angle (Admin → Devices). We rotate the CONTENT
                // ourselves rather than asking the system (setRequestedOrientation), because many
                // tablets ignore orientation requests — drawing it rotated always works.
                val uiState by vm.ui.collectAsStateWithLifecycle()
                // Re-assert lockdown whenever the lock rule flips WHILE the kiosk is on screen: setup
                // finished, an admin REVOKE, a cert-mismatch RE-PAIR. onResume covers the return from
                // Settings; this covers a change that happens with no resume. (The phase is a key too so
                // that an unpaired tablet is handled the moment we know it is one.)
                val locked = uiState.locked
                // A second layer under the remote screen's own gate: what a donor or the PIN pad shows is
                // kept out of every screenshot. On at once; off only when the last of it has faded.
                val secret = uiState.secret
                SideEffect { if (secret) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE) }
                LaunchedEffect(secret) {
                    if (!secret) {
                        delay(RemoteScreen.CALM_MS)
                        window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
                    }
                }
                LaunchedEffect(uiState.phase, locked) {
                    // Not `relockUnlessAway`: a REVOKE arriving while the maintainer is in Settings must
                    // still be able to RELEASE the lock (locked=false), or a revoked tablet is stranded.
                    // Only skip the case that would fight the excursion — re-locking mid-excursion.
                    if (exiting) return@LaunchedEffect
                    if (locked && excursionSinceMs != 0L) return@LaunchedEffect
                    applyLock()
                }
                // The bars are only on screen while unlocked, so the giving screen never shifts for them.
                Box(if (locked) Modifier else Modifier.systemBarsPadding()) {
                RotatedRoot(orientationDegrees(uiState.config?.orientation)) {
                KioskRoot(
                    vm = vm,
                    isDeviceOwner = deviceOwner,
                    onExitKiosk = ::exitKiosk,
                    onInstallApk = { path -> installApk(path) },
                    onOpenBrowser = { url ->
                        // FALLBACK app-update path (used only if the in-app download failed): the browser
                        // downloads and installs the new APK. An ordinary excursion, so a cancelled
                        // update re-locks when they come back instead of leaving the kiosk open.
                        openSystemScreen(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                    },
                    onOpenSettings = {
                        // A maintenance excursion to Android Settings (Wi-Fi, launcher, etc.). Unpins,
                        // re-enables the status bar and holds the watchdogs off until they come back —
                        // we stay the kiosk (`exiting` stays false), so the first resume after that
                        // re-locks. Falls back to this app's own settings page on the rare OEM build
                        // whose top-level Settings action can't be launched by a third-party app.
                        openAndroidSettings()
                    },
                    // Drop screen pinning / Lock Task so a SYSTEM DIALOG (a runtime permission prompt)
                    // can actually appear — while pinned, one is silently suppressed and the button
                    // looks broken. Used by the checklist for prompts it launches itself; anything that
                    // opens another ACTIVITY goes through onOpenIntent instead, which also marks the
                    // excursion. A temporary excursion (NOT `exiting`): the next resume re-locks.
                    onLeaveLockdown = { beginExcursion() },
                    onOpenIntent = { intent ->
                        // Not every OEM build ships every settings screen (unknown-app-sources in
                        // particular), and a checklist button that throws away an
                        // ActivityNotFoundException is just a dead button — so fall back to this app's
                        // own "App info" page, which always exists and from which every one of these
                        // can be reached by hand.
                        openSystemScreen(
                            intent,
                            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")),
                        )
                    },
                    onRemoveFullLock = {
                        if (!KioskController.removeDeviceOwner(this@MainActivity)) {
                            Toast.makeText(applicationContext, R.string.owner_remove_failed, Toast.LENGTH_LONG).show()
                        }
                        deviceOwner = KioskController.isDeviceOwner(this@MainActivity)
                        applyLock()
                    },
                )
                }
                }
            }
        }

        // Schedule the heartbeat backstop and run the live loop while paired.
        vm.start()
        RemoteScreen.leaveKiosk = ::beginExcursion
        RemoteScreen.openAndroidSettings = ::openAndroidSettings
    }

    override fun onPause() {
        super.onPause()
        RemoteScreen.kioskInFront(false)
    }

    override fun onDestroy() {
        if (RemoteScreen.leaveKiosk == ::beginExcursion) RemoteScreen.leaveKiosk = null
        if (RemoteScreen.openAndroidSettings == ::openAndroidSettings) RemoteScreen.openAndroidSettings = null
        super.onDestroy()
    }

    /** Lock or release the tablet, as [UiState.locked] says. Until the pairing has been read we don't
     *  know which, so leave it as it is rather than flash the system bars at a paired kiosk's start-up. */
    private fun applyLock() {
        val ui = vm.ui.value
        if (ui.phase != Phase.Loading) KioskController.enterKiosk(this, ui.locked)
    }

    private fun ourTasks(): List<ActivityManager.AppTask> =
        runCatching { getSystemService(ActivityManager::class.java).appTasks }.getOrNull().orEmpty()

    /** One kiosk at a time. The app icon and the Home button each start a MainActivity in a task of its
     *  own, and two of them would both pull themselves to the front and both drive the card reader. */
    private fun closeOtherTasks() = ourTasks().forEach { task ->
        runCatching {
            @Suppress("DEPRECATION") // its replacement, taskId, needs API 29
            if (task.taskInfo.persistentId != taskId) task.finishAndRemoveTask()
        }
    }

    /** Really leave: behind the PIN on a paired kiosk, or the plain Exit button before pairing. */
    private fun exitKiosk() {
        exiting = true
        RemoteScreen.exited()
        val handedHomeOver = KioskController.exitKioskFully(this) // device owner only
        if (!handedHomeOver && isDefaultHome(this) == true) {
            // Android won't let an ordinary app hand Home to another one, so the maintainer has to.
            Toast.makeText(applicationContext, R.string.exit_choose_home, Toast.LENGTH_LONG).show()
            launch(Intent(Settings.ACTION_HOME_SETTINGS)) || launch(Intent(Settings.ACTION_SETTINGS))
        } else {
            launch(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME))
        }
        // Every task, not just this activity: a permission dialog left underneath would come back.
        ourTasks().forEach { runCatching { it.finishAndRemoveTask() } }
        finishAndRemoveTask()
    }

    private fun launch(intent: Intent): Boolean =
        runCatching { startActivity(Intent(intent).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); true }.getOrDefault(false)

    /** Still setting up an excursion — the other app hasn't appeared yet, so re-locking now kills it. */
    private fun excursionSettling(): Boolean =
        excursionSinceMs != 0L && SystemClock.elapsedRealtime() - excursionSinceMs < EXCURSION_SETTLING_MS

    /**
     * Begin an excursion: unpin, and arm a backstop that re-locks if nothing actually came to the front.
     *
     * The backstop matters because an excursion is ended by the maintainer RETURNING — a resume or a
     * focus-regain. If the thing we unpinned for never appears (a permission already granted, so no
     * dialog is shown; a settings screen this OEM doesn't have), there is no departure and therefore
     * no return, and the kiosk would sit quietly UNPINNED in front of donors until some unrelated
     * event happened to re-lock it. [Activity.hasWindowFocus] tells us the truth cheaply: still
     * focused after the settling window means nothing ever covered us.
     */
    private fun beginExcursion() {
        val started = SystemClock.elapsedRealtime()
        excursionSinceMs = started
        KioskController.exitKiosk(this)
        window.decorView.postDelayed({
            // Only for the excursion that armed it, or a quick second one would be cut short.
            if (!exiting && excursionSinceMs == started && hasWindowFocus()) {
                excursionSinceMs = 0L
                applyLock()
            }
        }, EXCURSION_SETTLING_MS + 250L)
    }

    /**
     * Re-assert kiosk lockdown, unless we're mid-exit or mid-excursion. Called from every place that
     * could mean "the maintainer is back": resume, focus-regain, and a locked-state change.
     */
    private fun relockUnlessAway() {
        if (exiting) return
        if (excursionSettling()) return
        // Past the settling window, so this really is a return — the excursion is over.
        excursionSinceMs = 0L
        applyLock()
    }

    /**
     * Open a SYSTEM screen (Android Settings, app info, the installer) from maintenance, and survive
     * the round trip.
     *
     * Unpins first — a pinned app may not start another package, and the failure is SILENT, so a
     * button that doesn't unpin simply appears dead. Then marks the excursion so the watchdogs let
     * the other app stay in front (see [excursionSinceMs]).
     *
     * If nothing opens — [fallback] included, because not every OEM build ships every settings screen
     * — we re-lock immediately rather than leaving a donor-facing kiosk sitting unpinned on the giving
     * screen because a maintenance button failed.
     */
    private fun openSystemScreen(intent: Intent, fallback: Intent? = null): Boolean {
        beginExcursion()
        val opened = launch(intent) || (fallback != null && launch(fallback))
        if (!opened) {
            excursionSinceMs = 0L
            applyLock()
        }
        return opened
    }

    private fun openAndroidSettings(): Boolean = openSystemScreen(
        Intent(Settings.ACTION_SETTINGS),
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")),
    )

    /**
     * An APK that finished downloading but couldn't be installed yet, because "install unknown apps"
     * hadn't been granted. Held so that granting it and coming back FINISHES the update, rather than
     * silently dropping it and making the maintainer download the whole thing again.
     */
    private var pendingApkPath: String? = null

    /** Finish an update that was waiting on the install permission. True if we started one. */
    private fun resumePendingInstall(): Boolean {
        val path = pendingApkPath ?: return false
        if (exiting) return false
        if (!runCatching { packageManager.canRequestPackageInstalls() }.getOrDefault(false)) return false
        pendingApkPath = null
        installApk(path) // manages the excursion itself
        return true
    }

    override fun onResume() {
        super.onResume()
        RemoteScreen.kioskInFront(true)
        // Back from granting the install permission → hand the already-downloaded APK straight to the
        // installer. Before the re-lock, because installApk starts its own excursion.
        if (resumePendingInstall()) return
        // Idempotent: enters lock task (device owner) and hides the bars while [UiState.locked], and
        // releases both otherwise. Skipped mid-exit, and while an excursion is still settling so
        // Settings isn't re-pinned out of existence before it appears.
        relockUnlessAway()
    }

    /**
     * Install a downloaded APK via the SYSTEM package installer (the in-app update path — no browser).
     * On Android O+ the app needs the per-source "install unknown apps" allowance; if it's missing we
     * send the maintainer to grant it once (same as the first sideload) and they can re-tap Update.
     * We drop screen pinning first (the installer is its own system task, which pinning would block) —
     * this is a temporary excursion (NOT `exiting`), so onResume re-locks on return, and a successful
     * install relaunches the new version straight into the kiosk.
     */
    private fun installApk(path: String) {
        val file = File(path)
        if (!file.exists()) return
        // Drop the kiosk lock FIRST — BOTH the "allow install from this source" Settings screen and
        // the system installer are separate system tasks that screen pinning / Lock Task would block
        // (the launch is silently suppressed while pinned). Marked as an excursion (NOT `exiting`) so
        // the focus/leave watchdogs don't re-pin us mid-launch or bounce the installer away; the next
        // resume re-locks, and a successful install relaunches the new version into the kiosk.
        if (!runCatching { packageManager.canRequestPackageInstalls() }.getOrDefault(false)) {
            // First in-app update: our package hasn't been granted "install unknown apps" yet (the
            // browser held it at first sideload). Send the maintainer to grant it — and KEEP the
            // downloaded APK, so coming back finishes the update instead of making them tap Update and
            // wait for the whole download a second time. That re-download was most of the reason this
            // felt like it "needed Chrome": the grant screen was unreachable behind screen pinning, and
            // even once reached the update didn't resume.
            pendingApkPath = path
            openSystemScreen(
                Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")),
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")),
            )
            return
        }
        beginExcursion()
        val opened = runCatching {
            val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
            startActivity(
                Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK),
            )
            true
        }.getOrDefault(false)
        // The installer didn't open: re-lock rather than leaving a donor-facing kiosk unpinned.
        if (!opened) {
            excursionSinceMs = 0L
            applyLock()
        }
    }

    /**
     * The kiosk leave-watchdog. Called when anything takes the front — Home, Recents, or a screen we
     * opened ourselves — and brings this activity straight back. On a device-owner tablet Home and
     * Recents never reach it (Lock Task blocks them).
     *
     * It exists to defeat a DONOR pressing Home, and stands down for everyone else: before pairing, on
     * the setup step, for a maintainer who has entered the PIN, on an excursion and after Exit. Running
     * it then is what covered Android's own dialogs, including the ones this app had just opened.
     */
    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (!vm.ui.value.returnsWhenLeft(exiting, onExcursion = excursionSinceMs != 0L)) return
        runCatching {
            startActivity(
                Intent(this, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            )
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        // On focus-regain (e.g. after the notification shade or a dialog stole focus) RE-ASSERT the
        // FULL lockdown, not just immersive: re-enter screen pinning if it dropped (this is what keeps
        // the recents button + cross-app nav closed) and re-hide the bars. Skipped mid-exit, and while
        // an excursion is still settling — `stopLockTask()` restores the system bars, which is itself a
        // window change, so without that guard this handler re-pins us in the gap before Settings has
        // even launched and the launch is then silently refused.
        if (hasFocus) relockUnlessAway()
    }

    companion object {
        /**
         * How long after starting an excursion we ignore resume / focus events.
         *
         * Long enough to cover the gap between `stopLockTask()` and the other app actually being in
         * front — the window in which a stray focus event would re-pin us and silently kill the
         * launch. Short enough that a maintainer who backs straight out of Settings still finds the
         * kiosk re-locking almost at once, and that a kiosk is never left unpinned for a noticeable
         * time in front of a donor. Cold-starting Settings on a slow tablet is the case being covered.
         */
        private const val EXCURSION_SETTLING_MS = 2_500L
    }
}
