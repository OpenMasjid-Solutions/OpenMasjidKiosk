// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/** A server address that arrived by link and is waiting for a person to say yes to it. In memory only. */
object PairLink {
    val offered = MutableStateFlow<String?>(null)

    // Only what a server's address looks like: https, a plain host, perhaps a port and a path. No name or
    // password before the host, no "?" or "#", and no letters from another alphabet that look like ours.
    private val ADDRESS = Regex("""https://(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:]+])(?::\d{1,5})?(?:/[A-Za-z0-9_-][A-Za-z0-9._-]*)*""")

    /** The address in `openmasjidkiosk://pair?server=https://…`, or null for anything else at all. */
    fun addressIn(link: Uri?): String? {
        if (link == null || !link.isHierarchical || link.scheme != "openmasjidkiosk" || link.host != "pair") return null
        val address = link.getQueryParameter("server")?.trimEnd('/') ?: return null
        return address.takeIf { it.length <= 200 && ADDRESS.matches(it) }
    }
}

/**
 * Opened by "Open and pair" on the server's setup page (/new). ANY web page can open it, so all it can do
 * is offer an address to a tablet that has no server yet: a person confirms it there and types the 6-digit
 * code, as ever. Nothing is contacted from here.
 *
 * Its own activity, and not a link into [MainActivity], because opening that closes the kiosk already
 * running ([MainActivity.closeOtherTasks]) — so a link could have interrupted a donor. On a paired tablet
 * this says so and goes away.
 */
class PairLinkActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val address = PairLink.addressIn(intent?.data)
        lifecycleScope.launch {
            val paired = (application as KioskApp).repository.pairing.first() != null
            when {
                paired -> say(R.string.pair_link_paired)
                address == null -> say(R.string.pair_link_bad)
                else -> {
                    PairLink.offered.value = address
                    startActivity(
                        Intent(this@PairLinkActivity, MainActivity::class.java).addFlags(
                            Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP,
                        ),
                    )
                }
            }
            finish()
        }
    }

    private fun say(text: Int) = Toast.makeText(applicationContext, text, Toast.LENGTH_LONG).show()
}
