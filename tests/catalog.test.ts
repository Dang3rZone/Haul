import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

test("the source points at the tag's haul.elf with its checksum", () => {
  const elf = join(mkdtempSync(join(tmpdir(), "haul-")), "haul.elf");
  writeFileSync(elf, "elf");
  const catalog = JSON.parse(execFileSync("node", ["scripts/catalog.mjs", "v1.2.3", elf], { encoding: "utf8" }));
  expect(catalog).toMatchObject({ name: "Haul", icons_url: "icons.json" });
  expect(catalog.payloads).toEqual([
    expect.objectContaining({
      id: "haul",
      filename: "haul.elf",
      url: "https://github.com/Dang3rZone/Haul/releases/download/v1.2.3/haul.elf",
      version: "1.2.3",
      checksum: createHash("sha256").update("elf").digest("hex"),
      icon_key: "haul",
    }),
  ]);
});

// A payload manager rejects the whole icon file when an icon isn't a PNG, JPEG or SVG data URI or passes 12,288 characters.
test("icons.json holds Haul's icon within the payload manager's limits", () => {
  const { icons } = JSON.parse(readFileSync("catalog/icons.json", "utf8"));
  expect(icons.haul).toMatch(/^data:image\/(png|jpeg|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/);
  expect(icons.haul.length).toBeLessThanOrEqual(12288);
});
