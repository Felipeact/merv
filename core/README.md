# MERV Core — MERV as an always-on server

MERV Core runs MERV on a small always-on machine, such as a mini PC beside your
router. That machine holds the one brain, the memory, the tasks and your
Claude sign-in. Everything else connects to it over your private Tailscale
network: the phone's Home Screen app, the screen-off "Hello Merv" Shortcut,
the desktop app on your PC (as a terminal, below) and, later, wearables.

```
            MERV Core (mini PC, always on)
                       │  Tailscale
     ┌─────────────────┼──────────────────┐
  Phone app      Hello Merv Shortcut    PC / wearables
```

## What you need

- A mini PC (an Intel N100/N150 class machine with 8–16 GB of RAM is plenty).
  The heavy thinking happens at Anthropic, and speech is handled on each device.
- Ubuntu Server 24.04 LTS or Debian 12 on it, connected by cable if you can.
- Your Claude subscription, and the Tailscale account your phone uses.

## Install

On the mini PC, signed in as your normal user:

```bash
curl -fsSL https://raw.githubusercontent.com/felipeact/merv/claude/charming-newton-3pj09v/core/install.sh -o merv-install.sh
bash merv-install.sh
```

It asks for your password (for `sudo`), prints a Tailscale sign-in link, and
opens Claude Code once for you to sign in to Claude. Then it prints the
addresses for the phone. Running it again is safe.

What it sets up:

| | |
|---|---|
| `/opt/merv/app` | MERV itself, built |
| `/opt/merv/node` | Node.js 22, checked against nodejs.org's checksums |
| `merv-core.service` | starts at boot with nobody signed in, restarts itself if it stops |
| `merv-core-update.timer` | updates MERV every night around 04:00 |
| `tailscale serve` | shares MERV on your tailnet only (never `funnel`) |
| `/etc/merv/core.env` | settings: actions on or off, model, phone Shortcuts |

## Day to day

```
merv-core info        addresses and token for the phone and the Shortcut
merv-core status      is it running?
merv-core logs        follow the log
merv-core update      update now
merv-core login       sign in to Claude again
merv-core actions on  let MERV run your phone Shortcuts (off by default)
merv-core lock-reset  forget the code, face and voice; MERV asks for them again
```

## Your PC as a terminal

The Windows app can stop being its own MERV and become a window onto the Core:
the same MERV, with the same memory, as on your phone. The microphone, the
voice, the camera and the lock stay on the PC; the thinking happens on the Core.

1. Tailscale must be running on the PC, signed in to the same account.
2. In the MERV tray menu, choose **Connect to MERV Core…**. The app looks for
   the Core on your tailnet and asks before connecting. If it can't find it,
   copy the App address from `merv-core info`, then choose it again: the app
   offers the address on your clipboard.
3. MERV restarts as a terminal. **Phone access** on the PC turns off (the phone
   uses the Core now). Set up the lock again (code, face, voice): it is kept on
   the Core for its terminals, and the phone stays outside it, as before.

**Bringing your memory across.** When you connect, tick *Copy this computer's
memory, tasks and schedule to the Core*, or later choose **Copy this computer's
memory to the Core…** in the tray. The Core only adds what it doesn't have
(nothing there is removed, and a copy of how it was goes to
`~/.merv/backups/`); nothing on the PC changes. MERV must be unlocked for it.
The lock and the phone's token are not copied: each machine has its own.

If the Core can't be reached, the window says so and MERV comes back by himself
when it answers. **Stop using MERV Core…** in the tray makes the PC its own MERV
again. As a terminal, actions run on the mini PC, not the PC, and the app's own
updates are offered as before: say yes, or use the tray.

## Security

- Nothing listens on the public internet. The interface and the brain are on
  127.0.0.1; `tailscale serve` makes them reachable only by devices signed in
  to your own Tailscale account.
- The screen-off Shortcut needs its token (`merv-core info`).
- MERV only answers until you run `merv-core actions on`. Then he can also act:
  run your phone Shortcuts, and use the shell and files on the mini PC.
