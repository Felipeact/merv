# Audio credits

Both tracks are by **Kevin MacLeod** (incompetech.com), licensed
**Creative Commons Attribution 4.0**. Free to use commercially — including in a
monetised YouTube video — provided the attribution below appears somewhere the
audience can see it (a description box is fine).

| File | Track | Used for |
|---|---|---|
| `ambient.mp3` | *Ossuary 6 – Air* | Low bed looping under the interface |
| `work.mp3` | *Mechanolith* | Rises while a tool is running |

## Attribution to paste into a video description

```
Music by Kevin MacLeod (incompetech.com)
  "Ossuary 6 - Air"   — Licensed under Creative Commons: By Attribution 4.0
  "Mechanolith"       — Licensed under Creative Commons: By Attribution 4.0
http://creativecommons.org/licenses/by/4.0/
```

## Why licensed library music

Commercial film and game scores are aggressively Content-ID'd on YouTube: using
one in a demo video means a near-certain claim, demonetisation, or a strike —
on a video whose whole point is to be seen. These tracks are cinematic, cleared
for reuse, and cost you a line of attribution instead.

## The start-up sound

There is no `boot-music.mp3`. The clip that was here came with the project
MERV was forked from and said that project's name. MERV now speaks his own
intro at start-up ("MERV online. All systems connected."), over the
synthesised boot cue. Drop a `boot-music.mp3` in here to add music under it;
make sure it has no voice in it saying another name.

## Replacing them

Drop in any MP3 with the same filename and it takes over — nothing in the code
references the track names. Other sources worth a look: incompetech.com (same
licence), Pixabay Music (CC0, no attribution at all), and the YouTube Audio
Library.

The short interface sounds — wake pips, tool ticks, the completion chime — are
not files. They're synthesised in Web Audio in `src/lib/sfx.ts`, so there's
nothing to download and nothing to credit. Drop `wake.mp3`, `listen.mp3`,
`tool.mp3`, `done.mp3` or `error.mp3` in here to override any of them.
