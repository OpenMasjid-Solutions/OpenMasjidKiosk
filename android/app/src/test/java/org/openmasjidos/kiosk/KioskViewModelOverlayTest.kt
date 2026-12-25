// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import android.os.Looper
import android.util.Base64
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.lifecycle.viewModelScope
import androidx.work.Configuration
import androidx.work.WorkManager
import java.io.File
import java.security.KeyStore
import java.time.Duration
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import kotlin.concurrent.thread
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import org.bouncycastle.crypto.generators.SCrypt
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openmasjidos.kiosk.local.Campaign
import org.openmasjidos.kiosk.local.DeviceStore
import org.openmasjidos.kiosk.local.KioskConfig
import org.openmasjidos.kiosk.readers.PaymentController
import org.openmasjidos.kiosk.ui.KioskRoot
import org.openmasjidos.kiosk.ui.theme.SakinaTheme
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * The second layer: even if a tap gets through to the ViewModel, no payment starts while the PIN pad or
 * maintenance is open, in the instant after either closes, or during a re-pair lockout.
 *
 * NO PAYMENT CAN HAPPEN HERE: the kiosk is either unpaired ("Not paired" before any network) or paired
 * to a closed port on this machine, and there is no Stripe key or reader anywhere.
 *
 * Time is Robolectric's: SystemClock and every coroutine delay move only when [passTime] moves them.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w1280dp-h800dp")
class KioskViewModelOverlayTest {
    @get:Rule val compose = createComposeRule()

    private lateinit var vm: KioskViewModel
    private lateinit var store: DeviceStore
    private val scope = CoroutineScope(Dispatchers.Main.immediate)

    private val overlay get() = settle().let { vm.ui.value.overlay }
    private val giving get() = settle().let { vm.ui.value.giving }

    @Before fun setUp() = start(CONFIG)

    private fun start(config: KioskConfig) {
        if (::vm.isInitialized) vm.viewModelScope.cancel()
        val app = RuntimeEnvironment.getApplication() as KioskApp
        store = app.repository.store
        onStore { saveConfig(config) }
        vm = KioskViewModel(app)
        scope.launch { vm.ui.collect {} }
        waitUntil("the config to load") { vm.ui.value.config == config }
    }

    /**
     * The DataStore outlives each test (one per process) and runs writes one at a time, finishing each
     * on its caller's thread. A write still waiting for the main thread when a test ends would block
     * every later one for good, so stop the ViewModel and drain the store while the looper still turns.
     */
    @After fun tearDown() {
        vm.viewModelScope.cancel()
        onStore { clear() }
        scope.cancel()
    }

    /** Run [work] off the main thread while the main looper keeps turning. Never runBlocking here. */
    private fun onStore(work: suspend DeviceStore.() -> Unit) {
        val job = CoroutineScope(Dispatchers.IO).async { store.work() }
        waitUntil("the store") { job.isCompleted }
        job.getCompletionExceptionOrNull()?.let { throw it }
    }

    private fun settle() = shadowOf(Looper.getMainLooper()).idle()

    private fun waitUntil(what: String, done: () -> Boolean) {
        val deadline = System.nanoTime() + 10_000_000_000L
        while (true) {
            settle()
            if (done()) return
            check(System.nanoTime() < deadline) { "timed out waiting for $what" }
            Thread.sleep(10)
        }
    }

    /** Give background work a moment to (wrongly) land. */
    private fun settleAWhile() = repeat(20) { settle(); Thread.sleep(10) }

    private fun passTime(ms: Long) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))

    private fun openOverlay() = repeat(10) { vm.onSecretTap() }

    private fun field(owner: Any, name: String) = owner.javaClass.getDeclaredField(name).apply { isAccessible = true }

    /** Force a private state only a server or a card reader can produce. */
    private fun poke(name: String, value: Any?) {
        val local = (field(vm, "local").get(vm) as MutableStateFlow<*>).value!!
        field(local, name).set(local, value)
        vm.onUrlChange("https://poke-${pokes++}") // any change, so the edited snapshot is published
        settle()
    }
    private var pokes = 0

    /** Submit a PIN and return the running check, so a test can wait for that exact one to finish. */
    private fun submitPin(pin: String): Job {
        val before = vm.viewModelScope.coroutineContext.job.children.toSet()
        vm.submitPin(pin)
        return (vm.viewModelScope.coroutineContext.job.children.toSet() - before).single()
    }

    /** [call], made from [from], must change nothing under every block — and must work without one. */
    private fun assertBlockedByEverything(from: GivingState, call: () -> Unit) {
        fun assertBlocked(by: String) {
            poke("giving", from)
            call()
            assertEquals("went ahead despite $by", from, giving)
            settleAWhile()
            assertEquals("went ahead despite $by", from, giving)
        }
        openOverlay()
        assertBlocked("the PIN screen")
        poke("overlay", Overlay.Maintenance)
        assertBlocked("the maintenance screen")
        vm.closeOverlay()
        assertBlocked("an overlay having only just closed")
        passTime(500)
        poke("rePair", RePairReason.CertChanged)
        assertBlocked("the re-pair lockout")

        poke("rePair", null)
        poke("giving", from)
        call()
        assertNotEquals("control: it should go ahead when nothing blocks it", from, giving)
    }

    // ---- The six ways a payment starts ----

    @Test fun `chooseAmount is blocked`() =
        assertBlockedByEverything(GivingState()) { vm.chooseAmount(5_000) }

    @Test fun `proceedDespiteLargeAmount is blocked`() =
        assertBlockedByEverything(GivingState(step = GivingStep.LargeAmount, amountMinor = 5_000)) { vm.proceedDespiteLargeAmount() }

    @Test fun `submitDetails is blocked`() =
        assertBlockedByEverything(GivingState(step = GivingStep.Details, amountMinor = 5_000)) { vm.submitDetails() }

    @Test fun `enterManually is blocked`() =
        assertBlockedByEverything(GivingState(step = GivingStep.Card, amountMinor = 5_000)) { vm.enterManually() }

    @Test fun `payTuition is blocked`() =
        assertBlockedByEverything(GivingState(step = GivingStep.TuitionInvoices, tuition = TuitionState())) { vm.payTuition() }

    @Test fun `payTuitionAmount is blocked`() =
        assertBlockedByEverything(GivingState(step = GivingStep.TuitionInvoices, tuition = TuitionState())) { vm.payTuitionAmount(5_000) }

    @Test fun `confirmTuitionFee is blocked`() {
        val gate = CompletableDeferred<Boolean>()
        openOverlay()
        field(vm, "feeGate").set(vm, gate)
        vm.confirmTuitionFee()
        assertFalse("went ahead despite the PIN screen", gate.isCompleted)
        poke("overlay", Overlay.Maintenance)
        vm.confirmTuitionFee()
        assertFalse("went ahead despite the maintenance screen", gate.isCompleted)
        vm.closeOverlay()
        vm.confirmTuitionFee()
        assertFalse("went ahead despite an overlay having only just closed", gate.isCompleted)
        passTime(500)
        poke("rePair", RePairReason.CertChanged)
        vm.confirmTuitionFee()
        assertFalse("went ahead despite the re-pair lockout", gate.isCompleted)

        poke("rePair", null)
        vm.confirmTuitionFee()
        assertTrue("control: it should go ahead when nothing blocks it", gate.isCompleted)
    }

    @Test fun `an amount is refused in the same instant the PIN screen opens`() {
        openOverlay()
        vm.chooseAmount(5_000) // no settle(): the screen has not redrawn yet
        assertEquals(Overlay.Pin, overlay)
        assertEquals(GivingStep.Amount, giving.step)
    }

    // ---- The half second after a close ----

    @Test fun `a tap right after Cancel starts nothing for half a second`() {
        openOverlay()
        vm.closeOverlay()
        vm.chooseAmount(5_000)
        assertEquals(GivingStep.Amount, giving.step)
        passTime(499)
        vm.chooseAmount(5_000)
        assertEquals(GivingStep.Amount, giving.step)
    }

    @Test fun `a tap right after the flow resets starts nothing for half a second`() {
        vm.chooseAmount(5_000)
        vm.cancelGiving()
        vm.chooseAmount(5_000)
        assertEquals(GivingStep.Amount, giving.step)
        passTime(500)
        vm.chooseAmount(5_000)
        assertEquals(GivingStep.Details, giving.step)
    }

    @Test fun `control - giving works again half a second after the overlay closes`() {
        openOverlay()
        vm.closeOverlay()
        passTime(500)
        vm.chooseAmount(5_000)
        assertEquals(GivingStep.Details, giving.step)
    }

    // ---- What opening an overlay does to a donation already under way ----

    private fun assertStopped(what: String, step: GivingStep, trigger: () -> Unit) {
        val job = Job()
        field(vm, "givingJob").set(vm, job)
        poke("giving", GivingState(step = step, amountMinor = 5_000, donorName = "A donor", busy = true))
        trigger()
        assertEquals("$what left $step running", GivingState(), giving)
        assertTrue("$what left the $step job running", job.isCancelled)
    }

    private val cancellable = GivingStep.entries - setOf(GivingStep.Processing, GivingStep.Thanks)

    @Test fun `opening the PIN screen cancels a donation still waiting for a card`() {
        for (step in cancellable) {
            assertStopped("the PIN screen", step) { openOverlay() }
            assertEquals(Overlay.Pin, overlay)
            vm.closeOverlay()
        }
    }

    @Test fun `opening the PIN screen declines a tuition fee waiting to be agreed`() {
        val gate = CompletableDeferred<Boolean>()
        field(vm, "feeGate").set(vm, gate)
        poke("giving", GivingState(step = GivingStep.TuitionFeeConfirm))
        openOverlay()
        assertTrue(gate.isCompleted)
        assertEquals(false, gate.getCompleted())
    }

    @Test fun `opening the PIN screen never touches a payment being completed`() {
        for (step in listOf(GivingStep.Processing, GivingStep.Thanks)) {
            val job = Job()
            val state = GivingState(step = step, amountMinor = 5_000, busy = true)
            field(vm, "givingJob").set(vm, job)
            poke("giving", state)
            openOverlay()
            assertEquals(state, giving)
            assertFalse(job.isCancelled)
            vm.closeOverlay()
        }
    }

    @Test fun `opening the PIN screen never aborts a card that has been read`() {
        val confirming = field(PaymentController, "confirming")
        val job = Job()
        val state = GivingState(step = GivingStep.Card, amountMinor = 5_000, busy = true)
        field(vm, "givingJob").set(vm, job)
        poke("giving", state)
        confirming.set(PaymentController, true)
        try {
            openOverlay()
            assertEquals(Overlay.Pin, overlay)
            assertEquals(state, giving)
            assertFalse(job.isCancelled)
        } finally {
            confirming.set(PaymentController, false)
        }
    }

    @Test fun `losing the pairing cancels a donation still waiting for a card`() {
        onStore { savePairing(CLOSED_PORT, "token", "device", "00") }
        // The app's own start-up provider does this on a tablet; Robolectric does not run it.
        WorkManager.initialize(RuntimeEnvironment.getApplication(), Configuration.Builder().build())
        vm.start()
        waitUntil("the pairing") { vm.ui.value.phase == Phase.Paired }
        settle()
        val job = Job()
        field(vm, "givingJob").set(vm, job)
        poke("giving", GivingState(step = GivingStep.Card, amountMinor = 5_000))
        onStore { clear() }
        waitUntil("the kiosk to be unpaired") { vm.ui.value.phase == Phase.Unpaired }
        assertEquals(GivingState(), giving)
        assertTrue(job.isCancelled)
    }

    @Test fun `a changed certificate cancels a donation still waiting for a card`() {
        withTlsServer { url ->
            onStore { savePairing(url, "token", "device", "00") } // "00" is not that server's certificate
            waitUntil("the pairing") { vm.ui.value.phase == Phase.Paired }
            val job = Job()
            field(vm, "givingJob").set(vm, job)
            poke("giving", GivingState(step = GivingStep.Card, amountMinor = 5_000))
            KioskViewModel::class.java.getDeclaredMethod("startHeartbeatLoop").apply { isAccessible = true }.invoke(vm)
            waitUntil("the lockout") { vm.ui.value.rePair == RePairReason.CertChanged }
            assertEquals(GivingState(), giving)
            assertTrue(job.isCancelled)
        }
    }

    // ---- The PIN guard: one door into maintenance, and it needs the PIN ----

    /** With no PIN on the tablet, ten taps and any PIN at all get a passer-by nowhere. */
    @Test fun `without an exit PIN maintenance does not open`() {
        start(CONFIG.copy(version = 2, pinHash = ""))
        openOverlay()
        assertEquals(Overlay.Pin, overlay)
        assertFalse(vm.ui.value.exitAllowed)
        for (guess in listOf("", "0000", PIN)) vm.submitPin(guess)
        settleAWhile()
        assertEquals(Overlay.Pin, overlay)
        assertFalse(vm.ui.value.exitAllowed)
        assertEquals("nothing to be wrong about, so no lockout builds up", 0, vm.ui.value.pin.attempts)
    }

    @Test fun `an exit PIN set while the pad is open works on it`() {
        start(CONFIG.copy(version = 2, pinHash = ""))
        openOverlay()
        onStore { saveConfig(CONFIG.copy(version = 3)) }
        waitUntil("the PIN to arrive") { vm.ui.value.config?.version == 3 }
        val check = submitPin(PIN)
        waitUntil("the PIN check") { check.isCompleted }
        assertEquals(Overlay.Maintenance, overlay)
        assertTrue(vm.ui.value.exitAllowed)
    }

    @Test fun `re-pairing needs the PIN, or the lockout that asks for it`() {
        onStore { savePairing(CLOSED_PORT, "token", "device", "00") }
        waitUntil("the pairing") { vm.ui.value.phase == Phase.Paired }
        for (open in listOf(Overlay.None, Overlay.Pin, Overlay.Maintenance)) {
            poke("overlay", open)
            vm.rePair()
            settleAWhile()
            assertEquals("unpaired from $open without a PIN", Phase.Paired, vm.ui.value.phase)
        }
        poke("rePair", RePairReason.CertChanged)
        vm.rePair()
        waitUntil("the kiosk to be unpaired") { vm.ui.value.phase == Phase.Unpaired }
    }

    // ---- The PIN check ----

    @Test fun `control - the right PIN opens maintenance`() {
        openOverlay()
        val check = submitPin(PIN)
        waitUntil("the PIN check") { check.isCompleted }
        assertEquals(Overlay.Maintenance, overlay)
        assertTrue(vm.ui.value.exitAllowed)
    }

    @Test fun `a PIN accepted after Cancel does not open maintenance`() {
        openOverlay()
        val check = submitPin(PIN)
        vm.closeOverlay()
        waitUntil("the PIN check") { check.isCompleted }
        assertEquals(Overlay.None, overlay)
        assertFalse(vm.ui.value.exitAllowed)
    }

    @Test fun `a PIN accepted after Cancel does not unlock the next PIN screen`() {
        openOverlay()
        val check = submitPin(PIN)
        vm.closeOverlay()
        openOverlay()
        waitUntil("the PIN check") { check.isCompleted }
        assertEquals(Overlay.Pin, overlay)
        assertFalse(vm.ui.value.exitAllowed)
        assertFalse("the new pad is stuck checking", vm.ui.value.pin.verifying)
    }

    @Test fun `a wrong PIN still counts when Cancel is pressed before the answer`() {
        openOverlay()
        val check = submitPin("0000")
        vm.closeOverlay()
        waitUntil("the PIN check") { check.isCompleted }
        assertEquals(1, vm.ui.value.pin.attempts)
        openOverlay()
        assertEquals(Overlay.Pin, overlay)
        assertFalse("a fresh pad opened already saying wrong PIN", vm.ui.value.pin.wrong)
    }

    // ---- An abandoned PIN screen ----

    @Test fun `the PIN screen closes itself after a minute untouched`() {
        openOverlay()
        passTime(59_999)
        assertEquals(Overlay.Pin, overlay)
        passTime(1)
        assertEquals(Overlay.None, overlay)
        vm.chooseAmount(5_000)
        assertEquals("the close must swallow the next tap too", GivingStep.Amount, giving.step)
    }

    @Test fun `each open of the PIN screen gets its own full minute`() {
        openOverlay()
        passTime(50_000)
        vm.closeOverlay()
        openOverlay()
        passTime(50_000)
        assertEquals(Overlay.Pin, overlay)
        passTime(10_000)
        assertEquals(Overlay.None, overlay)
    }

    @Test fun `the PIN timer never closes maintenance`() {
        openOverlay()
        val check = submitPin(PIN)
        waitUntil("the PIN check") { check.isCompleted }
        passTime(300_000)
        assertEquals(Overlay.Maintenance, overlay)
    }

    /** The real screen, wired to the real ViewModel: a key press restarts the minute, then it closes. */
    @Test fun `pressing a PIN key restarts the minute`() {
        onStore { savePairing(CLOSED_PORT, "token", "device", "00") }
        waitUntil("the pairing") { vm.ui.value.phase == Phase.Paired }
        compose.setContent {
            SakinaTheme(darkTheme = true) { KioskRoot(vm, true, {}, {}, {}, {}, {}, {}, {}) }
        }
        compose.onNodeWithText("$50").assertExists()
        openOverlay()
        compose.waitForIdle()
        passTime(50_000)
        compose.onNodeWithText("1").performClick()
        compose.waitForIdle()
        passTime(50_000)
        assertEquals(Overlay.Pin, overlay)
        passTime(10_000)
        assertEquals(Overlay.None, overlay)
        compose.onNodeWithText("$50").assertExists()
    }

    /** A TLS listener on this machine that only ever shakes hands, with a throwaway certificate. */
    private fun withTlsServer(block: (url: String) -> Unit) {
        val file = File.createTempFile("kiosk", ".p12").apply { delete() }
        val keytool = File(System.getProperty("java.home"), "bin/keytool").path
        val made = ProcessBuilder(
            keytool, "-genkeypair", "-keyalg", "RSA", "-storetype", "PKCS12", "-dname", "CN=test",
            "-storepass", "password", "-keystore", file.path,
        ).redirectErrorStream(true).start()
        val output = made.inputStream.bufferedReader().readText()
        check(made.waitFor() == 0) { output }
        val keys = KeyStore.getInstance("PKCS12").apply { file.inputStream().use { load(it, "password".toCharArray()) } }
        file.delete()
        val managers = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm())
            .apply { init(keys, "password".toCharArray()) }.keyManagers
        val server = SSLContext.getInstance("TLS").apply { init(managers, null, null) }.serverSocketFactory.createServerSocket(0)
        thread(isDaemon = true) {
            runCatching { while (true) server.accept().use { runCatching { (it as SSLSocket).startHandshake() } } }
        }
        try { block("https://127.0.0.1:${server.localPort}") } finally { server.close() }
    }

    private companion object {
        const val PIN = "2468"
        const val CLOSED_PORT = "https://127.0.0.1:1"
        val CONFIG = KioskConfig(
            version = 1,
            pinHash = run {
                val salt = ByteArray(16) { 7 }
                val b64 = { b: ByteArray -> Base64.encodeToString(b, Base64.NO_WRAP) }
                "scrypt$16$8$1$" + b64(salt) + "$" + b64(SCrypt.generate(PIN.toByteArray(), salt, 16, 8, 1, 32))
            },
            currency = "USD",
            locationId = "",
            masjidName = null,
            campaigns = listOf(Campaign(id = "c", title = "Appeal", presetsMinor = listOf(5_000L), isMain = true)),
        )
    }
}
