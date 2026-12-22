```text
┌─ DUTYCAM ──────────────────────────────────────────────────────────┐
│                                                                    │
│   ● REC     Record. Review. Preserve.                              │
│                                                                    │
│   Body camera + evidence platform for FiveM · by Bonez Workshop    │
│   Standalone. No framework. No paid hosting. No fake footage.      │
│                                                                    │
└────────────────────────────────────────────────── v1.0.0 ──────────┘
```

DutyCam is two FiveM resources:

| Resource | What it does | Needs the other? |
|---|---|---|
| **`dutycam-core`** | The body camera: duty, power, manual and automatic recording, on-screen overlay, sounds, the in-game settings app, departments, profiles, permissions and the developer API. | No. It works alone. |
| **`dutycam-evidence`** | The evidence room: records the game view while a camera records, stores it on your server, and gives supervisors a library, a player, notes, tags, bookmarks, a chain of custody, retention and an audit log. | Yes, it needs `dutycam-core` to record. Without it, existing evidence stays browsable. |

It is a ground-up rebuild of *Bonez Bodycam* and *Bonez Bodycam Evidence*. Everything they did, DutyCam does too (see the [feature inventory](manual/feature-inventory.html)), without RageUI, Fivemanage, oxmysql or any roleplay framework.

---

## A shift, start to finish

This is what DutyCam looks like from the street. Our example officer, **Jordan Reyes** (LSPD, callsign 1A23), shows up throughout the manual.

```text
TIME   WHAT HAPPENS                       HOW                         DUTYCAM SAYS
─────  ─────────────────────────────────  ──────────────────────────  ─────────────────────────────
19:02  Jordan clocks in                   /dutycamduty lspd           On duty: LSPD
19:03  Camera powers on                   ]  (or automatically)       READY  · boot chime
19:41  ERS hands Jordan a callout         automatic trigger           ● REC  ERS callout
19:58  Shots fired on scene               automatic trigger           joins the same recording
20:06  Callout ends, 30 s stop delay      automatic                   Saved DC-20261221-7KQ2PF
20:10  Sgt. Moss opens the evidence room  F9  →  Library              custody log: "Opened"
20:12  Moss bookmarks 19:58, adds a note  viewer                      custody log: 2 entries
```

One recording, two triggers, every action logged. That is the whole idea.

---

## Pocket card

Cut along the dotted line. Every key can be rebound by players in **GTA Settings → Key Bindings → FiveM**, and every command name is configurable.

```text
┌ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┐
  KEY   ACTION                        COMMAND
  [     Open the DutyCam settings     /dutycam
  ]     Camera on / off               /dutycamtoggle
  F6    Start / stop recording        /dutycamrec
  —     Go on / off duty              /dutycamduty <department|off>
  F9    Open the evidence room        /evidence

  SERVER CONSOLE
        dutycamadmin status | stop <id> | camera <id> on|off | duty <id> <dept|off>
        dutycamevidence status | verify | retention | import-legacy
└ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┘
```

---

## The 60-second install

Unzip the download and copy its two resource folders, `dutycam-core` and `dutycam-evidence`, into your server's `resources` folder. Then:

```cfg
# server.cfg — order matters: core first
ensure dutycam-core
ensure dutycam-evidence

# Who may use it (full examples: FM-03 and appendix E in the Field Manual)
add_ace group.police dutycam.use allow
add_ace group.police dutycam.record allow
add_ace group.police dutycam.duty allow
add_ace group.police dutycam.department.lspd allow
add_ace group.admin  dutycam.admin allow
```

Then read **[FM-01 · First shift](manual/installation.html)**. It takes ten minutes and ends with a radio check that proves everything works.

---

## The Field Manual

Prefer turning pages? The whole manual also comes as a printed-style website. In the download, open **`Field Manual.html`**; in the source it lives in `docs/manual/`. Any browser, no server needed. It has search, a night shift mode, radio checks you can tick off, and it prints like a real manual.

Every document follows the same beat, so you always know where to look:

> **30-second briefing** → **On scene** (the steps) → **Radio check** (how to confirm it worked) → **Evidence locker** (honest limits) → **Next shift**

| Order | Document | Read it when… |
|---|---|---|
| FM-01 | [First shift: installation](manual/installation.html) | you are installing DutyCam |
| FM-02 | [The settings locker: configuration](manual/configuration.html) | you want to change how it behaves |
| FM-03 | [Who holds the keys: permissions](manual/permissions.html) | you are deciding who may do what |
| FM-04 | [Agencies: departments and service types](manual/departments.html) | you run more than one agency (you do) |
| FM-05 | [Camera faces: overlay profiles](manual/profiles.html) | you want a different look, logo or sound |
| FM-06 | [When the camera rolls: recording and triggers](manual/recording.html) | you want recordings to start by themselves |
| FM-07 | [The evidence room: user guide](manual/evidence-guide.html) | you are an officer or supervisor using the library |
| FM-08 | [The locker room: storage and retention](manual/storage.html) | you care about disk space and backups |
| FM-09 | [Mutual aid: ERS and Night Shifts](manual/integrations.html) | you use ERS or the Night Shifts MDT |
| FM-10 | [Dispatch channel: developer API](manual/api.html) | you are writing a resource that talks to DutyCam |
| FM-11 | [Transfer of custody: migrating from Bonez Bodycam](manual/migration.html) | you ran the old resources |
| FM-12 | [Case files: troubleshooting](manual/troubleshooting.html) | something is not working |
| FM-13 | [Ride-along questions: FAQ](manual/faq.html) | you have a quick question |
| FM-14 | [Exhibit list: what has been tested](manual/testing.html) | you want to know what is proven and what is not |
| FM-15 | [Measured, never guessed: performance](manual/performance.html) | you want numbers |
| FM-16 | [Threat briefing: security](manual/security.html) | you want to know how it resists abuse |
| FM-17 | [What the lens can't see: capture limitations](manual/capture-limitations.html) | video capture fails or you want the fine print |
| FM-18 | [Uniform code: design system](manual/design-system.html) | you are changing the interface |
| FM-19 | [Shift change: upgrading](manual/upgrading.html) | a new version is out |

Background reading: [Architecture](manual/architecture.html) · [Feature inventory](manual/feature-inventory.html) · [Dependency report](manual/dependency-report.html) · [Changelog](manual/changelog.html)

---

## What DutyCam will never do

- **Fake a recording.** If the game view cannot be captured, the item is saved as *Capture failed*, with the reason and all metadata. It never stores a placeholder video and calls it evidence.
- **Need a framework.** It contains no code for, and no reference to, any roleplay framework. An automated check enforces that before every release.
- **Phone home.** Video is stored on your server's disk. No paid hosting, no API keys, no outside services.
- **Delete quietly.** Every automatic and manual deletion is written to a hash-chained audit log. Items on legal hold cannot be deleted at all.

## Requirements

- An FXServer build with Lua 5.4 and server-side JavaScript (any current artifact).
- **OneSync** is recommended: it lets the server detect gunfire too (`weaponDamageEvent`), as a second source next to the client.
- **Video capture** depends on the player's game client. It is designed for the GTA V Legacy client; see [FM-17](manual/capture-limitations.html) before you promise video to your community.
- Optional: ERS (`night_ers`) and the Night Shifts MDT (`night_shifts_mdt`). Detected automatically, never required.

## Honest status

DutyCam's server logic, storage, recording pipeline and interface are covered by automated tests and were exercised in a real browser (see [FM-14](manual/testing.html) for the exhibit list). **It has not yet passed a full live FiveM test.** Its first live shift (21 December 2026, one officer) found and fixed two bugs, a darkened game view and a server crash when a video was opened, and then worked end to end: duty, overlay, recording, upload and playback. Anything that needs a second player, plus ERS, Night Shifts, restarts and crashes, is still to be checked live. Everything that only a running game can prove (natives, NUI inside the game, capturing the actual game view, ERS and Night Shifts payloads) is listed there, so you know exactly what to check on your first shift.

<sub>DutyCam by Bonez Workshop. "AXON-inspired" and "Motorola-inspired" describe layouts only; no real-world trademarks or logos are included. The DutyCam logo and the bundled camera logos were drawn by Bonez Workshop: Coil and CellTowa are brand names from the GTA universe, Alibyte is an original fan-made brand. See [FM-05](manual/profiles.html#about-the-bundled-logos).</sub>
