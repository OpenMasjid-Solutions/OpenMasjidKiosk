// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk.kiosk

import android.os.Build
import android.os.SystemClock
import java.io.IOException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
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
    suspend fun report(session: String, state: RemoteState, picture: Int, rotation: Int, waitMs: Long, jpeg: ByteArray?): RemoteReply
}

/** What it needs from the tablet (the accessibility service). */
interface TabletScreen {
    data class Size(val width: Int, val height: Int)
    class Shot(val jpeg: ByteArray, val size: Size)
    enum class Key { Back, Home, Recents }

    fun size(): Size

    /** The whole screen, or null when Android wouldn't take it. */
    suspend fun picture(): Shot?

    /** A finger from one point to another, in screen pixels; a tap when they are the same. */
    suspend fun stroke(x: Float, y: Float, x2: Float, y2: Float, ms: Long)
    fun press(key: Key)
    fun closeShade()

    /** The notice on the tablet itself: true = being watched, false = watched but hidden, null = none. */
    fun pill(watched: Boolean?, rotation: Int)

    /** Android's own lock screen is up. */
    fun asleep(): Boolean

    /** Android settings and the like: the only apps outside the kiosk an admin may see. */
    fun mayShow(app: String): Boolean

    /** A prompt that stands on top of another app rather than replacing it. */
    fun isPrompt(app: String): Boolean
    fun kioskIsHome(): Boolean
}

/**
 * An admin sees and controls this tablet from Admin → Devices, with nobody standing at it.
 *
 * THIS SIDE DECIDES WHAT MAY BE SEEN, and it decides by exception: only the untouched giving home, Kiosk
 * Settings, and Android's own settings may. Anything else, anything unknown and anything missing is
 * [RemoteState.Private] or [RemoteState.Payment], and then no picture leaves and no touch lands.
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

    /** The kiosk was left with Exit: don't bring it back. */
    private var exited = false

    var kioskInFront = false
        private set

    /** The app in front since the kiosk last was, by its window events. Null = not known. */
    private var appInFront: String? = null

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

    fun kioskInFront(inFront: Boolean) {
        if (inFront) {
            exited = false
            appInFront = null
        }
        kioskInFront = inFront
        screenChanged()
    }

    fun appInFront(app: String) {
        val tablet = tablet ?: return
        // A prompt on top of an app we don't show doesn't make that app fit to be seen.
        if (tablet.isPrompt(app) && appInFront?.let(tablet::mayShow) == false) return
        if (app == appInFront) return
        appInFront = app
        screenChanged()
    }

    /** Another screen, or another state of it: pictures of the one before no longer count. */
    fun screenChanged() {
        epoch++
        look()
    }

    fun exited() {
        exited = true
    }

    /** THE GATE. */
    fun look(): RemoteState {
        val tablet = tablet
        val state = kiosk?.remoteState() ?: RemoteState.Private
        val block = when {
            state != RemoteState.Live -> state
            tablet == null || tablet.asleep() -> RemoteState.Private
            !kioskInFront && appInFront?.let(tablet::mayShow) != true -> RemoteState.Private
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
                val reply = try {
                    kiosk.report(session, state, picture, rotation(kiosk), waitMs, jpeg)
                } catch (e: Exception) {
                    if (e !is IOException && e !is JSONException) throw e
                    if (now() - heardMs >= LOST_MS) break
                    sent = null // it may not have arrived
                    delay(1_000)
                    continue
                }
                if (reply.ended) break
                heardMs = now()
                if (reply.commands.isNotEmpty()) usedMs = heardMs
                // An answer that was stuck on the way brings touches meant for a while ago.
                if (heardMs - askedMs < waitMs + STALE_MS) {
                    for (c in reply.commands) if (obey(c, kiosk, tablet, shown)) used = true
                }
                if (now() - usedMs >= IDLE_MS) break
                delay((paceMs - (now() - beganMs)).coerceAtLeast(0))
            }
        } finally {
            tablet?.pill(null, 0)
            if (used && !exited) {
                withContext(NonCancellable) {
                    kiosk.closeSettings()
                    bringBack(kiosk)
                }
            }
        }
    }

    private fun rotation(kiosk: RemoteKiosk) = if (kioskInFront) kiosk.rotation else 0

    /** Do what the admin did, if the screen they did it to is still there. True when it may have changed
     *  something that has to be put back. */
    private suspend fun obey(c: RemoteCommand, kiosk: RemoteKiosk, tablet: TabletScreen, shown: Map<Int, Shown>): Boolean {
        if (c.kind == "stay") return false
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
        kiosk.remoteTouch(true)
        try {
            act(c, kiosk, tablet, seen.size)
        } finally {
            kiosk.remoteTouch(false)
        }
        return true
    }

    private suspend fun act(c: RemoteCommand, kiosk: RemoteKiosk, tablet: TabletScreen, size: TabletScreen.Size) {
        when (c.kind) {
            "tap" -> {
                val (x, y) = pixel(c.x, c.y, size)
                tablet.stroke(x, y, x, y, TAP_MS)
            }
            "drag" -> {
                val (x, y) = pixel(c.x, c.y, size)
                val (x2, y2) = pixel(c.x2, c.y2, size)
                tablet.stroke(x, y, x2, y2, c.ms.coerceIn(50, 1_000))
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
                "shade" -> tablet.closeShade()
                "settings" -> {
                    bringBack(kiosk)
                    if (kioskInFront && look() == RemoteState.Live) kiosk.openSettingsRemotely()
                }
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
        if (backWithin(2_000)) return
        // Something is still on top: a prompt goes away with Back, and Home is us on most kiosks.
        tablet?.press(TabletScreen.Key.Back)
        if (backWithin(1_000)) return
        if (tablet?.kioskIsHome() == true) tablet?.press(TabletScreen.Key.Home)
    }

    private suspend fun backWithin(ms: Long): Boolean {
        val until = now() + ms
        while (!kioskInFront && now() < until) delay(100)
        return kioskInFront
    }

    /** Where 0..1 across the picture lies on the screen. */
    internal fun pixel(x: Double, y: Double, size: TabletScreen.Size): Pair<Float, Float> =
        (x.coerceIn(0.0, 1.0) * (size.width - 1)).toFloat() to (y.coerceIn(0.0, 1.0) * (size.height - 1)).toFloat()

    /** How long a screen must have been allowed before it is shown again. */
    const val CALM_MS = 1_500L
    const val TAP_MS = 60L

    /** The server ends a session by these too; the tablet doesn't depend on it to. */
    const val LOST_MS = 15_000L
    const val IDLE_MS = 5 * 60_000L + 15_000L
    private const val STALE_MS = 3_000L
}
