// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk.ui

import android.app.Activity
import android.view.WindowManager
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.util.Locale
import org.openmasjidos.kiosk.KioskViewModel
import org.openmasjidos.kiosk.ManualEntry
import org.openmasjidos.kiosk.ManualResult
import org.openmasjidos.kiosk.Phase
import org.openmasjidos.kiosk.R
import org.openmasjidos.kiosk.UiState
import org.openmasjidos.kiosk.ui.theme.InkMutedDark
import org.openmasjidos.kiosk.ui.theme.bestTextOn

/**
 * The kiosk state-machine host. Renders exactly one top-level surface for the current
 * [Phase]/overlay and owns the hidden unlock gesture.
 *
 * @param isDeviceOwner whether the tablet is provisioned as device owner; drives the
 *   "not a locked-down kiosk yet" hint on the maintenance screen.
 * @param onExitKiosk stop lock task and leave the app (wired to the Activity in MainActivity).
 * @param onInstallApk hand a downloaded APK file path to the system installer (in-app update).
 * @param onOpenBrowser drop lock task and open a URL in the browser (FALLBACK app-update install).
 * @param onLeaveLockdown drop screen pinning / Lock Task so a system dialog can appear (temporary —
 *   the Activity re-locks on its next resume). Used by every permission-checklist button.
 * @param onOpenIntent open an Android settings screen from the permission checklist.
 * @param onRemoveFullLock give up device owner, so the tablet can be handed back without a factory reset.
 */
@Composable
fun KioskRoot(
    vm: KioskViewModel,
    isDeviceOwner: Boolean,
    onExitKiosk: () -> Unit,
    onInstallApk: (String) -> Unit,
    onOpenBrowser: (String) -> Unit,
    onOpenSettings: () -> Unit,
    onLeaveLockdown: () -> Unit,
    onOpenIntent: (android.content.Intent) -> Unit,
    onRemoveFullLock: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val ui by vm.ui.collectAsStateWithLifecycle()

    // In-app update: a freshly downloaded APK is ready → hand it to the system installer (no browser).
    val installPath = ui.installApkPath
    LaunchedEffect(installPath) {
        if (installPath != null) {
            onInstallApk(installPath)
            vm.consumeInstallApk()
        }
    }
    // Fallback only: if the in-app download failed, open the APK link in the browser to install, then
    // clear the one-shot flag.
    val updateUrl = ui.openUpdateUrl
    LaunchedEffect(updateUrl) {
        if (updateUrl != null) {
            onOpenBrowser(updateUrl)
            vm.consumeOpenUpdate()
        }
    }

    // Force the tablet to maximum screen brightness (a wall kiosk should be as bright as possible) —
    // configurable in Admin → Kiosk settings, on by default. BRIGHTNESS_OVERRIDE_NONE hands control
    // back to the system when turned off.
    val ctx0 = LocalContext.current
    val maxBright = ui.config?.maxBrightness != false
    LaunchedEffect(maxBright) {
        (ctx0 as? Activity)?.let { act ->
            act.window.attributes = act.window.attributes.apply {
                screenBrightness = if (maxBright) 1f else WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
            }
        }
    }

    // (The web-set screen orientation is applied at the Activity level in MainActivity — it observes
    //  the same config flow and re-asserts on resume, which is more robust than a one-shot effect here.)

    // Keyed/manual card entry runs Stripe.js Card Element (card fields only — no Link/bank) in an in-app
    // WebView (ManualCardWebView), which replaces the giving screen below while a keyed PaymentIntent is
    // pending. Unlike Stripe's PaymentSheet (which opens an external Chrome Custom Tab for 3DS that a
    // device-owner Lock Task kiosk blocks), the WebView keeps everything in-app. The VM verifies the
    // result server-side before recording, same as the reader. The PAN is entered into Stripe's iframe,
    // never our code.
    val manual = ui.giving.manual

    Box(modifier = modifier) {
        // Swallow the system Back everywhere in the kiosk: it must NEVER navigate out of our flow
        // (e.g. back into the browser/installer, a previous task, or off the giving screen). Donors and
        // maintainers use the on-screen controls; there is no "back out" of a kiosk. This holds even
        // when screen pinning isn't active (a belt-and-braces alongside pinning).
        BackHandler(enabled = true) {}
        when {
            // A re-pair lockout overrides everything — fail closed.
            ui.rePair != null -> RePairScreen(reason = ui.rePair!!, onRePair = vm::rePair)

            ui.phase == Phase.Loading -> LoadingScreen(R.string.loading)

            // Nothing to press: Android is about to close the app and start the new one.
            ui.installing -> LoadingScreen(R.string.kiosk_updating)

            // NOT a kiosk yet: no server, no config, no donor flow and no exit PIN to check. The
            // screen is deliberately left unpinned (KioskController.enterKiosk), and it carries a
            // plain Exit button — otherwise a tablet that was never paired, or one an admin has just
            // REVOKED, is stranded here: we are the HOME app with a re-launch-on-leave watchdog, and
            // the 10-tap maintenance gesture only exists on the paired giving screen.
            ui.phase == Phase.Unpaired && ui.pairOffer != null ->
                PairOfferScreen(address = ui.pairOffer!!, onAnswer = vm::answerPairOffer)

            ui.phase == Phase.Unpaired -> PairingScreen(
                form = ui.form,
                onUrlChange = vm::onUrlChange,
                onCodeChange = vm::onCodeChange,
                onNameChange = vm::onNameChange,
                onSubmit = vm::pair,
                onExit = onExitKiosk,
            )

            // Paired — boot straight into the giving home (campaign tabs; no attract screen). Maintenance
            // is reached by 10 rapid taps on the giving-screen background.
            else -> PairedSurface(
                overlay = ui.overlay,
                // Keyed card entry (Stripe.js Card Element in a WebView), full-screen while a keyed
                // PaymentIntent is pending. Stays in-app, so Lock Task never blocks it.
                cardEntry = manual?.let { m -> { CardEntry(m, ui, vm::onManualResult, vm::onUserActivity, vm::onManualConfirming) } },
                pin = {
                    PinPad(
                        state = ui.pin,
                        noPinSet = ui.noPinSet,
                        onSubmit = vm::submitPin,
                        onCancel = vm::closeOverlay,
                        onActivity = vm::onUserActivity,
                    )
                },
                maintenance = {
                    MaintenanceScreen(
                        diagnostics = ui.diagnostics,
                        reader = ui.reader,
                        locationId = ui.config?.locationId.orEmpty(),
                        exitAllowed = ui.exitAllowed,
                        isDeviceOwner = isDeviceOwner,
                        canRemoveFullLock = isDeviceOwner && ui.exitAllowed,
                        updating = ui.updating,
                        onScanReaders = vm::scanForReaders,
                        onStopReaderScan = vm::stopReaderScan,
                        onConnectReader = vm::connectReader,
                        onDisconnectReader = vm::disconnectReader,
                        onInstallReaderUpdate = vm::installReaderUpdate,
                        onDismissReaderError = vm::dismissReaderError,
                        onReaderPermissionDenied = vm::onReaderPermissionDenied,
                        onUpdateApp = vm::requestAppUpdate,
                        onOpenSettings = onOpenSettings,
                        onLeaveLockdown = onLeaveLockdown,
                        onOpenIntent = onOpenIntent,
                        onReturn = vm::closeOverlay,
                        onRePair = vm::rePair,
                        onExit = { if (ui.exitAllowed) onExitKiosk() },
                        onRemoveFullLock = { if (ui.exitAllowed) onRemoveFullLock() },
                    )
                },
                setup = {
                    SetupScreen(
                        isDeviceOwner = isDeviceOwner,
                        noPinSet = ui.noPinSet,
                        onLeaveLockdown = onLeaveLockdown,
                        onOpenIntent = onOpenIntent,
                        onStart = vm::closeOverlay,
                    )
                },
                giving = { GivingHome(vm = vm, ui = ui) },
            )
        }
    }
}

/** The keyed-entry card form, painted in the active campaign's colours. */
@Composable
private fun CardEntry(
    m: ManualEntry,
    ui: UiState,
    onResult: (ManualResult, String?) -> Unit,
    onActivity: () -> Unit,
    onConfirming: (Boolean) -> Unit,
) {
    // The page paints its Pay button in the campaign's accent, so it is handed the INK for that
    // fill too, worked out here by the same rule as every accent button on the giving screen
    // (bestTextOn). Set the ink with the fill, or not at all (spec §3): the page used to keep a
    // fixed near-black, which on a deep custom accent measured 1.8:1. The accent goes through
    // accentOf as well, so a blank or malformed campaign colour becomes the kiosk default here
    // exactly as it does on the giving screen, instead of reaching the page as-is.
    val accent = accentOf(ui.activeCampaign)
    // The masjid's own currency when the PaymentIntent names none; dollars only as a last resort.
    val currency = m.currency.ifBlank { ui.config?.currency.orEmpty() }.ifBlank { "USD" }
    ManualCardWebView(
        clientSecret = m.clientSecret,
        publishableKey = m.publishableKey,
        accentHex = accent.toHex(),
        onAccentHex = bestTextOn(accent).toHex(),
        payLabel = if (m.chargeMinor > 0) "Pay ${formatMoney(m.chargeMinor, currency)}" else "Pay",
        amountLabel = ui.config?.masjidName?.takeIf { it.isNotBlank() } ?: "",
        onResult = onResult,
        onActivity = onActivity,
        onConfirming = onConfirming,
    )
}

/** "#rrggbb" for an opaque colour, for handing a campaign colour to the keyed-entry web page. */
private fun Color.toHex(): String = String.format(Locale.US, "#%06x", toArgb() and 0xFFFFFF)

@Composable
private fun LoadingScreen(text: Int) {
    SceneSurface {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            CircularProgressIndicator(color = MaterialTheme.colorScheme.primary)
            Spacer(Modifier.height(16.dp))
            Text(
                text = stringResource(text),
                style = MaterialTheme.typography.bodyMedium,
                color = InkMutedDark,
            )
        }
    }
}
