// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** An update is a large file on ordinary Wi-Fi: it must not be cut off while it is still arriving. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class UpdateDownloadTest {
    private val server = FakeServer()

    @After fun tearDown() {
        onStore { clear() }
        server.close()
    }

    @Test fun `a download slower than an ordinary call still finishes`() {
        val repo = testApp().repository
        val file: File? = runBlocking {
            CoroutineScope(Dispatchers.IO).async {
                repo.pair(server.url, "123456", "Foyer")
                repo.downloadUpdateApk() // FakeServer spreads it over 13 s; an ordinary call gets 12
            }.await()
        }
        assertEquals(FakeServer.APK_BYTES.toLong(), file?.length())
    }
}
