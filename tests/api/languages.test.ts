import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

let server: Server;
let root: string;
const game = "mnt/usb0/homebrew/Lang Game";

function file(path: string, content: string | Buffer) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

const languages = async (path: string) => {
  const res = await fetch(`${server.base}/api/files/languages?path=${encodeURIComponent(join(root, path))}`);
  return { status: res.status, body: await res.json() };
};

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-lang-"));
  mkdirSync(join(root, "user"));
  // A tag the table doesn't know is left out, and braces inside titles don't end the object early.
  const declared = ["en-US", "fr-FR", "de-DE", "ja-JP", "es-ES", "es-419", "xx-XX"];
  const params = Object.fromEntries(declared.map((tag) => [tag, { titleName: "Lang Game }" }]));
  file(`${game}/sce_sys/param.json`, JSON.stringify({ titleId: "PPSA05555", localizedParameters: { defaultLanguage: "en-US", ...params } }));
  const sizes: Record<string, number> = {
    "audio/en/voice.bnk": 1000, // a two letter code as a whole folder name
    "audio/fr/voice.bnk": 100,
    "text/French_subs.txt": 10, // an English name as a word of its own
    "audio/DE_de/a.bnk": 20, // a tag with _, in any case
    "audio/de-DE/b.bnk": 200,
    "audio/voice_ja-JP.bnk": 300,
    "audio/es-419/c.bnk": 50, // the tag tells the two Spanish apart
    "audio/Español/d.bnk": 40, // their own name doesn't: it names both, so it counts for none
    "audio/French_German.bnk": 7, // two languages count for none
    "movies/fr.mp4": 5, // a two letter code counts only as a folder
    "Frenchy/e.bin": 3, // not a word of its own
    "audio/pt/f.bnk": 17, // a language the game doesn't declare
    "sce_sys/fr/g.dat": 9, // never sce_sys, executables or packs
    "French.prx": 11,
    "ampr_French.bin": 13,
  };
  for (const [path, size] of Object.entries(sizes)) file(`${game}/${path}`, Buffer.alloc(size));
  server = await startServer(root);
});

afterAll(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

test("lists the declared languages with the bytes of the files that name each one alone", async () => {
  expect(await languages(game)).toEqual({
    status: 200,
    body: {
      languages: [
        { tag: "de-DE", name: "German", size: 220, default: false },
        { tag: "en-US", name: "English", size: 1000, default: true },
        { tag: "es-419", name: "Spanish", size: 50, default: false },
        { tag: "es-ES", name: "Spanish", size: 0, default: false },
        { tag: "fr-FR", name: "French", size: 110, default: false },
        { tag: "ja-JP", name: "Japanese", size: 300, default: false },
      ],
    },
  });
});

test("a folder that declares no languages has none, and only game drives are walked", async () => {
  expect(await languages("mnt/usb0/homebrew")).toEqual({ status: 200, body: { languages: [] } });
  expect((await languages("mnt")).status).toBe(403);
  expect((await languages(`${game}/French.prx`)).status).toBe(400);
});

test("sizes are unknown when something below couldn't be read", async () => {
  // A tree deeper than PATH_MAX, built and taken apart by renames so no single call needs the long path.
  const name = "d".repeat(250);
  mkdirSync(join(root, "deep0", name), { recursive: true });
  for (let i = 1; i < 18; i++) {
    mkdirSync(join(root, `deep${i}`));
    renameSync(join(root, `deep${i - 1}`), join(root, `deep${i}`, name));
  }
  renameSync(join(root, "deep17"), join(root, game, "deep"));
  try {
    expect((await languages(game)).body.languages.map((l: { size: number | null }) => l.size)).toEqual(Array(6).fill(null));
  } finally {
    let top = join(root, game, "deep");
    for (let i = 0; i < 18; i++) {
      renameSync(join(top, name), join(root, `up${i}`));
      rmSync(top, { recursive: true });
      top = join(root, `up${i}`);
    }
    rmSync(top, { recursive: true });
  }
});
