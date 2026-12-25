// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk.kiosk

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.annotation.SuppressLint
import android.app.KeyguardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.hardware.display.DisplayManager
import android.os.Build
import android.provider.Settings
import android.util.DisplayMetrics
import android.view.Display
import android.view.Gravity
import android.view.KeyEvent
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.inputmethod.EditorInfo
import android.widget.TextView
import androidx.annotation.RequiresApi
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import kotlin.coroutines.resume
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.openmasjidos.kiosk.R

/**
 * The kiosk's one accessibility service, with two jobs a plain app cannot do: it closes the notification
 * shade on a locked kiosk, and it is the eyes and hands of the remote screen ([RemoteScreen], which
 * decides WHETHER anything may be seen or touched; this class only does as it is told).
 *
 * THE CLASS NAME MUST NOT CHANGE. Android remembers the permission by it, so another name would switch
 * the service off on every tablet that has it on.
 *
 * It NEVER reads what is on the screen: `canRetrieveWindowContent` is false, so Android gives it no text,
 * no fields and no window contents, only which app has just come to the front. For full tablet control it
 * can TYPE (`flagInputMethodEditor`), as a keyboard does. That also offers a way to read the box being typed
 * in (`getSurroundingText`): never call it.
 *
 * The shade: a tiny OPT-IN accessibility service that closes the notification shade the instant it opens, so a
 * soft kiosk (no device owner) can't have its shade / quick-settings pulled down. This is the one
 * thing a plain app CANNOT do from its own window — only an accessibility service may dismiss the
 * shade — which is why it's a separate, user-enabled component (Settings → Accessibility).
 *
 * It does NOTHING unless (1) the volunteer has enabled it in Accessibility settings AND (2) the
 * kiosk is actively locked ([ShadeGuard.active] — set true only while a PAIRED kiosk is running, and
 * false during a maintenance excursion / update / exit), so it never fights the shade on the pairing
 * screen or after the maintainer has left the kiosk.
 *
 * ON A NON-DEVICE-OWNER TABLET THIS IS THE ONLY THING THAT CLOSES THE SHADE. The comment here used
 * to call it "belt-and-braces", on the grounds that screen pinning already blocked the shade — but
 * pinning was removed in 0.11.0 (it silently forbade launching Android Settings, the permission
 * prompts and the self-updater). Android gives an ordinary app no way to remove the status bar, so
 * on the soft tier the choice is this service or a shade that opens. Device owner (Lock Task) still
 * removes the bar outright and does not need it.
 */
class ShadeGuardService : AccessibilityService(), TabletScreen {

    override fun onServiceConnected() {
        super.onServiceConnected()
        RemoteScreen.tablet = this
    }

    override fun onUnbind(intent: Intent?): Boolean {
        gone()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        gone()
        worker.shutdown()
        super.onDestroy()
    }

    private fun gone() {
        pill(null, 0)
        if (RemoteScreen.tablet === this) RemoteScreen.tablet = null
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null) return
        if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            event.packageName?.toString()?.let(::noteApp)
            if (event.packageName?.contains("systemui", ignoreCase = true) == true) RemoteScreen.shadeMoved()
        }
        if (!ShadeGuard.active) return
        // Only react to the system UI (the shade lives there). Different OEMs may name it slightly
        // differently, so match on the "systemui" substring rather than an exact package.
        val pkg = event.packageName?.toString() ?: return
        if (!pkg.contains("systemui", ignoreCase = true)) return
        if (event.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED &&
            event.eventType != AccessibilityEvent.TYPE_WINDOWS_CHANGED
        ) {
            return
        }
        closeShade()
    }

    override fun closeShade() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            // API 31+: the dedicated, supported action.
            runCatching { performGlobalAction(GLOBAL_ACTION_DISMISS_NOTIFICATION_SHADE) }
        } else {
            // Pre-31 has no accessibility action for this. Best-effort legacy collapse via reflection
            // (restricted on many builds — wrapped so it can never throw); the shade otherwise relies
            // on screen pinning being active.
            runCatching {
                val sb = getSystemService("statusbar")
                val cls = Class.forName("android.app.StatusBarManager")
                cls.getMethod("collapsePanels").invoke(sb)
            }
        }
    }

    override fun onInterrupt() { /* nothing to do */ }

    // ---- The remote screen ----

    /** The bars, the shade, a keyboard and our own notice stand on top of an app without being one. */
    private fun noteApp(app: String) {
        val keyboard = Settings.Secure.getString(contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD).orEmpty().substringBefore('/')
        if (app != packageName && app != "com.android.systemui" && app != keyboard) RemoteScreen.appInFront(app)
    }

    /** Whatever this tablet's Android calls its settings, plus its launcher (Home and Recents). */
    private val settingsApps: Set<String> by lazy {
        val screens = listOf(
            Settings.ACTION_SETTINGS, Settings.ACTION_WIFI_SETTINGS, Settings.ACTION_BLUETOOTH_SETTINGS,
            Settings.ACTION_LOCATION_SOURCE_SETTINGS, Settings.ACTION_ACCESSIBILITY_SETTINGS, Settings.ACTION_HOME_SETTINGS,
        ).map { Intent(it) } + Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
        screens.flatMap { packageManager.queryIntentActivities(it, PackageManager.MATCH_DEFAULT_ONLY) }
            .mapTo(mutableSetOf("com.android.settings")) { it.activityInfo.packageName }
    }

    override fun mayShow(app: String) = app in settingsApps || isPrompt(app)

    /** Permission prompts, the installer, and Android's own "open with". */
    override fun isPrompt(app: String) =
        app == "android" || app.endsWith(".permissioncontroller") || app.endsWith(".packageinstaller")

    override fun kioskIsHome() = isDefaultHome(this) == true

    override fun alwaysComesBack() = kioskIsHome() || KioskController.isDeviceOwner(this)

    override fun nameOf(app: String) =
        runCatching { packageManager.getApplicationLabel(packageManager.getApplicationInfo(app, 0)).toString() }.getOrDefault(app)

    override fun asleep() = getSystemService(KeyguardManager::class.java).isKeyguardLocked

    /** The real screen: pictures and touches both use it. The kiosk only draws ITSELF turned (RotatedRoot). */
    override fun size(): TabletScreen.Size {
        val metrics = DisplayMetrics()
        @Suppress("DEPRECATION") // its replacement needs a window
        getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(metrics)
        return TabletScreen.Size(metrics.widthPixels, metrics.heightPixels)
    }

    private val worker = Executors.newSingleThreadExecutor()

    override suspend fun picture(): TabletScreen.Shot? =
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) null else withTimeoutOrNull(3_000) { capture() }

    @RequiresApi(Build.VERSION_CODES.R)
    private suspend fun capture(): TabletScreen.Shot? = suspendCancellableCoroutine { wait ->
        val callback = object : TakeScreenshotCallback {
            override fun onSuccess(screenshot: ScreenshotResult) = wait.resume(runCatching { toJpeg(screenshot) }.getOrNull())
            override fun onFailure(errorCode: Int) = wait.resume(null)
        }
        runCatching { takeScreenshot(Display.DEFAULT_DISPLAY, worker, callback) }.onFailure { if (wait.isActive) wait.resume(null) }
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private fun toJpeg(shot: ScreenshotResult): TabletScreen.Shot? = shot.hardwareBuffer.use { buffer ->
        val full = Bitmap.wrapHardwareBuffer(buffer, shot.colorSpace)?.copy(Bitmap.Config.ARGB_8888, false) ?: return null
        val scale = minOf(1f, LONGEST_SIDE / maxOf(full.width, full.height))
        val small = Bitmap.createScaledBitmap(full, (full.width * scale).toInt(), (full.height * scale).toInt(), true)
        val out = ByteArrayOutputStream()
        small.compress(Bitmap.CompressFormat.JPEG, 60, out)
        TabletScreen.Shot(out.toByteArray(), TabletScreen.Size(full.width, full.height))
    }

    // Not cancellable: between its two parts the finger is still down.
    override suspend fun stroke(x: Float, y: Float, x2: Float, y2: Float, ms: Long) = withContext(NonCancellable) {
        val path = Path().apply { moveTo(x, y); lineTo(x2, y2) }
        val moves = x != x2 || y != y2
        val move = GestureDescription.StrokeDescription(path, 0, ms, moves)
        // Lifted while moving, it would send a list rolling on: past what the admin aimed at, and swallowing taps.
        if (gesture(move) && moves) {
            gesture(move.continueStroke(Path().apply { moveTo(x2, y2); lineTo(x2, y2) }, 0, REST_MS, false))
        }
    }

    /** False when Android didn't do it, or something else touched the screen meanwhile. */
    private suspend fun gesture(stroke: GestureDescription.StrokeDescription): Boolean = withTimeoutOrNull(stroke.duration + 1_000) {
        suspendCancellableCoroutine { wait ->
            val done = object : GestureResultCallback() {
                override fun onCompleted(gesture: GestureDescription?) { if (wait.isActive) wait.resume(true) }
                override fun onCancelled(gesture: GestureDescription?) { if (wait.isActive) wait.resume(false) }
            }
            if (!dispatchGesture(GestureDescription.Builder().addStroke(stroke).build(), done, null)) wait.resume(false)
        }
    } ?: false

    override fun press(key: TabletScreen.Key) {
        performGlobalAction(
            when (key) {
                TabletScreen.Key.Back -> GLOBAL_ACTION_BACK
                TabletScreen.Key.Home -> GLOBAL_ACTION_HOME
                TabletScreen.Key.Recents -> GLOBAL_ACTION_RECENTS
                TabletScreen.Key.Notifications -> GLOBAL_ACTION_NOTIFICATIONS
                TabletScreen.Key.QuickSettings -> GLOBAL_ACTION_QUICK_SETTINGS
            },
        )
    }

    override fun canType() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU

    override fun type(text: String) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) inputMethod?.currentInputConnection?.commitText(text, 1, null)
    }

    /** What the keyboard's own Enter would do here: Search, Go, Next… or a new line. */
    override fun enter() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val options = inputMethod?.currentInputEditorInfo?.imeOptions ?: 0
        val action = options and EditorInfo.IME_MASK_ACTION
        val none = action == EditorInfo.IME_ACTION_UNSPECIFIED || action == EditorInfo.IME_ACTION_NONE
        if (none || options and EditorInfo.IME_FLAG_NO_ENTER_ACTION != 0) strike(KeyEvent.KEYCODE_ENTER)
        else inputMethod?.currentInputConnection?.performEditorAction(action)
    }

    override fun backspace() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) strike(KeyEvent.KEYCODE_DEL)
    }

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private fun strike(code: Int) {
        val box = inputMethod?.currentInputConnection ?: return
        box.sendKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, code))
        box.sendKeyEvent(KeyEvent(KeyEvent.ACTION_UP, code))
    }

    private var pill: Pill? = null

    override fun pill(watched: Boolean?, rotation: Int) {
        if (watched == pill?.watched && rotation == (pill?.turn ?: 0)) return
        val windows = getSystemService(WindowManager::class.java)
        pill?.let { runCatching { windows.removeView(it) } }
        pill = null
        if (watched == null) return
        val gravity = when (rotation) { // the top right corner of what the kiosk draws
            90 -> Gravity.BOTTOM or Gravity.RIGHT
            180 -> Gravity.BOTTOM or Gravity.LEFT
            270 -> Gravity.TOP or Gravity.LEFT
            else -> Gravity.TOP or Gravity.RIGHT
        }
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                // The kiosk keeps the screen on only while it is in front itself.
                WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON,
            PixelFormat.TRANSLUCENT,
        ).apply { this.gravity = gravity }
        val view = Pill(watched, rotation)
        if (runCatching { windows.addView(view, params) }.isSuccess) pill = view
    }

    /** The notice, turned the way the kiosk is, so it reads upright to whoever stands there. */
    @SuppressLint("AppCompatCustomView", "ViewConstructor")
    private inner class Pill(val watched: Boolean, val turn: Int) : TextView(this) {
        init {
            setText(if (watched) R.string.remote_pill else R.string.remote_pill_paused)
            textSize = 13f
            setTextColor(Color.WHITE)
            val pad = (8 * resources.displayMetrics.density).toInt()
            setPadding(pad * 2, pad / 2, pad * 2, pad / 2)
            background = GradientDrawable().apply { cornerRadius = pad * 2f; setColor(if (watched) 0xFFB91C1C.toInt() else 0xFF374151.toInt()) }
        }

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            super.onMeasure(MeasureSpec.UNSPECIFIED, MeasureSpec.UNSPECIFIED)
            if (turn % 180 != 0) setMeasuredDimension(measuredHeight, measuredWidth)
        }

        override fun onDraw(canvas: Canvas) {
            val text = layout ?: return
            canvas.save()
            canvas.rotate(turn.toFloat(), width / 2f, height / 2f)
            canvas.translate((width - text.width) / 2f, (height - text.height) / 2f)
            paint.color = currentTextColor
            text.draw(canvas)
            canvas.restore()
        }
    }

    private companion object {
        const val LONGEST_SIDE = 1280f
        const val REST_MS = 100L
    }
}

/** Cross-component flag telling [ShadeGuardService] when to guard the shade. Set by KioskController:
 *  true only while a PAIRED kiosk is actively locked; false on the pairing screen and during any
 *  maintenance excursion / update / exit, so the maintainer (and a revoked tablet) can use the shade
 *  normally. In-memory only. */
object ShadeGuard {
    @Volatile
    var active: Boolean = false
}
