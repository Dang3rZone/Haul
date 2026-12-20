<p align="center">
  <img src="docs/banner.png" alt="Haul" width="240">
</p>
 
<p align="center">
  <b>A game storage and file manager for your jailbroken PS5.</b><br>
  See what's on each drive, move games safely between internal storage, M.2, USB and your PC or NAS, back them up and win back space.<br>
  by <a href="https://github.com/Dang3rZone">Dang3rZone</a>
</p>
 
<p align="center">
  <a href="https://github.com/Dang3rZone/Haul/releases/latest"><img src="https://img.shields.io/github/v/release/Dang3rZone/Haul?color=b87333" alt="Latest release"></a>
  <a href="#get-started"><img src="https://img.shields.io/badge/tested%20on%20PS5%20firmware-13.00-b87333" alt="Tested on PS5 firmware 13.00"></a>
  <a href="https://github.com/Dang3rZone/Haul/releases"><img src="https://img.shields.io/github/downloads/Dang3rZone/Haul/total?color=b87333" alt="Downloads"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Dang3rZone/Haul" alt="License"></a>
</p>
 
> Something looks wrong? Open **Report a bug** at the bottom of Haul's sidebar, copy the report and paste it into a [new issue](https://github.com/Dang3rZone/Haul/issues/new/choose).

<p align="center">
  <img src="docs/screenshots/games.png" alt="Games: every game on every drive" width="48%">
  <img src="docs/screenshots/reclaim.png" alt="Reclaim: duplicates, languages and leftovers you can remove" width="48%">
  <img src="docs/screenshots/haul-to.png" alt="Haul to: pick a drive and the game moves there" width="48%">
  <img src="docs/screenshots/files.png" alt="Files: browse, copy, move and download" width="48%">
</p>
 
## What it does
 
- **All your games in one place.** Game folders, packages (`.pkg`), disk images (`.exfat`, `.ffpkg`, `.ffpfs`, `.ffpfsc`), payloads and installed games from every drive: internal storage, M.2, extended storage and up to 8 USB drives. PS5 and PS4 games and packages show their real name, title ID, version and icon.
- **Move games safely.** Pick a game, pick a drive, done. Haul checks there's room first, shows the progress and lets you cancel at any time.
- **Win back space.** Sort by size to see where your space went. Reclaim lists what can go: spare copies of the same game (one copy always stays), what deleted games left behind, and languages you don't use.
- **Remove unused languages.** Many games carry voices in a dozen languages, sometimes several GB each. Pick the ones to keep and Haul removes the rest from plain and zstd packed game folders. Info lists an LZ4 packed game's languages too. The removed files wait aside until you confirm, and Put back brings them back at any time before that.
- **Delete games cleanly.** Deleting a game in Games or Reclaim also removes its home screen tile and what the console kept for it. Your saves always stay.
- **Park games on your PC or NAS.** Keep the games you aren't playing in a shared folder on your PC or NAS and haul them back when you want to play. On Windows, **Set up this PC** in Haul does the sharing for you in one run, and Undo takes it all back. A NAS or Mac works with any SMB share.
- **Install and uninstall.** Install a game from its `.pkg` on a console drive or your PC or NAS, through the console's own installer. Reclaim suggests uninstalling the games you haven't played in a month, keeps your saves and tells you where to reinstall from.
- **Back up to your PC.** From your phone or PC, download a game as one file and put it back later with Restore. Folders come down as one `.tar`, packages and images as themselves.
- **Files for everything else.** Browse the whole console, see folder sizes, and copy, move, rename, delete, upload files and folders, or download with resume. Pin the folders you use most and paste into them with one press.
- **Use it from anywhere.** Open it from the Media tab on your PS5, or from the browser on your phone or PC. On the controller, O goes back and L1 and R1 switch drives.
- **Play from Haul.** Start an installed game, or the copy a loader mounted, from its card or panel.
- **See what you play.** Each game shows when you last played it and for how long. Sort by either to find what you haven't touched in months.
- **Find things fast.** Search by name or title ID, or search every drive at once in Files. Switch between grid and list, and Haul remembers where you were when you refresh.
- **Stay up to date.** Haul tells you when a new version is out, updates in one press through your payload manager and shows what's new.
- **In English or Spanish.** Haul starts in your console's or browser's language, and you can switch at any time. Screen readers read it in that language too.
- **Report bugs easily.** Report a bug gives you a report to paste into an issue, and its Log shows Haul's log next to the console's.
 
## Your games stay safe
 
- Haul copies first and deletes the original only once the copy is complete and written to the drive. If a move fails or you cancel it, your game stays exactly where it was.
- It checks the free space before starting, counting the extra room thousands of small files really take on a drive. Files of 4 GB or more can't go to a FAT32 drive, so Haul stops before the copy starts.
- Before you move a game a loader registered, Haul warns you that its tile will stop working until the loader registers it again.
- Moves to and from your PC or NAS library work the same way. If the network drops, the game stays where it was and Haul cleans up the half copy.
- Installed games are never moved, because the console keeps track of where their files are.
- The game you're playing can't be moved, renamed, trimmed or deleted until you close it.
- Saves are never deleted, whatever you remove.
- Apart from its own Media tab tile and cleaning up after games you delete, Haul only writes in your game folders: `/data` and the root, `homebrew` and `etaHEN/games` folders of your M.2, extended storage and USB drives, and the shared folder of your library. System folders are never touched.
 
## Get started
 
**You need** a jailbroken PS5 and a payload loader to send `haul.elf` with.
 
1. Download `haul.elf` from the [latest release](https://github.com/Dang3rZone/Haul/releases/latest).
2. Send it to your PS5 with your payload loader. A notification tells you when Haul is ready.
3. Open **Haul** from the Media tab, or go to `http://<your PS5 IP>:8910` on your phone or PC.
 
The Haul tile shows up in the Media tab the first time Haul runs. Payloads don't survive a restart, so after rebooting send `haul.elf` again before opening the tile.

If your payload manager takes custom sources (Settings, Manage Sources, Add Source), add `https://github.com/Dang3rZone/Haul/releases/latest/download/payloads.json`. It then offers every new Haul as an update, and with autoload on it starts Haul again after every reboot.
 
Haul has no login. While it runs, anyone on your network can open it, so only use it on a network you trust. To stop Haul, press **Quit Haul** at the bottom of the sidebar.

Tested on an original PS5 on firmware 13.00. If it runs on your model and firmware, tell me in an [issue](https://github.com/Dang3rZone/Haul/issues).
 
## Good to know
 
- **Where does Haul look for games?** In `/data`, `/data/homebrew`, `/data/etaHEN/games`, and the root, `homebrew` and `etaHEN/games` folders of every other drive.
- **Games added by a loader:** after you move one, its tile stops working until the loader registers it again from its new place.
- **Installed games** show up under Installed but can't be moved. A game a loader mounted shows once, where its files are.
- **Big moves** can take a while on USB. Keep the console on until the move finishes.
- **Removed languages** still show in the game's own settings. Picking one can crash the game until you press Put back, so pick a language you kept. Removing them from a zstd packed game rewrites its packs, which needs about the kept size free on that drive for a while.
- **Time played** comes from the console's own counter for whoever is signed in. It only counts play on this console since the game was installed, and games run from a folder or image through a loader show none.
- **The PC or NAS library** shows the games in its shared folder, not in folders inside it. Games there can't be played from the share: haul them to a console drive first.
- **Set up this PC** saves a small script. Windows asks whether to run it, then asks for admin once. It makes a user called `haul` that can only reach the one folder it shares, and shows the four values to type into Haul.
- **The library's password** is kept on the console in `/data/haul`, not encrypted. Anyone who can open Haul can reach the shared folder through it, which is why the setup's user can't reach anything else.
- **What can't be trimmed:** `.pkg` files, disk images and LZ4 packed games. To trim a `.pkg`, convert it to a folder first, remove the languages in Haul, then play the folder through your loader or pack it back. Reclaim then shows the old `.pkg` as a spare.
 
## On the way
 
- Any language you'd like to add: open an issue
 
## Build from source
 
Run `npm ci` first. The UI is built with Vite and embedded into the binary.
 
- PS5: install the [PS5 Payload SDK](https://github.com/ps5-payload-dev/sdk), run `scripts/install-libmicrohttpd.sh` and `scripts/install-libsmb2.sh`, then `make`.
- Linux (for tests): install `libmicrohttpd-dev` and `samba`, run `sudo scripts/install-libsmb2.sh`, then `make linux` and `npm test`.
- UI against a console: `HAUL_TARGET=http://<PS5_IP>:8910 npm run dev`.
 
Issues and pull requests are welcome.
 
## Credits
 
Parts of Haul are based on [ps5-web-file-manager](https://github.com/owendswang/ps5-web-file-manager) by owendswang (GPL-3.0). The files that use its code say so at the top.
 
Haul reaches PC and NAS shares with [libsmb2](https://github.com/sahlberg/libsmb2) (LGPL-2.1).
 
The UI uses [Barlow Condensed](https://github.com/googlefonts/barlow) (SIL Open Font License 1.1) and [Lucide](https://lucide.dev) icons (ISC).
 
## License
 
GPL-3.0. See [LICENSE](LICENSE).
 
<p align="center">
  Made by <a href="https://github.com/Dang3rZone">Dang3rZone</a>. If Haul helped you, a ⭐ helps others find it.
</p>
