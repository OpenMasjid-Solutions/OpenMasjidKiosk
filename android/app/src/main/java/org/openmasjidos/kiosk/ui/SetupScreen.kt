// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk.ui

import android.content.Intent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import org.openmasjidos.kiosk.R
import org.openmasjidos.kiosk.ui.theme.InkDark
import org.openmasjidos.kiosk.ui.theme.InkMutedDark
import org.openmasjidos.kiosk.ui.theme.WarningDark

/**
 * "Finish setting up", shown once straight after pairing: the same checklist as maintenance, in front of
 * the volunteer while they still have the tablet in their hands. The kiosk is not locked yet, and
 * nothing here is compulsory.
 */
@Composable
fun SetupScreen(
    isDeviceOwner: Boolean,
    noPinSet: Boolean,
    onLeaveLockdown: () -> Unit,
    onOpenIntent: (Intent) -> Unit,
    onStart: () -> Unit,
) {
    SceneSurface(contentAlignment = Alignment.TopCenter) {
        Column(
            modifier = Modifier
                .verticalScroll(rememberScrollState())
                .widthIn(max = 560.dp)
                .fillMaxWidth()
                .padding(horizontal = 24.dp, vertical = 40.dp),
        ) {
            Text(
                text = stringResource(R.string.setup_title),
                style = MaterialTheme.typography.displayMedium,
                color = InkDark,
            )
            Spacer(Modifier.height(10.dp))
            Text(
                text = stringResource(R.string.setup_subtitle),
                style = MaterialTheme.typography.bodyLarge,
                color = InkMutedDark,
            )
            Spacer(Modifier.height(24.dp))
            SectionCard(title = stringResource(R.string.maintenance_permissions_title)) {
                PermissionChecklist(
                    isDeviceOwner = isDeviceOwner,
                    onLeaveLockdown = onLeaveLockdown,
                    onOpenIntent = onOpenIntent,
                )
            }
            if (noPinSet) {
                Spacer(Modifier.height(16.dp))
                Banner(text = stringResource(R.string.setup_no_pin), tone = WarningDark)
            }
            Spacer(Modifier.height(28.dp))
            Button(
                onClick = onStart,
                shape = RoundedCornerShape(14.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = MaterialTheme.colorScheme.primary,
                    contentColor = MaterialTheme.colorScheme.onPrimary,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(64.dp),
            ) {
                Text(stringResource(R.string.setup_start), style = MaterialTheme.typography.titleLarge)
            }
        }
    }
}
