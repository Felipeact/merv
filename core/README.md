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

## Managing other computers (no MERV on them)

MERV Core can manage computers that don't run MERV, through services they already have: **SSH** for a terminal (Linux, macOS, and Windows with its built-in OpenSSH Server), and **RDP** or **VNC** for the screen (Windows Remote Desktop, xrdp, macOS Screen Sharing, any VNC server). Ask MERV:

- "List every computer on my network" / "find my Windows computers": devices on the Core's LAN and VPN ranges, Tailscale, and the enrolled computers, in one list. Each one is marked **seen**, **service found**, **enrolled**, **verified** or **MERV app open**. Being on the network never means MERV can control it.
- "How busy is the server?": CPU, memory, disk and uptime.
- "Restart the print spooler on the office PC" (with `merv-core actions on`): runs a command over SSH and reads the output.
- "Connect to the server" / "disconnect": an SSH session that later commands reuse. It closes itself after 15 minutes idle.
- "Send me a screenshot of the office PC" / "show me what the office PC is doing": its screen over RDP or VNC. The live view is a real remote-desktop stream in a window on your screen, not refreshed pictures. With `merv-core actions on` you can use it with your own mouse and keyboard, and MERV can click and type in it ("open Notepad on the office PC and write…"). He looks at the screen before each step.

The dashboard's **Network & Devices** page shows the same list:
- what each device is and how it was found;
- which services answer;
- what MERV can and cannot do with it.

From there you can check a device, read its metrics, open an SSH session or its remote desktop (watch only unless actions are on), and disconnect. The page also shows the open sessions and the audit log. It cannot enroll anything; for a device that isn't enrolled, it shows the `merv-core enroll` command to run on the Core.

**Only computers you enroll**, on the Core, can be reached:

```bash
merv-core ssh-key                       # MERV Core's own key, and how to authorize it
merv-core enroll office-pc 192.168.1.25 --platform windows --ssh admin
merv-core computers test office-pc      # MERV signs in once to check
```

`enroll` reads the computer's SSH host key and shows its fingerprint so you can compare it with the real one, then pins it. If the key later changes (a reinstall, or something pretending to be that computer), MERV refuses to connect until you enroll it again. Enrolling needs sudo, and the MERV service can't write those files, so MERV can't enroll anything himself.

For the screen, enroll it with RDP or VNC. Both can be used together with `--ssh`:

```bash
merv-core enroll office-pc 192.168.1.25 --platform windows --rdp --rdp-user alex
merv-core enroll mac-mini 100.101.102.103 --platform mac --vnc
merv-core computers test office-pc      # signs in and takes one picture
```

For RDP, `enroll` reads the computer's TLS certificate, shows its SHA-256 fingerprint with the command that prints it on the computer itself, and pins it. MERV checks it before every connection and refuses one that changed, the same as SSH host keys. Then it asks for the account's password, without showing it. The password is stored encrypted (AES-256-GCM) in `/etc/merv/desktop-secrets.json`, which only root can write and only the service can read. The key is in `~/.merv/secret.key`, kept apart from it, so a copy of `/etc` holds nothing usable. The password is never in `computers.json`, the log or the audit log. `merv-core desktop-password NAME rdp` changes it; `unenroll` deletes it. For a Windows account that signs in with a Microsoft account, `--rdp-user` is the account's email address and the password is the Microsoft account password, not the PIN. Remote Desktop must be on (Settings → System → Remote Desktop, Windows Pro or better).

VNC has no identity to check and no encryption of its own, so MERV only uses it over Tailscale (WireGuard-encrypted) unless you set `security.allowUnencryptedVnc` in the network settings. Even then, he says so each time.

The remote desktop goes through guacd (Apache Guacamole's proxy) on the Core, listening on 127.0.0.1 only. The installer and `merv-core update` set it up; `merv-core desktop` checks it and `merv-core desktop setup` reinstalls it. A remote-desktop session is the ordinary kind: Windows shows it, and locks the screen at the computer while the session uses that account. Nothing is hidden. Every session, screenshot, live view and input step goes in the audit log, with what was typed counted, never recorded.

On the computer, add MERV Core's public key (from `merv-core ssh-key`) to the account's `authorized_keys`. On Windows that's `C:\ProgramData\ssh\administrators_authorized_keys` for an administrator. The line `ssh-key` prints only accepts the key from the Core's own addresses. To revoke MERV, delete that line, or `merv-core unenroll NAME`. `merv-core ssh-key rotate` replaces the key everywhere at once.

Rules MERV keeps:
- Only private, VPN and Tailscale addresses, checked after DNS. Public ones are refused.
- SSH uses MERV's own key only, never a password. Remote-desktop passwords are stored encrypted, apart from their key, and only for computers you enrolled.
- No public-internet scanning. A thorough discovery is capped (1024 addresses by default).
- At most 5 sessions at a time.
- Every discovery, enrollment, sign-in, command, session, screenshot and remote-desktop action goes in `~/.merv/audit.log`, with passwords and tokens masked and typed text left out. `merv-core audit` shows the last events.

Settings are in `/etc/merv/network-management.json`: `merv-core network edit` to change them, `merv-core network check` to validate them. The usual one to change is `discovery.networks`, which adds a VPN's routed range, such as `"10.20.0.0/24"`, to what discovery may look at. By default discovery uses the Core's own subnets.

## Security

- Nothing listens on the public internet. The interface and the brain are on
  127.0.0.1; `tailscale serve` makes them reachable only by devices signed in
  to your own Tailscale account.
- The screen-off Shortcut needs its token (`merv-core info`).
- MERV only answers until you run `merv-core actions on`. Then he can also act:
  run your phone Shortcuts, and use the shell and files on the mini PC.
