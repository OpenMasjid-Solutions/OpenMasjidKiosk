// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk.ui

import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import org.openmasjidos.kiosk.R
import org.openmasjidos.kiosk.isNewerVersion
import org.openmasjidos.kiosk.kiosk.requiredTotal
import org.openmasjidos.kiosk.local.Diagnostics
import org.openmasjidos.kiosk.net.PinnedHttp
import org.openmasjidos.kiosk.readers.ReaderConn
import org.openmasjidos.kiosk.readers.ReaderTransport
import org.openmasjidos.kiosk.readers.ReaderUiState
import org.openmasjidos.kiosk.readers.readerPermissions
import org.openmasjidos.kiosk.readers.withCoarseLocation
import org.openmasjidos.kiosk.ui.theme.DangerDark
import org.openmasjidos.kiosk.ui.theme.InkDark
import org.openmasjidos.kiosk.ui.theme.InkMutedDark
import org.openmasjidos.kiosk.ui.theme.PrimaryDark
import org.openmasjidos.kiosk.ui.theme.SuccessDark
import org.openmasjidos.kiosk.ui.theme.WarningDark

private enum class SettingsTab(@StringRes val title: Int, @DrawableRes val icon: Int) {
    Reader(R.string.maintenance_reader_title, R.drawable.ic_tab_reader),
    Permissions(R.string.tab_permissions, R.drawable.ic_tab_permissions),
    Tablet(R.string.tab_tablet, R.drawable.ic_tab_tablet),
    Advanced(R.string.tab_advanced, R.drawable.ic_tab_advanced),
}

/** From this width the tabs stand beside the content; below it they are a strip on top. */
private val TWO_PANE_WIDTH = 680.dp

/**
 * Kiosk settings, behind the exit PIN (the only way in at the tablet, see KioskViewModel.onSecretTap), so
 * it's safe to ask for Bluetooth and USB permissions from here. An admin on the remote screen gets in
 * without it, and then [exitAllowed] is false: no Exit, no Re-pair, no removing the full lock. The bar with the state of things and the two ways out
 * never scrolls away.
 */
@Composable
fun MaintenanceScreen(
    diagnostics: Diagnostics,
    reader: ReaderUiState,
    locationId: String,
    exitAllowed: Boolean,
    isDeviceOwner: Boolean,
    canRemoveFullLock: Boolean,
    updating: Boolean,
    onScanReaders: (ReaderTransport) -> Unit,
    onStopReaderScan: () -> Unit,
    onConnectReader: (String) -> Unit,
    onDisconnectReader: () -> Unit,
    onInstallReaderUpdate: () -> Unit,
    onDismissReaderError: () -> Unit,
    onReaderPermissionDenied: () -> Unit,
    onUpdateApp: () -> Unit,
    onOpenSettings: () -> Unit,
    /** Drop Lock Task so a system dialog or settings screen can actually appear.
     *  A temporary excursion — the Activity re-locks on its next resume. */
    onLeaveLockdown: () -> Unit,
    /** Open an Android settings screen (already unpinned by the caller). */
    onOpenIntent: (android.content.Intent) -> Unit,
    onReturn: () -> Unit,
    onRePair: () -> Unit,
    onExit: () -> Unit,
    onRemoveFullLock: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val permissions = rememberKioskPermissions(isDeviceOwner, onLeaveLockdown, onOpenIntent)
    // Opens on what needs doing. Chosen once: fixing the last permission must not move the page away.
    var tab by rememberSaveable {
        mutableStateOf(if (permissions.needed == 0) SettingsTab.Reader else SettingsTab.Permissions)
    }
    val updateAvailable = diagnostics.latestAppVersion.isNotBlank() &&
        diagnostics.appVersion.isNotBlank() &&
        isNewerVersion(diagnostics.latestAppVersion, diagnostics.appVersion)

    val tabs: @Composable (Modifier) -> Unit = { tabModifier ->
        for (t in SettingsTab.entries) {
            TabButton(t, selected = t == tab, modifier = tabModifier, onClick = { tab = t }) {
                when {
                    t == SettingsTab.Permissions && permissions.needed == 0 ->
                        Pill(stringResource(R.string.tab_badge_all_set), SuccessDark, dot = false)
                    t == SettingsTab.Permissions ->
                        Pill(stringResource(R.string.tab_badge_needed, permissions.needed), WarningDark, dot = false)
                    t == SettingsTab.Tablet && updateAvailable ->
                        Pill(stringResource(R.string.tab_badge_update), WarningDark, dot = false)
                }
            }
        }
    }
    val content: @Composable (Modifier) -> Unit = { contentModifier ->
        // A new tab starts at its own top, not where the last one was scrolled to.
        key(tab) {
            Column(contentModifier.verticalScroll(rememberScrollState())) {
                when (tab) {
                    SettingsTab.Reader -> {
                        ReaderCard(
                            reader = reader,
                            locationId = locationId,
                            onLeaveLockdown = onLeaveLockdown,
                            onScanReaders = onScanReaders,
                            onStopReaderScan = onStopReaderScan,
                            onConnectReader = onConnectReader,
                            onDisconnectReader = onDisconnectReader,
                            onInstallReaderUpdate = onInstallReaderUpdate,
                            onDismissReaderError = onDismissReaderError,
                            onReaderPermissionDenied = onReaderPermissionDenied,
                        )
                        Spacer(Modifier.height(12.dp))
                        PermissionSummary(permissions) { tab = SettingsTab.Permissions }
                    }
                    SettingsTab.Permissions -> PermissionChecklist(permissions, isDeviceOwner)
                    SettingsTab.Tablet -> TabletTab(diagnostics, updateAvailable, updating, exitAllowed, onUpdateApp, onOpenSettings, onRePair)
                    SettingsTab.Advanced -> {
                        DiagnosticsCard(diagnostics)
                        if (canRemoveFullLock) {
                            Spacer(Modifier.height(12.dp))
                            SectionCard(title = stringResource(R.string.owner_remove_title)) {
                                ConfirmedAction(
                                    body = R.string.owner_remove_body,
                                    action = R.string.owner_remove_button,
                                    confirm = R.string.owner_remove_confirm,
                                    keep = R.string.owner_remove_keep,
                                    yes = R.string.owner_remove_yes,
                                    onConfirm = onRemoveFullLock,
                                )
                            }
                        }
                    }
                }
                Spacer(Modifier.height(20.dp))
            }
        }
    }

    SceneSurface(modifier = modifier, contentAlignment = Alignment.TopCenter) {
        BoxWithConstraints(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
            val wide = maxWidth >= TWO_PANE_WIDTH
            Column(
                Modifier
                    .widthIn(max = 1150.dp)
                    .fillMaxSize()
                    .padding(start = 24.dp, end = 24.dp, top = 20.dp),
            ) {
                Header(wide, diagnostics, reader, exitAllowed, onExit, onReturn)
                Spacer(Modifier.height(14.dp))
                HorizontalDivider(color = InkMutedDark.copy(alpha = 0.2f))
                Spacer(Modifier.height(14.dp))
                if (wide) {
                    Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(20.dp)) {
                        Column(
                            Modifier.width(264.dp).verticalScroll(rememberScrollState()).selectableGroup(),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) { tabs(Modifier.fillMaxWidth()) }
                        content(Modifier.weight(1f))
                    }
                } else {
                    Row(
                        Modifier.horizontalScroll(rememberScrollState()).selectableGroup(),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) { tabs(Modifier) }
                    Spacer(Modifier.height(12.dp))
                    content(Modifier.weight(1f))
                }
            }
        }
    }
}

// ---- The bar that never scrolls away ----

@Composable
private fun Header(
    wide: Boolean,
    diagnostics: Diagnostics,
    reader: ReaderUiState,
    exitAllowed: Boolean,
    onExit: () -> Unit,
    onReturn: () -> Unit,
) {
    val titleAndPills: @Composable () -> Unit = {
        Text(stringResource(R.string.maintenance_title), style = MaterialTheme.typography.headlineMedium, color = InkDark)
        Spacer(Modifier.height(8.dp))
        StatusPills(diagnostics, reader)
    }
    val buttons: @Composable () -> Unit = {
        // Only for whoever typed the PIN: opened from the remote screen, this is no way out of the kiosk.
        if (exitAllowed) {
            OutlinedButton(
                onClick = onExit,
                shape = RoundedCornerShape(12.dp),
                border = BorderStroke(1.dp, DangerDark.copy(alpha = 0.6f)),
                modifier = Modifier.heightIn(min = 52.dp),
            ) { Text(stringResource(R.string.maintenance_exit), color = DangerDark) }
        }
        PrimaryButton(stringResource(R.string.maintenance_return), modifier = Modifier.heightIn(min = 52.dp), onClick = onReturn)
    }
    if (wide) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(Modifier.weight(1f)) { titleAndPills() }
            buttons()
        }
    } else {
        Column {
            titleAndPills()
            Spacer(Modifier.height(12.dp))
            WrapRow { buttons() }
        }
    }
}

@Composable
private fun StatusPills(diagnostics: Diagnostics, reader: ReaderUiState) = WrapRow {
    if (diagnostics.online) {
        Pill(stringResource(R.string.pill_server_online), SuccessDark)
    } else {
        Pill(stringResource(if (diagnostics.unknownToServer) R.string.pill_server_unknown else R.string.diag_offline), WarningDark)
    }
    when (reader.conn) {
        ReaderConn.Connected -> Pill(stringResource(R.string.pill_reader_ready), SuccessDark)
        ReaderConn.NotConnected -> Pill(stringResource(R.string.pill_reader_missing), WarningDark)
        else -> Pill(readerConnText(reader.conn), WarningDark)
    }
    val battery = diagnostics.battery?.let { stringResource(R.string.reader_battery, it) }
    val low = (diagnostics.battery ?: 100) < 20
    if (diagnostics.charging == false || low) {
        Pill(listOfNotNull(battery, stringResource(R.string.pill_check_cable)).joinToString(" · "), WarningDark)
    } else if (battery != null) {
        Pill(battery, SuccessDark)
    }
}

@Composable
private fun TabButton(
    tab: SettingsTab,
    selected: Boolean,
    modifier: Modifier,
    onClick: () -> Unit,
    badge: @Composable () -> Unit,
) {
    val tone = if (selected) PrimaryDark else InkMutedDark
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(12.dp))
            .background(if (selected) PrimaryDark.copy(alpha = 0.16f) else Color.Transparent)
            .selectable(selected = selected, role = Role.Tab, onClick = onClick)
            .heightIn(min = 52.dp)
            .padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(painterResource(tab.icon), contentDescription = null, tint = tone)
        Text(stringResource(tab.title), style = MaterialTheme.typography.titleSmall, color = if (selected) PrimaryDark else InkDark)
        badge()
    }
}

// ---- The tabs' own cards ----

@Composable
private fun PermissionSummary(permissions: KioskPermissions, onOpen: () -> Unit) {
    val done = permissions.needed == 0
    SectionCard {
        SplitRow(
            text = {
                Text(
                    text = if (done) {
                        stringResource(R.string.perm_all_set, requiredTotal(permissions.rows))
                    } else {
                        pluralStringResource(R.plurals.perm_some_missing, permissions.needed, permissions.needed)
                    },
                    style = MaterialTheme.typography.titleSmall,
                    color = if (done) SuccessDark else WarningDark,
                )
            },
        ) {
            if (done) {
                PlainButton(stringResource(R.string.perm_review), onOpen)
            } else {
                PrimaryButton(stringResource(R.string.perm_fix_all), onClick = onOpen)
            }
        }
    }
}

@Composable
private fun TabletTab(
    diagnostics: Diagnostics,
    updateAvailable: Boolean,
    updating: Boolean,
    exitAllowed: Boolean,
    onUpdateApp: () -> Unit,
    onOpenSettings: () -> Unit,
    onRePair: () -> Unit,
) {
    SectionCard(title = stringResource(if (updateAvailable) R.string.maintenance_update_title else R.string.tablet_update_title)) {
        SplitRow(
            text = {
                val version = diagnostics.appVersion.ifBlank { stringResource(R.string.diag_unknown) }
                Text(
                    text = when {
                        updateAvailable -> stringResource(R.string.maintenance_update_body, diagnostics.latestAppVersion, version)
                        // The server hasn't said yet, so "up to date" would be a guess.
                        diagnostics.latestAppVersion.isBlank() -> stringResource(R.string.tablet_version, version)
                        else -> stringResource(R.string.tablet_up_to_date, version)
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    color = InkDark,
                )
                if (updateAvailable) Hint(stringResource(R.string.maintenance_update_how))
            },
        ) {
            if (updateAvailable) {
                PrimaryButton(
                    stringResource(if (updating) R.string.maintenance_update_downloading else R.string.maintenance_update_button),
                    enabled = !updating, // downloading in-app — don't start a second download
                    onClick = onUpdateApp,
                )
            }
        }
    }
    Spacer(Modifier.height(12.dp))
    // Drops kiosk lockdown so Settings can open; the kiosk re-locks when the maintainer returns.
    SectionCard(title = stringResource(R.string.maintenance_tablet_title)) {
        SplitRow(text = { Hint(stringResource(R.string.tablet_settings_hint)) }) {
            PlainButton(stringResource(R.string.maintenance_android_settings), onOpenSettings)
        }
    }
    if (!exitAllowed) return // re-pairing needs the PIN, like Exit
    Spacer(Modifier.height(12.dp))
    SectionCard(title = stringResource(R.string.maintenance_server_title)) {
        ConfirmedAction(
            body = R.string.repair_body,
            action = R.string.maintenance_repair,
            confirm = R.string.repair_confirm,
            keep = R.string.repair_keep,
            yes = R.string.repair_yes,
            onConfirm = onRePair,
        )
    }
}

@Composable
private fun DiagnosticsCard(diagnostics: Diagnostics) = SectionCard(title = stringResource(R.string.maintenance_diagnostics_title)) {
    val unknown = stringResource(R.string.diag_unknown)
    DiagnosticRow(stringResource(R.string.diag_battery), batteryText(diagnostics.battery))
    DiagnosticRow(
        stringResource(R.string.diag_power),
        when (diagnostics.charging) {
            true -> stringResource(R.string.diag_power_plugged)
            false -> stringResource(R.string.diag_power_battery)
            null -> unknown
        },
        valueTone = if (diagnostics.charging == false) WarningDark else null,
    )
    DiagnosticRow(
        stringResource(R.string.diag_connection),
        stringResource(
            when {
                diagnostics.online -> R.string.diag_online
                diagnostics.unknownToServer -> R.string.diag_unknown_to_server
                else -> R.string.diag_offline
            },
        ),
        valueTone = if (diagnostics.online) SuccessDark else WarningDark,
    )
    DiagnosticRow(
        stringResource(R.string.diag_reader),
        readerStatusText(diagnostics.readerStatus),
        valueTone = if (diagnostics.readerStatus == "connected") SuccessDark else null,
    )
    DiagnosticRow(stringResource(R.string.diag_last_checkin), lastCheckInText(diagnostics.lastHeartbeatMs))
    DiagnosticRow(stringResource(R.string.diag_uptime), uptimeText(diagnostics.uptimeMs))
    DiagnosticRow(stringResource(R.string.diag_app_version), diagnostics.appVersion.ifBlank { unknown })
    DiagnosticRow(stringResource(R.string.diag_device_id), diagnostics.deviceId ?: unknown)
    DiagnosticRow(stringResource(R.string.diag_server), diagnostics.serverUrl ?: unknown)
    DiagnosticRow(stringResource(R.string.diag_certificate), shortFingerprint(diagnostics.pinnedCertSha256))
}

/** Two taps, inline: a dialog is a window of its own and would ignore the kiosk's screen rotation. */
@Composable
private fun ConfirmedAction(
    @StringRes body: Int,
    @StringRes action: Int,
    @StringRes confirm: Int,
    @StringRes keep: Int,
    @StringRes yes: Int,
    onConfirm: () -> Unit,
) {
    var confirming by remember { mutableStateOf(false) }
    Text(
        text = stringResource(if (confirming) confirm else body),
        style = MaterialTheme.typography.bodyMedium,
        color = if (confirming) WarningDark else InkMutedDark,
    )
    Spacer(Modifier.height(10.dp))
    WrapRow {
        // Keep it first, so a double tap on the action can't confirm.
        if (confirming) PlainButton(stringResource(keep)) { confirming = false }
        OutlinedButton(onClick = { if (confirming) onConfirm() else confirming = true }, shape = RoundedCornerShape(12.dp)) {
            Text(stringResource(if (confirming) yes else action), color = DangerDark)
        }
    }
}

// ---- Shared pieces (the setup step and PermissionChecklist use them too, hence internal) ----

/** Side by side while they fit, wrapped when they don't. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun WrapRow(content: @Composable () -> Unit) = FlowRow(
    horizontalArrangement = Arrangement.spacedBy(8.dp),
    verticalArrangement = Arrangement.spacedBy(6.dp),
) { content() }

/** Words on the left, their button on the right. */
@Composable
private fun SplitRow(text: @Composable () -> Unit, button: @Composable () -> Unit) = Row(
    modifier = Modifier.fillMaxWidth(),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(16.dp),
) {
    Column(Modifier.weight(1f)) { text() }
    button()
}

@Composable
internal fun PrimaryButton(text: String, modifier: Modifier = Modifier, enabled: Boolean = true, onClick: () -> Unit) = Button(
    onClick = onClick,
    enabled = enabled,
    shape = RoundedCornerShape(12.dp),
    colors = ButtonDefaults.buttonColors(
        containerColor = MaterialTheme.colorScheme.primary,
        contentColor = MaterialTheme.colorScheme.onPrimary,
    ),
    modifier = modifier,
) { Text(text) }

@Composable
private fun PlainButton(text: String, onClick: () -> Unit) =
    OutlinedButton(onClick = onClick, shape = RoundedCornerShape(12.dp)) { Text(text, color = InkDark) }

@Composable
internal fun Hint(text: String) = Text(text, style = MaterialTheme.typography.bodySmall, color = InkMutedDark)

@Composable
internal fun Pill(text: String, tone: Color, dot: Boolean = true) = Row(
    modifier = Modifier.background(tone.copy(alpha = 0.16f), CircleShape).padding(horizontal = 10.dp, vertical = 4.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(7.dp),
) {
    if (dot) Box(Modifier.size(8.dp).background(tone, CircleShape))
    Text(text, style = MaterialTheme.typography.labelSmall, color = tone, maxLines = 1)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun SectionCard(title: String? = null, trailing: (@Composable () -> Unit)? = null, content: @Composable () -> Unit) {
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface.copy(alpha = 0.6f)),
        shape = RoundedCornerShape(18.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(horizontal = 18.dp, vertical = 14.dp)) {
            if (title != null) {
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(text = title, style = MaterialTheme.typography.titleMedium, color = InkDark, modifier = Modifier.align(Alignment.CenterVertically))
                    if (trailing != null) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) { trailing() }
                    }
                }
                Spacer(Modifier.height(6.dp))
            }
            content()
        }
    }
}

@Composable
private fun DiagnosticRow(
    label: String,
    value: String,
    valueTone: Color? = null,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 3.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text = label, style = MaterialTheme.typography.bodyMedium, color = InkMutedDark)
        Text(
            text = value,
            style = MaterialTheme.typography.bodyMedium,
            color = valueTone ?: InkDark,
            textAlign = TextAlign.End,
            modifier = Modifier.widthIn(max = 320.dp),
        )
    }
}

@Composable
internal fun Banner(text: String, tone: Color) {
    Card(
        colors = CardDefaults.cardColors(containerColor = tone.copy(alpha = 0.16f)),
        shape = RoundedCornerShape(14.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.bodyMedium,
            color = InkDark,
            modifier = Modifier.padding(14.dp),
        )
    }
}

@Composable
private fun ReaderCard(
    reader: ReaderUiState,
    locationId: String,
    onLeaveLockdown: () -> Unit,
    onScanReaders: (ReaderTransport) -> Unit,
    onStopReaderScan: () -> Unit,
    onConnectReader: (String) -> Unit,
    onDisconnectReader: () -> Unit,
    onInstallReaderUpdate: () -> Unit,
    onDismissReaderError: () -> Unit,
    onReaderPermissionDenied: () -> Unit,
) {
    val context = LocalContext.current
    val permLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { result ->
        // Say so on a refusal: the button must not turn into a silent no-op.
        if (result.values.all { it }) onScanReaders(ReaderTransport.Bluetooth) else onReaderPermissionDenied()
    }
    // Bluetooth only: a USB reader connects itself, so it is never a choice here.
    fun startScan() {
        val perms = readerPermissions(ReaderTransport.Bluetooth)
        if (perms.all { ContextCompat.checkSelfPermission(context, it) == PackageManager.PERMISSION_GRANTED }) {
            onScanReaders(ReaderTransport.Bluetooth)
        } else {
            // Lock Task suppresses system dialogs, so without this the button silently does nothing on a
            // locked kiosk. Temporary excursion — the Activity re-locks when focus returns.
            onLeaveLockdown()
            permLauncher.launch(withCoarseLocation(perms.toList()).toTypedArray())
        }
    }
    val connected = reader.conn == ReaderConn.Connected

    SectionCard(
        title = stringResource(R.string.maintenance_reader_title),
        trailing = { Pill(readerConnText(reader.conn), if (connected) SuccessDark else WarningDark) },
    ) {
        Hint(stringResource(R.string.reader_usb_auto))
        Spacer(Modifier.height(10.dp))

        if (connected) {
            ConnectedReader(reader, onInstallReaderUpdate, onDisconnectReader)
            Spacer(Modifier.height(10.dp))
        }

        // --- Firmware update in progress ---
        if (reader.conn == ReaderConn.Updating) {
            Text(stringResource(R.string.reader_updating), style = MaterialTheme.typography.bodyMedium, color = WarningDark)
            Spacer(Modifier.height(8.dp))
            val p = reader.updateProgress
            if (p != null) {
                LinearProgressIndicator(progress = { p / 100f }, modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(4.dp))
                Hint("$p%")
            } else {
                LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
            }
        }

        reader.error?.let { err ->
            Banner(text = err, tone = DangerDark)
            TextButton(onClick = onDismissReaderError) {
                Text(stringResource(R.string.reader_dismiss), color = InkMutedDark)
            }
        }

        if (reader.conn != ReaderConn.Updating) { // nothing to press while updating
            if (locationId.isBlank()) {
                Banner(text = stringResource(R.string.reader_needs_location), tone = WarningDark)
                Spacer(Modifier.height(10.dp))
            }
            val scanning = reader.conn == ReaderConn.Discovering
            SplitRow(
                text = {
                    Hint(
                        stringResource(
                            when {
                                connected -> R.string.reader_switch_hint
                                scanning -> R.string.reader_scanning
                                else -> R.string.reader_none_hint
                            },
                        ),
                    )
                },
            ) {
                when {
                    scanning -> PlainButton(stringResource(R.string.reader_stop_scan), onStopReaderScan)
                    connected -> PlainButton(stringResource(R.string.reader_scan), ::startScan)
                    else -> PrimaryButton(
                        stringResource(R.string.reader_scan),
                        enabled = reader.conn != ReaderConn.Connecting, // don't race an in-flight connect
                        onClick = ::startScan,
                    )
                }
            }
            reader.discovered.forEach { dr ->
                HorizontalDivider(Modifier.padding(vertical = 6.dp), color = InkMutedDark.copy(alpha = 0.15f))
                SplitRow(text = { Text(dr.label, style = MaterialTheme.typography.bodyMedium, color = InkDark) }) {
                    FilledTonalButton(
                        onClick = { onConnectReader(dr.serial) },
                        enabled = reader.conn != ReaderConn.Connecting,
                        shape = RoundedCornerShape(10.dp),
                    ) { Text(stringResource(R.string.reader_connect)) }
                }
            }
        }
    }
}

/** The reader this kiosk is using. */
@Composable
private fun ConnectedReader(reader: ReaderUiState, onInstallUpdate: () -> Unit, onDisconnect: () -> Unit) {
    Column(
        Modifier
            .fillMaxWidth()
            .background(SuccessDark.copy(alpha = 0.08f), RoundedCornerShape(14.dp))
            .border(1.dp, SuccessDark.copy(alpha = 0.3f), RoundedCornerShape(14.dp))
            .padding(14.dp),
    ) {
        // `?.let`, not a null check: ReaderUiState is in :core, and Kotlin won't smart-cast another
        // module's property.
        val battery = reader.battery?.let {
            val charging = if (reader.charging == true) " (" + stringResource(R.string.reader_charging) + ")" else ""
            stringResource(R.string.reader_battery, it) + charging
        }
        SplitRow(
            text = {
                Text(
                    reader.connectedLabel ?: stringResource(R.string.maintenance_reader_title),
                    style = MaterialTheme.typography.titleSmall,
                    color = InkDark,
                )
                Hint(
                    listOfNotNull(
                        stringResource(R.string.reader_connected_via, transportLabel(reader.transport)),
                        stringResource(R.string.reader_ready),
                        battery,
                    ).joinToString(" · "),
                )
            },
        ) { PlainButton(stringResource(R.string.reader_disconnect), onDisconnect) }
        if (reader.updateAvailable) {
            Spacer(Modifier.height(8.dp))
            FilledTonalButton(onClick = onInstallUpdate, shape = RoundedCornerShape(12.dp)) {
                Text(stringResource(R.string.reader_install_update))
            }
        }
    }
}

@Composable
private fun readerConnText(conn: ReaderConn): String = when (conn) {
    ReaderConn.Connected -> stringResource(R.string.reader_status_connected)
    ReaderConn.Connecting -> stringResource(R.string.reader_status_connecting)
    ReaderConn.Discovering -> stringResource(R.string.reader_status_discovering)
    ReaderConn.Updating -> stringResource(R.string.reader_status_updating)
    ReaderConn.Error -> stringResource(R.string.reader_status_error)
    ReaderConn.NotConnected -> stringResource(R.string.reader_status_not_connected)
}

@Composable
private fun readerStatusText(code: String): String = when (code) {
    "connected" -> stringResource(R.string.reader_status_connected)
    "connecting" -> stringResource(R.string.reader_status_connecting)
    "discovering" -> stringResource(R.string.reader_status_discovering)
    "updating" -> stringResource(R.string.reader_status_updating)
    "error" -> stringResource(R.string.reader_status_error)
    else -> stringResource(R.string.reader_status_not_connected)
}

@Composable
private fun transportLabel(t: ReaderTransport): String = when (t) {
    ReaderTransport.Bluetooth -> stringResource(R.string.reader_transport_bluetooth)
    ReaderTransport.Usb -> stringResource(R.string.reader_transport_usb)
    ReaderTransport.Simulated -> stringResource(R.string.reader_transport_simulated)
}

private fun batteryText(pct: Int?): String = if (pct == null) "—" else "$pct%"

/** Human uptime like "3h 12m" / "12m" / "45s". */
private fun uptimeText(ms: Long): String {
    if (ms <= 0) return "—"
    val totalMin = ms / 60_000
    val h = totalMin / 60
    val m = totalMin % 60
    return when {
        h > 0 -> "${h}h ${m}m"
        totalMin > 0 -> "${m}m"
        else -> "${ms / 1000}s"
    }
}

@Composable
private fun lastCheckInText(ms: Long?): String {
    if (ms == null) return stringResource(R.string.diag_never)
    val elapsed = System.currentTimeMillis() - ms
    return when {
        elapsed < 10_000 -> stringResource(R.string.diag_just_now)
        elapsed < 60_000 -> stringResource(R.string.diag_seconds_ago, (elapsed / 1000).toInt())
        else -> stringResource(R.string.diag_minutes_ago, (elapsed / 60_000).toInt())
    }
}

@Composable
private fun shortFingerprint(fp: String?): String {
    if (fp.isNullOrBlank()) return stringResource(R.string.diag_unknown)
    // A remotely-adopted kiosk stores the SYSTEM_TRUST sentinel instead of a pinned fingerprint.
    if (fp == PinnedHttp.SYSTEM_TRUST) return stringResource(R.string.diag_cert_system)
    // Show the first and last 8 hex chars so a human can compare it, without a wall of hex.
    return if (fp.length > 20) "${fp.take(8)}…${fp.takeLast(8)}" else fp
}
