# Changelog

All notable changes to Haul are listed here. Versions follow [Semantic Versioning](https://semver.org).

## [Unreleased]

### Added
- Installed games in Games: store games and FPKGs in `/user/app` show with their name, version and icon under an Installed filter, without a Haul button since the console's database points at their files.
- Haul remembers where you were: the view, drive, folder, search and Files path live in the address, so a refresh or a bookmark lands in the same place.
- PS4 games: names and title IDs come from `sce_sys/param.sfo` when there is no `param.json`, so PS4 game folders show up in Games and CUSA folders get their names in Files. Installed PS4 games have only an `app.pkg`, so their name is read from the `param.sfo` stored unencrypted at the start of the package.

## [0.1.0] - 2026-12-03

### Added
- HTTP server on port 8910 with `GET /api/version`.
- `GET /api/drives`: internal storage, M.2 SSD, extended storage and USB drives that are mounted, with total and free space.
- `GET /api/games`: game folders (name and title ID from `sce_sys/param.json`), disk images (`.exfat`, `.ffpkg`, `.ffpfsc`) and `.elf` payloads in each drive's root and `homebrew` folder. Internal storage uses `/data` and `/data/homebrew`.
- `GET /api/size?path=`: total size of a listed item, without following links.
- `GET /api/icon?path=`: the game's `sce_sys/icon0.png`.
- UI at `/`: a tab per drive with its free space and usage bar, the drive's games with icon, title ID, kind and size (folder sizes load one at a time), and a filter by name or title ID.
- Move to drive: `POST /api/move?path=&dest=[&name=]` queues a move to any drive's root or `homebrew` folder, `GET /api/tasks` lists moves with progress and `POST /api/tasks/cancel?id=` stops one. Space is checked before anything is copied, a copy only replaces the source once it is complete, and same drive moves are a rename. In the UI, each game has a Move button with the destinations and their free space, a name clash offers a suggested new name, and running moves show progress with a Cancel button.
- Files view: `GET /api/files?path=` lists any folder on the console, read only, starting at `/`. Folders come first, links to folders can be opened, and folders named after a title ID show the game name from their own `param.json` or from `/user/appmeta`. In the UI, a Games / Files switch, a clickable path and a list with sizes and dates.
- New look: navy, steel and copper, with drives and their folders in a sidebar, games as cards with big icons (or a list, remembered per browser) and a search box.
- Haul to panel: slides in from the right, groups destinations by drive and shows how full each drive gets with a before and after bar. Closes on Esc, a click outside it, or when you switch drive or view. Running moves sit in a dock at the bottom right with progress bars.
- Media tab launcher: on start Haul adds a Haul tile (title ID `HAUL00001`) that opens the UI in the PS5 browser. An existing icon or name is kept.
- Browser tab icon: `/favicon.png` serves the tile's icon, stored once in the PS5 build.
- Files as columns: each folder you open adds a column, whole rows are clickable, Up and the path go back, arrow keys move around, and folders on game drives show their size (`GET /api/files/size?path=`, refused outside game drives).
