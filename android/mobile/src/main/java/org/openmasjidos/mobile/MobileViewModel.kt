// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.mobile

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.openmasjidos.kiosk.local.DeviceStore
import org.openmasjidos.kiosk.local.PairingRecord
import org.openmasjidos.kiosk.local.isDonorEmail
import org.openmasjidos.kiosk.net.ApiException
import org.openmasjidos.kiosk.net.Finish
import org.openmasjidos.kiosk.net.KioskRepository
import org.openmasjidos.kiosk.net.PairResult
import org.openmasjidos.kiosk.net.PinnedHttp
import org.openmasjidos.kiosk.local.Campaign
import org.openmasjidos.kiosk.readers.PaymentController
import org.openmasjidos.kiosk.readers.ReaderConn
import org.openmasjidos.kiosk.readers.ReaderManager
import org.openmasjidos.kiosk.readers.ReaderTransport
import org.openmasjidos.kiosk.readers.ReaderUiState
import java.util.UUID

/** How often to look for a payment the server never answered about. The repository spaces out the asking. */
private const val UNFINISHED_CHECK_MS = 15_000L

/**
 * The mobile app's state.
 *
 * Deliberately a fraction of the kiosk's ViewModel. That one runs a wall tablet: a heartbeat every
 * ten seconds, a config-version watcher, a leave-watchdog, PIN backoff, reader auto-reconnect on
 * boot. None of that belongs on a volunteer's phone, which is picked up for twenty minutes at an
 * event and then put away. What IS shared — the pairing call, the trust decision, the device token
 * at rest — comes from `:core` and is not reimplemented here.
 */
sealed interface Screen {
    /** Still reading DataStore; we do not yet know whether this phone is paired. */
    data object Loading : Screen
    data object Pair : Screen
    data class Ready(val pairing: PairingRecord) : Screen
}

/**
 * Where one collection has got to.
 *
 * Deliberately short. At an event the volunteer takes a donation, hands the phone back, and takes
 * another — so there is no attract screen and no long thank-you, and [Details] appears only for a gift
 * large enough that the campaign requires it. The kiosk's flow is built for a stranger walking up to a
 * wall unaided; this one is built for someone doing it fifty times an hour with a queue.
 */
sealed interface Collect {
    /** Entering an amount. */
    data object Idle : Collect
    /** This gift needs the donor's name and email before a card is taken. It stays with [campaign], even if
     *  a new config changes or drops that fund meanwhile. */
    data class Details(val amountMinor: Long, val campaign: Campaign, val error: String? = null) : Collect
    /** Server is minting the PaymentIntent. */
    data object Preparing : Collect
    /** Reader is armed; the donor taps. [prompt] is the reader's own instruction, if it gave one. */
    data class Tap(val amountMinor: Long, val prompt: String?) : Collect
    /** Card read; the SERVER is verifying with Stripe. Nothing is recorded until it answers. */
    data object Verifying : Collect
    data class Done(val amountMinor: Long, val currency: String) : Collect
    /** A finished sentence, never an exception. */
    data class Failed(val message: String) : Collect
}

/** The fund on screen: the one the volunteer picked, else the first. */
internal fun shownCampaign(campaigns: List<Campaign>, chosenId: String): Campaign? =
    campaigns.firstOrNull { it.id == chosenId } ?: campaigns.firstOrNull()

/** Removed in Devices: the server no longer knows this phone, and only a new pairing brings it back. */
internal const val PHONE_REMOVED = "This phone has been removed from the masjid’s server, so it can’t take donations. " +
    "Ask for a new pairing code, then tap Disconnect from this masjid below and pair again."

/** What to say when a payment couldn't be started. A 400 is the server refusing this gift in a finished
 *  sentence ("Please add your name…"). Any other answer means the phone IS online, so only no answer at
 *  all is put down to its connection. */
internal fun startFailure(e: Throwable): String = when {
    e is ApiException && e.status == 400 -> e.message.orEmpty()
    e is ApiException && e.status == 401 -> PHONE_REMOVED
    e is ApiException -> "The masjid’s server couldn’t start the payment. Try again, and if it keeps happening ask an admin to check Payments."
    PinnedHttp.isCertMismatch(e) ->
        "The masjid’s server has changed, so this phone won’t trust it. Ask for a new pairing code, then disconnect and pair again."
    else -> "This phone is offline, or can’t reach the masjid’s server. Check its internet, then try again."
}

/** What the pairing form is doing right now. */
data class PairUi(
    val busy: Boolean = false,
    /** A finished, human sentence — never a raw error. Empty when there is nothing to say. */
    val error: String = "",
)

class MobileViewModel(app: Application) : AndroidViewModel(app) {
    private val store = DeviceStore(app)
    private val repo = KioskRepository(app)

    private val _screen = MutableStateFlow<Screen>(Screen.Loading)
    val screen: StateFlow<Screen> = _screen.asStateFlow()

    private val _pair = MutableStateFlow(PairUi())
    val pair: StateFlow<PairUi> = _pair.asStateFlow()

    /** The reader, straight from :core — the same state object the kiosk renders. */
    val reader: StateFlow<ReaderUiState> = ReaderManager.state

    /**
     * The Terminal Location this masjid's readers connect to, from the synced config.
     *
     * Empty until the first config fetch succeeds, and empty is meaningful: it means an admin has
     * not finished Payments setup, and the reader screen says exactly that rather than letting a
     * connect attempt fail with something a volunteer cannot act on.
     */
    val locationId: StateFlow<String> = store.config
        .map { it?.locationId.orEmpty() }
        .stateIn(viewModelScope, SharingStarted.Eagerly, "")

    init {
        // One collector for the life of the app: pairing is the only thing that decides which
        // screen is shown, and unpairing must take effect immediately rather than on next launch.
        viewModelScope.launch {
            store.pairing.collect { rec ->
                _screen.value = if (rec == null) Screen.Pair else Screen.Ready(rec)
                if (rec != null) {
                    ReaderManager.ensureInitialized(getApplication(), repo)
                    // Fail soft: no network at the hall yet is not a reason to show an error on a
                    // screen the volunteer has not asked anything of. The reader screen reports the
                    // consequence (no location set) if it never lands. Being removed is different: no
                    // reader will connect either, so nothing else would ever say why.
                    runCatching { repo.fetchConfig() }.onFailure {
                        if (it is ApiException && it.status == 401 && _collect.value is Collect.Idle) {
                            _collect.value = Collect.Failed(PHONE_REMOVED)
                        }
                    }
                }
            }
        }
    }

    init {
        // Payments the server never answered about, from this run or an earlier one.
        viewModelScope.launch {
            while (true) {
                runCatching { repo.retryUnfinished(); repo.flushLogs() }
                delay(UNFINISHED_CHECK_MS)
            }
        }
    }

    // ---- Reader ----------------------------------------------------------------------------

    /**
     * Which transport the volunteer has SELECTED — not the same thing as `reader.transport`.
     *
     * `ReaderUiState.transport` only changes when discovery actually starts, so driving the chips
     * from it would mean tapping "USB" appeared to do nothing until you also pressed Find. This is
     * the selection; that is the state of the hardware.
     */
    private val _transport = MutableStateFlow(ReaderTransport.Bluetooth)
    val transport: StateFlow<ReaderTransport> = _transport.asStateFlow()

    fun setTransport(t: ReaderTransport) {
        ReaderManager.clearError()
        _transport.value = t
    }

    fun discoverReader() {
        ReaderManager.clearError()
        ReaderManager.startDiscovery(_transport.value)
    }

    fun stopDiscovery() = ReaderManager.stopDiscovery()

    fun connectReader(serial: String) = ReaderManager.connect(serial, locationId.value)

    fun disconnectReader() = ReaderManager.disconnect()

    // ---- Collecting --------------------------------------------------------------------------

    /** The campaigns this phone can take money for. Not tuition (that needs the Students lookup only
     *  the kiosk has), and not one that settles to another Stripe account: unlike the kiosk, this app
     *  never re-registers its reader, which is what `readerCapable` still means here. */
    val campaigns: StateFlow<List<Campaign>> = store.config
        .map { cfg -> cfg?.campaigns.orEmpty().filter { it.readerCapable && it.type != "tuition" } }
        .stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())

    val currency: StateFlow<String> = store.config
        .map { it?.currency.orEmpty().ifBlank { "USD" } }
        .stateIn(viewModelScope, SharingStarted.Eagerly, "USD")

    private val _chosenCampaign = MutableStateFlow("")
    val chosenCampaign: StateFlow<String> = _chosenCampaign.asStateFlow()
    fun chooseCampaign(id: String) { _chosenCampaign.value = id }

    private val _collect = MutableStateFlow<Collect>(Collect.Idle)
    val collect: StateFlow<Collect> = _collect.asStateFlow()

    /**
     * Take one donation.
     *
     * Server mints the intent, the reader collects and confirms, then the SERVER verifies with
     * Stripe and records it. The phone never decides that money moved — it reports an id and is
     * told the outcome. That is the same invariant the kiosk holds and it is not negotiable: a
     * device in a volunteer's hand is the last thing that should be trusted about a payment.
     *
     * `monthly = false` throughout. Monthly giving belongs on the kiosk or the website; the only gift
     * this app asks a name and email for is one the campaign requires them for ([Collect.Details]).
     */
    fun takePayment(amountMinor: Long) {
        if (_collect.value !is Collect.Idle && _collect.value !is Collect.Failed) return
        if (amountMinor <= 0) return
        if (reader.value.conn != ReaderConn.Connected) {
            _collect.value = Collect.Failed("Connect a card reader first.")
            return
        }
        // The fund on screen, by name. Left blank, the server uses the main campaign — which may be one this
        // phone doesn't show (tuition, or another Stripe account).
        val campaign = shownCampaign(campaigns.value, _chosenCampaign.value)
        if (campaign?.requiresDonorInfo(amountMinor) == true) {
            _collect.value = Collect.Details(amountMinor, campaign)
            return
        }
        charge(amountMinor, campaign?.id, null, null)
    }

    /** Continue from the details step: both are required there, and the server checks them again. */
    fun submitDetails(name: String, email: String) {
        val details = _collect.value as? Collect.Details ?: return
        val error = when {
            name.isBlank() -> "Please enter the donor’s name."
            !isDonorEmail(email) -> "Please enter a valid email for their receipt."
            reader.value.conn != ReaderConn.Connected -> "Connect a card reader first."
            else -> null
        }
        if (error != null) _collect.value = details.copy(error = error)
        else charge(details.amountMinor, details.campaign.id, name.trim(), email.trim())
    }

    /** The payment being taken, so [cancelCollect] can stop it. */
    private var chargeJob: Job? = null

    private fun charge(amountMinor: Long, campaignId: String?, donorName: String?, donorEmail: String?) {
        _collect.value = Collect.Preparing
        chargeJob?.cancel()
        chargeJob = viewModelScope.launch {
            // A fresh key per ATTEMPT. If the network drops after the server created the intent,
            // retrying with the same key would return the same intent rather than double-charging.
            val key = UUID.randomUUID().toString()
            val created = runCatching {
                repo.createPaymentIntent(
                    amountMinor = amountMinor,
                    campaignId = campaignId,
                    donorName = donorName,
                    donorEmail = donorEmail,
                    monthly = false,
                    manual = false,
                    coverFees = false,
                    idempotencyKey = key,
                )
            }.getOrElse {
                // runCatching catches the cancellation too, and a request already sent can still fail
                // after it. Either way this gift is over and the screen may belong to the next one.
                ensureActive()
                _collect.value = Collect.Failed(startFailure(it))
                // Config is otherwise only fetched at launch, so a refusal usually means ours is old.
                if (it is ApiException) runCatching { repo.fetchConfig() }
                return@launch
            }

            _collect.value = Collect.Tap(created.chargeMinor.takeIf { it > 0 } ?: amountMinor, null)

            val confirmed = runCatching {
                PaymentController.collectAndConfirm(created.clientSecret, savingCard = false)
            }.getOrElse {
                ensureActive()
                _collect.value = Collect.Failed("That card didn’t go through. No money was taken — try again.")
                return@launch
            }

            // The card has been read: from here it runs to the end, whatever is pressed.
            withContext(NonCancellable) {
                _collect.value = Collect.Verifying
                val end = repo.finishDonation(confirmed)
                val outcome = (end as? Finish.Answered)?.result
                _collect.value = when {
                    outcome?.succeeded == true -> Collect.Done(outcome.amountMinor, outcome.currency)
                    // The dangerous case, and it is stated honestly rather than guessed at: the card may
                    // well have been charged, and this phone simply cannot know. It must not say
                    // "failed" and it must not say "thank you".
                    end == Finish.Unknown -> Collect.Failed(
                        "The card was read, but the masjid’s server hasn’t confirmed it yet. Do NOT take it again. " +
                            "This phone keeps checking while the app is open, and the gift appears on the Donations page once it goes through.",
                    )
                    else -> Collect.Failed("That card was declined — no money was taken. The donor can try again or use another card.")
                }
            }
        }
    }

    /** Back to the amount screen, ready for the next donor. */
    fun resetCollect() {
        _collect.value = Collect.Idle
    }

    /** The volunteer canceled. Too late once the card has been read: that payment finishes. */
    fun cancelCollect() {
        if (PaymentController.confirming || _collect.value is Collect.Verifying) return
        chargeJob?.cancel()
        PaymentController.cancelCollect()
        _collect.value = Collect.Idle
    }

    /**
     * Pair this phone with a masjid's server.
     *
     * The address is whatever the volunteer typed — a LAN address at the masjid, or the public
     * Cloudflare one at an event a hundred miles away. `:core` decides how to trust it: a private
     * address gets self-signed trust-on-first-use pinning, anything public gets ordinary system-CA
     * validation with hostname verification. Nothing here needs to know which, and nothing here
     * should try to guess — that classification lives in one place on purpose.
     */
    fun submitPairing(url: String, code: String, deviceName: String) {
        if (_pair.value.busy) return
        _pair.value = PairUi(busy = true)
        viewModelScope.launch {
            val name = deviceName.trim().ifBlank { "Mobile donations" }
            when (val r = repo.pair(url.trim(), code.trim(), name)) {
                is PairResult.Success -> {
                    // No explicit navigation: the `store.pairing` collector above sees the write
                    // and moves the screen. One source of truth for "is this phone paired".
                    _pair.value = PairUi()
                }
                is PairResult.Failed -> _pair.value = PairUi(error = message(r.reason))
            }
        }
    }

    /** Forget this masjid entirely — the token, the address, the synced config. */
    fun unpair() {
        viewModelScope.launch {
            store.clear()
            ReaderManager.reset()
            if (_collect.value is Collect.Failed) _collect.value = Collect.Idle // about the masjid just left
        }
    }

    /**
     * A sentence a volunteer can act on, for every failure the repository can return.
     *
     * Never a status code and never an exception. The person reading this is standing in a hall
     * with a queue in front of them, and the only useful thing a message can do is say what to try
     * next.
     */
    private fun message(reason: PairResult.Reason): String = when (reason) {
        PairResult.Reason.INVALID_URL ->
            "That address doesn’t look right. It should start with https:// — copy it exactly as the masjid gave it to you."
        PairResult.Reason.INVALID_CODE ->
            "A pairing code is 6 digits. Check it against the one in Kiosks and try again."
        PairResult.Reason.CODE_REJECTED ->
            "That code wasn’t accepted. Codes work once and expire after 10 minutes — ask for a fresh one in Kiosks."
        PairResult.Reason.TOO_MANY_TRIES ->
            "Too many tries. Wait a few minutes, then try again."
        PairResult.Reason.UNREACHABLE ->
            "Couldn’t reach that server. Check this phone has internet, and that the address is the one the masjid gave you."
        PairResult.Reason.CERT ->
            "This phone couldn’t make a secure connection to that server. If the masjid has just changed its address, ask them for the new one and try again."
        PairResult.Reason.GENERIC ->
            "That didn’t work. Please check the address and the code, then try again."
    }
}
