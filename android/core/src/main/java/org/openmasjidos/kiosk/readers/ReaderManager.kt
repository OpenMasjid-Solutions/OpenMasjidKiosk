// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk.readers

import android.content.Context
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import com.stripe.stripeterminal.Terminal
import com.stripe.stripeterminal.external.callable.Callback
import com.stripe.stripeterminal.external.callable.Cancelable
import com.stripe.stripeterminal.external.callable.ConnectionTokenCallback
import com.stripe.stripeterminal.external.callable.ConnectionTokenProvider
import com.stripe.stripeterminal.external.callable.DiscoveryListener
import com.stripe.stripeterminal.external.callable.MobileReaderListener
import com.stripe.stripeterminal.external.callable.ReaderCallback
import com.stripe.stripeterminal.external.callable.TerminalListener
import com.stripe.stripeterminal.external.models.BatteryStatus
import com.stripe.stripeterminal.external.models.ConnectionConfiguration.BluetoothConnectionConfiguration
import com.stripe.stripeterminal.external.models.ConnectionConfiguration.UsbConnectionConfiguration
import com.stripe.stripeterminal.external.models.ConnectionStatus
import com.stripe.stripeterminal.external.models.ConnectionTokenException
import com.stripe.stripeterminal.external.models.DisconnectReason
import com.stripe.stripeterminal.external.models.DiscoveryConfiguration.BluetoothDiscoveryConfiguration
import com.stripe.stripeterminal.external.models.DiscoveryConfiguration.UsbDiscoveryConfiguration
import com.stripe.stripeterminal.external.models.PaymentStatus
import com.stripe.stripeterminal.external.models.Reader
import com.stripe.stripeterminal.external.models.ReaderDisplayMessage
import com.stripe.stripeterminal.external.models.ReaderInputOptions
import com.stripe.stripeterminal.external.models.ReaderSoftwareUpdate
import com.stripe.stripeterminal.external.models.TerminalErrorCode
import com.stripe.stripeterminal.external.models.TerminalException
import com.stripe.stripeterminal.log.LogLevel
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.openmasjidos.kiosk.net.KioskRepository

/** How the tablet talks to the reader. Simulated (Stripe's built-in mock reader, no hardware) is
 *  unreachable today: nothing selects it, and the Test reader was removed from the maintenance
 *  picker. Its branches are kept until the maintainer decides whether to remove it. */
enum class ReaderTransport { Bluetooth, Usb, Simulated }

/** Coarse connection state for the maintenance UI + heartbeat. */
enum class ReaderConn { NotConnected, Discovering, Connecting, Connected, Updating, Error }

/** A reader the UI can list and pick (the real [Reader] is held internally by serial). */
data class DiscoveredReader(val serial: String, val label: String)

/** Immutable snapshot the maintenance screen renders. */
data class ReaderUiState(
    val transport: ReaderTransport = ReaderTransport.Bluetooth,
    val conn: ReaderConn = ReaderConn.NotConnected,
    val discovered: List<DiscoveredReader> = emptyList(),
    val connectedLabel: String? = null,
    val battery: Int? = null,          // 0..100
    val charging: Boolean? = null,
    val updateProgress: Int? = null,   // 0..100 while an update installs
    val updateAvailable: Boolean = false,
    val error: String? = null,
    // Reader prompt text ("Tap or insert your card", …). Set by the reader listener during a
    // collect; cleared by [ReaderManager.clearPrompt] when the donation flow ends.
    val prompt: String? = null,
)

/** What the heartbeat reports to the server ({@code readerStatus/readerSerial/readerBattery}). */
data class ReaderStatusSnapshot(val status: String, val serial: String?, val battery: Int?)

/**
 * The single owner of all Stripe Terminal SDK interaction (M2 reader over Bluetooth AND USB; the
 * simulated-reader branches remain but nothing selects them — see [ReaderTransport]). Isolating every
 * Terminal call here keeps the SDK's surface in one place and off the rest of the app.
 *
 * A process singleton because [Terminal] itself is a singleton: the maintenance UI and the
 * background heartbeat both read the current reader status from here.
 *
 * SECURITY: the only Stripe credential this ever holds is a short-lived **connection token**,
 * fetched server-side via [KioskRepository.getConnectionToken] (which mints it from the secret key
 * that never leaves the server). Card data is handled entirely by the reader + SDK; our code never
 * sees a PAN.
 */
object ReaderManager {

    private val _state = MutableStateFlow(ReaderUiState())
    val state: StateFlow<ReaderUiState> = _state.asStateFlow()

    /** The repository the connection-token provider calls. Set on first init. */
    @Volatile private var repo: KioskRepository? = null
    /** App context, kept so the auto-connect path can check its own runtime permissions. */
    @Volatile private var appContext: Context? = null
    /** Log the "needs location permission" warning only once, not every retry. */
    private var loggedPermWarning = false
    /** Fire-and-forget scope for persisting the remembered reader (so boot can reconnect it). */
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** Readers from the current discovery round, kept so [connect] can resolve a serial → Reader. */
    private var lastDiscovered: List<Reader> = emptyList()
    private var discoveryCancelable: Cancelable? = null
    /** The scan running now was started by a person, and has no time limit of its own. */
    private var manualScan = false
    private var connectedSerial: String? = null
    /** Which transport the current/last connection used — drives whether a drop auto-reconnects. */
    @Volatile private var connectedTransport: ReaderTransport? = null

    // ---- Auto-connect: keep the kiosk's reader connected with no interaction --------------------
    // A USB reader is plug-and-play (connect the one that's attached). A Bluetooth reader, once the
    // admin connects it in settings, is REMEMBERED (by serial) and gets the same treatment: connect
    // it on boot and reconnect it whenever it drops. The remembered choice is persisted so a reboot
    // reconnects the right reader.
    @Volatile private var autoEnabled = false
    @Volatile private var autoTransport: ReaderTransport = ReaderTransport.Usb
    @Volatile private var autoSerial: String? = null // Bluetooth: the specific reader to reconnect
    @Volatile private var autoLocationId = ""
    @Volatile private var autoConnecting = false // guards against double-connecting within a round
    private var autoFailures = 0                  // for reconnect backoff after repeated failures
    private val mainHandler = Handler(Looper.getMainLooper())
    private val reconnectRunnable = Runnable { tryAutoConnect() }

    // ---- Reader health watchdog -------------------------------------------------------------------
    // Callbacks (onDisconnect / onReaderReconnectFailed / connect onFailure) drive most reconnects,
    // but a reader can also drop SILENTLY (a cable brown-out, a BLE stack hiccup, the app returning
    // from background) without any callback firing — leaving a kiosk that looks fine but can't take a
    // card. A cheap periodic watchdog is the backstop: every HEALTH_CHECK_MS it reconciles our state
    // with the SDK's ground truth and, if auto-connect is on and nothing is connected, kicks a fresh
    // reconnect. This is what makes the reader "always connect + regular checks".
    @Volatile private var healthChecksStarted = false
    private const val HEALTH_CHECK_MS = 45_000L // background reader reconciliation cadence
    private val healthCheckRunnable = object : Runnable {
        override fun run() {
            runCatching { healthCheck() }
            mainHandler.postDelayed(this, HEALTH_CHECK_MS)
        }
    }

    /** Bumped on every scan start AND every cancel. A discovery round's listener/callback captures
     *  its generation and ignores late events once a newer round (or a cancel/connect) has moved on,
     *  so a stale onFailure can't clobber a fresh Discovering/Connecting state. */
    private var discoveryGen = 0

    /** Bumped by [reset]. Work begun for one pairing checks it, so it can't finish under the next. */
    @Volatile private var epoch = 0

    // ---- Initialisation ----------------------------------------------------------------

    /** Idempotently create the Terminal instance. Safe to call from the main thread; it does not
     *  fetch a token or touch Bluetooth until discovery/connect actually runs. */
    fun ensureInitialized(context: Context, repository: KioskRepository) {
        repo = repository
        appContext = context.applicationContext
        if (Terminal.isInitialized()) return
        Terminal.init(
            context.applicationContext,
            LogLevel.ERROR,
            connectionTokenProvider,
            terminalListener,
            null,
        )
    }

    /**
     * Which campaign the NEXT connection token should be scoped to ('' = the primary account).
     *
     * A Terminal reader is registered to one Stripe account, and the token is what binds it. The SDK
     * asks for a token on its own schedule, so the campaign has to be parked here for the provider to
     * pick up rather than passed in — see [registerFor].
     */
    @Volatile private var tokenCampaignId: String = ""

    /** The Stripe account the reader is CURRENTLY registered to, as the server reported it. */
    @Volatile private var registeredAccountId: String? = null

    private val connectionTokenProvider = object : ConnectionTokenProvider {
        override fun fetchConnectionToken(callback: ConnectionTokenCallback) {
            val r = repo
            if (r == null) {
                callback.onFailure(ConnectionTokenException("Reader isn’t set up yet."))
                return
            }
            scope.launch {
                val started = epoch
                // The SDK can't be shut down, and it retries a refused token every few seconds. So once
                // a device has been unpaired, hold the request until there is a server to ask.
                withTimeoutOrNull(UNPAIRED_TOKEN_WAIT_MS) { r.pairing.first { it != null } }
                try {
                    val ct = r.getConnectionToken(tokenCampaignId)
                    check(started == epoch) { "unpaired while the token was on its way" }
                    registeredAccountId = ct.accountId
                    r.log("info", "reader_token_ok")
                    callback.onSuccess(ct.secret)
                } catch (e: Exception) {
                    // Surfaces the SERVER's reason (e.g. "Payments aren't set up yet.") in Devices → Logs,
                    // which is the usual cause of "the reader won't connect".
                    val why = e.message ?: "server unreachable"
                    r.log("error", "reader_token_failed", why)
                    // No `why` in the exception itself: the SDK hands this text back inside the
                    // TerminalException it raises, and the reason is already logged one line up. What a
                    // volunteer reads is chosen by friendly() from the error CODE, never from this text.
                    callback.onFailure(ConnectionTokenException("Couldn’t reach your masjid’s server to set up the reader.", e))
                }
            }
        }
    }

    private const val UNPAIRED_TOKEN_WAIT_MS = 60_000L

    private val terminalListener = object : TerminalListener {
        override fun onConnectionStatusChange(status: ConnectionStatus) {
            if (status == ConnectionStatus.NOT_CONNECTED) {
                connectedSerial = null
                _state.update { it.copy(conn = ReaderConn.NotConnected, connectedLabel = null, battery = null) }
            }
        }

        // Not needed: PaymentController follows each payment through its own collect/confirm callbacks.
        override fun onPaymentStatusChange(status: PaymentStatus) { }
    }

    // ---- Discovery ---------------------------------------------------------------------

    /** Start scanning for readers over [transport]. Callers must have already obtained the needed
     *  runtime permissions (see [org.openmasjidos.kiosk.readers.readerPermissions]). When [auto] is
     *  true (USB startup path), the first reader found is connected automatically with no UI. */
    fun startDiscovery(transport: ReaderTransport, auto: Boolean = false) {
        if (!Terminal.isInitialized()) {
            _state.update { it.copy(error = "The card reader is still starting up. Wait a moment, then try again.") }
            return
        }
        // Don't disturb an in-flight connect/update — the admin would see a confusing bounce.
        if (_state.value.conn == ReaderConn.Connecting || _state.value.conn == ReaderConn.Updating) return
        cancelDiscovery()
        lastDiscovered = emptyList()
        autoConnecting = false
        manualScan = !auto
        val gen = ++discoveryGen
        repo?.log("info", "reader_scan_start", if (auto) "${transport.name.lowercase()} (auto)" else transport.name.lowercase())
        _state.update {
            it.copy(transport = transport, conn = ReaderConn.Discovering, discovered = emptyList(), error = null)
        }
        // Manual scans run until stopped (timeout 0); the auto-scan is time-bounded so it ends (and
        // goes idle) instead of "looking forever". 30s gives a sleepy/slow-advertising Bluetooth M2
        // enough time to be found on each auto attempt (the health watchdog retries every 45s anyway).
        val timeout = if (auto) 30 else 0
        val config = when (transport) {
            ReaderTransport.Bluetooth -> BluetoothDiscoveryConfiguration(timeout, isSimulated = false)
            ReaderTransport.Simulated -> BluetoothDiscoveryConfiguration(timeout, isSimulated = true)
            ReaderTransport.Usb -> UsbDiscoveryConfiguration(timeout, isSimulated = false)
        }
        var lastLoggedCount = -1
        // Listener + completion callback both capture `gen` and no-op once superseded.
        val listener = object : DiscoveryListener {
            override fun onUpdateDiscoveredReaders(readers: List<Reader>) {
                if (gen != discoveryGen) return
                lastDiscovered = readers
                if (readers.size != lastLoggedCount) {
                    lastLoggedCount = readers.size
                    repo?.log("info", "reader_found", "${readers.size} reader(s)")
                }
                _state.update {
                    it.copy(discovered = readers.map { r -> DiscoveredReader(r.serialNumber ?: "", labelFor(r)) })
                }
                // Auto path: connect once, with no interaction. USB connects the attached reader;
                // Bluetooth connects the remembered one (by serial) so we don't grab a stranger's.
                if (auto && !autoConnecting && autoLocationId.isNotBlank()) {
                    val target = autoSerial?.takeIf { it.isNotBlank() }
                        ?.let { s -> readers.firstOrNull { it.serialNumber == s } }
                        ?: if (transport == ReaderTransport.Usb) readers.firstOrNull() else null
                    if (target != null) {
                        autoConnecting = true
                        repo?.log("info", "reader_auto_connect", target.serialNumber ?: "")
                        connectReaderInternal(target, autoLocationId, transport)
                    }
                }
            }
        }
        discoveryCancelable = Terminal.getInstance().discoverReaders(
            config,
            listener,
            object : Callback {
                override fun onSuccess() {
                    // Discovery ended. For the timed USB auto-scan, if nothing connected, drop back to
                    // idle rather than sitting on "Discovering" forever (don't re-loop — a disconnect
                    // or a config change is what re-arms it).
                    if (gen == discoveryGen && auto && !autoConnecting && _state.value.conn == ReaderConn.Discovering) {
                        _state.update { it.copy(conn = ReaderConn.NotConnected) }
                    }
                }
                override fun onFailure(e: TerminalException) {
                    if (gen != discoveryGen) return
                    repo?.log("error", "reader_scan_failed", "${e.errorCode} · ${e.errorMessage}")
                    _state.update { it.copy(conn = ReaderConn.Error, error = friendly(e)) }
                    if (auto && autoEnabled) scheduleReconnect(fresh = false)
                }
            },
        )
    }

    fun stopDiscovery() {
        val wasDiscovering = _state.value.conn == ReaderConn.Discovering
        cancelDiscovery()
        if (wasDiscovering) {
            _state.update { it.copy(conn = ReaderConn.NotConnected) }
        }
    }

    /** Nobody is looking at the reader screen any more: end a scan they left running, which would
     *  otherwise go on for good and keep the kiosk's own reader from reconnecting. */
    fun endManualScan() {
        if (!manualScan || _state.value.conn != ReaderConn.Discovering) return
        stopDiscovery()
        retryAutoConnect()
    }

    private fun cancelDiscovery() {
        discoveryGen++ // invalidate any in-flight round's listener/callback
        discoveryCancelable?.let { c ->
            runCatching {
                if (!c.isCompleted) c.cancel(object : Callback {
                    override fun onSuccess() {}
                    override fun onFailure(e: TerminalException) {}
                })
            }
        }
        discoveryCancelable = null
    }

    /** Cancel any in-flight discovery and invoke [onDone] only AFTER it has actually stopped (plus a
     *  small settle delay so the BLE stack is quiet), with a hard fallback so we never hang. Used
     *  before connect — connecting while a scan is still tearing down drops the reader. */
    private fun cancelDiscoveryThen(onDone: () -> Unit) {
        discoveryGen++ // invalidate any in-flight round's listener/callback
        val c = discoveryCancelable
        discoveryCancelable = null
        var done = false
        val finish = {
            if (!done) {
                done = true
                onDone()
            }
        }
        if (c == null || c.isCompleted) {
            mainHandler.postDelayed({ finish() }, 250)
            return
        }
        runCatching {
            c.cancel(object : Callback {
                override fun onSuccess() { mainHandler.postDelayed({ finish() }, 250) }
                override fun onFailure(e: TerminalException) { mainHandler.postDelayed({ finish() }, 250) }
            })
        }.onFailure { mainHandler.postDelayed({ finish() }, 250) }
        // Hard fallback: proceed even if the cancel callback never fires.
        mainHandler.postDelayed({ finish() }, 1_500)
    }

    /** Surface a message on the reader card (used by the UI when a permission is denied). */
    fun reportError(message: String) = _state.update { it.copy(error = message) }

    // ---- Connect / disconnect ----------------------------------------------------------

    /** Connect the discovered reader with [serial] to [locationId] (Terminal readers must belong
     *  to a Location — configured in Admin → Payments and pushed to the kiosk in its config). Used
     *  by the manual (Bluetooth) settings flow; auto-connect uses [enableAutoConnect]. A successful
     *  connect here is remembered so the reader auto-reconnects on boot + on drop. */
    fun connect(serial: String, locationId: String) {
        if (locationId.isBlank()) {
            _state.update { it.copy(error = "No card-reader location set. Ask an admin to finish Payments setup.") }
            return
        }
        val reader = lastDiscovered.firstOrNull { it.serialNumber == serial }
        if (reader == null) {
            _state.update { it.copy(error = "That reader is no longer nearby. Scan again.") }
            return
        }
        manualConnectRetries = 0 // fresh admin-initiated connect gets a full retry budget
        connectReaderInternal(reader, locationId, _state.value.transport, manual = true)
    }

    /** Shared connect: used by the manual picker and the USB/BLE auto-connect path.
     *
     *  IMPORTANT: we FULLY STOP discovery and wait for it to finish BEFORE calling connectReader.
     *  Connecting to the M2 while a BLE scan is still tearing down is the textbook trigger for
     *  "Bluetooth unexpectedly disconnected during operation" (Stripe issue #83/#348), and it's
     *  deterministic because the old code canceled fire-and-forget and connected on the next line.
     *  We also re-bind to the FRESHEST discovered object for this serial (Stripe: never connect a
     *  stale reader object). */
    private fun connectReaderInternal(reader: Reader, locationId: String, transport: ReaderTransport, manual: Boolean = false) {
        repo?.log("info", "reader_connect_start", reader.serialNumber ?: "")
        _state.update { it.copy(conn = ReaderConn.Connecting, error = null) }
        manualScan = false // found: a retry from here on is ours, and short
        val targetSerial = reader.serialNumber
        val started = epoch
        cancelDiscoveryThen {
            if (started != epoch) return@cancelDiscoveryThen // unpaired meanwhile
            // Re-resolve to the newest object for this serial (discovery may have re-reported it).
            val fresh = targetSerial?.let { s -> lastDiscovered.firstOrNull { it.serialNumber == s } } ?: reader
            doConnectReader(fresh, locationId, transport, manual)
        }
    }

    private fun doConnectReader(reader: Reader, locationId: String, transport: ReaderTransport, manual: Boolean) {
        // SDK 5.6.0 names the reader-listener param per transport (both take a MobileReaderListener).
        val config = if (transport == ReaderTransport.Usb) {
            UsbConnectionConfiguration(locationId, autoReconnectOnUnexpectedDisconnect = true, usbReaderListener = readerListener)
        } else {
            BluetoothConnectionConfiguration(locationId, autoReconnectOnUnexpectedDisconnect = true, bluetoothReaderListener = readerListener)
        }
        val started = epoch
        Terminal.getInstance().connectReader(
            reader,
            config,
            object : ReaderCallback {
                override fun onSuccess(reader: Reader) {
                    if (started != epoch) { releaseReader(); return } // unpaired while it was connecting
                    connectedSerial = reader.serialNumber
                    connectedTransport = transport
                    autoConnecting = false
                    autoFailures = 0
                    manualConnectRetries = 0
                    repo?.log("info", "reader_connected", reader.serialNumber ?: "")
                    // Remember this reader (real transports only, not the test reader) so it auto-
                    // reconnects on drop and on boot — Bluetooth is tracked by serial, USB by "attached".
                    if (transport != ReaderTransport.Simulated) {
                        autoEnabled = true
                        autoTransport = transport
                        autoSerial = if (transport == ReaderTransport.Bluetooth) reader.serialNumber else null
                        autoLocationId = locationId
                        val r = repo
                        scope.launch { runCatching { r?.saveLastReader(transport.name, reader.serialNumber) } }
                    }
                    _state.update {
                        it.copy(conn = ReaderConn.Connected, connectedLabel = labelFor(reader), discovered = emptyList(), error = null)
                    }
                }

                override fun onFailure(e: TerminalException) {
                    if (started != epoch) return
                    autoConnecting = false
                    // Log the errorCode too (not just the message) so a BLUETOOTH_DISCONNECTED can be
                    // told apart from an update/location/permission failure in Devices → Logs.
                    repo?.log("error", "reader_connect_failed", "${e.errorCode} · ${e.errorMessage}")
                    // A first connect that drops with a transient Bluetooth error usually succeeds on a
                    // clean retry (fresh discovery, no stale object). Retry a couple of times before
                    // surfacing the error + operational guidance to the admin.
                    if (manual && isRetriableConnectError(e) && manualConnectRetries < MAX_MANUAL_CONNECT_RETRIES) {
                        manualConnectRetries++
                        repo?.log("warn", "reader_connect_retry", "attempt $manualConnectRetries")
                        _state.update { it.copy(conn = ReaderConn.Discovering, error = null) }
                        val serial = connectRetrySerial ?: reader.serialNumber
                        mainHandler.postDelayed(
                            { if (started == epoch) rediscoverAndConnect(serial, locationId, transport) },
                            2_000L * manualConnectRetries,
                        )
                        return
                    }
                    manualConnectRetries = 0
                    _state.update { it.copy(conn = ReaderConn.Error, error = friendly(e)) }
                    // Auto path: keep trying so the reader eventually comes up on its own (backoff).
                    if (autoEnabled && transport == autoTransport) scheduleReconnect(fresh = false)
                }
            },
        )
    }

    // The serial we're (re)trying to connect manually, so a retry can re-find it after a clean scan.
    @Volatile private var connectRetrySerial: String? = null
    @Volatile private var manualConnectRetries = 0
    private const val MAX_MANUAL_CONNECT_RETRIES = 2

    /** Retry a manual connect the clean way: run a fresh short discovery for [serial], then connect
     *  the newly-found object (never a cached one). Used after a transient Bluetooth connect drop. */
    private fun rediscoverAndConnect(serial: String?, locationId: String, transport: ReaderTransport) {
        if (serial.isNullOrBlank() || !Terminal.isInitialized()) {
            _state.update { it.copy(conn = ReaderConn.Error, error = "Couldn’t reach the reader. Scan again.") }
            return
        }
        if (Terminal.getInstance().connectedReader != null) return
        connectRetrySerial = serial
        cancelDiscoveryThen {
            val gen = ++discoveryGen
            _state.update { it.copy(conn = ReaderConn.Discovering, error = null) }
            val config = if (transport == ReaderTransport.Usb) UsbDiscoveryConfiguration(12, isSimulated = false)
            else BluetoothDiscoveryConfiguration(12, isSimulated = false)
            var connecting = false
            val listener = object : DiscoveryListener {
                override fun onUpdateDiscoveredReaders(readers: List<Reader>) {
                    if (gen != discoveryGen) return
                    lastDiscovered = readers
                    val target = readers.firstOrNull { it.serialNumber == serial }
                    if (target != null && !connecting) {
                        connecting = true
                        connectReaderInternal(target, locationId, transport, manual = true)
                    }
                }
            }
            discoveryCancelable = Terminal.getInstance().discoverReaders(config, listener, object : Callback {
                override fun onSuccess() {
                    if (gen == discoveryGen && !connecting && _state.value.conn == ReaderConn.Discovering) {
                        _state.update { it.copy(conn = ReaderConn.Error, error = "The reader didn’t answer. Move it closer, make sure it’s on, and try again.") }
                    }
                }
                override fun onFailure(e: TerminalException) {
                    if (gen != discoveryGen) return
                    repo?.log("error", "reader_scan_failed", "${e.errorCode} · ${e.errorMessage}")
                    _state.update { it.copy(conn = ReaderConn.Error, error = friendly(e)) }
                }
            })
        }
    }

    /** A connect drop we should retry cleanly (a transient Bluetooth teardown), vs a hard error we
     *  should surface (auth, location off, permission). */
    private fun isRetriableConnectError(e: TerminalException): Boolean {
        val s = "${e.errorCode} ${e.errorMessage}".lowercase()
        return "bluetooth" in s || "disconnect" in s || "unexpected" in s || "timeout" in s || "timed out" in s
    }

    /**
     * Turn on auto-connect for [transport] (USB = the attached reader; Bluetooth = the remembered
     * one, by [serial]): connect it now and reconnect it whenever it drops, with no UI. Called on
     * startup once a card-reader [locationId] is known (Payments set up). Safe to call repeatedly —
     * it no-ops when already connected/connecting.
     */
    fun enableAutoConnect(transport: ReaderTransport, serial: String?, locationId: String) {
        val changed = autoTransport != transport || autoSerial != serial || autoLocationId != locationId
        autoEnabled = true
        autoTransport = transport
        autoSerial = serial?.takeIf { it.isNotBlank() }
        autoLocationId = locationId
        if (changed) { autoFailures = 0; loggedPermWarning = false }
        startHealthChecks() // keep the reader connected with regular background checks
        tryAutoConnect()
    }

    /**
     * Make sure the reader is registered to the Stripe account a campaign settles to, re-registering
     * it if not. Returns true when the reader is connected and ready to take money for [campaignId].
     *
     * WHY THIS EXISTS. A Terminal reader belongs to ONE Stripe account: it is registered to a Location,
     * a Location belongs to an account, and a reader registered to account A is refused when asked to
     * collect a PaymentIntent belonging to account B. That is why a campaign settling elsewhere used to
     * be typed-entry only. Swapping accounts means genuinely re-registering: drop the connection, throw
     * away the cached credentials (they are the old account’s), and connect again with a token minted
     * for the new one.
     *
     * LAZY ON PURPOSE. Re-registering costs several seconds of Bluetooth work, so it happens at the
     * moment a donation actually starts on a campaign that needs it — never while a donor browses tabs.
     * The kiosk sits on the main campaign nearly all the time, and that path is untouched: same account,
     * already registered, this returns immediately without touching the reader.
     *
     * Unlike [disconnect] this keeps auto-connect and the remembered reader, because we intend to come
     * straight back — the only thing being discarded is which ACCOUNT it answers to.
     */
    suspend fun registerFor(campaignId: String, accountId: String, locationId: String): Boolean {
        val connected = _state.value.conn == ReaderConn.Connected
        if (connected && registeredAccountId == accountId) return true
        if (!connected) return false // nothing to re-register; the caller falls back to typed entry
        val serial = connectedSerial ?: autoSerial
        val transport = connectedTransport ?: autoTransport
        repo?.log("info", "reader_reregister", "account=" + accountId.ifBlank { "primary" })

        // Scope every token from here on to this campaign, THEN drop the old registration.
        tokenCampaignId = campaignId
        registeredAccountId = null
        // Wait for the SDK to actually let go — on ITS callback — before clearing credentials: they
        // belong to the old account, and clearing them while still connected is not honoured. This
        // used to set `Connecting` first and then wait for "not Connected", which was already true,
        // so it never waited — and that same `Connecting` made tryAutoConnect below bail out.
        val released = CompletableDeferred<Unit>()
        runCatching {
            Terminal.getInstance().disconnectReader(object : Callback {
                override fun onSuccess() { released.complete(Unit) }
                override fun onFailure(e: TerminalException) { released.complete(Unit) }
            })
        }.onFailure { released.complete(Unit) }
        withTimeoutOrNull(10_000) { released.await() }
        withTimeoutOrNull(3_000) { _state.first { it.conn != ReaderConn.Connected } }
        runCatching { Terminal.getInstance().clearCachedCredentials() }

        autoLocationId = locationId
        enableAutoConnect(transport, serial, locationId)
        val reconnected = withTimeoutOrNull(45_000) { _state.first { it.conn == ReaderConn.Connected } } != null
        // Ready only if it came back on a token minted for THIS account. The token provider records
        // the account of every token it fetches; a reconnect on cached credentials fetches none and
        // would still be the old account, so the donation must go to typed entry instead.
        val ok = reconnected && registeredAccountId == accountId
        if (!ok) repo?.log("warn", "reader_reregister_failed", "account=" + accountId.ifBlank { "primary" })
        return ok
    }

    /** Re-attempt auto-connect (e.g. after the location/Bluetooth permission was just granted). */
    fun retryAutoConnect() {
        autoFailures = 0
        loggedPermWarning = false
        tryAutoConnect()
    }

    /** Discovery needs runtime permission (location for USB; +Bluetooth on 31+). Device-owner setup
     *  grants it silently; a non-owner tablet is asked from the permission checklist or when scanning in
     *  settings. If it's still missing we must NOT start discovery (it would fail and spin a retry loop) — fail
     *  soft and wait to be re-armed by [retryAutoConnect]. */
    private fun hasAutoPermission(): Boolean {
        val ctx = appContext ?: return false
        return readerPermissions(autoTransport).all {
            ContextCompat.checkSelfPermission(ctx, it) == PackageManager.PERMISSION_GRANTED
        }
    }

    private fun tryAutoConnect() {
        if (!autoEnabled || autoLocationId.isBlank()) return
        if (!Terminal.isInitialized()) return
        if (Terminal.getInstance().connectedReader != null) return
        when (_state.value.conn) {
            ReaderConn.Connecting, ReaderConn.Updating, ReaderConn.Connected -> return
            // Don't hijack a manual scan the admin started in settings for a different transport.
            ReaderConn.Discovering -> if (_state.value.transport != autoTransport) return
            else -> Unit
        }
        if (!hasAutoPermission()) {
            // No permission yet → don't scan (and don't schedule a retry — that would loop forever).
            // Re-armed by retryAutoConnect() when the permission is granted, or on next config change.
            if (!loggedPermWarning) {
                loggedPermWarning = true
                repo?.log("warn", "reader_no_permission", "grant location/Bluetooth so the reader can connect")
            }
            return
        }
        startDiscovery(autoTransport, auto = true)
    }

    /** Start the periodic health watchdog (idempotent). Called once auto-connect is enabled. */
    private fun startHealthChecks() {
        if (healthChecksStarted) return
        healthChecksStarted = true
        mainHandler.postDelayed(healthCheckRunnable, HEALTH_CHECK_MS)
    }

    /** Periodic reconciliation against the SDK's ground truth (Terminal.connectedReader):
     *  - If the SDK is connected but our UI state drifted, correct it.
     *  - If the SDK is NOT connected, auto-connect is on, and we aren't already trying, kick a clean
     *    reconnect — this catches SILENT drops that fired no callback.
     *  Runs on the main thread; only touches state + posts to mainHandler. */
    private fun healthCheck() {
        if (!autoEnabled || autoLocationId.isBlank()) return
        if (!Terminal.isInitialized()) return
        val sdkConnected = runCatching { Terminal.getInstance().connectedReader != null }.getOrDefault(false)
        if (sdkConnected) {
            // Truly connected — heal any stale non-connected UI state (e.g. a missed reconnect-succeeded).
            if (_state.value.conn != ReaderConn.Connected && _state.value.conn != ReaderConn.Updating) {
                _state.update { it.copy(conn = ReaderConn.Connected, error = null) }
            }
            return
        }
        // Not connected. Don't disturb an attempt or a scan in progress, whichever kind of reader it is for:
        // a Bluetooth scan used to be ended here within 45s, as auto-connect is on USB until a reader is known.
        when (_state.value.conn) {
            ReaderConn.Connecting, ReaderConn.Updating, ReaderConn.Discovering -> return
            else -> Unit
        }
        // Heal a STALE non-connected UI state first: a silent drop can null the SDK's connectedReader
        // without firing onDisconnect, leaving conn == Connected. If we didn't reset it here,
        // tryAutoConnect()'s own `Connected -> return` guard would bail and the kiosk would sit showing
        // "Connected" forever while unable to take a card — the exact case this watchdog exists for.
        val prev = _state.value.conn
        if (prev != ReaderConn.NotConnected) {
            _state.update { it.copy(conn = ReaderConn.NotConnected, connectedLabel = null, battery = null) }
            repo?.log("warn", "reader_health_stale", "reader gone (was $prev) — reconnecting")
        }
        // Coalesce with any pending backoff reconnect and try now with a clean slate.
        mainHandler.removeCallbacks(reconnectRunnable)
        autoFailures = 0
        tryAutoConnect()
    }

    /** Schedule a reconnect. [fresh] (an unexpected drop) retries fast; repeated connect failures
     *  back off (1.5s → capped 30s) so a wedged reader can't spin a tight loop. */
    private fun scheduleReconnect(fresh: Boolean) {
        if (!autoEnabled) return
        autoFailures = if (fresh) 0 else (autoFailures + 1).coerceAtMost(4)
        val delay = (1_500L shl autoFailures).coerceAtMost(30_000L)
        mainHandler.removeCallbacks(reconnectRunnable)
        mainHandler.postDelayed(reconnectRunnable, delay)
    }

    fun disconnect() = release(forget = true)

    /**
     * Look for another reader. The connected one has to go first: Stripe connects one at a time, and
     * scanning over it would show a working reader as gone. A USB reader stays remembered, so it comes back
     * by itself when nothing else is chosen.
     */
    fun switchReader(transport: ReaderTransport) = release(forget = connectedTransport != ReaderTransport.Usb) {
        // A moment for the old reader's own "disconnected" event, which would otherwise end the new scan.
        mainHandler.postDelayed({ startDiscovery(transport) }, 250)
    }

    private fun release(forget: Boolean, then: () -> Unit = {}) {
        // Deliberate disconnect (admin, in settings): stop auto-connect and clear the transport FIRST
        // so the resulting onDisconnect callback doesn't treat it as a drop and immediately reconnect.
        if (forget) {
            autoEnabled = false
            autoSerial = null
            scope.launch { runCatching { repo?.saveLastReader("", null) } } // forget the remembered reader
        }
        connectedTransport = null
        mainHandler.removeCallbacks(reconnectRunnable)
        if (!Terminal.isInitialized() || Terminal.getInstance().connectedReader == null) {
            connectedSerial = null
            _state.update { it.copy(conn = ReaderConn.NotConnected, connectedLabel = null, battery = null) }
            then()
            return
        }
        Terminal.getInstance().disconnectReader(object : Callback {
            override fun onSuccess() {
                connectedSerial = null
                _state.update { it.copy(conn = ReaderConn.NotConnected, connectedLabel = null, battery = null, updateAvailable = false) }
                then()
            }
            override fun onFailure(e: TerminalException) {
                // Logged before it is put in words, like every other caller of friendly(): the words
                // send the volunteer to Devices → Logs, so the reason has to be there.
                repo?.log("error", "reader_disconnect_failed", "${e.errorCode} · ${e.errorMessage}")
                _state.update { it.copy(error = friendly(e)) }
            }
        })
    }

    /**
     * Forget everything about this masjid's reader: the device was unpaired or revoked, and the next
     * server may use a different Stripe account. Unlike [disconnect] it writes nothing to the store —
     * unpairing has already wiped that. Safe to call at any time, including before the SDK has started.
     */
    fun reset() {
        epoch++
        autoEnabled = false
        autoTransport = ReaderTransport.Usb
        autoSerial = null
        autoLocationId = ""
        autoConnecting = false
        autoFailures = 0
        connectedSerial = null
        connectedTransport = null
        connectRetrySerial = null
        manualConnectRetries = 0
        lastDiscovered = emptyList()
        tokenCampaignId = ""
        registeredAccountId = null
        mainHandler.removeCallbacks(reconnectRunnable)
        cancelDiscovery()
        _state.value = ReaderUiState()
        releaseReader()
    }

    /** Let the reader go, then drop the credentials that tied it to the old Stripe account. In that
     *  order: clearing them while it is still connected is not honoured. */
    private fun releaseReader() {
        if (!Terminal.isInitialized()) return
        val terminal = Terminal.getInstance()
        if (terminal.connectedReader == null) {
            runCatching { terminal.clearCachedCredentials() }
            return
        }
        runCatching {
            terminal.disconnectReader(object : Callback {
                override fun onSuccess() { runCatching { terminal.clearCachedCredentials() } }
                override fun onFailure(e: TerminalException) {
                    repo?.log("error", "reader_disconnect_failed", "${e.errorCode} · ${e.errorMessage}")
                }
            })
        }
    }

    /** Install a firmware update the reader reported. The reader is unusable while it installs. */
    fun installUpdate() {
        if (Terminal.isInitialized()) runCatching { Terminal.getInstance().installAvailableUpdate() }
    }

    private val readerListener = object : MobileReaderListener {
        override fun onReportAvailableUpdate(update: ReaderSoftwareUpdate) {
            // A required firmware update on connect is the usual reason a reader "won't connect" —
            // it needs ≥50% battery and can take a few minutes. Log it so it's visible.
            repo?.log("warn", "reader_update_available")
            _state.update { it.copy(updateAvailable = true) }
        }

        override fun onStartInstallingUpdate(update: ReaderSoftwareUpdate, cancelable: Cancelable?) {
            repo?.log("warn", "reader_update_installing", "keep powered — can take a few minutes")
            _state.update { it.copy(conn = ReaderConn.Updating, updateProgress = 0, updateAvailable = true) }
        }

        override fun onReportReaderSoftwareUpdateProgress(progress: Float) {
            _state.update { it.copy(updateProgress = (progress * 100).toInt().coerceIn(0, 100)) }
        }

        override fun onFinishInstallingUpdate(update: ReaderSoftwareUpdate?, e: TerminalException?) {
            repo?.log(if (e != null) "error" else "info", "reader_update_finished", e?.let { "${it.errorCode} · ${it.errorMessage}" } ?: "ok")
            val connected = Terminal.isInitialized() && Terminal.getInstance().connectedReader != null
            _state.update {
                it.copy(
                    conn = if (connected) ReaderConn.Connected else ReaderConn.NotConnected,
                    updateProgress = null,
                    updateAvailable = false,
                    error = e?.let { ex -> friendly(ex) },
                )
            }
        }

        override fun onReportLowBatteryWarning() {
            repo?.log("warn", "reader_low_battery", "charge the reader to ≥50% for firmware updates")
        }

        override fun onBatteryLevelUpdate(batteryLevel: Float, batteryStatus: BatteryStatus, isCharging: Boolean) {
            _state.update { it.copy(battery = (batteryLevel * 100).toInt().coerceIn(0, 100), charging = isCharging) }
        }

        override fun onDisconnect(reason: DisconnectReason) {
            repo?.log("warn", "reader_disconnected", reason.toString())
            connectedSerial = null
            val wasAuto = connectedTransport == autoTransport
            connectedTransport = null
            _state.update { it.copy(conn = ReaderConn.NotConnected, connectedLabel = null, battery = null) }
            // The reader is a fixed kiosk fitting — repair the moment it drops (cable jiggle, BT blip,
            // power dip). Applies to whichever transport we're auto-managing (USB or the paired BLE).
            if (autoEnabled && wasAuto) scheduleReconnect(fresh = true)
        }

        override fun onReaderReconnectStarted(reader: Reader, cancelReconnect: Cancelable, reason: DisconnectReason) {
            _state.update { it.copy(conn = ReaderConn.Connecting) }
        }

        override fun onReaderReconnectSucceeded(reader: Reader) {
            autoFailures = 0
            _state.update { it.copy(conn = ReaderConn.Connected, error = null) }
        }

        override fun onReaderReconnectFailed(reader: Reader) {
            connectedSerial = null
            val wasAuto = connectedTransport == autoTransport
            connectedTransport = null
            // Only promise a reconnect when one is actually about to be scheduled. Without auto-connect
            // (a reader that was never remembered) nothing retries, and
            // "Reconnecting…" would sit on screen for good, describing work nobody is doing.
            val willRetry = autoEnabled && wasAuto
            val message = if (willRetry) {
                "The reader disconnected. Reconnecting…"
            } else {
                "The reader disconnected. Switch it on, keep it close, and connect it again."
            }
            _state.update { it.copy(conn = ReaderConn.NotConnected, connectedLabel = null, error = message) }
            // The SDK's own auto-reconnect gave up — re-discover + reconnect ourselves.
            if (willRetry) scheduleReconnect(fresh = true)
        }

        // During a payment the reader tells us what to show the donor ("Insert or tap card",
        // "Remove card", …). The giving flow surfaces `prompt` on the card screen.
        override fun onRequestReaderInput(options: ReaderInputOptions) {
            // "Swipe" is deliberately not offered here. Practically every card a masjid sees is
            // contactless or chip, and naming a third option makes the one instruction a donor has to
            // follow longer and vaguer at exactly the moment they are holding a card and deciding what
            // to do. If the reader genuinely needs a swipe it says so itself through
            // onRequestReaderDisplayMessage, whose swipe messages keep their meaning when donorPrompt
            // words them for a donor — so the rare magstripe fallback still tells the donor what to do
            // rather than leaving them stuck.
            _state.update { it.copy(prompt = "Tap or insert your card") }
        }

        override fun onRequestReaderDisplayMessage(message: ReaderDisplayMessage) {
            _state.update { it.copy(prompt = donorPrompt(message)) }
        }
    }

    /** Clear the transient reader prompt (called when a donation flow ends/resets). */
    fun clearPrompt() = _state.update { it.copy(prompt = null) }

    // ---- Heartbeat snapshot ------------------------------------------------------------

    /** Current reader status for the heartbeat. Reads local state only (no SDK call), so it's safe
     *  to call from the WorkManager backstop even before the Terminal is initialised. */
    fun statusForHeartbeat(): ReaderStatusSnapshot {
        val s = _state.value
        val status = when (s.conn) {
            ReaderConn.Connected -> "connected"
            ReaderConn.Connecting -> "connecting"
            ReaderConn.Discovering -> "discovering"
            ReaderConn.Updating -> "updating"
            ReaderConn.Error -> "error"
            ReaderConn.NotConnected -> "not_connected"
        }
        return ReaderStatusSnapshot(status, connectedSerial, s.battery)
    }

    fun clearError() = _state.update { it.copy(error = null) }

    // ---- Helpers -----------------------------------------------------------------------

    private fun labelFor(reader: Reader): String {
        val serial = reader.serialNumber?.takeIf { it.isNotBlank() }
        return if (serial != null) "Card reader ($serial)" else "Card reader"
    }

    /**
     * A sentence a volunteer can act on, for a reader failure: what happened, and what to do next.
     * Shown on the kiosk's maintenance screen and on the Mobile Donations reader card.
     *
     * NEVER [TerminalException.errorMessage] itself. That is Stripe's developer text — "No such
     * location: 'tml_…'", "Bluetooth unexpectedly disconnected during operation" — and it used to be
     * this function's default, so the rarer a failure was, the more likely a volunteer saw it raw.
     * Every caller logs `errorCode · errorMessage` to Devices → Logs before calling this, and that is
     * this app's "technical details" place; the screen gets plain words.
     *
     * Matched on [TerminalErrorCode]. Every code named here was checked against the classes of the
     * 5.6.0 SDK pinned in libs.versions.toml, so an SDK bump that renames one fails the build rather
     * than silently falling through. A code not listed — including one a later SDK adds — gets a plain
     * default, never Stripe's text.
     */
    private fun friendly(e: TerminalException): String {
        val low = e.errorMessage.lowercase()
        return when (e.errorCode) {
            TerminalErrorCode.BLUETOOTH_PERMISSION_DENIED -> PERMISSIONS_MISSING
            TerminalErrorCode.USB_PERMISSION_DENIED ->
                "Android didn’t allow the reader’s USB connection. Unplug the reader, plug it back in, and tap Allow when Android asks."
            TerminalErrorCode.LOCATION_SERVICES_DISABLED ->
                "Location is switched off on this device, and the card reader needs it to connect. Turn Location on in Android’s quick settings, then try again."
            TerminalErrorCode.BLUETOOTH_SCAN_TIMED_OUT ->
                "No reader turned up. Make sure it’s switched on and charged, hold its button until the light flashes, keep it close, and search again."
            TerminalErrorCode.USB_DISCOVERY_TIMED_OUT ->
                "No reader was found on the USB cable. Check the cable is pushed in firmly at both ends, then try again."
            TerminalErrorCode.BLUETOOTH_LOW_ENERGY_UNSUPPORTED ->
                "This device’s Bluetooth can’t talk to the card reader. Connect the reader with a USB cable instead."
            TerminalErrorCode.BLUETOOTH_ERROR, TerminalErrorCode.BLUETOOTH_DISCONNECTED -> BLUETOOTH_DROPPED
            TerminalErrorCode.USB_DISCONNECTED ->
                "The reader’s USB cable came loose. Push it back in firmly at both ends, then try again."
            TerminalErrorCode.READER_CONNECTED_TO_ANOTHER_DEVICE ->
                "This reader is connected to another phone or tablet. Disconnect it there, or switch the reader off and on, then try again."
            TerminalErrorCode.READER_BUSY ->
                "The reader is still busy with something. Wait a few seconds, then try again."
            TerminalErrorCode.READER_BATTERY_CRITICALLY_LOW ->
                "The reader’s battery is almost empty. Charge it for a while, then try again."
            TerminalErrorCode.READER_SOFTWARE_UPDATE_FAILED_BATTERY_LOW ->
                "The reader needs at least half its battery to update. Charge it, then connect it again."
            TerminalErrorCode.READER_SOFTWARE_UPDATE_FAILED_INTERRUPTED ->
                "The reader’s update was interrupted. Keep it switched on and close, then connect it again to finish."
            TerminalErrorCode.READER_SOFTWARE_UPDATE_FAILED,
            TerminalErrorCode.READER_SOFTWARE_UPDATE_FAILED_READER_ERROR,
            TerminalErrorCode.READER_SOFTWARE_UPDATE_FAILED_SERVER_ERROR ->
                "The reader’s update didn’t finish. Keep it charged and close, then connect it again to retry the update."
            TerminalErrorCode.READER_COMMUNICATION_ERROR,
            TerminalErrorCode.READER_COMMUNICATION_SSL_ERROR,
            TerminalErrorCode.GENERIC_READER_ERROR ->
                "The reader stopped answering. Switch it off and on again, then try again."
            // The token provider above failed: our SERVER could not (or would not) set the reader up.
            TerminalErrorCode.CONNECTION_TOKEN_PROVIDER_ERROR,
            TerminalErrorCode.CONNECTION_TOKEN_PROVIDER_ERROR_WHILE_FORWARDING ->
                "Couldn’t reach your masjid’s server to set up the reader. Check this device is online, then try again. If it keeps happening, Devices → Logs in the admin panel says why."
            TerminalErrorCode.STRIPE_API_CONNECTION_ERROR,
            TerminalErrorCode.REQUEST_TIMED_OUT,
            TerminalErrorCode.NOT_CONNECTED_TO_INTERNET_AND_REQUIRE_ONLINE_SET ->
                "The reader couldn’t reach the payment network. Check this device’s internet connection, then try again."
            TerminalErrorCode.SESSION_EXPIRED ->
                "The reader’s sign-in ran out. Try again — it signs in afresh when you do."
            TerminalErrorCode.ALREADY_CONNECTED_TO_READER ->
                "A reader is already connected. Disconnect it first if you want to use a different one."
            TerminalErrorCode.CANCELED ->
                "That was stopped before it finished. Try again when you’re ready."
            // Filed under something generic, some failures still name their cause in the text. These
            // are recognised by it — and then described, never quoted.
            else -> when {
                // The M2's most common Bluetooth failure — "Bluetooth unexpectedly disconnected during
                // operation" — is not always filed under a Bluetooth code.
                "bluetooth" in low && ("disconnect" in low || "shutdown" in low || "unexpected" in low) -> BLUETOOTH_DROPPED
                // The saved Terminal Location was deleted, or belongs to a different Stripe account
                // than the one Payments now points at. Nothing done at the reader can fix that.
                "no such location" in low ->
                    "The card-reader location saved for this masjid no longer exists in Stripe. An admin needs to open Settings → Payments in the admin panel and choose the location again."
                "permission" in low -> PERMISSIONS_MISSING
                else ->
                    "The card reader ran into a problem. Try again — if it keeps happening, Devices → Logs in the admin panel says what went wrong."
            }
        }
    }

    /** The M2's most common Bluetooth failure is almost always one of two operational causes, so guide
     *  the admin to the fix rather than showing a bare error. (Stripe: don't pair via Android Bluetooth
     *  settings; a first-connect firmware update needs ≥50% battery.) */
    private const val BLUETOOTH_DROPPED =
        "The Bluetooth reader dropped. Two things fix this almost every time: 1) do NOT pair " +
            "the reader in the tablet's Bluetooth settings — if you did, tap Forget there — and connect " +
            "it only from here; 2) charge the reader to at least 50% (its first connection may install a " +
            "required update). Then keep it close and search for it again."

    private const val PERMISSIONS_MISSING =
        "This app hasn’t been allowed everything the card reader needs. Allow Location and Nearby " +
            "devices for it in Android Settings, then try again."

    /**
     * What the reader asks a DONOR to do, in words a passer-by understands. The card step shows it.
     *
     * Before this, the SDK's own label was shown, tidied — "Try another read method", "Check your
     * mobile device", "Multiple contactless cards detected" — which is Stripe's vocabulary, not a
     * donor's. Matched by enum NAME rather than by constant, because the prettifier's original note
     * still holds: the set of messages varies between SDK versions, and matching names means a message
     * a later SDK adds or renames is still shown (tidied) instead of breaking the build. Every name
     * below was checked against 5.6.0. Worded as instructions with no full stop, like the "Tap or
     * insert your card" they replace.
     */
    private fun donorPrompt(message: ReaderDisplayMessage): String = when (message.name) {
        "RETRY_CARD" -> "Please try that card again"
        "INSERT_CARD" -> "Please insert your card"
        "INSERT_OR_SWIPE_CARD" -> "Please insert or swipe your card"
        "SWIPE_CARD" -> "Please swipe your card"
        "REMOVE_CARD" -> "You can take your card now"
        "MULTIPLE_CONTACTLESS_CARDS_DETECTED" -> "Please tap just one card"
        "TRY_ANOTHER_READ_METHOD" -> "That didn’t read — please try inserting or tapping instead"
        "TRY_ANOTHER_CARD" -> "Please try a different card"
        "CARD_REMOVED_TOO_EARLY" -> "The card came out too soon — please insert it again and leave it in"
        "CHECK_MOBILE_DEVICE" -> "Please check your phone to finish"
        else -> prettifyReaderMessage(message.toString())
    }

    /** Turn an SDK ReaderDisplayMessage enum name (e.g. "INSERT_OR_SWIPE_CARD") into readable text
     *  without hard-coding the enum values (which vary by SDK version). Now only the fallback, for a
     *  message [donorPrompt] has no words for yet. */
    private fun prettifyReaderMessage(raw: String): String =
        raw.lowercase().replace('_', ' ').replaceFirstChar { it.uppercase() }
}
