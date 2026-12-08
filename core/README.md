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
- Your Claude subscription, and the Tailscale account your phone uses (or, without
  Tailscale, a router you can forward one port on: [MERV's own VPN](#without-tailscale-mervs-own-vpn)).

## Install

On the mini PC, signed in as your normal user:

```bash
curl -fsSL https://raw.githubusercontent.com/felipeact/merv/main/core/install.sh -o merv-install.sh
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
merv-core doctor      check the security setup; doctor --fix corrects file permissions
merv-core reboot      restart (a new kernel on trial; the old one comes back if it fails)
merv-core backup      save MERV's memory, keys and settings in one sealed file
```

`merv-core update` (and the nightly update) builds the new version, rewrites
the service files, fixes file permissions, restarts, and waits for MERV to
answer. If the build fails or MERV doesn't come back within about a minute and
a half, it puts the previous version back and restarts that. The nightly
update then skips the version that failed until you run `merv-core update`
yourself. Settings, enrolled computers, keys and the audit log are never
touched by an update.

## Keeping it reachable

The installer and the first update after it set these up (`merv-core reachable`
does it again by hand):

- **Its name on your network.** `ssh merv@merv-core.local` reaches it from any PC
  or phone at home, without Tailscale and wherever the router moves its address.
  avahi publishes the name only; no services are announced. `merv-core info`
  shows the name and the current address.
- **A boot that never waits for you.** The boot menu no longer waits for a key
  after an unclean shutdown (10 seconds, then it starts); a kernel panic restarts
  the machine after 10 seconds; a board with a hardware watchdog restarts a frozen
  machine.
- **The network comes back by itself.** Every two minutes the Core checks it can
  reach your router; after six minutes without it, it restarts its network.
- **Restarts only when you say.** System updates never restart it on their own.
  When one needs a restart, `merv-core info` says so, and `merv-core reboot` does it:
  a new kernel boots **once, on trial**. If it doesn't come up with its network
  and MERV within ten minutes, the Core restarts into the kernel it had, and
  `merv-core info` tells you. `merv-core lastboot` shows what went wrong.
  (A plain `sudo reboot` or a power cut starts the last kernel that passed its
  trial, so new kernels arrive through `merv-core reboot`.)
- **The desktop app says when the Core goes quiet.** Once it has seen the Core
  (as its terminal, or at `merv-core.local`), five minutes without an answer bring
  a notification with when and where it was last seen, and another when it is back.
  Turn it off in the tray: **Warn me when MERV Core stops answering**.

### Backups

```
merv-core backup [DIR]   one file with MERV's memory, lessons, connectors, keys and settings
merv-core restore FILE   put it back (what was there is kept aside, dated)
```

The file is sealed with a passphrase you choose (AES-256, PBKDF2); secrets inside
stay sealed with MERV's own key as well. Without the passphrase it can't be opened,
so keep it somewhere safe. It goes to `~/merv-backups` unless you name a folder (a
USB stick, say). To copy it to your PC, the command prints the `scp` line to run there.

## Without Tailscale: MERV's own VPN

MERV Core can run its own small VPN instead, so your PC and phone reach it at
home and away with no Tailscale account. Two established tools do the work:

- **WireGuard** on the Core. Each device gets its own key and a fixed address
  (the Core is `10.77.0.1`, devices `10.77.0.2` onward). Devices send only MERV's
  address through it; the rest of their traffic goes out as usual. On the VPN the
  Core accepts only MERV's web ports: no SSH, remote desktop or anything else, and
  nothing is passed on to the rest of your network.
- **Caddy** gives MERV its HTTPS (the browser allows the microphone only on
  HTTPS), listening on `10.77.0.1` only. Its certificate comes from Caddy's own
  small certificate authority, which each device trusts once.

The one thing open to the internet is WireGuard's UDP port, forwarded by your
router. WireGuard doesn't answer anything without a key, so to the rest of the
internet that port looks closed.

### Setting it up

1. **A name for your home.** Your public IP address usually changes, so devices
   away from home find it by a dynamic DNS name. Most routers offer one free
   (under DDNS: the router maker's own, or e.g. DuckDNS). A fixed public IP also works.
2. **On the Core:**
   ```
   merv-core vpn setup --endpoint myhome.example.net
   ```
   It installs WireGuard and Caddy, makes the keys, sets MERV Core to the VPN
   (`MERV_CORE_MODE=vpn` in `/etc/merv/core.env`) and restarts it.
   A new install can do this from the start, skipping Tailscale:
   `MERV_VPN_ENDPOINT=myhome.example.net bash merv-install.sh`.
3. **On the router:** forward **UDP port 51820** to the Core (`merv-core info`
   shows its address), usually under Port forwarding or Virtual server. Only that one port.
4. **Each device:** `merv-core vpn add phone` (or `office-pc`, …). It shows the
   device's config once, as a QR code and as text. Its key is kept nowhere, so
   if you lose it, remove the device and add it again.
   - Phone: install the WireGuard app, **+ › Create from QR code**, and scan.
   - PC: install WireGuard, **Add Tunnel › Add empty tunnel**, and paste the text in.
5. **Trust MERV's certificate once on each device.** With the VPN on, open
   `http://10.77.0.1/merv-ca.crt`:
   - iPhone: Allow, then Settings › **Profile Downloaded** › Install; then
     Settings › General › About › **Certificate Trust Settings**, and turn on
     "Caddy Local Authority".
   - Windows: open the file › **Install Certificate** › Current User › Place all
     certificates in: **Trusted Root Certification Authorities**.

   It signs only `https://10.77.0.1`; it can't vouch for any other site.
6. Open **https://10.77.0.1**. In the desktop app, set the MERV Core address to
   `https://10.77.0.1`.

```
merv-core vpn add NAME [--manager]   a new device (--manager: it may manage computers)
merv-core vpn remove NAME            its key stops working at once
merv-core vpn list                   the devices, and when each was last seen
merv-core vpn check                  why a device can't connect
```

**Who may manage computers.** VPN devices are named `vpn:NAME`. None may manage
computers until `security.managers` names it: `merv-core vpn add NAME --manager`
adds it, and `merv-core vpn remove` takes it out again. Unlike Tailscale, the VPN
has no account to tell you apart from a guest, so nobody is a manager by default.

**If it won't connect from away (CGNAT).** Some internet providers share one public
address among many customers (carrier-grade NAT). Then nothing can be forwarded
to your home, and no VPN of this kind can reach it. `merv-core vpn check` explains
how to tell. If that's you, ask your provider for a public IPv4 address (often
free, sometimes called "turning off CGNAT"), or use a VPN that relays: Tailscale
on the Core and your phone only.

`merv-core doctor` checks the VPN as well: WireGuard and Caddy up, Caddy on
`10.77.0.1` only, the firewall rules in place, and the key private. `merv-core
backup` includes the VPN's key and Caddy's certificate authority, so devices keep
working and trusting the Core after a restore.

## Pages that need JavaScript

MervWeb shows pages with their scripts removed. For the ones that are nothing
without them (maps, GitHub, sign-ins), the Core can run a real browser:

```
merv-core browser setup   build and start it (needs Docker: sudo apt install docker.io)
merv-core browser off     stop and remove it
```

MervWeb then shows a **⚡** button. The page runs in Chromium inside a container
that has **no network of its own**: every request it makes is fetched by MERV
instead, which refuses your home network's addresses and the Core itself, so a
page can't reach your router, your computers or MERV. What your screen gets is a
picture of the page; your clicks and typing are sent back. What you type is never
logged. Each page is its own throwaway browser profile, closed after ten idle minutes.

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
- The **Terminal** app (in the dock), with `merv-core actions on`, opens an interactive shell on:
  - **MERV Core itself**, as the user the service runs as. Say "open your terminal".
  - **A computer with the MERV app open**, once its owner turns it on there (tray menu → **Let MERV open a terminal here**; off by default, and it asks first). The shell runs as that person, and a notice shows on that screen whenever one opens.
  - **A computer enrolled with SSH and command access**, through the same pinned host key and enrolled account as MERV's own commands.

  Whoever opens one must be allowed to manage computers on the Core. The audit log records who opened it, on which computer, and for how long; never what is typed.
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
- At most 5 sessions at a time, each closed after 15 minutes idle or 8 hours in all.
- Only you (the Core's Tailscale user, or `security.managers`) may manage computers from another device.
- Every discovery, enrollment, sign-in, command, session, screenshot and remote-desktop action goes in `~/.merv/audit.log`, with passwords and tokens masked and typed text left out. `merv-core audit` shows the last events.

### Who may manage computers

Being on your tailnet lets a device reach MERV. It does not let it manage your computers. Requests from other devices come through `tailscale serve`, which tells MERV which Tailscale user sent each one. Only these users may manage computers, from the Network & Devices page or by asking MERV:

- By default, the Tailscale user the Core is signed in as: your own phone and PCs.
- If you set `security.managers` in the network settings, the logins listed there instead (`"name@example.com"`). `"*"` means anyone on the tailnet who has a Tailscale user.
- A device with no Tailscale user, such as a tagged server, is always refused.
- On [MERV's own VPN](#without-tailscale-mervs-own-vpn), a device is `vpn:NAME`, and only those listed in `security.managers` (`merv-core vpn add NAME --manager`). There is no default: the Tailscale user doesn't count for VPN devices.
- Commands run on the Core itself always count as the administrator.

Each refusal goes in the audit log. A live-view ticket only works for the person who asked for it, for one minute, once.

Remote management stops for everyone, the Core itself included, if any of these is true:
- the bridge listens beyond 127.0.0.1;
- the remote desktop gateway is pointed off the Core;
- Tailscale Funnel is on.

The page and `merv-core doctor` say which one, and how to fix it.

### Limits and the audit log

- A session closes after 15 minutes idle, and after 8 hours however busy (`limits.maxSessionMinutes`).
- 5 failed sign-ins to one computer within 15 minutes stop MERV trying it for 15 minutes. A failed sign-in is a refused key or password, or a changed host key or certificate (`limits.maxAuthFailures`, `limits.authLockoutMinutes`).
- At most 2 people can watch one remote desktop at once (`limits.maxViewersPerDesktop`).
- Stopping or restarting MERV closes every remote session and logs it. SSH connections left from an earlier crash are closed at the next start, so no session is left open that the page doesn't show.
- The audit log rotates at 10 MB and keeps 5 old files (`limits.auditLogMaxMB`, `limits.auditLogFiles`).
- Each line holds the hash of the one before it, so `merv-core audit verify` finds a line that was changed, removed or moved.
- A one-line summary of each event, with its hash, also goes to the service log (`merv-core logs`). That log is the system journal, which the service can't rewrite.

### Files and permissions

| File | Owner and mode | Why |
|---|---|---|
| `/etc/merv/computers.json`, `known_hosts`, `network-management.json` | root, 644 | MERV can read them but not change them, so he can't enroll a computer or trust a new key himself. If MERV could write one, he ignores it: no computer counts as enrolled, and no pinned key is trusted. |
| `/etc/merv/vpn-peers.json` | root, 644 | which VPN address is which device. If MERV could write it, he ignores it and recognises no VPN device. |
| `/etc/wireguard/merv0.key`, `merv0.conf` | root, 600 | the VPN's own key |
| `/etc/merv/desktop-secrets.json` | root, group of the service, 640 | the encrypted passwords. If other users can read it, MERV won't use it. |
| `~/.merv/secret.key`, `~/.merv/ssh/id_ed25519`, `~/.merv/audit.log` | the service user, 600 | only MERV reads them |

`merv-core enroll` and `merv-core desktop-password` do as little as possible as root. The checks that talk to the computer (its address, its SSH host keys, its RDP certificate), the questions and the sealing of the password all run as the service user. Root only checks the result and writes the files above, with `jq`, from the root-owned `merv-core` script; it runs none of MERV's JavaScript and connects to nothing.

`merv-core doctor --fix` sets all of these. MERV's own tools are also blocked from these files: the file tools can't open them, and a shell command that names one is refused. That guard is only by name. A shell can always reach a file some other way, so if that matters, keep actions off (`merv-core actions off`).

The service runs hardened: it can't gain privileges (no `sudo` from MERV's shell), it has its own `/tmp`, and the system's files are read-only to it. Files it creates are private to the service user.

On top of that, the service sees no other user's home and no `/root`, gets no device files, holds no capabilities, can't create namespaces or raw sockets, and is refused privileged system calls. `merv-core doctor` shows how exposed it is (`systemd-analyze security merv-core`, about 1.5 out of 10; anything from 4 up is marked). If MERV ever fails to start in that sandbox after an update, the update tries the looser one instead and `merv-core doctor` says so; `merv-core units` tries the strict one again.

Settings are in `/etc/merv/network-management.json`: `merv-core network edit` to change them, `merv-core network check` to validate them. The usual one to change is `discovery.networks`, which adds a VPN's routed range, such as `"10.20.0.0/24"`, to what discovery may look at. By default discovery uses the Core's own subnets.

## Security

- Nothing listens on the public internet. The interface and the brain are on
  127.0.0.1; `tailscale serve` makes them reachable only by devices signed in
  to your own Tailscale account.
- The screen-off Shortcut needs its token (`merv-core info`).
- MERV only answers until you run `merv-core actions on`. Then he can also act:
  run your phone Shortcuts, and use the shell and files on the mini PC.
