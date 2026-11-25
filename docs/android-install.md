# Install Momentum on Android

## Install on your phone

1. Connect the phone to the same trusted network as Unraid. Get the private
   HTTPS address and the verified public CA certificate from the Momentum
   operator. The Unraid runbook's **Private HTTPS and Android installation**
   section describes how to export and check the certificate fingerprint.
2. If Android Chrome shows a certificate error, close the warning and confirm
   the address and fingerprint with the operator. For the local CA, use Android
   Settings and search for **Install a CA certificate**. Install the verified
   public certificate and reopen the HTTPS address in Chrome.
3. On Hideout, expand **Quick actions** and choose **Install on Android**. Tap
   **Install app** if the setup page offers it. You can also choose Chrome's
   three-dot menu, then **Install and create shortcut** or **Add to Home
   screen**, then **Install**. Chrome's wording varies by device and version.
   [Android Chrome help](https://support.google.com/chrome/answer/9658361?co=GENIE.Platform%3DAndroid&hl=en-G)
4. Open **Momentum** from the app drawer while connected. The web app opens in
   its own window. After the launcher update, it opens Hideout. Long-press the
   app icon to find **Capture** and **Offline work** where the launcher supports
   shortcuts.

## Share and work offline

If Chrome disables **Install**, confirm the exact HTTPS address and check the
connection status in Chrome. Reopen the page in a regular Chrome tab and wait
for the setup page to report that the offline pages are ready. If **Install**
is still disabled, record the Chrome version and the setup status for the
operator before trying again.

Use Android **Share** in another app and choose **Momentum**. Check the draft
and tap **Save to Library** when ready. If Momentum is missing from the chooser,
open the installed app once while connected and check that it appears in the
app drawer. Use Chrome's **Install** option if you previously made a web link
shortcut. Chrome may require its installation service and Google Play access.

While connected, use **Pin for offline** on a project or quest you want to read
later. An offline launcher start opens **Offline work** once the phone has
prepared the offline pages. Choose **Capture** there to save a draft offline.
When you reconnect, open Momentum and wait for **Saved to Library**. A draft
that still says **Queued on this device** is stored on the phone. Keep that
Chrome profile and site data until the desktop Library shows the saved item.
If offline setup is unavailable, reopen the app on the trusted network and
follow the status and retry instructions.

## Verify an Android release

- Use a disposable HTTPS workspace and synthetic records. Record the app
  commit, Android and Chrome versions, manifest ID, and controlling service
  worker version. Use the same origin, browser profile, and installed app
  for the upgrade check.
- Verify a fresh install, standalone launcher start, URL and plain-text
  shares, a cold offline launch, both pins, a queued capture, and a single
  Library record per confirmed capture after reconnecting.
- Start the upgrade rehearsal with the Capture-first build. Queue a capture
  offline and keep one project and quest pinned. Apply the compatibility
  build, then the Hideout-launch build. Allow Chrome to update its installed
  metadata normally. Check the same launcher entry, pins, and queued draft.
  Verify offline launch also works with the compatibility build after rollback.
- Keep the private HTTPS address and its CA across app releases. Verify the
  compatibility revision before switching the manifest start URL. Keep it
  available for rollback while Chrome updates the installed launcher.
