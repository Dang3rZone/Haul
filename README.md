# Haul

A game storage manager for jailbroken PS5 consoles. Haul runs as a payload and serves its interface over HTTP, so you can see your games on each drive and move them between internal storage, the M.2 SSD and USB drives.

Work in progress.

## Use

1. Send `haul.elf` to your console's ELF loader (port 9021).
2. Open `http://<PS5_IP>:8910/` in a browser. On the console, open Haul from the Media tab.

## Build

Run `npm ci` first: the UI is built with Vite and embedded into the binary.

- PS5: install the [PS5 Payload SDK](https://github.com/ps5-payload-dev/sdk), run `scripts/install-libmicrohttpd.sh`, then `make`.
- Linux (for tests): install `libmicrohttpd-dev`, then `make linux` and `npm test`.
- UI against a console: `HAUL_TARGET=http://<PS5_IP>:8910 npm run dev`.

## Credits

Parts of Haul are based on [ps5-web-file-manager](https://github.com/owendswang/ps5-web-file-manager) by owendswang (GPL-3.0). The files that use its code say so at the top.

The UI uses [Barlow Condensed](https://github.com/googlefonts/barlow) (SIL Open Font License 1.1) and [Lucide](https://lucide.dev) icons (ISC).

## License

GPL-3.0. See [LICENSE](LICENSE).
