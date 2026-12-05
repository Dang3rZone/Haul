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
 
<!-- Screenshots: add docs/screenshots/games.png, move.png and files.png, then show them here. -->
 
## What it does
 
- **All your games in one place.** Pkg, Game folders, disk images (`.exfat`, `.ffpkg`, `.ffpfsc`), payloads and installed games from every drive: internal storage, M.2, extended storage and up to 8 USB drives. PS5 and PS4 games show their real name and title ID.
- **Move games safely.** Pick a game, pick a drive, done. Haul checks there's room first, shows the progress and lets you cancel at any time.
- **Browse the whole console.** The Files view opens any folder, shows the game name next to PPSA and CUSA folders, and works out folder sizes on your game drives.
- **Use it from anywhere.** Open it from the Media tab on your PS5, or from the browser on your phone or PC.
- **Find things fast.** Search by name or title ID, switch between grid and list, and Haul remembers where you were when you refresh.
 
## Your games stay safe
 
- Haul copies first and deletes the original only once the copy is complete. If a move fails or you cancel it, your game stays exactly where it was.
- It checks the free space before starting, counting the extra room thousands of small files really take on a drive.
- Installed games are never moved, because the console keeps track of where their files are.
- Apart from its own Media tab tile, Haul only writes in your game folders: `/data` and the root, `homebrew` and `etaHEN/games` folders of your M.2, extended storage and USB drives. System folders are never touched.
 
## Get started
 
**You need** a jailbroken PS5 and a way to send payloads, like Payload Manager, etaHEN or an ELF loader (usually port 9021).
 
1. Download `haul.elf` from the [latest release](https://github.com/Dang3rZone/Haul/releases/latest).
2. Send it to your PS5 with your payload loader. A notification tells you when Haul is ready.
3. Open **Haul** from the Media tab, or go to `http://<your PS5 IP>:8910` on your phone or PC.
 
The Haul tile shows up in the Media tab the first time Haul runs. Payloads don't survive a restart, so after rebooting send `haul.elf` again before opening the tile.
 
Tested on an original PS5 on firmware 13.x. If it runs on your model and firmware, tell me in an [issue](https://github.com/Dang3rZone/Haul/issues).
 
## Good to know
 
- **Where does Haul look for games?** In `/data`, `/data/homebrew`, `/data/etaHEN/games`, and the root, `homebrew` and `etaHEN/games` folders of every other drive.
- **Games added by a loader** (Kraken Mount, ShadowMount+, etaHEN): after you move one, its tile stops working until the loader registers it again from its new place.
- **Installed games** show up under Installed but can't be moved.
- **Big moves** can take a while on USB. Keep the console on until the move finishes.
 
## On the way
 
- Rename, copy and delete in Files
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
