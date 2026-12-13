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

`[package].entry` remains the optional source entry point and defaults to
`main.skink`; project scaffolding respects an existing entry instead of
creating a second, unused source file.

The section's presence — not the `.skink` file extension — selects the
embedded toolchain. A nearer `skink.toml` without `[baby-skink]` shadows an
outer embedded project, so host tools and firmware can coexist in one
workspace.

## Features

- **New Baby-Skink Project** scaffolds `skink.toml` and a portable `std/io` hello example.
- **Select Board** lists boards with CLI-supplied vendor/MCU/flash metadata
  and writes `board` to `skink.toml`.
- **Select Serial Port** uses `baby-skink --list-ports`, supports manual device paths, and writes `port`.
- **Build Firmware** runs the project-mode CLI build; artifacts default to
  `.baby-skink/build/firmware` plus the board's artifact suffix.
- **Flash Firmware** runs `baby-skink --flash` in the project root.
- **Open Serial Monitor** opens an integrated terminal running
  `baby-skink --monitor` at the manifest's port and baud rate.
- The status bar shows board and port (or `no port`) for the active Baby-Skink project and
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

## Local installation order

The base Skink extension is not assumed to be available from the Marketplace.
For a local development install, install all three pieces explicitly:

1. Install the Baby-Skink CLI 0.2.0+ from its local archive, for example:

   ```sh
   bash /path/to/baby-skink/install.sh \
     --archive /path/to/baby-skink/dist/baby-skink-0.2.0-linux-x86_64.tar.gz \
     --prefix "$HOME/.local/baby-skink" --no-shell-rc
   ```

   Either put `$HOME/.local/baby-skink/bin` on `PATH` or set
   `baby-skink.cliPath` to `$HOME/.local/baby-skink/bin/baby-skink`.

2. Install the updated `skink-lsp` binary (the Baby-Skink project-aware
   implementation), for example:

   ```sh
   make -C /path/to/tools/skink-lsp install PREFIX="$HOME/.local/skink"
   ```

   Then either add `$HOME/.local/skink/bin` to `PATH` or set VS Code's
   `skink.lspPath` to `$HOME/.local/skink/bin/skink-lsp`. Alternatively set
   `skink.lspPath` directly to the freshly built `tools/skink-lsp/skink-lsp`
   binary.

3. Install both local VSIX files, base language support first:

   ```sh
   code --install-extension /path/to/tools/editors/skink-vscode/skink-lang-0.6.3.vsix
   code --install-extension /path/to/tools/editors/baby-skink-vscode/baby-skink-0.1.0.vsix
   ```

Do not rely on Marketplace dependency resolution for the local build; the
`extensionDependencies` relationship is satisfied because the base extension
is installed explicitly.

## Development

```sh
npm install
npm test
npm run package
```

The package script produces a local `.vsix`. The extension is currently
intended for local/sideloaded installation rather than marketplace
publication.
