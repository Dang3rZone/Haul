# Release checklist

Go through this before tagging a release. CI covers the Linux tests, including the fault tests in
`tests/api/faults.test.ts` (a file vanishing mid copy, a write failing mid copy). Everything below needs a PS5.

## Before tagging
- [ ] main is green in CI, and every PR for the release is merged.
- [ ] `release-notes.txt` has the new notes: the tag's title on the first line, then plain words for players.
- [ ] `CHANGELOG.md` has the new version with today's date.
- [ ] README: "What it does" and "On the way" match the release.

## On the console
Load the CI build of main (artifact haul-elf) and note the firmware and loader.

- [ ] **The tile.** Open Haul from its tile in the Media tab. The page loads and shows the right version.
- [ ] **A big move.** Move a game of 30 GB or more from USB to the M.2. The dock shows the speed and time left, the game lists on the M.2, the USB copy is gone, and the game starts.
- [ ] **A pulled USB.** Start a move from USB, then pull the drive partway. The task fails and says why, Haul keeps running, and once the drive is back the original is complete and there's no hidden `.haul-` folder next to it.
- [ ] **A full drive.** Start a move to a drive with only a little more room than the game needs, then fill the rest of that drive over FTP while it copies. The task fails with "the drive is full", the partial copy is removed and the original stays.
- [ ] **A PS4 game.** It lists with its name and icon and moves like a PS5 game.
- [ ] **An image.** An exFAT or FFPKG image lists with its badge, moves, and its loader still mounts it.
- [ ] **Backup and restore.** From a phone or computer, back up a game folder with This device, then Restore it to another drive. It comes back as the same folder and plays.
- [ ] **The library.** Move a game to the PC or NAS library and back. It lists on the console drive again and launches.
- [ ] **Spanish.** Press Español under the version line. Games, Files and Reclaim read in Spanish and nothing is cut off. Press English to switch back.

## After tagging
- [ ] The release has haul.elf, payloads.json and icons.json, isn't a prerelease, and its notes match release-notes.txt.
- [ ] The SHA-256 in payloads.json matches the released haul.elf.
- [ ] What's new opens once after updating from the previous version.
