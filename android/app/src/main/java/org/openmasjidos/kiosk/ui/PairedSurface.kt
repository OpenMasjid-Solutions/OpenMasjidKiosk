// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk.ui

import androidx.compose.runtime.Composable
import org.openmasjidos.kiosk.Overlay

/**
 * The paired kiosk's one screen at a time: PIN, then maintenance, then setup, then the typed-card
 * form, then giving.
 *
 * Exactly ONE is composed, never a stack. Layered, the amount tiles stayed live under the PIN pad, so a
 * tap beside the keypad started a payment — and a screen reader or keyboard could reach them too.
 */
@Composable
fun PairedSurface(
    overlay: Overlay,
    cardEntry: (@Composable () -> Unit)?,
    pin: @Composable () -> Unit,
    maintenance: @Composable () -> Unit,
    setup: @Composable () -> Unit,
    giving: @Composable () -> Unit,
) {
    when {
        overlay == Overlay.Pin -> pin()
        overlay == Overlay.Maintenance -> maintenance()
        overlay == Overlay.Setup -> setup()
        cardEntry != null -> cardEntry()
        else -> giving()
    }
}
