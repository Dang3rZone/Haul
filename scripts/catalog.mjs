// Prints the payload manager source for a release: node scripts/catalog.mjs <tag> <haul.elf>
// CI uploads it as payloads.json next to haul.elf and catalog/icons.json, so releases/latest/download/payloads.json is always the newest Haul.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const [tag, elf] = process.argv.slice(2);
const repo = "https://github.com/Dang3rZone/Haul";

const catalog = {
  name: "Haul",
  icons_url: "icons.json",
  payloads: [
    {
      id: "haul",
      name: "Haul",
      filename: "haul.elf",
      url: `${repo}/releases/download/${tag}/haul.elf`,
      version: tag.replace(/^v/, ""),
      last_update: new Date().toISOString().slice(0, 10),
      checksum: createHash("sha256").update(readFileSync(elf)).digest("hex"),
      description:
        "See every game on every drive and move them safely between internal storage, M.2 and USB. Open it from the Media tab or on port 8910.",
      category: "Tools",
      author: "Dang3rZone",
      icon_key: "haul",
      source: repo,
    },
  ],
};

console.log(JSON.stringify(catalog, null, 2));
