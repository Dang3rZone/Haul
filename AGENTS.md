# AGENTS.md

Instructions for coding agents working on Haul. Read this first, then DESIGN.md.

## What this is
Haul is a game storage manager for jailbroken PS5 consoles. A small C payload serves a React UI on port 8910, opened from the Haul tile in the Media tab or from any browser on the network. It lists the games on every drive and moves them between drives safely, starts a game the way its home screen tile does, and installs a game package through the console's own installer. It doesn't patch games. Nothing else.

## Layout
| Path | What |
| --- | --- |
| src/main.c | start, single instance, the tile |
| src/http.c | routes and the embedded UI. Reads the drives once for each request whose route needs them |
| src/drives.c | drives and scan roots |
| src/games.c | game scan, sizes, icons |
| src/meta.c | the param.json, param.sfo, app.pkg and .pkg header readers |
| src/files.c | Files view: listing, folder sizes, viewer, downloads |
| src/lang.c | the languages a game declares and which of its files name one (Info's language sizes, the files a removal drops) |
| src/repack.c | removing a game's languages: a zstd game's new packs, a plain folder's moved files, the shelf, Put back and Confirm |
| src/zpak.c | reads and checks ampr_zstd.index, CRC-32 |
| src/lpak.c | reads and checks ampr_assets.index, an LZ4 game's pack index |
| src/actions.c | Files actions: new folder, rename, delete, copy, move |
| src/download.c | file and folder (tar) downloads with Range support |
| src/pins.c | pinned destination folders for Files |
| src/log.c | Haul's log in /data/haul and the diagnostics report |
| src/klog.c | the console log, read from the kern.msgbuf snapshot and kept in memory |
| src/loader.c | asks the console's game loader which games it registered |
| src/uninstall.c | clean uninstall: the last copy of a registered game takes its tile, app folder and appmeta with it. Reclaim's leftovers of games that are gone, and Reclaim's Uninstall of installs |
| src/tree.c | the one tree walker (no recursion): sizes and space needed, copies, removal, folder downloads |
| src/tasks.c | the task queue (move, copy, delete, upload, languages) and its worker |
| src/launcher.c | the Media tab tile (HAUL00001) |
| src/install.c | installing a .pkg: the console's installer gets a link Haul serves itself, from a drive or the library |
| src/play.c | Play: starts a game by its title ID for the signed-in user |
| src/played.c, src/sqlite.c | when each game was last played, read from the console's app database with a small read-only SQLite reader |
| src/quit.c | Quit Haul: stops it from the page |
| src/library.c | the PC or NAS library: one SMB share's settings, its games and their sizes, and moves to and from it, with libsmb2 |
| src/notify.c, src/json.c | console notifications, JSON helpers |
| web/src | the UI: App, GameCard, IconButton (icon only buttons, named for screen readers and on hover), Library (the PC or NAS library dialog), MoveDialog, Play, Tasks, Files, FileActions, Viewer, LoaderWarning, Report, api.ts, close.ts (Esc closes dialogs) |
| web/src/i18n.ts, web/src/lang | the page's languages: `t()` takes the English text, lang/es.ts has the Spanish. New UI text goes through `t()` with its Spanish |
| tests/api, tests/web | API tests against the Linux build, UI tests (fetch stubbed with tests/web/stub.ts) |
| DESIGN.md | the contract: API, paths, moves, known limits |

## Build and check
- `npm ci` once. The UI is built with Vite and embedded into the binary.
- `make linux`, then `npm test` and `npm run typecheck`. The C code builds with -Wall -Werror, so no warnings.
- One test file: `npx vitest run tests/api/move.test.ts` (API tests need `make linux` first).
- API tests run the Linux build against a fake console tree (HAUL_ROOT), with the console's small request stacks.
- PS5 build: the PS5 Payload SDK, `scripts/install-libmicrohttpd.sh` and `scripts/install-libsmb2.sh`, then `make`. The Linux build needs libsmb2 too (`sudo scripts/install-libsmb2.sh`), and the library tests need Samba. CI builds the ELF (artifact haul-elf).

## Before reporting done
- Run the full test suite and the type check.
- When you fix a bug, take the fix out once and confirm the new test fails.
- Linux tests are not console tests. Say plainly what was not tested on a PS5.

## Rules
- DESIGN.md is the contract. Change it in the same PR as the code.
- Never write outside game drives: /data, and the M.2, extended storage and USB drives except their user/ folder. The exceptions are Reclaim's leftovers (empty user/app folders and orphan appmeta, see Leftovers in DESIGN.md) and the empty user/app folders after an Uninstall. Haul's own files go in /data/haul/. Installed games are never moved, and are removed only by Reclaim's Uninstall, through the console's own call with saves kept.
- Moves copy into a hidden .haul-<task id>, rename it into place once complete, and only then delete the source.
- Credits: code taken from another project keeps its credit at the top of the file and in the README. Don't name other projects anywhere else: code, comments, docs, issues, PRs or commits.
- Smallest correct diff, matching the surrounding code. No new dependencies without asking first, and an added one gets its license credited. Comment deliberate shortcuts and their limits. Error messages name the path.
- C: return type on its own line, two space indent, `if(` without a space, bounds checks on every offset read from a file.
- Drives are called Internal, M.2 SSD, Extended storage and USB 1 to 8 in the UI.

## PS5 rules
- Guard PS5 only code with `#ifdef __PROSPERO__`. Link -lSceIpmi before -lSceAppInstUtil.
- Threads have a small stack on the console (about 64 KB). No big buffers on the stack. Set the stack size of any thread you create.
- Walk trees with `tree_walk` (tree.c), never with recursion: a deep folder dropped the server.
- Never use MHD_create_response_from_fd: sendfile cuts files short on the console. Read into memory or stream with a callback.
- Only read regular files (lstat and S_ISREG). List folders with lstat only and never follow links: following links while listing / panicked the console.
- Never walk system folders recursively. Walks stay on game drives.

## UI
- The PS5 browser is old WebKit. The bundle targets safari13 (no ?. or ??) and tests/web/css.test.ts bans the CSS it can't handle.
- It's used with a D-pad cursor at 1920x1080 and on phones: 44 px targets and a visible focus ring.
- React 19 and TypeScript, plain CSS with the tokens in web/src/styles.css, lucide-react icons. No CSS framework.
- No external requests, except the update check.

## Scope
Every feature serves see, move or reclaim. No new top level views (Games, Files, Reclaim).
Not planned: loading payloads, cheats, save management, a file editor, an FTP server, downloading games or apps from the internet, console themes.

## Pull requests
- One PR, one change. A second fix or feature goes in another PR.
- `Closes #N` in the description, and fill in the PR template.
- Describe only what is in the diff and only the tests you ran.
- Never change the version, CHANGELOG.md, release-notes.txt or the release workflow. Only the maintainer releases, following RELEASE_CHECKLIST.md.
