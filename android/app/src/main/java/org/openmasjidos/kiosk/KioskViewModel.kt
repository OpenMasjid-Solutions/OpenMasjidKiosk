// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

import android.app.ActivityManager
import android.app.Application
import android.content.Intent
import android.os.Build
import android.os.SystemClock
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.openmasjidos.kiosk.local.Campaign
import org.openmasjidos.kiosk.local.Diagnostics
import org.openmasjidos.kiosk.local.KioskConfig
import org.openmasjidos.kiosk.local.PairingRecord
import org.openmasjidos.kiosk.local.isDonorEmail
import org.openmasjidos.kiosk.kiosk.DeviceStatus
import org.openmasjidos.kiosk.kiosk.KioskController
import org.openmasjidos.kiosk.kiosk.NotInstalled
import org.openmasjidos.kiosk.kiosk.RemoteKiosk
import org.openmasjidos.kiosk.kiosk.RemoteScreen
import org.openmasjidos.kiosk.kiosk.RemoteState
import org.openmasjidos.kiosk.kiosk.installSilently
import org.openmasjidos.kiosk.kiosk.playProtect
import org.openmasjidos.kiosk.net.ApiException
import org.openmasjidos.kiosk.net.Finish
import org.openmasjidos.kiosk.net.HeartbeatOutcome
import org.openmasjidos.kiosk.net.PairResult
import org.openmasjidos.kiosk.net.TuitionPay
import org.openmasjidos.kiosk.readers.PaymentController
import org.openmasjidos.kiosk.readers.ReaderConn
import org.openmasjidos.kiosk.readers.ReaderManager
import org.openmasjidos.kiosk.readers.ReaderTransport
import org.openmasjidos.kiosk.readers.ReaderUiState
import java.io.File
import java.util.UUID
import org.openmasjidos.kiosk.ui.orientationDegrees
import org.openmasjidos.kiosk.work.HeartbeatWorker

/** Top-level screen the kiosk is showing. */
enum class Phase { Loading, Unpaired, Paired }

/** What replaces the giving screen in the Paired phase. [Setup] is the skippable "finish setting up"
 *  step straight after pairing; it is kept in memory only, so a restart goes straight to giving. */
enum class Overlay { None, Pin, Maintenance, Setup }

/** The donor-facing giving flow (Paired phase). The kiosk now boots straight into [Amount] (no
 *  attract screen); [Idle] is retained only as a defensive default. Processing = the card was read
 *  and we're verifying with the server (so the tap is acknowledged immediately). */
enum class GivingStep { Idle, Amount, LargeAmount, Details, Card, Processing, Thanks, Error, TuitionConfirm, TuitionInvoices, TuitionFeeConfirm }

/** How long a non-main campaign tab may sit idle before the kiosk returns to the main tab. */
const val KIOSK_AUTO_RETURN_MS = 45_000L

/** Whether a requested monthly subscription was set up (drives the thank-you wording). */
enum class MonthlyOutcome { None, Created, NotSupported }

/**
 * The itemized total a parent must see BEFORE the reader is armed, when their madrasah has chosen to
 * pass Stripe's processing fee to the payer (students/billing 0.51.0, §11.4).
 *
 * Every number here comes from the SERVER's reply to the PaymentIntent it just created. The tablet
 * holds no rate and does no arithmetic of its own, deliberately: it is the only way to guarantee the
 * total on the screen is the total the card is asked for. A fee that first appears on the reader is
 * what generates phone calls to the office.
 */
data class TuitionFeeQuote(
    val tuitionMinor: Long,
    val feeMinor: Long,
    val totalMinor: Long,
    val currency: String,
)

/** A one-shot request for the UI to present Stripe's on-device card form (keyed/manual entry).
 *  When [GivingState.manual] is non-null, KioskRoot presents PaymentSheet and reports the result. */
data class ManualEntry(
    val piId: String,
    val clientSecret: String,
    val publishableKey: String,
    val chargeMinor: Long = 0L,
    val currency: String = "",
    /** The donor has pressed Pay and Stripe is checking the card. */
    val confirming: Boolean = false,
)

/** Outcome the UI reports back after presenting the manual card form. */
enum class ManualResult { Completed, Canceled, Failed }

/** One LINE of a bill (contract 0.43.0): "Monthly tuition $200", "Book fee $50", "Bursary −$30".
 *  [payable] is the only thing the tick logic cares about — a settled line and a credit line are both
 *  shown (a part-paid bill should say what is already dealt with) but neither can be chosen. */
data class TuitionItemUi(
    val id: String,
    val label: String,
    val kind: String,
    val amountMinor: Long,
    val balanceMinor: Long,
) {
    val payable: Boolean get() = balanceMinor > 0
    val isCredit: Boolean get() = kind == "credit" || amountMinor < 0
}

/** An open invoice a parent can pay (display + the opaque id used for selection). [studentName] is
 *  whose bill it is — blank for an only child (contract v2: one bill per student). [items] is what the
 *  bill is made of; empty against a Students older than 0.43.0, and then the bill is one tickable row
 *  exactly as before.
 *
 *  [dueLabel] is the due date as a PERSON reads it — "Jul 1, 2026 · Muharram 16, 1448 AH", Gregorian
 *  and Hijri together in the masjid's own locale — formatted once on the server, which holds the
 *  masjid's settings. [dueDate] is the wire value ("2026-07-01"), kept because it is what the pay
 *  selection and any older server still speak; it is only ever SHOWN when the label is blank. */
data class TuitionInvoiceUi(
    val id: String,
    val label: String,
    val dueDate: String,
    val balanceMinor: Long,
    val studentName: String = "",
    val items: List<TuitionItemUi> = emptyList(),
    val dueLabel: String = "",
) {
    /** The lines a parent can actually choose. */
    val payableItems: List<TuitionItemUi> get() = items.filter { it.payable }

    /** What ticking THIS bill selects: its lines when it has them, else the bill itself. One or the
     *  other — a charge that mixes the two can't be expressed on the wire (the provider takes `lines`
     *  or `allocations`, and a partial `lines[]` is a hard rejection). */
    val unitIds: List<String> get() = if (items.isEmpty()) listOf(id) else payableItems.map { it.id }
}

/** One CHILD's part of the account: their name, their own balance and credit, and their own bills.
 *  [key] is the opaque per-session handle for "pay towards this child" — the school's internal id
 *  never reaches the tablet. Blank on the (defensive) unattributed section, which therefore offers no
 *  per-child button.
 *
 *  [firstName] is the child's first name EXACTLY as the school holds it, sent separately by the
 *  server so "Pay another amount for …" never has to cut it out of [name] (first name + last
 *  initial). Splitting on the first space is what turned "Abdul Rahman K" into "Abdul" (spec §10:
 *  render names as given). Blank against an older server; the screen then says the whole [name]. */
data class TuitionStudentUi(
    val key: String,
    val name: String,
    val balanceMinor: Long,
    val creditMinor: Long,
    val invoices: List<TuitionInvoiceUi> = emptyList(),
    val firstName: String = "",
)

/** State of the tuition (students/billing) shell — the Student ID entry, the "is this your child?"
 *  confirmation, then the family's balance + invoices to pay. Only set when the active campaign is a
 *  `tuition` campaign. Holds nothing beyond what's on screen and is cleared whenever the flow resets,
 *  so no family's balance lingers for the next person (contract §6).
 *
 *  Contract v2 (Students 0.39.0 §11.0): there is no PIN. The Student ID alone identifies the child and
 *  the parent confirms the name we echo back — that confirmation is what catches a mistyped ID. */
data class TuitionState(
    val schoolName: String = "",
    val tagline: String = "",
    val available: Boolean = true,      // Students info.enabled; false → the tile shows "unavailable"
    val studentCode: String = "",       // the ID printed on the statement, e.g. YUS1234
    val identifiedName: String = "",    // the child `identify` matched — shown for confirmation
    val looking: Boolean = false,       // an identify/lookup is in flight
    val notFound: Boolean = false,      // uniform "couldn't find that"
    val error: String? = null,          // e.g. temporarily unavailable / choose an item
    val session: String = "",           // opaque server session id (set after a successful lookup)
    val familyLabel: String = "",
    val balanceMinor: Long = 0L,
    /** Money already paid ahead (0.41.0). At most one of balance/credit is non-zero; without this a
     *  zero balance can't be told apart from "you're paid up ahead". */
    val creditMinor: Long = 0L,
    val currency: String = "",
    /** The account CHILD BY CHILD. One flat list of bills was unreadable the moment a family had two
     *  children with the same month's label, and it could not say who was in credit. */
    val students: List<TuitionStudentUi> = emptyList(),
    val payFull: Boolean = true,
    /** Ticked units when !payFull — bill LINE ids where the provider gave us lines, else invoice ids
     *  (see [TuitionInvoiceUi.unitIds]). */
    val selected: Set<String> = emptySet(),
    /** The school takes money when nothing is due (pay a term up front). Drives the amount pad. */
    val allowAdvance: Boolean = false,
    /** Floor for a typed amount — the school's, never below the kiosk's own $1 minimum. */
    val minAmountMinor: Long = 100L,
) {
    /** Only what the school put there: no typed ID, no child, no balance, no message. */
    val untouched: Boolean
        get() = this == TuitionState(
            schoolName = schoolName, tagline = tagline, available = available,
            allowAdvance = allowAdvance, minAmountMinor = minAmountMinor,
        )

    /** Every open bill across the family, for the totals and the pay-selection maths. */
    val invoices: List<TuitionInvoiceUi> get() = students.flatMap { it.invoices }

    /** What is actually PAYABLE — the open bills added up.
     *
     *  NOT [balanceMinor]. The household figure is a NET: one child's credit cancels another's bill
     *  in it, so a family with Yusuf $340 ahead and Yunus $160 behind reports a $0 balance and $180
     *  of credit while $160 is genuinely owed. Gating the pay controls on the balance left the
     *  parent staring at three of Yunus's bills with no way to pay any of them. Credit belongs to
     *  the child holding it and never pays a sibling's bill, so the bills are the honest total. */
    val dueMinor: Long get() = invoices.sumOf { it.balanceMinor }.takeIf { it > 0 } ?: balanceMinor

    /** True when EVERY open bill came with lines. The two selections can't be mixed in one charge (the
     *  provider takes `lines` or `allocations`, and a `lines[]` covering only part of the charge is a
     *  hard rejection), so this decides which one the WHOLE screen uses — rendering included. */
    val itemized: Boolean get() = invoices.isNotEmpty() && invoices.all { it.items.isNotEmpty() }

    /** What ticking this bill selects, honoring that whole-screen choice: its lines only when every
     *  bill has them, else the bill itself. */
    fun unitsOf(inv: TuitionInvoiceUi): List<String> = if (itemized) inv.unitIds else listOf(inv.id)

    /** What a ticked unit id is worth, whichever kind of unit it is. */
    fun unitAmount(id: String): Long =
        invoices.firstOrNull { it.id == id }?.balanceMinor
            ?: invoices.firstNotNullOfOrNull { inv -> inv.items.firstOrNull { it.id == id } }?.balanceMinor
            ?: 0L
}

/** State of an in-progress donation. Amounts are integer MINOR units (validated server-side).
 *  The resting state is [GivingStep.Amount] — the kiosk idles on the giving screen (no attract).
 *  A `tuition` campaign rests on [GivingStep.Amount] too, but the UI renders the tuition lookup shell
 *  there (see GivingScreen) and drives it through [tuition]. */
data class GivingState(
    val step: GivingStep = GivingStep.Amount,
    val amountMinor: Long = 0L,
    val monthly: Boolean = false,
    /** Donor opted to cover the estimated card fee (only offered when the campaign allows it). */
    val coverFees: Boolean = false,
    /** The authoritative amount the SERVER will charge (base + any cover-fee, incl. a forced Zakat
     *  fee), returned when the PaymentIntent is created. 0 until then. The card/processing/thank-you
     *  screens display this — never a locally-estimated total — so the tablet can never show one
     *  amount while Stripe charges another (e.g. a kiosk whose Zakat config hasn't synced yet). */
    val serverChargeMinor: Long = 0L,
    val donorName: String = "",
    val donorEmail: String = "",
    val busy: Boolean = false,
    val error: String? = null,
    /** With [GivingStep.Error]: the card was read and nobody can say yet whether it was charged. */
    val unconfirmed: Boolean = false,
    val monthlyOutcome: MonthlyOutcome = MonthlyOutcome.None,
    /** Non-null → the UI should present Stripe's card form for keyed/manual entry, then report back. */
    val manual: ManualEntry? = null,
    /** True while we're creating the keyed-entry PaymentIntent (before [manual] is ready). Lets the
     *  card screen show a calm "opening card entry" state instead of the reader's tap prompt, so
     *  switching to keyed entry is seamless. */
    val preparingManual: Boolean = false,
    /** Tuition (students/billing) shell state — non-null only for a `tuition` campaign. */
    val tuition: TuitionState? = null,
    /** Non-null → show the itemized tuition/fee/total and wait for the parent, before the reader is
     *  armed. Only ever set when the school passes the processing fee on (§11.4). */
    val feeQuote: TuitionFeeQuote? = null,
    /** The "Choose your own amount" pad is open. */
    val enteringAmount: Boolean = false,
) {
    /** The giving home as the next passer-by finds it. Compared with a fresh one rather than field by
     *  field, so that a field added later counts as someone using the kiosk until it is excused here. */
    val untouched: Boolean
        get() = copy(monthly = false, coverFees = false, tuition = null) == GivingState() && tuition?.untouched != false
}

/** What an admin watching from the panel may see of a kiosk in this state. Everything not named is hidden:
 *  only the untouched giving home and Kiosk Settings are shown. */
internal fun remoteStateOf(paired: Boolean, rePair: RePairReason?, overlay: Overlay, giving: GivingState): RemoteState = when {
    !giving.untouched || PaymentController.confirming -> RemoteState.Payment
    paired && rePair == null && (overlay == Overlay.None || overlay == Overlay.Maintenance) -> RemoteState.Live
    else -> RemoteState.Private
}

/**
 * Why the kiosk is demanding a re-pair (a fail-closed lockout that blocks everything).
 * Currently only a changed server certificate triggers this; a *revoke* instead wipes the
 * pairing and drops straight back to the pairing screen (no lockout needed).
 */
enum class RePairReason { CertChanged }

/** The pairing form the volunteer fills in (URL + 6-digit code + a friendly name). */
data class PairingForm(
    val url: String = "https://",
    val code: String = "",
    val name: String = "",
    val busy: Boolean = false,
    val error: PairResult.Reason? = null,
)

/** PIN-pad state. `attempts` and `lockedUntilMs` are also persisted (DeviceStore.savePinLockout)
 *  and restored in [KioskViewModel.start], so a reboot does not reset the backoff. */
data class PinState(
    val verifying: Boolean = false,
    val wrong: Boolean = false,
    val attempts: Int = 0,
    val lockedUntilMs: Long = 0L,
)

/** The single immutable snapshot the UI renders. */
data class UiState(
    val phase: Phase = Phase.Loading,
    val config: KioskConfig? = null,
    val form: PairingForm = PairingForm(),
    /** An address that came by link and still needs a yes. Never set on a paired tablet. */
    val pairOffer: String? = null,
    val overlay: Overlay = Overlay.None,
    val rePair: RePairReason? = null,
    val pin: PinState = PinState(),
    val identify: Boolean = false,
    val diagnostics: Diagnostics = Diagnostics(),
    val reader: ReaderUiState = ReaderUiState(),
    // The exit PIN was entered to open maintenance. THE PIN GUARD: it is the only way in there (see
    // KioskViewModel.onSecretTap), and exit, re-pair and removing the full lock check it again.
    val exitAllowed: Boolean = false,
    val giving: GivingState = GivingState(),
    /** The live campaigns the kiosk shows as tabs (main first). Derived from [config]. */
    val campaigns: List<Campaign> = emptyList(),
    /** The campaign whose giving screen is currently shown (the selected tab). */
    val selectedCampaignId: String = "",
    /** The resolved active campaign (selected, or the main one). */
    val activeCampaign: Campaign? = null,
    /** When non-null, a non-main tab is idling and will return to the main tab at this monotonic
     *  wall-clock deadline's *start* — the UI draws a visual-only countdown ring from here + [KIOSK_AUTO_RETURN_MS]. */
    val autoReturnStartedMs: Long? = null,
    /** When non-null, a donation is under way (details/card) and will return to the menu on inactivity;
     *  drives the same countdown ring. */
    val idleReturnStartedMs: Long? = null,
    /** When non-null, the UI should open this URL (the server's APK download) in the browser so a
     *  person can install the update, then call [KioskViewModel.consumeOpenUpdate]. Only used as a
     *  FALLBACK when the in-app download ([installApkPath]) failed. */
    val openUpdateUrl: String? = null,
    /** A downloaded APK is ready to install IN-APP (no browser): the UI hands this path to the system
     *  installer, then calls [KioskViewModel.consumeInstallApk]. */
    val installApkPath: String? = null,
    /** True while an update is on its way, so the maintenance button can show it. */
    val updating: Boolean = false,
    /** Android is replacing this app without asking anyone, and will close it any second. */
    val installing: Boolean = false,
) {
    /** THE lock rule: true only when a donor may be using this screen. Lock Task, the hidden system
     *  bars, the shade guard and the leave-watchdog all follow it. */
    val locked: Boolean get() = phase == Phase.Paired && rePair == null && overlay != Overlay.Setup

    /** Whether leaving the app should bring it straight back. A maintainer who has entered the PIN, or
     *  whom we sent to a system screen ourselves, is allowed to leave. */
    fun returnsWhenLeft(exiting: Boolean, onExcursion: Boolean): Boolean =
        locked && !exiting && !onExcursion && !(overlay == Overlay.Maintenance && exitAllowed)

    /** No exit PIN has reached this tablet: none is set, or the config has not arrived. */
    val noPinSet: Boolean get() = config?.pinHash.isNullOrBlank()

    /** Kept out of every screenshot (FLAG_SECURE), as well as out of the remote screen. */
    val secret: Boolean get() = remoteStateOf(phase == Phase.Paired, rePair, overlay, giving) != RemoteState.Live
}

/**
 * Drives the whole kiosk state machine: Loading → (Unpaired ⇄ pairing) → Paired, plus the
 * PIN/maintenance overlays and the re-pair lockout. Persistent truth (pairing + config) is
 * observed reactively from the store; ephemeral UI (form, overlay, pin backoff, identify pulse,
 * live diagnostics) lives in [local]. The two are combined into one [UiState].
 */
class KioskViewModel(app: Application) : AndroidViewModel(app) {

    private val repo = (app as KioskApp).repository
    private val appContext = app.applicationContext
    private val startedAtMs = System.currentTimeMillis() // for the uptime stat in maintenance

    /** Ephemeral, in-memory UI that never needs persisting. */
    private data class Local(
        val form: PairingForm,
        val overlay: Overlay = Overlay.None,
        val rePair: RePairReason? = null,
        val pin: PinState = PinState(),
        val identify: Boolean = false,
        val battery: Int? = null,
        val charging: Boolean? = null,
        val lastHeartbeatMs: Long? = null,
        val online: Boolean = false,
        /** The server answered, but doesn't know this kiosk. */
        val unknownToServer: Boolean = false,
        val maintUnlockedViaPin: Boolean = false,
        val giving: GivingState = GivingState(),
        /** The selected campaign tab ('' = fall back to the main campaign). */
        val selectedCampaignId: String = "",
        /** The appeal of the gift under way, exactly as the donor chose it. A config that arrives meanwhile
         *  may have changed or dropped it, and their money must not move to another one. */
        val giftCampaign: Campaign? = null,
        /** When a non-main tab is idling, when its return-to-main countdown started (null = off). */
        val autoReturnStartedMs: Long? = null,
        /** When a donation is under way, when its return-to-menu countdown started (null = off). */
        val idleReturnStartedMs: Long? = null,
        val latestAppVersion: String = "",
        // The UI opens the APK link in the browser to install (FALLBACK when a maintainer's in-app
        // download failed; an update asked for from the panel never does this).
        val openUpdatePending: Boolean = false,
        // In-app update: path of a downloaded APK ready to hand to the system installer.
        val installApkPath: String? = null,
        val updating: Boolean = false,
        val installing: Boolean = false,
    )

    /** No overlay, no exit rights, a fresh PIN pad: nothing opened under one pairing outlives it. */
    private fun Local.lockedAgain() = copy(overlay = Overlay.None, pin = PinState(), maintUnlockedViaPin = false)

    private val local = MutableStateFlow(Local(form = PairingForm(name = Build.MODEL ?: "Kiosk")))

    val ui: StateFlow<UiState> = combine(repo.pairing, repo.config, local, ReaderManager.state, PairLink.offered) { pairing, config, l, reader, offered ->
        // Campaigns shown as tabs (main first — the server already orders them that way).
        val campaigns = config?.campaigns.orEmpty()
        val active = activeCampaign(config, l)
        UiState(
            phase = if (pairing == null) Phase.Unpaired else Phase.Paired,
            config = config,
            form = l.form,
            pairOffer = offered.takeIf { pairing == null && !l.form.busy },
            overlay = l.overlay,
            rePair = l.rePair,
            pin = l.pin,
            identify = l.identify,
            diagnostics = buildDiagnostics(pairing, l),
            reader = reader,
            exitAllowed = l.maintUnlockedViaPin,
            giving = l.giving,
            campaigns = campaigns,
            selectedCampaignId = active?.id.orEmpty(),
            activeCampaign = active,
            autoReturnStartedMs = l.autoReturnStartedMs,
            idleReturnStartedMs = l.idleReturnStartedMs,
            openUpdateUrl = if (l.openUpdatePending && pairing != null)
                pairing.serverUrl.trimEnd('/') + "/download/openmasjidkiosk.apk" else null,
            installApkPath = l.installApkPath,
            updating = l.updating,
            installing = l.installing,
        )
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000L), UiState())

    private var heartbeatLoop: Job? = null

    /** Whether the kiosk is paired, for code that can't wait for the store to say. */
    private var paired = false

    /** Called once from the activity: schedule the backstop and run the loop while paired. */
    fun start() {
        HeartbeatWorker.schedule(appContext)
        RemoteScreen.kiosk = remote
        viewModelScope.launch {
            // Every change of screen, so that no picture taken across one is ever sent.
            local.map { Triple(it.rePair, it.overlay, it.giving) }.distinctUntilChanged().collect { RemoteScreen.screenChanged() }
        }
        viewModelScope.launch {
            val (attempts, until) = runCatching { repo.store.getPinLockout() }.getOrDefault(0 to 0L)
            local.update { it.copy(pin = it.pin.copy(attempts = attempts, lockedUntilMs = until)) }
        }
        // Always pull the latest config once on launch (not only when the version bumps): after an app
        // update this repopulates fields a newer app version persists (e.g. the giving screen), which
        // an unchanged config version would otherwise never trigger a re-fetch for.
        viewModelScope.launch { runCatching { repo.fetchConfig() } }
        viewModelScope.launch {
            // Only real changes: every write to the store re-emits, and pair() opens Setup while the
            // kiosk is still unpaired, which a repeated "unpaired" must not close again.
            repo.pairing.distinctUntilChanged().collect { pairing ->
                paired = pairing != null
                RemoteScreen.screenChanged()
                if (pairing != null) {
                    PairLink.offered.value = null // it must not turn up when this tablet is next unpaired
                    // Not before pairing: from the moment it exists, Stripe's SDK asks for a token every
                    // few seconds, and an unpaired kiosk has no server to get one from.
                    runCatching { ReaderManager.ensureInitialized(appContext, repo) }
                    startHeartbeatLoop()
                } else {
                    stopHeartbeatLoop()
                    panelUpdate?.cancel()
                    stopPayment()
                    ReaderManager.reset()
                    local.update { it.lockedAgain() }
                }
            }
        }
        // A reader scan belongs to maintenance, however it is left (Return to kiosk, Exit, a re-pair).
        viewModelScope.launch {
            local.map { it.overlay == Overlay.Maintenance }.distinctUntilChanged().collect { open ->
                if (!open) ReaderManager.endManualScan()
            }
        }
        // Keep the kiosk's reader connected with no setup, as soon as a card-reader Location is
        // configured: a USB reader is plug-and-play; a Bluetooth reader the admin connected once is
        // remembered and auto-reconnected (on boot + on drop) by its serial.
        //
        // Re-arm ONLY when the card-reader location actually changes (distinctUntilChanged) — NOT on
        // every config write. Otherwise an unrelated write (a giving edit, or disconnect()'s own
        // "forget the reader" write) would re-emit the config flow and immediately re-enable
        // auto-connect right after the admin tapped Disconnect, reconnecting the reader they just let go.
        viewModelScope.launch {
            combine(repo.pairing, repo.config) { pairing, config -> if (pairing == null) "" else config?.locationId.orEmpty() }
                .distinctUntilChanged()
                .collect { locationId ->
                    if (locationId.isNotBlank()) {
                        // Either collector may see the pairing first; this is a no-op the second time.
                        runCatching { ReaderManager.ensureInitialized(appContext, repo) }
                        val last = repo.getLastReader()
                        if (last != null && last.first == ReaderTransport.Bluetooth.name) {
                            ReaderManager.enableAutoConnect(ReaderTransport.Bluetooth, last.second, locationId)
                        } else {
                            ReaderManager.enableAutoConnect(ReaderTransport.Usb, null, locationId)
                        }
                    }
                }
        }
        // (Keyed card entry now uses Stripe.js in an in-app WebView — no PaymentConfiguration/PaymentSheet
        //  init needed; the publishable key is passed to the WebView per keyed PaymentIntent.)
        // Arm/cancel the idle-abandon timer at every step transition (so a donor who fills in details
        // then walks away doesn't leave their name/email on screen — see rescheduleIdleReset).
        viewModelScope.launch {
            // The card form opening, and Pay being pressed on it, change how long is allowed too.
            // So does the amount pad opening, Monthly being chosen, or a tuition lookup being started.
            local.map { listOf(it.giving.step, it.giving.manual?.piId, it.giving.manual?.confirming, it.giving.untouched, it.giving.monthly) }.distinctUntilChanged().collect {
                rescheduleIdleReset()
                // …and re-evaluate the return-to-main timer, which self-cancels off the amount screen.
                // Without this it was only ever re-evaluated BY onUserActivity while already on that
                // screen, so stepping into a donation left `autoReturnStartedMs` set at its old value.
                // The countdown ring prefers that marker over the idle one, so every later step drew a
                // ring frozen at whatever was left of a timer that had already stopped mattering — the
                // one piece of feedback telling a parent the kiosk is about to reset, showing a lie.
                rescheduleAutoReturn()
            }
        }
    }

    // ---- Card reader (maintenance screen) ----------------------------------------------

    /** Begin discovery over [transport]. Permissions are requested by the UI first. */
    fun scanForReaders(transport: ReaderTransport) {
        ReaderManager.ensureInitialized(appContext, repo)
        if (ReaderManager.state.value.conn == ReaderConn.Connected) ReaderManager.switchReader(transport) else ReaderManager.startDiscovery(transport)
        repo.log("info", "reader_scan", transport.name.lowercase())
    }

    fun stopReaderScan() = ReaderManager.stopDiscovery()

    fun connectReader(serial: String) {
        val locationId = ui.value.config?.locationId.orEmpty()
        ReaderManager.connect(serial, locationId)
        repo.log("info", "reader_connect", serial)
    }

    fun disconnectReader() {
        ReaderManager.disconnect()
        repo.log("info", "reader_disconnect")
    }

    fun installReaderUpdate() {
        ReaderManager.installUpdate()
        repo.log("info", "reader_update_install")
    }

    fun dismissReaderError() = ReaderManager.clearError()

    /** The volunteer denied a reader permission — tell them how to recover (silent no-op otherwise). */
    fun onReaderPermissionDenied() =
        ReaderManager.reportError(appContext.getString(R.string.reader_permission_denied))

    // ---- App update --------------------------------------------------------------------
    // The APK always comes from our own server through the pinned client. A fully locked (device owner)
    // tablet then installs it by itself; on any other, Android asks a person ("Update"). Asked for by a
    // maintainer in Kiosk Settings, or by an admin from the panel (on the heartbeat).

    /** Maintainer tapped "Update app". If the download fails, the APK link opens in the browser instead. */
    fun requestAppUpdate() {
        if (local.value.updating) return
        repo.log("info", "app_update_requested", "maintenance")
        local.update { it.copy(updating = true) }
        viewModelScope.launch {
            val file = downloadUpdate()
            // Whatever stops a silent install, Android's own installer tells the maintainer standing here.
            if (file != null && KioskController.isDeviceOwner(appContext)) installNow(file)
            if (file == null) repo.log("warn", "app_update_download_failed", "falling back to browser install")
            local.update { it.copy(updating = false, installApkPath = file?.absolutePath, openUpdatePending = file == null) }
        }
    }

    /** The server's APK, if what arrived really is this app. */
    private suspend fun downloadUpdate(): File? = repo.downloadUpdateApk()?.takeIf { file ->
        withContext(Dispatchers.IO) {
            runCatching { appContext.packageManager.getPackageArchiveInfo(file.path, 0) }.getOrNull()?.packageName == appContext.packageName
        }
    }

    /** Device owner only. Returns only if it did NOT work; otherwise Android closes the app in here. */
    private suspend fun installNow(file: File): NotInstalled {
        // A card read just before the maintainer came in is still being finished behind Kiosk Settings.
        while (remote.remoteState() != RemoteState.Live) delay(IDLE_LOOK_MS)
        local.update { it.copy(installing = true) }
        return try {
            installSilently(appContext, file).also { repo.log("warn", "app_update_install_failed", it.why) }
        } finally {
            holdTaps()
            local.update { it.copy(installing = false) }
        }
    }

    private var panelUpdate: Job? = null

    /** How far an update asked for from the panel has got, for the next check-in. Null = nothing to say. */
    private var updateStep: String? = null

    /** An admin asked for this kiosk to be updated. NEVER while a donor is using it: it waits for exactly
     *  the screens the remote screen may show, before the download and again before the install. */
    private fun updateFromPanel(version: String) {
        if (version.isBlank() || local.value.updating || panelUpdate?.isActive == true) return
        if (!isNewerVersion(version, DeviceStatus.appVersion(appContext))) return
        local.update { it.copy(updating = true) }
        panelUpdate = viewModelScope.launch {
            try {
                updateStep = "waiting"
                heldFor(RemoteScreen.CALM_MS, ::unused)
                updateStep = "downloading"
                val file = downloadUpdate()
                if (file == null) {
                    repo.log("warn", "app_update_download_failed")
                    updateStep = "failed"
                    return@launch
                }
                updateStep = "waiting"
                heldFor(RemoteScreen.CALM_MS, ::unused)
                if (KioskController.isDeviceOwner(appContext)) {
                    updateStep = "installing"
                    if (!installNow(file).needsPerson) {
                        updateStep = "failed"
                        return@launch
                    }
                }
                updateStep = "prompt"
                holdTaps(PROMPT_OPENS_MS) // until Android's prompt covers the screen
                local.update { it.copy(installApkPath = file.absolutePath) }
                // It can't stay up for ever: donors can't give past it. An admin tapping it from afar has longer.
                while (withTimeoutOrNull(PROMPT_MS) { delay(PROMPT_OPENS_MS); heldFor(PROMPT_GONE_MS) { RemoteScreen.kioskInFront } } == null) {
                    if (remoteJob?.isActive == true) continue
                    RemoteScreen.bringBack(remote)
                    break
                }
                repo.log("info", "app_update_not_installed")
                updateStep = "closed"
            } finally {
                local.update { it.copy(updating = false) }
            }
        }
    }

    /** Nobody is giving, paying, typing a PIN or setting up here, and the reader isn't updating itself. */
    private fun unused() = RemoteScreen.kioskInFront && remote.remoteState() == RemoteState.Live &&
        ReaderManager.state.value.conn != ReaderConn.Updating

    /** Wait until [ok] has been true for [ms] without a break. */
    private suspend fun heldFor(ms: Long, ok: () -> Boolean) {
        var since = SystemClock.elapsedRealtime()
        while (true) {
            if (!ok()) since = SystemClock.elapsedRealtime() else if (SystemClock.elapsedRealtime() - since >= ms) return
            delay(IDLE_LOOK_MS)
        }
    }

    /** The UI has handed the downloaded APK to the system installer — clear the one-shot path. */
    fun consumeInstallApk() = local.update { it.copy(installApkPath = null) }

    /** The UI has opened the update URL in the browser (fallback) — clear the one-shot flag. */
    fun consumeOpenUpdate() = local.update { it.copy(openUpdatePending = false) }

    // ---- Giving flow (donor-facing) ----------------------------------------------------

    /** The request or payment in progress. Canceling it does not stop its last network call: that can still
     *  come back with a FAILURE instead of a cancellation, after the next gift has started. So everything
     *  launched here calls ensureActive() before it acts on a failure. */
    private var givingJob: Job? = null

    /** Set while the tuition flow is paused on the fee-confirm screen, waiting for the parent to
     *  accept the itemized total. Completed by [confirmTuitionFee] / [cancelGiving]; cleared by
     *  the coroutine that created it. Null the rest of the time, and null for every school that
     *  absorbs the processing fee — which is almost all of them. */
    private var feeGate: CompletableDeferred<Boolean>? = null

    private fun updateGiving(f: (GivingState) -> GivingState) {
        val config = ui.value.config
        local.update { l ->
            val giving = f(l.giving)
            // Held from the first touch until the screen is as the next donor finds it.
            val resting = giving.untouched && !giving.monthly && !giving.coverFees
            l.copy(giving = giving, giftCampaign = if (resting) null else activeCampaign(config, l))
        }
    }

    /** Until when (SystemClock.elapsedRealtime) taps start nothing — see [holdTaps]. */
    private var tapsHeldUntilMs = 0L

    /** Ignore payment taps for a moment after the screen under a finger changes, so the second half of a
     *  double tap on Cancel can't land on the amount tile that has just appeared there. */
    private fun holdTaps(ms: Long = TAP_HOLD_MS) {
        tapsHeldUntilMs = maxOf(tapsHeldUntilMs, SystemClock.elapsedRealtime() + ms)
    }

    /** An admin's touch from the remote screen is on its way through Android. It looks exactly like a
     *  donor's, so while it is, nothing on the giving home starts anything. */
    private var remoteTouching = false

    /** Whether starting a payment is refused right now. Every donor action that starts or advances one
     *  checks this first. Reads [local], never [ui], which lags it by a frame. */
    private fun paymentsBlocked(): Boolean {
        val l = local.value
        return l.overlay != Overlay.None || l.rePair != null || l.installing || remoteTouching || PaymentController.confirming || SystemClock.elapsedRealtime() < tapsHeldUntilMs
    }

    /** Drop a donation that has not reached a card yet, because PIN / maintenance / a lockout is taking
     *  over the screen. A card already read is money in flight and always runs to its end. */
    private fun stopPayment() {
        val step = local.value.giving.step
        if (step == GivingStep.Processing || step == GivingStep.Thanks || PaymentController.confirming) return
        cancelGiving()
    }

    /** The parent accepted the tuition + processing-fee total, so the reader may be armed. */
    fun confirmTuitionFee() {
        if (paymentsBlocked()) return
        feeGate?.complete(true)
    }

    private var autoReturnJob: Job? = null
    private var idleResetJob: Job? = null
    /** The touch-proof ceiling on the tuition balance screen — see [armTuitionHardReset]. */
    private var tuitionHardResetJob: Job? = null

    /** The active campaign: the gift under way's own, else the selected tab, else the main campaign. */
    private fun activeCampaign(): Campaign? = activeCampaign(ui.value.config, local.value)

    private fun activeCampaign(config: KioskConfig?, l: Local): Campaign? =
        l.giftCampaign ?: config?.campaignById(l.selectedCampaignId) ?: config?.mainCampaign

    /** Download a campaign background/logo (cached). Returns null → the UI uses the default look. */
    suspend fun image(url: String) = repo.image(url)

    /** Switch to a campaign tab: reset the flow to a fresh amount screen for that campaign and
     *  (re)arm the return-to-main countdown when it's not the main tab. */
    fun selectCampaign(id: String) {
        if (id == local.value.selectedCampaignId && local.value.giving.step == GivingStep.Amount) {
            onUserActivity(); return
        }
        if (PaymentController.confirming) return // as in cancelGiving
        givingJob?.cancel()
        PaymentController.cancelCollect()
        ReaderManager.clearPrompt()
        local.update { it.copy(selectedCampaignId = id, giving = GivingState(), giftCampaign = null) }
        rescheduleAutoReturn()
    }

    /** Any donor touch resets the return-to-main countdown (on a non-main tab) and the idle-abandon
     *  timer (mid-donation), so an actively-used kiosk is never yanked away. */
    fun onUserActivity() {
        if (local.value.giving.step == GivingStep.Amount) rescheduleAutoReturn()
        rescheduleIdleReset()
        reschedulePinTimeout()
    }

    private var pinTimeoutJob: Job? = null

    /** Close a PIN pad nobody has touched for a minute, so an accidental or abandoned one doesn't keep
     *  donors out. Re-armed when it opens and on every key. */
    private fun reschedulePinTimeout() {
        pinTimeoutJob?.cancel()
        if (local.value.overlay != Overlay.Pin) return
        pinTimeoutJob = viewModelScope.launch {
            delay(PIN_IDLE_MS)
            if (local.value.overlay == Overlay.Pin) closeOverlay()
        }
    }

    /** Reset an ABANDONED donation (Details/Card/Error left untouched) back to a fresh giving screen,
     *  so the next passer-by never sees a previous donor's name/email and the main appeal is restored.
     *  Armed on entering those steps (via the step observer in [start]) and extended by any touch.
     *  Excludes Processing (a payment is in flight — must finish) and Thanks (self-resets after 8s). */
    private fun rescheduleIdleReset() {
        idleResetJob?.cancel()
        val g = local.value.giving
        val step = g.step
        val armStep = step == GivingStep.LargeAmount || step == GivingStep.Details || step == GivingStep.Card || step == GivingStep.Error ||
            step == GivingStep.TuitionConfirm || step == GivingStep.TuitionInvoices
        // A tuition campaign rests on GivingStep.Amount, but the lookup shell there holds a typed
        // Student ID — which identifies a child and is enough to see their balance. That is not
        // something a walked-away parent should leave for the next person, and on the MAIN/single tab
        // the return-to-main timer never fires, so once anything is typed we arm the idle timer here
        // and clear the field on timeout.
        val tuitionDirty = step == GivingStep.Amount && activeCampaign()?.type == "tuition" &&
            g.tuition?.untouched == false
        // An amount pad someone walked away from goes back to the amounts, and Monthly to one-time, or the
        // next donor starts a monthly gift they never chose.
        val choosing = step == GivingStep.Amount && (g.enteringAmount || g.monthly)
        if (!armStep && !tuitionDirty && !choosing) {
            if (local.value.idleReturnStartedMs != null) local.update { it.copy(idleReturnStartedMs = null) }
            return
        }
        // Show the same return-to-menu countdown ring the tabs use. Typing a card takes a while, so the
        // card form gets longer. Once Pay is pressed the bank may be asking the donor to approve it on
        // their phone, and closing the form then throws away a payment that is about to go through.
        val timeout = when {
            g.manual?.confirming == true -> MANUAL_CONFIRM_MS
            g.manual != null -> MANUAL_IDLE_MS
            else -> IDLE_ABANDON_MS
        }
        local.update { it.copy(idleReturnStartedMs = System.currentTimeMillis()) }
        idleResetJob = viewModelScope.launch {
            delay(timeout)
            val cur = local.value.giving
            val s = cur.step
            if (s == GivingStep.LargeAmount || s == GivingStep.Details || s == GivingStep.Card || s == GivingStep.Error ||
                s == GivingStep.TuitionConfirm || s == GivingStep.TuitionInvoices || (s == GivingStep.Amount && (cur.enteringAmount || cur.monthly))
            ) {
                cancelGiving()
            } else if (s == GivingStep.Amount && activeCampaign()?.type == "tuition" &&
                cur.tuition?.untouched == false) {
                // Wipe the abandoned Student ID (and any looked-up family) back to a fresh lookup shell,
                // keeping the tile itself on screen — no restart, no lingering balance for a passer-by.
                updateTuition { TuitionState(schoolName = it.schoolName, tagline = it.tagline, available = it.available) }
                if (local.value.idleReturnStartedMs != null) local.update { it.copy(idleReturnStartedMs = null) }
            }
        }
    }

    /** Return the giving flow to the resting amount screen (after cancel / thank-you / error).
     *
     *  A tuition tile keeps its SHELL — the school's name, tagline and availability — because that is
     *  the tile's heading, fetched once when the campaign mounts and never re-fetched (the mount is
     *  keyed on the campaign id, which doesn't change). Wiping it left the Fees tab headed with the
     *  bare campaign title after every timeout. Everything about the FAMILY goes. */
    private fun resetGiving() {
        holdTaps()
        tuitionHardResetJob?.cancel()
        val shell = local.value.giving.tuition
        updateGiving {
            GivingState(
                tuition = shell?.let { TuitionState(schoolName = it.schoolName, tagline = it.tagline, available = it.available) },
            )
        }
        rescheduleAutoReturn()
    }

    /** Cancel the flow and go back to the amount screen. Too late once the card has been read: that payment
     *  finishes, and going back would show its result to the next donor. */
    fun cancelGiving() {
        if (PaymentController.confirming) return
        // Release the fee gate FIRST. Canceling the job would strand a coroutine suspended on it,
        // and the parent pressing Cancel on the fee screen must mean the same thing as walking away.
        feeGate?.complete(false)
        givingJob?.cancel()
        PaymentController.cancelCollect()
        ReaderManager.clearPrompt()
        resetGiving()
    }

    /** Arm/re-arm the "return to the main campaign after inactivity" timer — only on a non-main tab
     *  while idling on the amount screen. Starting a donation or selecting the main tab cancels it. */
    private fun rescheduleAutoReturn() {
        autoReturnJob?.cancel()
        val active = activeCampaign()
        val onNonMain = active != null && !active.isMain
        val idling = local.value.giving.step == GivingStep.Amount
        if (!onNonMain || !idling) {
            if (local.value.autoReturnStartedMs != null) local.update { it.copy(autoReturnStartedMs = null) }
            return
        }
        local.update { it.copy(autoReturnStartedMs = System.currentTimeMillis()) }
        autoReturnJob = viewModelScope.launch {
            delay(KIOSK_AUTO_RETURN_MS)
            val main = ui.value.config?.mainCampaign
            // Only return if we're still idling on the same non-main tab (no donation started meanwhile).
            if (main != null && local.value.selectedCampaignId != main.id && local.value.giving.step == GivingStep.Amount) {
                selectCampaign(main.id)
            }
        }
    }

    private fun cancelAutoReturn() {
        autoReturnJob?.cancel()
        if (local.value.autoReturnStartedMs != null) local.update { it.copy(autoReturnStartedMs = null) }
    }

    fun setDonorName(v: String) = updateGiving { it.copy(donorName = v.take(120)) }
    fun setDonorEmail(v: String) = updateGiving { it.copy(donorEmail = v.take(200)) }

    /** Choose one-time vs monthly on the amount screen (only when the campaign enabled monthly). */
    fun setMonthly(monthly: Boolean) {
        if (paymentsBlocked()) return
        onUserActivity()
        updateGiving { it.copy(monthly = monthly, error = null) }
    }

    /** Toggle covering the estimated card fee (only offered when the campaign allows it). A Zakat
     *  campaign forces fee-covering on, so the toggle is ignored there. */
    fun setCoverFees(v: Boolean) {
        if (paymentsBlocked()) return
        onUserActivity()
        if (activeCampaign()?.forceCoverFees == true) return // Zakat: the fee is always covered
        updateGiving { it.copy(coverFees = v) }
    }

    /** Open or close the "Choose your own amount" pad. */
    fun setEnteringAmount(open: Boolean) {
        if (open && paymentsBlocked()) return
        updateGiving { it.copy(enteringAmount = open) }
    }

    /** Pick an amount (minor units). For a large gift (≥ the admin's threshold) we first suggest a
     *  cheaper way to give (bank transfer / Zelle); otherwise proceed to details/card. */
    fun chooseAmount(amountMinor: Long) {
        if (paymentsBlocked()) return
        if (amountMinor <= 0) return
        cancelAutoReturn() // a donation is starting — don't yank the donor back to the main tab
        val cfg = ui.value.config
        val threshold = cfg?.largeAmountThresholdMinor ?: 0L
        val hasAlternative = !cfg?.largeAmountNote.isNullOrBlank() || !cfg?.largeAmountImage.isNullOrBlank()
        if (threshold > 0 && amountMinor >= threshold && hasAlternative) {
            // Interpose the large-donation screen — the donor can read the alternative, then either
            // give by card anyway or cancel. The idle-abandon timer + ring cover this step too.
            updateGiving { it.copy(amountMinor = amountMinor, error = null, step = GivingStep.LargeAmount) }
            return
        }
        proceedAfterAmount(amountMinor)
    }

    /** From the large-donation suggestion, the donor chose to give by card anyway. */
    fun proceedDespiteLargeAmount() {
        if (paymentsBlocked()) return
        val amt = local.value.giving.amountMinor
        if (amt <= 0) { resetGiving(); return }
        proceedAfterAmount(amt)
    }

    /** Decide the next step for a chosen amount: the details step for name/email prompts, monthly, a gift
     *  large enough that this campaign requires donor details, OR when the campaign covers fees (its
     *  toggle/Zakat note lives there); otherwise straight to card.
     *  A Zakat (forceCoverFees) campaign always covers the fee, so we set that on the giving state. */
    private fun proceedAfterAmount(amountMinor: Long) {
        val cfg = ui.value.config
        val campaign = activeCampaign()
        val monthly = local.value.giving.monthly
        val forced = campaign?.forceCoverFees == true
        val wantsDetails = monthly ||
            campaign?.requiresDonorInfo(amountMinor) == true ||
            (cfg?.namePolicy ?: "off") != "off" ||
            (cfg?.emailPolicy ?: "off") != "off" ||
            campaign?.coverFees == true
        updateGiving {
            it.copy(
                amountMinor = amountMinor,
                coverFees = if (forced) true else it.coverFees,
                error = null,
                step = if (wantsDetails) GivingStep.Details else GivingStep.Card,
            )
        }
        if (!wantsDetails) startCollect()
    }

    /** Continue from the details step (validating required name/email; both required for monthly and for
     *  a gift at or above the campaign's donor-info amount). */
    fun submitDetails() {
        if (paymentsBlocked()) return
        val cfg = ui.value.config
        val g = local.value.giving
        val bothRequired = g.monthly || activeCampaign()?.requiresDonorInfo(g.amountMinor) == true
        val nameRequired = bothRequired || cfg?.namePolicy == "required"
        val emailRequired = bothRequired || cfg?.emailPolicy == "required"
        when {
            nameRequired && g.donorName.isBlank() ->
                updateGiving { it.copy(error = "Please enter your name.") }
            emailRequired && !isDonorEmail(g.donorEmail) ->
                updateGiving { it.copy(error = "Please enter a valid email for your receipt.") }
            g.donorEmail.isNotBlank() && !isDonorEmail(g.donorEmail) ->
                updateGiving { it.copy(error = "That email doesn’t look right.") }
            else -> {
                updateGiving { it.copy(error = null, step = GivingStep.Card) }
                startCollect()
            }
        }
    }

    /** From the error screen, try again (back to the amount screen for this campaign). */
    fun retryGiving() = resetGiving()

    private fun startCollect() {
        val g = local.value.giving
        val campaign = activeCampaign()
        if (campaign == null) {
            updateGiving { it.copy(step = GivingStep.Error, busy = false, error = "Giving isn’t set up yet.") }
            return
        }
        val readerConnected = ui.value.reader.conn == ReaderConn.Connected
        if (g.monthly) {
            // Monthly needs the reader — the reusable card comes from a card-present charge, so it
            // can't be set up by keyed entry or on a cross-account campaign.
            // readerCapable is NOT consulted any more: this build re-registers the reader against the
            // campaign's own Stripe account (startReaderCollect → ReaderManager.registerFor), so a
            // cross-account campaign can use it too. The server still computes the flag for OLDER
            // tablets, which cannot do that and must keep routing those campaigns to keyed entry.
            if (!readerConnected) {
                updateGiving { it.copy(step = GivingStep.Error, busy = false, error = "Monthly giving needs the card reader. Please give a one-time gift, or ask a volunteer.") }
                return
            }
            startReaderCollect(campaign)
            return
        }
        // Keyed entry when the campaign can't use the reader (a different Stripe account) OR no reader
        // is connected; otherwise collect on the reader (the keyed button is a fallback on the card step).
        if (!readerConnected) startManualCollect() else startReaderCollect(campaign)
    }

    /** Collect on the M2 reader (card-present), verify server-side, record, thank the donor. */
    private fun startReaderCollect(campaign: Campaign) {
        val g = local.value.giving
        updateGiving { it.copy(step = GivingStep.Card, busy = true, error = null) }
        givingJob?.cancel()
        val monthly = g.monthly
        val kind = if (monthly) "monthly" else "one_time"
        givingJob = viewModelScope.launch {
            val name = g.donorName.trim().ifBlank { null }
            val email = g.donorEmail.trim().ifBlank { null }
            val idem = UUID.randomUUID().toString()
            repo.log("info", "donation_started", "${g.amountMinor} minor · $kind · ${campaign.title}")
            // MAKE SURE THE READER ANSWERS TO THIS CAMPAIGN’S STRIPE ACCOUNT before creating the
            // intent. A reader is registered to one account and is refused a PaymentIntent belonging
            // to another, so a campaign that settles elsewhere needs the reader re-registered first.
            // Asking the server for a token scoped to this campaign is also how we learn WHICH account
            // that is — the tablet never needs to be told the account ids in advance.
            //
            // The overwhelmingly common case (the main campaign, already registered) costs one cheap
            // request and no reader work at all. Only a cross-account campaign pays the re-registration,
            // and only at the moment someone actually donates to it.
            val conn = try {
                repo.getConnectionToken(campaign.id)
            } catch (c: CancellationException) {
                throw c
            } catch (e: Exception) {
                null
            }
            if (conn != null && !ReaderManager.registerFor(campaign.id, conn.accountId, conn.locationId)) {
                ensureActive()
                // Could not put the reader on that account — fall back to typed entry rather than
                // failing the donation. The donor still gives; they just type the card. (Not a monthly
                // one: startManualCollect says so instead of taking it once.)
                repo.log("warn", "reader_account_switch_failed", campaign.title)
                startManualCollect()
                return@launch
            }
            // NB: rethrow CancellationException on every suspend call below. This job is canceled
            // when the donor switches to keyed entry (enterManually → startManualCollect); if we
            // swallowed the cancellation we'd fall through and briefly flash the "Sorry" error screen
            // before the card form opened. Rethrowing ends the superseded job silently.
            // Keep the REASON. It used to be discarded here and the log line said only "monthly", so
            // four separate reports of "Sorry, we couldn't start the payment" had nothing to diagnose
            // from: a server error, a timeout and a Stripe refusal all looked identical from the tablet.
            var createWhy = ""
            var refused: Exception? = null
            var said: String? = null // the server's own words when it refuses a monthly gift
            val pi = try {
                repo.createPaymentIntent(g.amountMinor, campaign.id, name, email, monthly, manual = false, coverFees = g.coverFees, idem)
            } catch (c: CancellationException) {
                throw c
            } catch (e: Exception) {
                createWhy = (e.javaClass.simpleName + ": " + e.message.orEmpty()).take(240)
                refused = e
                if (monthly && e is ApiException && e.status == 409) said = e.message
                null
            }
            if (pi == null) {
                ensureActive()
                repo.log("warn", "donation_create_failed", "$kind · $createWhy")
                updateGiving { it.copy(step = GivingStep.Error, busy = false, error = said ?: whyNotStarted(refused, "Couldn’t start the payment. Please try again.")) }
                repo.flushLogs()
                return@launch
            }
            // Show the server's authoritative charge from here on (matches what Stripe will take,
            // even if this kiosk's cover-fee/Zakat config hasn't synced yet).
            updateGiving { it.copy(serverChargeMinor = pi.chargeMinor) }
            var collectWhy = ""
            val piId = try {
                PaymentController.collectAndConfirm(pi.clientSecret, savingCard = monthly)
            } catch (c: CancellationException) {
                ReaderManager.clearPrompt()
                throw c
            } catch (e: Exception) {
                collectWhy = (e.javaClass.simpleName + ": " + e.message.orEmpty()).take(240)
                null
            }
            ReaderManager.clearPrompt()
            if (piId == null) {
                ensureActive()
                // The "tap your card" prompt appearing for a split second and then vanishing lands
                // HERE, so this line is the one that explains it.
                repo.log("warn", "donation_collect_failed", pi.id + " · " + collectWhy)
                updateGiving { it.copy(step = GivingStep.Error, busy = false, error = "That didn’t go through — no charge was made. Try again?") }
                repo.flushLogs()
                return@launch
            }
            // Card read — the payment is now authorized on the reader. Complete it in a NonCancellable
            // block so a late cancel / tab-switch can't orphan the authorized charge: the server always
            // captures + records it, and the donor sees the thank-you they earned.
            withContext(NonCancellable) {
                updateGiving { it.copy(step = GivingStep.Processing, busy = true) }
                val end = repo.finishDonation(piId)
                val result = (end as? Finish.Answered)?.result
                if (result?.succeeded == true) {
                    val outcome = when {
                        !result.monthlyRequested -> MonthlyOutcome.None
                        result.monthlyCreated -> MonthlyOutcome.Created
                        else -> MonthlyOutcome.NotSupported
                    }
                    repo.log("info", "donation_succeeded", "${result.amountMinor} ${result.currency} · $kind${if (result.monthlyRequested) " · monthly=${result.monthlyCreated}" else ""}")
                    updateGiving { it.copy(step = GivingStep.Thanks, busy = false, monthlyOutcome = outcome) }
                    viewModelScope.launch {
                        delay(THANKS_MS)
                        if (local.value.giving.step == GivingStep.Thanks) resetGiving()
                    }
                } else {
                    notTaken(end, "donation_not_succeeded", "$piId · $kind · status=${result?.status ?: "unknown"}")
                }
                repo.flushLogs()
            }
        }
    }

    /** Trying again can't help a kiosk its server doesn't know, so don't ask a donor to. */
    private fun whyNotStarted(e: Exception?, otherwise: String) =
        if ((e as? ApiException)?.status == 401) "This kiosk needs to be set up again, so it can’t take payments. Please tell a volunteer." else otherwise

    /** Monthly was asked for and can't be done. Say so: never take the gift once instead without asking. */
    private fun monthlyFailed() = updateGiving {
        it.copy(
            step = GivingStep.Error,
            busy = false,
            error = "Monthly giving couldn’t be set up, so nothing was charged. Please try again, or give a one-time gift instead.",
        )
    }

    /** A card was read, but there is no thank-you to show. "No charge was made" only when we know it. */
    private fun notTaken(end: Finish<*>, event: String, detail: String) {
        val unknown = end == Finish.Unknown
        repo.log("warn", if (unknown) "payment_unconfirmed" else event, detail)
        updateGiving {
            it.copy(
                step = GivingStep.Error,
                busy = false,
                unconfirmed = unknown,
                error = if (unknown) {
                    "We couldn’t confirm your payment yet. Please don’t pay again: if it went through, it will be recorded automatically."
                } else {
                    "That didn’t go through — no charge was made. Try again?"
                },
            )
        }
    }

    /** Enter a card by hand (Stripe's on-device form) instead of the reader. Creates a keyed card
     *  PaymentIntent, then hands its client secret to the UI (KioskRoot) to present PaymentSheet. */
    private fun startManualCollect() {
        val g = local.value.giving
        if (g.monthly) return monthlyFailed() // a typed card can only be charged once
        val campaign = activeCampaign()
        // preparingManual → the card screen shows a calm "opening card entry" state (not the reader's
        // tap prompt) so switching from the reader to keyed entry is seamless.
        updateGiving { it.copy(step = GivingStep.Card, busy = true, error = null, manual = null, preparingManual = true) }
        givingJob?.cancel()
        PaymentController.cancelCollect()
        ReaderManager.clearPrompt()
        givingJob = viewModelScope.launch {
            val name = g.donorName.trim().ifBlank { null }
            val email = g.donorEmail.trim().ifBlank { null }
            val idem = UUID.randomUUID().toString()
            repo.log("info", "donation_started", "${g.amountMinor} minor · manual · ${campaign?.title ?: ""}")
            var manualWhy = ""
            var refused: Exception? = null
            val pi = try {
                repo.createPaymentIntent(g.amountMinor, campaign?.id, name, email, monthly = false, manual = true, coverFees = g.coverFees, idem)
            } catch (c: CancellationException) {
                throw c // superseded/canceled — don't flash an error
            } catch (e: Exception) {
                manualWhy = (e.javaClass.simpleName + ": " + e.message.orEmpty()).take(240)
                refused = e
                null
            }
            // The publishable key comes back with the manual PI; fall back to the one in config (the
            // server always injects it now) so a blank field on the PI can't strand keyed entry.
            val pk = pi?.publishableKey?.takeIf { it.isNotBlank() } ?: ui.value.config?.publishableKey?.takeIf { it.isNotBlank() }
            if (pi == null || pi.clientSecret.isBlank() || pk.isNullOrBlank()) {
                ensureActive()
                repo.log(
                    "warn",
                    "donation_create_failed",
                    "manual · " + manualWhy.ifBlank { if (pi == null) "no intent" else "missing client secret or publishable key" },
                )
                updateGiving { it.copy(step = GivingStep.Error, busy = false, error = whyNotStarted(refused, "Couldn’t start card entry. Please try again."), preparingManual = false) }
                repo.flushLogs()
                return@launch
            }
            updateGiving { it.copy(serverChargeMinor = pi.chargeMinor, preparingManual = false, manual = ManualEntry(pi.id, pi.clientSecret, pk, pi.chargeMinor, ui.value.config?.currency.orEmpty())) }
        }
    }

    /** From the Card step (with a reader connected) the donor chose to type their card instead. The
     *  button is only shown when manual entry is enabled, so this just starts the keyed flow. */
    fun enterManually() {
        if (paymentsBlocked()) return
        startManualCollect()
    }

    /** Pay was pressed on the card form, or Stripe turned the card down and the donor may try again. */
    fun onManualConfirming(confirming: Boolean) =
        updateGiving { it.copy(manual = it.manual?.copy(confirming = confirming)) }

    /** The UI finished presenting the manual card form — verify with Stripe + record, or handle a
     *  cancel/failure. Never trusts the sheet's word: a donation is recorded only after /complete. */
    fun onManualResult(result: ManualResult, detail: String? = null) {
        val m = local.value.giving.manual ?: return
        updateGiving { it.copy(manual = null) }
        when (result) {
            ManualResult.Canceled -> resetGiving()
            ManualResult.Failed -> {
                // Log the actual Stripe/PaymentSheet reason (Devices → Logs) so failures are diagnosable.
                repo.log("warn", "donation_manual_failed", detail?.takeIf { it.isNotBlank() } ?: m.piId)
                updateGiving { it.copy(step = GivingStep.Error, busy = false, error = "That card didn’t go through — no charge was made. Try again?") }
                viewModelScope.launch { repo.flushLogs() }
            }
            ManualResult.Completed -> {
                updateGiving { it.copy(step = GivingStep.Processing, busy = true) }
                viewModelScope.launch {
                    val end = repo.finishDonation(m.piId)
                    val res = (end as? Finish.Answered)?.result
                    if (res?.succeeded == true) {
                        repo.log("info", "donation_succeeded", "${res.amountMinor} ${res.currency} · manual")
                        updateGiving { it.copy(step = GivingStep.Thanks, busy = false, monthlyOutcome = MonthlyOutcome.None) }
                        viewModelScope.launch { delay(THANKS_MS); if (local.value.giving.step == GivingStep.Thanks) resetGiving() }
                    } else {
                        notTaken(end, "donation_not_succeeded", "${m.piId} · manual · status=${res?.status ?: "unknown"}")
                    }
                    repo.flushLogs()
                }
            }
        }
    }

    // ── Tuition (students/billing) — a `tuition` campaign shells out to OpenMasjid Students ──────
    private fun updateTuition(f: (TuitionState) -> TuitionState) =
        updateGiving { it.copy(tuition = f(it.tuition ?: TuitionState())) }

    /** Enter/refresh the tuition shell for the active campaign: ensure state exists + fetch the school
     *  label + whether tuition is available. Called by the lookup screen on mount and once a minute after. */
    fun onTuitionStart() {
        val c = activeCampaign() ?: return
        if (c.type != "tuition") return
        if (local.value.giving.tuition == null) updateGiving { it.copy(tuition = TuitionState()) }
        viewModelScope.launch {
            // Fetch the school label + availability. A transient blip must NOT hard-disable the tile. Retry
            // a few times, and on total failure keep the prior/default availability (fail-soft: the lookup
            // shell stays and a real outage is surfaced kindly at lookup time).
            var info = runCatching { repo.tuitionInfo() }.getOrNull()
            var tries = 0
            while (info == null && tries < 2) {
                delay(2_000L)
                info = runCatching { repo.tuitionInfo() }.getOrNull()
                tries++
            }
            updateTuition {
                it.copy(
                    schoolName = info?.schoolName ?: it.schoolName,
                    tagline = info?.tagline ?: it.tagline,
                    available = info?.enabled ?: it.available,
                    // The advance/floor policy also arrives with the lookup; keeping it here too means
                    // the pay screen is right even on the first paint after a config change.
                    allowAdvance = info?.allowAdvance ?: it.allowAdvance,
                    minAmountMinor = info?.minAmountMinor ?: it.minAmountMinor,
                )
            }
        }
    }

    // Typing re-arms the idle-abandon timer (and the return-to-main timer on a non-main tab) so an
    // abandoned Student ID is always cleared — see rescheduleIdleReset's tuition branch. The ID is
    // normalized the way the school does it (uppercase, no spaces/hyphens) so "yus-1234" just works.
    fun setTuitionStudentCode(v: String) {
        if (remoteTouching) return
        updateTuition { it.copy(studentCode = v.uppercase().filter { ch -> ch != ' ' && ch != '-' }.take(32), notFound = false, error = null) }
        onUserActivity()
    }

    /** Step 1 (contract v2 §11.0): resolve the typed Student ID to a child's name and ask the parent to
     *  confirm it. No balance is fetched yet — that confirmation is what replaced the PIN, so a
     *  mistyped ID is caught here rather than paying a stranger's bill. A mistyped/unknown/locked ID is
     *  a uniform "not found"; a broker outage is "temporarily unavailable" (never "wrong ID"). */
    fun tuitionIdentify() {
        if (paymentsBlocked()) return
        onUserActivity()
        val c = activeCampaign() ?: return
        val t = local.value.giving.tuition ?: return
        if (t.studentCode.isBlank()) {
            updateTuition { it.copy(error = "Enter the Student ID.") }
            return
        }
        updateTuition { it.copy(looking = true, notFound = false, error = null) }
        givingJob?.cancel()
        givingJob = viewModelScope.launch {
            val res = runCatching { repo.tuitionIdentify(c.id, t.studentCode.trim()) }.getOrNull()
            ensureActive()
            when {
                res == null -> updateTuition { it.copy(looking = false, error = "Tuition is temporarily unavailable — please try again.") }
                !res.found -> updateTuition { it.copy(looking = false, notFound = true) }
                else -> {
                    updateGiving {
                        it.copy(
                            step = GivingStep.TuitionConfirm,
                            error = null,
                            tuition = (it.tuition ?: TuitionState()).copy(looking = false, notFound = false, error = null, identifiedName = res.name),
                        )
                    }
                    rescheduleIdleReset()
                }
            }
        }
    }

    /** "No, that's not my child" — back to the ID entry with the mistyped code cleared. */
    fun tuitionRejectStudent() {
        onUserActivity()
        givingJob?.cancel()
        updateGiving {
            it.copy(
                step = GivingStep.Amount,
                error = null,
                tuition = (it.tuition ?: TuitionState()).copy(studentCode = "", identifiedName = "", looking = false, notFound = false, error = null),
            )
        }
        rescheduleIdleReset()
    }

    /** Step 2: the parent confirmed the name → fetch the balance for that SAME Student ID and move to
     *  the invoices step. */
    fun tuitionConfirmStudent() {
        onUserActivity()
        val c = activeCampaign() ?: return
        val t = local.value.giving.tuition ?: return
        if (t.studentCode.isBlank()) return
        updateTuition { it.copy(looking = true, notFound = false, error = null) }
        givingJob?.cancel()
        givingJob = viewModelScope.launch {
            val res = runCatching { repo.tuitionLookup(c.id, t.studentCode.trim()) }.getOrNull()
            ensureActive()
            when {
                res == null -> updateTuition { it.copy(looking = false, error = "Tuition is temporarily unavailable — please try again.") }
                // Vanishingly rare (identify just matched it) — send them back to the ID screen rather
                // than stranding them on a confirmation for a child we can no longer price.
                !res.found -> updateGiving {
                    it.copy(
                        step = GivingStep.Amount,
                        tuition = (it.tuition ?: TuitionState()).copy(looking = false, notFound = true, identifiedName = ""),
                    )
                }
                else -> {
                    val fam = res.family!!
                    updateGiving {
                        it.copy(
                            step = GivingStep.TuitionInvoices,
                            error = null,
                            tuition = (it.tuition ?: TuitionState()).copy(
                                looking = false,
                                notFound = false,
                                error = null,
                                session = fam.session,
                                familyLabel = fam.label,
                                balanceMinor = fam.balanceMinor,
                                creditMinor = fam.creditMinor,
                                allowAdvance = fam.allowAdvance,
                                minAmountMinor = fam.minAmountMinor,
                                currency = fam.currency,
                                students = fam.students.map { s ->
                                    TuitionStudentUi(
                                        key = s.key,
                                        name = s.name,
                                        balanceMinor = s.balanceMinor,
                                        creditMinor = s.creditMinor,
                                        invoices = s.invoices.map { i ->
                                            TuitionInvoiceUi(
                                                i.id,
                                                i.label,
                                                i.dueDate,
                                                i.balanceMinor,
                                                i.studentName,
                                                i.items.map { line -> TuitionItemUi(line.id, line.label, line.kind, line.amountMinor, line.balanceMinor) },
                                                dueLabel = i.dueLabel,
                                            )
                                        },
                                        firstName = s.firstName,
                                    )
                                },
                                payFull = true,
                                selected = emptySet(),
                            ),
                        )
                    }
                    rescheduleIdleReset()
                    armTuitionHardReset()
                }
            }
        }
    }

    /** A HARD ceiling on how long a named family's balance may sit on the wall.
     *
     *  The 45-second idle timer is extended by every touch, which is right for a donation in progress
     *  — nobody should be yanked away mid-flow. It is wrong for a balance screen: a parent who is
     *  stuck, or reading, or just resting a hand on the tablet keeps their children's names, bills and
     *  arrears on a foyer screen indefinitely, and that is the one thing this screen must not do.
     *  So this deadline is NOT reset by activity. It never interrupts a payment: by the time the card
     *  is being collected the step has moved past the balance screen and the check below no-ops. */
    private fun armTuitionHardReset() {
        tuitionHardResetJob?.cancel()
        tuitionHardResetJob = viewModelScope.launch {
            delay(TUITION_MAX_ON_SCREEN_MS)
            val s = local.value.giving.step
            // TuitionFeeConfirm is in this list too: it sits BEFORE the card is collected, so a parent
            // who walks away at the fee screen would otherwise strand the kiosk on it until someone
            // noticed. cancelGiving releases the fee gate, so the waiting coroutine unwinds cleanly.
            if (s == GivingStep.TuitionConfirm || s == GivingStep.TuitionInvoices || s == GivingStep.TuitionFeeConfirm) cancelGiving()
        }
    }

    fun setTuitionPayFull(full: Boolean) {
        onUserActivity()
        updateTuition { it.copy(payFull = full, error = null) }
    }

    /** Tick or untick one unit of the bill — a LINE where the school itemizes its bills, else the whole
     *  bill (contract 0.43.0 §11.0b). */
    fun toggleTuitionUnit(id: String) {
        onUserActivity()
        updateTuition { st -> st.copy(payFull = false, error = null, selected = if (st.selected.contains(id)) st.selected - id else st.selected + id) }
    }

    /** Tick or untick a whole bill at once — every payable line of it, so a parent who wants the lot
     *  doesn't have to tap each line. */
    fun toggleTuitionInvoice(id: String) {
        onUserActivity()
        updateTuition { st ->
            val inv = st.invoices.firstOrNull { it.id == id } ?: return@updateTuition st
            val units = st.unitsOf(inv)
            val allOn = units.isNotEmpty() && units.all { st.selected.contains(it) }
            st.copy(payFull = false, error = null, selected = if (allOn) st.selected - units.toSet() else st.selected + units.toSet())
        }
    }

    /** Pay tuition on the reader: the whole balance, the ticked bills/lines, or — when [amountMinor] is
     *  given — a typed amount, which may be a part payment or money paid AHEAD of any bill (0.41.0),
     *  for one named child. Mirrors the donation reader flow, but the amount is recomputed server-side
     *  from the held session, and it records a "payment" into the Students ledger — never a donation. */
    fun payTuition() = payTuitionInternal(null, "")

    /** Pay a TYPED amount — a part payment, or money paid ahead when nothing is due. [studentKey] names
     *  the child whose ledger it belongs to (blank = the household, walked oldest-due-first). */
    fun payTuitionAmount(amountMinor: Long, studentKey: String = "") = payTuitionInternal(amountMinor, studentKey)

    private fun payTuitionInternal(amountMinor: Long?, studentKey: String) {
        if (paymentsBlocked()) return
        val t = local.value.giving.tuition ?: return
        val readerConnected = ui.value.reader.conn == ReaderConn.Connected
        if (!readerConnected) {
            updateGiving { it.copy(step = GivingStep.Error, error = "The card reader isn’t connected. Please ask a volunteer.") }
            return
        }
        val payFull = t.payFull
        // Only ids that are still real: a selection made before a refresh must never survive into a
        // charge as a made-up id (the server would refuse it anyway, after the parent had committed).
        val ids = t.selected.filter { t.unitAmount(it) > 0 }
        if (amountMinor == null && !payFull && ids.isEmpty()) {
            updateTuition { it.copy(error = "Choose at least one item to pay, or pay the full balance.") }
            return
        }
        // Belt to the server's braces: it re-checks the floor against its own copy of the school's
        // settings. The pad shows the actual minimum, so this line only has to stop the charge.
        if (amountMinor != null && amountMinor < t.minAmountMinor) {
            updateTuition { it.copy(error = "That's below the smallest payment this school accepts.") }
            return
        }
        val pay = when {
            amountMinor != null -> TuitionPay.Amount(amountMinor, studentKey)
            payFull -> TuitionPay.Full
            // Lines where the school itemizes its bills, whole bills where it doesn't. Never both in
            // one charge — the provider takes one breakdown or the other.
            t.itemized -> TuitionPay.Items(ids)
            else -> TuitionPay.Invoices(ids)
        }
        // Show the amount immediately on the Card/Processing/Thanks screens (no "$0" flash before the
        // PI round-trip). This is a DISPLAY estimate from the looked-up balances; the server recomputes
        // the authoritative charge from the held session and serverChargeMinor overrides it below.
        val displayMinor = when {
            amountMinor != null -> amountMinor
            // The open bills, not the netted household balance — see TuitionState.dueMinor.
            payFull -> t.dueMinor
            else -> ids.sumOf { t.unitAmount(it) }
        }
        updateGiving { it.copy(step = GivingStep.Card, busy = true, error = null, amountMinor = displayMinor) }
        givingJob?.cancel()
        givingJob = viewModelScope.launch {
            val idem = UUID.randomUUID().toString()
            repo.log("info", "tuition_started", if (amountMinor != null) "typedAmount" else "payFull=$payFull items=${ids.size}")
            var refused: Exception? = null
            val pi = try {
                repo.createTuitionPaymentIntent(t.session, pay, idem)
            } catch (c: CancellationException) {
                throw c
            } catch (e: Exception) {
                refused = e
                null
            }
            if (pi == null) {
                ensureActive()
                repo.log("warn", "tuition_create_failed", "")
                // 409: the reader isn't on the school's Stripe account, so trying again can't help.
                val otherwise = refused?.takeIf { it is ApiException && it.status == 409 }?.message ?: "Couldn’t start the payment. Please try again."
                updateGiving { it.copy(step = GivingStep.Error, busy = false, error = whyNotStarted(refused, otherwise)) }
                repo.flushLogs()
                return@launch
            }
            updateGiving { it.copy(serverChargeMinor = pi.chargeMinor) }

            // ── The payer covered Stripe's cut: show them the split and WAIT (§11.4) ──
            // Only when there is a fee — a school that absorbs it (almost all of them) sees exactly
            // the flow it always had, with no extra tap. This gate sits before the reader is armed on
            // purpose: a total that first appears on the card reader is the thing that generates
            // phone calls to the office, and the parent has to be told plainly whose money it is.
            if (pi.feeMinor > 0L) {
                val gate = CompletableDeferred<Boolean>()
                feeGate = gate
                updateGiving {
                    it.copy(
                        step = GivingStep.TuitionFeeConfirm,
                        busy = false,
                        feeQuote = TuitionFeeQuote(pi.tuitionMinor, pi.feeMinor, pi.chargeMinor, t.currency),
                    )
                }
                repo.log("info", "tuition_fee_quoted", "${pi.tuitionMinor}+${pi.feeMinor}=${pi.chargeMinor}")
                val agreed = try {
                    gate.await()
                } finally {
                    feeGate = null
                }
                if (!agreed) {
                    // They backed out before anything was collected. The PaymentIntent is simply
                    // abandoned — nothing was charged, and Stripe expires it on its own.
                    repo.log("info", "tuition_fee_declined", pi.id)
                    updateGiving { it.copy(feeQuote = null, busy = false) }
                    resetGiving()
                    repo.flushLogs()
                    return@launch
                }
                updateGiving { it.copy(step = GivingStep.Card, busy = true, feeQuote = null) }
            }

            // Tuition always settles to the PRIMARY account (the server creates it there), so the reader
            // goes back to it first: after a donation to an appeal on another account it is still
            // registered there, and the collect would be refused. Nothing happens if it is already there.
            val conn = try {
                repo.getConnectionToken("")
            } catch (c: CancellationException) {
                throw c
            } catch (e: Exception) {
                null
            }
            if (conn != null && !ReaderManager.registerFor("", conn.accountId, conn.locationId)) {
                ensureActive()
                repo.log("warn", "reader_account_switch_failed", "tuition")
                updateGiving { it.copy(step = GivingStep.Error, busy = false, error = "The card reader couldn’t get ready — no charge was made. Try again?") }
                repo.flushLogs()
                return@launch
            }

            val piId = try {
                PaymentController.collectAndConfirm(pi.clientSecret)
            } catch (c: CancellationException) {
                ReaderManager.clearPrompt()
                throw c
            } catch (e: Exception) {
                null
            }
            ReaderManager.clearPrompt()
            if (piId == null) {
                ensureActive()
                repo.log("warn", "tuition_collect_failed", pi.id)
                updateGiving { it.copy(step = GivingStep.Error, busy = false, error = "That didn’t go through — no charge was made. Try again?") }
                repo.flushLogs()
                return@launch
            }
            withContext(NonCancellable) {
                updateGiving { it.copy(step = GivingStep.Processing, busy = true) }
                val end = repo.finishTuition(piId)
                val result = (end as? Finish.Answered)?.result
                if (result?.succeeded == true) {
                    repo.log("info", "tuition_succeeded", "${result.amountMinor} ${result.currency}")
                    updateGiving { it.copy(step = GivingStep.Thanks, busy = false, monthlyOutcome = MonthlyOutcome.None) }
                    viewModelScope.launch {
                        delay(THANKS_MS)
                        if (local.value.giving.step == GivingStep.Thanks) resetGiving()
                    }
                } else {
                    notTaken(end, "tuition_not_succeeded", "$piId · status=${result?.status ?: "unknown"}")
                }
                repo.flushLogs()
            }
        }
    }

    // ---- Pairing form actions ----------------------------------------------------------

    fun onUrlChange(value: String) = local.update { it.copy(form = it.form.copy(url = value, error = null)) }

    fun onCodeChange(value: String) {
        val digits = value.filter(Char::isDigit).take(6)
        local.update { it.copy(form = it.form.copy(code = digits, error = null)) }
    }

    fun onNameChange(value: String) = local.update { it.copy(form = it.form.copy(name = value)) }

    /** Yes or no to the address a link brought. A yes only fills in the box: the code is still to type. */
    fun answerPairOffer(use: Boolean) {
        val address = PairLink.offered.value
        PairLink.offered.value = null
        if (use && address != null) onUrlChange(address)
    }

    fun pair() {
        val form = local.value.form
        if (form.busy) return
        viewModelScope.launch {
            // Setup is opened BEFORE pairing: saving the pairing is what leaves this screen, and the
            // giving screen must not flash up in between. Nothing shows it while still unpaired.
            local.update { it.lockedAgain().copy(overlay = Overlay.Setup, form = it.form.copy(busy = true, error = null)) }
            when (val result = repo.pair(form.url, form.code, form.name)) {
                is PairResult.Success ->
                    local.update { it.copy(form = it.form.copy(busy = false)) }
                is PairResult.Failed ->
                    local.update { it.copy(overlay = Overlay.None, form = it.form.copy(busy = false, error = result.reason)) }
            }
        }
    }

    // ---- Hidden gesture / PIN ----------------------------------------------------------

    private val cornerTaps = ArrayDeque<Long>()

    /** Records a rapid tap on the attract screen; 10 within 3s reveals the unlock/settings path. */
    fun onSecretTap() {
        if (remoteTouching) return
        val now = System.currentTimeMillis()
        cornerTaps.addLast(now)
        while (cornerTaps.isNotEmpty() && now - cornerTaps.first() > SECRET_WINDOW_MS) cornerTaps.removeFirst()
        if (cornerTaps.size >= SECRET_TAPS) {
            cornerTaps.clear()
            // ALWAYS the PIN screen, and [submitPin] is the only thing that opens maintenance from it.
            // With no PIN on this tablet it says so and opens nothing: anyone can tap ten times, and
            // maintenance leads to Android settings, re-pairing and removing the full lock. A PIN set in
            // Admin → Devices reaches a paired tablet at its next check-in, so nobody is shut out; and
            // the setup step after pairing asks for no PIN.
            local.update { it.copy(overlay = Overlay.Pin, maintUnlockedViaPin = false) }
            stopPayment()
            reschedulePinTimeout()
        }
    }

    fun submitPin(pin: String) {
        val state = local.value
        val now = System.currentTimeMillis()
        if (state.pin.verifying || now < state.pin.lockedUntilMs) return
        val hash = ui.value.config?.pinHash.orEmpty()
        if (hash.isBlank()) return // nothing to check against, so nothing opens and nothing counts as wrong
        viewModelScope.launch {
            local.update { it.copy(pin = it.pin.copy(verifying = true, wrong = false)) }
            val ok = repo.verifyPin(pin, hash)
            // Cancelled (or timed out) while checking: closeOverlay cleared `verifying`, so this answer
            // belongs to a pad that is gone and must not open maintenance. A WRONG one still counts
            // below, or Cancel would be a way round the backoff.
            val abandoned = local.value.let { it.overlay != Overlay.Pin || !it.pin.verifying }
            if (ok && abandoned) return@launch
            if (ok) {
                repo.log("info", "kiosk_unlocked")
                local.update { it.copy(overlay = Overlay.Maintenance, pin = PinState(), maintUnlockedViaPin = true) }
                runCatching { repo.store.savePinLockout(0, 0L) }
            } else {
                val attempts = local.value.pin.attempts + 1
                val until = backoffUntil(attempts)
                local.update { it.copy(pin = it.pin.copy(verifying = false, wrong = !abandoned, attempts = attempts, lockedUntilMs = until)) }
                runCatching { repo.store.savePinLockout(attempts, until) }
                repo.log("warn", "pin_failed")
            }
        }
    }

    /** Back to the giving screen: PIN cancelled, "Return to kiosk", or "Start the kiosk" after setup. */
    fun closeOverlay() {
        holdTaps()
        local.update {
            it.copy(overlay = Overlay.None, pin = it.pin.copy(verifying = false, wrong = false), maintUnlockedViaPin = false)
        }
    }

    /** Wipe the local pairing and return to the pairing screen: from PIN-opened maintenance, or from the
     *  lockout that asks for it. */
    fun rePair() {
        if (!local.value.maintUnlockedViaPin && local.value.rePair == null) return
        viewModelScope.launch {
            repo.clearPairing()
            holdTaps()
            local.update {
                it.lockedAgain().copy(rePair = null, form = PairingForm(name = Build.MODEL ?: "Kiosk"))
            }
        }
    }

    // ---- The remote screen (an admin sees and controls this tablet; see RemoteScreen) ----

    private var remoteJob: Job? = null
    private var remoteSession = ""

    private fun joinRemote(session: String) {
        if (session.isBlank() || (session == remoteSession && remoteJob?.isActive == true)) return
        val before = remoteJob
        remoteSession = session
        remoteJob = viewModelScope.launch {
            before?.cancelAndJoin()
            RemoteScreen.run(session)
        }
    }

    private val remote = object : RemoteKiosk {
        override fun remoteState() = local.value.let { remoteStateOf(paired, it.rePair, it.overlay, it.giving) }
        override val rotation get() = orientationDegrees(ui.value.config?.orientation)

        override fun remoteTouch(touching: Boolean) {
            remoteTouching = touching
            // Android may still be handing us the end of it.
            if (!touching) holdTaps(REMOTE_TAP_HOLD_MS)
            // Exit, Re-pair and Remove full lock are for someone who is here: a touch from elsewhere
            // takes them away, whoever typed the PIN.
            if (touching && local.value.maintUnlockedViaPin) local.update { it.copy(maintUnlockedViaPin = false) }
        }

        // Without the PIN, which an admin can change anyway; so without what the PIN alone unlocks.
        override fun openSettingsRemotely() {
            if (local.value.overlay != Overlay.None) return
            repo.log("info", "kiosk_settings_opened_remotely")
            local.update { it.copy(overlay = Overlay.Maintenance, maintUnlockedViaPin = false) }
        }

        override fun closeSettings() {
            if (local.value.overlay == Overlay.Maintenance) closeOverlay()
        }

        override fun comeToFront() {
            val tasks = runCatching { appContext.getSystemService(ActivityManager::class.java).appTasks }.getOrNull().orEmpty()
            // The task we have, not a second copy of the kiosk, which would close the first.
            if (tasks.any { runCatching { it.moveToFront() }.isSuccess }) return
            runCatching { appContext.startActivity(Intent(appContext, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        }

        override suspend fun report(session: String, state: RemoteState, picture: Int, rotation: Int, waitMs: Long, jpeg: ByteArray?, app: String, noShade: Boolean) =
            repo.remoteReport(session, state.wire, picture, rotation, waitMs, jpeg, app, noShade)
    }

    override fun onCleared() {
        if (RemoteScreen.kiosk === remote) RemoteScreen.kiosk = null
    }

    // ---- Heartbeat loop ----------------------------------------------------------------

    private fun startHeartbeatLoop() {
        if (heartbeatLoop?.isActive == true) return
        heartbeatLoop = viewModelScope.launch {
            while (isActive) {
                val battery = DeviceStatus.battery(appContext)
                local.update { it.copy(battery = battery.level, charging = battery.charging) }
                val reader = ReaderManager.statusForHeartbeat()
                val step = updateStep
                when (val outcome = repo.heartbeat(
                    battery.level,
                    battery.charging,
                    readerStatus = reader.status,
                    readerSerial = reader.serial,
                    readerBattery = reader.battery,
                    remoteScreen = RemoteScreen.readiness(),
                    playProtect = playProtect(appContext),
                    isDeviceOwner = KioskController.isDeviceOwner(appContext),
                    updateStep = step,
                    fullControl = RemoteScreen.fullControl(),
                    remoteTyping = RemoteScreen.tablet?.canType(),
                )) {
                    is HeartbeatOutcome.Ok -> {
                        local.update {
                            it.copy(lastHeartbeatMs = System.currentTimeMillis(), online = true, unknownToServer = false, latestAppVersion = outcome.latestAppVersion)
                        }
                        if (outcome.identify) flashIdentify()
                        joinRemote(outcome.remote)
                        // Told how it ended: once is enough, and the next request starts afresh.
                        if (panelUpdate?.isActive != true && updateStep == step) updateStep = null
                        updateFromPanel(outcome.update)
                        // On its own: a slow answer about a payment must not hold up the next check-in.
                        viewModelScope.launch { repo.retryUnfinished() }
                    }
                    HeartbeatOutcome.Revoked ->
                        // repo already wiped the pairing → the pairing flow flips us to Unpaired,
                        // returning the volunteer to the pairing screen (no lockout for a revoke).
                        local.update { it.copy(online = false) }
                    HeartbeatOutcome.CertMismatch -> {
                        local.update { it.copy(rePair = RePairReason.CertChanged, online = false) }
                        stopPayment()
                    }
                    HeartbeatOutcome.NetworkError ->
                        local.update { it.copy(online = false, unknownToServer = false) }
                    HeartbeatOutcome.Unknown ->
                        local.update { it.copy(online = false, unknownToServer = true) }
                    HeartbeatOutcome.NotPaired -> return@launch
                }
                repo.flushLogs()
                delay(HEARTBEAT_INTERVAL_MS)
            }
        }
    }

    private fun stopHeartbeatLoop() {
        heartbeatLoop?.cancel()
        heartbeatLoop = null
    }

    private var identifyJob: Job? = null

    private fun flashIdentify() {
        identifyJob?.cancel()
        identifyJob = viewModelScope.launch {
            local.update { it.copy(identify = true) }
            delay(IDENTIFY_MS)
            local.update { it.copy(identify = false) }
        }
    }

    // ---- Helpers -----------------------------------------------------------------------

    private fun buildDiagnostics(pairing: PairingRecord?, l: Local) = Diagnostics(
        battery = l.battery,
        charging = l.charging,
        readerStatus = ReaderManager.statusForHeartbeat().status,
        appVersion = DeviceStatus.appVersion(appContext),
        latestAppVersion = l.latestAppVersion,
        pinnedCertSha256 = pairing?.certSha256,
        deviceId = pairing?.deviceId,
        serverUrl = pairing?.serverUrl,
        lastHeartbeatMs = l.lastHeartbeatMs,
        online = l.online,
        unknownToServer = l.unknownToServer,
        uptimeMs = System.currentTimeMillis() - startedAtMs,
    )

    /** Exponential backoff after a wrong PIN, capped.
     *
     *  `steps` is clamped BEFORE the shift, which matters: `attempts` grows without bound, and
     *  `Long shl` compiles to the JVM's `lshl` — that masks the distance to its low 6 bits and
     *  wraps on overflow rather than saturating. Unclamped, `5L shl 61` overflows NEGATIVE (so
     *  `coerceAtMost` picks the negative and the lockout lands in the past) and `5L shl 64` wraps
     *  back to 5 seconds, restarting the whole ramp. Clamping at 6 changes nothing an admin or a
     *  donor can observe — `5 shl 6` is 320, already past the 300s cap — it just stops the ramp
     *  from resetting itself every 64 attempts. */
    private fun backoffUntil(attempts: Int): Long {
        if (attempts < FREE_ATTEMPTS) return 0L
        val steps = (attempts - FREE_ATTEMPTS).coerceAtMost(BACKOFF_MAX_STEPS)
        val seconds = (BACKOFF_BASE_SECONDS shl steps).coerceAtMost(MAX_BACKOFF_SECONDS)
        return System.currentTimeMillis() + seconds * 1000L
    }

    private companion object {
        // 10s: the heartbeat is also how "identify", config changes, the update ping and online
        // status reach the kiosk, and the server marks a kiosk offline after ~3 missed beats (~35s),
        // so a fallen kiosk shows offline quickly. Still trivial LAN traffic.
        const val HEARTBEAT_INTERVAL_MS = 10_000L
        // Flash long enough to actually spot across a room and to span heartbeat jitter.
        const val IDENTIFY_MS = 12_000L
        // How long the thank-you screen stays up before returning to the giving screen.
        const val THANKS_MS = 8_000L
        // How long an abandoned donation (Details/Card/Error, no touches) waits before resetting.
        const val IDLE_ABANDON_MS = 45_000L
        // The typed-card form, from the last touch or change on it.
        const val MANUAL_IDLE_MS = 120_000L
        // …and once Pay is pressed.
        const val MANUAL_CONFIRM_MS = 300_000L
        // The longest a named family's balance may stay on the wall, touches or not. Generous enough
        // to read three bills and use the amount pad; short enough that a screen full of a family's
        // arrears can't be left up by someone who wandered off with a finger on the glass.
        const val TUITION_MAX_ON_SCREEN_MS = 180_000L
        // Deliberately hard to trigger by accident: 10 rapid taps in the hidden corner within the
        // window below. Bumped from 7 → 10 to further lock the kiosk down.
        const val SECRET_TAPS = 10
        const val SECRET_WINDOW_MS = 3_000L
        // How long payment taps are ignored after an overlay closes or the flow resets (holdTaps).
        const val TAP_HOLD_MS = 500L
        // Longer than a slow tablet takes to deal with the end of a touch from the remote screen.
        const val REMOTE_TAP_HOLD_MS = 1_000L
        // How long the PIN pad stays up with no key pressed.
        const val PIN_IDLE_MS = 60_000L
        const val IDLE_LOOK_MS = 250L
        // Android's Update prompt: how long it may take to appear, how long the kiosk must be back in front
        // for it to be gone (the "install unknown apps" setting comes first on some), how long it may stay.
        const val PROMPT_OPENS_MS = 5_000L
        const val PROMPT_GONE_MS = 3_000L
        const val PROMPT_MS = 5 * 60_000L
        const val FREE_ATTEMPTS = 3
        const val BACKOFF_BASE_SECONDS = 5L
        const val MAX_BACKOFF_SECONDS = 300L
        // 5 << 6 == 320s, already past the cap — so this is where the ramp stops mattering. Kept as
        // a named bound because its job is to keep the shift distance small (see backoffUntil).
        const val BACKOFF_MAX_STEPS = 6
    }
}
