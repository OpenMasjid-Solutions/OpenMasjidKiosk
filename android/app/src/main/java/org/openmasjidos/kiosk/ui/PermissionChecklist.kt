// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk.ui

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import androidx.core.app.ActivityCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import org.openmasjidos.kiosk.R
import org.openmasjidos.kiosk.kiosk.PermFix
import org.openmasjidos.kiosk.kiosk.PermRow
import org.openmasjidos.kiosk.kiosk.PermState
import org.openmasjidos.kiosk.kiosk.kioskPermissionRows
import org.openmasjidos.kiosk.kiosk.playProtect
import org.openmasjidos.kiosk.kiosk.playProtectIntent
import org.openmasjidos.kiosk.kiosk.requiredMissingFirst
import org.openmasjidos.kiosk.kiosk.requiredSet
import org.openmasjidos.kiosk.kiosk.requiredTotal
import org.openmasjidos.kiosk.readers.ReaderManager
import org.openmasjidos.kiosk.ui.theme.InkDark
import org.openmasjidos.kiosk.ui.theme.InkMutedDark
import org.openmasjidos.kiosk.ui.theme.SuccessDark
import org.openmasjidos.kiosk.ui.theme.WarningDark

/**
 * The live checklist, and what its buttons do. One per screen, shared by everything on it that shows a count.
 *
 * Two behaviors matter as much as the list itself:
 *  1. **Every fix button drops kiosk lockdown first.** A permission dialog or a settings screen is
 *     a separate system task, and Lock Task silently suppresses it — the tap would appear to do
 *     nothing at all. This is a temporary excursion: the Activity re-locks on its next resume.
 *  2. **The list is re-read on every RESUME**, so walking to a settings screen and back shows the
 *     new state immediately rather than a stale tick.
 */
class KioskPermissions(
    val rows: List<PermRow>,
    /** Play Protect is on, or may be ([org.openmasjidos.kiosk.kiosk.playProtect]). */
    val playProtect: String,
    val openPlayProtect: () -> Unit,
    private val blocked: Set<String>,
    private val onAsk: (List<String>) -> Unit,
    private val onOpen: (PermRow) -> Unit,
) {
    val needed = requiredTotal(rows) - requiredSet(rows)

    /** Android won't show this permission's prompt any more; only its settings page is left. */
    fun isBlocked(row: PermRow) = row.fix == PermFix.Runtime && row.runtime.any { it in blocked }

    private fun canAsk(row: PermRow) = row.fix == PermFix.Runtime && !isBlocked(row)

    fun fix(row: PermRow) = if (canAsk(row)) onAsk(row.runtime) else onOpen(row)

    /** The first thing still missing. Everything Android can ask for goes into one prompt. */
    fun fixNext() {
        val missing = requiredMissingFirst(rows).filter { it.state != PermState.Granted }
        val next = missing.firstOrNull() ?: return
        if (canAsk(next)) onAsk(missing.filter(::canAsk).flatMap { it.runtime }) else onOpen(next)
    }
}

@Composable
fun rememberKioskPermissions(
    isDeviceOwner: Boolean,
    onLeaveLockdown: () -> Unit,
    onOpenIntent: (Intent) -> Unit,
): KioskPermissions {
    val context = LocalContext.current

    // Bumped on every resume (back from a settings screen) and after a permission dialog closes.
    var refresh by remember { mutableIntStateOf(0) }
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) refresh++
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    val rows = remember(refresh, isDeviceOwner) { kioskPermissionRows(context) }

    val protect = remember(refresh) { playProtect(context) }

    // Permissions Android will no longer show a dialog for, because they were denied twice (or the
    // tablet's policy blocks them). Without this the button would be a dead end: launch() returns
    // "denied" instantly, nothing appears on screen, and the row never turns green no matter how
    // many times it is pressed. Once a permission lands here the row opens the app's settings
    // instead, which is the only remaining way to grant it.
    var blocked by remember { mutableStateOf(emptySet<String>()) }

    val permLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { result ->
        val activity = context.findActivity()
        blocked = blocked + result.filterValues { !it }.keys.filter { perm ->
            // false both BEFORE the first ask and AFTER a permanent denial — but we only reach here
            // having just asked, so at this point it means "Android will not ask again".
            activity == null || !ActivityCompat.shouldShowRequestPermissionRationale(activity, perm)
        }
        refresh++ // re-read the truth rather than assume the grant
        // Auto-connect stops trying without its permission, so tell it when one arrives.
        if (result.values.any { it }) ReaderManager.retryAutoConnect()
    }

    return KioskPermissions(
        rows = rows,
        playProtect = protect,
        openPlayProtect = {
            onLeaveLockdown()
            playProtectIntent(context)?.let(onOpenIntent)
        },
        blocked = blocked,
        onAsk = {
            onLeaveLockdown()
            permLauncher.launch(it.toTypedArray())
        },
        onOpen = {
            onLeaveLockdown()
            if (it.fix == PermFix.Runtime) onOpenIntent(appDetailsIntent(context)) else it.settings?.let(onOpenIntent)
        },
    )
}

/** The required permissions, and the optional extras folded away under them. Used by the setup step and
 *  by kiosk settings. */
@Composable
fun PermissionChecklist(permissions: KioskPermissions, isDeviceOwner: Boolean) {
    val rows = permissions.rows
    val done = permissions.needed == 0
    SectionCard(
        title = stringResource(R.string.perm_required_title),
        trailing = {
            Pill(
                stringResource(R.string.perm_summary, requiredSet(rows), requiredTotal(rows)),
                if (done) SuccessDark else WarningDark,
            )
            if (!done) PrimaryButton(stringResource(R.string.perm_fix_next), onClick = permissions::fixNext)
        },
    ) {
        Hint(stringResource(if (done) R.string.perm_intro_done else R.string.perm_intro_missing))
        PermissionRows(requiredMissingFirst(rows), permissions)
    }

    Spacer(Modifier.height(12.dp))

    // Not one of the counted rows: the kiosk works with it on, and Android may not say whether it is.
    if (permissions.playProtect == "on" || permissions.playProtect == "unknown") {
        val on = permissions.playProtect == "on"
        SectionCard(
            title = stringResource(R.string.play_protect_title),
            trailing = {
                Pill(stringResource(if (on) R.string.play_protect_on else R.string.perm_state_unknown), WarningDark)
                PrimaryButton(stringResource(R.string.play_protect_open), onClick = permissions.openPlayProtect)
            },
        ) {
            Hint(stringResource(if (on) R.string.play_protect_body else R.string.play_protect_body_unknown))
        }
        Spacer(Modifier.height(12.dp))
    }

    val optional = rows.filter { !it.required }
    var open by remember { mutableStateOf(false) }
    SectionCard(
        title = stringResource(R.string.perm_optional_title),
        trailing = {
            TextButton(onClick = { open = !open }) {
                Text(
                    if (open) stringResource(R.string.perm_optional_hide) else stringResource(R.string.perm_optional_show, optional.size),
                )
            }
        },
    ) {
        Hint(stringResource(R.string.perm_optional_intro))
        if (open) {
            PermissionRows(optional, permissions)
            // How to finish the job in the tablet's own Settings — the two bars Android won't let an
            // ordinary app remove. Honest about which one is achievable without device owner.
            Spacer(Modifier.height(12.dp))
            Banner(
                text = stringResource(if (isDeviceOwner) R.string.kiosk_bars_note_owner else R.string.kiosk_bars_note),
                tone = InkMutedDark,
            )
            if (!isDeviceOwner) {
                Spacer(Modifier.height(12.dp))
                Banner(text = stringResource(R.string.kiosk_pinning_hint), tone = InkMutedDark)
            }
        }
    }
}

@Composable
private fun PermissionRows(rows: List<PermRow>, permissions: KioskPermissions) {
    rows.forEachIndexed { i, row ->
        if (i > 0) HorizontalDivider(color = InkMutedDark.copy(alpha = 0.15f))
        PermissionRow(row, permissions.isBlocked(row)) { permissions.fix(row) }
    }
}

@Composable
private fun PermissionRow(row: PermRow, blocked: Boolean, onFix: () -> Unit) {
    val set = row.state == PermState.Granted
    val tone = if (set) SuccessDark else if (row.required) WarningDark else InkMutedDark
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            // Decoration: the word or the button at the other end says the same thing.
            Modifier.size(26.dp).background(tone.copy(alpha = 0.18f), CircleShape).clearAndSetSemantics {},
            contentAlignment = Alignment.Center,
        ) {
            Text(if (set) "✓" else if (row.required) "!" else "–", style = MaterialTheme.typography.labelMedium, color = tone)
        }
        Column(Modifier.weight(1f)) {
            Text(stringResource(row.title), style = MaterialTheme.typography.titleSmall, color = InkDark)
            Text(
                text = stringResource(if (blocked && !set) R.string.perm_blocked_note else row.detail),
                style = MaterialTheme.typography.bodySmall,
                color = if (blocked && !set) WarningDark else InkMutedDark,
            )
        }
        val action = row.action
        // "Can't tell" says so, but still gets its button: a maintainer must be able to go and look.
        if (set || action == null || row.state == PermState.Unknown) {
            Text(stateWord(row.state), style = MaterialTheme.typography.labelMedium, color = tone)
        }
        if (action != null && !set) {
            FilledTonalButton(onClick = onFix, shape = RoundedCornerShape(10.dp)) {
                Text(stringResource(if (blocked) R.string.perm_action_app_settings else action))
            }
        }
    }
}

/** The app's own "App info" page — the only route left once Android stops asking. */
private fun appDetailsIntent(context: Context): Intent =
    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))

/** Compose hands us a themed ContextWrapper, not necessarily the Activity itself. */
private fun Context.findActivity(): Activity? {
    var c: Context? = this
    while (c is ContextWrapper) {
        if (c is Activity) return c
        c = c.baseContext
    }
    return null
}

@Composable
private fun stateWord(state: PermState): String = when (state) {
    PermState.Granted -> stringResource(R.string.perm_state_set)
    PermState.Missing -> stringResource(R.string.perm_state_missing)
    PermState.Unknown -> stringResource(R.string.perm_state_unknown)
}
