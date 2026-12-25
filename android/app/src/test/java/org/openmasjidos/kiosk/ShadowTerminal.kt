// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import android.content.Context
import com.stripe.stripeterminal.Terminal
import com.stripe.stripeterminal.external.callable.ConnectionTokenProvider
import com.stripe.stripeterminal.external.callable.OfflineListener
import com.stripe.stripeterminal.external.callable.TerminalListener
import com.stripe.stripeterminal.log.LogLevel
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements

/**
 * `Terminal.init` does nothing in every test here (see robolectric.properties), so the SDK stays
 * uninitialized and no payment can start. Really starting it also left its trace-file writer running
 * after the test, and when that failed to rename its file the error was blamed on whichever test came next.
 */
@Implements(Terminal.Companion::class)
class ShadowTerminal {
    @Implementation
    @Suppress("unused", "UNUSED_PARAMETER")
    fun init(
        context: Context,
        logLevel: LogLevel,
        tokenProvider: ConnectionTokenProvider,
        listener: TerminalListener,
        offlineListener: OfflineListener?,
    ) = Unit

    @Implementation
    @Suppress("unused")
    fun isInitialized() = saysStarted

    companion object {
        /** Claim the SDK has started, though there is none behind it: any use of it throws. */
        @JvmStatic var saysStarted = false
    }
}
