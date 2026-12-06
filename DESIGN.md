# DESIGN.md

The contract for Haul: what each part does, the API between the C side and `web/src/api.ts`, and the limits that are there on purpose. The tests pin the details. Change this file in the same PR as the code it describes.

## Overview
One payload process.
- `main.c` kills any older Haul (found by its thread name, `haul.elf`), starts the HTTP daemon, installs the Media tab tile and sends a console notification with the version, the credit and the port (`Haul 0.2.0 by Dang3rZone`, then `Port: 8910`). Port 8910, fixed. The Linux build reads `HAUL_PORT` (0 picks a free port) and `HAUL_ROOT`, a folder that stands in for the console's `/`.
- The HTTP daemon (libmicrohttpd) runs a thread per connection. On the console those threads have a small stack (about 64 KB). The Linux build gives them the same 64 KB so the tests catch stack hogs.
- One worker thread runs the task queue (moves, copies, deletes), one task at a time. Its stack is set to 64 KB in both builds, so the tests run it as small as the console does.
- Every tree walk (sizes, copies, removal, folder downloads) goes through `tree_walk` in `tree.c`: no recursion, breadth first, one folder open at a time, each folder's entries in name order. A 1000-level folder works.
- `launcher.c` adds the HAUL00001 tile, a web shortcut to `http://127.0.0.1:8910/`. The tile's files are Haul's own: on start, `param.json` and `icon0.png` are written when missing or different from the copies built into `haul.elf`, and the tile is registered again only then, so the home screen picks up a new icon or name.
- The UI is built by Vite into `build/web`, turned into C by `scripts/embed.mjs` and served from memory: `/index.html` with `no-store`, `/assets/*` as immutable. `/favicon.png` serves the tile icon (PS5 build only).

## Drives
| id | Label | Path |
| --- | --- | --- |
| internal | Internal | /user |
| m2 | M.2 SSD | /mnt/ext1 |
| ext | Extended storage | /mnt/ext0 |
| usb0 to usb7 | USB 1 to USB 8 | /mnt/usb0 to /mnt/usb7 |

On the console a drive other than Internal counts only when `statfs(path).f_mntonname` equals the path, so an empty mount point is skipped.
- Scan roots: Internal uses `/data`, `/data/homebrew` and `/data/etaHEN/games`. Every other drive uses its root, `homebrew/` and `etaHEN/games/`, where loaders look by default. Only direct children of a scan root are games. The UI names a root by its path below the first one (root, homebrew, etaHEN/games).
- Installed titles: `/user/app/<title ID>` on Internal, `<drive>/user/app/<title ID>` elsewhere. Their metadata and icon come from `<drive>/user/appmeta/<title ID>/`, then `/user/appmeta/<title ID>/`.

## What counts as a game
- Folder: has `sce_sys/param.json` (PS5) or `sce_sys/param.sfo` (PS4). Name, title ID and version come from there. Its packing is zstd when `ampr_zstd.index` is at its top, else LZ4 when `ampr_assets.index` is, else plain.
- Image: `.exfat`, `.ffpkg`, `.ffpfs`, `.ffpfsc`. Named from the file name, title ID taken from it when there is one.
- Package: `.pkg`. Named from its own param.json `titleName` (PS5) or param.sfo `TITLE` (PS4), else from the file name. The title ID comes from the content ID in the package header, else from the file name. PS4 packages start with the `\x7FCNT` header, PS5 ones with `\x7FFIH`, whose LE u64 at 0x58 is where their `\x7FCNT` header is. The content ID is at CNT+0x40 (the title ID is its characters 7 to 16), and a content type (BE u32 at CNT+0x74) of 0x1B, 0x1C or 0x21 marks a DLC. The name and version come from param.json in PS5 packages (their CNT's entry 0x2000, unencrypted, with entry offsets counted from the CNT header) and from param.sfo in PS4 ones (entry 0x1000, unencrypted, its `APP_VER` is the version and `CATEGORY` `gp` marks an update). A package with an unencrypted icon0.png entry (0x1200) shows that icon.
- Payload: `.elf`.
- Installed: a `user/app/<title ID>` folder with `app.pkg` and readable metadata. Installed PS4 games only have `app.pkg`, so the name comes from the unencrypted `param.sfo` entry (0x1000) at the start of the package, and the icon from its icon0.png entry (0x1200). Every real install has `app.pkg`, so a folder without one is left out: the stub of a mounted package, an empty folder the console leaves on another drive than the one the game is installed on (seen on the M.2), or what's left of a game deleted by hand. Media apps (`applicationCategoryType` 65536, like Haul's own tile) are left out, and so is any title ID already listed as a folder or image (homebrew a loader registered). A package doesn't hide its title ID, since its installed copy is a separate install. Installed games are never moved or deleted.

## API
Every reply is JSON. Errors are `{"error": "..."}` with a 4xx or 5xx status. Paths are absolute console paths, passed as `path` and `dest` query parameters. Every POST must carry an `X-Haul` header, and any request whose Host is not an IP address or localhost gets 403. Together they keep other sites open in the same browser from reading or changing anything.

| Route | Answer |
| --- | --- |
| GET /api/version | `{name, version}` |
| GET /api/drives | `{drives: [{id, label, path, roots, total, free}]}` |
| GET /api/games | `{games: [{drive, kind, name, titleId, path, icon, size, version}]}`. kind is folder, image, package, payload or installed. Packages that are DLC also have `dlc: true`, PS4 update packages `update: true`, folders `packing` (plain, lz4 or zstd). size is null for folders and installed games (ask /api/size). |
| GET /api/running | `{titleId, path, installed}` for the game the console runs (see Running game). titleId is null when none runs, path null when the copy can't be pinned down, installed true when the console's install runs. |
| GET /api/size?path= | `{size}`: bytes of every regular file below, links not followed. null when something below couldn't be read, never a partial count. Only for direct children of a scan root or of user/app. |
| GET /api/icon?path= | the game's icon0.png, from its folder, from appmeta or from a package's entry 0x1200. Same paths as /api/size. |
| GET /api/files?path= | `{root, path, writable, entries: [{name, folder, link, size, mtime, title, writable, downloadable}]}`. Folders first. Links are listed, not followed. title is the game name for folders named like a title ID. No path means `/`. |
| GET /api/files/info?path= | `{size, files, game}` from one walk: total size and number of regular files, both null when something below couldn't be read, and `game` (`{titleId, name, version}`) when the folder holds one: its own `sce_sys`, or for a folder named after a title ID the console's appmeta or an installed PS4 game's `app.pkg`. Files' column sizes and Info use it. 403 outside game drives (drive paths and /data). |
| GET /api/files/read?path= | the file's bytes, typed as an image by extension, else `text/plain`. Regular files only, up to 8 MB (413 above). |
| GET /api/files/download?path= | a regular file as it is, or a folder as an uncompressed tar named `<folder>.tar` that unpacks into the folder. Sent with a 512 KB socket send buffer and 1 MB reads, since the console's defaults can't fill a gigabit link. Folders only on game drives (403 elsewhere). Single `Range` requests get 206, an unsatisfiable one 416, and `If-Range` with a stale `ETag` gets the whole thing. |
| POST /api/files/mkdir?path=&name= | 201 `{path}`, 409 if it exists. |
| POST /api/files/rename?path=&name= | 200 `{path}`, 409 if the new name exists, a task is using it or it touches the running game. |
| POST /api/files/delete?path= | 202 `{id}`: queued. 409 if a task is using it or it touches the running game. |
| POST /api/files/copy?path=&dest=[&name=] | 202 `{id}`: queued. 400 into itself. |
| POST /api/files/move?path=&dest=[&name=] | 202 `{id}`: queued. path follows the delete rules, dest the copy rules. 400 into itself. |
| POST /api/move?path=&dest=[&name=] | 202 `{id}`: queued. path must be a listed game, dest a scan root. |
| GET /api/diagnostics | plain text for bug reports: Haul version, firmware, whether a loader answers, each drive (path, free and total space, filesystem type) and the log's last 50 lines. |
| GET /api/loader?path= | `{registered}`: true when the console's game loader lists a game at `path` or inside it (see Loaders). |
| GET /api/pins | `{pins: [{path, missing}]}`: the pinned destination folders. missing is true when the folder is gone. |
| POST /api/pins/add?path= | the new list. Only folders where Files may paste (403 elsewhere, 404 if not a folder), 409 "already pinned" or "too many pins" (32). |
| POST /api/pins/remove?path= | the new list, 404 if not pinned. Works on a missing folder too. |
| GET /api/tasks | `{tasks: [{id, kind, from, to, state, done, total, error}]}`. kind is move, copy or delete. to is null for a delete. state is queued, running, done, failed or canceled. |
| POST /api/tasks/cancel?id= | `{}`, 404 if no such active task. |

Move and copy share the clash and space answers: 409 `{error: "exists", suggestion}` with a free name like `Game (2)` (a file keeps its extension), and 507 `{error: "not enough space", need, free}`. 409 "already queued" when the same source already has an active task, and for a move 409 "in use by another task" when an active task reads or writes anything inside it. A move also gets 409 "close the game first" when it touches the running game. Names can't contain `/`, be `.` or `..`, or start with `.haul-`.

## Moves and copies
- A file over 4 GB going to a FAT32 drive is refused before anything is queued (400), since FAT32 can't hold it. FAT32 is `msdosfs` on the console. The Linux build also treats paths under `HAUL_FAT32` as FAT32, for the tests.
- Measure first: every file rounded up to the target's cluster size (`f_bsize`), every folder and link one cluster, so small files on exFAT aren't undercounted. Space still needed by queued copies to the same drive is held back. Space is checked again when the task starts.
- A destination root that doesn't exist yet is created, with its missing parents (`etaHEN/`). Until then the space check reads the nearest folder that exists.
- Same drive move: `rename()`.
- Different drive, or a copy: copy into a hidden `.haul-<task id>` next to the destination (named after the task so any name up to 255 bytes fits), rename it into place once complete, then (for a move) delete the source. A failure or cancel removes the partial copy and leaves the source untouched. Links are recreated, never followed.
- Before the source is deleted, every copied file is flushed with `fsync`, and so is the destination folder after the rename. `sync()` isn't used: it may return before the data is written. A failed flush fails the task and keeps the source.
- Copying into the same folder is a clash, so it gets a new name. Moving onto itself is refused.
- Cancel: a queued task is cancelled at once, a running copy stops at its next 1 MB chunk.
- Leftovers: at start, once an older Haul is gone and before the server opens, every `.haul-*` directly in a scan root is removed, and so is the `.haul-` path listed in `/data/haul/temp`. Those can only be half copies from a move or copy that was interrupted (Haul relaunched, a crash, rest mode, a pulled drive). Before each copy starts, its temp path is written to that file and flushed. One task runs at a time, so it holds one line, and it is only cleared at start: by then nothing runs, so a listed path that still exists is a leftover. A listed path whose name doesn't start with `.haul-` is never removed.
- History: the last 20 finished tasks, in memory.
- A task that finishes or fails sends a console notification, so its end is seen from a game: `Haul: Game moved` (copied, deleted), or `Haul: Game could not be moved: <reason>`. A cancel sends none. The Linux build appends them to the file `HAUL_NOTIFY` names, for the tests.
- A failed task's reason is in plain words for the common system errors (the drive is full, couldn't be read or written, is read-only, the item was moved or deleted meanwhile, the console didn't allow it, a name or path is too long). Others keep the system's own text. The dock, the notification and the log say the same thing. Files actions (new folder, rename) still answer with the system's text.

## Files actions
Files can change things only on game drives: `/data`, and the M.2, extended storage and USB drives except their `user/` folder, which the console manages (installed games live there). The top of each area (`/data`, a drive's root) can't be renamed or deleted, but can take new folders and pastes. Copies can read from anywhere on the game drives, installed games included, so they work as backups. Move (Cut, then Paste) takes its source away, so like delete it can't take an area's top or anything in `user/`, and it uses the same rename or copy, flush, then delete as Games. A copy stays on the clipboard for more pastes, a cut is used up by its paste. Delete, copy and move go through the task queue. Download is a plain GET the browser handles itself. It works on regular files anywhere and on folders on game drives, and the listing's `downloadable` greys the button out elsewhere, so the browser never lands on an error page. The UI asks before deleting and names exactly what goes. Everywhere else the listing says `writable: false`, the buttons are disabled and the server answers 403. Pin here pins the open folder as a paste destination (only where Paste works). While something is copied or cut, the pinned folders show as a row of full paths under the actions, and one press pastes there. A pinned folder that's gone shows as missing, can't take a paste and can be unpinned. The same pins are also a Pinned list in the sidebar, in Games and Files, labelled by folder name with the drive under it (or the parent folder when the drive isn't connected). Pressing one always opens Files at that folder and keeps what's copied or cut. A missing one is greyed out there too. Search, in the path bar, filters the deepest open folder by file name or game name (the listing's `title`), case-insensitive, and the column says how many of its items match. It belongs to that folder: opening another, going up or Back clears it, and it stays out of the URL hash. Info measures a selected folder on a game drive on demand (Measuring… while the walk runs) and shows its size, file count and, for a game, its name, title ID and version. It only reads, so it works in `/user/app` too. Rows keep no sizes of their own: a walk per folder is too slow on USB.

## Running game
The system service gives the running title ID (`sceSystemServiceGetAppIdOfRunningBigApp`, then `sceSystemServiceGetAppTitleId`), and a game left open behind the home screen still counts. When no game runs nothing more is asked. Otherwise Haul asks `statfs` what's mounted on the game's `/mnt/sandbox/<ID>_000/app0`. When that's `/system_ex/app/<ID>` a loader mounted the game: the running copy is the loader's mounted entry for the title (see Loaders), else what's mounted on `/system_ex/app/<ID>`, which is the game's folder for folder games. Anything else on app0 means the console's install runs. When the copy can't be pinned down, every copy with the title ID counts. `/api/running` says what runs, and the page marks the copy by the same rule: its card reads Playing with its Haul button off. The page asks when it loads, when it becomes visible again (coming back from a game) and every 5 s while it's visible, never while it's hidden. Moving, renaming or deleting the running copy, anything inside it or a folder that holds it is refused with 409 "close the game first". Copying only reads, so it's allowed. Installed copies need no check, since Haul never changes them. The Linux build reads `HAUL_RUNNING` (the title ID) and `HAUL_MOUNTS` (`<on>=<from>` lines) for tests.

## Loaders
Game loaders register games as home screen tiles and answer `POST http://127.0.0.1:10101/api/v1/games` (loopback only) with `{"games": [{"path", ...}]}`, where `path` is the game's folder, image or installed `app.pkg` (`/data` may be named `/user/data`). Before a Games move, a Files Cut and a Files delete, the UI asks `/api/loader` and warns that the tile may stop working until the loader registers the game again. It's only a warning. No loader, a timeout (2 s) or an answer that can't be read means no warning. The Linux build reads `HAUL_LOADER_PORT` for tests.

## Haul's own files
`/data/haul/` is reserved for Haul's own files (log, settings). `temp` holds the path of the hidden copy in use (see Leftovers). `pins` holds the pinned destination folders, one path per line, written to a temp file, flushed and renamed into place. `log` gets a timestamped line at each start (or failed start) and for every finished task (kind, from, to, result, error). Every action Haul refuses or fails before it starts (an error answer to a POST, a copy or move that doesn't fit) adds a line with the path, the destination and the reason. A name clash answered with a suggestion doesn't. At 256 KB it becomes `log.1` and a new one starts. The tile lives in `/user/app/HAUL00001`.

## UI
- Games (drives in the sidebar with folder filters Everything and the scan roots, kind chips All, Folders, Images, Packages, Installed and Payloads above the games with counts for the chosen drive and folder, empty ones hidden unless selected, cards or a list). Each card's badge says what the game is made of: Plain, LZ4 or ZSTD for folders, the image format (exFAT, FFPKG, FFPFS, FFPFSC), PKG, DLC or Update for packages, else Payload or Installed, Files (a column browser), and the Haul to panel. Running tasks show in a dock at the bottom right. A running copy (any move across drives too) also shows its speed and time left, worked out in the UI from how far it got between the one-second polls and smoothed, so the API sends no timing.
- Haul to: when the game's size isn't known yet, the panel measures it at once, ahead of the one-at-a-time size queue, and says Measuring… with its destinations disabled, so none is picked before Haul knows whether the game fits. The card gets the size too, and the queue doesn't walk it again. A size that couldn't be read leaves the destinations enabled without the fit check.
- Duplicates: a game whose title ID is listed more than once, on any drive, has an Also on row with where the other copies are and their versions. DLC and update packages share their game's title ID, so they don't count.
- Report a bug, at the bottom of the sidebar, shows the diagnostics report with a Copy button and the link to a new issue. The clipboard API needs https, so Copy selects the text and uses the browser's copy command. The issue template (`.github/ISSUE_TEMPLATE/bug_report.yml`) asks for the version, firmware, loader, what happened and that text. Issues labelled `needs info` get a reminder after a week without activity and close a week later (`.github/workflows/needs-info.yml`).
- Update check: on load the page asks GitHub's releases API (`/releases/latest`, which skips drafts and prereleases) for the newest version, and when it beats `/api/version` a copper "Haul X is out" link to the release sits under Report a bug. In the PS5's browser (user agent with "PlayStation") a release page is no use, so it's plain text that says to update from the payload manager. Dev builds (`0.0.0-<sha>`) don't ask, and any failure shows nothing. It's the only request Haul makes outside the console.
- What's new: `release-notes.txt` holds the plain-words notes of the newest release, and its tag message is made from that file (`git tag -a vX.Y.Z -F release-notes.txt`), so the dialog and the GitHub release say the same thing. The UI imports it as text, so it's built into `haul.elf` and works offline. After an update the page opens a What's new in Haul X dialog once per version per browser (`haul.seen` in localStorage), with the notes minus their first line (the tag's title), Got it focused and a link to all releases. Dev builds never open it by themselves. A What's new link under Report a bug opens it any time.
- Payload manager source: every release also carries `payloads.json` (written by `scripts/catalog.mjs` for the tag, with the SHA-256 of haul.elf) and `catalog/icons.json` (the 128 px icon as a data URI, at most 12,288 characters), so `releases/latest/download/payloads.json` always lists the newest Haul.
- Branding: the sidebar shows the logo's HAUL lettering with the copper A and arrow (`web/src/wordmark.png`) next to the truck icon, and a "by Dang3rZone" link to github.com/Dang3rZone at its bottom.
- Where you are (view, drive, folder, kind, search, Files path) lives in the URL hash, so a refresh lands in the same place.
- Back steps back inside Haul: it closes the open dialog or panel, then cancels a pending copy or move, then goes up a Files column, then returns from Files to Games, and only leaves Haul from the top. Back is Esc, which is also O on the PS5 controller (the browser closes the page unless Haul takes the key), and the browser's own Back (L1 on the controller, the back gesture on phones), for which Haul keeps one spare history entry. See `web/src/close.ts`.
- In Games, L1 and R1 switch drives. The controller sends them as F5 and F6 with no key code, so a keyboard's F5 still reloads. Triangle (F1) is left to the browser, which reloads the page, and the place survives that.
- The text viewer shows up to 1 MB. Bigger or binary files get a note instead.

## Known limits
Deliberate gaps, so nobody fixes them by accident.
- Images are named from the file name.
- PS5 update packages show as Package with the game's name, so they look like a second copy of the game. Nothing known in a PS5 package marks an update yet (PS4 ones show as Update).
- Only direct children of the scan roots are found, not games in subfolders.
- An image or package game mounted by a loader without the loader API is pinned to the loader's own cache mounted on `/system_ex/app/<ID>`, which no listed game matches, so it reads as not running.
- Games measures each folder once per page load. A game folder changed from Files (a file added or deleted inside it) keeps its old size until the page is reloaded.
- One task at a time, and the history is lost when Haul restarts.
- A same drive move that the system refuses with EXDEV falls back to a copy without a space check.
- A running delete can't be cancelled.
- A folder tar is streamed straight from disk and a download doesn't wait for tasks. If the folder changes meanwhile, a resume restarts from zero (its ETag changes) and a file that shrank is padded with zeros. Only folders and regular files go in the tar, links are skipped.
- No login. Haul is a LAN tool and anyone on the network can use it, but web pages from other sites can't.
