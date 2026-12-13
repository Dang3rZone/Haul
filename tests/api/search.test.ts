import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

let server: Server;
let root: string;

function file(path: string, content = "") {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

const search = async (q: string) => {
  const res = await fetch(`${server.base}/api/files/search?q=${encodeURIComponent(q)}`);
  return { status: res.status, body: await res.json() };
};

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-search-"));
  mkdirSync(join(root, "user"));
  file("data/homebrew/PPSA01234/sce_sys/param.json", '{ "titleId": "PPSA01234", "localizedParameters": { "defaultLanguage": "en-US", "en-US": { "titleName": "Metaphor" } } }');
  file("data/notes/metaphor-save.txt");
  file("mnt/usb0/games/Metaphor.exfat");
  file("user/app/PPSA01234/app.pkg");
  file("user/appmeta/PPSA01234/param.json", '{ "titleId": "PPSA01234", "localizedParameters": { "defaultLanguage": "en-US", "en-US": { "titleName": "Metaphor" } } }');
  file("mnt/usb0/user/app/PPSA05555/metaphor.bin");
  file("mnt/usb0/user/appmeta/PPSA05555/metaphor.png");
  file("mnt/usb0/.haul-7/Metaphor.exfat");
  for (let i = 0; i < 205; i++) file(`mnt/usb0/many/clip${i}.mp4`);
  server = await startServer(root);
});

afterAll(async () => {
  await server.stop();
  rmSync(root, { recursive: true, force: true });
});

test("finds names and game names on every drive and in its installs, case-insensitive, with each one's drive", async () => {
  const { status, body } = await search("METAPHOR");
  expect(status).toBe(200);
  expect(body).toEqual({
    results: [
      { path: join(root, "data/homebrew/PPSA01234"), drive: "Internal", folder: true, title: "Metaphor" },
      { path: join(root, "data/notes/metaphor-save.txt"), drive: "Internal", folder: false, title: null },
      { path: join(root, "user/app/PPSA01234"), drive: "Internal", folder: true, title: "Metaphor" },
      { path: join(root, "mnt/usb0/games/Metaphor.exfat"), drive: "USB 1", folder: false, title: null },
      { path: join(root, "mnt/usb0/user/app/PPSA05555/metaphor.bin"), drive: "USB 1", folder: false, title: null },
    ],
    more: false,
  });
});

test("stops at 200 results and says there are more", async () => {
  const { body } = await search("clip");
  expect(body.results).toHaveLength(200);
  expect(body.more).toBe(true);
});

test("an empty search is refused", async () => {
  expect((await search("")).status).toBe(400);
});
