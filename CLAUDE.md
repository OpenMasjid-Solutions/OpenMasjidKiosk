# CLAUDE.md — OpenMasjidKiosk

> This file is the single source of truth for the **OpenMasjidKiosk** app. Read it fully before writing any code. When in doubt, follow this document, then the references in §2, over your own assumptions. If something is ambiguous, ask before guessing.

---

## 0. Branching policy

**This section comes before everything else in this file, and overrides anything below it that assumes work lands on `main`.** Nothing here changes the build contract or the slice plan in §17 — slices simply continue on `dev` now.

### Session-start check (do this before making any change)

```bash
git branch --show-current    # MUST print: dev
```

If it prints anything else, `git checkout dev` first. If you are on `main`, you are in the wrong place — stop and switch. Do not "just make this one small change" here.

### The two branches

| Branch | What it is | Who moves it |
|---|---|---|
| `dev` | Where **all** development happens. Every slice, feature, fix, experiment, docs edit and dependency bump. | You, freely. |
| `main` | The stable channel. Its tip is always the last release. | **Only Hasan, by saying "merge to main".** |

### Rules

1. **All development happens on `dev`** — this session and every future one. Commit and push to `dev` as normal work.
2. **Never commit to `main`.** Not for a hotfix, not for a typo, not for a one-line docs fix, not because something is urgent. There is no exception that does not start with Hasan saying so.
3. **Never merge, rebase onto, cherry-pick into, or fast-forward `main` autonomously.** Not even when `dev` is green and `main` is behind. Being obviously-correct is not authorisation.
4. **`main` moves only when Hasan explicitly says so** — the words **"merge to main"** or **"push to main"**. Nothing else counts: not "ship it", not "release it", not "looks good", not approving a diff, not merging a PR into `dev`. If you think a release is due, *say so and wait*.
5. **A change is not done until it is installable.** Hasan runs a real box on the Development
   channel and presses Update as soon as work is reported. So every change on `dev` goes:
   commit → push → CI green → confirm the `:dev` image actually published (the workflow's
   "What was published" step prints the digest and the immutable `:dev-<12-char sha>` tag) →
   only then report it. Never leave work committed locally, and if CI failed or nothing
   published, say so plainly instead of reporting the change as shipped — from the box, a
   change that never reached GHCR is indistinguishable from a broken update.
6. **After every push to `dev`, ask.** End the reply with a clear one-line offer — *"Pushed to `dev`. Do you want me to push to main?"* — and then keep working on `dev` until he answers with the words in rule 4. Ask every time, not once per session: the answer is per change, and silence is not a yes. A "no" (or no reply) means carry on pushing to `dev` as normal.
6b. **Version every dev build you want installable.** OpenMasjidOS decides an app has an update by comparing the catalog's `version:` with the installed one, so a dev build that reuses the last stable version is *undetectable* — nothing to notify about, nothing to install. So on `dev`, `version:` is a **semver prerelease `X.Y.Z-dev.N`**: `X.Y.Z` is the release being worked toward, `N` increments on each publishable dev build. Stable 0.10.2 → `0.11.0-dev.1`, `-dev.2`, … → ships as `0.11.0` → dev moves to `0.12.0-dev.1`. It must never equal a stable version; `0.10.2 < 0.11.0-dev.1 < 0.11.0` is exactly right.

    Bump **all six together** — `VERSION`, `manifest.yaml`, `server/package.json`, `web/package.json`, both lockfile `version` fields (each carries it **twice**: top level and `packages[""]`) — **and** the tag in `docker-compose.yml`, which must equal `manifest.yaml`'s version exactly.

    **CI now genuinely checks all of them** (`build-image.yml` → "Check every version field agrees"), plus the `:dev` line and the prerelease shape. Until 0.12.0 this sentence was a promise the workflow did not keep: it compared the compose tag against the manifest and nothing else. That gap mattered because **`server/package.json` is where `config.version` is read from** — forget it and the build is green, the image publishes, and the server tells every tablet the *previous* version is the latest, which is a permanent false "Update available" that installing cannot clear.

    The `-dev.N` **shape is load-bearing**: the platform compares dotted-numeric parts, so `N` must sit in its own dotted position. `0.11.0-dev1` collapses to `0.11.0` and is silently never offered. Pinned by `server/src/config.test.ts`.
7. **That merge is a release.** When told, run the full runbook: set the release version (drop the `-dev.N`) in `VERSION` + `manifest.yaml` + `server/package.json` + `web/package.json` (and their lockfile `version` fields) and write the `CHANGELOG.md` release entry (rule 7b) → merge to `main` → let CI publish the stable image → copy the printed `@sha256` digest into `docker-compose.yml` → tag `vX.Y.Z` on that pin commit → **verify the tag and the pin name the same build** (rule 7d) → **publish the GitHub release** (rule 7e — a tag is not a release) → **open a PR against OpenMasjidAPPS `dev` and stop there** (rule 7c — you cannot and must not push the catalog yourself) → **confirm what actually shipped** (rule 7f) → start the next dev cycle at `X.Y+1.0-dev.1`. `VERSION` moves on `dev` too (rule 6b), and so does `CHANGELOG.md` (rule 7b).

7b. **`CHANGELOG.md`: two audiences, one file.** The changelog ships *inside the image* — the admin panel's "What's new" reads it from disk — so it is a product surface, not a git artefact, and it has to serve a masjid admin reading release notes and a developer tracking `dev` at the same time. It therefore has two kinds of section, and both branches carry the file:

    | Section | Lives on | Contains | Written |
    |---|---|---|---|
    | `## Unreleased` (always at the top) | **`dev` only** | **Every** dev change, in full: fixes, internals, docs sweeps, dead code, anything a tester on the dev channel would notice or want explained. | On each publishable dev build, as part of the same commit. |
    | `## X.Y.Z` | **both** branches | **MAJOR changes only** — what a masjid actually needs to know: new capability, changed behavior, a fix for something they hit. Not internals, not refactors, not doc edits. | At release, by distilling `## Unreleased`. |

    **At release:** distil `## Unreleased` down to the major-only `## X.Y.Z` entry. `main` gets that entry and **no `## Unreleased` section at all** — a stable install must never read notes for code it isn't running. `dev` gets the same `## X.Y.Z` entry *plus* a fresh empty `## Unreleased` above it for the next cycle. The two files differ only by that section, and that difference is deliberate and permanent — do not "fix" it by syncing them.

    **Never delete or rewrite a released `## X.Y.Z` section.** They are the notes running installs display. (This has been broken twice: once by merging `main` into a stale branch, which silently dropped twelve of them, and once by an edit whose search text started at the `## Unreleased` heading and whose replacement did not put it back. Check `grep -c '^## ' CHANGELOG.md` before and after any changelog edit.)

7c. **Getting a stable release into the OpenMasjidOS catalog — you go as far as a PR, and no further.** Stable moves only through a **catalog release run by a catalog maintainer**. Our part ends at an open pull request.

    **Step 1 — in THIS repo, in this order. The order is the whole point.**

    1. Bump `manifest.yaml` (and the rest of rule 6b's fields) to the release version.
    2. Let CI build and publish the image.
    3. Commit `docker-compose.yml` carrying the **published image's `@sha256` digest**.
    4. **Tag the digest-pin commit from step 3 — not the commit before it.** The commit before it is the one *called* `release: vX.Y.Z`, the one that bumps every version field and reads like the release. That is the wrong one, and it is the one you will reach for. Its `image:` line has no digest yet (or still carries the last release's), because the digest cannot exist until CI has built from it. Tag it and the tag ships the **previous** release's code under the new version number, for anyone pinning by tag. **This has already happened twice.**

        ```
        27e322b  release: v0.11.0                          <- version bump. NOT this one.
        bb56a5e  build: pin 0.11.0 to the digest CI published   <- tag THIS one.
        ```

        Check before tagging, don't assume: `git show <commit>:docker-compose.yml | grep image:` must print an `@sha256:` that matches the digest CI printed under "What was published".

    **Step 2 — open a PR against `OpenMasjid-Solutions/OpenMasjidAPPS`, base branch `dev`, never `main`.** Change **only our own entry** in `registry.yaml`:

    ```yaml
      - id: kiosk
        ref: v0.12.0        # the tag just published — the human label
        commit: <40-char SHA of the tagged commit>
    ```

    `commit:` is **what actually gets fetched**; `ref:` is only a label. Get it with `git rev-list -n1 v0.12.0`. Follow step 1 and they are the same commit. **If they ever differ, pin the commit that has the correct digest** — the code that gets installed comes from `commit:`, so that is the one that has to be right.

    **Step 3 — stop.** Do not commit to the catalog's `main`. Do not merge the catalog's `dev` into `main`: the two branches legitimately hold *different builds* of `catalog.json`, and merging them corrupts both channels. A maintainer runs the release that moves `main`.

    **The dev channel needs none of this.** `dev_ref: dev` tracks our `dev` branch automatically and rebuilds hourly. Just keep the prerelease version and its version-tagged image current — and **publish the image before pushing the version bump**, because the dev tag is exact and an entry that lands first is a pull failure on someone's box.

    **The trap that makes `ref:` and `commit:` drift apart here.** `build-image.yml` used to build on `v*` tags, so pushing the tag **rebuilt and republished** `:X.Y.Z` — moving it off the digest the tagged commit pins. (A tag push now verifies instead of building — rule 7d.) The image is not bit-reproducible, so the new digest genuinely differed. Re-pinning afterwards created a commit *after* the tag, and that was the commit whose digest matched what `:X.Y.Z` then served. At v0.10.2 and v0.11.0 both, the release therefore ended with `ref:` and `commit:` pointing at different commits. That is survivable — every digest published stays immutable and pullable, and the source trees are identical because `docker-compose.yml` is in the workflow's `paths-ignore` — but it is exactly the ambiguity step 1 exists to prevent, so **pin the commit whose digest `:X.Y.Z` actually resolves to**, and say plainly in the PR which commit that is and why it is not the tag.
7d. **Verify the tag and the digest pin name the SAME build — before anything else.** A tag is a
    claim about which build a release is. Prove it:

    ```bash
    docker buildx imagetools inspect ghcr.io/openmasjid-solutions/openmasjidkiosk:0.12.0       | grep -q "$(grep -oE 'sha256:[0-9a-f]{64}' docker-compose.yml | head -1)"       || { echo "the tag does not point at the digest the compose pins"; exit 1; }
    ```

    **This is not hypothetical.** `v0.12.0` failed it for eleven days. `build-image.yml` triggered
    on `tags: ['v*']`, and **`paths-ignore` is silently inert on a tag push** — GitHub does not
    evaluate path filters for tags — so pushing the tag rebuilt and republished `:0.12.0` at a new
    digest, on both architectures, over the pin that had just been committed. The label and the
    thing masajid install were two different builds, and a catalog maintainer refused the PR because
    nobody could say which one the release was. The workflow now VERIFIES on a tag instead of
    building (`Tag: verify, do not rebuild`), so CI enforces this — but run it yourself too, because
    the whole failure mode is a mechanism that looked like it was covering this and was not.

    The ORDER is what prevents it: bump the manifest → CI publishes the image → commit the
    `@sha256` digest → tag *that* commit. Never tag the version-bump commit; its `image:` line has
    no digest yet, so the tag would ship the previous release's image.

7e. **Publish the GitHub release.** A tag is **not** a release.

    ```bash
    gh release create vX.Y.Z --title "vX.Y.Z — <the headline>" --notes-file notes.md
    ```

    **OpenMasjidOS shows an admin your GitHub release notes as "What's new"** after it updates the
    app in the background. With no release, a masjid gets new software and no explanation of what
    changed — which is the whole reason the platform surfaces them. This repo had **zero** releases
    published through v0.12.0 while shipping twelve versions.

    Write for a **masjid volunteer**, not a changelog: what they can now do that they could not,
    what got fixed, and what needs no action from them. Plain language. No bullet list of commit
    subjects. The distilled `## X.Y.Z` changelog entry (rule 7b) is the right raw material — it is
    already written for that reader — but the release notes lead with the one or two things that
    matter most, not all of it.

7f. **Confirm what actually shipped.** Two checks, both required:

    - `gh release view vX.Y.Z` prints your notes.
    - ```bash
      curl -fsSL https://raw.githubusercontent.com/OpenMasjid-Solutions/OpenMasjidAPPS/main/catalog.json | grep '"kiosk"' -A3
      ```
      reports the new version.

    **A merged PR against the catalog's `dev` is not shipped.** The catalog's `main` moves only when
    a catalog maintainer cuts a release. If that `curl` still shows the old version, our part is
    done and we are waiting on them — **say so plainly rather than reporting the release as live**.
    Being a version behind on the stable channel while believing otherwise is exactly how v0.11.0
    stayed the installed release for eleven days after v0.12.0 was tagged.

8. **Re-pin the image line when merging to `main`.** `dev` carries `:X.Y.Z-dev.N`; `main` must always carry `:<version>@sha256:<digest>`. A merge that leaves the dev line on `main` would point every stable install at a development build — check it explicitly, every time. CI enforces both directions (a prerelease version or image reaching stable fails the build), but do not rely on that to notice for you.

### Update channels (how the two branches reach a masjid)

OpenMasjidOS has an Update Channel toggle, and the OpenMasjidAPPS catalog resolves this app per channel:

| Channel | Git ref | `version:` | Image the compose installs | Also published |
|---|---|---|---|---|
| stable | the `vX.Y.Z` tag (registry `ref:` + immutable `commit:`) | `X.Y.Z` | `:<version>@sha256:…` | `:latest` |
| dev | the `dev` branch | `X.Y.Z-dev.N` | `:X.Y.Z-dev.N` (exact, immutable) | `:dev`, `:dev-<12-char sha>` |

**Both channels are versioned and both install an immutable image.** They differ only in *how* the image is made immutable — a digest on stable, a per-build version tag on dev — and in who they are for.

`:dev` still exists as a convenience alias for `docker pull`, and `:dev-<sha>` still identifies exactly which commit a box runs. **Neither is what the catalog installs**, and the compose must never name them (CI fails the build if it does).

`.github/workflows/build-image.yml` decides the channel from the **git ref, not the event**, so a manual `workflow_dispatch` run on `dev` can never publish `:latest`. Both channels run the *full* pipeline — Gradle APK → web → server → multi-arch (amd64 + arm64) image — so a dev image ships a dev APK built from the dev branch, and an arm64-only regression surfaces on the channel that exists to catch it.

Every dev build also gets an immutable `:dev-<12-char sha>` tag. `:dev` means "newest"; `:dev-<sha>` identifies exactly which commit a box is running. Both are convenience aliases for `docker pull` — **neither is what the catalog installs**, which is the versioned tag above.

The workflow's **"Check the compose image matches the channel"** step fails the build if `docker-compose.yml` is ever wrong for the ref it is on:

| On | Fails when |
|---|---|
| `dev` | the image says `:dev`; the tag doesn't equal `manifest.yaml`'s `version:`; the version isn't a `X.Y.Z-dev.N` prerelease; the compose has more than one `image:` line (the check only reads the first) |
| `main` / `v*` | the image says `:dev` or names a prerelease; the version is a prerelease; (tags only) the image isn't `@sha256`-pinned |

A digest pin on `dev` is *allowed* — `:X.Y.Z-dev.N@sha256:…` passes — because the version tag is already immutable, so a digest adds integrity without freezing the channel. It is simply not required.

### The dev channel end to end (all of it is now wired)

Both gaps that used to be listed here are closed. What the path looks like today, and where it has bitten:

- **Catalog.** `OpenMasjidAPPS/registry.yaml` carries `dev_ref: dev` for `kiosk`, and the catalog build is channel-aware: it publishes a **separate catalog per branch**, and OpenMasjidOS reads `OpenMasjidAPPS/<channel>/catalog.json`. The dev entry serves this branch's `docker-compose.yml` verbatim, so that file's image tag is what a masjid actually installs. Confirm with:
  `curl -s https://raw.githubusercontent.com/OpenMasjid-Solutions/OpenMasjidAPPS/dev/catalog.json`
- **Never let the catalog entry outrun the image.** The dev tag is exact, so an entry published before its image exists is a pull failure on someone's box. `build-image.yml` dispatches the catalog rebuild *after* the push, which orders it correctly — but OpenMasjidAPPS also rebuilds **hourly**, so a tick landing during the ~7-minute build can still catch a new `version:` before its image. That is why the version bump belongs in the same push as the build that publishes it, and never ahead of it.

    **What the catalog actually does in that window (observed 2026-08-21):** it falls back to our **stable** entry, so a dev box is briefly told the current version is the last release — a silent cross-channel downgrade, not the loud pull failure this section used to predict. It lasted about three minutes and recovered on the next rebuild, and every other app kept its own dev prerelease throughout, so it is the catalog resolving *our* entry and preferring `ref:` over `dev_ref:` when the dev image is not in GHCR yet. Nothing to fix here — the bump and the build are already one push, and the gap is inherent — but worth knowing before someone chases a phantom downgrade, and worth raising with a catalog maintainer: keeping the previous dev entry would be the better fallback.
- **APK channel identity.** `VERSION` itself now carries the prerelease, and both the APK (`versionName`) and the server (`config.version`) read it — so a dev tablet reports `0.11.0-dev.1` against a dev server saying the same, and the tablet's string comparison stays honest. The old `APP_VERSION_SUFFIX=-dev` mechanism is retired (CI passes an empty suffix): it existed only because `VERSION` used to be identical on both branches, and appending to a prerelease would give the uncomparable `0.11.0-dev.1-dev`. `applyVersionSuffix` now refuses to touch a version that already has a prerelease, so re-enabling it is harmless. `versionCode` stays a hardcoded `1` **on purpose** — equal versionCode is a permitted reinstall, so dev and stable APKs install over each other in both directions; a higher dev versionCode would make the stable APK a genuine downgrade and trap the tablet.
- **How an update actually lands.** OpenMasjidOS compares the catalog's `version:` with the installed one — the same mechanism on both channels. That is the whole reason dev builds carry `X.Y.Z-dev.N`: with the old scheme (stable version + moving `:dev` tag) a new dev build changed nothing observable, so the platform could not notify and had nothing to install.

  **Two failure modes are worth knowing, because both were silent.** (1) Before versioned dev builds, the platform fell back to re-pulling `:dev` and comparing image digests — and that comparison read `listContainers().Image`, which moby replaces with the image **ID** as soon as the recorded name resolves elsewhere, i.e. exactly when a pull moves a tag. Every dev update answered *"already running the latest Development build. Nothing was changed."* (2) A suffix applied to only one half. `build-image.yml` stopped passing `APP_VERSION_SUFFIX` while `build-apk.yml` kept appending `-dev`, so the `0.11.0-dev.1` image bundled an APK calling itself `0.11.0-dev.1-dev` — a permanent false "update available" on every dev tablet that installing could never clear. **The server half and the APK half must always change together**; both now refuse to suffix a version that already carries a prerelease.

---

## 1. What we are building (one paragraph)

**OpenMasjidKiosk** turns a wall-mounted Android tablet with a **Stripe Reader M2** into a beautiful tap-to-donate station for a masjid. It has **two parts in one repo**: (1) a **server** — a normal OpenMasjidOS app (one Docker container: Fastify API + admin web UI + SQLite) that holds all configuration, records donations, and talks to Stripe with the secret key it fetches from the **OpenMasjidOS Fabric**; and (2) an **Android app** — a Kotlin kiosk/launcher that a volunteer installs by browsing to the server's setup page (e.g. `http://192.168.1.x:7878/new`), downloading the APK, and entering a short **6-digit pairing code** (no camera needed — most kiosk tablets don't have one). The tablet shows a GiveALittle-style giving screen — **six preset amounts + a custom amount**, one-time or **monthly** — takes the card on the M2 reader (**Bluetooth or USB**), and shows a custom thank-you. The app is locked in kiosk mode and can only be exited with a **PIN set in the admin web UI**. Everything matches the OpenMasjidOS design language, is served over **HTTPS**, and is **AGPL-3.0-only**.

---

## 2. Prime directives — read the references first

This is an OpenMasjidOS app. The ecosystem lives in the **`OpenMasjid-Solutions`** GitHub org. Read these before and during the build; they are authoritative:

1. **`OpenMasjid-Solutions/OpenMasjidAPPS`** → **`docs/BUILDING_AN_APP.md`** — the hands-on app contract: repo layout, manifest/compose rules, security requirements (§2b), and the full **Fabric** spec (§7: appearance, `sso`, `notifications`, **`stripe`**, `https`, `domain`, and the **restore & migration resilience rules**). **`CLAUDE.md`** in that repo is the normative contract; **`docs/DESIGN.md`** is the design language (**Sakīna Glass** material, tokens, motion) every surface must match — including the Android app. **`docs/APP_LICENSING.md`**: official OpenMasjid apps are **AGPL-3.0-only**.
2. **`OpenMasjid-Solutions/OpenMasjidDonations`** — the Stripe reference. Mirror how it integrates the Fabric (`stripe: true`, the **in-app account picker** via `/api/fabric/stripe/accounts`, never persisting keys), its `server/` + `web/` shape, SSO with local-password fallback, and its donations log/CSV patterns.
3. **`OpenMasjid-Solutions/OpenMasjidDisplay`** — the structural template for repo layout, Dockerfile, CI to GHCR, and SSO/restore-resilience wiring.

**Hard rules (override everything except safety):**
- **License: AGPL-3.0-only.** Full LICENSE in the repo; a visible "Source code" link in the admin UI. Never copy umbrelOS/CasaOS code or definitions.
- **The Stripe secret key lives only in server memory**, fetched from the Fabric per process start. Never sent to the tablet or browser, never logged, **never persisted to the data volume** (Fabric rule). The tablet gets only **connection tokens** and **PaymentIntent client secrets**.
- **Card data is never touched by our code.** The M2 reader + Stripe Terminal SDK handle it end-to-end.
- **Never trust the tablet's word.** Every payment is verified server-side against Stripe before a donation is recorded.
- **Follow the current compose/security rules** in BUILDING_AN_APP.md §2/§2b — digest-pinned image, least privilege, **no discovery labels**, no host namespaces/sockets, settings single-line. These changed recently; when this file and those docs disagree, **those docs win** — flag it.

---

## 3. Repo & identity

- **Repo:** `OpenMasjid-Solutions/OpenMasjidKiosk` — a monorepo with three top-level parts:
  ```
  OpenMasjidKiosk/
  ├── manifest.yaml            # app manifest (repo root, per contract)
  ├── docker-compose.yml       # the stack OpenMasjidOS runs (repo root)
  ├── icon.svg                 # square, simple, legible small
  ├── screenshots/1.svg
  ├── Dockerfile               # builds web + server → one image; bundles the APK
  ├── LICENSE                  # AGPL-3.0-only
  ├── VERSION                  # single source of truth (server + APK versionName)
  ├── CHANGELOG.md             # ships INSIDE the image — the panel's "What's new" (rule 7b)
  ├── server/                  # Node 22 + TypeScript + Fastify + better-sqlite3
  ├── web/                     # React + Vite + Tailwind admin panel (+ /new page)
  ├── android/                 # Kotlin + Jetpack Compose, THREE Gradle modules:
  │     ├── core/              #   shared: server client, pairing, device store, Terminal, theme
  │     ├── app/               #   the locked-down wall KIOSK (HOME launcher, Lock Task, exit PIN)
  │     └── mobile/            #   OpenMasjid Mobile Donations — a volunteer's phone at an event
  ├── docs/                    # TABLET_SETUP, MOBILE_DONATIONS, READER_SETUP, ARCHITECTURE, REMOTE_ADOPTION,
  │                            #   STUDENTS_INTEGRATION, FABRIC_BILLING_CONTRACT, audit/
  ├── assets/                  # README artwork (not shipped in the image)
  ├── apk/                     # CI drops BOTH built APKs here for the Dockerfile to bundle
  └── .github/workflows/       # build-image.yml (GHCR multi-arch) + build-apk.yml + test.yml + cla.yml
  ```
  *(The building guide suggests repos named `openmasjid-<id>`; the shipped apps use the `OpenMasjidX` style. Keep `OpenMasjidKiosk` for consistency with Display/Donations — what must match is the **image name**: the compose references the lowercased repo, `ghcr.io/openmasjid-solutions/openmasjidkiosk`.)*
- **App `id`: `kiosk`** — same everywhere (manifest + registry entry). Category: `donations`.
- **Host port: `7878`** (container `8080`). The platform remaps conflicts and, because we set `https: true`, also serves us over **HTTPS on a dedicated port** with its own certificate — our container stays a plain HTTP server.
- **Image:** `ghcr.io/openmasjid-solutions/openmasjidkiosk:<version>@sha256:<digest>` — public, multi-arch (amd64 + arm64), **digest-pinned** in the compose.
- Registered by PR to OpenMasjidAPPS `registry.yaml`: `- id: kiosk / repo: OpenMasjid-Solutions/OpenMasjidKiosk / ref: v0.1.0` (ask the maintainer to pin an immutable `commit:` SHA per the guide).

---

## 4. Scope

> **This section is the original v1.0 plan, kept for the boundaries it draws — especially the ❌ list, which is where the security-relevant "we do not do that" decisions live.** It is not a feature list: the app has grown well past it (campaigns, tuition, branded receipts, remote adoption, recurring-plan management, refunds, the donor cancel link). **`README.md` is the live description of what ships**; struck-through entries below record where the boundary genuinely moved and why.

### ✅ In scope (v1.0)
**Server (the OpenMasjidOS app)**
- One-click install (**no install settings** — everything is configured in-app, like Display).
- **Fabric:** `sso: true` (admin panel shares the dashboard login, with local-password fallback), `stripe: true` (**in-app Stripe account picker**), `https: true` (required for Stripe apps), `notifications: true` (best-effort "New donation" alerts — fail soft).
- **Admin panel:** Devices (kiosks), Giving-screen designer, Payments, Donations log, About.
- **`/new` onboarding page:** downloads the bundled APK + shows setup instructions and the **6-digit pairing** flow.
- **Device pairing & fleet management:** **6-digit pairing codes** (typed on the tablet — no camera/QR), per-device tokens, rename/revoke, heartbeats (online, battery, charging, reader status, app version), per-device logs, remote config push.
- **Payments engine:** Terminal **connection tokens**, Terminal **Location** management, PaymentIntent creation (card_present), server-side verification + capture, **monthly subscriptions** created from the reader's `generated_card`, Stripe email **receipts**, donations recorded in SQLite with totals + **CSV export**.
- Test-mode badge whenever a test key is in use.

**Android app (the kiosk)**
- Distributed via `/new` (sideload APK); on first run the volunteer **types the server address + a 6-digit pairing code** (no camera/QR — kiosk tablets often have none). The app pins the server's HTTPS certificate on that first successful pair (**trust-on-first-use**), since the fingerprint can no longer travel in a QR.
- **Stripe Reader M2 over Bluetooth AND USB** — discovery, connect, battery level, required-update handling, auto-reconnect — all set up inside the app's (PIN-protected) settings.
- **GiveALittle-simple giving flow:** attract screen → 6 preset amounts + "Other" number pad → one-time / monthly → (optional) name & email, **both required for monthly** → tap/insert card → processing → **custom thank-you message** → auto-reset.
- **Kiosk mode:** the app is a HOME launcher, uses **Lock Task Mode** when provisioned as device owner (documented one-time ADB step), falls back to screen pinning; screen kept awake; auto-starts on boot; exit only via hidden gesture + **PIN set in the admin web UI**.
- Sends logs/heartbeats/status to the server; pulls theme + config (wallpaper, accent, amounts, messages) live.
- Matches the OpenMasjidOS design language (DESIGN.md) on Android: dark default, emerald/gold, spring motion, reduced-motion respect, RTL-ready.

### ❌ Out of scope (v1.0)
- Any handling of card numbers by our code (reader + Stripe only).
- **Webhooks** and any app-run public server. (Tablet + server both need outbound internet to Stripe.)
- ~~Public/internet exposure~~ — **now supported (v0.9.20+) as opt-in REMOTE ADOPTION** over the OS
  Cloudflare tunnel (manifest `domain: true` + `tunnel: true`). A tablet at another site pairs to
  `https://omos.<domain>/<basePath>` (default `/kiosk`) once the admin turns on Remote access in
  OpenMasjidOS AND flips "Allow remote adoption" in our admin. The tunnel rule is an **allowlist, not
  a denylist** — `blockedOverTunnel` in `tunnel.ts` refuses *every* `/api` path except `/api/app`,
  `/api/public/*`, `/api/kiosk/*` and the remote admin's three (below), plus all of `/fabric/*`. (This
  used to read "404s `/api/admin` + `/api/fabric`", which understates it in the direction that
  matters: add a new `/api/…` route for the tablet and it is refused over the tunnel until you
  allow-list it. And `/fabric` is **not** under `/api`, so it needed its own rule — every non-`/api`
  path falls through as allowed, which is correct for the SPA, `/new`, `/download` and `/uploads`, and
  was quietly wrong the day the first `/fabric/*` route shipped.) Every spelling is judged — raw,
  percent-decoded (twice) and with dot segments resolved — and any one refused refuses the request.

  **The admin panel works from outside too (0.13.0-dev.3), but only on OpenMasjidOS's word.** Since
  OpenMasjidOS 0.51.2 the admin can manage the box from its remote dashboard, and **Open** there hands
  the browser an `omos_session` access token for this app alone, valid only while their
  two-step-verified remote session lives. So `/api/session`, `/api/logout` and `/api/admin/*` are on
  the tunnel allowlist, and over the tunnel `requireAdmin` accepts **only the platform vouching for
  this request** (`platformUser` → `/api/auth/session`, cached 45 s). Rules that must not regress:
  - **Nothing of ours is minted over the tunnel**, and our own cookie is **ignored** there. Every app
    and the dashboard share that one hostname and the platform strips only its own cookies, so a
    session of ours set there would reach every other app's server; and a LAN session — above all a
    password one — must never count from the internet. Logout there clears both `/` and the base path.
  - **`/api/login` and `/api/setup` stay LAN-only in every spelling**, so the local password is never
    guessable from the internet. `remote-access.test.ts` boots the real server against a stand-in
    platform and pins all of this, encoded and dot-segment spellings included.
  - A request is the tunnel's if it carries our base path **or** `cf-ray` — a LAN client sending
    `cf-ray` only buys itself the stricter rules.
  - Over the tunnel a non-GET admin call with a foreign `Origin` is refused: a sibling subdomain is
    same-SITE, so the platform's `SameSite=Lax` token would ride its form posts.
  - **A cold base path must not serve a broken page.** If we started while the platform was down (or
    it answered `/api/fabric/site` with a refusal, which used to be cached as "remote access off" for a
    minute), a tunnel request is not stripped. The not-found handler re-asks (at most every 2 s) and
    307s to the same address, or answers 503 — never the panel unprefixed, whose paths would all reach
    the OpenMasjidOS dashboard at the root of that hostname.

  **The tablet chooses its TLS mode from the ADDRESS TYPED, not from the certificate chain**
  (`KioskRepository.isPrivateHost`): a private-range IP, `localhost`, `*.local` or `*.lan` gets
  self-signed + trust-on-first-use pinning; anything else gets ordinary system-CA validation with
  hostname verification, which is what a Cloudflare hostname needs. See `docs/REMOTE_ADOPTION.md`.
- ~~refunds in-app (point admins at the Stripe dashboard)~~ — **now supported.** Opening a donation in
  Admin → Donations offers **Refund** (full or partial, with a Stripe reason). The server refunds the
  PaymentIntent, records the running refunded total on the row, emails the donor a branded refund note
  when they left an address, and raises the `donation-refunded` alert (which OpenMasjidOS fans out to
  the admin's email and/or webhook). **Every donation total is netted** (`amount - refunded`) so the
  headline figures never overstate what the masjid kept; the CSV gains Refunded/Net/Refund ID columns.
  Each refund carries an attempt id, and the server asks Stripe what already happened before sending another, so a retry after a lost answer can't refund twice. Refunding a monthly's payment does **not** cancel the plan — the UI and the alert both say so.
- Gift Aid, donor accounts, printed receipts, iOS, non-Stripe processors, offline payments (Terminal offline mode is a later feature).
- Play Store distribution (sideload via `/new` is the model; Play listing is a later decision).

### 🔭 Later (design for, don't build)
- ~~Per-device amount presets & campaigns~~ — **built.** Campaigns are first-class (own amounts, colors, images, type, Stripe account, thank-you) and each targets chosen kiosks.
- ~~`domain: true`~~ — **built**, though not as the "public giving link from a kiosk QR" originally imagined. It carries **remote adoption** (pairing a tablet at another site) and the **donor's monthly-cancel link**. A public giving *page* remains unbuilt.
- Still later: Gift Aid; Terminal offline mode; Play Store / managed provisioning (QR device-owner enrolment); WisePOS-style internet readers; donor accounts; a screen for the `admin_audit` trail (the data and `GET /api/admin/audit` exist; nothing renders them).

---

## 5. Architecture

```
   Android tablet (Kotlin kiosk app) ── Bluetooth / USB ──▶ Stripe Reader M2
        │        ▲                                              │ (encrypted card data)
        │        └── Stripe Terminal SDK ── HTTPS ──▶ api.stripe.com
        │ pinned HTTPS (device token)
        ▼
   OpenMasjidKiosk server (one container: Fastify + admin web + SQLite)
        │  • /new (APK + onboarding)      • pairing, devices, heartbeats, logs
        │  • connection tokens            • PaymentIntents + verify/capture
        │  • subscriptions (monthly)      • config push (theme, amounts, messages, PIN hash)
        │  • donations log + CSV          • admin panel (SSO via Fabric)
        ├── HTTPS (outbound) ──▶ api.stripe.com        (secret key, in memory only)
        └── LAN  ──▶ OpenMasjidOS Fabric  (${OPENMASJID_BASE_URL})
                     • /api/auth/session            (SSO check, X-OpenMasjid-App-Secret)
                     • /api/fabric/stripe/accounts  (list, no keys — in-app picker)
                     • /api/fabric/stripe?account=  (keys — per process start, memory only)
                     • /api/fabric/notify           (best-effort donation alerts)
                     • /api/public/appearance       (live theme)
```

Payment truth lives at Stripe; the donation record is written **only after the server retrieves the PaymentIntent from Stripe and confirms it succeeded** (and captures it if it is `requires_capture`). The tablet is a display + card-collection surface, never a source of truth.

---

## 6. Fabric integration (server)

Follow BUILDING_AN_APP.md §7 exactly; Donations is the working example.

- **Manifest flags:** `sso: true`, `stripe: true`, `https: true`, `notifications: true`.
- **Compose must reference** `${OPENMASJID_BASE_URL:-}`, `${OPENMASJID_APP_ID:-}`, `${OPENMASJID_APP_SECRET:-}` in `environment:` — without these lines the injected values never reach the container and the Fabric silently no-ops (the documented Display trap).
- **SSO:** on the request that loads the admin panel, forward the `omos_session` cookie (from the request only) server→server to `GET ${OPENMASJID_BASE_URL}/api/auth/session` with `X-OpenMasjid-App-Secret`. Identity assertion only; fail closed; cache ~45 s; mint our own session ≤ 1 h; **always** keep the local admin-password fallback so the panel works standalone and never bricks when the platform is unreachable (distinguish *SSO not configured* from *platform unreachable*). The one thing that waits for the platform is **creating** the first local password: with SSO configured `/api/setup` answers 403 while it is up and 503 while it is down, or an outage would let anyone on the LAN claim the panel.
- **Stripe account (this is "the Fabric gets the Stripe acc from the OS"):** the admin adds named Stripe accounts once in **OS Settings → Payments**. Our Payments screen lists them via `GET /api/fabric/stripe/accounts` (no keys) and stores only the chosen **account id**. On process start (and on account change) fetch keys via `GET /api/fabric/stripe?account=<id>` with the app secret; hold `publishableKey`/`secretKey` **in memory only**. Show a **TEST MODE** badge for `sk_test_`/`pk_test_`. Keep manual key entry as the **standalone fallback** only (platform absent), clearly labeled. **That fallback key IS written to the data volume** (`store.setLocalStripe`) — the one exception to "never persisted", and it predates the Fabric rule. The panel says so plainly ("Saved on this server only") rather than claiming memory-only; whether the fallback should become memory-only (re-entered after every restart) is the maintainer's call, not a silent code change.
- **Restore resilience (required):** read `OPENMASJID_*` from env on every start; never persist them or fetched keys or a "linked" flag; all Fabric calls time out (~4 s) and fail soft to standalone.
- **Notifications:** after a successful donation, `POST /api/fabric/notify` (`"$20 donation received at the foyer kiosk"`, level `success`). Best-effort; never block or depend on it.

---

## 7. Devices: `/new`, pairing, and transport security

- **`/new`** (public route on the app's port): a friendly one-page setup guide — big "Download the kiosk app" button serving the **APK bundled into the server image at build time** (so the app version always matches the server), sideload instructions ("allow installs from your browser"), and "then enter the **6-digit pairing code** from **Admin → Kiosks**."
- **Pairing (6-digit code, no camera):** Admin → Kiosks → **Add kiosk** generates a **single-use 6-digit pairing code (TTL 10 min)** and shows it next to the server's **HTTPS address** (with a Copy button, and a warning if you are viewing the panel on localhost, which a tablet cannot reach). **No certificate fingerprint is shown** — this line used to promise one "for optional out-of-band verification", and nothing renders it because nothing *can*: `https: true` means the **platform** terminates TLS with its own certificate, so this container never sees the cert a tablet will be offered. Trust-on-first-use is therefore the whole of the pinning story, not a fallback beside a manual check, and §14 should be read that way. On the tablet the volunteer **types the server address and the 6-digit code**; the app calls `POST /api/kiosk/pair` over HTTPS and receives a long-lived **device token** (random 256-bit, hashed at rest server-side, shown never again). Because the fingerprint can't ride in a QR, the app **pins the certificate it sees on that first successful pair (trust-on-first-use)**. The code is single-use, short-lived and attempt-limited so a 6-digit space can't be brute-forced.
- **Open and pair** (`/new`, `web/src/osAddress.ts` → `PairLinkActivity.kt`): a link that hands the server's address to the app. **Any web page can open it**, so it may only ever *offer* an address to an unpaired tablet: a person confirms the whole address, still types the code, and nothing is contacted before that. Never put the code in the link, never let it act on a paired tablet, and keep it out of `MainActivity`, whose start closes the kiosk already running.
- **Transport:** the tablet **only ever talks HTTPS** to the server, with the certificate **pinned on the first successful pair (trust-on-first-use)** (custom trust evaluation thereafter accepting exactly that cert/public key — correct for the platform's self-signed LAN certificate; never fall back to plain HTTP; re-pair if the fingerprint changes, with a clear admin-facing explanation). All kiosk API calls carry the device token; the server scopes every route to that device and rate-limits.
- **Fleet management:** heartbeat every **10 s** (`KioskViewModel.HEARTBEAT_INTERVAL_MS`), with the server treating a kiosk as offline after **35 s** (`ONLINE_MS` in `index.ts`, which the WhatsApp `kiosks` command deliberately shares so the two never disagree). Carries `battery`, `charging`, `readerStatus`, `readerSerial`, `readerBattery`, `appVersion`, `configVersion` → Devices page shows live status — online/offline, the reader, the app version. (Battery and charging are still sent, but the page stopped showing them in v0.4.4: many tablets report "not charging" at 100% on power, so it was noise.) Actions: rename, **revoke** (kills the token; kiosk returns to pairing), show a fresh pairing code, *identify* (kiosk flashes), push config now. Structured device **logs** (payments, reader events, errors) viewable per device.
- **Config:** one versioned JSON (amounts, currency symbol, monthly on/off, name/email prompt policy, thank-you message, wallpaper, accent, theme, **kiosk-PIN hash**). Kiosks fetch on heartbeat when the version bumps; applied live with a gentle transition.

---

## 8. Payments (Stripe Terminal — the core)

Use the official **Stripe Terminal Android SDK** on the tablet and the **`stripe`** Node SDK on the server (pinned versions, fixed API version). The M2 is a Bluetooth-LE reader that on Android also supports **USB** — support **both**, selectable in the app's reader settings.

- **Connection tokens:** the app's `ConnectionTokenProvider` calls `POST /api/kiosk/connection-token` (device token auth); the server mints it via Stripe with the secret key. This is the only credential the tablet ever gets, and it's short-lived by design.
- **Location:** Terminal readers must connect with a `locationId`. On first Payments setup the server ensures a Terminal **Location** exists (named after the masjid, address entered by the admin; OpenMasjidOS's free-text address is only shown beside the boxes, never sent) and hands its id to kiosks. Admin can pick an existing Location instead.
- **One-time donation flow:**
  1. Kiosk → `POST /api/kiosk/payment-intents` `{amountMinor, campaignId?, monthly?, manual?, coverFees?, donorName?, donorEmail?, idempotencyKey?}` — the real `PaymentIntentBody` schema in `index.ts`. **There is no `oneTime` field** (this line used to claim one): one-time is simply `monthly` absent, and because zod strips unknown keys, a client written from the old sketch that sent `{oneTime: false}` got a one-time donation *silently* — the donor charged once, no Subscription, and no error to notice. The server validates the amount against **that campaign's** presets/custom bounds (`isAllowedAmountForCampaign` — never trust client amounts, integer minor units only), computes cover-fees itself, and refuses a `tuition` campaign outright so a crafted tablet can't mint a tuition charge as a plain donation. **Only a missing or blank `campaignId` means the main appeal**; one it doesn't know, or a hidden one, is a 400, and the tablet (`Local.giftCampaign`) and phone (`Collect.Details.campaign`) hold the chosen appeal until the gift ends. Never fall back to another appeal for a donor.
  2. Server creates the PaymentIntent on the **campaign's** Stripe account (its own, or the primary) with `payment_method_types: ['card_present']` and `capture_method: 'manual'`, and returns the client secret. **Keyed entry is a second path** — `manual: true` → `createCardPaymentIntent`, `payment_method_types: ['card']`, also `capture_method: 'manual'` (so the server captures it in `/complete` exactly as it does a reader payment, and a lost `/complete` leaves only an authorisation Stripe releases), the card typed into Stripe.js inside `ManualCardWebView` (`assets/kioskpay.html`), never a browser, because a device-owner Lock Task kiosk allow-lists only our package. The tablet falls back to it automatically when no reader is connected.
  3. App: `retrievePaymentIntent` → `collectPaymentMethod` (reader prompts tap/insert/swipe) → `confirmPaymentIntent`.
  4. App → `POST /api/kiosk/payment-intents/:id/complete`; **server retrieves the PI from Stripe**, captures it if `requires_capture`, verifies `succeeded`, records the donation, fires the notification, and returns the outcome the kiosk displays. Failures/cancellations are recorded as such and shown kindly ("Card didn't read — let's try again"). **No answer is not a failure.** `/complete` answers 503 when it couldn't ask Stripe; the tablet and the phone write the payment id down *before* asking (`KioskRepository.finishDonation`), tell the donor not to pay again, and keep asking (`retryUnfinished`) until there is a definite answer. The server deliberately does not sweep up and capture every `requires_capture` intent: it could charge a donor who was told "no charge" and paid again. **Once the card is read it is too late to cancel** (`PaymentController.confirming`): `cancelGiving`, `selectCampaign` and `paymentsBlocked()` must all respect it.
- **Monthly donations:** require **name + email** (enforced app **and** server). Flow: take the first payment on the reader as above; from the succeeded charge read `payment_method_details.card_present.generated_card` (the reusable card PaymentMethod Stripe derives from a card-present payment); create a **Customer** (name/email), attach it, and create a **Subscription** (monthly `price_data` for the chosen amount, e.g. product "Monthly donation — <Masjid>"). A monthly gift that can't be set up is refused **before** anything is charged (409, `monthly-failed`), and never falls back to a typed one-time payment. If `generated_card` is absent (some cards/networks can't be reused), the first donation still stands — tell the donor warmly that monthly couldn't be set up with this card and record the attempt. Ongoing renewals are charged by Stripe automatically; we do **not** track renewal events in v1 (no webhooks, LAN-only) — the admin sees subscriptions in Stripe.
- **Receipts:** set `receipt_email` on the PaymentIntent when the donor gave an email (Stripe emails the receipt for successful payments — note in docs the admin must have receipts enabled in Stripe settings); subscriptions get Stripe invoice receipts automatically. That satisfies "send receipts" with zero mail infrastructure.
- **Internet reality:** the Terminal SDK on the tablet talks to Stripe directly during collect/confirm, so **the tablet's Wi-Fi needs outbound internet**, as does the server. Nothing inbound, no webhooks, no public exposure. If the internet is down, the kiosk shows a friendly "Donations are taking a short break" screen and logs it.

---

## 9. The giving experience (Android UI)

GiveALittle-grade simplicity — a passer-by donates in under 10 seconds without instructions.

- **Attract screen:** the admin's wallpaper/design, masjid name, gentle motion, "**Tap to donate**".
- **Amounts:** a grid of **six admin-configured preset tiles** + "**Other amount**" (big custom number pad, min/max enforced). Huge type, thumb-size targets, currency from config.
- **Frequency:** One-time (default) / **Monthly** toggle. Monthly explains itself in one sentence and requires name + email.
- **Details step:** optional **name & email** for one-time donations (admin can set: off / optional / required; email enables a receipt) — skippable in one tap when optional. **Required for monthly, always**, and for a gift at or above the campaign's `donorInfoThresholdMinor` (0 = off, the default; judged on the chosen amount before fees; enforced in the app **and** on the server, and the phone app asks too).
- **Card step:** "Tap, insert or swipe" with a calm reader animation; clear cancel; sensible timeouts back to attract.
- **Success:** the **custom thank-you message** from the admin (e.g. "JazākAllāhu khayran — your donation supports Al-Noor Masjid"), an understated celebratory moment, auto-return after ~8 s.
- **Errors:** one friendly line + retry ("That didn't go through — no charge was made. Try again?"). Never a raw error. Declines are worded neutrally.
- Portrait **and** landscape; high contrast on both themes; reduced-motion respected; RTL-ready; no sacred text in decorative chrome.

---

## 10. Kiosk mode, PIN & the launcher (Android)

- **Launcher:** the app declares `CATEGORY_HOME` + `CATEGORY_DEFAULT`, so the tablet boots straight into it and Home goes nowhere else.
- **Lock Task Mode:** when the app is **device owner**, use `startLockTask()` for true kiosk (no status bar pulldown, no recents/home escape). Document the one-time provisioning in `docs/TABLET_SETUP.md`: factory-reset tablet, skip accounts, `adb shell dpm set-device-owner org.openmasjidos.kiosk/.KioskAdminReceiver`. **Fallback** without device owner: **not** screen pinning — that was tried and removed in 0.11.0, because Android forbids a pinned app from launching any other app and says nothing when it refuses, which silently broke Android Settings, the permission prompts and the self-updater. The soft kiosk is: being the HOME launcher, immersive-sticky bars, a bounce-back watchdog, a dead Back button, and an optional accessibility helper that closes the notification shade. Be honest in docs about its limits.
- **One lock rule:** `UiState.locked` — paired, no re-pair lockout, and past the setup step. Lock Task, the hidden bars, the shade guard and the leave-watchdog all follow it; never add a second condition beside it. The watchdog (`UiState.returnsWhenLeft`) also stands down for a maintainer who entered the PIN, during an excursion (`openSystemScreen`) and after Exit, so the app never covers Android's own screens.
- **Setup step:** pairing opens `Overlay.Setup` ("Finish setting up": the permission checklist and **Start the kiosk**). It is set *before* `repo.pair` runs, so the giving screen never flashes first. It is skippable and lives in memory only; the same checklist (`PermissionChecklist`) is in maintenance.
- **Stay awake:** keep-screen-on flag while in kiosk; recommend "always plugged in" mounts; report charging state so the admin sees a fallen cable.
- **Unlock:** hidden gesture — **10 taps on the screen background** (`SECRET_TAPS`; unconsumed taps anywhere, *not* a corner: on a multi-appeal kiosk the corner is a campaign tab) → PIN pad → verifies against the **PIN set in Admin → Kiosks** (synced as a **scrypt** hash in config so unlock works offline; rate-limited with a backoff that is persisted, so a forced reboot does not hand out fresh tries; verified on the tablet only — there is no server-side PIN check). **The PIN is the only door.** With none set (or no config yet, `UiState.noPinSet`) the gesture opens a screen saying how to set one, and nothing else: Android settings, Re-pair, Remove full lock and Exit are all behind it. `rePair()` checks again and also accepts the re-pair lockout. First-time setup and pairing need no PIN. Unlock opens the maintenance screen, titled **Kiosk Settings**: a fixed bar (server, reader and power pills, **Exit kiosk**, **Return to kiosk**) and four tabs — Card reader, Permissions, App & tablet, Advanced — beside the content from 680dp, in a strip above it below that. Exit finishes every task we have and goes to the tablet's launcher; if we are still the default Home app and not device owner it opens Android's Home settings instead, because only the maintainer can change that.
- **Off-boarding a device-owner tablet:** **Remove full lock** in maintenance (behind the PIN) calls `clearDeviceOwnerApp`. `adb shell dpm remove-active-admin` refuses for a build that isn't test-only, so without this the only way back was a factory reset.
- **Stripe Terminal starts only once paired**, and `ReaderManager.reset()` runs on unpair and revoke. The SDK can't be shut down and retries a failed connection token every few seconds, so while unpaired a token request waits for a pairing instead of failing.
- **Remote screen** (`kiosk/RemoteScreen.kt`, `server/src/remote-screen.ts`, `web/src/remoteScreen.tsx`; how it works is in `docs/ARCHITECTURE.md`): an admin sees and controls a tablet from Kiosks, unattended. Rules that must not regress, each with a test:
  - **The tablet decides, by exception.** `RemoteScreen.look()` allows only the untouched giving home, Kiosk Settings, Android's own settings and the tablet's launcher (more with full tablet control, below). `GivingState.untouched` compares with a fresh state, so a new field counts as a donor until it is excused there. **Donor UI state belongs in `GivingState`**, never in a composable's own `remember`: the gate can't see that (the amount pad used to be one).
  - It is checked before AND after each picture; anything blocked or changed in between throws the picture away, and 1.5 s of calm must pass first. It reads `local.value`, never `ui.value`, which goes stale while Android's settings are in front. The same states set `FLAG_SECURE` (`UiState.secret`).
  - **An admin's touch can never start a gift.** It is a real touch to Android, so `remoteTouch` blocks payments for its whole length and a second after. A new way to start something on the giving home must go through `paymentsBlocked()`.
  - **The PIN is the only door at the tablet; the panel's sign-in is the other one**, and it opens less: `openSettingsRemotely` never sets `maintUnlockedViaPin`, and any remote touch clears it, so Exit, Re-pair and Remove full lock stay hidden and refused. When a session ends, the giving screen comes back and locks.
  - **Never rename `ShadeGuardService`** (Android stores the permission by class name) and keep `canRetrieveWindowContent` false: it needs pictures and taps, not what other apps say.
  - Pictures are held in server memory only, newest only. Never log or store one.
  - **Full tablet control** (`remote_full`, off by default) widens `look()` only OUTSIDE the kiosk: every other
    app, never a donor, the PIN pad, setup or the lock screen. Server and tablet both enforce it, a missing
    `full` is no, and it needs `alwaysComesBack()` (Home app or device owner).
  - **What an admin types is never logged, stored or read back**: no `getSurroundingText`, never into the kiosk
    itself, and the panel offers it only over https. Only names of opened apps are logged.
  - **The kiosk must always come back**: `keepReturning()` retries every 5 s, and the `remote_screen`/`away` note
    survives a crash. Only Exit (behind the PIN) or the kiosk in front ends it.
- **Updating from the panel** (`tablet-updates.ts`, `KioskViewModel.updateFromPanel`, `SilentInstall.kt`): the
  server only passes the wish on; the tablet waits for the same screens the remote screen may show
  (`unused()`), before the download AND before the install. Never loosen that. Only a device owner
  installs silently, and `installing` must keep blocking payments. An update from the panel never opens
  a browser, and an unanswered Android prompt must not stay in front of donors.
- **Play Protect** can be read (`playProtect()`), never changed. It is not one of the counted rows.
- **Boot & recovery:** BOOT_COMPLETED brings the app up even if not device owner, MY_PACKAGE_REPLACED after an update; the app self-heals into the attract screen after crashes (foreground watchdog) and reconnects the reader automatically.
- **Permissions:** request-and-explain only what Terminal needs — Bluetooth scan/connect (API 31+) or location (older), USB host access — from the setup step or the PIN-protected maintenance screen, one Android screen per tap with a reason for each. **Nothing is asked for at launch**, on any tier: prompts stacked up in `onCreate` hid each other and were covered by our own watchdog. Request precise location together with approximate (`withCoarseLocation`), or Android 12+ may ignore it; what must be *held* is still precise. On a device-owner tablet `grantReaderPermissions` grants them silently.

---

## 11. The admin panel (web/)

Same SSO + design language as Donations. **Five top-level tabs** (`TABS` in `web/src/App.tsx`), in the
left rail, or along the bottom on a phone. Panels inside Settings are not tabs of their own:

| Tab | `id` | What it is |
|---|---|---|
| **Dashboard** | `dashboard` | `dashboard.tsx`. No kiosk paired: the first step. From the first kiosk on: figures, what needs attention, the latest donations. |
| **Kiosks** | `kiosks` | The fleet (§7): status cards, pairing, an optional room, rename/revoke/identify/rotate, **Update tablet**, per-kiosk logs, **View screen** (§10) and its on/off switch. |
| **Appeals** | `appeals` | The designer, opening full-page per appeal: amounts, design, type & fees, Stripe account, target kiosks, messages, live preview. |
| **Donations** | `donations` | **All**: the log, netted totals, per-kiosk breakdown, CSV, and the **refund** action. |
| | `donations/monthly` | **Monthly**: the plans, read live from Stripe: pause/resume, cancel, schedule an end, invoice history. |
| **Settings** | `settings` | Everything else, as panels **within** this tab (not tabs of their own). |

The tab is the URL hash and people bookmark it. `web/src/routes.ts` says what each address opens, the old
ones included (`#devices`, `#giving`, `#campaigns`, `#analytics`, `#recurring`); `panel-routes.test.ts` pins
them. **On screen a campaign is an "appeal"** and recurring is "monthly", as in every OpenMasjid app; code,
API, database and the saved `{campaign}` variable keep their names.

**Jump links into the panel** are `/?go=<page>&item=<id>&open=<what>` (`jumpLink` in `routes.ts`), in the query
because `#omos=` has the hash. The panel swaps them for the same page's `#` address once signed in. **They only
show and focus, never act**: `open=flash` points at Identify, `open=pair` at Add a kiosk, and a person presses it.
Links out to another app are `appUrl()`: OpenMasjidOS's `/open/<app>?to=…`.

**Links to OpenMasjidOS** go through `osLink.tsx`: `<OsText>` turns "OpenMasjidOS → Settings → Payments" (Email,
WhatsApp, Remote access) in any sentence into a link, and plain words when standalone. `/api/app` gives its
network address on the LAN only; from outside it is the root of the page's own hostname.

**Appeals from OpenMasjid Donations** (`shared-appeals.ts`, opt-in; `docs/ARCHITECTURE.md`). Rules, each with a test in
`shared-appeals.test.ts`: never ask Donations anything during a payment; never write to `campaigns` for a shared
appeal (own settings live in `shared_appeals.own`, `don_<id>`); never switch by itself or match by title; no answer or
a bad one keeps the last list; never convert a currency; an appeal on another Stripe account waits for an admin to
name one; tuition is never taken from Donations. Use `ownCampaigns()` only for Kiosk's own list, `listCampaigns()` for what is in use.

**Tuition** always charges the primary (reader's) account, and OpenMasjid Students decides who pays the fee, so a
tuition appeal has neither setting. **Never charge tuition on any account but the one Students chose (owner's
decision, 2026-12-27):** `tuitionPaused` refuses before Stripe is called when it differs, when Students has not
answered yet, or when our keys can't be compared, an appeal already live included. Only "Students answered and
chose none" uses the reader's account freely.

Panels inside **Settings**: Payments (Fabric Stripe account picker §6, currency,
Terminal Location, test connection,
test-mode badge, standalone key-entry fallback) · **Kiosk settings** (what every appeal shares) · **Masjid details** (name, address, time zone, clock, Hijri adjustment) · Account & platform (version, OpenMasjidOS status,
who is signed in) · Notifications (recipients × alerts, §18) · Email receipts (the branded receipt
designer) · Appearance · and a footer with the AGPL **Source code** link. The kiosk **exit PIN** and
**remote adoption** are on **Kiosks**, and **What's new** — read from the `CHANGELOG.md` shipped
inside the image — opens from the account menu.

---

## 12. `manifest.yaml` & `docker-compose.yml` (the invariants — the files themselves are the spec)

**Read the two real files at the repo root.** They are heavily commented and they are what the catalog serves; a sketch here would only drift out of date, as the one that used to sit in this section did (it still showed `version: 0.1.0` and four Fabric flags long after there were nine). What this section pins is the set of properties a change must not break:

**`manifest.yaml`**
- `id: kiosk` · `category: donations` · `license: AGPL-3.0-only` · one port (`container: 8080`).
- **No `settings:` block, ever.** Install stays one-click; the Stripe account is picked in-app.
- Fabric flags currently declared: `sso`, `https` (mandatory — we take card payments), `stripe`, `notifications`, `email`, `whatsapp`, `domain`, `tunnel`, plus an `alerts:` list, a `commands:` list (§18), `fabric.consumes: [students/billing, donations/appeals]` and `fabric.provides: topology` (`topology.ts`: kiosks and card readers for the OpenMasjidOS topology page. Copy fields out by name, never spread a device row: no donation data, PIN, pairing code, token or tablet battery may reach it) and `giving-stats` (`POST /fabric/giving/stats`: totals for its dashboard chart, never a donor, a single gift or tuition). Both answer `omos:platform` only. Adding a flag is opting into a platform capability and must be matched by real handling in `server/src/fabric.ts`.
- `version:` is the release being worked toward, in the shape rule 6b requires, and must equal the compose image tag exactly.

**`docker-compose.yml`**
- **Exactly one `image:` line** — CI's channel check reads the first and fails the build if there is more than one.
- The image reference matches the channel (rule 8): `:X.Y.Z-dev.N` on `dev`, `:<version>@sha256:<digest>` on `main`/tags.
- The three `OPENMASJID_*` vars **must be referenced** in `environment:`, plus `OPENMASJID_PUBLIC_URL` for remote adoption. Without those lines the platform's injected values never reach the container and the whole Fabric silently no-ops — the documented Display trap.
- Least-privilege per the contract: `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`, `tmpfs: [/tmp]`, and **no** labels, `privileged`, host namespaces, `devices`, Docker socket, sensitive mounts, `extends` or `include`.
- The container is a plain HTTP server; the platform terminates TLS and provides the HTTPS endpoint.

**Known deviation, deliberately not fixed:** the container runs as **root**. `USER node` alone would break every deployed masjid on update — `/data` and `kiosk.db` inside it are root-owned, and `cap_drop: ALL` removes `CAP_CHOWN`/`CAP_SETUID`, so an entrypoint cannot fix it either. It needs the Dockerfile, the compose and a documented one-time `chown` together, coordinated across the OpenMasjid apps. Residual risk is low (no capabilities at all, plus `no-new-privileges`). See `docs/audit/ACTION_REQUIRED.md` §5.

---

## 13. Tech stack

- **server/** — Node 22 (`node:22-slim` in the image), TypeScript strict, **Fastify**, **better-sqlite3**, **stripe** SDK, **scrypt** via `node:crypto` for the fallback admin password + PIN hashes (chosen over argon2 by the maintainer, 2026-07-02: zero extra native deps and Pi-friendly — see `docs/ARCHITECTURE.md`), **zod** at every boundary. No WebSocket (heartbeat polling is enough); add SSE for the Devices page if live feel demands it.
- **web/** — React + Vite + TypeScript + Tailwind (preflight off) + **lucide-react** + the two self-hosted font packages (`@fontsource-variable/inter`, `noto-naskh-arabic` — CSS and woff2 only, OFL-1.1), and that is the whole runtime dependency list. Tokens and parts are OpenMasjidOS's own console look (§19), as hand-written CSS in `src/styles/`; animation is CSS transitions and keyframes. (This bullet used to name **shadcn/ui** and **Motion** as well — neither was ever imported by a single file, and `motion` sat in `package.json` as an unused runtime dependency until it was removed on 2026-08-17. Prefer plain CSS here: the panel is a handful of screens and the design language is already expressed as tokens.) Inherits live appearance via the Fabric `#omos=` fragment + `/api/public/appearance` (treat the fragment as untrusted presentation input).
  ├── android/                 # Kotlin + Jetpack Compose, THREE Gradle modules:
  │     ├── core/              #   shared: server client, pairing, device store, Terminal, theme
  │     ├── app/               #   the locked-down wall KIOSK (HOME launcher, Lock Task, exit PIN)
  │     └── mobile/            #   OpenMasjid Mobile Donations — a volunteer's phone at an event
- **One container** serves API + admin + `/new` + the bundled APK. Multi-stage Dockerfile; CI: `build-apk.yml` builds + signs the APK (keystore in GH secrets, versionName from `VERSION`), `build-image.yml` builds web+server, **copies the freshly built APK into the image**, pushes multi-arch to GHCR, prints the digest to pin.

---

## 14. Security checklist (all mandatory)

- Secret key: Fabric → memory only; never to tablet/browser/logs/volume. Publishable key + connection tokens + PI client secrets are the only Stripe material the tablet sees.
- Tablet↔server: **HTTPS only, certificate pinned** on the first successful pair (trust-on-first-use); never downgrade; re-pair on fingerprint change. A redirect to another host or to plain HTTP is refused (`staysOnServer`), or it would carry the device token there. A 401 never unpairs a tablet by itself. Device tokens hashed at rest, revocable, scoped, rate-limited.
- Amounts validated server-side (presets/min/max, integer minor units); idempotency keys on all Stripe creates; donation recorded only after server-side Stripe verification (+ capture when `requires_capture`).
- Admin: Fabric SSO as identity assertion only (never call the platform as the admin); fail-closed session check; local-password fallback; signed HTTP-only SameSite cookies; restore-resilience rules (§6) observed to the letter.
- Kiosk PIN: scrypt hash in synced config; offline verify; exponential backoff on attempts; PIN rotation from admin invalidates old immediately on next heartbeat.
- Remote screen: donor, PIN and setup screens never leave the tablet; the tablet enforces it, not the server (§10). One admin at a time, audit-logged, 5-minute idle end.
- Uploads (wallpapers) validated and size-capped; rich text sanitized; every kiosk route authenticated; `/new` and pairing endpoints rate-limited (6-digit pairing codes single-use, 10-min TTL, attempt-limited so the 1M-code space can't be brute-forced).
- PCI posture: card data reader→Stripe only (P2PE-style); our code never sees a PAN — state this in the README.

---

## 15. Build & run

```bash
# server — the third command is NOT optional, see below
cd server && npm install && npm run build && npm run typecheck:tests && npm test
# admin web
cd web && npm install && npm run build
# android (debug apk)
cd android && ./gradlew assembleDebug
# everything the App Store runs
docker compose up -d
```

**Build `web/` before the server's `npm test`**: `panel-browser.test.ts` opens `web/dist` in a real Chrome or Edge
and walks through Settings. Without either it is skipped (never in CI), and an old build tests old code.

**`npm run build` does not type-check the tests.** `tsconfig.json` excludes `*.test.ts` (they run
from source under tsx, which strips types without checking them), so the suite is the one part of
the tree the ordinary build never sees. `tsconfig.test.json` + `npm run typecheck:tests` cover it;
four real errors were sitting in the tests, green, when that was added.

**CI runs both, plus the web build, on every push to `dev`/`main` and every pull request**
(`.github/workflows/test.yml`; on a push it runs from `build-image.yml`, so a push that only touches
`paths-ignore` files — docs, `LICENSE`, `screenshots/`, the compose — runs neither), and `build-image.yml` publishes nothing unless they pass. Before
0.12.0 it ran neither: the Dockerfile type-checked the shipping code and that was all, so a red
suite could not stop a release and a contributor's PR got no CI beyond the CLA bot.

Local dev: Vite proxies `/api` to the server; use Stripe **test keys** + typed card entry with Stripe's test cards so the whole flow runs without a reader; test on a real M2 before release. (The Terminal **simulated reader** — `ReaderTransport.Simulated`, `isSimulated` — survives in `ReaderManager`, but nothing in the app selects it: the Test reader was taken out of the reader picker, see `docs/READER_SETUP.md`.) `docs/TABLET_SETUP.md` covers tablet provisioning; `docs/READER_SETUP.md` covers M2 pairing/USB cabling.

**Boot it and press the thing.** `tsc` and the suite do not prove a route works: a `415` reached a
donor's cancel button because it was only reasoned about. `node dist/index.js` with `DATA_DIR` and
`PORT` set, then `curl` the surface you changed.

---

## 16. Definition of done (per feature)

Builds via the commands above and `docker compose up -d`; **`tsc` clean on the server, its tests and the web, and the suite green** — there is no ESLint and no ktlint in this repo, so "lint clean" means nothing here and this line used to ask for it; installs one-click on a real OpenMasjidOS and opens over the platform's HTTPS URL; SSO works with local fallback; Stripe account picked via the Fabric with **nothing persisted**; a simulated-reader donation completes end-to-end **with the donation recorded only after server verification**; monthly path creates a real Subscription in test mode; kiosk cannot be escaped without the admin PIN; light+dark, RTL, reduced-motion all pass on **both** web and Android; wording is plain and warm; no raw error ever reaches a donor.

---

## 17. Working agreement for Claude (the coding agent)

- **First**, read BUILDING_AN_APP.md (+ its CLAUDE.md and DESIGN.md), then the Donations and Display repos. They are the live contract and precedents; where this file lags them, follow them and flag it.
- **All nine slices below shipped in v0.1.0–v0.10.2 and the list is now history, not a plan.** It is kept because it still describes the *shape* of a change worth making: end-to-end and demoable, server + web + tablet together. Everything since has been built the same way. What the app actually does today is `README.md`; what it has done release by release is `CHANGELOG.md`. Features added after the slice plan — multiple campaigns, tuition via OpenMasjid Students, branded receipts, remote adoption, recurring-plan management, refunds, the donor's own cancel link — are documented there and in `docs/`.
- The original vertical slices, each end-to-end and demoable:
  1. Repo scaffold (all three parts) + Dockerfile + manifest/compose per §12; container boots, serves a themed admin shell, `/healthz`, and a stub `/new`.
  2. **Fabric:** SSO with local fallback + appearance inheritance + restore-resilience.
  3. **Payments setup:** Stripe account picker via Fabric, Location management, test-mode badge, connection-token endpoint.
  4. **Android shell:** Compose app, pairing (typed server address + **6-digit code**, **trust-on-first-use** cert pinning, device token), kiosk/launcher + PIN unlock + maintenance screen, heartbeats/logs → Devices page live.
  5. **Reader:** M2 discovery/connect over **Bluetooth and USB**, update handling, simulated-reader mode.
  6. **One-time donations** end-to-end (PI create → collect → confirm → server verify/capture → record → thank-you → notification), with the giving UI (6 presets + custom).
  7. **Monthly** (name/email gate, generated_card → Customer → Subscription, graceful non-reusable-card path) + receipts.
  8. **Giving-screen designer** (amounts, messages, wallpapers, accent, live preview) + live config push.
  9. Donations log + CSV; polish pass (motion, empty states, RTL, reduced-motion); docs; tag `v0.1.0`; APK bundling in CI; registry PR.
- Never put a Stripe secret anywhere the tablet or browser can see; never record a donation the server hasn't verified with Stripe; never let the kiosk be escapable without the PIN; ask before heavy dependencies or contract deviations.

---

## 18. WhatsApp: admin commands, and the alerts we send

OpenMasjidOS can send WhatsApp on a masjid's behalf through **OpenWA**, a self-hosted gateway the
masjid installs and links to their own phone, and it can now take **admin commands** back over it.
We never see the gateway, its credentials, or the number: we POST to the platform, which owns a
**single serialised queue** shared by every app and by its own alerts.

**Ban risk attaches to the NUMBER**, and the platform no longer manages it for us. It serialises
sends (one message in flight, ever) and shows a typing indicator; the caps, cooldowns, inter-message
gap, quiet hours and warm-up ramp it once imposed are **all gone** (0.51.1). PACING IS OURS —
`WhatsAppPacing` in `alerts.ts`, and the masjid's to set. Do not write "the platform paces it" here
again: believing that is what left this app with no backstop at all, and `payment-failed` firing per
refused PaymentIntent turned one Stripe outage into a message per attempted donation.
`202 { queued: true }` still means accepted, never delivered — and delivery can now take far longer
than it used to, because a message is HELD while the link is down until an admin releases it.
**Nothing auth-critical may ever depend on it.** It is an unofficial client and the number can be
restricted. Email stays the fallback.

### What we implement: `POST /fabric/commands/run`

An admin messages the masjid's number and gets an answer about hardware nobody is standing next to.
The platform decides who may run what, renders the numbered menu **from our manifest order**, asks
for confirmation, and formats the reply. **We do not build a menu.** We execute one command.

**The command set is three read-only questions** (`takings`, `kiosks`, `recent`) — declared in
`manifest.yaml` and implemented in `buildCommands()`. A test parses the manifest and asserts the two
lists match, because drift shows up as a menu entry that answers "I don't know that one".

**Every command only reads, and that is a design decision rather than a starting point.** It is what
makes the follow-up conversation safe: see below.

**No donor identity is ever sent** — amounts, times, kiosks and funds only, never a name, an email
or a card. A WhatsApp thread keeps a copy forever on at least two phones, which is exactly why the
platform refuses to hand out app logs over this channel. A test feeds the commands a store whose
rows carry a donor name, email and card digits and asserts none of it reaches any reply.

Code: `server/src/commands.ts` (registry + pure rules), the route in `index.ts`, tests in
`commands.test.ts`. Rules that will bite if missed:

- **Verify BOTH headers.** `X-OpenMasjid-App-Secret` must equal our own `OPENMASJID_APP_SECRET`,
  **and** `X-OpenMasjid-Caller-App` must be exactly `omos:platform` — a value no app id can hold,
  because the colon is outside the app-id charset. It identifies the platform *by construction*,
  not by an allow-list.
- **An absent secret fails CLOSED** (`503 not_ready`). A standalone install has an empty
  `OPENMASJID_APP_SECRET`, and a naive equality check would let empty match empty — anyone on the
  LAN running admin commands with no credential at all. Pinned by a test.
- **`/fabric/*` is LAN-only** and must never cross the tunnel. This is *not* covered by the `/api`
  allowlist — `tunnel.ts` had to learn `/fabric` separately, because every non-`/api` path fell
  through as allowed. A credential check is the wrong last line of defense for something that can
  act on hardware.
- **10 second timeout; the platform also caps the body at 16 KB.** We never approach that cap and
  do not check it: every reply goes through `tidyReply`, whose `COMMAND_TEXT_MAX` of 1000 characters
  is the real limit. (A constant restating the 16 KB figure used to sit in `commands.ts` unread —
  it documented a check that did not exist, and has been removed.) We give up at 8s and answer
  "still working" so *we*
  own the message rather than having the connection cut. If a job is long, start it and say so.
- Reply shapes: `{ok:true,text}` · `{ok:false,error}` · `404 {ok:false,code:'unknown_command'}` ·
  `503 {ok:false,code:'not_ready'}`. Text is plain, ≤1000 chars, control characters stripped.
- **Never let an exception reach a phone** — messages here can carry a Stripe id or a file path.
- Manifest: at most **12** commands; `id` kebab-case, **not all digits** (`!kiosk 2` must only mean
  "the second option"), never `help`/`yes`/`no`/`cancel`/`stop`; `confirm: true` on anything that
  changes hardware state (it also puts the command in the admin's audit alert); `argument` must be
  an **object with a label** — `argument: true` is **rejected** at the catalog build, not coerced.
- **Never put `commands` in `fabric.provides`.** Reserved: it would expose the same handler to other
  apps through the app-to-app broker, a different trust boundary sharing a path prefix.

The platform already offers `!os restart <app>`, which restarts our whole container. A kiosk-level
command is the finer-grained, more useful thing.

### Follow-up questions (platform v0.51.0-dev.11+)

Return `followUp: { token }` beside your text and the platform treats the sender's **next message**
as an answer — no `!` prefix — and posts it back with `followUpToken` set. Omit `followUp` to finish.

**The token is the only state that survives a turn.** The platform stores it against that one sender
and keeps nothing else about the flow, so whatever a step needs to remember has to be encoded in it.
`takings` uses exactly that: `takings:pick` for the first ask and `takings:pick2` for the one retry
after a typo, so the retry counter lives in the token and this app holds no conversation state at
all. Charset `A-Za-z0-9._:-`, ≤128 chars.

**Validate a token before echoing it** (`validFollowUpToken`). It lands in a later request body, so
a malformed one is our bug arriving as a platform error — and the symptom is a conversation that
silently stops answering, which is near-undiagnosable from a chat window. The route drops an invalid
token rather than sending it, ending the exchange cleanly instead of half-opening one.

**THE THING THAT WILL BITE: the exchange can end without you.** Three minutes idle, fifteen minutes
total, twelve turns, the sender typing `exit`/`cancel`/`done`, or starting any new `!` command. You
just stop receiving answers, with no notification. **Never leave a half-applied change waiting on a
reply that may not come** — apply on the last answer, or keep your own draft with its own expiry.

This is the strongest argument for the command set being read-only: a question that only reads has
nothing to half-apply, so an abandoned conversation costs nothing and needs no draft, no expiry and
no reconciliation. **The day a command starts writing, that stops being free** — and that is the
moment to add a draft with its own expiry rather than trusting the sender to finish.

Also: **any `ok:false` ends the exchange**, which is why `CommandResult` only permits `followUp` on
the success side — a failed turn must never leave someone's ordinary conversation being read as
input. **Ask one thing at a time**; these are WhatsApp messages, not a form. And the sender is
re-authorised every turn, so a permission removed mid-conversation takes effect immediately.

A stray or unrecognized token must read as a **fresh turn**, never as an answer to a question we did
not ask — the route blanks anything that is not one of ours, and a test covers it.

### Sending: the recipient list is OURS (`whatsapp: true`)

The platform's alerts matrix has **no WhatsApp column for apps**, on purpose — it routes to the
admin's single number and the platform cannot know which person a given app's alert is about. So
recipient choice is ours, and lives in **Settings → Notifications** (`server/src/alerts.ts`,
`web/src/alerts.tsx`).

**The model is a RECIPIENT LIST crossed with the alert catalogue** (0.12.0-dev.10) — one row per
person or group, one column per alert, a checkbox at each intersection. This is the shape
OpenMasjidStudents uses for the same job (`alert_recipients` there), and it replaced a per-alert
`AlertRoute` that held exactly **one** email and **one** phone: a masjid with a treasurer *and* a
caretaker had to choose, and the same address had to be retyped into every alert it wanted.

| Recipient field | Notes |
|---|---|
| `kind` | `email` · `phone` (one WhatsApp number) · `group` (an approved WhatsApp group) |
| `address` | lowercased email · digits-only international number · group JID from the platform |
| `label` | optional display name. **The address is the identity** — a row is an address, not an account, and adding one grants no access to anything |
| `alerts` | which alert ids this recipient hears about |
| `includeNames` | carry the donor's name/email? **`false` by default for a group** — see below |

**Only `os` is still per alert** (`AlertRoute { os }`), because the relay has no address of its own.
`os: true` everywhere remains the load-bearing default: an upgrade changes nothing and nobody has to
visit the screen to keep the alerts they rely on. `ALERT_META[].defaultOn` decides what a *new*
recipient starts ticked — the alerts that cost money or hide a problem, and deliberately **not**
`payment-failed`, which fires per refused PaymentIntent and would teach a new recipient to filter
the lot to a folder.

**Every channel is ADDITIVE and fails soft independently.** An alert exists to tell someone something
is wrong, so one channel being broken must never suppress another, and none may disturb the donation,
refund or reader event that raised it.

**The migration must not lose an address.** `migrateLegacyRoutes` groups the old per-alert boxes by
address into one recipient per distinct address, subscribed to exactly the alerts it was on. A phone
whose `whatsapp` toggle was **off** is not migrated on — turning it on would be a change nobody
asked for, on the one channel that can cost a masjid its number. Runs once, marked by
`alert_recipients_migrated`, so an admin who deliberately empties the list does not get it back.

**Every alert goes through `raiseAlert`/`alert()` in `index.ts` — never `fabricAlert` directly**, or
the admin's choices are bypassed. Including the in-app **Send test**, which follows the same routing
on purpose: a test that took a different path would prove nothing about their configuration.

**A phone number with no country code is REFUSED, not guessed at.** The platform refuses one rather
than guessing, and so must we — a UK admin typing `07700 900123` means +44, but assuming that would
one day message a stranger in another country. A refused number does not wipe the saved one (a box
that empties itself reads as the app losing it, and they retype the same number). The admin panel now
supplies the country code **structurally**, from a dropdown (`web/src/phone.ts`, whose as-you-type
mask is ported from Students), so the strict rule never fires in ordinary use — and its rules did
not soften to achieve that.

**A trunk 0 after a known country code is DROPPED, which is not the same thing.** `07700 900123` typed
with UK selected, or `+44 (0)7700 900123`, has its country — the 0 is only the national habit, and
keeping it stored `4407700900123`, a number that does not exist. Every non-NANP country the picker
offers writes a trunk 0 that no subscriber number begins with (`TRUNK_ZERO_DIALS` in `alerts.ts`,
kept equal to the picker by `phone-entry.test.ts`). Because every stored recipient is read back
through `normalisePhone`, this also repaired the numbers the picker stored wrongly in 0.12.0–0.13.0.
**Never add a country that keeps its 0 internationally (Italy) without changing both.**

`alertDelivery()` reports what an alert will *actually* do, so an alert with the relay off and nobody
subscribed reads as **"nowhere"** rather than looking covered.

### Groups: one send, many readers — and a privacy rule that is not ours to relax

`GET /api/fabric/whatsapp/groups` → `{groups:[{id,label}]}`, then send with **`group` in place of
`to`** (both, or neither, is a `400`). `label` is the admin's own nickname and the only name we are
given — show it as-is. The list is **global to the box**, not per-app, and an id not from it is
refused `403`, so our admin panel offers a **picker, never a text box**. An empty list means "none
approved"; a *failed* read means "we could not ask", and the screen must say those differently.

**`fabricWhatsAppGroup` is a SEPARATE function from `fabricWhatsApp`, and that separation is the
enforcement** — the same wall Students draws. `fabricWhatsApp` has no parameter that could name a
group, so a per-person message cannot reach one by mistake.

**Why `includeNames` defaults to `false` for a group.** The platform's rule is blunt: *"A group post
is for genuine announcements. Never use one to tell a family about their own fees: their business is
not the other 199 members'."* And **everyone in a WhatsApp group can see every other member's phone
number**. Three of our alerts name a human (`donation-refunded`, `monthly-cancelled`, `tuition-unrecorded`), so a refund
notice in a parents' group tells the whole group who asked for their money back. A three-person
trustees group is a different case, which is why this is the admin's switch rather than a hard rule.

**The redacted body is built by the CALL SITE**, passed as `raiseAlert`'s fifth argument, never
derived by regexing a name back out of finished prose — that is the version that works on the
examples you tried and leaks on the one you did not. `bodyForRecipient` just picks.

### The platform stopped pacing WhatsApp (OpenMasjidOS 0.51.1) — so we do

**Minimum platform versions:** WhatsApp send **0.51.0+**; message status and the durable queue
**0.51.1+**; a per-app outcome history and a separate read budget **0.51.1-dev.8+**. Treat an absent
`outcomes` field as `false` — never assume the status endpoint exists.

**What was broken on the platform, and looked like ours.** Its queue always examined the *first*
message; if that one could not go yet it slept and looked at the same one again, so a single held-up
message blocked every message from every app. A failing message paused the whole queue for its retry
delay — up to 15 minutes, up to 5 attempts. With a 30-minute per-group cooldown, one group image
could stop all WhatsApp traffic for half an hour. The queue also lived only in memory, so anything
held for a rate limit or a retry was destroyed on restart, which on the dev channel is often — while
we had been told `202 { queued: true }` and had no way to learn otherwise. All fixed in 0.51.1.

**What the platform no longer does for us — and this is the part that changes our code.** Quiet
hours, the hourly and daily caps, the per-recipient 60-second cooldown, the per-group cooldown, the
group caps, the warm-up ramp on a newly linked number, and the random 6–20 second gap between
messages are **all gone**. Only a typing indicator remains. A message we hand over goes out in
seconds.

That deleted a backstop we were relying on without having decided to. **`payment-failed` is the
alert that made it matter**: it fires on every PaymentIntent Stripe refuses and has no natural bound,
so expired keys on a Friday meant one message per person who tried to give, for the whole of jummah.
The 60-second cooldown used to absorb exactly that.

So pacing is ours — but **it is the masjid's to set, not ours to impose** (`WhatsAppPacing` in
`alerts.ts`, editable in Settings → Notifications). Three knobs, each doing a different job:

| Setting | Default | What it bounds |
|---|---|---|
| `maxPerHour` | **20** | the budget that actually protects the number. Counts **messages**, not alerts |
| `maxPerDay` | **100** | same, over a day |
| `minGapMinutes` | **2** | a burst of ONE repeating alert, per alert id, so a Stripe outage cannot spend the whole hour in ten seconds while a reader-offline waits behind it |

**The first version of this gate was one message per alert per THIRTY minutes, and that was wrong.**
Two an hour is below the platform's own retired caps (12/hour, 60/day), and low enough that a
caretaker watching a reader flap simply would not be told. The platform's contract also says plainly
that an app is the wrong place for a hard ceiling: *"an app-level limiter cannot see the number's
total traffic, which is the only number WhatsApp cares about."* So this is a backstop with generous
defaults, and the numbers are the admin's (maintainer, 2026-08-21). Anything held back is counted and
carried on the next message that gets through, so suppression is never silent. `test` is exempt from
all three — an admin pressed a button and is watching the screen — and has a budget of its own
instead (`testAlertBudget`, 10 per 10 minutes on the route), so a stuck key or a looping script
cannot message every recipient without limit. One WhatsApp send per alert kind is in flight at a
time (`waInFlight`): the ledger is charged only once sends come back, so two of a kind arriving
together would otherwise both pass the burst gap.

**The ledger is PERSISTED** (`store.getWhatsAppLedger`), unlike the first version. In-memory was
defensible for a 30-minute gap — a restart lets one extra through, which is the safe direction to
fail. It is not defensible for a **daily** cap, which an in-memory ledger resets on every deploy, and
on the dev channel that is several times an afternoon.

**Ban risk attaches to the NUMBER**, that number is shared by every app on the box, and a blocked
number cannot be recovered — the masjid loses the number their community reaches them on. It is the
one failure in this app nobody can undo. Hence: no retry around a `202` (it is already queued;
retrying just duplicates), and the admin chooses recipients because we know who ours are and the
platform does not.

**On "one message per call, never a loop over a roster"** — which this section used to state flatly.
The *platform API* still takes exactly one recipient per call, and that has not changed. What did
change is that we now fan one alert out to several of them, which is what a recipient list is for. The
protection moved rather than disappearing: the budget is checked **before** the loop and charged only
for what actually went out, individual recipients are capped (`MAX_ALERT_RECIPIENTS`), and the UI
pushes an admin toward a **group** past a couple of numbers — one group send reaching thirty people is
strictly safer for the number than thirty sends. When the budget cannot cover everyone, groups go
first for that reason, and the shortfall is reported rather than truncated in silence.

**Refusals are surfaced, not swallowed.** `POST /api/fabric/whatsapp` answers `400`/`403` with a
plain sentence — an unapproved group, a number with no country code, an empty message, too many
images queued, or (new in 0.51.1) *the masjid's own gateway number*, which used to be accepted and
go nowhere. Those used to reach a `log.debug` and nothing else, which is most of why this felt
mysterious: a refused message and a lost one were indistinguishable. They are now logged at **warn**,
stored per recipient, and shown on the Notifications screen on the row that caused them.

**We store the message id and resolve it.** The `202` carries an `id`; `GET /api/fabric/whatsapp/status/<id>`
says `queued | sent | failed | expired`. `scheduleWhatsAppFollowUp` asks after a minute and again
after ten for responsiveness; `reconcileWhatsApp` then re-asks every 15 minutes about anything still
`queued`, for up to seven days (see below). The record holds no message text and no
recipient. A 404 means "not ours, or aged out", **never failure** — it also covers a platform too
old to have the endpoint.

**Why the reconcile exists, since the first version deliberately did without it.** It gave up after
ten minutes, reasoning that the history was only the most recent 200 records and that polling was not
worth the traffic. Both premises died in 0.51.1-dev.8: the history is **500 per app for 24 hours**
(that 200 was one ring *shared by every app*, so a big Students run could evict our reader-offline
record and every poll came back 404), and **status reads have their own 600/min budget**, separate
from sending, so a poll can no longer refuse a masjid's alert. Giving up at ten minutes meant a
message that failed at twenty read as `queued` in the panel for ever, which is the exact
"accepted and silently lost" state this feature exists to end. At most one read per recipient per
sweep — `MAX_ALERT_RECIPIENTS`, 24, against six hundred.

**Do not add an `immediate` flag.** It was considered and dropped platform-side, correctly: it could
only skip the typing indicator (the last thing making the traffic look human) or jump a queue every
app shares — and every app would set it, so within a week it would mean nothing.

**Unchanged:** `202` means *accepted*, never delivered. There is no delivery receipt from WhatsApp.
Nothing auth-critical may ever ride on it — no codes, no resets. Email has a real provider; use that.

### A message reported `sent` may never have arrived (OS 0.51.1-dev.12+)

A masjid's WhatsApp session can expire on its own, the way WhatsApp Desktop signs itself out. The
gateway kept accepting messages and reporting them `sent` for over a day. The platform now spots it
within ~10 minutes and **holds** messages instead — but the gap before it notices is unrecoverable,
and the platform cannot resend from it because it deletes message contents on handover.

`GET /api/fabric/whatsapp/suspect` → `{"windows":[{"from","to","count"}]}` (epoch ms, scoped to our
app id, on the 600/min READ budget so polling never costs a send). `fabricWhatsAppSuspect()`.

**THE WINDOW USED TO VANISH WHEN THE ADMIN FIXED IT**, and that is worth keeping written down
because it shaped this code twice. The first cut of the platform route answered only while the
incident was open, and `clearWhatsAppIncident()` fires the moment an admin re-links the phone — so
the evidence disappeared at precisely the moment someone went looking for what they had missed. We
reported it; **0.51.1-dev.13 retains windows for seven days after recovery**, and added `cause`,
`ids`, `truncated` and an explicit `ok`.

So the platform is the source of truth again: we poll **hourly**, hold the answer in memory, and
persist only the **dismissals** — which are a fact about our own UI that the platform cannot know.
The earlier 15-minute cadence and the persist-on-sight hoard existed solely to race an admin's
re-link and are gone.

**Flag by `ids`, not by timestamp.** The platform names the actual message ids in a window, so
`markWhatsAppSuspectByIds` is exact. **A complete id list is authoritative in both directions: a
message not named is a message not lost, whatever the timing looks like.** `markWhatsAppSuspect(from,
to)` remains only as the fallback for a platform too old to send ids, for a window whose id list hit
the 500 cap (`truncated: true`, which the platform states rather than hides), and for our own records
with no stored id.

**That fallback flags `sent` ONLY.** It briefly included `queued` and that was wrong twice over: the
claim being doubted is *"reported sent but may never have arrived"*, and a `queued` record was never
claimed delivered — plus it is the platform's own documented false positive, because a message queued
DURING an outage is held, released on re-link, and delivered fine while its record still carries the
queue-time stamp that lands inside the window.

**A window's `count` never grows.** Everything — `from`, `to`, `cause`, counts and ids — is snapshotted
once at detection and never revised, because the send queue pauses at that moment. An earlier version
of this app accumulated windows and widened them on each poll under the opposite assumption; the
7-day retention made the whole hoard unnecessary and it went, which happens to have removed the wrong
reasoning with it.

**WE DO NOT RESEND, and that is a domain decision.** Every WhatsApp this app sends is an alert about
a *moment* — a reader went offline, a payment was refused. Re-sending "the card reader is offline" a
day late is worse than silence: the reader is probably fine and it sends someone to check working
hardware. We also store no message body, so a faithful resend is impossible by construction. What we
do instead is surface the period in Settings → Notifications and point the admin at the Donations and
Devices pages. Records inside a window are flagged `suspect` so a row stops showing a reassuring
tick that is known to be unreliable — but only `sent`/`queued` ones: a `refused` was never handed
over and was reported honestly at the time.

**A `404` from `/status/:id` is still "unknown", never failure.** That has not changed, and the
temptation to read it as a delivery failure while writing reconciliation logic is the easy mistake.

**A queued message can now sit queued far longer**, because held messages wait for an admin to
release them — and since 0.51.1-dev.13 a still-queued message **keeps its outcome record for as
long as it waits**, rather than ageing out at 24h. Our reconcile window is therefore **7 days**, not
24h: the old cutoff would have given up on a message whose record still existed and could still
resolve. A `404` past that is still `unknown`, never failure.

### What we deliberately do NOT do

- **No donor phone numbers, and no phone field on the kiosk** (maintainer, 2026-08-16). A donor at a
  kiosk gave their details for a receipt, not for announcements. WhatsApp here reaches **only the
  numbers an admin typed into Settings → Notifications**. If that ever changes: receipts one-to-one
  only, nothing else without a separate explicit opt-in.
- **Never depend on a WhatsApp send.** `202 { queued: true }` means accepted for later, never
  delivered, and there is no delivery receipt from WhatsApp. The delay is no longer the platform
  pacing (it does not, any more — see above); it is the shared serialised queue, and a message may
  be HELD for as long as the masjid's link is down. Email stays the fallback and nothing
  auth-critical may ride on it.

Full contract: OpenMasjidOS `docs/WHATSAPP.md` and `docs/APP_MANIFEST_SPEC.md`, **dev** branch.

---

## 19. The OpenMasjid app UI/UX spec — how this panel meets it

Since 0.15.0 the panel has the flat **UniFi Console** layout of OpenMasjidOS itself, so moving between it and
the apps never feels like leaving. The `§` numbers below are from OpenMasjidOS `docs/APP_UI_DESIGN_SPEC.md`,
which still describes the older glass look: for color, surfaces and layout, OpenMasjidOS's
`packages/ui/src/styles/console.css` and `tokens.css` win. What follows is WHERE each rule lives and what is
easy to undo by accident; most have a test that fails if you do. **Android is not part of this.**

**The frame.** `web/src/shell.tsx`: top bar (OpenMasjidOS, Home, one tab per app, masjid name, clock, account
menu), left rail, and a bottom bar on phones. The app list is `GET /api/admin/shell` (`fetchFabricShell`): an
OpenMasjidOS too old to have it answers 404 and only our own tab shows; one that is down keeps the last list;
standalone there is no Home and no tabs.
Under OpenMasjidOS the name and the clock are ITS, from the same answer: a blank name stays blank, and an empty
`clock.timezone` is the browser's zone, **never the masjid's** (that made the two clocks differ). Only standalone does the
top bar use the masjid's own. **Search** (`finder.tsx`, ranking in `search.ts`, both ported from OpenMasjidOS; keep them
alike) only opens pages, never acts. **Every link to OpenMasjidOS or another OpenMasjid app opens in the
same tab**, a stopped app included (`/open/<id>` explains it); `target="_blank"` is only for other people's
sites (`console-parts.test.ts` lists the two).

**Inside the dashboard's own page** (`web/src/embed.ts`, tested in a real frame by `embed.test.ts`; only at the
masjid, never from outside). OpenMasjidOS frames us through a port of its own, which
takes off our `frame-ancestors 'none'` and `X-Frame-Options`: **keep both, for every other address.** Rules:
- Framed only when we are in a frame, `#omos=` says `embed: 1`, AND its `parentOrigin` is the dashboard OUR SERVER
  names. Otherwise the ordinary panel, and nothing is posted. Never post to `'*'`; check origin and window on every message.
- Places travel as `/?go=…` (`pageLink`, the reverse of `jumpLink`), never with a `#`. `navigate` replaces the address
  and never adds a step, or Back would stop twice.
- **A form without a `SaveBar` needs `holdUnsaved`**, or the dashboard drops what was typed without asking.
- **It keeps us loaded, out of sight, behind its other pages**, and says so (`visibility`). Nothing may be asked for or
  drawn then: repeat with `every()`, never a bare `setInterval`; for anything else see `paused()` and `onShowing()`. The
  remote screen stops asking too, so its server ends the session after 15 s (the tablet locks again), and it is opened
  again on return unless the 5 idle minutes are over.
- That port refuses tablets. Show `serverAddress()`, never `location.origin`, and `api.ts` marks its calls
  `x-kiosk-framed` so the server doesn't learn the port as ours.

**On a phone** (under 900px) the bar names Kiosk, and `.c-phone-apps` under it has Home and every app; never framed
(the dashboard draws it) or standalone. `panel-phone.test.ts` opens every screen at 390 and 360 px in both styles and
directions: nothing sideways, cut off, covered, floating over the page or under about 40px, and no mark on the bottom bar
or the Settings tabs beside the tint and the color. **A new page, panel or dialog goes in its `SCREENS`.**

**The parts.** `web/src/console.tsx`: `Page`, `DataTable`, `Panel` (the side panel a row opens), `FilterPanel`,
`StatTile`, `SaveBar`. Only the page's content scrolls, never `<body>`. A refresh must not close a panel, reset
the sorting or clear something half typed. A form's draft is saved or undone in the `SaveBar`, and leaving with
one asks first. `RemoteScreenModal` is held by the Kiosks page, not by the panel, so closing the panel can't end
a session, and its picture has no border: taps are worked out from its exact box.

**Appearance at runtime (§1).** `web/index.html`'s inline pre-paint script reads the `#omos=`
fragment, falls back to saved prefs, and writes theme, accent (`data-theme`, `data-accent`), style and `dir`
before the first frame. Its tables are generated at build time from `web/src/accents.ts` and
`web/src/appearance.ts` by `vite.config.ts` — never hand-copy them (`prepaint.test.ts` runs the real
script). `web/src/prefs.ts` then owns the live look and polls our same-origin relay of
`/api/public/appearance`; the relay rewrites the platform's `logo` to our own `GET /api/public/logo`
(a fixed-URL, size-capped, raster-only proxy).
Our relay's `{}` means it couldn't ask, and changes nothing (`appearancePatch`). The dashboard's wallpaper is ignored. The fragment is attacker-craftable: every value is
checked against a fixed list (`isAccentId` is an own-property check — `ACCENTS['toString']` exists).

**Colorful and plain.** `data-style` on `<html>`, set with the theme: from `#omos=` (`s`), the relay and the shell answer;
an OpenMasjidOS that doesn't say changes nothing, and the default is colorful. Colorful is always Kiosk's violet, plain is
the dashboard's accent. Its colors are in `tokens.css` and everything drawn differently is in `colorful.css`, each rule
behind `[data-style="colorful"]`, so plain never changes by accident. Use `--card` for what stands on the page and
`--inset` for what is set into it, not `--bg` and `--surface-1`.

**Color.** `tokens.css` holds everything, copied from OpenMasjidOS: surfaces, lines, four text strengths, status
colors, and the five accents per theme. **A filled button uses `--accent-fill`, `--ok-solid` or `--bad-solid` with
its own ink**; the plain `--accent`, `--ok`, `--warn`, `--bad` are for words and symbols. No raw colors in the
other sheets, except where the giving screen itself is drawn. `theme-contrast.test.ts` checks AA for both themes,
both styles and all five accents, that no style asks for a token that doesn't exist, and that blur, wallpaper and the dock
stay gone. `--warn` and `--ok` words fail AA on `--surface-2` in light, so pills sit on `--surface-1`.

**Surfaces (§5, §8).** Flat, told apart by a line. A shadow only under what floats (side panel, menu, dialog) and, faintly, under colorful's cards. No
continuous animation, skeletons not spinners (`<Skeleton>` in `primitives.tsx`).

**Type (§4, §11).** Inter, self-hosted, and Noto Naskh Arabic's arabic subset only
(declared by hand in `index.css` — the package's own CSS would take over arrows and ✓). **Tabular
digits are on numeric classes, NOT on `body`**: Inter's `tnum` also widens the hyphen and parentheses,
and globally it put "thank - you" into every sentence. Add a class to the list in `app.css`, or use
`.num`.

**Right to left (§6).** `dir` follows the dashboard's language; `lang` stays `"en"` because the copy
is English (a screen reader would otherwise read English with Arabic rules). In `[dir=rtl]` every text
element is `unicode-bidi: plaintext`, so an English sentence keeps its punctuation. Things with no
letters (phone numbers, codes, URLs, amount inputs) carry `dir="ltr"`; icons that point along the line
carry `.rtl-flip`. **Never put loose text beside a `<b>`/`<a>` directly in a flex container** — they
become separate flex items and swap round in RTL; wrap the sentence in one `<span>`. `?dir=rtl` in the
address forces it for one load, to look. On Android the keyboard, number pads and the reader-side hint
are forced LTR/absolute on purpose (physical things).

**Dialogs (§7).** `web/src/modal.tsx` — a native `<dialog>` with `showModal()`: focus trap, Escape,
backdrop click and focus return. Never hand-roll one again. Busy controls use `aria-disabled` + an
early return, not `disabled`, so focus is not dropped (styled at the end of `app.css`).

**Dates (§10).** `web/src/dates.ts` and `server/src/dates.ts` (kept identical — `dates-parity.test.ts`)
format every date (except the top bar's short clock, which is OpenMasjidOS's own: `osClockText`) as Gregorian · Hijri in the MASJID'S time zone and 12/24-hour choice, from the
masjid details (`timeZone`, `clock24h`, `hijriOffset`; locale `en-<country>`). Never
`toLocaleString()` with the browser's locale, never `dateStyle` + `timeZoneName` (that combination
throws — it is why every receipt used to print a raw ISO string). A zone-less `YYYY-MM-DD` goes
through `formatCalendarDate`, never `new Date()`.

**Masjid details from OpenMasjidOS** (`GET /api/fabric/masjid`, `parseMasjidProfile`). The last good copy is kept
apart (`os_masjid`) and only fills name, email, phone and website left blank here: `getMasjid()` is the filled one,
`getOwnMasjid()` what was typed. A form must show an inherited value without saving it (`InheritedField`), or it
stops following. Address, time zone and currency are never inherited on a running install; the currency is copied
once, on a brand-new one (`adoptCurrencyOnFirstSetup`).

**Money (§10).** `formatMoney` on all three surfaces uses `Intl.NumberFormat` (`java.text.NumberFormat`
on Android) in the masjid locale with STRIPE'S decimals, never ICU's (ICU gives PKR 0 decimals). A row is formatted in its own currency.
`grossUpForFees(base, currency)` takes the currency on purpose: the tablet and the server must compute
the same cover-the-fee total.

**Stripe's units are not ICU's, in two more ways** (`stripe.ts`; the web table is checked against it by
`money-tables.test.ts`, the tablet's is changed by hand). **UGX and ISK are two-decimal values that
always end in 00** — UGX sat in the zero-decimal list until 0.14.0, so every Ugandan charge went to
Stripe at a hundredth; `migrateUgxScale` scaled an existing install's amounts once. **The three-decimal
dinars must end in 0.** `minorStep` encodes both: presets are rounded onto it when saved, the
cover-the-fee total rounds UP to it (never down — the fee stays covered), and a custom amount off it
is refused. A typed amount goes through `plainAmount` (web `money.ts`): `.` is always the decimal
point, a lone comma is one unless exactly three digits follow it — so "12,50" is twelve and a half,
not the 1250 it used to be.

**Voice (§9).** `api.ts` turns network errors, 5xx and 401s into plain sentences; technical text goes
in `<details className="tech-details">`; an outcome is a `<ResultLine>` (icon, colour and live role
together); a queued WhatsApp is never "sent".

**Not covered by the shared design system, by decision:** the donor giving screen is Compose, and its
colours are the campaign's own design — the OS accent is NOT forwarded to tablets. Android does not
bundle Inter (Roboto's digits are already tabular, and a font change on a screen we
cannot run here is a risk the spec does not require); `tnum` is set on every style. Stripe.js in
`kioskpay.html` is the one external script, and PCI requires it.
