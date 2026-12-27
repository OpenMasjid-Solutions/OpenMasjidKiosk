// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openmasjidos.kiosk.local.Campaign
import org.openmasjidos.kiosk.local.CampaignJson
import org.openmasjidos.kiosk.local.KioskConfig
import org.openmasjidos.kiosk.local.isDonorEmail
import org.openmasjidos.kiosk.ui.KioskRoot
import org.openmasjidos.kiosk.ui.theme.SakinaTheme
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * A gift at or above a campaign's amount can't reach the card without a name and email.
 *
 * NO PAYMENT CAN HAPPEN: the kiosk is unpaired, or paired to a closed port on this machine, with no
 * Stripe key or reader. "Went ahead" below means the flow left the details step, and then failed.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w1280dp-h800dp")
class DonorInfoThresholdTest {
    @get:Rule val compose = createComposeRule()

    private lateinit var vm: KioskViewModel
    private val scope = CoroutineScope(Dispatchers.Main.immediate)
    private val giving get() = settle().let { vm.ui.value.giving }

    private fun start(config: KioskConfig) {
        onStore { saveConfig(config) }
        vm = KioskViewModel(testApp())
        scope.launch { vm.ui.collect {} }
        waitUntil("the config to load") { vm.ui.value.config == config }
    }

    /** See KioskViewModelOverlayTest.tearDown: the DataStore outlives each test. */
    @After fun tearDown() {
        if (::vm.isInitialized) vm.viewModelScope.cancel()
        onStore { clear() }
        scope.cancel()
    }

    /** Choose [amount] on a fresh screen and return the step it led to. */
    private fun choose(amount: Long): GivingStep {
        vm.cancelGiving()
        passTime(500) // the half second in which a tap after a reset is ignored
        vm.chooseAmount(amount)
        return giving.step
    }

    /** Past every question and on to the card, where an unpaired kiosk soon fails. */
    private fun assertWentAhead(step: GivingStep) =
        assertTrue("stopped at $step", step == GivingStep.Card || step == GivingStep.Error)

    @Test fun `the rule is at or above, and off at zero`() {
        val c = Campaign(id = "c", title = "", donorInfoThresholdMinor = 25_000)
        assertFalse(c.requiresDonorInfo(24_999))
        assertTrue(c.requiresDonorInfo(25_000))
        assertTrue(c.requiresDonorInfo(25_001))
        assertFalse(c.copy(donorInfoThresholdMinor = 0).requiresDonorInfo(Long.MAX_VALUE))
    }

    @Test fun `it survives being saved on the tablet, and an older server means off`() {
        val saved = CampaignJson.parseString(CampaignJson.toJsonString(CONFIG.campaigns))
        assertEquals(CONFIG.campaigns, saved)
        assertEquals(0L, CampaignJson.parseString("""[{"id":"c","title":"Old"}]""").single().donorInfoThresholdMinor)
    }

    @Test fun `an email passes here exactly when the server would take it`() {
        for (ok in listOf("a@b.co", " a@b.co ", "a.b+c@mail.example.org")) assertTrue(ok, isDonorEmail(ok))
        for (bad in listOf("", "a", "a@", "a@b", "a@b.", "@b.co", "a b@c.co", "a@b@c.co", "a".repeat(200) + "@b.co")) {
            assertFalse(bad, isDonorEmail(bad))
        }
    }

    @Test fun `with name and email off, only a large enough gift asks`() {
        start(CONFIG)
        assertWentAhead(choose(24_999))
        assertEquals(GivingStep.Details, choose(25_000))
        assertEquals(GivingStep.Details, choose(25_001))
    }

    @Test fun `switched off, no gift asks`() {
        start(CONFIG.copy(campaigns = listOf(CONFIG.campaigns[0].copy(donorInfoThresholdMinor = 0))))
        assertWentAhead(choose(1_000_000))
    }

    @Test fun `another campaign's amount does not count`() {
        start(CONFIG.copy(campaigns = CONFIG.campaigns + Campaign(id = "other", title = "Other")))
        vm.selectCampaign("other")
        settle()
        assertEquals("other", vm.ui.value.selectedCampaignId)
        vm.chooseAmount(1_000_000)
        assertWentAhead(giving.step)
    }

    private val shown get() = settle().let { vm.ui.value.activeCampaign!! }

    /** The admin hides the appeal, and this kiosk hears about it. */
    private fun lose(id: String, from: KioskConfig) {
        val next = from.copy(version = 2, campaigns = from.campaigns.filter { it.id != id })
        onStore { saveConfig(next) }
        waitUntil("the new config") { vm.ui.value.config == next }
    }

    @Test fun `an appeal that goes away mid-gift stays the donor's until they are done`() {
        val two = CONFIG.copy(namePolicy = "required", campaigns = CONFIG.campaigns + Campaign(id = "other", title = "Other", forceCoverFees = true))
        start(two)
        vm.selectCampaign("other")
        vm.chooseAmount(5_000)
        assertEquals(GivingStep.Details, giving.step)
        lose("other", two)
        assertEquals("other", shown.id)
        // And the rules that follow are that appeal's, not the main one's.
        vm.setCoverFees(false)
        assertTrue(giving.coverFees)
        vm.setDonorName("Aisha")
        vm.submitDetails()
        assertWentAhead(giving.step)
        assertEquals("other", shown.id)
        vm.cancelGiving()
        assertEquals("the next donor gets what is there", "c", shown.id)
    }

    @Test fun `with nobody giving, a hidden appeal goes at once`() {
        val two = CONFIG.copy(campaigns = CONFIG.campaigns + Campaign(id = "other", title = "Other"))
        start(two)
        vm.selectCampaign("other")
        assertEquals("other", shown.id)
        lose("other", two)
        assertEquals("c", shown.id)
    }

    @Test fun `switching to the appeals from OpenMasjid Donations mid-gift waits for the donor`() {
        start(CONFIG.copy(namePolicy = "required"))
        vm.chooseAmount(5_000)
        assertEquals(GivingStep.Details, giving.step)
        val theirs = CONFIG.copy(version = 2, mainCampaignId = "don_1", campaigns = listOf(Campaign(id = "don_1", title = "Theirs", isMain = true)))
        onStore { saveConfig(theirs) }
        waitUntil("the new config") { vm.ui.value.config == theirs }
        assertEquals("c", shown.id)
        vm.cancelGiving()
        assertEquals("don_1", shown.id)
    }

    @Test fun `giving by card after the large-gift suggestion still asks`() {
        start(CONFIG.copy(largeAmountThresholdMinor = 20_000, largeAmountNote = "Try a bank transfer"))
        assertEquals(GivingStep.LargeAmount, choose(25_000))
        vm.proceedDespiteLargeAmount()
        assertEquals(GivingStep.Details, giving.step)
        assertEquals(GivingStep.LargeAmount, choose(20_000))
        vm.proceedDespiteLargeAmount()
        assertWentAhead(giving.step)
    }

    @Test fun `Continue needs a name and a valid email, whatever the kiosk-wide setting`() {
        for (policy in listOf("off", "optional", "required")) {
            start(CONFIG.copy(namePolicy = policy, emailPolicy = policy))
            assertEquals(GivingStep.Details, choose(25_000))
            fun refused(name: String, email: String) {
                vm.setDonorName(name)
                vm.setDonorEmail(email)
                vm.submitDetails()
                assertEquals("$policy: \"$name\" \"$email\"", GivingStep.Details, giving.step)
                assertTrue(giving.error!!.isNotBlank())
            }
            refused("", "")
            refused("  ", "a@b.co")
            refused("Aisha", "")
            refused("Aisha", "a@b.")
            vm.setDonorEmail("a@b.co")
            vm.submitDetails()
            assertWentAhead(giving.step)
            vm.viewModelScope.cancel()
        }
    }

    @Test fun `below the amount optional details can still be skipped`() {
        start(CONFIG.copy(namePolicy = "optional", emailPolicy = "optional"))
        assertEquals(GivingStep.Details, choose(24_999))
        vm.submitDetails()
        assertWentAhead(giving.step)
    }

    @Test fun `the screen says why, marks both required and holds the donor there`() {
        start(CONFIG)
        onStore { savePairing(CLOSED_PORT, "token", "device", "00") }
        waitUntil("the pairing") { vm.ui.value.phase == Phase.Paired }
        compose.setContent { SakinaTheme(darkTheme = true) { KioskRoot(vm, true, {}, {}, {}, {}, {}, {}, {}) } }
        compose.onNodeWithText("$250").performClick()
        compose.onNodeWithText("For gifts of $250 or more, the masjid needs your name and email", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Name (required)").assertIsDisplayed()
        compose.onNodeWithText("Email (required)").assertIsDisplayed()
        compose.onNodeWithText("Continue").performScrollTo().performClick()
        compose.onNodeWithText("Please enter your name.").assertExists()
    }

    @Test fun `below the amount the screen reads as it always has`() {
        start(CONFIG.copy(namePolicy = "optional", emailPolicy = "optional"))
        onStore { savePairing(CLOSED_PORT, "token", "device", "00") }
        waitUntil("the pairing") { vm.ui.value.phase == Phase.Paired }
        compose.setContent { SakinaTheme(darkTheme = true) { KioskRoot(vm, true, {}, {}, {}, {}, {}, {}, {}) } }
        compose.onNodeWithText("$50").performClick()
        compose.onNodeWithText("Name (optional)").assertIsDisplayed()
        compose.onNodeWithText("For gifts of", substring = true).assertDoesNotExist()
    }

    private companion object {
        val CONFIG = TEST_CONFIG.copy(
            namePolicy = "off",
            emailPolicy = "off",
            campaigns = listOf(
                Campaign(id = "c", title = "Appeal", presetsMinor = listOf(5_000L, 25_000L), isMain = true, donorInfoThresholdMinor = 25_000),
            ),
        )
    }
}
