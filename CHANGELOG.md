# Changelog

All notable changes to Haul are listed here. Versions follow [Semantic Versioning](https://semver.org).

## [2.4.3] - 2026-12-26

### Fixed
- Haul closed as soon as it was loaded on firmware 14.23, 14.40 and 14.42. It's now built with a PS5 SDK that knows them.

## [2.4.2] - 2026-12-22

### Fixed
- Games and apps uploaded, restored or moved out of the library to internal storage or the M.2 didn't launch, because their files had no execute permission. Copies made before this version need uploading again, or a move to a USB drive and back.

## [2.4.1] - 2026-12-22

Released without its fix by mistake. Use 2.4.2.

## [2.4.0] - 2026-12-22

### Added
- Upload and Restore offer Replace, Keep both or Cancel when the name is taken, for files and folders alike. Replace uploads the new copy first and swaps it in only once it's complete, so a cancel or failure leaves the old one untouched, and a start after a crash mid-swap puts the old copy back or finishes the job. It needs room for both while it uploads, and it's refused for the running game and a game with languages waiting for Confirm. Keep both uses the next free name, such as "Game (2)".

### Changed
- A restore's tar may hold its one folder under any name. The folder is named by the restore, so Keep both can restore a backup as "Game (2)".

## [2.3.0] - 2026-12-20

### Added
- Upload folder in Files sends a whole folder from your device, such as a homebrew app for `/data/homebrew`. It comes in like a restore: checked for its name and space before any data is sent, unpacked on the way in and put in place once complete. Upload is now Upload file. Empty folders inside it don't come along.

## [2.2.0] - 2026-12-17

### Added
- Reclaim lists installs not played in the last month, biggest first, each with Uninstall. It uses the console's own uninstall call, keeps the saves, removes the title's empty app folders and says where to reinstall from. Park .pkg hauls the game's .pkg to the library first.
- Install on a game's .pkg, on a console drive or in the library, through the console's own installer reading a link Haul serves. It checks the space first (the package on Internal or the M.2, with 3 GB left on Internal), refuses DLC, updates, the running game and a version already installed, and follows the bytes served in the dock. Quit and Update wait for it.
- Once a console drive's .pkg is installed, Haul offers to keep it, haul it to the library or delete it, so a loader doesn't play the .pkg instead of the install.

## [2.1.0] - 2026-12-17

### Changed
- The library lists again when its drive opens, when the page comes back into view and every 30 s while it's open in Games, so games added on the PC or NAS show up without a reload.
- Share calls wait up to 30 s for a sleeping NAS instead of 10. A first library load still waiting after 3 s says "Waking the NAS. This can take up to 30 seconds." and Test and Save say the same.
- RELEASE_CHECKLIST.md checks a move to the library and back.

### Fixed
- A game is measured again when any task on it or inside it ends (move, copy, delete, restore, languages, Put back, Confirm), so its size is right after removing its languages.

## [2.0.0] - 2026-12-16

### Added
- The PC or NAS library: one SMB share on a PC or NAS, added with an address, share, user and password and shown as one more drive. Its games list with their names (a folder's param.json or a package's header), icons and sizes, read over the share. The password is kept in `/data/haul/library`, never sent back and hidden from Files.
- Moves to and from the library's top folder, as safe as any move: copied into a hidden `.haul-` folder, renamed into place, then the original is deleted. A cut network leaves the game where it was.
- Set up this PC: a script Haul serves that sets up Windows sharing in one run (a local user, one shared folder, port 445 on private networks) and shows the four values to type in. Saved as the undo name it takes it all back. In English and Spanish.

## [1.2.0] - 2026-12-15

### Added
- Icon only buttons show their name on hover, the same name screen readers hear, and a line under the Games toolbar says what the active sort does.
- Screen readers read the page in the picked language and hear when a task finishes or fails, with the reason.
- Info lists an LZ4 packed game's languages, read from `ampr_assets.index`. Removing them comes later.

### Changed
- Tab stays inside an open dialog, and closing it gives focus back to what opened it.
- Haul and Delete on the running game stay focusable and say "Close the game first" on screen instead of only on hover.

## [1.1.0] - 2026-12-14

### Added
- Spanish. Haul starts in the browser's language (the PS5's follows the console), and English · Español under the version line switches it and remembers the pick.
- RELEASE_CHECKLIST.md, the console checks before each release, and Linux tests for a copy that fails partway.

### Fixed
- The running game is found by its path when its title ID doesn't match the loader's list, so its other copies can be moved or deleted while it runs.

## [1.0.1] - 2026-12-14

### Fixed
- Deleting a loader's copy of a game that's also installed no longer uninstalls the installed game. Haul now only removes a game's tile when the console's own records say a loader added it.
- List view gives every game name room at any window size. Each row is the name, then one line with the drive, title ID, version, size and play times, and copies elsewhere say "Also on".

## [1.0.0] - 2026-12-13

Haul is out of beta.

### Added
- Games show how long you played them, read from the console's own records, and Sort by time played puts the least played first. It only counts play on this console since the game was installed, and games run from a folder or image through a loader show none.
- Quit Haul at the bottom of the sidebar stops Haul, so it doesn't sit in memory while you play. It waits while a move or copy runs.
- `playTime` in GET /api/games, and POST /api/quit.

### Fixed
- Last played now uses the date you really played a game. A game a loader only registered no longer shows one.

## [0.8.2] - 2026-12-13

### Added
- Games show when you last played them, read from the console's own records, so you can spot what you haven't touched in months.
- Sort by last played in Games puts the games you haven't played longest first.
- Reclaim's duplicates say when the game was last played.
- `lastPlayed` in GET /api/games.

## [0.8.1] - 2026-12-13

### Added
- Every drive, next to the Files search box, searches all your game drives at once and opens the folder of the result you pick.
- What's new ends with a line asking for a star on GitHub, and the README shows the PS5 firmware Haul is tested on.
- GET /api/files/search.

## [0.8.0] - 2026-12-12

### Added
- Play starts a game from Haul for whoever is signed in on the console. An installed game has it on its card, and the copy a loader mounted has it in its Haul to panel. Another copy's panel says which one the home screen plays.
- Play asks before it closes a game that's already running.
- A copy no loader has picked up yet, like one just moved, waits in its panel and shows Play once the loader lists it.
- A game that won't start says why, with the console's code and a link to its console log.
- POST /api/play, and `loader` in GET /api/games.

### Fixed
- Closing a dialog over the Haul to panel no longer leaves the page's lists unable to scroll.

## [0.7.1] - 2026-12-12

### Added
- Remove languages works on plain game folders. Their language files only move aside, so it needs no free space. A plain folder holding pack files is refused.
- Reclaim lists the games whose languages free at least 100 MB, biggest first, with Remove languages, and the games with removed languages waiting, with Put back and Confirm. Both count in the drive chips.
- Removed languages whose game folder is gone show under Leftovers, and Delete there confirms them.
- Remove languages, Info and Reclaim say to start the game once before Confirm.

### Changed
- GET /api/files/languages answers `packing` (plain, zstd or lz4) instead of `lz4` and `zstd`.
- Info says "none in files of their own" when no language has files.
- The README shows what Haul does today.

### Fixed
- The checkboxes in Remove languages no longer stretch over each other.

## [0.7.0] - 2026-12-11

### Added
- Info on a game folder lists the languages it declares, and any it holds without declaring, with the space each one's files take, packed zstd files included.
- Remove languages, in Info for zstd packed games, writes the game's packs again without the languages you untick. The old files are kept aside until you confirm, which frees the space, or put them back. The default and the console's language always stay.
- GET /api/files/languages, and POST /api/files/languages/remove, restore and confirm.

### Fixed
- A move that the drive turns into a copy now checks the space first and shows its progress.
- Delete no longer says done when some files were left behind.
- The list view fits a phone's screen.

## [0.6.6] - 2026-12-10

### Added
- Reclaim lists what's left of games that are gone and deletes each in one press: home screen tiles of games whose files are gone, and empty app folders and pictures the console kept. Never installs, app tiles, the running game or system apps.
- GET /api/leftovers and POST /api/leftovers/clean.

## [0.6.5] - 2026-12-09

### Added
- Delete in Games and Reclaim removes the last copy of a game a loader registered together with its home screen tile, app folder and appmeta, through the console's own uninstall call. Saves stay. Delete in Files is unchanged.

## [0.6.4] - 2026-12-08

### Added
- Console log, at the bottom of Haul to, opens the Log searched for the game's title ID, or a payload's file name.
- Haul's log gets a line for each new folder, rename and update it starts, and the loader's answer whenever it changes.

## [0.6.3] - 2026-12-08

### Added
- Report a bug has a Log view: Haul's log and the console log merged by time, with search. Haul reads the console log every 20 s, stamps each line when it first sees it and keeps the newest 1 MB in memory. Bug reports still never include console lines.
- GET /api/log serves all of Haul's log and GET /api/klog the console lines Haul kept.

## [0.6.2] - 2026-12-08

### Added
- The Reclaim view lists games kept in more than one place and lets you delete the copies that can go. Installed, running and loader mounted copies stay, and when every copy could go, the newest one is kept. Drive chips show how much can go on each drive, and L1 and R1 switch them.
- /api/games marks the copy a loader mounted with `mounted: true`.

## [0.6.1] - 2026-12-08

### Added
- A Size sort in Games puts the biggest games first, kept in the URL. Games still being measured go last.
- Delete next to Haul on every game but installed ones. It asks first, with the loader warning, and runs through the task queue. It's off for the running game.

## [0.6.0] - 2026-12-07

### Added
- Disk images a loader registered show their game's name, version and icon in Games. PS4 images keep their file name.

### Fixed
- A game installed on the console was hidden whenever a folder or image of the same game was listed. It now shows as a second copy, with Also on.

## [0.5.4] - 2026-12-07

### Added
- Info in Files works on packages and disk images, wherever they are. A package shows its game name, title ID and version from its header, an image the title ID in its file name, and both their size.

## [0.5.3] - 2026-12-07

### Added
- Restore in the Games toolbar brings a backup back from the PC or phone the browser runs on, into a drive folder picked with the space left after. A folder backed up as a tar comes back as that folder, unpacked on the console as it arrives, and a name clash or a full drive is refused before any data is sent. A restore that doesn't finish deletes its half folder. Images and packages upload as themselves. Hidden in the PS5's browser.

## [0.5.2] - 2026-12-07

### Fixed
- Downloading while an upload ran stopped the upload in some browsers (Edge). Downloads now open without leaving Haul's page, and a download that fails shows why.

### Changed
- While a page sends an upload, closing or reloading its tab asks first.
- A game being moved or deleted, anything inside it, the folder holding it and a task's destination can't be downloaded until the task ends, and Files and This device grey them out meanwhile. A copy's source still downloads. Renaming or deleting something inside a folder a task uses is refused too.

## [0.5.1] - 2026-12-07

### Added
- Upload in Files sends a file from the PC or phone the browser runs on into the open folder. It runs as a task in the dock, with speed, time left and Cancel. A cancel, a failure or a lost connection deletes the half file, and the next try starts over. Hidden in the PS5's browser.
- The sidebar shows which version of Haul runs, test builds included.
- Packages show their game name in Files, as in Games.

### Known issues
- In some browsers, starting a download while an upload runs stops the upload.

## [0.5.0] - 2026-12-07

### Added
- This device in the Haul to panel backs a game up to the PC or phone the browser runs on. Images, packages and payloads download as the file itself, folders as one tar. The browser can pause and resume it. Hidden in the PS5's browser, which can't save files.

## [0.4.1] - 2026-12-06

### Changed
- While a newer Haul is out, the sidebar hides What's new, so the running version's notes aren't mistaken for the new version's.

## [0.4.0] - 2026-12-06

### Added
- The game the console is running reads Playing on its card. Moving, renaming or deleting it, anything inside it or a folder that holds it is refused until the game is closed. Copying it still works. The label follows the console without a reload.
- An Update button under the "Haul X is out" notice: Haul asks the payload manager to update it from the source it was installed from, then starts the new version, which replaces the old one.
- The task dock shows speed and time left for copies and moves between drives.
- A console notification when a move, copy or delete ends, with the reason in plain words when it fails.
- Search in Files filters the deepest open folder by file name or game name.
- Info in Files shows a folder's size, file count and, for a game, its name, title ID and version.

### Changed
- After a task only moved or new games are measured again.
- The Haul to panel measures a game whose size isn't known yet before its destinations can be picked.

## [0.3.3] - 2026-12-06

### Fixed
- The new version notice in the PS5's browser says to update from the payload manager instead of linking to the GitHub release, which the console can't use.

## [0.3.2] - 2026-12-06

### Added
- Type chips in Games (Folders, Images, Packages, Installed, Payloads) that combine with the sidebar folder and the search, kept in the URL.
- Format badges on game cards: exFAT, FFPKG, FFPFS, FFPFSC and PKG from the file, Plain, LZ4 or ZSTD for game folders.
- Duplicate games: a game whose title ID is listed more than once shows where the other copies are, with their versions. DLC and update packages don't count.
- Pinned folders in the sidebar, by folder name with the drive under it. Pressing one opens Files there, from Games too, and keeps what's copied.
- A What's new dialog once after each update, and a What's new link under Report a bug. The notes come from `release-notes.txt`, which is also the release's tag message.

### Changed
- Installed moved from the sidebar folders to the type chips.
- Sidebar folder buttons and type chips are 44 px tall, and badges keep their case (exFAT).

## [0.3.1] - 2026-12-05

### Added
- Every release now includes a payload manager source. Add `https://github.com/Dang3rZone/Haul/releases/latest/download/payloads.json` to a payload manager that takes custom sources, and it offers each new Haul as an update, with its icon.
- `.ffpfs` disk images are listed in Games.
- PS4 update packages show as Update instead of looking like a second copy of the game.

## [0.3.0] - 2026-12-05

Public beta.

### Added
- Packages (`.pkg`) in Games: PS5 and PS4 packages and DLC, named from their own `param.json` or `param.sfo`, with title ID, version and icon read from the package header without touching the rest of the file.
- `etaHEN/games` folders are scanned on every drive, next to the root and `homebrew`.
- Controller: O goes back inside Haul (closes a dialog, cancels a pending copy, goes up a Files column, returns to Games) and L1 and R1 switch drives.
- Pinned destinations in Files: pin the folders you use most and paste into them with one press. Pins are shared by every browser.
- A warning before moving or deleting a game a loader registered, since its tile stops working until the loader registers it again.
- Report a bug: a diagnostics report (version, firmware, loader, drives and the last lines of Haul's log) ready to copy into the new bug report template. Haul logs every task, start and refused or failed action to `/data/haul/log`.
- A notice when a new version of Haul is out.
- Versions for game folders and packages, and icons for installed PS4 games from their `app.pkg`.

### Changed
- Installed only lists folders with an `app.pkg`, which every real install has. Empty folders the console leaves on other drives, leftovers and the stubs of mounted packages are left out.
- Game cards show the title ID on its own line and Version and Size as labelled rows.
- Moves: the worker gets its own 64 KB stack, folders are walked without recursion, and a file of 4 GB or more is refused before copying to a FAT32 drive.
- Hidden copies are named after the task, so names up to 255 bytes copy and move.
- A size that couldn't be measured shows as unknown instead of a partial count.
- Bug reports labelled needs info get a reminder after a week and close after two.

### Fixed
- Empty installed folders showed as second copies of 0 B.
- Copies failed for names over 249 bytes.
- Files kept a moved item selected after its move finished.
- L1 and R1 sometimes didn't switch drives right after loading.

## [0.2.0] - 2026-12-04

### Added
- Installed games in Games: store games and FPKGs in `/user/app` show with their name, version and icon under an Installed filter, without a Haul button since the console's database points at their files.
- Haul remembers where you were: the view, drive, folder, search and Files path live in the address, so a refresh or a bookmark lands in the same place.
- PS4 games: names and title IDs come from `sce_sys/param.sfo` when there is no `param.json`, so PS4 game folders show up in Games and CUSA folders get their names in Files. Installed PS4 games have only an `app.pkg`, so their name is read from the `param.sfo` stored unencrypted at the start of the package.
- Files actions: new folder, rename, copy, move (Cut and Paste) and delete. Files are selected with one click, a pending copy can be cancelled, and a copy can be pasted as often as needed, also into its own folder.
- A read only file viewer in Files.
- Downloads from Files with resume, folders as one `.tar`. Download is greyed out where it would fail, and downloads are faster.
- The HAUL wordmark, the by Dang3rZone credit and a truck icon for the Media tab tile.
- AGENTS.md, DESIGN.md and a pull request template for contributors.

### Changed
- A move writes the copy to the drive before it deletes the original.
- Hidden copies left by an interrupted move are cleaned up at the next start.
- The tile's icon and name are rewritten when they change in a new version.

### Security
- Haul only accepts changes sent by its own page (a custom header on every POST, and a Host that is an IP or localhost).

### Fixed
- Haul crashed when listing games.
- Homebrew a loader registered was listed twice.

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
