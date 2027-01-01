<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Copyright (C) 2026 OpenMasjid-Solutions -->

# Changelog

## Unreleased
_Development builds after 0.14.0. This section is on the `dev` branch only and carries the full
detail of every change — it is distilled into a major-changes-only entry when 0.15.0 is released._

### Not built yet
- **New look for the admin panel: the same layout as OpenMasjidOS.** A bar along the top with OpenMasjidOS, Home and
  your apps, so you move between them in one click and in the same browser tab. Kiosk's own pages are down the left
  side, or along the bottom on a phone. Older OpenMasjidOS versions show Kiosk's own tab only.
  - Kiosks, Donations, Monthly and Appeals are now lists you can sort. Click a kiosk, donation or plan to open it at
    the side, with everything it had before.
  - Donations can be searched and filtered by type, status, kiosk and appeal.
  - **Kiosk settings** (shared by every appeal) moved from under the Appeals list to **Settings → Kiosk settings**.
    Nothing in it changed.
  - Settings forms have one save bar at the bottom that shows only when something changed, with **Undo changes**.
  - **New: Colorful and Plain.** Colorful, the default, gives Kiosk its own violet: the page heading, the buttons, the
    figures and the page you are on, with cards that stand off the page. Plain is the quiet look, in your
    dashboard's accent color. The panel uses whichever your dashboard uses.
  - **New: Kiosk can open inside the OpenMasjidOS dashboard**, under its top bar. Only on the masjid's network;
    otherwise Kiosk opens as it always has. Going to another page and back is instant and leaves Kiosk as it was. While
    it is out of sight it asks for nothing, and a tablet's screen you left open pauses. The dashboard asks before
    something unsaved is lost. In there, What's new and Kiosk's own light/dark switch are not shown.
  - **Easier on a phone.** The bar says **Kiosk**, and under it is a row with Home and your apps to swipe through.
    Every page, side panel and window was checked at phone size: buttons, tabs and tick boxes are big enough for a
    finger, nothing is cut off, and **Filters** sits above the donations instead of over them. The tab you are on,
    at the bottom and in Settings, is known by its color alone. **Who hears about what** in Settings → Notifications is a list for each person instead of
    a table wider than the screen.
  - **New: Search in the top bar.** Press **/** or **Ctrl+K**. It finds Kiosk's pages, settings, kiosks, appeals and
    donations, and your other apps and OpenMasjidOS's pages.
  - **Fixed: the clock could show another time than the dashboard.** It now follows OpenMasjidOS's own clock
    settings. The dates on donations and receipts are still in your masjid's time zone.
  - The masjid's name in the top bar is the one set in OpenMasjidOS, and is left out when none is set there.
  - The panel follows your dashboard's light or dark theme. It no longer shows the wallpaper.
  - Nothing changed on the tablets, the phone app, payments, refunds or signing in.

### 0.15.0-dev.5
**Update the tablets and volunteers' phones after installing this build.**

- **Fixed: an offline kiosk still said "Reader: connected".** That was the last thing the tablet said before it
  went quiet. Kiosks now shows "Reader: not connected" while a kiosk is offline, like the OpenMasjidOS topology
  page, and so does the WhatsApp `kiosks` command.
- **Improved: shorter alert descriptions in OpenMasjidOS**, in whole sentences.
- **New: use the appeals you already have in OpenMasjid Donations.** Off until you switch it on: Appeals →
  **Use appeals from OpenMasjid Donations** shows them first, and lets you copy the colors, images, kiosks and
  thank-you of an appeal you made here. Names, words, amounts and fees are then changed in OpenMasjid
  Donations and reach the kiosks within about a minute. The main appeal, kiosks, look, name-and-email rule and
  Stripe account stay in Kiosk. **Use Kiosk's own appeals** brings your own list back exactly as it was. Past
  donations and monthly plans don't change, and a tuition appeal made here stays. Needs an OpenMasjid
  Donations that shares its amounts.
  - The kiosks keep taking gifts if OpenMasjid Donations stops. They use the last list, and the page says since when.
  - An appeal that OpenMasjid Donations pays into another Stripe account, or one Kiosk can't check, stays off
    the kiosks until you choose its account here. If the two apps use different currencies the switch is
    refused, and nothing is ever converted. A test/live difference is shown in red.
  - If your main appeal is hidden there, the kiosks move to the next one and you are asked to choose.
- **New (kiosk): full tablet control.** Kiosks → Remote screen → **Allow full tablet control**, off unless you
  switch it on. From **View screen** an admin can then open Android's settings, notifications, Quick Settings and
  every other app, and type into them (Android 13 and newer, with the panel open over https). It works from
  outside the masjid too. Donors, the PIN pad and the lock screen stay hidden. The kiosk must be the tablet's
  Home app or fully locked. Every app opened is written in the kiosk's log; what is typed never is.
- **New (kiosk): press and hold, and scroll with the mouse wheel**, in View screen.
- **Fixed (kiosk): a click right after scrolling did nothing** in View screen. The list was still rolling, and
  took the click as "stop". A scroll or swipe now stops where you leave it, and a click waits until it has.
- **Fixed (kiosk): full tablet control went private on Android's Security & privacy page.** Opening Android
  Settings returns to the page last used there, and that one never says it is open. It is now shown, as "Another
  app". Donors, the PIN pad, setup and the lock screen stay hidden.
- **Fixed (kiosk): Notifications and Quick Settings did nothing on some wall tablets**, without a word. Those
  tablets have a setting that hides the status bar, and then the shade can't open at all. The panel now says so
  and points to Android Settings.
- **Improved (kiosk): the tablet keeps trying to get back to the giving screen** after someone was connected, even
  if the app stopped meanwhile. Its screen also stays on while someone is connected.
- **Changed: tuition is only taken on the Stripe account chosen in OpenMasjid Students.** If the card reader is
  on a different one, kiosks **stop taking tuition**, on appeals you already have too. Nothing is charged and the
  parent is asked to see the office. The Dashboard, Appeals and the appeal's own page say so in red with what to
  change, and you get one alert. Kiosks start again by themselves about a minute after it is put right.
  - It is also refused until OpenMasjid Students has answered once, and with Stripe keys typed into Kiosk by hand
    when Students has chosen an account, because those can't be compared.
  - If Students has chosen no account, or is too old to say, nothing changes.
- **Fixed: two tuition settings that did nothing are gone.** A tuition appeal offered its own Stripe account
  and "Require the payer to cover the card fee". Tuition has always used the card reader's account, and
  OpenMasjid Students decides who pays the fee. The appeal now says both instead.
- **Fixed: Settings → Payments said "Not connected to OpenMasjidOS" when it was connected.** It now says
  whether OpenMasjidOS hasn't given Kiosk a Stripe account, or didn't answer, with **Check again**. Typing
  keys in by hand is still there, behind **Enter keys manually**.
- **New: see how tuition stands with OpenMasjid Students** on the tuition appeal and in Settings: ready
  (with the school's name and currency), switched off, not installed, or unreachable. Students is told
  whether a tuition appeal is showing on a kiosk.
- **New: receipts carry your OpenMasjidOS logo** when you haven't uploaded one here. It needs remote access
  to be on, because an email can't load a picture from your network. Without it, the masjid's name shows.
- **New: links back to OpenMasjidOS.** The account menu and the sign-in card link to its dashboard, and
  "OpenMasjidOS → Settings → …" in a hint now opens that page.
- **New (kiosk): Open and pair.** On the setup page, opened on the tablet, **Open and pair** opens the app with
  the server's address filled in. The tablet shows the address for you to confirm, and you still type the
  6-digit code. A tablet that is already paired ignores it. Not in the volunteers' phone app.
- **Fixed (kiosk): Cancel could be pressed after the card was read.** The donor saw "no charge" while the
  payment went through, and could pay twice. Once the card is read, cancelling and starting again wait for
  the answer.
- **Fixed (kiosk): Monthly stayed chosen** for the next person when someone picked it and walked away. It goes
  back to one-time after 45 seconds.
- **Fixed (kiosk): a tablet you removed told donors to try again, for ever.** It now asks them to tell a
  volunteer, and Kiosk Settings says it needs pairing again. It never unpairs itself.
- **Fixed (kiosk): a slow OpenMasjid Students made a fee lookup fail.** The tablet waits up to a minute.
- **Changed (security, tablets and phones): the app refuses to be sent to another address.** A redirect away
  from your server is not followed, so the tablet's key can't reach anyone else.
- **Fixed: one tuition payment that OpenMasjid Students refused held up all the ones after it.** The others
  now go through.
- **Fixed: when Stripe had a fault during a refund, Kiosk said nothing was refunded.** It couldn't know that.
  It now says it isn't sure, and that trying again can't refund twice.
- **Fixed: an empty PIN box removed the kiosk PIN without asking.** It now asks first.
- **Fixed: volunteers' phones counted as offline kiosks** on the Dashboard and in the WhatsApp answer.
- **Fixed: removing a kiosk could put its appeals on every kiosk.** You are told which ones before you remove it.
- **Fixed: Settings said "Saved" when the masjid's details had not loaded**, and a damaged appeal link broke
  the panel.
- **Changed: an appeal's Cover image box is gone.** No screen ever showed it.
- **Changed: the tablet and phone apps say Kiosks**, as the panel does.
- **New: your kiosks on the OpenMasjidOS topology page.** An OpenMasjidOS that has the page can show each kiosk
  and its card reader: online or not, the room, the app version, and the reader's battery. It gets nothing about
  donations or donors, no PIN and no pairing code, and the address it asks can't be reached from the internet.
- **New: giving at the kiosks on the OpenMasjidOS dashboard.** Its "Money coming in" chart can show what the kiosks
  took by hour or day, today and this month, after refunds. Only totals are sent: no donor, no single donation
  and no tuition.
- **New: a room for each kiosk.** Kiosks → press the kiosk's name → **Room (optional)**. It shows on the kiosk's
  card and on the topology page. Donors never see it.
- **Fixed: a gift could go to the main appeal instead of the one the donor chose**, if that appeal was hidden or
  removed while they were giving. The tablet and the phone now keep the chosen appeal until the gift ends, and
  the server refuses a gift for an appeal it doesn't know. Nothing is charged then.
- **New: links from OpenMasjidOS and the other apps open the right page here**: a section, a part of Settings, one
  appeal or one kiosk. A link only shows you the place. It never makes a kiosk flash or creates a pairing code:
  you still press the button.
- **New: the plain background.** When OpenMasjidOS has no wallpaper, the panel is one flat color too, in light and dark.
- **New: your masjid's details come from OpenMasjidOS.** Name, email, phone and website left blank here are filled
  from its Masjid profile and marked **From OpenMasjidOS**; **Change** types your own, and yours always wins.
  A brand-new install also starts with its time zone and currency. On an install already in use, the currency,
  time zone and card reader's location never change by themselves. It needs an OpenMasjidOS that has the profile.

### 0.15.0-dev.4
**Update the tablets and volunteers' phones after installing this build.**

- **Changed: a simpler admin panel, with the same names as the other OpenMasjid apps.**
  - Five sections with their names always showing: **Dashboard, Kiosks, Appeals, Donations, Settings**.
    Devices is now Kiosks and Campaigns is now Appeals. Recurring is inside Donations, under **Monthly**. Old
    bookmarks still work, and so does `{campaign}` in a receipt you have written.
  - The Dashboard opens on your figures and the latest donations once a kiosk is paired. The setup card is
    there only until then. An amber notice shows while payments are in test mode or a kiosk is offline.
  - The clock at the top shows the time and the short date, as in the other apps. Hijri dates stay everywhere else.
  - On tablets and phones the top bar scrolls away with the page instead of covering it, and the menu at the
    bottom no longer lets the page show through.
  - A figure on the Dashboard could be missing on a phone, leaving a gap. The figures no longer fade in.
  - The tablet apps and some messages still say Devices for Kiosks.
- **New: see and control a kiosk's screen from the panel.** Kiosks → **View screen** shows the tablet and
  lets you tap, swipe and open its settings, with nobody standing at it, at the masjid or from outside
  through OpenMasjidOS. It needs Android 11 and one permission, turned on once at the tablet: Kiosk
  Settings → Permissions → **Remote screen and shade lock**. It stays on after a restart.
  - The screen is hidden from you while anyone is giving, paying or looking up fees, and on the PIN pad.
    Your taps can't start a donation.
  - The tablet shows **Admin viewing screen** while you are connected, and each connection is in its log.
  - It disconnects after 5 minutes without a press, then the giving screen comes back and locks. Exit,
    Re-pair and Remove full lock still need someone at the tablet.
  - It is on from the start. To switch it off for every kiosk: Kiosks → **Remote screen**.
- **New: update a tablet from the panel.** When a tablet has an older app, its card on Kiosks has **Update
  tablet**. The tablet waits until nobody is using it, and the card says how far it has got. It works for
  a tablet that already runs this version; update to this one at the tablet, once.
  - A fully locked tablet (device owner) installs by itself and comes back in a minute or two. Its own
    **Update app** button does the same now, with no Android prompt.
  - On any other tablet Android asks "Update?", and someone has to tap it: there, or from the panel with
    **Open Remote screen**. If nobody does within five minutes, the giving screen comes back.
- **New: a warning when Google Play Protect is on.** It can block app updates and warn about the remote
  screen's permission. The Permissions tab on the tablet says so and has a button that opens it; the card on
  Kiosks says so too. Tablets without the Play Store show nothing. Some tablets won't say whether it is on.
- **Changed (kiosk): the "Admin viewing screen" notice is smaller and in a corner**, and steps aside for
  Android's own prompts, which ignore a tap while anything covers them.
- **Changed (security): donors' screens and the PIN pad are left out of every screenshot** on the tablet.
- **Fixed (kiosk): the amount pad stayed open** when someone walked away from it. It closes after 45 seconds.
- **New: Kiosk Settings, a simpler screen on the tablet.** Server, reader and power are always in view at the
  top, with **Return to kiosk** and **Exit kiosk** beside them. Four tabs replace the long page: Card
  reader, Permissions, App & tablet, Advanced. Permissions puts what is missing first, with one button to
  fix the next one, and folds the optional extras away. "Finish setting up" uses the same list. Re-pairing
  now asks twice, and looking for a Bluetooth reader works while another reader is connected.
- **Changed (security): a kiosk with no exit PIN keeps its settings shut.** Ten taps used to open them for
  anybody, with Android settings, Re-pair and Remove full lock inside. Without a PIN they now show how to
  set one (Kiosks → Kiosk exit PIN), and open within seconds of it being set. **Set a PIN before you mount
  a tablet**: without one you can't reach its settings either.
- **Fixed (money): a donor could be told "that didn't complete" after their card was charged.** When the
  server's answer is lost, the tablet and the phone app keep the payment, tell the donor not to pay again,
  and finish it by themselves once the server answers.
- **Fixed (money): trying a refund again could refund twice**, or miss that the first one had worked. The
  server asks Stripe what already happened first, and records refunds made in the Stripe dashboard.
- **Fixed (money): a monthly gift could turn into a single payment without saying so.** If monthly can't be
  set up, the donor is told and nothing is charged.
- **Fixed (phone app): Cancel only closed the screen.** It now stops the payment. Once the card has been
  read it is too late to cancel, and the payment is finished properly.
- **Fixed (kiosk): the typed-card form closed after 45 seconds, mid-typing.** It stays for two minutes after
  the last touch, and longer while the bank is checking the card.
- **Fixed (security): while OpenMasjidOS was down, anyone on the network could set the first admin password**
  on a server that had none. It now asks you to try again when OpenMasjidOS is back.
- **New alert: Tuition not recorded.** You are told when tuition was paid by card but OpenMasjid Students
  hasn't recorded it, so nobody is asked twice. On by default through OpenMasjidOS; people already on your
  list need it ticked in Settings → Notifications.
- **New alert: Kiosk offline.** You are told when a whole tablet stops checking in for about five
  minutes, and again when it is back. Kiosks that go quiet together share one message. OpenMasjidOS
  passes it on by default; people already on your list need it ticked in Settings → Notifications. If
  you switch tablets off at night it will tell you every night, so untick it there.
- **Fixed (money): a brief hiccup in OpenMasjidOS could stop donations for up to a minute.** A busy or
  restarting platform was remembered as "no Stripe account". The keys already in memory are used instead.
- **Fixed: "Update available" was shown for an older version.** The Kiosks page and the tablet now
  compare versions properly. A tablet on a newer development build is no longer offered the older stable one.
- **Fixed: updating a kiosk from its own screen gave up after 12 seconds**, too short for the download on
  ordinary Wi-Fi. It now takes as long as it needs, and stops only if nothing arrives for 30 seconds.
- **Fixed: looking for a Bluetooth reader stopped by itself within 45 seconds** on a kiosk with no
  remembered reader. It now runs until you stop it or leave maintenance.
- **Fixed (phone app): a removed phone blamed the internet.** It now says it was removed and how to pair
  again, as soon as it is opened. Being offline and trouble at the server have their own messages.
- **Appeal editor:** leaving with unsaved changes asks first, the appeal list refreshes when you come
  back to it, and the menu at the bottom no longer covers Save and Cancel.
- **Fixed: ticks on Settings → Notifications were ignored while another was saving.** They wait their turn.
- **Fixed (security): any device on the network could break the move from http to https** with a made-up
  header. Only a paired device or a signed-in admin is believed now, and browsers no longer remember the
  redirect for good.

### 0.15.0-dev.3
**Update the tablets and volunteers' phones after installing this build.**

- **Fixed (kiosk, money): a tap beside the exit-PIN keypad could start a real payment.** The PIN pad and
  maintenance were drawn over the giving screen, whose amount tiles stayed live underneath. Only one
  screen exists at a time now, and no payment can start behind either of them or in the half second after
  one closes. Opening the PIN pad cancels a gift still waiting for a card; a card already read is always
  finished. The PIN pad also closes itself after 60 seconds without a key press.
- **Setting up, updating and leaving a kiosk no longer fight Android.** Nothing is asked for at launch.
  Pairing opens a "Finish setting up" step that can be skipped, with one Android screen per tap. The
  kiosk no longer pulls itself back over Android's settings, a permission screen or an update.
  - Exit goes to the tablet's own launcher, or to Android's Home settings when the kiosk is the Home app.
  - New in maintenance: **Remove full lock** releases a device-owner tablet without a factory reset.
  - The card reader starts only once the kiosk is paired, and unpairing lets go of it.
  - Pairing says so when it is refused for too many tries.
- **New: require a name and email for larger gifts.** Campaigns → a campaign → Amounts, off by default.
  At or above the amount you set (before card fees), the kiosk and the phone app ask for a name and a
  valid email, and the server refuses the payment without them. Monthly gifts always need both, as
  before; tuition is not affected. An app that has not been updated does not know to ask, so its larger
  gifts are refused once this is on.
- **Fixed (phone app):** if nobody had picked a campaign, a gift went to the main campaign even when the
  screen showed another one. It now goes to the one on screen.
- **Fixed (kiosk): an error from a canceled gift could appear over the next donor's.** Canceling did not
  stop the request already sent, and its late failure replaced whatever was on screen. The same fix
  covers typed cards, the reader, tuition payments and the Student ID lookup.
- **CI:** both Android apps now have tests, and nothing publishes unless they pass. Stripe's reader SDK
  never starts in the kiosk's tests, which is what used to make two of them fail now and then.

### 0.15.0-dev.2
- **CI:** `.github/workflows/cla.yml` now documents the repository Actions policy the CLA check
  depends on. Since 2 December 2026 GitHub blocks `pull_request_target` on public repositories unless
  a policy allows it, and without one every PR's `cla` check ends in "Startup failure". The policy
  ("CLA Assistant: allow pull_request_target") allows only `pull_request_target` and `issue_comment`,
  for that file only. No change to the app itself: this build exists so the dev channel gets a new
  version instead of `0.15.0-dev.1` being rebuilt over itself.

## 0.14.0
**The admin panel now looks and works like part of your OpenMasjidOS dashboard, every date shows the
Hijri date in your masjid's own time zone, and this release carries a long list of security and money
fixes. Update your tablets after installing.**

- **The admin panel matches your OpenMasjidOS dashboard.** Opened from the dashboard it takes your
  theme, wallpaper, colour and writing direction from the first moment it appears. All five dashboard
  colours now read clearly in light and dark mode, the dashboard's typefaces are built in — with a
  proper Naskh face for Arabic — and when your dashboard is in Arabic or Urdu, the panel mirrors with
  it. Every window works with a keyboard and a screen reader, and errors are plain sentences.
  **Settings → Email receipts can now email you a sample** of the real branded receipt.

- **Hijri and Gregorian dates, in your masjid's time zone.** New under Settings → Payments → Masjid
  details: the masjid's time zone, a 12- or 24-hour clock, and a Hijri adjustment of up to three days
  for a masjid that follows a local sighting.
  - Fixed: every emailed receipt showed its date as a raw timestamp.
  - Fixed: dates, and "Today" on the Donations screen, followed the server's UTC clock, so an evening
    gift in America was dated the next day.

- **Money is written the way your currency writes it** — on the panel, in emails and on the tablets —
  and changing to a currency with a different number of decimals converts your suggested amounts.
  - **Fixed: Ugandan shillings were charged at a hundredth** of the amount shown. Your suggested
    amounts are converted once, so each still means what it did.
  - **Kuwaiti, Bahraini, Omani and Jordanian dinar amounts now end in 0**, which is all a card can be
    charged in. Covering the card fee in those currencies — always on for Zakat — could produce an
    amount the card refused.
  - **Fixed: a refund typed as "12,50" refunded 1250.** Amount boxes now read a decimal comma.

- **Security fixes.** A typed card donation is now captured by the server only after it checks it, as
  a reader payment always was, so a dropped connection can no longer leave a typed donation taken but
  unrecorded. Another site on the same server can no longer make changes in the admin panel with your
  session. A kiosk can only finish payments it started itself, turning a tablet off and on no longer
  resets the exit-PIN lockout, and the donations CSV is safe to open in Excel in every region.

- **Fixed: a WhatsApp number typed the usual way — 07700 900123 with UK picked — was saved with its 0
  kept**, as a number that does not exist, so it never received anything. It is saved correctly now,
  and numbers already saved that way are repaired on their own.

- **Also fixed:** the "Send branded receipts" switch now saves when you flip it; unticking the last
  kiosk on a campaign no longer shows it on every kiosk; a monthly plan edited in the Stripe dashboard
  can be stopped again, including from the donor's own cancel link; renaming the masjid reaches the
  tablets straight away; a tablet keeps trying to finish a payment for a few seconds after a dropped
  connection instead of giving up; and a campaign on a second Stripe account switches the card reader
  over properly.

- **Update your tablets.** Their maintenance screen will offer the new version. Unlike 0.13.0, this
  one changes the tablet app — payments, the card reader and the giving screen's colours.

## 0.13.0
**A security update — please install it. Kiosk now runs on the patched Node.js that Stripe has been
emailing masjids about, and you can now manage Kiosk from outside the masjid.**

- **Security: Kiosk now runs on Node.js 22.23.4.** That release, published on 21 October, fixes ten
  security problems, one of them serious. If Stripe emailed you about your Node.js version, this is
  the update it means. Kiosk's web server and a few of the libraries it relies on move to fixed
  versions as well. Nothing looks or works any differently.

- **Manage Kiosk from outside the masjid.** Pressing **Open** on the OpenMasjidOS remote dashboard
  used to ask for Kiosk's password — and then refuse it, because the password only works on the
  masjid's network. It now signs you straight in, and every section of the admin panel works from
  there. Needs OpenMasjidOS 0.51.2 or newer, with remote access turned on.
  - The password sign-in still answers only on the masjid's network, so it can never be guessed from
    the internet.
  - From outside, the Devices page no longer shows the dashboard's internet address as the one to
    type on a tablet at the masjid.

- **Nothing changes on your tablets.** Their maintenance screen will offer the new version, but the
  tablet app itself is the same as 0.12.0, so there is no hurry to install it there.

## 0.12.0
**Two big things: you can now choose exactly who hears about what, and there is a second app for
taking donations on a phone at events. Also a serious refund fix — please read that one.
Update your tablets after installing.**

- **Fixed: refunding part of a donation gave back a hundredth of what you typed.** On a $100
  donation, choosing "Refund only part of it" and typing `50` refunded **50 cents**, not $50 — and
  the box underneath told you to type `10000` instead. The confirmation line did show the real
  figure, so a careful admin would have caught it, but nothing else would: Stripe accepted the tiny
  refund and the totals were right about the wrong number. **Full refunds were never affected, and
  neither were donations themselves.** Currencies with three decimal places (Kuwaiti, Bahraini and
  Omani) were out by a thousand, the same way.
  - Also fixed: a refund could stop working once a donation was a week old, but only for an appeal
    pointed at its own Stripe account. Someone asking for their money back a month later is
    completely ordinary, and now it works.
  - Refunds are now recorded in the audit trail. Every other admin action that reaches outside the
    app already was; giving money back — the only one that moves money *out* — was not.

- **Decide exactly who gets told what.** Settings → Notifications is now one table: add the people
  who should hear from your kiosks, and tick what each of them gets. Add as many as you need.
  - An **email address**, a **WhatsApp number**, or a **WhatsApp group** — one message to a group
    reaches everyone in it, which is both faster and far safer for your number than messaging people
    one at a time.
  - **Your existing settings carry over exactly.** Every address you had saved becomes a recipient
    subscribed to precisely the alerts it was already on, and an address you had used for three
    alerts becomes one row with those three ticked. Nothing to do after updating.
  - Adding someone grants them **no access to the app** — they only receive what you tick.
  - Phone numbers are entered properly: pick the country, type the number, and it formats itself as
    you go.
  - **You choose, per group, whether donor names are included.** Two alerts name a person. Off — the
    default for a new group — they still say the amount, the kiosk and the fund, just not who. That
    matters because everyone in a WhatsApp group can see every other member's phone number.
  - **You set the WhatsApp limits**, per hour and per day, with a wait between repeats. Sensible
    defaults are in place. There is a ceiling on purpose: WhatsApp goes through the masjid's own
    number, a ban attaches to that number, and it cannot be undone. Email and OpenMasjidOS alerts
    are never limited.
  - You can see **what happened to each recipient's last WhatsApp** — sent, queued, or refused with
    the reason in plain words. Until now a refused message and a lost one looked identical.

- **Notifications say which appeal a donation was for.** If you run several — a roof appeal, Zakat,
  a winter fund — "$20 donation received at the foyer kiosk" left you guessing, and one kiosk can
  show several as tabs. Now: *"$20 donation received at Foyer kiosk · Roof Appeal."* The messages
  that report a problem name it too, which matters when one appeal pays into its own Stripe account
  and can break while the rest are fine.

- **A new app: OpenMasjid Mobile Donations.** For a volunteer's own phone at a fundraising event — a
  dinner, a bazaar, a collection round. Download it from your own setup page at **/new**, the same
  way as the kiosk app; there is no app store involved.
  - It does **not** lock the phone down. No launcher takeover, no PIN, no kiosk mode — Home, Back and
    Recents all keep working, because it is somebody's own phone.
  - Pick the fund, tap a preset or type any amount, hand over the card reader, next person. It takes
    cards on a **Stripe Reader M2** over Bluetooth or USB.
  - With Remote access on, a volunteer can install and pair it **from anywhere** — they never need to
    be on the masjid's Wi-Fi.
  - Monthly giving stays on the kiosk: it needs a name and an email, and nobody fills in a form at a
    fundraising table.
  - See `docs/MOBILE_DONATIONS.md`.

- **Fixed: the card reader could stop connecting after you changed your Stripe account.** The reader
  would find itself, get as far as connecting, then fail over a "location" that no longer existed —
  with nothing on the tablet or in the admin panel explaining why, and no way to clear it from any
  screen. A card-reader location belongs to one Stripe account and one mode, and this app treated
  yours as permanent. **An affected kiosk now fixes itself.**

- **Ask your kiosks how they are doing, from WhatsApp.** Message the masjid's own number with
  `!kiosk` and pick from the menu: what has been given (today, this week, this month, all time, after
  refunds), whether the kiosks are working and what their card readers are doing, or the last few
  donations. Reply to its question by just typing the answer — no second command needed.
  - **Donor details are never sent.** No name, no email, no card — a WhatsApp thread keeps a copy
    forever on at least two phones. Amounts, times, kiosks and funds only.
  - **Nothing can be changed from WhatsApp**, and it is refused from the internet even on a server
    with Remote access turned on.

- **The kiosk tells you when a WhatsApp alert may not have arrived.** A masjid's WhatsApp connection
  can quietly sign itself out, and until recently everything carried on reporting messages as sent
  while nothing was delivered. Settings → Notifications now shows the period affected and why —
  "signed itself out", "needs linking again", "the gateway rejected its credentials" — since each
  needs a different response. Nothing is resent: these alerts describe a moment that has passed, and
  a card-reader warning arriving a day late would send someone to check working hardware. Needs
  OpenMasjidOS 0.51.1-dev.13. **Email alerts were never affected.**

- **Light mode is properly light.** Choosing the light theme used to lighten the panels but leave the
  background dark, so the page was half one thing and half the other. The whole page is light now,
  and each wallpaper has a light version that keeps its color — Ocean still blue, Forest still
  green. Text follows whatever is actually behind it, so your own background image still gets
  readable ink in either theme. Every combination was checked against the accessibility standard.

- **A school can ask the payer to cover the card fee** (needs OpenMasjid Students 0.51.0). **Off
  unless the school turns it on**, and off changes nothing. When on, the kiosk shows the parent an
  itemized total *before the reader is armed* — tuition, the fee, and what will actually be charged
  — plus a plain sentence saying the fee is not the madrasah's. **The school's ledger is still
  credited the tuition, never the total.**

- **Branded receipts now fall back to Stripe's own when your OpenMasjidOS is unreachable**, so a
  donor gets a receipt rather than none.

- **American spelling and dollar examples throughout.** Your own currency setting is unaffected — a
  masjid collecting in pounds, rupees or dirhams still sees its own symbol everywhere.

## 0.11.0
**Monthly giving works properly for the first time, and a donation can now be refunded from the
admin panel. Update your tablets after installing** — several of these fixes are in the tablet app.

- **Fixed: monthly donations took the money but never set up the standing order.** This affected
  **every** monthly gift, on every card and every reader. Saving a donor's card for the following
  month has to be requested at the moment the payment is set up, and we never asked — then looked
  for the saved card afterwards and of course never found one. Monthly now works end to end, on the
  reader and on typed cards. If a donor was told their monthly giving was set up before this
  release, it was not: they were charged once and nothing recurs.
- **Refund a donation from the Donations page.** Open any donation and press **Refund** — the whole
  gift or part of it, with a reason recorded in Stripe. The donor gets a branded refund note if they
  left an email, you get a **"A donation was refunded"** alert, and **every total is netted**, so
  today / this week / this month / all time show what the masjid actually kept. The donation stays
  in the log, struck through and badged, and the CSV gains Refunded, Net and Refund ID columns.
  Refunding a monthly payment does **not** cancel the plan — end it on the Recurring page.
- **Donors are emailed when their monthly giving starts, with their own link to stop it.** The
  message confirms the amount and the date of the next payment and carries a **"Stop my monthly
  donation"** button; it tells them to keep it, because that link appears nowhere else. One press
  ends it and you get an alert. A link for a donation that has already stopped says so. It works
  from anywhere via your OpenMasjidOS remote address — and without remote access turned on the email
  asks them to contact the masjid rather than printing a link they could not open.
- **The card reader now works for appeals that pay into a second Stripe account.** Previously only
  your main account could take a card on the reader and the rest quietly fell back to typing the
  card in — which also made monthly giving impossible on those appeals. The kiosk now moves the
  reader onto whichever account the appeal pays into, the moment someone donates to it. Your main
  appeal is unaffected and just as fast.
- **Fixed: a monthly donation could be missing from the Recurring page.** A plan could show as
  Monthly in Donations while Recurring said "No recurring plans yet" — nothing to pause or cancel,
  even though Stripe was still collecting. Every plan this app sets up is now remembered and always
  listed, including ones created before this release.
- **Fixed: "Open Android Settings" and the permission buttons did nothing on a locked kiosk.** The
  kiosk used Android's screen pinning, which blocks a pinned app from opening *any* other app and
  says nothing when it refuses — so Settings, the permission prompts and the self-updater all looked
  dead. Pinning is gone; hiding the navigation bar does the same job properly. Nothing to change on
  your tablets, and the "Screen pinning" item has left the setup checklist.
- **Updating the tablet app no longer needs a browser.** "Update app" downloads the new version over
  the kiosk's own secure connection and hands it to Android, without leaving the lockdown.
- **Fixed: payments could fail to start.** "Sorry, we couldn't start the payment" with a donor's card
  already out — often for monthly, now and then for one-offs. The tablet was giving up after eight
  seconds while the server was still talking to Stripe, and a stale connection after a quiet spell
  could lose a donation outright. Both fixed, and failures now record the real reason in
  **Devices → Logs**.
- **The campaign editor is a full page in its own browser tab.** The live kiosk preview and the
  settings both get real room, the address is shareable and survives a refresh, and several appeals
  can be open side by side.
- **An on-screen pointer to your card reader**, optional and set per tablet in **Devices → Reader
  side**: a pulsing contactless symbol with arrows on the edge where your reader is mounted — left,
  right, top or bottom — turning green when the payment goes through.
- **Card-reader firmware updates are shown on the giving screen**, with a progress percentage and a
  "leave it switched on" note. From the floor an updating reader used to look like a broken one, and
  unplugging it mid-update is the one thing that can leave it needing a repair.
- **Monthly donations are no longer set up as a "free trial."** They read as Active with a real next
  invoice date — here, in Stripe, and in the donor's own Stripe emails. Nothing about the money
  changes.
- **Campaign colors accept a typed hex code**, so a masjid can enter its exact brand color instead
  of hunting for it by eye.
- **Campaign tabs have an adjustable size** — Small / Medium / Large / Extra large in
  **Campaigns → Kiosk settings**. Medium is the original size, so nothing changes until you pick one.
- **Security: no other site can put this app in a frame.** The admin panel and the donor's cancel
  page can no longer be loaded invisibly inside someone else's page to trick a click out of you.
## 0.10.2
- **Nothing changes on your kiosks in this release.** No new donor-facing features, no admin
  changes, no tablet update needed. It is worth installing anyway for the build-safety fix below,
  but there is no hurry.
- **Fixed: a build without the app-signing key could have shipped an unusable app.** If the signing
  secrets were ever missing, the pipeline fell back to a test-signed Android app and published it
  anyway. Android refuses to install an update signed with a different key, so every tablet would
  have shown "App not installed", and the only way out would have been uninstalling the app on each
  one — losing its pairing and needing a physical re-pair. The build now refuses to publish anything
  but a properly signed app, and says exactly why if it can't.
- **New: a development channel, for testing before a release reaches masajid.** OpenMasjidOS now has
  an Update Channel toggle; leaving it on **stable** is what a masjid should do and is unchanged.
  Switching a test server to **dev** gets the newest development build, tablet app included, so a
  change can be tried on real hardware before anyone else sees it. Dev builds label their version
  with `-dev` so a test tablet can never be mistaken for a live one.
- The README now describes the whole product rather than the first week of it, and documents two
  known gaps found while writing it: branded receipt emails currently fall back to Stripe's own
  receipt, and the stored "allow manual card entry" setting does nothing (typed entry is always
  offered). Both are fixes for a future release.

## 0.10.1
- **Security: the admin panel could be reached from the internet by a remote kiosk's address.** If
  you had turned on Remote access in OpenMasjidOS *and* "Allow remote adoption" here, the rule that
  keeps the admin side of this app on your local network could be stepped around by writing part of
  the web address in a different but equivalent way. Your admin password still had to be entered, so
  nobody could see donations, donors or plans without it — but the sign-in page itself was reachable
  from outside, and it should never have been. It is now closed, and there is a test that keeps it
  closed. **If you use remote adoption, change your kiosk admin password.** If you have never turned
  it on, you were never affected.
- **New: an activity record for the things that reach outside the app.** Canceling, pausing or
  rescheduling someone's monthly donation, removing a kiosk, or changing the exit PIN are now written
  down with what happened and when. Stripe only ever records "canceled by this masjid", so if two
  people share the admin login there was previously no way to tell who stopped a donor's standing
  order.
- **Card reader and card form security tightened.** The typed-card screen can no longer be navigated
  away from to anything but Stripe, so a locked kiosk can't be turned into a web browser. Card
  authentication with your donor's bank still works exactly as before.
- Pairing a tablet is now protected against guessing from many devices at once, not just from one.
- Updated the web-serving library to close four published vulnerabilities, and cleared every other
  known advisory in both parts of the app. Nothing about how the kiosk looks or behaves changes.
- Housekeeping: a memory leak in the sign-in throttle, stricter browser security headers, and every
  build step pinned to an exact verified version so the app you install is the app we built.

## 0.10.0
- **New: a Recurring page for monthly donations.** Until now a monthly gift set up at a kiosk
  disappeared into Stripe and you had to go to the Stripe dashboard to see or change it. There's now
  a **Recurring** section in the panel listing every plan: the donor's name and email, the amount and
  how often, which campaign it came from, **how much that plan has raised in total**, when it started,
  the last and next charge, the card and last four digits, and the status in plain words — "Active",
  "Paused", "Payment failed", "Ended".
- **Open a plan to manage it.** Pause it (nothing is collected while paused, and nothing piles up to
  land on the donor when you resume), cancel it — at the end of the period the donor has paid for, or
  immediately behind a confirmation — or give it an end date, or tell it to stop after a set number of
  further payments.
- **Invoice history per plan**: every renewal with its date, amount, status, how many attempts Stripe
  made, and the reason a payment failed when it did, so you can tell a donor their card expired
  instead of guessing.
- Everything is read **live from Stripe** each time you open the page, so it can't show you a plan
  that was canceled elsewhere or a status that's out of date.
- Plans created before this release still appear, but can't say which campaign they belonged to, and
  their totals leave out the first payment taken on the reader (that one is in Donations). Both are
  marked on screen rather than quietly guessed at.

## 0.9.36
- **Fixed: a child's bills couldn't be paid when a sibling was in credit.** If one child was paid
  ahead and another owed, the school's household total nets the two out — so a family with $340 of
  credit on one child and $160 owed on another showed "$180 paid ahead", listed the $160 of unpaid
  bills, and offered no way to pay any of them. The kiosk now works from what the **bills** come to
  rather than that netted total: "Balance due $160" at the top, the bills tickable, and a "Pay $160"
  button. Any credit on the family is still shown, underneath, where it can't be mistaken for having
  nothing to pay.
- **A "Leave" button on the balance screen.** It used to be a small text link at the very bottom of
  the screen, and with nothing payable it was the only control there at all.
- **The balance screen now closes itself.** A family's names, bills and arrears can no longer sit on a
  wall-mounted tablet indefinitely: the screen returns to the Student ID prompt after three minutes
  regardless of whether anyone is touching it, on top of the existing 45-second inactivity reset.
- **The countdown ring tells the truth again.** Once you moved past the first screen it was drawing a
  stale, already-finished timer, so the one signal that the kiosk is about to reset was wrong.
- Paying part of what's owed is no longer mistaken for paying ahead when a sibling's credit nets the
  family to zero, and the Fees tab keeps the school's name in its heading after a timeout.
- **(Requires updating the tablet app.)**

## 0.9.35
- **"What's new" in the account menu.** The admin panel can now tell you what changed. Open the
  account menu at the top right and there's a **What's new** entry with the release notes, newest
  first, and the version you're running marked. It reads the notes that shipped inside this build,
  so it always describes the app in front of you — nothing is fetched from the internet.
- **A gold dot when there's something to read.** When OpenMasjidOS updates the kiosk app, the account
  button gets a small gold dot until you've opened the notes. It's per browser, and it never appears
  on a fresh install.

## 0.9.34
- **The tuition screen is now laid out child by child.** A family with three children used to get one
  condensed list where every row said "Tuition — Feb 2027" and nothing said who owed what. Each child
  now has their own section: their name, their own **balance due**, **credit** or **"Nothing due"**, and
  their own bills underneath.
- **Add money for one child.** Where a family has more than one child, "pay a different amount" is now
  a button per child — **"Add money for Maryam"** — so the money lands on that child's account. Paying
  ahead for one child while another still owes now works properly, and the smallest payment is still $1.
- **Nothing due no longer opens a keypad.** A parent who owes nothing was previously dropped straight
  onto a number pad, which reads as being asked for money. The kiosk now says what the account is first
  — the credit on it, or simply "Nothing due" — and offers to take a payment only if they want to.
- **Pay one thing off a bill.** A February bill is often $200 of tuition **plus** a $50 book fee, and a
  parent asking to pay just the book fee couldn't be served. With **OpenMasjid Students 0.43.0** the
  kiosk lists what a bill is made of and lets them tick the lines they want — and the school's ledger
  settles exactly those lines, not the oldest bill instead. Lines already paid are shown as done, and a
  bursary or discount is shown for information. "Full balance" is still the default, still one tap.
  On an older Students nothing changes: a bill stays one line with one tick.
- **(Requires updating the tablet app.)**

## 0.9.33
- **Fixed the "Unlock" button on the PIN pad**, which was splitting across two lines ("Unlo / ck")
  since the type got bigger in 0.9.30. Delete and Unlock now share the keypad's own width beside the
  "0" key, and neither label can ever break mid-word again.
- The **One-time / Monthly** and **Full balance / Choose what to pay** switches are held to one line
  for the same reason. Same wording as before.
- **(Requires updating the tablet app.)**

## 0.9.32
- **Keys react like a phone's.** Press a key on the kiosk keyboard and it lights up in your accent
  color and lifts a big copy of the letter **above your finger**, so you can see what you typed even
  though your hand is covering the key. Space, shift, backspace and Done highlight too (no bubble —
  they're wide enough to read around a finger).
- **Student ID stays in capitals.** The ID keypad is now locked to capitals, so the keys show `YUS1234`
  as you type it instead of lower-case letters that quietly changed on the way into the box.
- **(Requires updating the tablet app.)**

## 0.9.31
- **Parents can pay tuition ahead at the kiosk.** If a family wants to hand over a term — or the whole
  year — before it's billed, the kiosk now takes it. Where the balance screen used to be a dead end for
  a family with nothing outstanding, there's a keypad: **"Pay towards the next bill"**. OpenMasjid
  Students holds the money as that child's credit and takes it off their next invoice automatically.
  Needs **OpenMasjid Students 0.41.0** and a school that has advance payments switched on — otherwise
  the kiosk behaves exactly as before and says nothing is due.
- **The screen now says what the account actually is.** A zero balance used to look the same whether a
  family was square or had already paid ahead. The kiosk now shows **"Balance due $X"**, **"$X paid
  ahead — it comes off the next bill automatically"**, or **"Nothing due"**, and each child in the
  family is listed with their own figure.
- **Pay a different amount against a balance.** Alongside "Full balance" and "Choose what to pay",
  a parent can type any amount — part of what's owed, or more than it. Anything beyond the bill becomes
  credit rather than being lost.
- **No sub-$1 payments.** Every route to the reader — full balance, picked months, or a typed amount
  — is floored at the school's own minimum and never below a dollar, since a smaller charge costs
  more in card fees than it collects. The kiosk shows the minimum on the keypad, and the server enforces
  it independently of the tablet.
- **(Requires updating the tablet app.)**

## 0.9.30
- **Much bigger, easier-to-read writing everywhere.** Every screen — the giving screen, the number
  pad, details, tuition, the thank-you, the volunteer screens — steps up about a third in size and a
  weight bolder, so the kiosk reads from across the foyer instead of at arm's length. Buttons, the
  keyboard keys, the PIN pad and the tap-to-type boxes all grew to match, and any screen that runs
  out of room now scrolls instead of cutting a button off.
- **Text now contrasts with whatever colors you set.** The kiosk works out the text color from the
  campaign background it's actually painted on, rather than assuming, so headings and small print stay
  readable on a light, dark or strongly-colored campaign. Secondary lines (subtitles, hints, "Due …")
  are no longer a faint gray.
- **"Hold your card on the reader for at least 5 seconds"** now appears on the payment screen, in the
  accent color under the tap prompt. Lifting the card early is the most common reason a payment looks
  like it failed.
- **The keyboard only opens when you tap a box.** It used to open by itself on the details and tuition
  screens, which made people think a name, email or ID was required before they could carry on. Empty
  boxes now say "Tap here to type", and when name and email are optional the screen says you can just
  continue.
- **(Requires updating the tablet app.)** Server and admin panel are unchanged.

## 0.9.29
- **Paying for one child now lands on that child's bill.** With OpenMasjid Students billing per child
  (0.39.0), a family with more than one child could tick *Maryam's* month at the kiosk and have the
  money booked against a sibling's older bill instead — the amount charged and the family balance were
  always right, but the school's per-child ledger wasn't. The kiosk now tells Students exactly how much
  of the payment belongs to each child, and that split is kept safe until the payment is confirmed, so
  a retry after a dropped connection attributes it the same way. **Paying the full balance is
  unchanged** (Students still clears the oldest bills first). Admin panel + server only — no tablet
  update needed beyond 0.9.28.

## 0.9.28
- **Tuition: no more PIN — just the Student ID.** OpenMasjid Students **0.39.0** dropped student PINs,
  so the kiosk's tuition screen now asks for the child's **Student ID** (the `YUS1234` code on your
  statement) and nothing else. The kiosk then shows **"Is this your child?"** with the child's first
  name, and only once the parent taps **Yes** does the balance appear. That confirmation catches a
  mistyped ID — which a PIN never did — and takes one field off the keypad.
  **Requires OpenMasjid Students 0.39.0 or newer, and a tablet app update:** on 0.39.0 the old
  name + PIN lookup is rejected outright, so an un-updated kiosk's tuition tile can't fetch a balance.
- **Invoices say whose they are.** Students now bills **per child**, so when a family has more than one
  child at the school, each month in "Choose what to pay" is labeled with the child it belongs to.
- Paying, receipts and the Students ledger are **unchanged** — an in-flight payment, a retry from the
  outbox, and every other campaign type behave exactly as before.

## 0.9.27
- **Much stronger soft kiosk — no computer needed.** Without the (optional) device-owner setup, the
  kiosk now locks down far harder, all from the tablet:
  - **Screen pinning, held.** The app pins itself and re-asserts it on resume and focus-change, so
    the **notification shade and the Home/Recents buttons are blocked** (this closes the
    recents → app-info → Settings escape). With a screen lock + "ask before unpinning," getting out
    by hand needs your device PIN. Your **exit PIN** still opens maintenance and leaves normally.
  - **Back does nothing.** The system Back button can no longer navigate out of the giving flow.
  - **Shade lock (optional helper).** An opt-in accessibility helper closes the notification shade
    the instant it's pulled down while locked — a backstop for moments pinning isn't active.
  - **Update from inside the app — no browser.** "Update app" now downloads the new version over the
    kiosk's own secure connection and hands it to the system installer, so updating never breaks the
    lockdown by opening Chrome.
  - The maintenance screen walks you through the one-time setup (Set as Home app → Screen pinning +
    a screen lock → shade lock), and `docs/TABLET_SETUP.md` covers optional nav-bar hiding. No ADB,
    no cable, no PC. **(Requires updating the tablet app.)**

## 0.9.26
- **Tighter kiosk lockdown.** The hidden maintenance gesture now needs **10 rapid taps** (was 7) to
  reach the exit-PIN, so it's even harder to trigger by accident. On a **device-owner** tablet the
  status bar (notification shade) and navigation bar are removed entirely, and they're now re-hidden
  the moment Lock Task starts so they can't flash into view. **(Requires updating the tablet app.)**
  *For a truly un-leavable kiosk with no notification shade at all, provision the tablet as device
  owner — the one-time ADB step in `docs/TABLET_SETUP.md`. Without it, Android only lets us hide the
  bars (a swipe still briefly reveals them); with it, they're gone completely.*

## 0.9.25
- **Email receipts + admin alerts (new).** Donors who give their email can now get a **branded,
  Stripe-style receipt** — your logo, a thank-you you write, and the amount/date/card/fund — sent
  through your **OpenMasjidOS email provider** (set up once in OpenMasjidOS → Settings → Email).
  Turn it on in **Settings → Email receipts**, design it with a live preview, and send yourself a
  test. Until email is set up, Stripe's own receipt is used, so a donor is never left without one.
- **Admin alerts.** OpenMasjidOS can now warn you when the **card reader goes offline** or a
  **payment can't be started** (bad/expired Stripe keys, or Stripe down), delivered to your email
  or webhook per your OpenMasjidOS → Settings → Alerts choices. Admin-panel + server only — no
  tablet update needed.

## 0.9.24
- **Tuition payments (new).** A campaign can now be a **Tuition** appeal powered by **OpenMasjid
  Students**: on the kiosk a parent taps the tile, enters their child's **name + PIN**, sees the
  family's balance and open invoices, pays the **full balance or picks specific months** on the card
  reader, and gets a **"payment"** receipt (never counted as a donation). Set a campaign's type to
  Tuition in the admin. Requires OpenMasjid Students installed with tuition enabled, the kiosk on the
  same Stripe account the school uses, and a tablet app update.
- **Tuition, made robust.** A parent's typed name + PIN are cleared automatically if they walk away
  (nothing lingers for the next person), the amount shows immediately on the card screen, and the
  tuition tile recovers on its own after a brief hiccup reaching the school — never stuck "unavailable".

## 0.9.23
- **New app icon.** The OpenMasjid Kiosk brand mark (crescent + minaret + a contactless-tap symbol) now
  appears in the App Store, the OpenMasjidOS dashboard, and as the Android launcher icon (a white
  adaptive icon). Requires a tablet update for the launcher icon; the store/dashboard icon updates on
  its own.

## 0.9.22
- **Fixed the campaign live preview.** It now sits full-width at the top of the editor and reliably
  shows both the portrait and landscape giving screens (it was rendering broken before).
- **More readable giving screen** — larger text, and a darker, higher-contrast secondary text color on
  the bright background (kiosk + preview).
- **Bigger "Choose your own amount" button** — a bold, filled pill instead of a thin outline.
- **Better on-screen keyboard** — the number row is now a compact strip (not a second bank of letter
  keys), and double-tapping ⇧ toggles CAPS LOCK (tap ⇧ again to turn it off).
- Kiosk-side changes (giving screen, keyboard) need a tablet app update; the preview fix is admin-only.

## 0.9.21
- **Remote adoption — completed on the tablet.** A tablet at another site can now finish pairing over
  your OpenMasjidOS Cloudflare tunnel: it validates the real (public) certificate with standard system
  trust + hostname checking, so there's no certificate warning to accept and the cert can renew freely.
  Kiosks on your own network keep the existing self-signed trust-on-first-use pinning. The tablet picks
  the right mode automatically from the address you enter. **(Requires updating the tablet app.)**

## 0.9.20
- **Remote kiosk adoption (server + admin half).** A tablet at another site can be paired over your
  masjid's OpenMasjidOS **Cloudflare tunnel** — no VPN or port-forwarding. In **Devices → Add a kiosk**
  there's a new **Remote (another site)** tab: turn on Remote access in OpenMasjidOS and expose the
  kiosk, then flip **Allow remote adoption** (off by default) and it shows the tablet's public address +
  a pairing code.
- **Only the kiosk surface is exposed.** The server is now base-path aware; over the tunnel it serves
  only the setup page, the app download, and the device connection — the **admin panel stays on your own
  network** (admin/login/session routes are refused on internet requests). Turning remote access on does
  not change anything on your LAN.
- *The tablet app update in the next release completes remote pairing end-to-end (pairing over the real
  Cloudflare certificate).* Admin-panel changes here need no tablet update.

## 0.9.19
- **Clearer "Add a kiosk" screen.** It now shows the exact **server address** to type on the tablet
  (this admin page's own address) with a one-tap Copy button — and warns you if you're viewing it on
  localhost (which a tablet can't reach). The pairing code is now clearly labeled too, so it's obvious
  what goes in each field on the tablet. Admin-only; no tablet update needed.

## 0.9.18
- **Reimagined campaign designer.** The editor is now a roomy two-pane window: tabbed settings
  (Design · Amounts · Type & fees · Payments · Kiosks · Message) beside a **live, true-to-device
  preview of both the portrait and landscape giving screens**. The preview now mirrors the tablet
  exactly — real two-tone tiles, colors, per-orientation columns, and bright/dark scenes.
- **Per-kiosk campaign targeting, both ways.** Each campaign's new **Kiosks** tab sets exactly which
  kiosks show it (new campaigns go to **all kiosks** by default; turn that off to pick specific ones);
  the **Devices** page now lists which campaigns each kiosk is currently showing.
- Admin-panel only — no tablet app update is needed for this release.

## 0.9.17
- **Bigger, easier on-screen keyboard.** The kiosk keyboard now has taller, thumb-friendly keys and a
  **number row** across the top, so donors can type a name or email quickly. (Requires updating the
  tablet app.)

## 0.9.16
- **On-screen keyboard fixed for rotated kiosks.** When you rotate the screen, the donor name/email
  step now uses the kiosk's **own** on-screen keyboard, which rotates with the giving screen — the
  system keyboard used to appear sideways because it's a separate part of the tablet that doesn't
  rotate with the app. (Requires updating the tablet app.)

## 0.9.15
- **Screen rotation that actually works on any tablet.** The kiosk now **rotates its own UI** by the
  angle you choose, instead of asking the tablet to rotate — many tablets ignore that request, which is
  why the setting did nothing before. In **Admin → Devices**, “Rotate screen” now offers **0° / 90° /
  180° / 270°**; pick whichever makes the screen upright on your mount. (Requires updating the tablet
  app to this version.) The giving screen also re-flows to two columns when the rotated result is
  portrait.

## 0.9.14
- **Typed card entry is card-only now.** Entering a card by hand no longer shows the “Link” / bank-
  account (ACH) option — just the card number, expiry and CVC. (Requires updating the tablet app.)
- **More reliable web-set orientation.** The screen orientation you choose in Admin → Devices is now
  applied and re-asserted at the app level, so it takes hold and sticks. **Note:** orientation is a
  tablet-app feature — a kiosk must be updated to this version for the web control to move it.

## 0.9.13
- **Portrait-friendly kiosk.** The giving screen now adapts to a portrait tablet — the amount tiles
  re-flow into two tall columns and everything scales to fit (landscape still uses the wide layout).
- **Set the screen orientation from the web.** In **Admin → Devices**, each kiosk has an
  **Orientation** control (Auto / Landscape / Portrait / flipped 180°). The tablet is forced to that
  orientation regardless of its own auto-rotate, so a wall mount always sits upright.
- **Choose which kiosks show a campaign.** Each campaign can be set to show on **all kiosks** or only
  **specific** ones (Admin → Campaigns → “Show on which kiosks”). Your main campaign always shows
  everywhere.
- **Color themes.** The campaign editor now has one-tap **color presets** (a primary + accent that
  go well together). Picking one just fills the color fields — you can still fine-tune either.

## 0.9.12
- **Campaign type (Donation / Zakat / Tuition).** Every campaign now has a required **Type** that sets
  the card-fee rule (matching OpenMasjid Donations):
  - **Donation** — you can *offer* donors the option to cover the card fee (their choice on the tablet).
  - **Zakat** — the fee is *always* covered by the donor, so the full Zakat reaches the masjid; the
    kiosk tells the donor it's added because it's Zakat.
  - **Tuition** — you choose whether to *require* the payer to cover the fee.

## 0.9.11
- **Much bigger, bolder amounts.** The donation numbers now fill the tile — large and heavy — so
  they're easy to read across the room, and the **“Donate”** button band is taller with bigger text
  so it's the obvious thing to tap.
- **Color-coded, bigger tabs.** Each campaign tab is now tinted with that campaign's own color and
  is larger and bolder, so it's clear which appeals you can switch between.
- **No more cut-off descriptions.** Campaign titles and descriptions now have a character limit (with
  a live counter in the editor), and the giving screen fits a fuller description without clipping.

## 0.9.10
- **Two colors: a primary and an accent.** Each campaign now has a **Primary color** (a soft wash
  behind the giving screen) and an **Accent color** (the “Donate” band on each amount tile and the
  buttons) — like the reference design. Set both in Admin → Campaigns.
- **Bigger, bolder amounts + a touch of glass.** The amount numbers are now large and heavy black on
  clean white tiles with a subtle glass sheen, so they read at a glance from across the room.
- **Fireworks on a gift.** Turn on **“Celebrate donations with fireworks”** in Kiosk settings and a
  short, joyful fireworks animation plays on the thank-you screen — for every gift, or only for gifts
  at or above an amount you choose. (Respects the tablet’s reduced-motion setting.)
- **Campaign logo now shows.** The logo you set on a campaign now appears at the top of that
  campaign’s giving screen.
- **Bluetooth reader:** longer auto-discovery window so a slow/asleep reader is found more reliably on
  each reconnect attempt (on top of the v0.9.9 background health checks).

## 0.9.9
- **Bigger, bolder amount buttons.** The six giving amounts are now much larger and use a two-tone
  design — a big amount on the tile with a solid colored **“Donate”** band beneath — so they read
  instantly across a room.
- **Seamless “Enter card details”.** Tapping to type a card no longer flashes a “Sorry — that didn’t
  go through” message for a moment before the card form opens; it now goes straight to a calm
  “Opening card entry…” and then the card page.
- **More reliable card reader.** The kiosk now keeps the reader connected with regular background
  checks: if the reader ever drops silently (a cable knock, a Bluetooth blip, waking from sleep) the
  kiosk notices within seconds and reconnects on its own, and corrects its status display to match.

## 0.9.8
- **Zakat: require covering the card fee.** A new campaign switch, **“Require donors to cover card
  fees (only for Zakat)”** (Admin → Campaigns), always adds the card fee to a Zakat gift and tells the
  donor on the kiosk that the fee is added *because it’s Zakat*, so the full Zakat reaches the masjid.
- **A gentler option for large gifts.** In **Kiosk settings** you can set a **large-donation
  threshold** plus a note and an image (e.g. a Zelle/bank-transfer QR code). When someone chooses a
  gift at or above that amount, the kiosk first suggests the cheaper way to give — they can still tap
  **“Give by card”** and continue, knowing card fees are higher on large amounts.
- **Cleaner, flat giving screen.** Removed the glassy look — the amount buttons and the typed-card
  screen are now solid, flat and easy to read (GiveALittle-style), in both the bright and dark themes.

## 0.9.7
- **Fixed the typed-card screen.** The card form was overflowing off the top of the screen (only the
  Pay/Cancel buttons showed) and sat see-through over the giving screen — so a donor couldn’t actually
  enter a card. It’s now a clean, opaque, full-screen card page that scrolls if needed, with Stripe’s
  card fields clearly shown. This also fixes keyed payments failing because the card couldn’t be typed.
- **Countdown-to-menu during a donation.** Once a donation is started, the same small countdown ring
  appears in the corner and returns to the menu after inactivity (with a longer, patient window while
  the card form is open, so a slow typer is never cut off).
- Softer, cleaner glass on the amount buttons.

## 0.9.6
- **Nicer donation buttons.** The amount buttons now have a proper liquid-glass look — a soft
  rim-light edge and a gentle sheen instead of the flat, hard border.
- **Editable bottom tagline.** The small line at the bottom of the giving screen (previously always
  “OpenMasjid Solutions”) can now be changed — or hidden — in **Admin → Campaigns → Kiosk settings →
  Bottom tagline**.
- **Clearer “cover the fee” note.** When a donor is offered to cover the card fee, it now explains
  that this is the **Visa / Mastercard / Amex** card fee — not a platform fee — and that OpenMasjid
  Solutions is free, unlimited, forever.

## 0.9.5
- **Redesigned the giving screen to the full-screen layout you wanted.** The masjid name + tagline
  sit across the top, then a big, edge-to-edge grid of donation buttons (three across) — each with a
  large amount, a “Donate” label and an accent bar — a small “Choose your own amount”, and a subtle
  footer. The buttons have a touch of glass transparency. Replaces the cramped centered card.

## 0.9.4
- **Typed card entry rebuilt to actually work on a locked kiosk.** Keyed card payments now use
  Stripe’s own card form (Payment Element) inside the app — the same technology as OpenMasjidDonations
  — so the card’s security check happens *in the app* and never needs the external browser that a
  fully-locked (device-owner) tablet blocks. Enter the card, pay, done. (The card number goes straight
  into Stripe and is never seen by our app or server.)
- **Nicer giving screen.** A polished liquid-glass card with **six big, easy-to-read amount buttons**
  and a **small “Other amount”** — a blend of GiveALittle and the OpenMasjidDonations look.
- **“Cover the card fee” moved to the details step.** After you pick an amount, the option to cover
  card fees sits next to the name/email, and shows the **exact extra it adds** (e.g. “+$0.60”).
- Bigger campaign editor and click-through donation details from the previous update carry over.

## 0.9.3
- **Fix — typing a card now works on a locked-down kiosk.** Keyed card entry couldn’t complete on a
  device-owner (fully locked) tablet because the card’s security check (3-D Secure) needs to briefly
  open the browser, and lock-task mode was blocking it. The kiosk now allows that secure browser step
  (it has no address bar and returns automatically, so the kiosk stays locked), and keyed payments are
  card-only for a cleaner, more reliable form. Tap-to-pay was always fine.
- **Brighter, bolder giving screen.** The kiosk now shows big, full-screen, frosted-glass amount
  tiles (GiveALittle-style) on a vibrant, bright background, and the tablet is forced to **maximum
  brightness**. Each campaign’s **Appearance** (Bright / Dark / Auto) and the **Force maximum screen
  brightness** switch are configurable in the admin panel.
- **Bigger campaign editor.** The campaign editor is now a roomier, more spacious window.
- **Donation details.** Tap any donation in the Donations log to open a details window (amount, date
  & time, donor name & email, campaign, kiosk, payment id).

## 0.9.2
- **Manual (typed) card entry is now always available when paying.** Every card screen shows an
  **“Enter card details”** button — with or without a reader connected — so a donor can always pay
  even if the reader is being fussy. (It’s no longer hidden behind a setting; the old toggle is gone.)
  Note: your Stripe account must have **online card payments enabled** — being set up for the
  in-person reader isn’t enough. If keyed entry ever fails, the exact reason shows in Devices → Logs.
- **The hidden maintenance gesture (7 taps) works everywhere again.** Tap 7 times anywhere on the
  screen background — on any screen — to reach the PIN unlock. (Tapping amount buttons or the number
  pad won’t trigger it by accident.)
- **Removed the Cancel button from the main giving screen.** Cancel now only appears once a donation
  is under way (after you choose an amount).

## 0.9.1
- **Fix — the app failed to start after updating to 0.9.0 on an existing install** (“no such column:
  campaign_id”, container restart-looping). The new donations “campaign” columns were being indexed
  before they’d been added to an already-existing database. Fixed the upgrade to add the columns
  first; upgrading now migrates cleanly and your existing donations are preserved.

## 0.9.0
- **Multiple giving campaigns, shown as tabs.** The kiosk no longer starts on a “Tap to donate”
  screen — it opens straight on your **main campaign’s** giving screen (amounts, one-time/monthly).
  Add more appeals (e.g. Zakat, Building Fund) in the new **Campaigns** admin tab; each becomes its
  own tab across the top of the kiosk, with **its own color, background image, logo, amounts,
  monthly option, cover-fees option and thank-you message**. The first tab is your always-shown main
  campaign.
- **Auto-return to the main campaign.** When a donor opens another appeal and then walks away, the
  kiosk returns to the main campaign after 45 seconds of no touches — shown as a small, wordless
  countdown ring. Any touch resets it, and it never interrupts a donation in progress.
- **Per-campaign Stripe accounts.** A campaign can settle to a different Stripe account. Note: the
  physical card reader is tied to your primary account, so a campaign pointed at a *different* account
  is taken by **keyed (typed) card entry** rather than the reader — the admin panel says so clearly.
- **Cover the card fee (optional).** Turn this on for a campaign and donors can choose to add the
  estimated card fee so your masjid receives their full gift.
- **Manual card entry, improved.** When **no reader** is connected the kiosk now automatically takes
  cards by keyed entry; when a reader **is** connected, an admin toggle decides whether the “Enter
  card details” button appears on the card screen.
- **Bluetooth reader — connection hardened.** The app now fully stops scanning and binds to the
  freshest reader before connecting (the common cause of “Bluetooth unexpectedly disconnected during
  operation”), retries a transient drop with a clean re-scan, and logs the exact Stripe error **code**
  to Devices → Logs so a stubborn reader is finally diagnosable.
- Donations are now tagged by campaign in the log and CSV export.

## 0.8.2
- **Fix — “Exit kiosk” really leaves now, even when the kiosk is the tablet’s Home app.** On a
  locked-down (device-owner) tablet the kiosk *is* the launcher, so simply going Home came straight
  back to it. Exit kiosk now hands the Home role to the tablet’s **own** launcher, so it drops you out
  to the normal Android home screen. Re-opening the kiosk app makes it the launcher again.
- **New — “Open Android settings” in the maintenance screen.** After unlocking with the exit PIN you
  can jump straight to the tablet’s Android settings (Wi-Fi, launcher, etc.); the kiosk re-locks itself
  as soon as you come back.

## 0.8.1
- **Manual card entry: the real failure reason is now shown.** When a keyed payment can't even start,
  the exact Stripe reason is written to **Devices → Logs** (`payment_create_failed`) instead of a
  generic message. The most common cause is that **online card payments aren't switched on for your
  Stripe account** — being set up for the in-person reader (Terminal) is separate. Enable it in the
  Stripe Dashboard → **Settings → Payment methods → Cards**, then retry. (The keyed-payment setup was
  also aligned to Stripe's recommended configuration.)
- **Fix — “Exit kiosk” now actually leaves to the tablet’s normal launcher.** On a device-owner
  tablet it hands the Home role back to the device’s own launcher; otherwise it opens Android’s
  Home-app picker so you can switch. (Before, Home just reopened the kiosk.)

## 0.8.0
- **Donations log + totals + CSV export (new “Donations” tab).** See every donation your kiosks have
  taken — amount, kiosk, time, one-time vs monthly, donor (if given) and status — newest first, with
  running totals for **today / this week / this month / all time**, a **per-kiosk breakdown**, and a
  one-click **Export CSV**. The dashboard’s Donations tile now shows your real all-time total. (Only
  successful donations count toward totals; monthly *renewals* are charged by Stripe and shown in your
  Stripe dashboard, not here — these figures are what the kiosks collected directly.)
- The CSV is safe to open in Excel/Sheets: donor-supplied fields are escaped against spreadsheet
  formula injection, and the export (which contains donor details) requires an admin sign-in.

## 0.7.5
- **Fix — manual card entry now works** (it was showing “that didn’t go through”). Stripe’s card form
  wasn’t being set up in time; the tablet now initialises it up front (from the publishable key sent
  with your settings), so the form opens and takes the card. If a manual payment ever does fail, the
  exact reason is now written to **Devices → Logs** so it can be diagnosed.
- **Fix — updating the kiosk from the tablet now actually works.** Because the kiosk is the tablet’s
  Home app, it couldn’t reach the browser before. Now **7 taps → PIN → Update app** first **leaves
  kiosk mode**, then opens the new app in the browser to download and install; it relaunches into
  kiosk on the new version. The admin panel’s remote “Update” button (which couldn’t reliably work)
  is gone — the **Update available** note now shows these step-by-step tablet instructions instead.

## 0.7.4
- **Manual card entry (type the card, no reader needed).** Turn on **“Allow manual card entry”** in
  **Admin → Giving screen** and donors can pay by typing their card into Stripe’s secure form —
  either as a fallback beside the reader (an **“Enter card details”** option on the payment screen)
  or as the only way to pay when the kiosk has **no reader** at all. The card is entered into Stripe’s
  own form and tokenised on the device, so your server never sees the card number (same as the
  reader). Every payment is still verified with Stripe before it’s recorded. Manual entry is one-time
  only (monthly still needs the reader). *Note: keyed cards cost a little more and carry more fraud
  risk on an unattended kiosk, so it’s off by default.*
- **Reader setup: the “Test reader” option is gone**, and there’s clear guidance for running with **no
  reader** (use manual card entry). USB and Bluetooth readers are unchanged.

## 0.7.3
- **Bluetooth readers now stay connected on their own — just like USB.** Once you connect a
  Bluetooth M2 in the tablet's settings, the kiosk remembers it and **reconnects it automatically on
  boot and whenever it drops** (a Bluetooth blip, the reader sleeping, a reboot). No more re-pairing
  by hand each time.
- **Clearer help for the “Bluetooth unexpectedly disconnected” error.** This almost always has one of
  two simple causes, so the kiosk now says exactly what to do: (1) **don't** pair the reader in the
  tablet's own Bluetooth settings — if you did, tap **Forget** there — and connect it only from the
  app; (2) **charge the reader to at least 50%** (its first connection may install a required update).

## 0.7.2
- **Fix — the Giving-screen editor now actually reaches the tablets, and the Monthly option shows.**
  The kiosk was fetching your saved giving screen but then dropping the amounts, monthly setting,
  name/email choices and thank-you message before saving them locally — so edits never appeared and
  the One-time/Monthly toggle never showed. The tablet now stores and applies the whole giving
  screen, and pulls it fresh on every launch, so your changes show within seconds (and after an app
  update, right away).
- **Fix — pressing Home no longer lets someone leave or switch launcher.** The kiosk now asks to be
  the tablet’s default Home app (there’s also a **“Set as Home app”** button in the tablet’s
  settings), so Home returns straight to the giving screen with no chooser. On a **device-owner**
  tablet it’s fully locked — Home, recents and the notification shade are all disabled; you can’t
  even press Home.
- **Fix — a kiosk shows offline much faster.** Tablets now check in every ~10 seconds and are marked
  offline after ~35 seconds (about three missed check-ins), and the Devices page refreshes every ~10
  seconds — instead of taking a couple of minutes.

## 0.7.1
- **Fix — updating the app no longer says “App not installed”.** The app is now signed with a
  permanent key, so future updates install straight over the old app with nothing lost. (Until now
  each build was signed with a throwaway key, which Android refuses to update over.) **One-time step:**
  because the signing key has changed, *this* update needs the current app **uninstalled first**, then
  install v0.7.1 from the setup page and re-pair. Your donation history is safe — it lives on the
  server, not the tablet — so you won’t lose analytics. Every update after this one is seamless.
- **Fix — the kiosk can no longer be left by pressing Home or Recents.** It now works like a proper
  single-app kiosk: leaving instantly drops you back into the giving screen, and it reopens on boot.
  (It no longer uses Android’s escapable “screen pinning”.) For a *fully* locked tablet — with the
  notification shade blocked too — set the app as the default Home app and use the one-time
  device-owner setup in docs/TABLET_SETUP.md; the app tells you this in its settings.

## 0.7.0
- **Design your giving screen (new “Giving” tab).** Set the masjid name and headline, the six preset
  amounts, custom-amount on/off with a min & max, monthly on/off, whether to ask for a name/email
  (off / optional / required), and the thank-you message — with a **live preview** of the tablet as
  you type. Saving pushes the changes to every paired kiosk within a few seconds (no reinstall).
- **USB card readers connect on their own.** Plug a USB Stripe reader into the tablet and it pairs
  automatically on startup — no setup screen — and **reconnects itself the moment it drops** (a
  knocked cable, a power blip). Bluetooth readers are still set up by hand in the tablet’s settings.
- **A truly locked kiosk (on a device-owner tablet).** When the tablet is set up as *device owner*
  (one-time ADB step, see docs/TABLET_SETUP.md), the kiosk now blocks the **notification shade**, the
  navigation buttons and the Home escape, and re-opens itself if Home is pressed — it can only be
  left with the **exit PIN**. Screen-pinning (the non-device-owner fallback) can’t fully prevent
  those, and the app now says so clearly and points you to the device-owner setup.

## 0.6.0
- **Monthly donations!** The giving screen now has a **One-time / Monthly** toggle (when you enable
  monthly in the app). A monthly donor taps their amount, enters name + email (required), and taps
  their card once: that first month is charged on the reader, and an ongoing **monthly subscription**
  is set up from that same card — the next charge is a month later (never double-charged), and Stripe
  emails the receipts automatically. If a card can't be reused for recurring giving, the one-time gift
  still counts and the donor is told kindly. You can see active subscriptions in your Stripe dashboard.
- **The tablet now clearly confirms a donation.** After the card is read it shows a **"Processing…"**
  step, then a thank-you that names the **amount given** (and, for monthly, "set up") — so a
  successful tap is unmistakable. Payment success/failure is also logged more clearly (Devices → Logs).
- **Update a kiosk from the admin panel — for real this time.** When a kiosk is out of date, press
  **Update** on its card: the tablet opens the newest app in its own browser to download and install
  (the same way you first installed it). There's step-by-step help right on the card, and the same
  **Update app** button is in the tablet's 7-tap maintenance screen. (Android won't let an app update
  itself without a person tapping "Install", so this opens that install for them.)
- **Light-mode tablets are readable again.** The kiosk is a dark-by-design giving station, so it now
  always renders dark — a tablet set to a light system theme no longer shows unreadable settings.
- **Fix — the activity-log window no longer overlaps the cards behind it.** It now floats above a
  properly dimmed page (it was being trapped inside a panel).

## 0.5.5
- **Removed the "push update to the tablet" button.** Android doesn't allow an app to update itself
  without a person tapping "Install", and inside kiosk mode even that is blocked — so a remote,
  hands-off update isn't possible on an ordinary tablet (only on ones provisioned as *device owner*).
  Rather than a button that can't deliver, the Devices page and the kiosk's own settings now just
  show **"Update available"** with clear instructions: download the latest app from your setup page
  and reinstall it on the tablet. (Automatic updates for device-owner tablets can come later.)

## 0.5.4
- **Open kiosk settings with 7 quick taps.** Tap the giving screen 7 times fast (anywhere) to bring
  up the exit-PIN, then the maintenance/settings screen — reader setup, install app updates, kiosk
  stats (now including **uptime**), and leaving kiosk mode. (Was a hidden corner tap; now it's
  anywhere on the screen.)
- **Reader firmware visibility.** When a reader needs a firmware update to connect, that's now
  logged (Devices → Logs) and shown on-screen with progress. A first connect after the reader was
  used elsewhere often triggers this — it needs the reader **charged to ≥50%** and can take a few
  minutes; keep it powered and nearby.

## 0.5.3
- **The activity log is now a proper draggable window** — bigger, centered on screen, and you can
  drag it around by its title bar. Removed the (non-functional) green "full-screen" light; the red
  light closes it.

## 0.5.2
- **Push app updates to a kiosk from the admin panel.** When a kiosk is running an older version
  than the server, an **Update to vX.Y.Z** button appears on its card (Devices). Tapping it tells
  the kiosk to download the new app and start installing on its next check-in. The kiosk also shows
  an **Install update** button in its maintenance screen when a newer version is available.
  Note: Android only lets an app update itself silently on tablets provisioned as **device owner**;
  otherwise a volunteer taps "Install" once on the tablet (same limitation as remote reboot).

## 0.5.1
- **Fix — the Dashboard now shows the real number of paired kiosks** (it was always showing 0).
- **Fix — a kiosk's activity log now opens as its own window** (dimmed backdrop, macOS-style
  traffic-light close) instead of overlapping the cards behind it.
- **Reader troubleshooting.** When a reader won't connect, the exact reason is now written to the
  kiosk's log (Devices → Logs) — most often "Payments aren't set up yet" (choose a Stripe account
  and create a card-reader location in Settings → Payments first) or the reader's own error. Scan,
  connect and connection-token steps are all logged.

## 0.5.0
- **Take donations!** The kiosk now runs the full giving flow on the tablet: tap **Tap to donate**,
  pick one of six amounts (or **Other** on a big number pad), optionally add a name/email for a
  receipt, then tap/insert/swipe on the reader. A warm thank-you shows and it resets for the next
  giver. Amounts are validated on the server and every payment is verified with Stripe before it's
  recorded — the tablet's word is never trusted, and card data goes reader → Stripe only.
- The giving screen (amounts, custom min/max, name/email prompts, thank-you message) is read from
  the app's settings; a visual designer for it comes next.

## 0.4.5
- **Removed the "Restart" button.** Android doesn't let an app reboot the tablet unless the tablet
  is set up as a device owner, and the fallback (restarting just the app) was unreliable and looked
  like a crash. Rather than ship something that doesn't do what it says, it's gone. To restart a
  kiosk, power-cycle the tablet. (A proper device-owner-only reboot can return later if there's
  demand.)

## 0.4.4
- **Restart a kiosk remotely** (Admin → Devices → **Restart**): the tablet restarts on its next
  check-in — a full device reboot on tablets set up as device owner, or an app restart otherwise.
- **Removed the battery indicator** from the Devices page. Kiosk tablets are wall-powered, so the
  battery %/“not charging” line was just noise (and many tablets report “not charging” at 100%
  while plugged in). Reader status and app version remain.

## 0.4.3
- **Fix — the OpenMasjidOS theme AND wallpaper now reliably pass through.** The panel now always
  mirrors the dashboard's light/dark, accent and wallpaper on every open and refresh (it used to
  only sync when it *thought* it was running under the platform, and a light/dark toggle switched
  syncing off entirely — so a refresh fell back to defaults). A manual light/dark choice still
  holds for your current session. (Set an `https://` image URL in OpenMasjidOS → Settings.)
- The About/status now reports whether the app can see OpenMasjidOS, which makes "why isn't it
  inheriting?" easy to diagnose (it means the platform's address reached the app).

## 0.4.2
- **Fix — the OpenMasjidOS wallpaper now really inherits.** Choosing light/dark in the panel used
  to quietly switch off *all* appearance syncing, so after a refresh the panel fell back to the
  default background. Now the wallpaper and accent always follow OpenMasjidOS while the app is
  opened through it; only the light/dark choice stays as you set it. (Set an `https://` image URL
  in OpenMasjidOS → Settings.)

## 0.4.1
- **Fix — the OpenMasjidOS wallpaper now shows in the admin panel.** It now inherits the
  dashboard's custom wallpaper image exactly the way the other OpenMasjid apps do — the image URL
  you set in OpenMasjidOS is used directly (make sure it's an `https://` link). This also removes
  the internal image-proxy entirely, so the previous proxy's security hardening is no longer
  needed. (Named preset wallpapers + accent color already inherited.)
- **Fix — "Identify" (flash to locate a kiosk) now actually stands out.** Tapping *Identify* in
  Admin → Devices makes the tablet pulse a bold gold wash for several seconds — easy to spot on a
  wall. Kiosks also now check in every 15s (was 45s), so Identify, config changes and online
  status show up much faster. (Devices with animations turned off get a strong steady wash.)

## 0.4.0
- **Card reader (Stripe Reader M2).** Set up and manage the reader from the kiosk's PIN-protected
  maintenance screen: choose **Bluetooth**, **USB**, or the built-in **Test reader**, find it,
  connect it to your card-reader location, and it handles firmware updates automatically. The
  reader auto-reconnects if it briefly drops, and its status, serial and battery now show on the
  **Devices** page so you can spot a flat or unplugged reader remotely.
- The reader talks to Stripe with a short-lived **connection token** the server mints on demand —
  the tablet never holds your Stripe secret key, and card data goes reader → Stripe only.
- New guide: **docs/READER_SETUP.md** (charging, Bluetooth vs USB, permissions, troubleshooting).
- Reader polish: denying a Bluetooth/Location permission now explains how to fix it (instead of the
  Find button doing nothing); scanning can't collide with an in-progress connection; and leaving
  kiosk mode now always requires a verified exit PIN (it can't be bypassed in the brief window
  after you set a PIN but before it reaches the tablet).
- **Security hardening of the wallpaper proxy** (also fixes the same issue introduced in 0.3.2):
  the server only fetches images from your OpenMasjidOS or a public address — never loopback,
  private, or cloud-metadata addresses, even via redirects — caps and times out the download so a
  bad image host can't wedge it, and refuses SVG (so a wallpaper can never run code on the admin
  page).
- Taking donations with the reader arrives in the next update.

## 0.3.2
- **Fix — the OpenMasjidOS wallpaper now shows even when the image URL is "unusual".** The
  proxy that brings your OS wallpaper onto the kiosk's secure page used to require the image
  host to label the file as an image; many hosts (and uploaded files) serve images as a
  generic download type, so the wallpaper silently failed. It now identifies the image from
  its actual contents (and, if needed, the file extension), sends a browser-like request so
  picky hosts don't refuse it, resolves uploaded/relative image paths against your OS, and
  waits a little longer for large images.

## 0.3.1
- **Fix — pairing now works.** The tablet was reading responses at the top level but the
  server wraps them in a `{ data }` envelope, so pairing (and every kiosk call) failed with
  "something went wrong" even though the server had already created the device. The kiosk
  app now unwraps the envelope.
- **Fix — "Remove" hides a kiosk.** Revoked devices are excluded from the Devices list, so
  removing a kiosk makes it disappear (its token still dies, so the tablet returns to
  pairing on its next heartbeat).
- **HTTP → HTTPS.** Insecure browser visits are upgraded to HTTPS automatically (the app
  learns its HTTPS address from the platform proxy) so no one lands on a non-secure page.
  (The tablet already refuses anything but pinned HTTPS.)

## 0.3.0
- **Pair a tablet & manage your kiosks** (Admin → Devices): generate a single-use **6-digit
  pairing code** (no camera/QR) and type it into the kiosk app; then see each kiosk's live
  status (online, battery + a "not charging" warning, reader, app version), rename, identify
  (flash it), view its logs, and revoke it. Set the kiosk **exit PIN** here — staff type it
  to leave the giving screen; it's verified on the tablet even offline.
- **Android kiosk app:** pairs over **pinned HTTPS** with trust-on-first-use certificate
  pinning + a device token; runs as a Lock-Task launcher (device-owner) with a screen-
  pinning fallback and keep-awake; a hidden 5-tap corner gesture opens the PIN-protected
  maintenance screen (diagnostics, re-pair, exit); WorkManager + a foreground loop send
  heartbeats. (The card reader + the giving flow are the next updates.)
- Security: device tokens are HMAC-hashed at rest and revocable; pairing codes are single-
  use, 10-minute, and rate-limited; the exit PIN is a portable scrypt hash.

## 0.2.1
- **Fix: the OpenMasjidOS wallpaper now shows in the kiosk.** Custom wallpaper *images* are
  proxied through the app's own HTTPS origin (`/api/public/wallpaper`) — the platform serves
  them over plain HTTP, which a secure page otherwise blocks as mixed content; this also
  fixes on-image text readability (canvas luminance). Named preset wallpapers + the accent
  color already inherited. Note: the OS **"ambient" video** backdrop is a per-device local
  setting and is deliberately not shared over the Fabric, so it can't be inherited — pick a
  preset or a wallpaper image in OpenMasjidOS for the kiosk to match.

All notable changes to **OpenMasjid Kiosk**. The version here, `VERSION`, `manifest.yaml`,
the `server/`+`web/` `package.json`, and the git tag `vX.Y.Z` all move together — bump them
on every published build so OpenMasjidOS offers a normal **Update** (no reinstall).

## 0.2.0
- **Payments setup** (admin → Settings → Payments): pick your Stripe account from
  OpenMasjidOS via the Fabric (in-app account picker, no keys pasted), or enter keys
  manually when running standalone.
- **Stripe Terminal Location** management — create a location from your masjid address, or
  pick an existing one (readers must connect to a location).
- **Currency** selection, a **TEST MODE** badge whenever test keys are in use, and a
  **Test connection** button that mints a Terminal connection token to confirm Stripe +
  the reader path work end-to-end.
- Masjid name + address collected in-app (the platform injects no profile).
- Under the hood: Stripe Terminal server SDK (pinned API version), keys held in memory only
  (never sent to the tablet/browser, never persisted).

## 0.1.0
- Initial release. OpenMasjidOS app: one container (Fastify + SQLite + React admin),
  digest-pinned multi-arch image, AGPL-3.0.
- **OpenMasjidOS Fabric:** single sign-on with a local-password fallback, live
  theme/wallpaper inheritance (including custom wallpaper images), restore-resilience,
  best-effort notifications.
- **OpenMasjidOS-style admin shell:** bottom dock (Dashboard / Devices / Analytics /
  Settings), a profile menu (light-dark toggle, Settings, Sign out, version).
- **`/new` tablet setup page** serving the bundled Android APK; **6-digit** pairing model
  (no camera/QR).
- Android kiosk app shell (Kotlin + Compose), CI to GHCR + APK bundling.
