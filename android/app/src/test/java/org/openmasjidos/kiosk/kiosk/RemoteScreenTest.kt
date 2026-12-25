// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk.kiosk

import android.accessibilityservice.AccessibilityServiceInfo
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.openmasjidos.kiosk.GivingState
import org.openmasjidos.kiosk.GivingStep
import org.openmasjidos.kiosk.ManualEntry
import org.openmasjidos.kiosk.MonthlyOutcome
import org.openmasjidos.kiosk.Overlay
import org.openmasjidos.kiosk.R
import org.openmasjidos.kiosk.RePairReason
import org.openmasjidos.kiosk.TuitionFeeQuote
import org.openmasjidos.kiosk.TuitionState
import org.openmasjidos.kiosk.TuitionStudentUi
import org.openmasjidos.kiosk.field
import org.openmasjidos.kiosk.net.RemoteCommand
import org.openmasjidos.kiosk.net.RemoteReply
import org.openmasjidos.kiosk.passTime
import org.openmasjidos.kiosk.readers.PaymentController
import org.openmasjidos.kiosk.remoteStateOf
import org.openmasjidos.kiosk.settle
import org.openmasjidos.kiosk.testApp
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The remote screen's own rules: what may be seen and touched, and what is put back afterwards. The
 *  tablet and the server are stand-ins; the kiosk's side is in RemoteKioskTest. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class RemoteScreenTest {
    private val scope = CoroutineScope(Dispatchers.Main.immediate)
    private val tablet = FakeTablet()
    private val kiosk = FakeKiosk()
    private var left = 0
    private var opensSettings: () -> Boolean = { RemoteScreen.kioskInFront(false); RemoteScreen.appInFront("settings"); true }
    private val remembered = mutableListOf<Boolean>()

    private class FakeTablet : TabletScreen {
        val did = mutableListOf<String>()
        var pill: Boolean? = null
        var screen = TabletScreen.Size(1000, 500)
        var content = 0
        var locked = false
        var home = true
        /** Runs while Android is taking the picture. */
        var during: () -> Unit = {}

        override fun size() = screen
        override suspend fun picture(): TabletScreen.Shot {
            val taken = content
            during()
            return TabletScreen.Shot(byteArrayOf(taken.toByte()), screen)
        }
        override suspend fun stroke(x: Float, y: Float, x2: Float, y2: Float, ms: Long) { did += "stroke $x,$y $x2,$y2 $ms" }
        /** False on a tablet whose maker hides the status bar: Android says "done" and nothing opens. */
        var shadeOpens = true
        override fun press(key: TabletScreen.Key) {
            did += "$key"
            if (shadeOpens && (key == TabletScreen.Key.Notifications || key == TabletScreen.Key.QuickSettings)) RemoteScreen.shadeMoved()
        }
        override fun closeShade() { did += "shade" }
        override fun pill(watched: Boolean?, rotation: Int) { pill = watched }
        override fun asleep() = locked
        override fun mayShow(app: String) = app == "settings" || isPrompt(app)
        override fun isPrompt(app: String) = app == "prompt"
        override fun kioskIsHome() = home
        var sure = true
        override fun alwaysComesBack() = sure
        override fun nameOf(app: String) = app.uppercase()
        override fun canType() = true
        override fun type(text: String) { did += "type $text" }
        override fun enter() { did += "enter" }
        override fun backspace() { did += "backspace" }
    }

    private inner class FakeKiosk : RemoteKiosk {
        var state = RemoteState.Live
        var offline = false
        var answerAfterMs = 0L
        val replies = ArrayDeque<RemoteReply>()
        val sent = mutableListOf<String>()
        val did = mutableListOf<String>()
        var touching = false

        override fun remoteState() = state
        override val rotation = 90
        override fun remoteTouch(touching: Boolean) { this.touching = touching }
        override fun openSettingsRemotely() { did += "settings" }
        override fun closeSettings() { did += "close" }
        /** Android ignores a kiosk that asks to come back this many times. */
        var refusals = 0
        var full = false
        val apps = mutableListOf<String>()
        var noShade = false
        override fun comeToFront() { did += "front"; if (refusals-- <= 0) RemoteScreen.kioskInFront(true) }
        override suspend fun report(session: String, state: RemoteState, picture: Int, rotation: Int, waitMs: Long, jpeg: ByteArray?, app: String, noShade: Boolean): RemoteReply {
            this.noShade = noShade
            if (offline) throw IOException("gone")
            apps += app
            sent += "${state.wire}/$picture@$rotation" + if (jpeg != null) "+jpeg${jpeg[0]}" else ""
            kotlinx.coroutines.delay(answerAfterMs)
            return (replies.removeFirstOrNull() ?: RemoteReply(ended = false)).copy(full = full)
        }

        fun does(state: RemoteState) { this.state = state; RemoteScreen.screenChanged() }
        fun gets(vararg commands: RemoteCommand) { replies += RemoteReply(false, commands.toList()) }
        val pictures get() = sent.filter { "+jpeg" in it }
    }

    @Before fun setUp() {
        RemoteScreen.look() // blocked: the clock starts again with each test
        RemoteScreen.tablet = tablet
        RemoteScreen.kiosk = kiosk
        RemoteScreen.leaveKiosk = { left++; RemoteScreen.kioskInFront(false) }
        RemoteScreen.openAndroidSettings = { left++; opensSettings() }
        RemoteScreen.rememberAway = { remembered += it }
        RemoteScreen.kioskInFront(true)
        passTime(10_000)
    }

    @After fun tearDown() {
        scope.cancel()
        settle()
        RemoteScreen.kioskInFront(true)
        passTime(6_000) // and nothing is still trying to come back
        RemoteScreen.tablet = null
        RemoteScreen.kiosk = null
        RemoteScreen.leaveKiosk = null
        RemoteScreen.openAndroidSettings = null
        RemoteScreen.startKiosk = null
        RemoteScreen.rememberAway = null
    }

    private fun connect(): Job = scope.launch { RemoteScreen.run("s") }.also { settle() }
    private fun tap(picture: Int = 1, x: Double = 0.5, y: Double = 0.5) = RemoteCommand("tap", picture, x, y)
    private fun action(what: String, picture: Int = 1) = RemoteCommand("action", picture, action = what)

    // ---- What may be seen: everything but the untouched giving home and Kiosk Settings is hidden ----

    @Test fun `only the untouched giving home and Kiosk Settings are shown`() {
        fun state(paired: Boolean = true, rePair: RePairReason? = null, overlay: Overlay = Overlay.None, giving: GivingState = GivingState()) =
            remoteStateOf(paired, rePair, overlay, giving)
        assertEquals(RemoteState.Live, state())
        assertEquals(RemoteState.Live, state(overlay = Overlay.Maintenance))
        assertEquals(RemoteState.Live, state(giving = GivingState(monthly = true, coverFees = true)))
        assertEquals("a fees tile nobody has touched", RemoteState.Live, state(giving = GivingState(tuition = TuitionState("Al-Noor", "Pay here", false, allowAdvance = true, minAmountMinor = 5))))

        assertEquals(RemoteState.Private, state(paired = false))
        assertEquals(RemoteState.Private, state(rePair = RePairReason.CertChanged))
        for (o in Overlay.entries - Overlay.None - Overlay.Maintenance) assertEquals("$o", RemoteState.Private, state(overlay = o))

        for (step in GivingStep.entries - GivingStep.Amount) {
            assertEquals("$step", RemoteState.Payment, state(giving = GivingState(step = step)))
            assertEquals("$step under settings", RemoteState.Payment, state(overlay = Overlay.Maintenance, giving = GivingState(step = step)))
        }
        val busy = listOf(
            GivingState(enteringAmount = true), GivingState(amountMinor = 5_000), GivingState(serverChargeMinor = 5_000),
            GivingState(donorName = "A"), GivingState(donorEmail = "a@"), GivingState(busy = true), GivingState(error = "x"),
            GivingState(unconfirmed = true), GivingState(monthlyOutcome = MonthlyOutcome.Created),
            GivingState(manual = ManualEntry("pi", "s", "pk")), GivingState(preparingManual = true), GivingState(feeQuote = TuitionFeeQuote(1, 1, 2, "USD")),
        ) + listOf(
            TuitionState(studentCode = "Y"), TuitionState(identifiedName = "Yusuf"), TuitionState(looking = true), TuitionState(notFound = true),
            TuitionState(error = "x"), TuitionState(session = "s"), TuitionState(familyLabel = "K"), TuitionState(balanceMinor = 1), TuitionState(creditMinor = 1),
            TuitionState(currency = "USD"), TuitionState(students = listOf(TuitionStudentUi("k", "Y", 1, 0))), TuitionState(payFull = false), TuitionState(selected = setOf("a")),
        ).map { GivingState(tuition = it) }
        for (g in busy) assertEquals("$g", RemoteState.Payment, state(giving = g))

        field(PaymentController, "confirming").set(PaymentController, true)
        try {
            assertEquals(RemoteState.Payment, state())
        } finally {
            field(PaymentController, "confirming").set(PaymentController, false)
        }
    }

    @Test fun `outside the kiosk only Android's settings are shown, and nothing when we can't tell`() {
        assertEquals(RemoteState.Live, RemoteScreen.look())
        fun front(app: String): RemoteState { RemoteScreen.appInFront(app); passTime(2_000); return RemoteScreen.look() }
        RemoteScreen.kioskInFront(false)
        passTime(2_000)
        assertEquals("left, and nothing has said what came", RemoteState.Private, RemoteScreen.look())
        assertEquals(RemoteState.Live, front("settings"))
        assertEquals(RemoteState.Live, front("prompt"))
        assertEquals(RemoteState.Private, front("browser"))
        assertEquals("a prompt on top of the browser", RemoteState.Private, front("prompt"))
        assertEquals(RemoteState.Live, front("settings"))
        tablet.locked = true
        assertEquals("Android's lock screen", RemoteState.Private, RemoteScreen.look())
        tablet.locked = false
        passTime(2_000)
        kiosk.does(RemoteState.Payment)
        assertEquals("a payment behind Android settings", RemoteState.Payment, RemoteScreen.look())
        kiosk.does(RemoteState.Live)
        passTime(2_000)
        RemoteScreen.kiosk = null
        assertEquals("no kiosk running", RemoteState.Private, RemoteScreen.look())
    }

    // ---- Pictures ----

    @Test fun `a picture goes out once, and again only when the screen changes`() {
        connect()
        passTime(3_000)
        assertEquals(listOf("live/1@90+jpeg0"), kiosk.pictures)
        assertEquals(true, tablet.pill)
        tablet.content = 7
        passTime(1_000)
        assertEquals("live/2@90+jpeg7", kiosk.pictures.last())
        assertEquals(2, kiosk.pictures.size)
        RemoteScreen.kioskInFront(false)
        RemoteScreen.appInFront("settings")
        passTime(3_000)
        assertEquals("Android's settings are not turned", "live/3@0+jpeg7", kiosk.pictures.last())
    }

    @Test fun `a donor who starts while the picture is being taken is not in it`() {
        tablet.during = { kiosk.does(RemoteState.Payment) }
        connect()
        passTime(3_000)
        assertEquals(emptyList<String>(), kiosk.pictures)
        assertEquals("paused_for_payment/0@90", kiosk.sent.first())
        assertEquals(false, tablet.pill)
    }

    @Test fun `nor one who had started and finished before it was done`() {
        tablet.during = { kiosk.does(RemoteState.Payment); kiosk.does(RemoteState.Live) }
        connect()
        passTime(6_000)
        assertEquals(emptyList<String>(), kiosk.pictures)
    }

    @Test fun `the picture comes back only after a calm second and a half`() {
        connect()
        kiosk.does(RemoteState.Payment)
        passTime(5_000)
        val before = kiosk.pictures.size
        kiosk.does(RemoteState.Live)
        passTime(1_400)
        assertEquals("still fading out", before, kiosk.pictures.size)
        assertEquals("paused_for_payment", kiosk.sent.last().substringBefore('/'))
        kiosk.does(RemoteState.Payment)
        kiosk.does(RemoteState.Live)
        passTime(1_400)
        assertEquals("the wait starts again", before, kiosk.pictures.size)
        passTime(1_000)
        assertEquals(before + 1, kiosk.pictures.size)
    }

    // ---- Touches ----

    @Test fun `a tap and a drag land where the admin pointed`() {
        kiosk.gets(tap(x = 0.0, y = 1.0), RemoteCommand("drag", 1, 0.5, 0.5, 2.0, -1.0, ms = 9_000))
        connect()
        passTime(100)
        assertEquals(listOf("stroke 0.0,499.0 0.0,499.0 60", "stroke 499.5,249.5 999.0,0.0 1000"), tablet.did)
        assertFalse("the giving home is listening again", kiosk.touching)
        for (size in listOf(TabletScreen.Size(1920, 1200), TabletScreen.Size(800, 1280))) {
            assertEquals(0f to 0f, RemoteScreen.pixel(0.0, 0.0, size))
            assertEquals(size.width - 1f to size.height - 1f, RemoteScreen.pixel(1.0, 1.0, size))
        }
    }

    @Test fun `a tap right after a scroll waits until the list has settled`() {
        val swipe = RemoteCommand("drag", 1, 0.5, 0.8, 0.5, 0.2, ms = 300)
        val hold = RemoteCommand("drag", 1, 0.5, 0.5, 0.5, 0.5, ms = 1_000)
        connect()
        passTime(1_000)
        /** How long until this many touches have landed. */
        fun wait(touches: Int): Int = (0..3_000 step 50).first { (tablet.did.size >= touches).also { done -> if (!done) passTime(50) } }
        for (press in listOf(tap(), hold)) {
            tablet.did.clear()
            kiosk.gets(swipe, swipe, press)
            wait(2)
            assertTrue(press.kind, wait(3) >= RemoteScreen.SETTLE_MS - 50)
            passTime(2_000)
        }
        tablet.did.clear()
        kiosk.gets(tap(), swipe, swipe)
        wait(1)
        assertEquals("nothing else waits", 0, wait(3))
    }

    @Test fun `a donor who starts while a tap is waiting is not tapped`() {
        connect()
        passTime(1_000)
        kiosk.gets(RemoteCommand("drag", 1, 0.5, 0.8, 0.5, 0.2, ms = 300), tap())
        passTime(600)
        assertEquals(1, tablet.did.size)
        kiosk.does(RemoteState.Payment)
        passTime(3_000)
        assertEquals(1, tablet.did.size)
    }

    /** What Android is really asked for. Lifted while moving, the finger sends a list rolling on, and a
     *  rolling list swallows the next tap. */
    @Test fun `a drag rests before it lifts, and a tap is one short touch`() {
        val service = Robolectric.buildService(ShadeGuardService::class.java).create().get()
        val gestures = shadowOf(service).gesturesDispatched
        fun stroke(at: Int) = gestures[at].description().getStroke(0)
        fun finish(at: Int) { gestures[at].callback().onCompleted(gestures[at].description()); settle() }

        scope.launch { service.stroke(10f, 400f, 10f, 100f, 300) }
        settle()
        assertEquals(300L to true, stroke(0).duration to stroke(0).willContinue())
        finish(0)
        assertEquals(100L to false, stroke(1).duration to stroke(1).willContinue())
        finish(1)

        scope.launch { service.stroke(10f, 400f, 10f, 400f, 60) }
        settle()
        assertEquals(60L to false, stroke(2).duration to stroke(2).willContinue())
        finish(2)
        assertEquals(3, gestures.size)

        scope.launch { service.stroke(10f, 400f, 10f, 100f, 300) }
        settle()
        gestures[3].callback().onCancelled(gestures[3].description())
        settle()
        assertEquals("someone touched the tablet: nothing to go on with", 4, gestures.size)
    }

    @Test fun `nothing lands while a donor is on the kiosk, not even the way back`() {
        connect()
        passTime(1_000)
        kiosk.does(RemoteState.Payment)
        for (what in listOf("back", "home", "recents", "shade", "settings", "return")) kiosk.gets(action(what))
        kiosk.gets(tap())
        passTime(8_000)
        assertEquals(emptyList<String>(), tablet.did)
        assertEquals(emptyList<String>(), kiosk.did)
        assertEquals(0, left)
    }

    @Test fun `a tap aimed at a screen that is gone is dropped`() {
        connect()
        passTime(1_000)
        RemoteScreen.screenChanged()
        kiosk.gets(tap(picture = 1))
        passTime(400)
        kiosk.gets(tap(picture = 99))
        passTime(1_000)
        assertEquals(emptyList<String>(), tablet.did)
        tablet.screen = TabletScreen.Size(500, 1000)
        tablet.during = { }
        kiosk.gets(tap(picture = 2))
        passTime(1_000)
        assertEquals("the tablet was turned", emptyList<String>(), tablet.did)
    }

    @Test fun `an answer that was stuck on the way brings nothing`() {
        kiosk.answerAfterMs = 4_500
        kiosk.gets(tap())
        connect()
        passTime(5_000)
        assertEquals(emptyList<String>(), tablet.did)
    }

    @Test fun `another app in front - only the way back works`() {
        connect()
        passTime(1_000)
        RemoteScreen.kioskInFront(false)
        RemoteScreen.appInFront("browser")
        kiosk.gets(action("back"), tap(), action("return"))
        passTime(2_000)
        assertEquals(emptyList<String>(), tablet.did)
        assertEquals(listOf("close", "front"), kiosk.did)
        assertEquals("paused_private", kiosk.sent.first { it.startsWith("paused") }.substringBefore('/'))
    }

    @Test fun `the notice makes way for Android's own prompts, whose buttons ignore a covered tap`() {
        connect()
        passTime(1_000)
        assertEquals(true, tablet.pill)
        RemoteScreen.kioskInFront(false)
        RemoteScreen.appInFront("prompt")
        passTime(3_000)
        assertNull(tablet.pill)
        kiosk.gets(tap(picture = kiosk.pictures.size))
        passTime(1_000)
        assertTrue("the prompt can still be tapped", tablet.did.any { it.startsWith("stroke") })
        RemoteScreen.kioskInFront(true)
        passTime(3_000)
        assertEquals(true, tablet.pill)
        for (app in listOf("com.android.packageinstaller", "com.google.android.packageinstaller")) assertTrue(app, ShadeGuardService().isPrompt(app))
    }

    @Test fun `Recents and Home drop the lock first, unless Home is the kiosk`() {
        kiosk.gets(action("recents"))
        val session = connect()
        passTime(1_000)
        assertEquals(1, left)
        assertEquals(listOf("Recents"), tablet.did)
        session.cancel()
        settle()
        passTime(5_000)
        kiosk.gets(action("home"))
        connect()
        passTime(1_000)
        assertEquals(1, left)
        assertEquals("Home", tablet.did.last())
    }

    // ---- Ending ----

    @Test fun `when it ends the tablet goes back to the giving screen, if the admin touched anything`() {
        kiosk.gets(action("settings"))
        val session = connect()
        assertEquals(listOf("settings"), kiosk.did)
        RemoteScreen.kioskInFront(false)
        RemoteScreen.appInFront("settings")
        kiosk.replies += RemoteReply(ended = true)
        passTime(2_000)
        assertTrue(session.isCompleted)
        assertEquals(listOf("settings", "close", "front"), kiosk.did)
        assertNull(tablet.pill)
    }

    @Test fun `only watching leaves things as they are, and Exit is not undone`() {
        val watched = connect()
        kiosk.replies += RemoteReply(ended = true)
        passTime(2_000)
        assertTrue(watched.isCompleted)
        assertEquals(emptyList<String>(), kiosk.did)
        kiosk.gets(tap(picture = 1))
        val session = connect()
        passTime(1_000)
        assertEquals(1, tablet.did.size)
        RemoteScreen.exited()
        RemoteScreen.kioskInFront(false)
        session.cancel()
        settle()
        assertEquals(emptyList<String>(), kiosk.did)
        assertNull(tablet.pill)
    }

    @Test fun `it ends by itself when the server is gone, when nobody does anything, and when the service stops`() {
        kiosk.gets(tap())
        val lost = connect()
        passTime(1_000)
        kiosk.offline = true
        passTime(RemoteScreen.LOST_MS - 2_000)
        assertFalse(lost.isCompleted)
        passTime(4_000)
        assertTrue(lost.isCompleted)
        assertEquals(listOf("close"), kiosk.did)

        kiosk.offline = false
        val idle = connect()
        passTime(RemoteScreen.IDLE_MS - 5_000)
        assertFalse(idle.isCompleted)
        kiosk.gets(RemoteCommand("stay"))
        passTime(10_000)
        assertFalse("Stay connected", idle.isCompleted)
        passTime(RemoteScreen.IDLE_MS)
        assertTrue(idle.isCompleted)

        val off = connect()
        RemoteScreen.tablet = null
        passTime(1_000)
        assertTrue(off.isCompleted)
        assertEquals("off", RemoteScreen.readiness())
    }

    // ---- Full tablet control ----

    private fun away(app: String) { RemoteScreen.kioskInFront(false); RemoteScreen.appInFront(app) }
    private val typing = arrayOf(RemoteCommand("text", 1, text = "salaam"), RemoteCommand("key", 1, key = "enter"), RemoteCommand("key", 1, key = "backspace"))

    @Test fun `without it nothing changes, whatever is asked`() {
        connect()
        passTime(1_000)
        for (what in listOf("android", "notifications", "quick")) kiosk.gets(action(what))
        passTime(2_000)
        away("settings")
        passTime(3_000)
        val picture = kiosk.pictures.size
        kiosk.gets(*typing.map { it.copy(picture = picture) }.toTypedArray())
        passTime(1_000)
        assertEquals(emptyList<String>(), tablet.did)
        assertEquals(0, left)
        away("browser")
        passTime(5_000)
        assertEquals(RemoteState.Private, RemoteScreen.look())
        assertEquals("nothing is said about what is open", setOf(""), kiosk.apps.toSet())
    }

    @Test fun `with it every app is shown, but never a donor, the PIN pad or the lock screen`() {
        kiosk.full = true
        connect()
        passTime(1_000)
        away("browser")
        passTime(3_000)
        assertEquals(RemoteState.Live, RemoteScreen.look())
        assertEquals("BROWSER", kiosk.apps.last())
        RemoteScreen.appInFront("prompt")
        passTime(3_000)
        assertNull("the notice makes way here too", tablet.pill)
        val pictures = kiosk.pictures.size
        for (hidden in listOf(RemoteState.Payment, RemoteState.Private)) {
            kiosk.does(hidden)
            tablet.content++
            passTime(3_000)
            assertEquals(hidden, RemoteScreen.look())
            assertEquals("no name either", "", kiosk.apps.last())
        }
        kiosk.does(RemoteState.Live)
        tablet.locked = true
        passTime(3_000)
        assertEquals(RemoteState.Private, RemoteScreen.look())
        assertEquals(pictures, kiosk.pictures.size)
        tablet.locked = false
        RemoteScreen.kioskInFront(false)
        passTime(100)
        kiosk.full = false
        passTime(4_000)
        assertEquals("switched off meanwhile", RemoteState.Private, RemoteScreen.look())
    }

    @Test fun `an app that is slow to say its name is never called another app`() {
        kiosk.full = true
        connect()
        passTime(1_000)
        RemoteScreen.kioskInFront(false)
        passTime(1_000)
        RemoteScreen.appInFront("browser")
        passTime(3_000)
        assertEquals(setOf("", "BROWSER"), kiosk.apps.toSet())
    }

    /** Android's Security & privacy page, seen on a wall tablet: no window event when it opens or comes back. */
    @Test fun `an app that never says it is in front is shown and typed into, with full control only`() {
        kiosk.full = true
        connect()
        passTime(1_000)
        kiosk.gets(action("android"))
        opensSettings = { RemoteScreen.kioskInFront(false); true }
        passTime(3_000)
        assertEquals(RemoteState.Live, RemoteScreen.look())
        assertEquals("not blank, or the server takes it for the kiosk", "Another app", kiosk.apps.last())
        assertEquals(true, tablet.pill)
        kiosk.gets(*typing.map { it.copy(picture = kiosk.pictures.size) }.toTypedArray())
        kiosk.gets(action("back", kiosk.pictures.size))
        passTime(2_000)
        assertEquals(listOf("type salaam", "enter", "backspace", "Back"), tablet.did)

        for (hidden in listOf(RemoteState.Payment, RemoteState.Private)) {
            kiosk.does(hidden)
            assertEquals(hidden, RemoteScreen.look())
            kiosk.does(RemoteState.Live)
            passTime(3_000)
        }
        tablet.locked = true
        assertEquals("the lock screen", RemoteState.Private, RemoteScreen.look())
        tablet.locked = false
        passTime(3_000)
        assertEquals(RemoteState.Live, RemoteScreen.look())

        kiosk.full = false
        passTime(3_000)
        assertEquals("switched off", RemoteState.Private, RemoteScreen.look())
        assertEquals("", kiosk.apps.last())
    }

    @Test fun `it needs a kiosk that Android always lets back in front`() {
        kiosk.full = true
        tablet.sure = false
        assertEquals("needs_home", RemoteScreen.fullControl())
        connect()
        passTime(1_000)
        kiosk.gets(action("android"))
        passTime(1_000)
        assertEquals(0, left)
        away("browser")
        passTime(3_000)
        assertEquals(RemoteState.Private, RemoteScreen.look())
        tablet.sure = true
        assertEquals("ready", RemoteScreen.fullControl())
        RemoteScreen.tablet = null
        assertNull(RemoteScreen.fullControl())
    }

    @Test fun `no gift can start while Android's settings are opening`() {
        kiosk.full = true
        connect()
        passTime(1_000)
        opensSettings = { true } // slow: the giving screen is still there
        kiosk.gets(action("android"))
        passTime(2_500)
        assertEquals(1, left)
        assertTrue("a donor could have started", kiosk.touching)
        away("settings")
        passTime(1_000)
        assertFalse(kiosk.touching)
        kiosk.gets(action("return"))
        passTime(3_000)
        kiosk.does(RemoteState.Payment)
        for (what in listOf("android", "notifications", "quick")) kiosk.gets(action(what, kiosk.pictures.size))
        passTime(5_000)
        assertEquals("not while a donor is giving", 1, left)
        assertEquals(emptyList<String>(), tablet.did)
    }

    @Test fun `typing goes to the app in front, never to the kiosk`() {
        kiosk.full = true
        connect()
        passTime(1_000)
        kiosk.gets(*typing)
        passTime(1_000)
        assertEquals(emptyList<String>(), tablet.did)
        away("settings")
        passTime(3_000)
        kiosk.gets(*typing.map { it.copy(picture = kiosk.pictures.size) }.toTypedArray())
        passTime(1_000)
        assertEquals(listOf("type salaam", "enter", "backspace"), tablet.did)
    }

    @Test fun `the shade and quick settings drop the lock first`() {
        kiosk.full = true
        RemoteScreen.leaveKiosk = { left++ } // the shade lies over the kiosk, which stays in front
        connect()
        passTime(1_000)
        kiosk.gets(action("notifications"), action("quick"))
        passTime(2_000)
        assertEquals(listOf("Notifications", "QuickSettings"), tablet.did)
        assertEquals(2, left)
        assertFalse(kiosk.noShade)
    }

    @Test fun `a shade that doesn't open is reported, until the next press`() {
        kiosk.full = true
        connect()
        passTime(1_000)
        for (what in listOf("notifications", "quick")) {
            away("settings")
            passTime(3_000)
            tablet.shadeOpens = false
            kiosk.gets(action(what, kiosk.pictures.size))
            passTime(3_000)
            assertTrue(what, kiosk.noShade)
            tablet.shadeOpens = true
            kiosk.gets(action(what, kiosk.pictures.size))
            passTime(3_000)
            assertFalse(what, kiosk.noShade)
        }
    }

    @Test fun `it goes on trying until the kiosk is back`() {
        kiosk.full = true
        val session = connect()
        passTime(1_000)
        kiosk.gets(action("android"))
        passTime(1_000)
        assertEquals("written down in case this app dies", listOf(true), remembered)
        kiosk.refusals = 4
        session.cancel()
        passTime(4_000)
        assertFalse(RemoteScreen.kioskInFront)
        passTime(60_000)
        assertTrue(RemoteScreen.kioskInFront)
        assertEquals(5, kiosk.did.count { it == "front" })
        assertEquals(listOf(true, false), remembered)
        passTime(30_000)
        assertEquals("and then it stops", 5, kiosk.did.count { it == "front" })
    }

    @Test fun `it stops trying once someone with the PIN has left the kiosk`() {
        kiosk.full = true
        val session = connect()
        passTime(1_000)
        kiosk.gets(action("android"))
        passTime(1_000)
        kiosk.refusals = 99
        session.cancel()
        passTime(10_000)
        RemoteScreen.exited()
        passTime(5_000)
        val tries = kiosk.did.size
        passTime(60_000)
        assertEquals(tries, kiosk.did.size)
        assertEquals(listOf(true, false), remembered)
    }

    @Test fun `after a crash the kiosk is started again, until it is there`() {
        RemoteScreen.kioskInFront(false)
        RemoteScreen.kiosk = null
        var starts = 0
        RemoteScreen.startKiosk = { if (++starts == 3) RemoteScreen.kioskInFront(true) }
        RemoteScreen.recover()
        passTime(60_000)
        assertEquals(3, starts)
        assertEquals(listOf(true, false), remembered)
    }

    // ---- What Android is told about the service ----

    @Test fun `the service never reads the screen, and keeps the name Android remembers it by`() {
        val xml = testApp().resources.getXml(R.xml.accessibility_service_config)
        while (xml.next() != org.xmlpull.v1.XmlPullParser.START_TAG) Unit
        fun flag(name: String) = xml.getAttributeBooleanValue("http://schemas.android.com/apk/res/android", name, false)
        assertFalse(flag("canRetrieveWindowContent"))
        assertTrue(flag("canTakeScreenshot"))
        assertTrue(flag("canPerformGestures"))
        assertEquals("typing, and nothing else", AccessibilityServiceInfo.FLAG_INPUT_METHOD_EDITOR, xml.getAttributeIntValue("http://schemas.android.com/apk/res/android", "accessibilityFlags", 0))
        assertEquals("org.openmasjidos.kiosk.kiosk.ShadeGuardService", ShadeGuardService::class.java.name)
    }

    @Test
    @Config(sdk = [29])
    fun `Android 10 says it can't`() = assertEquals("unsupported", RemoteScreen.readiness())
}
