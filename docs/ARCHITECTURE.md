<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Copyright (C) 2026 OpenMasjid-Solutions -->

# Architecture & decisions — OpenMasjid Kiosk

This file records non-trivial architectural / naming decisions as the app is built in
vertical slices (see [`../CLAUDE.md`](../CLAUDE.md) §17). It is the running log the
working agreement asks for.

## Shape

One Docker image (multi-stage, multi-arch amd64 + arm64) runs everything:

- **`server/`** — Node 22 + TypeScript + **Fastify** + **better-sqlite3**. Serves the
  JSON API (`{ data | error }` envelope), the built admin SPA, the `/new` setup page, and
  the bundled Android APK. Talks to Stripe (secret key in memory only) and to the
  OpenMasjidOS **Fabric** (SSO, Stripe account, notifications).
- **`web/`** — React + Vite + Tailwind (preflight off; **Sakīna Glass** tokens). The
  admin panel + the public `/new` page. Inherits the dashboard's live appearance.
- **`android/`** — Kotlin + Jetpack Compose, **three Gradle modules** since 0.12.0:
  - **`:core`** — everything both apps share: the server client, pairing, the device store, the
    Stripe Terminal driver (M2 over Bluetooth + USB) and the Sakīna design tokens.
  - **`:app`** — the wall **kiosk**, applicationId **`org.openmasjidos.kiosk`** (reverse-domain of
    the maintainer-owned openmasjidos.org). HOME launcher, Lock Task, exit PIN.
  - **`:mobile`** — **OpenMasjid Mobile Donations**, applicationId **`org.openmasjidos.mobile`**: a
    volunteer's own phone at a fundraising event, deliberately with NO lockdown of any kind.
    See [`MOBILE_DONATIONS.md`](MOBILE_DONATIONS.md).
  - The split keeps the SAME `org.openmasjidos.kiosk.*` Kotlin packages inside `:core`, so moving
    the files needed no import changes; a Gradle namespace is independent of package declarations.
  Pairs over pinned HTTPS, drives the Stripe Reader M2 (Bluetooth + USB) via the Terminal
  SDK, runs as a Lock-Task launcher.

Host port **7878 → container 8080**. `https: true` → the platform terminates TLS on a
dedicated port with the dashboard cert; our container stays a plain HTTP server.

## Decisions where the live contract/reference repos differ from `CLAUDE.md`

`CLAUDE.md` §2 says: where it disagrees with the live `BUILDING_AN_APP.md` / `DESIGN.md` /
reference repos, **those win — and flag it.** Resolutions:

| # | Topic | `CLAUDE.md` says | We do (and why) |
|---|-------|------------------|-----------------|
| 1 | **Design accent** | "emerald/gold" | **Cyan `#22D3EE` + amber `#F59E0B`** — the shipped `DESIGN.md` / Donations `tokens.css` are cyan (they "mirror the OpenMasjidOS palette"). Emerald is only a selectable accent. `tokens.css` + `glass.css` were first copied verbatim from Donations and have since diverged: light mode was ported from OpenMasjidStudents (see *Light mode* below), and `tokens.css` now mirrors the OpenMasjidOS palette, differing deliberately where a platform value fails WCAG AA (`CLAUDE.md` §19). |
| 2 | **Node version** | "Node 20+" | **`node:22-slim`** everywhere — matches every shipped app's Docker build + runtime. `CLAUDE.md` §13 has since been corrected to say Node 22. |
| 3 | **Password/PIN hashing** | argon2 (§13/§14) | **scrypt** (chosen by maintainer, 2026-07-02) — `node:crypto` `scryptSync` on the server (mirrors Donations `auth.ts`), and **BouncyCastle** `org.bouncycastle.crypto.generators.SCrypt` (lightweight API, no JCE provider registration) offline on Android for the kiosk PIN, over the shared wire format `scrypt$N$r$p$saltB64$hashB64`. Zero extra native deps, Pi-friendly. Applied in slice 2; `CLAUDE.md` §13/§14 have since been corrected to say scrypt. |
| 4 | **Compose hardening** | example omits it | Added `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`, `tmpfs: [/tmp]` — matches Donations; the catalog validator permits it; least-privilege is a hard rule. |
| 5 | **`domain:` / `tunnel:`** | (Kiosk forbade it) | **Set (v0.9.20+)** for opt-in REMOTE adoption. The server is base-path aware (mirrors Donations: `fetchFabricSite()` → `cachedFabricSite().basePath` drives Fastify `rewriteUrl` + `<base href>`/`window.__OMOS_BASE__` injection; `web/base.ts` is now LIVE, no longer a no-op). Kiosk-endpoints-only over the tunnel (plus, since 0.13.0, the remote admin — below), and it is an **allowlist, not a denylist**: `blockedOverTunnel` refuses EVERY `/api` path except `/api/app`, `/api/public/*`, `/api/kiosk/*` and the remote admin's `/api/session`, `/api/logout` and `/api/admin/*` — which over the tunnel answer only to an admin OpenMasjidOS vouches for, while `/api/login` and `/api/setup` stay LAN-only — so a new `/api` route is refused until it is allow-listed, which is the safe direction. All of `/fabric/*` is refused by a SEPARATE rule, because `/fabric` is not under `/api` and every non-`/api` path otherwise falls through as allowed (correct for the SPA, `/new`, `/download` and `/uploads`). See `REMOTE_ADOPTION.md`. |
| 6 | **Webhooks** | (Kiosk has none) | No raw-body JSON parser; default JSON parsing. Payment truth is confirmed by *retrieving* the PaymentIntent from Stripe, not by webhook. |
| 7 | **Cookie Secure** | — | `COOKIE_SECURE=1` in `docker-compose.yml`'s `environment:` (we're always behind the platform's TLS). |
| 8 | **Stripe Terminal** | Mirror Donations | Donations uses **web Elements / `automatic_payment_methods`**, NOT Terminal — so connection tokens, Terminal Locations, `card_present`, and `generated_card`→Subscription are **net-new** here, built from the Stripe Terminal SDK docs (slices 3, 6, 7). Only the Fabric/SSO/DB/CSV patterns are mirrored. |

### Remote screen (0.15.0)

An admin sees and controls a tablet from Admin → Kiosks. The panel, the server and the tablet each only
make ordinary HTTPS requests; there is no WebSocket and nothing new to open in a firewall, so it works
the same on the masjid's network and through the OpenMasjidOS tunnel.

1. The panel asks for a session (`POST /api/admin/devices/:id/remote`). One admin per tablet; a second is
   told who is there and may take over.
2. The tablet hears of it in its next check-in (every 10 s) and starts `POST /api/kiosk/remote/:session`
   in a loop: each request brings a picture, or says why there is none, and takes back what the admin
   pressed. The panel does the same from its side with `…/frame` and `…/input`. Requests are held open for
   news, so a press arrives at once.
3. It ends by Disconnect, 5 minutes without a press, 15 seconds without either side, or being switched off.

**The tablet decides what may be seen and touched** (`RemoteScreen.look`), because only it knows that a
donor has just walked up. It allows the untouched giving home, Kiosk Settings, Android's own settings and the
tablet's launcher, and hides everything else, including anything it doesn't recognise. A picture is sent only if the screen was
allowed before it was taken, still is after, and nothing changed in between; after a hidden screen it waits
1.5 seconds. `FLAG_SECURE` keeps the same screens out of every screenshot as a second layer. The server
keeps the newest picture in memory only and writes who, when and for how long to the audit trail.

The pictures and taps come from the accessibility service, which stays the class `ShadeGuardService`: Android
remembers the permission by that name. It does not read what is on the screen (`canRetrieveWindowContent`
is false).

**Full tablet control** is a second switch, off by default (`remote_full`). With it an admin may also see and
use Android's settings directly, the notification shade and every other app.

- Both sides hold it. The server refuses the extra buttons and typing (409), and every answer to the tablet
  says `full`; the tablet treats a missing answer as no. What `look()` hides in the kiosk itself (a donor, the
  PIN pad, setup) and the lock screen is judged first and doesn't change.
- The tablet must be sure to get back: the kiosk is its Home app or a device owner. Otherwise it reports
  `fullControl: needs_home` and the admin gets the ordinary view.
- **Typing** uses the accessibility keyboard (`flagInputMethodEditor`, Android 13 and newer), which needs no
  right to read the screen. It never goes into the kiosk itself, isn't logged anywhere, and the panel offers it
  only over https.
- **Coming back** is retried every 5 seconds until the kiosk is in front (`keepReturning`). A note on disk
  makes that survive a crash. Exit with the PIN ends it.
- Holding the mouse and turning the wheel are sent as the ordinary `drag`.
- Which app is in front comes from Android's window events, and a few pages (Security & privacy) send none. With
  full control such an app is shown and called "Another app"; without it, unknown stays private.
- A drag rests 0.1 s before it lifts, and a tap waits until 0.5 s after the last drag (`SETTLE_MS`). A list that
  is still rolling takes a tap as "stop" while Android reports it done; measured on a wall tablet.
- Android also reports "done" for a shade that didn't open. The tablet waits for System UI's own window event
  and otherwise sends `noShade=1`, which the panel puts into words.
- Switching it on or off, each session, and the name of each app opened go to the audit trail and the
  kiosk's log.

### Updating a tablet from the panel (0.15.0)

`POST /api/admin/devices/:id/update` only leaves a note (`tablet-updates.ts`, in memory). It goes out as
`update: {version}` in the answer to the kiosk's own check-ins, never the background one, until the tablet
says it has it; after 10 minutes without news it is dropped. The tablet reports `updateStep` with each
check-in, and the note is cleared once it runs the new version.

The tablet decides when (`KioskViewModel.updateFromPanel`): only on the screens the remote screen may show,
with the kiosk in front and still for 1.5 seconds, checked before the download and again before the install. A device
owner installs with a `PackageInstaller` session (`SilentInstall.kt`) behind an "updating" screen on which no
gift can start; Android closes the app and `BootReceiver` starts the new one on `MY_PACKAGE_REPLACED`. Any
other tablet gets Android's own prompt, and the kiosk comes back in front if it is left for 5 minutes. A
phone never checks in, so it can't be updated this way.

### Decisions locked by the maintainer (2026-07-02)

- **Hashing = scrypt** (see row 3 above).
- **Stripe `apiVersion` = pinned explicitly** — the Node Stripe client will be constructed
  with a fixed `apiVersion` (not the SDK default), because Terminal features are
  version-sensitive and we want deterministic behavior. Applied when the Stripe client is
  written in slice 3.
- **Android applicationId / namespace = `org.openmasjidos.kiosk`** — reverse-domain of the
  maintainer-owned openmasjidos.org. Permanent once released (a different id can't update
  an installed app), so it is fixed now. The `CLAUDE.md` §10 ADB example once showed the
  old default `com.openmasjid.kiosk`; it now has the real command,
  `adb shell dpm set-device-owner org.openmasjidos.kiosk/.KioskAdminReceiver`.
- **Release signing keystore** — deferred to first release (slice 9); CI debug-signs until
  then. When ready: `keytool` → `.jks` → 4 GitHub secrets (`SIGNING_KEYSTORE_BASE64`,
  `SIGNING_KEYSTORE_PASSWORD`, `SIGNING_KEY_ALIAS`, `SIGNING_KEY_PASSWORD`).
- **Pairing = typed 6-digit code, no QR/camera** (maintainer, 2026-07-02) — kiosk tablets
  usually have no camera, so the original QR-carried `{httpsUrl, certSha256, code}` is
  replaced by: the volunteer types the server address + a single-use **6-digit** code
  (10-min TTL, attempt-limited to resist brute-forcing the 1M space). The app **pins the
  server's HTTPS cert on the first successful pair (trust-on-first-use)** since the
  fingerprint can no longer travel in a QR; re-pair if it changes. No CameraX/ML Kit dep;
  `qrcode.react` dropped from the web. (Built in slice 4.)

## Fabric wire contract (never rename)

Env `OPENMASJID_BASE_URL` / `OPENMASJID_APP_ID` / `OPENMASJID_APP_SECRET` (plus
`OPENMASJID_PUBLIC_URL`, a convenience mirror of `/api/fabric/site` for remote adoption); header
`X-OpenMasjid-App-Secret`; cookie `omos_session`. Endpoints used: `/api/auth/session`
(SSO), `/api/public/appearance` (theme + reachability), `/api/fabric/stripe/accounts` +
`/api/fabric/stripe?account=<id>` (Stripe), `/api/fabric/notify`, and **`/api/fabric/site`**
(`domain:` — our public URL + base path for remote adoption; cached ~60s, fail-soft). Read the env
every process start; never persist the vars, fetched keys, the site/publicUrl, or a "linked" flag;
all calls time out (~4 s) and fail soft to standalone / LAN-only.

## Slice status

**All nine slices in `CLAUDE.md` §17 shipped across v0.1.0–v0.10.2.** The slice plan is history;
`CHANGELOG.md` is the record of what landed when, and `README.md` describes what the app does now.

Built since the slice plan ran out, each worth knowing about architecturally:

| Feature | Where it lives | The bit that isn't obvious |
|---|---|---|
| **Campaigns** | `store.ts` (`campaigns` table), `web/campaigns.tsx`, `CampaignJson.kt` | Each carries its own amounts, design, type and **Stripe account**. The campaign type — not a toggle — decides the fee rule, so a hand-crafted API body can't create a non-enforcing Zakat appeal. |
| **Tuition** | `students.ts`, `docs/STUDENTS_INTEGRATION.md` | Brokered app-to-app through the Fabric (`students/billing`). Recorded as a **payment, never a donation**, so it stays out of donation totals, receipts and CSV donation columns. Amount computation is pure and unit-tested — it is the security-critical part. |
| **Branded receipts** | `email.ts`, `fabric.ts` (`fabricEmail`) | The receipt strategy is decided **once**, at PaymentIntent creation, and carried in PI metadata, so `/complete` and the retry outbox agree about whether Stripe's own receipt was suppressed. That is what stops a donor getting two receipts, or none. |
| **Remote adoption** | `tunnel.ts`, `rewriteUrl` in `index.ts`, `docs/REMOTE_ADOPTION.md` | The tunnel allowlist judges the path the **router** will resolve, not the one that arrived — Fastify percent-decodes before matching, and the original raw `startsWith('/api/')` was walked past with `/%61pi/`. |
| **Recurring plans** | `index.ts` `/api/admin/plans*`, `plans` table | **Stripe is the source of truth** (no webhooks), read live on every open. The local table holds only what Stripe cannot know: the campaign, the account, and month one — which was card-present, so it is not an invoice. |
| **Refunds** | `/api/admin/donations/:id/refund`, `store.recordRefund` | Refund → record → notify, in that order. Totals are netted in SQL (`SUM(amount_minor - refunded_minor)`), so a headline figure can never overstate what the masjid kept. |
| **The donor's cancel link** | the encapsulated `donor` plugin in `index.ts` | The **only public route that changes anything**. The token is the credential: 256-bit, stored only as a hash, and able to do exactly one thing. Its urlencoded body parser is scoped to that plugin so no other POST route gains cross-origin form acceptance. |
| **Multi-account reader** | `ReaderManager.registerFor`, `locationForAccount` | A Terminal reader is bound to one account by its connection token. The tablet re-registers against the campaign's account just before collecting, and each account gets its own Location, created from the masjid address already on file. |
| **WhatsApp pacing** | `WhatsAppPacing` + `whatsappPermit` in `alerts.ts`, `raiseAlert` in `index.ts` | OpenMasjidOS 0.51.1 removed every send limit it used to impose (per-recipient cooldown, caps, quiet hours, the warm-up ramp). That silently deleted a backstop this app depended on without knowing: `payment-failed` fires per refused PaymentIntent and has no natural bound, so a Stripe outage during jummah is one message per attempted donation. Ban risk attaches to the NUMBER, is shared by every app on the box, and is unrecoverable. **The pacing is now the masjid's to set** (0.12.0-dev.10): a per-hour and per-day message budget plus a per-alert burst gap, defaulting to 20/100/2min. The first version was one per alert id per 30 minutes — two an hour, *below* the platform's own retired caps, so a flapping reader told you once and went quiet; and the platform's contract says an app is the wrong place for a hard ceiling anyway (“an app-level limiter cannot see the number's total traffic”). The ledger is PERSISTED, because an in-memory one resets a *daily* cap on every deploy. Budget counts messages, is charged only for what actually went out, and groups go first under a squeeze. Refusals are stored **per recipient** and shown on the row that caused them; the 202's `id` is resolved to sent/failed via the 0.51.1 status endpoint, with a 15-minute reconcile that keeps asking for up to seven days, because the platform now keeps a still-queued message's record for as long as it waits (0.51.1-dev.13) — the first version gave up at ten minutes because the history was then 200 records SHARED across all apps, so a late failure read as `queued` for ever. |
| **Appeals from OpenMasjid Donations** | `shared-appeals.ts`, the `shared_appeals` table in `store.ts`, `web/src/sharedAppeals.tsx` | Brokered (`donations/appeals` v1), opt-in, asked once a minute and **never during a payment**. `campaigns` is never written by it: `listCampaigns`/`getCampaign`/`getMainCampaign` answer from whichever list is in use, so payments, tablet config and the panel need no second path, and switching back restores our own list byte for byte. Rows are kept for ever (`live`, `hidden`, `gone`) because each holds what an admin set here for that appeal. A reply that isn't exactly right is ignored whole; one in another currency is refused whole. An appeal on another or uncheckable Stripe account is held until an admin names one here, and held again if Donations changes it. `default` in Donations is taken to be the reader's account: the contract gives no id to compare. |
| **Payer-covered card fee** | `students.ts` (`grossUpForStudentsFee`, `kioskFeeRate`), `GivingStep.TuitionFeeConfirm` | students/billing 0.51.0, additive — contract still `v: 2`. The fee is a percentage of the **gross**, not the tuition, or the school lands a few cents short and the invoice never closes. Two things are kept deliberately apart: the PaymentIntent charges the gross, the Students ledger is sent the **tuition** (a gross in `amountCents` reads as an overpayment and compounds). The rate is pinned to the tuition SESSION at lookup, so a rate change mid-payment cannot alter a quoted total — and **no rate is ever sent to the tablet**, which renders the disclosure from the server's own reply so the total shown cannot differ from the total charged. |
| **Light mode** | `web/src/styles/tokens.css`, `server/src/theme-contrast.test.ts` | Ported from OpenMasjidStudents (2026-08-17). Light mode used to lighten only the glass and keep the dark backdrop — a workaround for the real cause, which is that every `[data-wallpaper]` block is a dark gradient at the SAME specificity as `[data-theme="light"]` but later in the file, so it overwrote the light scene. Fixed by giving each wallpaper a **light counterpart at two-attribute specificity** (hue kept, lightness inverted) and making on-scene ink follow **the scene, not the theme** — a custom image states its own tone, in both directions, so a dark photo under light theme still gets light ink. All 18 theme×wallpaper combinations are contrast-tested. |
| **WhatsApp admin commands** | `commands.ts`, `POST /fabric/commands/run`, `CLAUDE.md` §18 | The **first inbound Fabric route** — everything else in `fabric.ts` is us calling the platform. So it is the first place this app *checks* a credential rather than presenting one, and it authenticates on two independent facts: our own app secret, and a caller header (`omos:platform`) that no app id can hold because the colon is outside the app-id charset. LAN-only: `/fabric` is **not** covered by the `/api` tunnel allowlist and had to be added to it explicitly. |
| **Topology snapshot** | `topology.ts`, `POST /fabric/topology/snapshot`, `fabric.provides` in `manifest.yaml` | OpenMasjidOS asks for our kiosks and card readers (shape `AppTopologyV1`, reason codes and no English) and draws them. Our own app secret AND the caller `omos:platform`, or `401`, and LAN-only like all of `/fabric`. A reader keeps its last state for two minutes after a drop, from the same record the `reader-offline` alert uses. |
| **Giving stats** | `store.givingStats`, `POST /fabric/giving/stats`, `fabric.provides` in `manifest.yaml` | Totals for the dashboard's "Money coming in" chart: today, this month, and 24 hourly, 7 daily or 30 daily buckets on the masjid's clock. Same guard as the topology snapshot, same rules as `donationTotals` (net of refunds, current currency). Tuition can't get in: it has its own table. |
| **Notification recipients** | `alerts.ts`, `web/src/alerts.tsx`, `raiseAlert()` in `index.ts` | A **recipient list crossed with the alert catalogue** — one row per person or group, one column per alert (the shape Students uses). It replaced a per-alert route holding exactly one email and one phone, which forced a masjid with a treasurer *and* a caretaker to choose. Only the platform relay is still per alert, because it has no address of its own; `os: true` everywhere is still the load-bearing default, so an upgrade mutes nothing. `migrateLegacyRoutes` groups the old boxes by address into one row per address carrying exactly the alerts it was on — and does **not** migrate a phone whose toggle was off. WhatsApp **groups** are first-class (one send, many readers) and carry a per-group `includeNames`, off by default: the platform forbids telling a group one person's own business, and every group member can see every other member's number. The redacted body is built by the call site, never regexed out of finished prose. Everything raises through `raiseAlert`, **never `fabricAlert` directly**, or an admin's choices are bypassed — including “Send test”, deliberately. |
| **Partial refunds** | `web/src/donations.tsx`, `server/src/refund-amount.test.ts` | The refund box worked out minor units by **sniffing the formatted output** of the money helper for a decimal point. `formatMoney` drops the decimals on a whole number, so `money(0)` is `"$0"` in every currency and the sniff always answered zero: an admin refunding $50 gave back **50p**, and the placeholder told them to type `10000`. The scale must come from the currency **code** via `web/src/money.ts`. Fixed and pinned 2026-08-17. |
| **The `:core` split** | `android/core`, `android/app`, `android/mobile` | Two apps, one shared library. The move kept every file's original `org.openmasjidos.kiosk.*` package, so `:app` needed no import edits — a Gradle `namespace` governs only R/BuildConfig and is independent of Kotlin packages. `:core` exports everything as `api`, deliberately: it was carved out without touching `:app`, which still reaches Terminal types, OkHttp, Flow and Compose through it. Two things only a compiler finds bit here: Kotlin will not smart-cast a public property declared in ANOTHER module (a null check that narrowed inside one module stops narrowing across the boundary), and a plugin used by only one module must still be declared `apply false` at the root or its versioned request collides with the AGP already on the classpath. |
| **OpenMasjid Mobile Donations** | `android/mobile`, `docs/MOBILE_DONATIONS.md` | A volunteer's phone, not a kiosk — defined mostly by what it refuses to declare: no `CATEGORY_HOME`, no Lock Task, no boot receiver, no device-admin receiver, no `REQUEST_INSTALL_PACKAGES`. `allowBackup="false"` matters more here than on the kiosk: the device token can create charges against the masjid's Stripe account, and a personal cloud backup restored onto another phone would clone that authority silently. `ACCESS_FINE_LOCATION` carries NO `maxSdkVersion` even beside `neverForLocation`, because the Terminal SDK refuses to look for ANY reader — Bluetooth or USB — without it on every API level. `versionCode` stays 1 for the same reason the kiosk's does: equal versionCode is a permitted reinstall. |
| **Terminal Location self-heal** | `locationForAccount` in `index.ts` | A `tml_…` is scoped to one Stripe account AND one mode, but it was stored as though permanent — so changing the account, or switching test keys to live, left a dead id that every reader connect failed on for ever (`No such location`), with nothing on any screen able to clear it. Now verified with `retrieveLocation` before use and re-created on the account actually in use, and dropped outright when the account or the keys change. Two halves on purpose: the self-heal fixes an ALREADY-broken install, the invalidation stops the state arising. |
| **The appeal in every notification** | `raiseAlert` / `notify` call sites in `index.ts` | A masjid running several appeals got "$20 donation received at the foyer kiosk" and had to guess which, and one kiosk shows several as tabs. The failure messages mattered most: "donors can't give" is misleading when an appeal pays into its OWN Stripe account and can break alone. Sources differ by path and are taken from whatever is authoritative there — PaymentIntent metadata on the donation paths, the campaign in scope at intent creation, the outbox row's `campaignId` on tuition completion — rather than threaded through. |
| **WhatsApp "reported sent, may not have arrived"** | `fabricWhatsAppSuspect`, `pollWhatsAppSuspect` | A masjid's WhatsApp session can expire like WhatsApp Desktop does, and the gateway went on reporting messages `sent` for a day. The platform's first cut of `/suspect` answered only while the incident was OPEN — re-linking cleared it, so the evidence vanished exactly when someone went looking. We reported that; 0.51.1-dev.13 retains windows for 7 days after recovery, added `ids`/`cause`/`truncated`/`ok`, and this app dropped its persist-on-sight hoard for an hourly poll that stores only the DISMISSALS. We do NOT resend: every WhatsApp here is an alert about a moment, and "the card reader is offline" a day late sends someone to check working hardware. |

## What CI checks (and what it still cannot)

`.github/workflows/test.yml` runs the server suite (`tsc`, `tsc -p tsconfig.test.json`,
`node --test`), the web build and the kiosk app's JVM tests (Robolectric) on every push to `dev`/`main` **and on every pull request**, and
`build-image.yml` will not publish an image unless it is green. (On a push it runs from
`build-image.yml`, so a push touching only that workflow's `paths-ignore` files — docs, `LICENSE`,
`screenshots/`, `docker-compose.yml` — runs none of them.)

That gate is new as of 0.12.0, and its absence is worth recording rather than quietly fixing: for
the whole of 0.1.0–0.11.0 **CI never ran `npm test` at all.** The Dockerfile's `npm run build`
type-checked the shipping code and nothing else, so every test pinning an already-shipped bug — the
percent-encoded `/api` bypass, the WhatsApp handler's fail-closed auth, the version-suffix pairing —
could have gone red without stopping a release, and a contributor's pull request got no CI beyond
the CLA bot. Two type errors and one dead assertion were sitting in the suite when the gate went in,
because `tsconfig.json` excludes `*.test.ts` and tsx strips types without checking them
(`tsconfig.test.json` now closes that).

Still unverifiable here:

- **No Android SDK on the dev machine.** `./gradlew assembleDebug` is proven by CI only — so
  **CI's `build-apk` job remains the only compile check the Kotlin gets**, and a Kotlin change is not proven until that job is green. There are no
  Android unit tests at all (`ACTION_REQUIRED.md` §7).
- Anything user-facing on the server should also be checked by **booting it and pressing the
  thing** — a `415` shipped to a donor's cancel button precisely because it was only reasoned about.
- **The admin panel has no test runner of its own.** Nine server tests reach across into `web/` for
  the parts where being wrong costs real money or readability — among them `theme-contrast.test.ts`,
  `accent-contrast.test.ts` and `ink-contrast.test.ts` (design tokens), `prepaint.test.ts` (the
  pre-paint script), `dates-parity.test.ts` (dates) and `refund-amount.test.ts` (currency
  arithmetic). Everything else in `web/` is checked by `tsc` and by eye.
- Hardware paths — a real M2 reader, a real card, a real refund — can only be confirmed on a box.
