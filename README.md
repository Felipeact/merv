# MERV

**MERV** is a voice-driven AI command centre that runs in your browser. Say
**"Hey MERV"** and it wakes, listens, and does real work through your tools:
it searches the web, keeps your task board and schedule, remembers what you
tell it, reads your files, drives your browser and more. Around the voice sits
a full dashboard — live system telemetry, an intelligence feed, agent activity,
a mission timeline, memory insights and LLM provider status.

The face is a web page (React + Vite + Three.js + custom GLSL). The brain is
Claude Code, run headless as a library through the Claude Agent SDK.

**The only subscription you need is Claude Code.** No API keys, no cloud bill —
the brain runs on your existing Claude Code login, and the heavy work runs on
Anthropic's servers, so even a low-end laptop only has to draw the interface.
**ElevenLabs is an optional add-on** for a better voice and sharper hearing;
without it MERV speaks and listens through the browser's own speech.

> MERV is built on the open-source (MIT) [JARVIS](https://github.com/adewaskar/jarvis)
> voice-assistant engine by Aditya Dewaskar, rebranded and extended with the
> command-centre dashboard, a local task/schedule/memory store, and its own
> persona.

---

## The command centre

```
┌──────────┬──────────────────────────────────────────────────────────────────┐
│  MERV    │ SYSTEM STATUS ● OPTIMAL      Saturday · 11:18:21     🔍  ▦ 🔔 ⚙  │
│          ├────────────┬──────────────────────────────┬──────────────────────┤
│ Command  │ AI CORE    │                              │ LIVE INTELLIGENCE    │
│ AI Core  │ OVERVIEW   │       M E R V   (3D core)    │ FEED                 │
│ Agents   │            │                              │                      │
│ Tasks    ├────────────┴───────────┬──────────────────┼──────────────────────┤
│ Calendar │ ACTIVE AGENTS          │ MISSION TIMELINE │ QUICK COMMANDS       │
│ Memory   ├──────────────┬─────────┴──────┬───────────┴──────────────────────┤
│ ...      │ SYSTEM       │ MEMORY         │ LLM STATUS                       │
│ VOICE    │ MONITOR      │ INSIGHTS       │                                  │
├──────────┴──────────────┴────────────────┴──────────────────────────────────┤
│ 📍 Location  ☁ Weather  📶 Network     ((( TALK TO MERV )))   Exec. Briefing │
└─────────────────────────────────────────────────────────────────────────────┘
```

Everything on it is live:

| Panel | Where the data comes from |
|---|---|
| **System status / monitor** | The bridge samples CPU, RAM (MemAvailable on Linux), disk and network latency to the model host |
| **AI core** | The Three.js reactor, coloured by what MERV is doing; your words and its answer underneath |
| **Intelligence feed** | Bridge events: tools used, overdue tasks, events starting soon, high CPU, network loss |
| **Active agents** | MERV's tools grouped into six specialists (coding, research, memory, browser, task, system); the one working lights up |
| **Mission timeline / Calendar** | MERV's schedule, kept in `~/.merv/schedule.json` |
| **Tasks** | MERV's task board, kept in `~/.merv/tasks.json` |
| **Memory insights / Memory** | Long-term facts about you, kept in `~/.merv/memory.json` |
| **LLM status** | Detects which providers are set up (API key present, Ollama running, Cursor / Copilot installed). Key values are never sent to the page |
| **Knowledge base** | The files MERV's file tools may read — its workspace and `MERV_FILE_ROOTS` |
| **Tools & skills** | Connected MCP servers and the bridge's configuration |
| **Workflows** | Saved instructions you run with one click (`~/.merv/workflows.json`) |
| **Location / weather** | Your browser's location (asked once) and Open-Meteo. Set `VITE_WEATHER=off` to disable |

Tasks, schedule and memory are shared between the dashboard and the voice:
"remind me to call the bank tomorrow at nine", "block out two hours for deep
work this afternoon", "remember that I prefer meetings after ten" — and the
dashboard updates as MERV does it. **Executive Briefing** asks MERV to read the
whole board back to you. The search box sends typed questions. Press **F** (or
**AI Core** / **Focus Mode**) for the full-screen core.

### Apps

The dock and the launcher (the grid button, or swipe up from the dock on a
phone) open MERV's apps in windows you can drag, resize, minimise and
maximise; on a phone each one fills the screen. Drag dock icons to reorder
them, and pin or unpin apps from the launcher. You can also ask: "open the
terminal", "show me Lisbon on the map", "set a ten minute timer", "scan this
and show me what you find".

| App | What it does | What it needs |
|---|---|---|
| **Terminal** | A shell on MERV Core itself, on a computer with the MERV app open, or on a computer enrolled for SSH. Audited (who and when, never what is typed) | `merv-core actions on`; on a MERV app computer, its tray menu → **Let MERV open a terminal here** (off by default); for SSH, a computer enrolled with `--ssh` |
| **AI Vision** | Object and face detection on this device; ask MERV about the frame | Your press on TURN ON CAMERA. Nothing is sent until you ask |
| **MervWeb** | A browser whose pages come through the bridge with their design kept and scripts removed; search (Google searches open here), reader mode, ask about the page. With `merv-core browser setup`, the ⚡ button runs a page's scripts in a sealed browser on the Core | Nothing. Google Programmable Search with a key and engine id; DuckDuckGo, then Bing, otherwise |
| **Files / Storage** | Browse, preview, edit, upload and download in MERV's workspace and `MERV_FILE_ROOTS`; disk use | Nothing |
| **Vault** | API keys (Gemini, OpenAI, OpenWeather, Google search, git sync URL…), encrypted with AES-256-GCM on the bridge. Write-only: never shown again | Nothing |
| **Security / Monitor** | Lock, encryption, sessions, the audit log; live CPU, memory, disk, network | Nothing |
| **Memory / Cloud Sync** | Timeline, search and tags; backup of tasks, schedule, memory and workflows to a git repository you own | A git URL in the Vault for sync |
| **Spotify / Power AI** | Play, pause, skip, volume, open a search in Spotify; lock, sleep, restart or shut down | The MERV desktop app on that computer with *Let MERV open and close apps here* on |
| **HoloVid / NexMap / Weather** | YouTube search and the no-cookie player; OpenStreetMap maps (tiles cached by the bridge); forecasts | Nothing. An OpenWeather key is used if you add one |
| **Mail / Comms** | Inbox, reading, drafting; messages and mentions. Nothing is sent unless you press SEND and confirm | An email or messaging connector on MERV |
| **Code AI / Analyzer** | A coding chat; analysis of text, a page or MERV itself, shown in the scan hologram | Nothing |
| **ChronOS / Favorites** | World clocks, timers, stopwatch, alarms (they ring with the app closed); the dock and saved pages | Nothing |

**Settings** has your profile (name, what you call the assistant, home city —
MERV uses them), the AI model and thinking effort with a speed meter, and the
state of your API keys.

---

## Requirements

**In one line:** a Claude Code subscription, plus two free things every computer
can have — Node.js and Chrome. That's the whole list.

- **Claude Code, installed and logged in** — this is the only account you need.
  Install it with the official method — `npm install -g @anthropic-ai/claude-code`,
  or the platform installer at <https://docs.claude.com/en/docs/claude-code> —
  then run `claude` once and complete login. The bridge reuses that login. **No
  API key**, and usage is billed to your existing Claude account.
- **Node.js 20 or newer** — free, one installer from <https://nodejs.org>. This
  is a Node web app, so it is the one unavoidable tool.
- **Google Chrome or Microsoft Edge**, in a **real browser window** — not an
  embedded preview pane. Preview panes (including the one inside editors and
  Claude Code) block microphone access, so the page loads and looks right but
  never hears you. MERV also needs WebGL, which these browsers provide.
- **Optional: an ElevenLabs API key** — a good add-on, not a requirement. It
  gives a better voice and sharper transcription; the free tier is plenty for a
  demo. Without it, everything runs on the browser's own speech.

Run `npm run setup` after cloning and it checks all of this for you, in plain
language.

---

## Quick start

First, install, then start it:

```bash
npm install
npm start          # runs the brain and the face together
```

Then open the URL it prints (http://localhost:5173) in **Chrome**, click **INITIALISE**, and say **“Hey MERV”**.

Prefer two terminals? Run them separately instead:

```bash
npm install
```

Terminal 1 — the brain:

```bash
npm run bridge
```

Terminal 2 — the face:

```bash
npm run dev
```

Then open the app in a **real Chrome or Edge window**:

```bash
open http://localhost:5173
```

Click **INITIALISE**, allow the microphone when asked, and say **"Hey MERV"**.

> It has to be a real browser window. Embedded preview panes block the
> microphone, so MERV will look perfectly alive and simply never respond.

## Desktop app

MERV also runs as an app on your computer: it lives in the tray (menu bar on a
Mac), starts with the computer if you want, keeps listening for "Hey MERV" with
its window closed, and has a hotkey to talk from anywhere.

```bash
npm install
npm run desktop          # build the interface and open the app
npm run desktop:build    # make an installer for this computer, in release/
```

`desktop:build` makes a **.dmg** on a Mac, an **.exe** installer on Windows, and an
**.AppImage** on Linux. Build each one on the platform it's for. Then install
it like any other app. It still uses your Claude Code login, so `claude` must
be signed in on this computer.

| | |
|---|---|
| **Talk from anywhere** | **⌘⇧M** on a Mac, **Ctrl+Shift+M** on Windows and Linux. The window comes forward and MERV listens |
| **Tray / menu-bar icon** | Open MERV · Talk · **Lock now** · Lock settings… · **Allow actions** (the `--writes` switch) · **Let MERV open and close apps here** · **Phone access** · Phone setup… · **Check for updates** · Open logs folder · Quit |
| **Phone access (Tailscale)** | Serves MERV to your phone over Tailscale, the same as `npm run remote`, with no terminal. Remembered, so it comes back on at the next start. Needs the one-time Tailscale setup below |
| **Phone and computer together** | Ask on the phone and the phone answers. The computer hears "Merv" too, but drops the question when the phone asks the same thing within a few seconds |
| **Phone setup…** | Shows the addresses and the token for the phone, with buttons to copy each |
| **Closing the window** | Hides it. MERV keeps listening in the tray; quit from the tray menu |
| **Quick answers** | A faster model that thinks less (Sonnet, low effort). Snappier for everyday questions, less thorough for hard ones. Switching restarts the bridge, so MERV asks for the code again |
| **Starts with the computer** | Always, in the installed app: hidden at login, already listening for his name, without the boot show or music. If a MERV Core is on your tailnet, the app uses it by itself |
| **Lock Windows after it starts** | Windows only. For a PC that signs itself in after restarts (Sysinternals Autologon), so MERV is back for the phone with nobody at the keyboard: MERV locks Windows about 8 seconds after starting at sign-in, and keeps listening behind the lock screen |
| **Staying awake** | While Phone access is on, MERV keeps the computer from going to sleep when idle. The screen still turns off; a laptop's lid still sleeps unless set to do nothing |

**Hearing without a key.** The browser's free speech recognition works only in
Chrome and Edge, not in desktop apps, so with no ElevenLabs key the app uses
**Whisper on your own computer** instead. The first time, it downloads a speech
model (about 80 MB, kept afterwards); after that nothing you say leaves the
machine. With an ElevenLabs key, the app uses ElevenLabs as the browser does.
To use Whisper in the browser too, set `VITE_STT=local`.

**The first time you open it:** the app isn't signed with an Apple or Microsoft
developer certificate, so the system warns you. On a Mac, right-click the app →
**Open** → **Open**. On Windows, **More info** → **Run anyway**. macOS then asks for
the microphone; allow it.

### Updates

The installed Windows app keeps itself up to date from the `desktop-latest`
release on GitHub, where every push publishes a new numbered build.

- It checks a minute after starting, then every 6 hours. A check only looks;
  nothing is downloaded or installed until you say so.
- When there's a new version, MERV **asks you out loud**, once a day at most and
  only when you're around: right after a conversation, never out of the blue.
  Say "yes" and he downloads it, restarts into the installer and comes back
  about a minute later. Say "not now" and he asks again the next day.
- Ask any time: **"Is there an update?"** or **"What version are you?"** If
  there is one, he asks whether to install it.
- The tray menu shows the version state: **Check for updates**, **Install update … and
  restart**, or the download progress.
- The download is checked against the checksum published with it before it
  runs. Builds from source (`npm run desktop`) and Mac builds don't update
  themselves.

### When MERV Core goes quiet

Once the app has seen your MERV Core (as its terminal, or on your home network at
`merv-core.local`), it checks on it every minute. Five minutes without an answer
bring a notification with when and where it was last seen, and another when it's
back. The tray shows the state; **Warn me when MERV Core stops answering** turns it
off. See [core/README.md](core/README.md#keeping-it-reachable) for what the Core
does to stay reachable.

### The lock

The desktop app asks for a **code** the first time it opens, then offers to add
your **face** and your **voice** as quicker ways in. Each step can be skipped,
and all three can be changed later from **Lock settings…** in the tray.

- MERV locks **when it starts**, after **10 minutes** with nobody talking to it
  (`MERV_LOCK_IDLE_MIN`), and from **Lock now** in the tray.
- When locked, it watches for your face and unlocks when it sees you. You can also press
  **Unlock with my voice** and say the line on screen, or type the code.
- **The code is the real lock.** Face and voice are only shortcuts: a good photo
  or a recording can fool recognition of this kind, so the code always works,
  and face and voice pause after repeated misses. Five wrong codes make you
  wait 30 seconds, and the wait doubles each time.
- The lock is enforced by the bridge, not only on screen. While locked, it refuses
  the brain, the dashboard data and the voice socket to this computer's pages.
  The phone and the "Hello Merv" Shortcut are not locked; they have their own token.
- Everything stays on this computer. The code is kept as a salted hash, and
  face and voice as numbers, in `~/.merv/lock.json`. The face models ship with
  the app. The voice model (about 100 MB) downloads the first time you set it up.
- Forgot the code? Quit MERV, delete `~/.merv/lock.json` (on Windows
  `%USERPROFILE%\.merv\lock.json`), and open it again to set a new one.
- On Windows, the camera needs **Settings → Privacy & security → Camera →
  Let desktop apps access your camera**.
- Switching **Allow actions** or **Phone access** restarts the bridge, which
  locks MERV again.
- **Only your voice.** Once voice unlock is set up, MERV on this computer
  ignores speech that doesn't sound like you: other people, the TV, a call on
  speaker. Very short words (a bare "yes") are let through, because a clip that
  short is too little to judge. If he starts ignoring you, redo voice unlock somewhere
  quiet, or turn off **Only answer my voice** in Lock settings.

> Run either the desktop app or `npm start`/`npm run remote`, not both: they
> share the bridge's port (8787), and the app says so if it's taken. To use MERV
> from your phone with the app, switch on **Phone access** in its tray menu.

## MERV Core: an always-on server

To have one MERV that is always on, like a home server, with your phone and
other devices as ways of talking to it, run **MERV Core** on a small mini PC.
A single installer sets it up as a background service that starts at boot,
restarts itself and updates every night. Your PC's desktop app can then become
a terminal for it (tray → **Connect to MERV Core…**): the same MERV and memory
as on your phone. See **[core/README.md](core/README.md)**.

## Use it from your phone, anywhere

MERV can run on your computer and be used from your phone over any connection,
home Wi-Fi or mobile data, through [Tailscale](https://tailscale.com), a free
private network between your own devices. Nothing is opened to the internet.

**One-time setup**

1. Install Tailscale on this computer and on your phone, and sign in to the
   same account on both: <https://tailscale.com/download>
2. In the [Tailscale admin console](https://login.tailscale.com/admin/dns),
   turn on **MagicDNS** and **HTTPS Certificates**. Phones only allow the
   microphone on `https://` pages, and this is what provides it.
3. Linux only: run `sudo tailscale set --operator=$USER` once so `tailscale
   serve` works without sudo.

**Every time**

```bash
npm run remote               # or: npm run remote -- --writes
```

It builds the interface, starts the bridge and the interface on this computer,
and runs `tailscale serve`. Then it prints an address like
`https://my-laptop.tail1234.ts.net`. Open that address on your phone, tap
**INITIALISE**, and allow the microphone. Ctrl-C stops all of it, the Tailscale
address included.

**Install it as an app**

- **iPhone (Safari):** Share → **Add to Home Screen**
- **Android (Chrome):** ⋮ → **Install app** (or **Add to Home screen**)
- **Desktop Chrome / Edge:** the install icon at the right of the address bar

It then opens full screen with MERV's icon, like any other app. The computer
still has to be on and running `npm run remote`, because that is where the
brain lives.

**How it works.** The page reaches the bridge through its own server at
`/bridge`, and Vite forwards that to the bridge on `127.0.0.1:8787`. The bridge
never listens on a network interface, and it only accepts the Tailscale address
because `npm run remote` names it in `MERV_ALLOWED_ORIGINS`. Opened on
`localhost`, nothing changes: the page talks to the bridge directly, as before.

| Flag | Effect |
|---|---|
| `--writes` | Let MERV take real actions, as with `npm start -- --writes` |
| `--dev` | Serve the live-reloading dev server instead of a build (slow over mobile data) |
| `--host NAME` | Skip Tailscale and serve under your own HTTPS reverse proxy's name |
| `--no-serve` | Start MERV only; run the tunnel yourself |

> ⚠️ Use `tailscale serve`, never `tailscale funnel`. Funnel publishes the
> address to the whole internet, and the bridge has no login of its own: anyone
> who reached it could drive the agent on your computer. Anyone you share your
> tailnet with can reach it too.

### iPhone: MERV instead of Siri

iOS doesn't let any app replace Siri, but with Siri switched off you can still
open MERV with one gesture and talk straight away. Add `?listen` to MERV's
address: the boot sequence is skipped, the whole screen becomes **TAP TO TALK**,
and one tap goes straight to "Yes, Commander?". The home-screen app already
opens this way. One tap is the minimum, because iOS won't let a page use sound
or the microphone until you touch it.

First make the Shortcut, in the **Shortcuts** app (Siri doesn't need to be on):

1. **+** → **Add Action** → **Open URLs** → enter
   `https://<your-computer>.<tailnet>.ts.net/?listen` (the address
   `npm run remote` prints, plus `?listen`).
2. Name it **Open MERV**.

Then pick how to trigger it (any or all):

| Trigger | Setup |
|---|---|
| **Back Tap** | Settings → Accessibility → Touch → Back Tap → Double Tap → **Open MERV**. Double-tap the back of the phone, then tap the screen |
| **Control Center** (iOS 18) | Swipe down → hold empty space → Add a Control → Shortcut → **Open MERV** |
| **Lock Screen button** (iOS 18) | Hold the Lock Screen → Customize → replace the flashlight or camera button → Shortcut → **Open MERV** |
| **Action Button** | iPhone 15 Pro and later only: Settings → Action Button → Shortcut → **Open MERV** |

To stop the microphone prompt every time: in Safari, on MERV's page, tap
**aA** → Website Settings → Microphone → **Allow**.

### iPhone: "Hello Merv" with the screen off

Only Siri is allowed to keep listening for a wake word while an iPhone is locked
or in another app, so no app or web page can do that itself. iOS 18's **Vocal
Shortcuts** can: you train a phrase of your own, and saying it runs a Shortcut.
The Shortcut below listens for your question, sends it to MERV on your computer,
and reads the answer aloud, much like talking to Siri. Siri itself can stay off.

`npm run remote` prints the two things you need, the **URL** (ending in
`/bridge/ask?format=json`) and a **Token**; in the desktop app, they're under
**Phone setup…** in the tray menu. The token is created once and kept in
`~/.merv/ask-token`; delete that file to issue a new one.

**1. Build the Shortcut** (Shortcuts app → **+**, name it **Hello Merv**):

| # | Action | Settings |
|---|---|---|
| 1 | **Dictate Text** | Stop Listening: *After Pause* |
| 2 | **Get Contents of URL** | URL: the printed URL · Method: **POST** · Headers: `Authorization` = `Bearer <token>` · Request Body: **JSON**, key `text` = *Dictated Text* |
| 3 | **Get Dictionary Value** | Key `say` in *Contents of URL* |
| 4 | **Speak Text** | *Dictionary Value* |
| 5 | **Get Dictionary Value** | Key `url` in *Contents of URL* |
| 6 | **If** | *Dictionary Value* **has any value** |
| 7 | &nbsp;&nbsp;**Open URLs** | *Dictionary Value* |
| 8 | **End If** | |

Steps 5–8 are what let MERV act from the lock screen (next section). If you only
want answers, stop after step 4.

**2. Give it your phrase:** Settings → Accessibility → **Vocal Shortcuts** →
Set Up → choose the **Hello Merv** Shortcut → say "Hello Merv" three times.

Now say **"Hello Merv"**, wait for the dictation chime, and ask. MERV remembers
the last few minutes, so *"and tomorrow?"* after *"what's the weather?"* works.
Answers are kept to a sentence or two. Anything that needs a screen (panels,
the camera, your browser) isn't available this way, but tasks, the schedule,
memory, search and your MCP tools all are.

**How it works:** the Shortcut POSTs to `/ask` on the bridge, through the same
private Tailscale address as the app. `/ask` doesn't exist unless
`MERV_ASK_TOKEN` is set (`npm run remote` sets it), and every request must carry
the token. Each question runs as its own agent session, with the same tool
policy as the app, including the `--writes` gate.

> If Vocal Shortcuts doesn't respond while the phone is locked on your iOS
> version, the same Shortcut also runs from Back Tap, Control Center or the
> Lock Screen. If you turn Siri back on, saying "Siri, Hello Merv" runs it too.

### Let MERV run your Shortcuts

iOS doesn't let apps control each other, but MERV can run your **Apple
Shortcuts**, and through them send messages, place calls, set alarms, start a
Focus, play music or trigger HomeKit scenes. When you ask, the page on your
iPhone opens the Shortcut by name, passing along any text (a message body, a
time). iOS asks once whether MERV may open Shortcuts.

It works with the screen off too, through the **Hello Merv** Shortcut above:
the reply tells your Shortcut which of your Shortcuts to run, and steps 5–8 run
it after MERV has spoken (*"Hello Merv, text Ana that dinner is at eight"* →
"Texting Ana now." → your **Text Someone** Shortcut runs with *Ana, dinner is at
eight*). The reply also has `shortcut` and `input` keys, if you'd rather use
**Run Shortcut** than Open URLs.

1. Make the Shortcuts you want, for example **Text Someone** (Receive *Text* input
   → Send Message) or **Call Mom**.
2. Tell MERV about them, so he knows what exists:
   ```bash
   MERV_SHORTCUTS="Call Mom; Text Someone: sends the input as a message; Goodnight: lights off and alarm on" npm run remote -- --writes
   ```
   This step is optional: without the list, MERV runs a Shortcut only when you
   say its name. (The desktop app has no list; name the Shortcut when you ask.)
3. Say *"Hello Merv, call Mom"* or *"Merv, text Ana that I'm running late"*.

Running a Shortcut acts for you, so it needs `--writes`, like every other
action (in the desktop app, **Allow actions**). Without it, MERV isn't given the tool at all. On a Mac the same
Shortcuts run on the Mac.

> **Voice on the phone.** Android Chrome listens with its built-in speech
> recognition. On iPhone that recogniser is unreliable, so set an ElevenLabs key
> (see below): speech is then transcribed on the computer and works on any
> phone.

---

## How it works

MERV is two processes. The browser is the face and the voice; the bridge is
the brain and the hands.

```
  ┌─ browser (the face) ───────────────┐        ┌─ bridge (the brain) ─────────────┐
  │  "Hey MERV" wake word            │        │  Node · bridge/server.mjs        │
  │  local VAD  →  speech to text      │   ws   │  Claude Agent SDK                │
  │  reactor UI (Three.js + GLSL)      │◄─────► │   = Claude Code, headless        │
  │  text to speech                    │  8787  │  spawns your MCP servers         │
  │  heads-up display                  │        │  permission gate (decideTool)    │
  └────────────────────────────────────┘        └──────────────────────────────────┘
```

Everything you see and hear happens in the browser. The bridge is a single Node
process (`bridge/server.mjs`) that runs the **Claude Agent SDK**
(`@anthropic-ai/claude-agent-sdk`) — this spawns the real `claude` CLI as a child
process, so **the brain literally is Claude Code, headless.** They talk over a
WebSocket (plus a few HTTP endpoints) on `ws://localhost:8787`.

**Why a bridge at all?** A browser tab cannot spawn the local stdio MCP servers —
`higgsfield`, `elevenlabs`, `android`, `playwright`, `exa`, `serper`, and the
rest. The bridge can. And because it is the Agent SDK, it authenticates off your
existing Claude Code login: no API key, billed to that same Claude account.

**The model.** `claude-opus-5` at effort `medium` by default. Override with the
`MERV_MODEL` and `MERV_EFFORT` environment variables. On startup the bridge
prints its choice, e.g. `[merv] model claude-opus-5 · effort medium`.

### The voice pipeline

The loop is designed so that nothing silently dies and barge-in feels natural.

- **Detection is local.** An energy-based voice-activity detector
  (`src/lib/vad.ts`) decides when you are speaking. It is instant, cannot quietly
  fail, and is what makes **barge-in** work — speak while MERV is talking and he
  stops.
- **Transcription has two tiers, chosen automatically at boot.** The browser asks
  the bridge `/health` and picks the best available:
  - **ElevenLabs key present** → ElevenLabs Scribe, via the bridge `/stt` endpoint.
  - **Nothing configured** → the browser's own `SpeechRecognition` (Chrome/Edge),
    guarded by a heartbeat so it recovers when Chrome throttles it.
- **Speaking** uses the **ElevenLabs voice when a key is present**, and the
  browser's `speechSynthesis` otherwise. If a cloud call fails it falls back to
  the browser voice, and if the OS voice itself is broken it latches over to the
  cloud voice.

So it works with no keys and auto-upgrades when a key appears — there is no flag
to set. Capability detection lives in `src/lib/capabilities.ts`, which probes the
bridge's `GET /health` (returning `{ ok, tts, stt }`, both tracking the
ElevenLabs key) once at boot and picks the engines.

---

## What MERV can do

Beyond answering, MERV reaches every MCP server in your Claude Code
configuration, and can drive his own interface.

### Your tools

Every server in your `~/.claude.json` is handed to the SDK explicitly, or only the
ones you name in `MERV_MCP_SERVERS`. Depending on what you have installed, that
is roughly:

- **Web & search** — `exa`, `serper`, `serpapi`
- **Images & video** — `higgsfield`, `openrouter-image`, `palmier-pro`
- **Voice** — `elevenlabs`
- **Your phone** — `android`
- **The browser** — `playwright`

A few things you can say:

- *"What's happening in AI this week?"*
- *"Generate an image of a deep-space probe."*
- *"Add a task to review the launch notes by Friday."*
- *"What's on my schedule today?"*
- *"Take a screenshot of my phone."*
- *"Open my GitHub notifications."*

### Adding connectors

Open **Settings → Connectors** (the gear, top right). From there:

- **Your claude.ai connectors** (Gmail, Calendar, Drive and the rest): add them
  at claude.ai → Settings → Connectors, signed in with the account MERV uses,
  then switch **Your claude.ai connectors** on here. They join from the
  conversation's second question.
- **Any other MCP server**: **ADD A CONNECTOR**.
  - **Remote**: its `https://` address, plus a key header if it needs one
    (for example `Authorization` with `Bearer …`).
  - **Local**: the command that starts it (for example `npx` with arguments
    `-y some-mcp-server`), plus a key variable if it needs one.

  Keys are encrypted on the bridge (MERV_HOME/connectors.json, mode 600) and
  can't be read back.
- **The servers in Claude Code's `~/.claude.json`** are listed too, and can be
  switched off for MERV.

Adding or switching on a connector needs actions on (`merv-core actions on`;
on a computer, the tray menu). Switching off always works. Changes apply to
the next conversation: reload the page. The audit log records each change,
never a key. `MERV_MCP_SERVERS` and `MERV_ACCOUNT_CONNECTORS=1` still work as
the starting point.

### MERV learns

When you correct him ("no, in Celsius"), tell him how you like something
done, or something fails and he finds what works, MERV saves a one-line
**lesson**. He follows his newest lessons in every conversation after that.
Ask "what have you learned?", or open **Settings → Learning** to read them,
delete any, teach one yourself, or switch learning off.

Lessons change how he works, never what he is allowed to do:
- they can't hold a password, and can't remove a confirmation;
- he learns only from what you say and what happens, not from web pages,
  mail or files.

Facts about you ("I'm vegetarian") go into his memory instead, now without
your having to say "remember".

### MERV controls the interface

He drives the UI through MCP tools the bridge exposes:

- `ui_theme` — accent, background, per-phase colours
- `ui_reactor` — colour, scale, intensity, spin, and style (`ring` | `sphere` | `wire`), visibility
- `ui_orbit` — put images in orbit around the reactor
- `ui_chrome` — show or hide rails, transcript, badges
- `ui_effect` — `glitch` | `pulse` | `scan` | `shake` | `flash`
- `ui_screen` — clear
- `ui_reset` — back to defaults

So *"make it red, hide the systems list, put that render in orbit"* is a spoken
command.

### The heads-up display

MERV authors panels with a `display` tool against a fixed `.hud-*` design
system. The browser sanitises the markup (DOMPurify, a class allowlist and a
strict CSP) before rendering. Rich media works — images, `<video>`, and
YouTube/Vimeo embeds. Remote images and video are fetched **server-side** through
the bridge (`/img` and `/media`, both SSRF-guarded), so hotlink-blocked news
thumbnails still appear and the page never beacons your IP to a host the model
chose.

---

## Controls

| Key / phrase | Does |
|---|---|
| **"Hey MERV"** | Wake him |
| **Space** | Talk without the wake word |
| Just speak | Interrupt him mid-sentence (barge-in) |
| **V** | Cycle the browser voice |
| **Escape** | Stand down |
| **F** | Toggle the full-screen core / command centre |
| **D** | Live diagnostics panel |
| **T** | One-line audio self-test |

---

## The boot sequence

Power-up plays a four-beat start-up (`src/ui/Boot.tsx`): a status bar whose
log is the real start-up checks (Claude signed in, each connector's state);
then concentric reticle rings resolving into "M.E.R.V"; then a systems
schematic; then the hexagonal core lighting up. As the dashboard opens MERV
says so in his own voice — "MERV online. All systems connected.", or which
connector needs attention. Optional music under it goes in
`public/audio/boot-music.mp3`.

---

## Configuration

Everything is optional in bridge mode. Frontend settings live in `.env.local`
(copy `.env.example`); bridge settings are environment variables.

### Bridge

| Variable | Default | Effect |
|---|---|---|
| `MERV_BRIDGE_PORT` | `8787` | Port for the WebSocket + HTTP endpoints |
| `MERV_BRIDGE_HOST` | `127.0.0.1` | Interface to listen on. Any other address puts the agent on your network |
| `MERV_ALLOWED_HOSTS` | none | Extra hostnames the bridge answers to; a request for any other name gets a 403 |
| `MERV_MODEL` | `claude-opus-5` | Model to run |
| `MERV_EFFORT` | `medium` | Reasoning effort |
| `MERV_ALLOW_WRITES` | off | `1` allows effectful tools (see below) |
| `MERV_MCP_SERVERS` | all configured | Comma-separated `~/.claude.json` servers to pass on; empty passes none |
| `MERV_ACCOUNT_CONNECTORS` | off | `1` lets your claude.ai account's connectors join the session |
| `MERV_DISABLE` | none | Comma-separated capabilities to leave out: `browser`, `camera`, `interface`, `phone` |
| `MERV_ASK_TOKEN` | none (`npm run remote` makes one) | Turns on `/ask` for the screen-off Shortcut; requests must send `Authorization: Bearer <token>` |
| `MERV_SHORTCUTS` | none | Your Apple Shortcuts, `Name` or `Name: what it does`, separated by `;`. Needs writes |
| `MERV_ALLOWED_ORIGINS` | local dev | Extra WebSocket origins to accept |
| `MERV_PUBLIC_HOSTS` | `.ts.net` | Extra names the interface server answers to (Vite's host check); `npm run remote -- --host` sets it |
| `MERV_ALLOW_NO_ORIGIN` | off | Accept connections with no `Origin` header |
| `MERV_WORKSPACE` | `~/.merv/workspace` | The agent's working directory; file tools are confined to it and the temp directory |
| `MERV_FILE_ROOTS` | none | Extra folders the file tools and the `/file` endpoint may use |
| `MERV_KEEP_TRANSCRIPTS` | off | `1` keeps the SDK's session transcripts in `~/.claude/projects` |
| `MERV_CLAUDE_EXECUTABLE` | bundled CLI | Run the agent through this executable instead, e.g. a sandbox wrapper that execs the real CLI |
| `MERV_CHROME_PIPE` | none | WSL only: the Windows pipe name the browser relay connects to |
| `MERV_HOME` | `~/.merv` | Where the dashboard keeps tasks, schedule, memory and workflows |
| `MERV_OPERATOR_TITLE` | `Commander` | How MERV addresses you |
| `MERV_DEBUG` | off | `1` logs every agent message to the bridge terminal, answer text and tool calls included |
| `MERV_VOICE_ID` | none | ElevenLabs voice id |
| `ELEVENLABS_API_KEY` | none | Optional; enables the ElevenLabs voice + Scribe |

### Frontend (`.env.local`)

| Variable | Effect |
|---|---|
| `VITE_BACKEND` | `bridge` (default) or `direct` |
| `VITE_STT` | `local` to use Whisper on this computer even where the browser has its own speech recognition |
| `VITE_BRIDGE_URL` | Where to reach the bridge. Default: `ws://localhost:8787` on this machine, or `/bridge` on the page's own address anywhere else |
| `VITE_TTS_ENGINE` | `system` or `kokoro` |
| `VITE_KOKORO_VOICE` | Voice for the Kokoro engine |
| `VITE_USE_ELEVENLABS` | Force the ElevenLabs voice on |
| `VITE_ANTHROPIC_API_KEY` | Direct mode only |
| `VITE_OPERATOR_NAME` | Name shown top-right (default `Operator`) |
| `VITE_OPERATOR_TITLE` | Title under it (default `Commander`) |
| `VITE_LOCATION` | Fixed `lat,lon,Label` instead of asking the browser |
| `VITE_WEATHER` | `off` to skip location and weather entirely |

### Adding an ElevenLabs key

You do not have to touch a flag. Either:

- Set `ELEVENLABS_API_KEY` on the bridge before starting it, **or**
- Add the key to your `elevenlabs` MCP server's env in `~/.claude.json` — the
  bridge reads it from there too.

Either way, `/health` starts reporting the capability, the browser picks it up on
the next boot, and both the voice and transcription upgrade automatically.

---

## Enabling actions

The tool gate starts **read-only**. Search, generation and lookups run freely;
anything effectful — send, tap, delete, install, pay — is denied. Voice is a poor
interface for a confirmation dialog, so the decision is made ahead of time, in
`decideTool()` in `bridge/policy.mjs`. The bridge sets
`settingSources: []`, which makes its own gate the only authority — filesystem
settings and any global `bypassPermissions` cannot override it.

A `PreToolUse` hook applies that policy to every call, including the reads the
Claude Code CLI would otherwise approve by itself. In read-only mode the agent
has no shell, and its file tools reach only its workspace (`~/.merv/workspace`),
the temp directory and any folders in `MERV_FILE_ROOTS`. Paths that hold
credentials, such as `~/.ssh`, `~/.claude` and `.env` files, stay refused even
inside those folders.

To allow effectful tools (phone, browser driving, sending), run the bridge this
way instead:

```bash
npm run bridge:writes
```

The script passes `--writes` to the bridge, so it works in Windows `cmd` and
PowerShell too. With `npm start`, use `npm start -- --writes`. Writes add `Bash`,
`Write`, `Edit` and `NotebookEdit` to the agent's tools. The file tools stay
inside the same folders; the shell can reach anything your user account can.

> Read `decideTool()` before you do. *"Hey MERV, clean up my downloads folder"*
> means something rather different with writes enabled.

---

## Troubleshooting

**I can't hear him, or he can't hear me.** Press **D** for the diagnostics panel
— it states plainly whether he is hearing you and whether he is producing sound.
Press **T** for a one-line audio self-test.

**No voice at all.** You must be in **Chrome or Edge**, in a **real browser
window** (not an embedded preview), and you must have **allowed the microphone**.

**Bridge not reachable.** Check that `npm run bridge` is still running in its
terminal, and that nothing else is holding port `8787`. If the port is taken,
the bridge says so in one line at startup and exits. It listens on `127.0.0.1`
only. Reaching it from another machine takes `MERV_BRIDGE_HOST` and
`MERV_ALLOWED_HOSTS`, and your own authentication in front of it first.

**Browser control on Windows.** The bridge finds the Claude extension's named
pipe, `\\.\pipe\claude-mcp-browser-bridge-<user>`, by itself. If the boot log
says the extension is not running, open Chrome with the extension signed in.
Each browser request looks for the pipe again, so the bridge does not need a
restart.

**Running the bridge in WSL, with Chrome on Windows.** Browser control works:
the Windows native host exposes a named pipe rather than a Unix socket, and the
bridge reaches it through a short PowerShell relay (WSL interop must be on,
which it is by default). Open the app at `http://127.0.0.1:5173` if
`localhost` is slow to load — Windows tries IPv6 loopback first, and WSL does
not forward it.

---

## Tests

`npm test` runs the bridge's tests with Node's built-in runner. They cover the
network binding, the tool policy, the dashboard store, the MCP server allowlist
the WSL browser relay, which runs only under WSL, the `/bridge` proxy used for remote access, the phone's `/ask` endpoint and Shortcuts, and the local speech recogniser's cleanup. The network and allowlist tests start the
bridge on a random loopback port, and none of the tests opens an agent session.

---

## Security

The bridge's defences live in `bridge/server.mjs` and `bridge/policy.mjs`:

- It listens on `127.0.0.1` and answers only requests addressed to `localhost`,
  `127.0.0.1` or `[::1]`, which blocks DNS rebinding.
- The WebSocket accepts only local dev origins (add more with
  `MERV_ALLOWED_ORIGINS`).
- Remote use (`npm run remote`) keeps all of that: the bridge stays on
  loopback behind the interface server's `/bridge` proxy, the tailnet address
  is added to the origin allowlist explicitly, and Tailscale `serve` (not
  `funnel`) limits who can reach it to your own devices.
- `/ask`, the one entry point a Shortcut can use without a browser Origin, is
  absent unless `MERV_ASK_TOKEN` is set, and checks the token in constant time.
- `/file`, `/img` and `/media` validate the scheme, confine to allowed roots,
  resolve the real path, and refuse private and loopback addresses (SSRF guard).
- The tool gate (`decideTool`) is default-deny for effectful MCP tools.
- A `PreToolUse` hook enforces the tool policy on every call. File tools stay
  inside the workspace, the temp directory and `MERV_FILE_ROOTS`, and
  `WebFetch` cannot reach loopback, LAN or cloud metadata addresses.
- claude.ai account connectors stay out of the session unless
  `MERV_ACCOUNT_CONNECTORS=1`, and `MERV_MCP_SERVERS` narrows which
  `~/.claude.json` servers the agent gets.
- Session transcripts are written to `~/.claude/projects` only when
  `MERV_KEEP_TRANSCRIPTS=1`.
- `MERV_DISABLE` removes browser control, the camera or the interface tools
  entirely, and `MERV_CLAUDE_EXECUTABLE` can run the agent inside a sandbox
  wrapper.
- A strict CSP in `index.html`; model-authored panel HTML is sanitised.

---

## Credits & licence

MIT. MERV is derived from [JARVIS](https://github.com/adewaskar/jarvis) by
Aditya Dewaskar (MIT); see `LICENSE`.

The boot sound and any tracks in `public/audio/` ship with the project for the
demo. If you go on to monetise something built on this, clearing the rights to
that audio is your responsibility.
