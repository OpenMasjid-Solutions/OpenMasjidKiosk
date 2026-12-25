<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Copyright (C) 2026 OpenMasjid-Solutions -->

# Setting up a kiosk tablet

You need: an Android tablet (Android 8 / API 26+), on the **same network** as your
OpenMasjidOS, with **outbound internet** (the reader talks to Stripe directly). A wall
mount that keeps it **plugged in** is strongly recommended.

## 1. Install the app
1. On the tablet's browser, open your kiosk's setup page: **`https://<your-server>:<port>/new`**
   (find the address by pressing **Open** on the Kiosk app in OpenMasjidOS).
2. Tap **Download OpenMasjid Kiosk**, allow "install from this source" when asked, and open
   the downloaded file to install **OpenMasjid Kiosk**.

## 2. Pair it
1. In the admin panel, go to **Kiosks → Add kiosk** — you'll get a **6-digit code** (valid
   10 minutes). No camera or QR needed.
2. Open the kiosk app on the tablet, type the **server address** and the **6-digit code**,
   and tap Pair. Or, on the setup page from step 1, tap **Open and pair**: the app opens with the address
   filled in, asks you to check it, and you type only the code. (It does nothing on a paired tablet.)
   The app pins the server's certificate on this first connection
   (trust-on-first-use) and won't talk to anything else afterward.
3. The kiosk appears in **Kiosks** with live status (online, reader, app version).
4. The tablet shows **Finish setting up**: everything it needs from Android, one button each (the
   table in step 3 below). Nothing is asked for until you tap its button. Do as much as you like, then
   tap **Start the kiosk**. You can skip all of it and come back later from Kiosk Settings, once an exit PIN is set.

The tablet is not locked until you tap **Start the kiosk**, so Home and Android's own screens work
normally while you set it up.

## 3. Lock it down (kiosk mode) — no computer needed

**First, set the exit PIN.** In the admin panel go to **Kiosks** and set the kiosk **exit
PIN**. Until there is one, nobody can open the tablet's settings again, you included: the 10 taps only
explain how to set it. It reaches a connected tablet within seconds. Staff open **Kiosk Settings** by tapping the giving screen's background **10 times
within 3 seconds** (anywhere that isn't a button) → the PIN pad. The PIN is verified on the
tablet even if the network is down, so guard it.

**Then work down the checklist on the tablet — no computer:**

It is the **Finish setting up** step you see straight after pairing. Later, the same list is in
**Kiosk Settings** (10 taps on the background → PIN) under **Permissions**. What is missing is at the
top; keep tapping **Fix next missing** until it reads *"5 of 5 set"* (fewer on some tablets). The last
three rows below are under **Optional extras & tighter lockdown**. It covers:

| Item | What it's for |
|---|---|
| App updates | So the kiosk can **update itself** — it downloads the new version from your own server and hands it to Android. Android calls this "install unknown apps". |
| Nearby devices (Bluetooth) | Finding a Stripe Reader M2 wirelessly. Skip it for a USB reader. |
| Location permission | Stripe's reader software requires it before it will look for **any** reader, USB included. It is never used to track the tablet. |
| Location switch | The tablet's own location switch, needed alongside the permission. |
| Default Home app | Home returns to the giving screen, and the kiosk restarts itself after a reboot. The button opens Android's Home app settings: choose **OpenMasjid Kiosk** there. |
| Bluetooth turned on | Only for a wireless reader. |
| Remote screen and shade lock (Accessibility) | Optional. Lets an admin see and control this tablet from the panel (below), and shuts the notification shade if it's ever pulled down. |
| Full kiosk lock (device owner) | Status only — see the ADB step below. Not required. |

Each button steps the kiosk out of the way, opens the right screen, and picks the kiosk back up
when you return — so nothing has to be done twice. If you refuse a permission twice, Android stops
asking; the button then opens the app's own settings page, where you can still allow it. If a button needs a permission you haven't
granted yet (self-update is the usual one), granting it and coming back finishes the job rather
than starting over.

**The app no longer uses Android's screen pinning.** It was only ever there to block the Back,
Home and Recents buttons, which hiding the navigation bar (below) does properly. Pinning also
stopped a pinned app from opening *any* other app, silently — so Android Settings, the permission
prompts and the self-updater all looked broken from the tablet. If you previously turned on
"Screen pinning" or "Ask for PIN before unpinning" in **Settings → Security**, you can leave them
on or off; the kiosk ignores both.

**Hiding the two system bars.** The optional extras on the tablet say this too:

- **Bottom navigation bar** — **Settings → Display → Navigation bar** (or **System → Gestures**)
  → choose **Gesture navigation** / **Swipe gestures**. That removes the Back, Home and Recents
  buttons. Naming is OEM-specific; some tablets add a pin icon that keeps the bar hidden.
- **Top notification bar** — Android gives an ordinary app **no way** to remove this, and no
  tablet setting hides it. **Remote screen and shade lock** closes it the moment it is pulled down. Removing the bar outright needs **device owner** (below), which the
  kiosk then does for you automatically.

That's a strong, self-contained kiosk with nothing but the tablet.

**Updating the app** is now in-app: when an update is available, open Kiosk Settings →
**App & tablet** → **Update app**. The tablet downloads the new version over the same secure connection and hands it
to the system installer — no browser, no leaving the kiosk. (You allow "install unknown apps" for
OpenMasjid Kiosk once, the same as the first install.) A fully locked tablet (device owner, below)
installs it by itself.

**From the panel:** **Kiosks → Update tablet** starts the same update without going to the tablet. It waits
until nobody is using the kiosk. A fully locked tablet then installs by itself and is back in a minute or
two. On any other tablet Android opens its **Update** prompt, and someone has to tap it: at the tablet, or
from the panel with **Open Remote screen** (below). If nobody does within five minutes, the giving screen
comes back and you can try again.

**Google Play Protect** can block updates that don't come from the Play Store, and warns about the Remote
screen permission. If it is on, the **Permissions** list says so: tap **Open Play Protect**, then the gear (⚙)
at the top, and turn off **Scan apps with Play Protect**. If the Play Store opens instead, tap the profile
picture → **Play Protect**. The remote screen shows Google's apps only with **full tablet control** (below); otherwise do this at the tablet.
It turns the check off for every app on the tablet, so do it only on a tablet that is just a kiosk.

### Even stronger (optional — needs a computer once)
For an *absolutely* un-leavable kiosk (the notification shade can't even be swiped in),
provision the tablet as **device owner** — a one-time step on a **factory-reset** tablet
with **no Google or other accounts added**:

```
adb shell dpm set-device-owner org.openmasjidos.kiosk/.KioskAdminReceiver
```

The app then enters true **Lock Task Mode** automatically — the only mode that makes the
notification shade genuinely unreachable.
This is optional — the soft-kiosk steps above are enough for most masjids.

### Help from the admin panel (Remote screen)

An admin can see a tablet's screen and tap on it from **Kiosks → View screen**, with nobody standing at
the tablet. It needs Android 11 or newer and one permission, turned on once at the tablet:

1. **Kiosk Settings** (10 taps → PIN) → **Permissions** → **Remote screen and shade lock**.
2. In Android's list, open **OpenMasjid Kiosk — remote screen and shade lock** and turn it on.
3. If Android says **Restricted setting** (Android 13 and newer): open **Settings → Apps → OpenMasjid
   Kiosk**, tap **⋮**, choose **Allow restricted settings**, then do step 2 again.

It stays on after a restart. If an app update ever turns it off, the row shows as missing again.

What to know:

- **Donors are never shown.** The screen is hidden from the admin, and their taps do nothing, from the
  moment someone picks an amount, opens the amount pad or enters a Student ID until the giving screen is
  back. The PIN pad, setup, Android's lock screen and other apps are hidden too. Only the giving screen,
  Kiosk Settings, Android's own settings and the tablet's home screen can be seen. (Full tablet control,
  below, adds other apps.)
- **An admin's tap never starts a donation.** Amounts on the giving screen don't react to it.
- The tablet shows **Admin viewing screen** in a corner while you watch, except while one of Android's own
  prompts is open: those ignore a tap if anything covers them.
- **Exit, Re-pair and Remove full lock** can't be used from the panel; they need someone at the tablet.
- It disconnects after 5 minutes without a press. The tablet then goes back to the giving screen and locks.
- **Careful with Wi-Fi.** Move the tablet to a network that doesn't work and you lose it until someone
  fixes it at the tablet.
- To switch it off for every kiosk: **Kiosks → Remote screen**.

#### Full tablet control (off unless you switch it on)

**Kiosks → Remote screen → Allow full tablet control** lets an admin use the whole tablet: Android's settings,
notifications, Quick Settings and every other app, and type into them. It is as good as standing at the
tablet with it unlocked, so switch it on only if you trust everyone who can sign in to the panel.

- The kiosk must be the tablet's **Home app** or fully locked (device owner), so that it can always come back.
  If it isn't, the panel says so.
- Hold the mouse button to press and hold, and turn the wheel to scroll. Typing needs Android 13 or newer and
  the panel opened over **https**. What you type is never saved.
- **Notifications** and **Quick Settings** can't open on a tablet whose own settings hide the status bar (some
  wall tablets have such a switch). The panel says so; use **Android Settings** instead. Showing the bar again
  brings them back, but then anyone at the tablet can reach for the shade too.
- Donors, the PIN pad, setup and the lock screen stay hidden, exactly as before.
- When you disconnect or the connection drops, the tablet keeps trying until the giving screen is back and
  locked. A press of **Exit kiosk** with the PIN at the tablet stops that.
- **Four things can put the tablet out of reach until someone goes to it:** turning off **Remote screen and
  shade lock** under Accessibility, **Force stop** on the kiosk app, choosing another Home app, and setting a
  screen lock. A wrong Wi-Fi network does the same.
- Some screens stay black in the picture, because Android protects them: setting a screen lock, for example.

## 4. Keep it running
- Keep the tablet **plugged in**. (The Kiosks page does not show its battery: many tablets report
  "not charging" at 100% while on power, so it was noise.)
- It relaunches after a reboot and self-heals after a crash.
- **To move it to another server or after revoking:** open Kiosk Settings (10 taps →
  PIN) → **App & tablet** → **Re-pair this kiosk**, and confirm.

### Getting out of kiosk mode

There are two ways out, and both keep working on a device-owner tablet:

1. **Paired kiosk** — 10 taps on the giving screen → **exit PIN** → **Exit kiosk**. This is the
   normal route and needs the PIN you set in **Kiosks**.
2. **Unpaired tablet** — the pairing screen is deliberately **never locked** and carries a plain
   **Exit and leave setup** button. Until a kiosk is paired there is no configuration, no donor
   flow and no exit PIN to check, so withholding an exit would protect nothing and would strand
   a tablet that was never paired (or one you have just revoked) with no way back short of ADB.

So **revoking from Kiosks is a complete remote undo**: the tablet drops to the pairing screen,
releases its lock, and can be handed back or re-paired from there.

Where **Exit kiosk** takes you:

- **The kiosk is not the Home app**, or the tablet is device owner: straight to the tablet's own
  launcher.
- **The kiosk is the Home app:** Android's Home app settings, with a reminder to choose another one.
  Android doesn't let an app hand Home over by itself, and until you choose, Home reopens the kiosk.

### Handing a tablet back

1. **Device-owner tablets only:** open Kiosk Settings (10 taps → PIN) → **Advanced** →
   **Remove full lock**, and confirm. No computer or factory reset is needed, but turning the full lock on again needs both.
   (`adb shell dpm remove-active-admin` does not work for this app: Android only allows it for test
   builds.)
2. **Exit kiosk**, and choose another Home app if Android asks.
3. Remove the kiosk in **Kiosks**, then uninstall the app.

**Set an exit PIN before you use device owner.** Without one nobody can reach **Remove full lock** or
**Exit kiosk**. If the server is still reachable, set a PIN in **Kiosks**, or remove the kiosk there, and
the tablet follows. If it isn't, only a factory reset gets the tablet back.
