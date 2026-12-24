// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.mobile.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import org.openmasjidos.kiosk.local.Campaign
import org.openmasjidos.kiosk.local.PairingRecord
import org.openmasjidos.kiosk.readers.ReaderConn
import org.openmasjidos.kiosk.readers.ReaderTransport
import org.openmasjidos.kiosk.readers.ReaderUiState
import org.openmasjidos.mobile.Collect

/**
 * What a paired phone shows, until the reader and the collection flow land in the next layers.
 *
 * It is not a placeholder in the way the very first screen was: this phone genuinely IS paired to
 * a masjid, holds a device token, and appears in the admin's Devices list. Saying so — and naming
 * the server it is bound to — is the honest report of its actual state, and it is what makes the
 * pairing layer testable on a real phone before there is anything to charge a card with.
 */
@Composable
fun ReadyScreen(
    pairing: PairingRecord,
    reader: ReaderUiState,
    transport: ReaderTransport,
    locationId: String,
    campaigns: List<Campaign>,
    chosenCampaignId: String,
    currency: String,
    collect: Collect,
    onChooseCampaign: (String) -> Unit,
    onTake: (Long) -> Unit,
    onSubmitDetails: (String, String) -> Unit,
    onCancelCollect: () -> Unit,
    onResetCollect: () -> Unit,
    onTransport: (ReaderTransport) -> Unit,
    onDiscover: () -> Unit,
    onStopDiscovery: () -> Unit,
    onConnect: (String) -> Unit,
    onDisconnectReader: () -> Unit,
    onUnpair: () -> Unit,
) {
    var confirming by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .navigationBarsPadding()
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 24.dp, vertical = 28.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // COLLECTING IS THE TOP OF THE SCREEN. It is what the volunteer touches all evening;
        // the reader and the server details are setup they touch once.
        CollectScreen(
            campaigns = campaigns,
            chosenCampaignId = chosenCampaignId,
            currency = currency,
            state = collect,
            readerReady = reader.conn == ReaderConn.Connected,
            onChooseCampaign = onChooseCampaign,
            onTake = onTake,
            onSubmitDetails = onSubmitDetails,
            onCancel = onCancelCollect,
            onReset = onResetCollect,
        )

        HorizontalDivider()

        ReaderScreen(
            state = reader,
            transport = transport,
            locationId = locationId,
            onTransport = onTransport,
            onDiscover = onDiscover,
            onStopDiscovery = onStopDiscovery,
            onConnect = onConnect,
            onDisconnect = onDisconnectReader,
        )

        // A FIXED spacer, not Modifier.weight(1f). This Column scrolls now that it hosts the
        // reader section, and `weight` inside a scrollable Column is an error — weight divides
        // bounded space and a scrolling column is measured unbounded. Compose throws at RUNTIME
        // for that, which no amount of CI compiling would have caught.
        Spacer(Modifier.height(24.dp))

        Card(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text("Connected to", style = MaterialTheme.typography.labelMedium)
                // The address only. The device TOKEN is never rendered — it is the credential that
                // can create charges against the masjid's Stripe account, and a screen someone can
                // photograph over your shoulder is no place for it.
                Text(pairing.serverUrl, style = MaterialTheme.typography.bodyMedium)
            }
        }

        TextButton(onClick = { confirming = true }, modifier = Modifier.fillMaxWidth()) {
            Text("Disconnect from this masjid")
        }
    }

    if (confirming) {
        AlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text("Disconnect this phone?") },
            // Says what is actually lost, and that recovery needs someone else. A volunteer who
            // taps this at an event cannot fix it alone — they need an admin to issue a new code.
            text = {
                Text(
                    "This phone will stop being able to take donations. To use it again you’ll need " +
                        "a new 6-digit pairing code from the masjid’s admin panel.",
                )
            },
            confirmButton = {
                // Says what it does. A bare "Disconnect" next to "Cancel" is easy to hit meaning the
                // other one, and this is the button a volunteer cannot undo on their own.
                TextButton(onClick = {
                    confirming = false
                    onUnpair()
                }) { Text("Yes, disconnect this phone") }
            },
            dismissButton = {
                TextButton(onClick = { confirming = false }) { Text("Cancel") }
            },
        )
    }
}
