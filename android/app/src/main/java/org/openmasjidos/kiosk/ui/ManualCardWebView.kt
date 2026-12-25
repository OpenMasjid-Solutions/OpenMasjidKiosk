// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk.ui

import android.annotation.SuppressLint
import android.net.Uri
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import org.openmasjidos.kiosk.ManualResult
import org.openmasjidos.kiosk.ui.theme.CardEntryBackdrop

/** The only hosts the card form's MAIN frame may sit on: our own locally-served page, and Stripe.
 *  Everything else — a link, a redirect, anything at all — is refused rather than followed. */
private fun isAllowedMainFrame(url: Uri): Boolean {
    if (!"https".equals(url.scheme, ignoreCase = true)) return false
    val host = url.host?.lowercase() ?: return false
    return host == "appassets.androidplatform.net" ||
        host == "stripe.com" ||
        host.endsWith(".stripe.com") ||
        host.endsWith(".stripe.network")
}

/**
 * Keyed / typed card entry via Stripe.js Card Element (card fields only — NOT the Payment Element,
 * which surfaces Link / bank debits) in an in-app WebView. The page is served LOCALLY over
 * https://appassets.androidplatform.net by
 * [WebViewAssetLoader], so it runs inside our own (Lock-Task allow-listed) activity and never launches
 * an external browser — card authentication (3-D Secure) renders in an iframe on the page. That's why
 * this works on a device-owner kiosk where Stripe's PaymentSheet (which opens a Chrome Custom Tab for
 * 3DS/Link) silently could not. The PAN is entered into Stripe's iframe + tokenised on-device; our
 * code never sees it, and the VM still verifies the PaymentIntent server-side before recording.
 *
 * [accentHex] and [onAccentHex] travel TOGETHER: the fill of the page's Pay button and the ink that
 * reads on it, both "#rrggbb", both worked out by the caller with the giving screen's own rules. The
 * page applies neither unless it gets both (spec §3: set the ink in the same breath as the fill).
 */
@SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
@Composable
fun ManualCardWebView(
    clientSecret: String,
    publishableKey: String,
    accentHex: String,
    onAccentHex: String,
    payLabel: String,
    amountLabel: String,
    onResult: (ManualResult, String?) -> Unit,
    /** The donor touched the form, or something on it changed. */
    onActivity: () -> Unit,
    /** Pay was pressed (true), or Stripe turned the card down and the donor may try again (false). */
    onConfirming: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val loader = remember {
        WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(context))
            .build()
    }
    AndroidView(
        modifier = modifier.fillMaxSize(),
        factory = { ctx ->
            WebView(ctx).apply {
                // Opaque dark backdrop (matches kioskpay.html's --color-backdrop; change the two
                // together) so the giving screen never shows through and there's no white flash
                // before the page paints.
                setBackgroundColor(CardEntryBackdrop.toArgb())
                settings.javaScriptEnabled = true
                settings.domStorageEnabled = true
                // Watched, never consumed: false hands every touch on to the page.
                setOnTouchListener { _, _ -> onActivity(); false }
                webViewClient = object : WebViewClientCompat() {
                    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                        loader.shouldInterceptRequest(request.url)

                    /**
                     * Keep this WebView a card form, never a browser.
                     *
                     * It is full-screen, donor-facing and inside a locked kiosk, so a top-level
                     * navigation to anywhere else would hand a passer-by the web. kioskpay.html
                     * never makes one today — this is what stops a future edit, a Stripe.js change
                     * or a compromised js.stripe.com from turning it into an escape route.
                     *
                     * SUB-FRAMES ARE DELIBERATELY NOT RESTRICTED. 3-D Secure legitimately loads the
                     * donor's own bank in an iframe, and those hosts are unknowable in advance —
                     * filtering them would break real payments for exactly the cards that need
                     * authenticating. Only the MAIN frame is pinned to our page and Stripe.
                     */
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                        if (!request.isForMainFrame) return false // 3DS iframes etc. — let them load
                        return !isAllowedMainFrame(request.url)
                    }
                }
                addJavascriptInterface(
                    object {
                        // Called by kioskpay.html on a JS thread → marshal to the UI thread via post{}.
                        @JavascriptInterface
                        fun onResult(status: String, detail: String) {
                            post {
                                when (status) {
                                    "completed" -> onResult(ManualResult.Completed, detail)
                                    "failed" -> onResult(ManualResult.Failed, detail)
                                    else -> onResult(ManualResult.Canceled, null)
                                }
                            }
                        }

                        @JavascriptInterface
                        fun onActivity() { post { onActivity() } }

                        @JavascriptInterface
                        fun onConfirming(confirming: Boolean) { post { onConfirming(confirming) } }
                    },
                    "KioskPay",
                )
                val frag = "#cs=" + Uri.encode(clientSecret) +
                    "&pk=" + Uri.encode(publishableKey) +
                    "&ac=" + Uri.encode(accentHex) +
                    "&on=" + Uri.encode(onAccentHex) +
                    "&pay=" + Uri.encode(payLabel) +
                    "&amt=" + Uri.encode(amountLabel)
                loadUrl("https://appassets.androidplatform.net/assets/kioskpay.html$frag")
            }
        },
    )
}
