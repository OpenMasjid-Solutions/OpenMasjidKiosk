// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusManager
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.InputModeManager
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isFocused
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.pressKey
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openmasjidos.kiosk.GivingState
import org.openmasjidos.kiosk.Overlay
import org.openmasjidos.kiosk.PinState
import org.openmasjidos.kiosk.local.Campaign
import org.openmasjidos.kiosk.local.Diagnostics
import org.openmasjidos.kiosk.readers.ReaderUiState
import org.openmasjidos.kiosk.ui.theme.SakinaTheme
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Nothing behind the PIN pad, the maintenance screen or the card form can be reached — by a finger, a
 * screen reader or a keyboard. A real kiosk started a payment from a tap beside the PIN keypad,
 * because the amount tiles were still live underneath it.
 *
 * The real screens are used; only the callbacks are recorders, so no payment can start.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w1280dp-h800dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE) // the default fakes layer matrices, so a rotated screen gets no taps
class PairedSurfaceTest {
    @get:Rule val compose = createComposeRule()

    private val chosen = mutableListOf<Long>()
    private var pinCancels = 0
    private var starts = 0
    private var canRemoveFullLock = true
    private var fullLockRemovals = 0
    private var pinActivity = 0
    private var pinSubmitted: String? = null
    private lateinit var focus: FocusManager
    private lateinit var inputMode: InputModeManager

    private fun show(overlay: Overlay, cardEntry: Boolean = false, degrees: Int = 0) {
        val style = SceneStyle(
            bright = false, accent = Color.Cyan, onAccent = Color.Black, accentInk = Color.Cyan,
            onScene = Color.White, onSceneMuted = Color.White, danger = Color.Red, success = Color.Green,
            tile = Color.DarkGray, tileInk = Color.White, tileAccentInk = Color.Cyan, card = Color.DarkGray,
        )
        compose.setContent {
            SakinaTheme(darkTheme = true) {
                focus = LocalFocusManager.current
                inputMode = LocalInputModeManager.current
                RotatedRoot(degrees) {
                    Box(Modifier.fillMaxSize()) {
                        PairedSurface(
                            overlay = overlay,
                            cardEntry = if (cardEntry) ({ Box(Modifier.fillMaxSize().testTag(CARD_FORM)) }) else null,
                            pin = { PinPad(PinState(), false, { pinSubmitted = it }, { pinCancels++ }, { pinActivity++ }) },
                            maintenance = { Maintenance() },
                            setup = { SetupScreen(isDeviceOwner = false, noPinSet = false, onLeaveLockdown = {}, onOpenIntent = {}, onStart = { starts++ }) },
                            giving = {
                                GivingScreen(
                                    giving = GivingState(),
                                    campaign = Campaign(id = "c", title = "Appeal", presetsMinor = PRESETS),
                                    config = null,
                                    style = style,
                                    readerConnected = true,
                                    readerPrompt = null,
                                    onSetMonthly = {},
                                    onSetCoverFees = {},
                                    onChooseAmount = { chosen += it },
                                    onAmountPad = {},
                                    onDonorName = {},
                                    onDonorEmail = {},
                                    onSubmitDetails = {},
                                    onProceedLarge = {},
                                    onRetry = {},
                                    onEnterManually = {},
                                    onCancel = {},
                                )
                            },
                        )
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    @Composable
    private fun Maintenance() = MaintenanceScreen(
        diagnostics = Diagnostics(), reader = ReaderUiState(), locationId = "",
        exitAllowed = true, isDeviceOwner = true, canRemoveFullLock = canRemoveFullLock, updating = false, onScanReaders = {},
        onStopReaderScan = {}, onConnectReader = {}, onDisconnectReader = {}, onInstallReaderUpdate = {},
        onDismissReaderError = {}, onReaderPermissionDenied = {}, onUpdateApp = {},
        onOpenSettings = {}, onLeaveLockdown = {}, onOpenIntent = {}, onReturn = {}, onRePair = {}, onExit = {},
        onRemoveFullLock = { fullLockRemovals++ },
    )

    /** Tap a grid over the screen, at the given fractions of its width. */
    private fun tapGrid(xs: List<Float>) {
        for (x in xs) for (y in 1..11) {
            compose.onRoot().performTouchInput { click(Offset(width * x, height * y / 12f)) }
        }
        compose.waitForIdle()
    }

    /** Move with the real Tab and D-pad keys, pressing Enter and Space at every stop. */
    @OptIn(ExperimentalComposeUiApi::class, ExperimentalTestApi::class)
    private fun pressEverythingFocusable() {
        compose.runOnIdle { inputMode.requestInputMode(InputMode.Keyboard) }
        for (move in listOf(Key.Tab, Key.DirectionDown, Key.DirectionRight, Key.DirectionUp, Key.DirectionLeft)) {
            repeat(16) {
                if (compose.onAllNodes(isFocused()).fetchSemanticsNodes().isEmpty()) {
                    compose.runOnIdle { focus.moveFocus(FocusDirection.Next) }
                }
                if (compose.onAllNodes(isFocused()).fetchSemanticsNodes().isNotEmpty()) {
                    compose.onNode(isFocused()).performKeyInput {
                        pressKey(Key.Enter)
                        pressKey(Key.Spacebar)
                        pressKey(move)
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun assertTilesUnreachable() {
        for (label in LABELS) {
            assertEquals("$label is still in the accessibility tree", 0, compose.onAllNodesWithText(label).fetchSemanticsNodes().size)
        }
    }

    @Test fun `control - with no overlay a tile is chosen once per tap`() {
        show(Overlay.None)
        compose.onNodeWithText("$50").performClick()
        assertEquals(listOf(5_000L), chosen)
    }

    @Test fun `control - with no overlay a rotated kiosk still takes taps`() {
        show(Overlay.None, degrees = 90)
        compose.onNodeWithText("$50").performClick()
        assertEquals(listOf(5_000L), chosen)
    }

    @Test fun `control - with no overlay a keyboard can choose a tile`() {
        show(Overlay.None)
        pressEverythingFocusable()
        assert(chosen.isNotEmpty()) { "the keyboard walk reached no tile, so the PIN test would prove nothing" }
    }

    @Test fun `control - the PIN pad's own keys still work`() {
        show(Overlay.Pin)
        compose.onNodeWithText("Cancel").assertIsDisplayed().performClick()
        assertEquals(1, pinCancels)
    }

    @Test fun `every PIN key is typed, submitted and counted as activity`() {
        show(Overlay.Pin)
        for (key in listOf("2", "4", "9", "Delete", "6", "8", "Unlock")) compose.onNodeWithText(key).performClick()
        assertEquals("2468", pinSubmitted)
        assertEquals("every key must restart the inactivity timer", 7, pinActivity)
    }

    @Test fun `a late card form never covers the PIN screen, maintenance or setup`() {
        var overlay by mutableStateOf(Overlay.Pin)
        compose.setContent {
            PairedSurface(
                overlay = overlay,
                cardEntry = { Box(Modifier.fillMaxSize().testTag(CARD_FORM)) },
                pin = { Text("pin") },
                maintenance = { Text("maintenance") },
                setup = { Text("setup") },
                giving = { Text("giving") },
            )
        }
        for ((shown, text) in listOf(Overlay.Pin to "pin", Overlay.Maintenance to "maintenance", Overlay.Setup to "setup")) {
            overlay = shown
            compose.waitForIdle()
            compose.onNodeWithText(text).assertExists()
            compose.onNodeWithTag(CARD_FORM).assertDoesNotExist()
        }
    }

    @Test fun `control - the card form shows when nothing is over it`() {
        show(Overlay.None, cardEntry = true)
        compose.onNodeWithTag(CARD_FORM).assertExists()
    }

    @Test fun `no tap on the PIN screen reaches an amount`() {
        show(Overlay.Pin)
        tapGrid((1..15).map { it / 16f })
        assertEquals(emptyList<Long>(), chosen)
    }

    @Test fun `no tap on the PIN screen reaches an amount when the kiosk is rotated`() {
        show(Overlay.Pin, degrees = 90)
        tapGrid((1..15).map { it / 16f })
        assertEquals(emptyList<Long>(), chosen)
    }

    @Test fun `no tap beside the maintenance column reaches an amount`() {
        show(Overlay.Maintenance)
        tapGrid(listOf(0.05f, 0.12f, 0.2f, 0.8f, 0.88f, 0.95f))
        assertEquals(emptyList<Long>(), chosen)
    }

    @Test fun `no keyboard focus on the PIN screen reaches an amount`() {
        show(Overlay.Pin)
        pressEverythingFocusable()
        assertEquals(emptyList<Long>(), chosen)
    }

    @Test fun `a screen reader finds no amount behind the PIN screen`() {
        show(Overlay.Pin)
        assertTilesUnreachable()
    }

    @Test fun `a screen reader finds no amount behind the maintenance screen`() {
        show(Overlay.Maintenance)
        assertTilesUnreachable()
    }

    @Test fun `setup is shown alone, with no amount reachable behind it`() {
        show(Overlay.Setup)
        assertTilesUnreachable()
        tapGrid(listOf(0.05f, 0.12f, 0.2f, 0.8f, 0.88f, 0.95f))
        assertEquals(emptyList<Long>(), chosen)
        compose.onNodeWithText("Start the kiosk").performScrollTo().performClick()
        assertEquals(1, starts)
    }

    @Test fun `removing the full lock takes a second, separate tap`() {
        show(Overlay.Maintenance)
        compose.onNodeWithText("Advanced").performClick()
        compose.onNode(hasText("Remove full lock") and hasClickAction()).performScrollTo().performClick()
        assertEquals(0, fullLockRemovals)
        compose.onNodeWithText("Yes, remove it").performScrollTo().performClick()
        assertEquals(1, fullLockRemovals)
    }

    @Test fun `the full lock can't be removed when the lock rule says no`() {
        canRemoveFullLock = false
        show(Overlay.Maintenance)
        compose.onNodeWithText("Advanced").performClick()
        compose.onNode(hasText("Remove full lock") and hasClickAction()).assertDoesNotExist()
        compose.onNodeWithText("Exit kiosk").assertExists()
    }

    @Test fun `a screen reader finds no amount behind the card form`() {
        show(Overlay.None, cardEntry = true)
        assertTilesUnreachable()
    }

    private companion object {
        const val CARD_FORM = "card form"
        val PRESETS = listOf(500L, 1_000L, 2_000L, 5_000L, 10_000L, 25_000L)
        val LABELS = listOf("$5", "$10", "$20", "$50", "$100", "$250")
    }
}
