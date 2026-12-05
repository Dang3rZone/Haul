<p align="center">
  <img src="docs/banner.png" alt="Haul" width="240">
</p>
 
<p align="center">
  <b>Every game on your jailbroken PS5, in one place.</b><br>
  See what's on each drive and move games safely between internal storage, M.2 and USB.<br>
  by <a href="https://github.com/Dang3rZone">Dang3rZone</a>
</p>
 
<p align="center">
  <a href="https://github.com/Dang3rZone/Haul/releases/latest"><img src="https://img.shields.io/github/v/release/Dang3rZone/Haul?color=b87333" alt="Latest release"></a>
  <a href="https://github.com/Dang3rZone/Haul/releases"><img src="https://img.shields.io/github/downloads/Dang3rZone/Haul/total?color=b87333" alt="Downloads"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Dang3rZone/Haul" alt="License"></a>
</p>
 
> **Public beta.** Haul works on my console, but yours may have a setup I haven't seen. If something looks wrong, open **Report a bug** at the bottom of Haul's sidebar, copy the report and paste it into a [new issue](https://github.com/Dang3rZone/Haul/issues/new/choose).

<p align="center">
  <img src="docs/screenshots/games.png" alt="Games: every game on every drive" width="32%">
  <img src="docs/screenshots/haul-to.png" alt="Haul to: pick a drive and the game moves there" width="32%">
  <img src="docs/screenshots/files.png" alt="Files: browse, copy, move and download" width="32%">
</p>
 
## What it does
 
- **All your games in one place.** Game folders, packages (`.pkg`), disk images (`.exfat`, `.ffpkg`, `.ffpfs`, `.ffpfsc`), payloads and installed games from every drive: internal storage, M.2, extended storage and up to 8 USB drives. PS5 and PS4 games and packages show their real name, title ID, version and icon.
- **Move games safely.** Pick a game, pick a drive, done. Haul checks there's room first, shows the progress and lets you cancel at any time.
- **Files for everything else.** Browse the whole console, see folder sizes, and copy, move, rename, delete or download to your PC with resume. Pin the folders you use most and paste into them with one press.
- **Use it from anywhere.** Open it from the Media tab on your PS5, or from the browser on your phone or PC. On the controller, O goes back and L1 and R1 switch drives.
- **Find things fast.** Search by name or title ID, switch between grid and list, and Haul remembers where you were when you refresh.
- **Know when to update.** Haul tells you when a new version is out.
 
## Your games stay safe
 
- Haul copies first and deletes the original only once the copy is complete and written to the drive. If a move fails or you cancel it, your game stays exactly where it was.
- It checks the free space before starting, counting the extra room thousands of small files really take on a drive. Files of 4 GB or more can't go to a FAT32 drive, so Haul stops before the copy starts.
- Before you move a game a loader registered, Haul warns you that its tile will stop working until the loader registers it again.
- Installed games are never moved, because the console keeps track of where their files are.
- Apart from its own Media tab tile, Haul only writes in your game folders: `/data` and the root, `homebrew` and `etaHEN/games` folders of your M.2, extended storage and USB drives. System folders are never touched.
 
## Get started
 
**You need** a jailbroken PS5 and a payload loader to send `haul.elf` with.
 
1. Download `haul.elf` from the [latest release](https://github.com/Dang3rZone/Haul/releases/latest).
2. Send it to your PS5 with your payload loader. A notification tells you when Haul is ready.
3. Open **Haul** from the Media tab, or go to `http://<your PS5 IP>:8910` on your phone or PC.
 
The Haul tile shows up in the Media tab the first time Haul runs. Payloads don't survive a restart, so after rebooting send `haul.elf` again before opening the tile.

If your payload manager takes custom sources (Settings, Manage Sources, Add Source), add `https://github.com/Dang3rZone/Haul/releases/latest/download/payloads.json`. It then offers every new Haul as an update, and with autoload on it starts Haul again after every reboot.
 
Haul has no login. While it runs, anyone on your network can open it, so only use it on a network you trust. To stop Haul, restart the console.

Tested on an original PS5 on firmware 13.00. If it runs on your model and firmware, tell me in an [issue](https://github.com/Dang3rZone/Haul/issues).
 
## Good to know
 
- **Where does Haul look for games?** In `/data`, `/data/homebrew`, `/data/etaHEN/games`, and the root, `homebrew` and `etaHEN/games` folders of every other drive.
- **Games added by a loader:** after you move one, its tile stops working until the loader registers it again from its new place.
- **Installed games** show up under Installed but can't be moved. A game a loader mounted shows once, where its files are.
- **Big moves** can take a while on USB. Keep the console on until the move finishes.
 
## On the way
 
- Filters by type, with a badge showing what each game is made of
- Real names and icons for disk images
- A Reclaim space view: biggest games, duplicates and leftovers
- Spanish, and any language you'd like to add
 
## Build from source
 
Run `npm ci` first. The UI is built with Vite and embedded into the binary.
 
- PS5: install the [PS5 Payload SDK](https://github.com/ps5-payload-dev/sdk), run `scripts/install-libmicrohttpd.sh`, then `make`.
- Linux (for tests): install `libmicrohttpd-dev`, then `make linux` and `npm test`.
- UI against a console: `HAUL_TARGET=http://<PS5_IP>:8910 npm run dev`.
 
Issues and pull requests are welcome.
 
## Credits
 
Parts of Haul are based on [ps5-web-file-manager](https://github.com/owendswang/ps5-web-file-manager) by owendswang (GPL-3.0). The files that use its code say so at the top.
 
The UI uses [Barlow Condensed](https://github.com/googlefonts/barlow) (SIL Open Font License 1.1) and [Lucide](https://lucide.dev) icons (ISC).
 
## License
 
GPL-3.0. See [LICENSE](LICENSE).
 
<p align="center">
  Made by <a href="https://github.com/Dang3rZone">Dang3rZone</a>. If Haul helped you, a ⭐ helps others find it.
</p>
