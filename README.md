<div align="center">

[![mypreflight / transponder-app][banner]][homepage]

The desktop companion app for [**MyPreflight**][homepage] platform. App acts like an HTTP-based transponder, feeding
position from your flight simulator to our dedicated ADS-B receiver.

<a href="https://github.com/mypreflight/transponder-app/releases/latest">
  <img src="https://img.shields.io/badge/Download%20for%20Windows-2EA44F?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0iI2ZmZiI%2BPHBhdGggZD0iTTEyIDE3IDUgMTBoNFYzaDZ2N2g0ek00IDE5aDE2djJINHoiLz48L3N2Zz4%3D" alt="Download for Windows" height="46">
</a>

**One file. No installer. Windows x64.**

</div>

## About

**MyPreflight** is a briefing service and electronic flight board app for your virtual flights, providing you realistic
figures, checklists, procedures and data to perform your flight like a real pilots do. You can customize your
experience, integrate with SimBrief and other tools. Check out our homepage at [mypreflight.io][homepage].

**This module** is the part running on your PC. It does things, that our servers cannot:
- reads your aircraft position and feeds it to our service, so you see your flight progress anywhere you are,
- sets your Discord rich presence, so your friends can be briefed on the flight you are commencing,
- reads the ground services running on your aircraft from GSX Pro, if you have it,
- connects with your printer, allowing you to print flight documents with real hardware.

[![integrity][ci-badge]][ci-url]
[![release][release-badge]][release-url]
[![license][license-badge]][license-url]

### Built with

[![TypeScript][ts-badge]][ts-url]
[![Node.js][node-shield]][node-url]
[![Bun][bun-badge]][bun-url]

Two runtime dependencies: `node-simconnect` and `dotenv`. Discord's IPC, the tray
icon and the dashboard are written against the platform directly.

## Getting started

### Requirements for end user

- **Windows 10** or **Windows 11**
- **Microsoft Flight Simulator 2024**
- **Discord**, if you want rich presence
- A **MyPreflight** account

### Install

No installer, nothing to configure.

1. Download `mypreflight-transponder.exe` from the [latest release][release-url].
2. Put it in a folder of its own.
3. Start the simulator, and Discord if you use it.
4. Start the app by double-click. It opens MyPreflight in your browser: sign in
   there and approve the code the app shows.
5. Your flight is going to be tracked automatically! From now on, start it from
   the **MyPreflight Transponder** shortcut it puts on your desktop.

### Portable, and it stays that way

Everything the app writes lives in the folder the executable sits in, whichever
directory you happen to launch it from:

| File                            | What it holds                                                      |
|---------------------------------|--------------------------------------------------------------------|
| `session.secret`                | your refresh token, encrypted with Windows DPAPI, in a hidden file |
| `desktop-shortcut.placed`       | a hidden, empty marker: the desktop shortcut was put there once    |
| `simple-view.chosen`            | a hidden, empty marker: you switched to the simple view            |
| `mypreflight-transponder.log`   | the rolling log, capped at 5 MB plus one rotation                  |
| `log-DD-MM-YYYY-CALLSIGN.txt`   | everything the app logged while debug mode was on, see below       |
| `.env`                          | optional overrides, only if you write one                          |

Nothing goes to `%APPDATA%`, nothing goes into the registry and no service is
registered. The one thing outside the folder is the **MyPreflight Transponder**
shortcut on your desktop. Deleting the folder and that shortcut uninstalls the
app.
Carry the folder on a stick if you like; the session is the one thing that does
not travel, because DPAPI ties it to the Windows account that signed in, so on a
different machine the app simply asks you to sign in again.

If the folder cannot be written to — `C:\Program Files`, a read-only stick, a
locked share — the app says so on the dashboard and runs anyway, without a log
and without remembering the session. Move it somewhere you own, or point
`DATA_DIR` at a folder you can write to.

### The desktop shortcut

The first time the app starts, it puts a **MyPreflight Transponder** shortcut on
your desktop. Each time it starts after that, it makes sure the shortcut opens
the newest version you have started, so once you have started an update, the
shortcut opens it from then on:

- a newer version started from anywhere takes the shortcut over;
- an older version started by hand leaves it alone, unless the file the shortcut
  opens is gone;
- a shortcut you deleted stays deleted, and one of the same name that the app
  did not make is never touched.

Set `DESKTOP_SHORTCUT=false` to keep the app off your desktop altogether.

### Updates

The app asks GitHub for the newest release every 15 minutes and tells you when
it finds one:

```
  ^ update — v0.12.0 is out — press [u] to save it to your Downloads folder
```

Press `u` and it downloads that release into your Downloads folder as
`mypreflight-transponder-0.12.0.exe`, next to whatever is already there rather
than over it, and checks the download against the checksum GitHub publishes
before keeping it. Then quit the app and swap the executable for the new one —
it never replaces itself while running, and never restarts on its own.

Move the new file into the app's folder and start it once: the desktop shortcut
follows it, and your session and log stay where they are. Starting it straight
from Downloads works too, and the shortcut follows it there, but Downloads then
keeps its own session, so the app asks you to sign in once more.

For an unattended machine, `mypreflight-transponder.exe --download-update` does
the same thing and exits: nothing to download, or the path it wrote.

## Usage

Start a flight in the platform first. The callsign comes from that flight, so
nothing is published without one.

The dashboard opens with who is signed in, the app's version and one line on
everything it talks to: the simulator, MyPreflight's tracker, the ADS-B receiver
and Discord. A filled dot means connected; anything else says what is wrong with
a shape you can read without colour. Below it the transponder reads like the face
of one, then comes the current flight with what Discord shows, and the ground
services while GSX works your aircraft. The keys sit on the bottom row of the
window, and the log, when it is open, fills the space in between.

```
  MYPREFLIGHT · transponder                               Rick Doe · v1.10.0
  ● sim   ● tracker 3.108.0   ● adsb 1.2.9   ● discord           presence on

╭─ XPNDR ────────────────────────────────────────────────────────────────────╮
│ AAL4908     2000       MODE C     N720AN    0 kt    12:41:10z              │
│ callsign    squawk    mode        tail      GS      last report            │
╰────────────────────────────────────────────────────────────────────────────╯
╭─ FLIGHT ───────────────────────────────────────────────────────────────────╮
│ AAL4908   BOS → PHL                                                        │
│ airframe B77W   tail N720AN                                                │
│ discord  Boston (BOS) -> Philadelphia (PHL) · Boarding, takeoff at 13:15 … │
╰────────────────────────────────────────────────────────────────────────────╯
```

Press `v` for the simple view: the wordmark and the four readings a transponder
shows, nothing else. Anything you have to act on, such as a sign-in code or a
fault, still appears below them. The app remembers the view you chose for the
next start.

```
  MYPREFLIGHT · transponder                                          v1.10.0

  CALLSIGN    AAL4908
  SQUAWK      2000
  MODE         MODE C
  TAIL        N720AN
```

### Signing in

The app signs in through your browser, with whatever you use on the website:
your password, Google or Discord. When it has no session, it shows a short code
and opens the MyPreflight page for it:

```
Sign in to MyPreflight in your browser.

  Open  https://mypreflight.io/activate
  Code  BCDF-GHJK

Approve only if the browser shows the same code. Ctrl+C cancels.
```

Check the page shows the same code, then approve. The app picks the session up
within a few seconds and never sees your password. If the browser does not open,
go to the address yourself and enter the code. A code lasts ten minutes; when it
runs out, press Enter for a new one.

Once signed in, the app keeps the session in the Windows credential store and
renews it on its own. Signing out with `s` ends the session on MyPreflight too.
If the session ever ends, for example after you change your password, the
dashboard says so and `s` starts a new browser sign-in.

### Ground services, if you have GSX

If [GSX Pro][gsx-url] is running, the app reads the turnaround from it and shows
what is happening on the dashboard: who is boarding, how many are aboard, how the
holds are filling, how much fuel has gone in.

```
╭─ GROUND ───────────────────────────────────────────────── KBOS · Gate B30 ─╮
│ catering    DONE                                                           │
│ refueling   RUNNING            9840 kg loaded                              │
│ boarding    RUNNING  ███░░░░░  112/296 pax · bags 40%                      │
│ jetway      DONE               docked                                      │
╰────────────────────────────────────────────────────────────────────────────╯
```

It is entirely optional and it reads only — nothing is ever sent to GSX, and no
service is requested, bypassed or cancelled on your behalf. If GSX is not
installed the box simply never appears and nothing reports a fault.

With the GSX integration turned on in your MyPreflight settings, the app also
acts on what it reads: when you request boarding through GSX on a checked-in
flight, it starts boarding in MyPreflight, and when you request deboarding once
you have reported on block, it starts offboarding, then finishes it when GSX
completes deboarding. Boarding and deboarding each have their own switch, and you
can still do any of these steps yourself. Finishing boarding stays with you,
because it needs your final loadsheet.

With the integration on, the app also shares the progress of boarding and
deboarding with MyPreflight, so your briefing shows it live: passengers aboard or
off, bags, and each hold with its cargo train's trip, exactly as GSX counts them.
A change such as GSX starting or completing the service goes out straight away,
the counts every few seconds. With the integration off, nothing is shared.

The app looks for GSX on this machine every twenty seconds, so starting GSX after
the app, or restarting it mid-flight, is picked up on its own. It needs a GSX new
enough to advertise its service feed. One that answers without the feed, or
without saying hello, is reported as such, and the app asks again twenty seconds
later, so a GSX still loading is picked up once it offers the feed.

Set `GSX_ENABLED=false` to switch the whole thing off, or `GSX_HOST` and
`GSX_PORT` if GSX runs on a different machine from the app.

### The transponder switches itself

It looks up your current flight the moment it starts, and follows that flight
through the platform from then on:

| The flight reports  | The transponder |
|---------------------|-----------------|
| boarding started    | `MODE C`        |
| on block            | `STBY`          |

It comes up in `STBY` and stays there until boarding starts, so it never
publishes a position for a flight that has not begun. Start it mid-flight and
it arms itself straight away rather than waiting for the next boarding — the
flight is already under way. Between those two edges the switch is yours:
press `t` and it stays where you put it until the flight reaches the next edge.

Reports go out every ten seconds, and every thirty above 10,000 ft, where a
position a few seconds old is a position a few miles out either way. Takeoff and
touchdown are always published on the second they happen.

### Keys

| Key   | What it does                                                                      |
|-------|-----------------------------------------------------------------------------------|
| `s`   | sign in through the browser, or sign out; refused while the transponder transmits |
| `esc` | stop waiting for a browser sign-in                                                |
| `t`   | switch the transponder between `MODE C` and `STBY` by hand                        |
| `c`   | publish under a callsign you type, rather than the flight's                       |
| `r`   | read the current flight again, without waiting for the poll                       |
| `d`   | turn debug mode on or off                                                         |
| `v`   | switch between the full dashboard and the simple view                             |
| `u`   | download a newer release, when there is one                                       |

### Debug mode

Press `d` and the app opens its log on the dashboard and writes every line it
logs, debug detail included, to a text file beside the executable named after
the day and the flight, such as `log-12-12-2026-LH433.txt` for LH433 on
12 December 2026. The file starts with what the app logged earlier in the run, so
a problem that began before you pressed `d` is in it too. With no flight yet the
callsign reads `no-flight`, and a new flight or midnight starts a new file. The
log's heading names the file while debug mode is on (the simple view names it
above the keys); press `d` again to stop.

In debug mode the GSX lines say what GSX offered when the app connected, every
snapshot and change it sent, and why the app did or did not start boarding or
deboarding. Send the file along with a bug report. Tokens are redacted the same
way as in the everyday log.

## Development

Needs Node 26. Both local sockets are reachable from macOS, so no Windows machine
is needed day to day.

### Layout

Four layers, and a file at the top that knows all of them. What a file may import
runs downward only — `main.ts` is the exception, because building the object graph
is what it is for.

```
src/
  main.ts           composition root: reads the config, wires everything, starts the loops
  domain/           the rules, and nothing that talks to anything: callsign, squawk,
                    report cadence, the flight phases that arm the transponder
  application/      the use cases: both feeds, sign-in, the updater, the supervisor
                    that restarts them, and the status registry they all report into
    ports/          what the use cases need, in their own words — an interface per
                    collaborator, and the error types the outcomes are branched on
  infrastructure/   everything outside the process, grouped by what it talks to —
                    mypreflight/  adsb/  github/  sim/  discord/  platform/  config/
  presentation/     the two things a pilot looks at: tui/ and tray/
  integration/      tests that span the layers, against stub services over real HTTP
```

Imports run downward only, and the adapters reach the core through `application/ports`
rather than the use cases directly — `src/architecture.spec.ts` walks the tree and fails
the suite on anything that does not.

Tests sit beside what they test, so `domain/rate-policy.ts` is covered by
`domain/rate-policy.spec.ts`.

```bash
npm install
npm test           # unit and integration tests
npm run lint       # biome
npm run typecheck
npm start          # needs the environment in .env.example
npm run build:exe  # single Windows executable, needs bun

npx ts-node src/main.ts --print-frame   # the dashboard, drawn without a simulator
E2E_API_BASE_URL=http://localhost npm test -- -t 'running MyPreflight API'
```

The last line runs the sign-in end to end against a MyPreflight API you have
running locally with its seed data: it approves its own code as the seeded cabin
crew user. Without `E2E_API_BASE_URL` those tests are skipped.

Under `ts-node` the app has no executable to sit beside, so it keeps its state
in the working directory. `DATA_DIR` overrides that in either case, and expands
`%WINDOWS_STYLE%` variables.

## Contact

My name is Oskar, an experienced programmer, cybersecurity enthusiast, and conference speaker from Poland. Feel free to
contact me via the platforms below:

<div align="center">

[![LinkedIn][linkedin-badge]][linkedin-url]
[![GitHub][github-badge]][github-url]
[![Website][web-badge]][web-url]

</div>

## License

A public domain under the [Unlicense][license-url]. Do what you want with it. I am an experienced software engineer, but
I am not connected anyhow with the airline industry. This project is created for educational purposes only and should
not be used for real-world aviation operations.

[linkedin-badge]: https://img.shields.io/badge/Oskar%20Barcz-0A66C2?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0iI2ZmZiI%2BPHBhdGggZD0iTTIwLjQ1IDIwLjQ1aC0zLjU1di01LjU3YzAtMS4zMy0uMDMtMy4wNC0xLjg1LTMuMDQtMS44NSAwLTIuMTQgMS40NS0yLjE0IDIuOTR2NS42N0g5LjM1VjloMy40MXYxLjU2aC4wNWMuNDgtLjkgMS42NC0xLjg1IDMuMzctMS44NSAzLjYgMCA0LjI3IDIuMzcgNC4yNyA1LjQ2djYuMjl6TTUuMzQgNy40M2MtMS4xNCAwLTIuMDYtLjkzLTIuMDYtMi4wNiAwLTEuMTQuOTItMi4wNiAyLjA2LTIuMDYgMS4xNCAwIDIuMDYuOTMgMi4wNiAyLjA2IDAgMS4xNC0uOTMgMi4wNi0yLjA2IDIuMDZ6bTEuNzggMTMuMDJIMy41NlY5aDMuNTZ2MTEuNDV6TTIyLjIzIDBIMS43N0MuNzkgMCAwIC43NyAwIDEuNzN2MjAuNTRDMCAyMy4yMy43OSAyNCAxLjc3IDI0aDIwLjQ1QzIzLjIgMjQgMjQgMjMuMjMgMjQgMjIuMjdWMS43M0MyNCAuNzcgMjMuMiAwIDIyLjIzIDB6Ii8%2BPC9zdmc%2B&logoColor=white
[linkedin-url]: https://www.linkedin.com/in/oskarbarcz
[github-badge]: https://img.shields.io/badge/@oskarbarcz-181717?style=for-the-badge&logo=github&logoColor=white
[github-url]: https://github.com/oskarbarcz
[web-badge]: https://img.shields.io/badge/barcz.me-4A5568?style=for-the-badge&logo=googlechrome&logoColor=white
[web-url]: https://barcz.me

[gsx-url]: https://www.fsdreamteam.com/products_gsxpro.html
[banner]: .github/assets/background.png
[homepage]: https://mypreflight.io
[ci-badge]: https://img.shields.io/github/actions/workflow/status/mypreflight/transponder-app/integrity.yaml?branch=main&style=for-the-badge&label=integrity
[ci-url]: https://github.com/mypreflight/transponder-app/actions/workflows/integrity.yaml
[release-badge]: https://img.shields.io/github/v/release/mypreflight/transponder-app?style=for-the-badge
[release-url]: https://github.com/mypreflight/transponder-app/releases/latest
[license-badge]: https://img.shields.io/github/license/mypreflight/transponder-app?style=for-the-badge
[license-url]: https://unlicense.org
[node-shield]: https://img.shields.io/badge/Node.js-339933?style=for-the-badge&logo=nodedotjs&logoColor=white
[node-url]: https://nodejs.org
[ts-badge]: https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white
[ts-url]: https://www.typescriptlang.org
[bun-badge]: https://img.shields.io/badge/Bun-000000?style=for-the-badge&logo=bun&logoColor=white
[bun-url]: https://bun.sh
