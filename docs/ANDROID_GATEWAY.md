# Connect an Android phone as the texting line (exact steps)

This uses the free, open-source app **SMS Gateway for Android**. Texts go out from the phone's own SIM, so cost is your phone plan. Use it for testing only: real member texts sent from a phone SIM look like unregistered business texting to carriers and tend to get filtered. Before real members, move to a registered Telnyx or Twilio number (OWNER_LATER.md, OWN-4).

You need: an Android phone (5.0 or newer) with a SIM that has unlimited texting, kept **plugged in** and on **Wi-Fi**. A spare phone is best: this phone's number becomes the service's number.

## On the phone

1. Open the phone's web browser and go to **github.com/capcom6/android-sms-gateway/releases**.
2. Under the newest release, open **Assets** and tap the file ending in **.apk** to download it.
3. Open the downloaded file. If Android asks, allow **Install unknown apps** for your browser, then tap **Install**.
4. Open **SMS Gateway**. When it asks for permission to send and view SMS messages, tap **Allow**.
5. On the **Home** tab, turn on the **Cloud server** switch.
6. Tap **Start Service**. Wait a few seconds. The **Cloud server** section now shows a **Username** and a **Password**. Write both down exactly.
7. Still on **Home**, turn on **Start on boot**.
8. Open the **Settings** tab → **Webhooks…** → **Signing Key**. Type a long random key using only letters and numbers (at least 24 characters, for example `k7Rq2mXv9TzP4wLs8NbY3cHd`). Write it down. If the app says a restart is needed, use its restart button.
9. In **Settings** → **System** → **Battery optimization**, turn battery optimization **off** for the app, so Android doesn't put it to sleep.

## In GitHub (github.com/aryebleich/smstrading → Settings → Secrets and variables → Actions → New repository secret)

| Name | Value |
|---|---|
| `SMS_PROVIDER` | `android` |
| `SMS_NUMBER` | the phone's own number with country code, e.g. `+18455551234` |
| `ANDROID_SMS_USERNAME` | the Username from step 6 |
| `ANDROID_SMS_PASSWORD` | the Password from step 6 |
| `ANDROID_SMS_SIGNING_KEY` | the Signing Key from step 8 |
| `ADMIN_PASSWORD` | a long password of your own (letters and numbers), used to sign in to /admin |

Then **Actions** → **Test and deploy** → **Run workflow**. The deploy tells the phone where to forward incoming texts. On the phone, **Settings** → **Webhooks…** → **Registered Webhooks** should now list three entries (incoming texts, delivered, failed).

## Turn sending on

Real texts stay off until you switch them on: open your site's **/admin**, sign in, and turn on **Sending**. (Until then, replies are recorded but not sent.)

## Test

From a different phone, text **HELP** to the Android phone's number. You should get the help reply within a few seconds.

If nothing comes back: check the phone is online and the app shows the service running; in the app, **Settings** → **Webhooks…** → **Webhook Queue** shows whether it reached the server and any error.
