# Baby-Skink VS Code Plugin — Design Spec

Modelled on PlatformIO. A VS Code extension that gives Baby-Skink the full
embedded workflow — board, build, upload, monitor, emulator — inside the
editor, the way PlatformIO does for Arduino/ESP32/STM32. This is the
near-term IDE path for Baby-Skink; Skink Studio stays the post-v1 native
IDE, and this plugin must not duplicate work Studio will do later.

## The Skink / Baby-Skink problem (and the Go/TinyGo lesson)

Go and TinyGo both compile `.go` files, and VS Code's Go tooling can't tell
which toolchain a file belongs to. Users juggle settings, the language server
guesses wrong, and the two toolchains fight over the same file type.

Skink and Baby-Skink have the same shape of problem: both compile `.skink`
files, but they are different compilers with different capabilities.
Baby-Skink supports only a subset of Skink, and which subset depends on the
board. If the editor guesses from the file extension, it will get it wrong
the same way gopls does for TinyGo.

The fix is to make the **project file the source of truth**, not the file
extension and not per-file settings.

## Project file as source of truth

Every project declares its toolchain once, in `skink.toml` — one file,
sections, not multiple config files. A `[baby-skink]` section means this
folder is a Baby-Skink project; no `[baby-skink]` section means a host
Skink project. The section's presence is the declaration — no separate
`compiler` field needed.

```toml
[baby-skink]
board = "uno"             # selects the boardtoml
port = "/dev/ttyACM0"     # last used port
```

Rules:

- The extension reads `skink.toml` when a folder is opened and sets the
  active toolchain from whether a `[baby-skink]` section is present. No
  guessing, no per-file settings to juggle.
- With a `[baby-skink]` section, the board's boardtoml governs
  capabilities, memory, peripherals, and flash settings, and the compiler
  is the microcontroller one with the subset of Skink that board supports.
  Without the section, it is the host compiler with the full stdlib.
- The status bar always shows the active toolchain and board, e.g.
  `Baby-Skink: Uno` or `Skink`, so it is visible at a glance which
  compiler you are using. Clicking it opens the board/port picker.
- The language server (skink-lsp) is told which compiler and board are
  active, so it only offers the stdlib and symbols that target supports,
  and flags host-only features as errors in a baby-skink project.
- A folder with no `skink.toml` is treated as a plain Skink (host) project
  by default, or the extension offers to scaffold one (see below).
- Multi-root workspaces work: each folder declares its own compiler. A
  workspace can hold a Skink project and a Baby-Skink project side by side
  (DANI has host code and Arduino code), and each folder gets its own
  toolchain. This is the point the Go/TinyGo setup fails on — there the
  conflict is per-file and the tooling cannot tell; here it is per-project
  and declared in the manifest.

This is the same shape as PlatformIO's `platformio.ini`, where each
environment declares its platform, board, and framework. The Baby-Skink
equivalent is the `[baby-skink]` section in `skink.toml`.

## Features

### MVP

- **Board picker.** Lists boards from boardtoml (`--list-boards`), with
  `--board-info` shown for the selected board. Sets `board` in skink.toml.
- **Port picker.** Lists serial ports; sets the last-used port.
- **Build.** Runs the baby-skink CLI build for the selected board, producing
  the `.hex`. Output to the build log.
- **Upload / flash.** Runs the baby-skink CLI flash (avrdude) to the
  selected port. Board + port shown in the status bar.
- **Serial monitor.** Integrated terminal at the board's baud rate, with
  the board + port in the status bar.
- **Status bar.** Compiler, board, port — always visible, clickable to
  change.
- **Project scaffolding.** "New Baby-Skink project" creates `skink.toml`
  (with compiler + board), a starter `main.skink`, and the board selection
  step.

### Later phases

- **Emulator run mode.** "Run on emulator" uses the same `.hex` as flashing,
  driving baby-skink's simavr simulator (live UART, pin drive, ADC input).
  `.sim.toml` tests run from the Test view with inline PASS/FAIL.
- **Debugging.** Via the simavr gdb stub, once baby-skink exposes it.
- **Package management.** Via skink-scales, the Skink package manager,
  for board support packages and libraries. Not in the MVP.
- **Library manager.** Same as above — PlatformIO's library manager is the
  model, but it waits on skink-scales.

## Architecture

- The plugin is a VS Code extension (provisional id `baby-skink`). It
  declares `extensionDependencies` on `skink-vscode`, the Skink language
  extension, so it never reimplements syntax highlighting, completion, or
  diagnostics.
- It shells out to the `baby-skink` CLI binary for build, flash, board
  listing, and simulation. The CLI is the source of truth; the extension
  is a thin UI over it. No build or flash logic lives in the extension.
- It configures skink-lsp per the active compiler and board, so
  diagnostics and completion match the target.
- It does not bundle a compiler, a board database, or a serial library
  of its own — those come from the CLI and boardtoml.

## Relationship to Skink Studio

Studio is the post-v1 native GTK4 IDE. This plugin is the near-term path
for Baby-Skink development in VS Code. The board features in this plugin
(board picker, flash, serial monitor, emulator) are the same features
Studio's board phase would have built — if this plugin ships first, Studio
reuses the CLI and the `[baby-skink]` section mechanism rather than
rebuilding them. The Studio design doc should be updated to say so, and to
use the `[baby-skink]` section for the compiler/board info rather than a
separate `[studio]` section for the same thing.

## Open decisions

- Whether the plugin also handles plain Skink (host) projects, or only
  baby-skink ones, leaving host work to `skink-vscode` alone.
- Marketplace vs sideloaded distribution for the first version.
- Minimum baby-skink CLI version the plugin requires (the CLI must be
  stable first — this plugin waits on that, as the earlier MVP plan said).

## Decisions made

- **Config shape (Mark, 13 Dec 2026):** a `[baby-skink]` section in
  `skink.toml` — board, port, and anything else baby-skink needs lives
  there. One manifest file with sections, not multiple config files. The
  section's presence is what marks a folder as a Baby-Skink project.
- **Host-project UI (Mark, 13 Dec 2026):** the extension is Baby-Skink-first.
  Host Skink editing remains the responsibility of `skink-vscode`; the
  Baby-Skink status item is hidden outside `[baby-skink]` projects unless the
  user opts into `baby-skink.showHostStatus`.
- **Distribution (Mark, 13 Dec 2026):** the first artifact is a local,
  sideloaded VSIX. Marketplace publication is explicitly out of scope for the
  MVP.
- **CLI floor (Mark, 13 Dec 2026):** the extension requires baby-skink 0.2.0
  or newer because that release introduces project-manifest mode,
  `--list-ports`, `--print-module-home`, editor board metadata, and
  `--monitor`.
- **Serial implementation (Mark, 13 Dec 2026):** serial I/O lives in the
  baby-skink CLI's POSIX helper (`baby-skink-serial`); the extension opens
  the CLI monitor in an integrated terminal rather than using a TypeScript
  serial library.
