# Changelog

All notable changes to Haul are listed here. Versions follow [Semantic Versioning](https://semver.org).

## [Unreleased]

### Added
- HTTP server on port 8910 with `GET /api/version`.
- `GET /api/drives`: internal storage, M.2 SSD, extended storage and USB drives that are mounted, with total and free space.
- `GET /api/games`: game folders (name and title ID from `sce_sys/param.json`), disk images (`.exfat`, `.ffpkg`, `.ffpfsc`) and `.elf` payloads in each drive's root and `homebrew` folder. Internal storage uses `/data` and `/data/homebrew`.
- `GET /api/size?path=`: total size of a listed item, without following links.
- `GET /api/icon?path=`: the game's `sce_sys/icon0.png`.
