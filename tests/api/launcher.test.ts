import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const param = JSON.parse(readFileSync("assets/param.json", "utf8"));
const port = /#define DEFAULT_PORT (\d+)/.exec(readFileSync("src/main.c", "utf8"))![1];

test("the Media tab launcher opens Haul's own port in the PS5 browser", () => {
  expect(param.deeplinkUri).toBe(`http://127.0.0.1:${port}/`);
});

test("the launcher is a media app with a valid title ID and the name Haul", () => {
  expect(param.applicationCategoryType).toBe(65536);
  expect(param.titleId).toMatch(/^[A-Z]{4}\d{5}$/);
  expect(param.titleId).toBe(/#define TITLE_ID "(\w+)"/.exec(readFileSync("src/launcher.c", "utf8"))![1]);
  expect(param.localizedParameters[param.localizedParameters.defaultLanguage].titleName).toBe("Haul");
});

test("the tile's files are rewritten when they differ from the built-in ones, and registered again only then", () => {
  // The launcher only runs on the console, so this pins its shape: no keep-if-present
  // shortcut, and the install call sits behind the check that something was written.
  const src = readFileSync("src/launcher.c", "utf8");
  expect(src).toMatch(/if\(same_file\(path, data, size\)\) return 0;/);
  expect(src).toMatch(/if\(!param && !icon\) return 0;\s*if\(\(err = sceAppInstUtilInitialize\(\)\)/);
});

test("the PS5 build links SceIpmi before SceAppInstUtil, or the payload never starts", () => {
  // Linking only SceAppInstUtil made Haul die before it even opened its port. ftpsrv and
  // ps5-web-file-manager, whose launchers work, both link SceIpmi first.
  expect(readFileSync("Makefile", "utf8")).toMatch(/-lSceIpmi -lSceAppInstUtil/);
});
