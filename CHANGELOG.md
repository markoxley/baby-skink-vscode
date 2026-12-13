# Changelog

## 0.1.0

Initial local MVP release.

- Baby-Skink project detection from nearest `skink.toml` `[baby-skink]` sections, including host-manifest shadowing.
- Status-bar board/port state and compact configure menu.
- Board and serial-port pickers backed by `baby-skink --list-boards`, `--board-info`, and `--list-ports`, with manual port entry.
- Project-mode build, flash, and serial-monitor commands delegated to baby-skink 0.2.0+.
- Portable `std/io` new-project scaffold that does not overwrite existing files.
- Integration with the `skink-lang.skink-lang` 0.6.3 language-server API and warnings for older project-unaware language servers.
