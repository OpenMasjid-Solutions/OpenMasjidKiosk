// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk.kiosk

import android.os.Build
import android.os.SystemClock
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONException
import org.openmasjidos.kiosk.net.RemoteCommand
import org.openmasjidos.kiosk.net.RemoteReply

/** Whether an admin may see and touch this screen right now, as the server is told it. */
enum class RemoteState(val wire: String) {
    Live("live"),

    /** Someone is giving, paying or looking up their fees. */
    Payment("paused_for_payment"),

    /** The PIN pad, setup, pairing, Android's lock screen, or an app that is none of our business. */
    Private("paused_private"),
}

/** What the remote screen needs from the running kiosk (the ViewModel). */
interface RemoteKiosk {
    /** Judged from what the kiosk is doing NOW, not from what it last drew. */
    fun remoteState(): RemoteState

    /** How far the kiosk draws itself turned. */
    val rotation: Int

    /** True before every touch the admin makes, false once it is over: none may start a gift. */
    fun remoteTouch(touching: Boolean)
    fun openSettingsRemotely()
    fun closeSettings()
    fun comeToFront()

    /** [app] = the name of the app in front instead of the kiosk, or blank. [noShade] = the admin asked for the
     *  shade and it didn't open. */
    suspend fun report(session: String, state: RemoteState, picture: Int, rotation: Int, waitMs: Long, jpeg: ByteArray?, app: String, noShade: Boolean): RemoteReply
}

/** What it needs from the tablet (the accessibility service). */
interface TabletScreen {
    data class Size(val width: Int, val height: Int)
    class Shot(val jpeg: ByteArray, val size: Size)
    enum class Key { Back, Home, Recents, Notifications, QuickSettings }

    fun size(): Size

    /** The whole screen, or null when Android wouldn't take it. */
    suspend fun picture(): Shot?

    /** A finger from one point to another, in screen pixels, resting there before it lifts; a tap when they
     *  are the same. */
    suspend fun stroke(x: Float, y: Float, x2: Float, y2: Float, ms: Long)
    fun press(key: Key)
    fun closeShade()

    /** Whether [type] and [key] work: Android 13 and newer. */
    fun canType(): Boolean

    /** Into the box that has the cursor. Never read back, and never logged. */
    fun type(text: String)
    fun enter()
    fun backspace()

    /** The notice on the tablet itself: true = being watched, false = watched but hidden, null = none. */
    fun pill(watched: Boolean?, rotation: Int)

    /** Android's own lock screen is up. */
    fun asleep(): Boolean

    /** Android settings and the like: the only apps outside the kiosk an admin may see. */
    fun mayShow(app: String): Boolean

    /** A prompt that stands on top of another app rather than replacing it. */
    fun isPrompt(app: String): Boolean
    fun kioskIsHome(): Boolean

    /** Android lets the kiosk back in front even with this service switched off: it is the Home app, or the
     *  tablet is fully locked. Without that, full control could strand the tablet in Android's settings. */
    fun alwaysComesBack(): Boolean

    /** What people call this app. */
    fun nameOf(app: String): String
}

/**
 * An admin sees and controls this tablet from Admin → Kiosks, with nobody standing at it.
 *
 * THIS SIDE DECIDES WHAT MAY BE SEEN, and it decides by exception: only the untouched giving home, Kiosk
 * Settings, and Android's own settings may. Anything else, anything unknown and anything missing is
 * [RemoteState.Private] or [RemoteState.Payment], and then no picture leaves and no touch lands.
 * With full tablet control ([full]) any other app may be seen too. Nothing about the kiosk's own screens
 * changes: a donor, the PIN pad, setup and Android's lock screen are judged first, and stay hidden.
 *
 * No race lets a donor's screen out. A picture counts only if the screen was allowed before it was
 * taken, is allowed after, and was never blocked or changed in between ([epoch]): the kiosk's state
 * changes before its screen does, so a picture of a private screen always fails the second look. The
 * other way round, a private screen still fading out, is what [CALM_MS] waits for.
 *
 * Everything here runs on the main thread. In memory only.
 */
object RemoteScreen {
    /** The accessibility service, while Android has it running. */
    var tablet: TabletScreen? = null

    /** The running kiosk. Null = nothing to vouch for the screen, so nothing is shown. */
    var kiosk: RemoteKiosk? = null

    /** Lets another screen come in front without the kiosk pulling itself back (MainActivity). */
    var leaveKiosk: (() -> Unit)? = null

    /** The same, and opens Android's settings. False when nothing opened (MainActivity). */
    var openAndroidSettings: (() -> Boolean)? = null

    /** Starts the kiosk when none is running (KioskApp). */
    var startKiosk: (() -> Unit)? = null

    /** Writes [away] down, for a process that dies meanwhile (KioskApp). */
    var rememberAway: ((Boolean) -> Unit)? = null

    /** An admin took the tablet out of the kiosk, and it hasn't been back since. */
    private var away = false
        set(value) {
            if (field == value) return
            field = value
            rememberAway?.invoke(value)
        }

    /** Not the ViewModel's: it must outlive a kiosk that Android closes behind its settings. */
    private val always = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var returning: Job? = null
    private var inSession = false

    /** This session may go anywhere on the tablet: the masjid allows it, and the kiosk is sure to come back. */
    private var full = false

    /** The kiosk was left with Exit: don't bring it back. */
    private var exited = false

    var kioskInFront = false
        private set

    /** The app in front since the kiosk last was, by its window events. Null = not known. */
    private var appInFront: String? = null

    /** The prompt in front lies over an app that only full control may show, and that shows around it. */
    private var overHidden = false

    /** Goes up whenever the bars or the shade say they opened or closed. */
    private var shadeMoves = 0

    /** The admin's last press was for the shade, and it didn't open. */
    private var noShade = false

    /** When the admin last moved something on the screen. */
    private var movedMs = 0L

    /** Goes up at every blocked moment and every change of screen. */
    private var epoch = 0
    private var blockedAtMs = 0L
    private var lastBlock = RemoteState.Private

    private fun now() = SystemClock.elapsedRealtime()

    /** What the heartbeat says: whether an admin could open this screen. */
    fun readiness(): String = when {
        Build.VERSION.SDK_INT < Build.VERSION_CODES.R -> "unsupported"
        tablet == null -> "off"
        else -> "ready"
    }

    /** What the heartbeat says about full tablet control, or null when no screen can be shown at all. */
    fun fullControl(): String? = when {
        readiness() != "ready" -> null
        tablet?.alwaysComesBack() == true -> "ready"
        else -> "needs_home"
    }

    fun kioskInFront(inFront: Boolean) {
        if (inFront) {
            exited = false
            away = false
            appInFront = null
            overHidden = false
        } else {
            // Calm first, in which the app that opens says its name (most do).
            blockedAtMs = now()
            lastBlock = RemoteState.Private
        }
        kioskInFront = inFront
        screenChanged()
    }

    fun appInFront(app: String) {
        val tablet = tablet ?: return
        // A prompt on top of an app we don't show doesn't make that app fit to be seen.
        if (!full && tablet.isPrompt(app) && appInFront?.let(tablet::mayShow) == false) return
        if (app == appInFront) return
        overHidden = tablet.isPrompt(app) && (overHidden || appInFront?.let(tablet::mayShow) == false)
        appInFront = app
        screenChanged()
    }

    fun shadeMoved() {
        shadeMoves++
    }

    /** Another screen, or another state of it: pictures of the one before no longer count. */
    fun screenChanged() {
        epoch++
        look()
    }

    fun exited() {
        exited = true
        away = false
    }

    /** At start-up: the last process died while an admin had the tablet somewhere else. */
    fun recover() {
        away = true
        keepReturning()
    }

    /** One refusal must not leave a wall tablet open in Android's settings, so this goes on until the kiosk
     *  is in front again or someone who entered the PIN has left it. */
    private fun keepReturning() {
        if (returning?.isActive == true) return
        returning = always.launch {
            while (true) {
                delay(RETRY_MS)
                if (!away) break
                if (inSession) continue // its own end puts the kiosk back
                val kiosk = kiosk
                if (kiosk != null) bringBack(kiosk) else startKiosk?.invoke()
            }
        }
    }

    /** THE GATE. */
    fun look(): RemoteState {
        val tablet = tablet
        val state = kiosk?.remoteState() ?: RemoteState.Private
        val block = when {
            state != RemoteState.Live -> state
            tablet == null || tablet.asleep() -> RemoteState.Private
            // Some of Android's own pages (Security & privacy) never say that they came in front, so the app may be
            // unknown. With full control that doesn't matter: every app may be seen.
            !kioskInFront && !full && (overHidden || appInFront?.let(tablet::mayShow) != true) -> RemoteState.Private
            else -> null
        }
        if (block != null) {
            epoch++
            blockedAtMs = now()
            lastBlock = block
            return block
        }
        return if (now() - blockedAtMs >= CALM_MS) RemoteState.Live else lastBlock
    }

    private class Shown(val epoch: Int, val size: TabletScreen.Size)

    /** Serve one session until it ends, then put the kiosk back as it was. */
    suspend fun run(session: String) {
        val kiosk = kiosk ?: return
        val shown = LinkedHashMap<Int, Shown>()
        var picture = 0
        var sent: Int? = null // the last picture that reached the server, by its hash
        var used = false // the admin has touched something
        var heardMs = now()
        var usedMs = now()
        // Android 11 allows a picture a second, later versions about three.
        var paceMs = if (Build.VERSION.SDK_INT > Build.VERSION_CODES.R) 500L else 1_000L
        full = false
        noShade = false
        movedMs = 0
        inSession = true
        try {
            while (true) {
                val tablet = tablet ?: break
                val beganMs = now()
                var state = look()
                // Android ignores a tap on its Update and Allow buttons while anything lies over its prompt.
                val onPrompt = !kioskInFront && appInFront?.let(tablet::isPrompt) == true
                tablet.pill(if (onPrompt) null else state == RemoteState.Live, rotation(kiosk))
                var jpeg: ByteArray? = null
                if (state == RemoteState.Live) {
                    val before = epoch
                    val shot = tablet.picture()
                    state = look()
                    if (shot == null) {
                        paceMs = (paceMs + 250).coerceAtMost(1_500)
                    } else if (state == RemoteState.Live && epoch == before) {
                        val hash = shot.jpeg.contentHashCode()
                        if (hash != sent || shown[picture]?.epoch != epoch) {
                            picture++
                            shown[picture] = Shown(epoch, shot.size)
                            if (shown.size > 8) shown.remove(shown.keys.first())
                            sent = hash
                            jpeg = shot.jpeg
                        }
                    }
                }
                if (state != RemoteState.Live) sent = null

                val askedMs = now()
                val waitMs = if (state == RemoteState.Live) (paceMs - (askedMs - beganMs)).coerceIn(0, 1_000) else 1_000L
                val app = if (full && state == RemoteState.Live && !kioskInFront) appInFront?.let(tablet::nameOf) ?: UNKNOWN_APP else ""
                val reply = try {
                    kiosk.report(session, state, picture, rotation(kiosk), waitMs, jpeg, app, noShade)
                } catch (e: Exception) {
                    if (e !is IOException && e !is JSONException) throw e
                    if (now() - heardMs >= LOST_MS) break
                    sent = null // it may not have arrived
                    delay(1_000)
                    continue
                }
                if (reply.ended) break
                heardMs = now()
                full = reply.full && tablet.alwaysComesBack()
                if (reply.commands.isNotEmpty()) usedMs = heardMs
                // An answer that was stuck on the way brings touches meant for a while ago.
                if (heardMs - askedMs < waitMs + STALE_MS) {
                    for (c in reply.commands) if (obey(c, kiosk, tablet, shown)) used = true
                }
                if (used && !kioskInFront && !exited) away = true
                if (now() - usedMs >= IDLE_MS) break
                delay((paceMs - (now() - beganMs)).coerceAtLeast(0))
            }
        } finally {
            full = false
            tablet?.pill(null, 0)
            if (used && !exited) {
                if (!kioskInFront) away = true
                withContext(NonCancellable) {
                    kiosk.closeSettings()
                    bringBack(kiosk)
                }
                if (away) keepReturning()
            }
            inSession = false
        }
    }

    private fun rotation(kiosk: RemoteKiosk) = if (kioskInFront) kiosk.rotation else 0

    /** Do what the admin did, if the screen they did it to is still there. True when it may have changed
     *  something that has to be put back. */
    private suspend fun obey(c: RemoteCommand, kiosk: RemoteKiosk, tablet: TabletScreen, shown: Map<Int, Shown>): Boolean {
        if (c.kind == "stay") return false
        // A list that was just moved is still settling, and takes the next tap as "stop", not as a press.
        if (c.kind == "tap" || c.kind == "drag" && c.still) delay(movedMs + SETTLE_MS - now())
        val state = look()
        // The one way out of an app we won't show. Never while a donor is busy.
        if (c.kind == "action" && c.action == "return") {
            if (kiosk.remoteState() == RemoteState.Payment) return false
            kiosk.closeSettings()
            bringBack(kiosk)
            return false
        }
        val seen = shown[c.picture] ?: return false
        if (state != RemoteState.Live || seen.epoch != epoch || seen.size != tablet.size()) return false
        val typing = c.kind == "text" || c.kind == "key"
        if (!full && (typing || c.action in FULL_ONLY)) return false
        // Never into the kiosk itself: its boxes are for donors.
        if (typing && kioskInFront) return false
        kiosk.remoteTouch(true)
        try {
            act(c, kiosk, tablet, seen.size)
        } finally {
            kiosk.remoteTouch(false)
        }
        return true
    }

    private suspend fun act(c: RemoteCommand, kiosk: RemoteKiosk, tablet: TabletScreen, size: TabletScreen.Size) {
        noShade = false
        when (c.kind) {
            "tap" -> {
                val (x, y) = pixel(c.x, c.y, size)
                tablet.stroke(x, y, x, y, TAP_MS)
            }
            "drag" -> {
                val (x, y) = pixel(c.x, c.y, size)
                val (x2, y2) = pixel(c.x2, c.y2, size)
                tablet.stroke(x, y, x2, y2, c.ms.coerceIn(50, 1_000))
                if (!c.still) movedMs = now()
            }
            "action" -> when (c.action) {
                "back" -> tablet.press(TabletScreen.Key.Back)
                "home" -> {
                    if (kioskInFront && !tablet.kioskIsHome()) stepOut()
                    tablet.press(TabletScreen.Key.Home)
                }
                "recents" -> {
                    if (kioskInFront) stepOut()
                    tablet.press(TabletScreen.Key.Recents)
                }
                "notifications", "quick" -> {
                    if (kioskInFront) stepOut()
                    val before = shadeMoves
                    tablet.press(if (c.action == "quick") TabletScreen.Key.QuickSettings else TabletScreen.Key.Notifications)
                    // Android says "done" even on a tablet whose maker lets it hide the status bar, and there no shade opens.
                    noShade = !within(SHADE_MS) { shadeMoves != before }
                }
                "android" -> if (openAndroidSettings?.invoke() == true) {
                    // Until it covers the giving screen, this touch isn't over and no gift can start there.
                    within(OPENS_MS) { !kioskInFront }
                }
                "shade" -> tablet.closeShade()
                "settings" -> {
                    bringBack(kiosk)
                    if (kioskInFront && look() == RemoteState.Live) kiosk.openSettingsRemotely()
                }
            }
            "text" -> tablet.type(c.text)
            "key" -> when (c.key) {
                "enter" -> tablet.enter()
                "backspace" -> tablet.backspace()
            }
        }
    }

    /** Drop the lock first, and give Android a moment to have done it. */
    private suspend fun stepOut() {
        leaveKiosk?.invoke()
        delay(300)
    }

    suspend fun bringBack(kiosk: RemoteKiosk) {
        if (kioskInFront) return
        kiosk.comeToFront()
        if (within(2_000) { kioskInFront }) return
        // Something is still on top: a prompt goes away with Back, and Home is us on most kiosks.
        tablet?.press(TabletScreen.Key.Back)
        if (within(1_000) { kioskInFront }) return
        if (tablet?.kioskIsHome() == true) tablet?.press(TabletScreen.Key.Home)
    }

    private suspend fun within(ms: Long, done: () -> Boolean): Boolean {
        val until = now() + ms
        while (!done() && now() < until) delay(100)
        return done()
    }

    /** A drag that goes nowhere: a long press. */
    private val RemoteCommand.still get() = x == x2 && y == y2

    /** Where 0..1 across the picture lies on the screen. */
    internal fun pixel(x: Double, y: Double, size: TabletScreen.Size): Pair<Float, Float> =
        (x.coerceIn(0.0, 1.0) * (size.width - 1)).toFloat() to (y.coerceIn(0.0, 1.0) * (size.height - 1)).toFloat()

    /** How long a screen must have been allowed before it is shown again. */
    const val CALM_MS = 1_500L
    const val TAP_MS = 60L

    /** Measured on a wall tablet: 0 ms after a scroll a tap is swallowed, 300 ms after it is not. */
    const val SETTLE_MS = 500L
    private const val SHADE_MS = 1_000L

    /** The server ends a session by these too; the tablet doesn't depend on it to. */
    const val LOST_MS = 15_000L
    const val IDLE_MS = 5 * 60_000L + 15_000L
    private const val STALE_MS = 3_000L
    const val RETRY_MS = 5_000L

    /** How long a slow tablet may take to show Android's settings. */
    private const val OPENS_MS = 3_000L

    /** Never blank: that would mean the kiosk itself, where nothing may be typed. */
    private const val UNKNOWN_APP = "Another app"
    private val FULL_ONLY = setOf("android", "notifications", "quick")
}
