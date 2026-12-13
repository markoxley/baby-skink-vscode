# Baby-Skink Embedded Tools

A VS Code extension for the Baby-Skink embedded workflow: board selection,
firmware builds, flashing, and serial monitoring without duplicating the
language support already provided by the Skink extension.

The extension is intentionally a thin UI over the `baby-skink` CLI. Board
metadata, compile rules, flash commands, serial-port discovery, and serial
monitor behavior all come from the CLI.

## Requirements

- `baby-skink` **0.2.0 or newer** on `PATH`, or configured with
  `baby-skink.cliPath`.
- The `skink-lang.skink-lang` VS Code extension. This extension declares it
  as a hard dependency and uses its language-server API for embedded
  completion and diagnostics.

## Project model

A Baby-Skink project is declared by the nearest `skink.toml` containing a
`[baby-skink]` section:

```toml
[baby-skink]
board = "arduino/uno"
port = "/dev/ttyACM0"
baud = 115200
```

The section's presence — not the `.skink` file extension — selects the
embedded toolchain. A nearer `skink.toml` without `[baby-skink]` shadows an
outer embedded project, so host tools and firmware can coexist in one
workspace.

## Features

- **New Baby-Skink Project** scaffolds `skink.toml` and a blink example.
- **Select Board** lists boards with CLI-supplied vendor/MCU/flash metadata
  and writes `board` to `skink.toml`.
- **Select Serial Port** uses `baby-skink --list-ports` and writes `port`.
- **Build Firmware** runs the project-mode CLI build; artifacts default to
  `.baby-skink/build/firmware` plus the board's artifact suffix.
- **Flash Firmware** runs `baby-skink --flash` in the project root.
- **Open Serial Monitor** opens an integrated terminal running
  `baby-skink --monitor` at the manifest's port and baud rate.
- The status bar shows board and port for the active Baby-Skink project and
  opens the configuration picker when clicked.

## Commands

All commands are prefixed with `Baby-Skink:` in the command palette:

- `Baby-Skink: New Baby-Skink Project`
- `Baby-Skink: Select Board`
- `Baby-Skink: Select Serial Port`
- `Baby-Skink: Configure Board and Port`
- `Baby-Skink: Build Firmware`
- `Baby-Skink: Flash Firmware`
- `Baby-Skink: Open Serial Monitor`

## Settings

- `baby-skink.cliPath` — explicit path to the CLI. If empty, the extension
  searches `PATH` and common install locations.
- `baby-skink.showHostStatus` — show a host-Skink status item outside
  Baby-Skink projects. Defaults to `false`; embedded projects always show
  their status.

## Development

```sh
npm install
npm test
npm run package
```

The package script produces a local `.vsix`. The extension is currently
intended for local/sideloaded installation rather than marketplace
publication.
