# MERV for iPhone

A real app instead of the Safari page:

- **The whole MERV**, as your Core serves it (the same page, always the Core's version).
- **Voice mode**: tap the round button. MERV listens, answers out loud and listens again, and keeps going with the screen locked. He stops listening after a few seconds of silence, or when you say "thanks" or "that's all".
- **"Hey Siri, talk to MERV"**: opens the voice mode.
- **"Hey Siri, ask MERV"**: asks without opening the app, even from the lock screen.
- **Action Button**: Settings → Action Button → Shortcut → MERV → Talk to MERV.

It talks to MERV Core over Tailscale, so keep Tailscale on, on the iPhone.

## Install it, free, from a Windows PC

No Apple Developer account is needed. The catch: an app installed with a free Apple ID must be refreshed every 7 days. AltStore does that by itself over Wi-Fi.

1. **On the PC**, install **iTunes** and **iCloud** from apple.com, not from the Microsoft Store (AltStore needs Apple's versions).
2. Install **AltServer** from [altstore.io](https://altstore.io). It sits in the tray, next to the clock.
3. Plug the iPhone into the PC, unlock it, and tap **Trust**. In iTunes, tick **Sync with this iPhone over Wi-Fi** and click Apply (that is what lets the 7-day refresh happen without the cable).
4. Tray → AltServer → **Install AltStore** → your iPhone, and sign in with your Apple ID.
5. **On the iPhone**:
   - Settings → Privacy & Security → **Developer Mode** → on (it restarts).
   - Settings → General → **VPN & Device Management** → your Apple ID → **Trust**.
6. On the iPhone, open [the ios-latest release](https://github.com/felipeact/merv/releases/tag/ios-latest) in Safari and download **MERV.ipa**. Open **AltStore** → My Apps → **+** → pick MERV.ipa.
7. Open MERV. It asks for the Core's address and token: on the Core, run `merv-core info`. Easier: open the **iPhone app** link it prints, on the phone (or scan its code with the Camera), and both are filled in.

**Sideloadly** (sideloadly.io) works instead of AltStore: plug in, drop MERV.ipa on it, sign in, Start. It doesn't refresh by itself, so you redo it once a week.

## Updating

When a new MERV.ipa is published, download it and install it the same way; your settings stay. Most changes are on the Core, though, and the app shows them without updating.

## Building

GitHub builds it on a Mac (`.github/workflows/ios.yml`) whenever `ios/` changes. On a Mac: `brew install xcodegen && cd ios && xcodegen && open MERV.xcodeproj`.
