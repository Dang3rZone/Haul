// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../web/src/App";
import { t } from "../../web/src/i18n";
import { es } from "../../web/src/lang/es";
import { reply, stubFetch } from "./stub";

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const SRC = join(__dirname, "../../web/src");
const source = readdirSync(SRC)
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => readFileSync(join(SRC, f), "utf8"))
  .join("\n");
// Drive labels come from Haul in English.
const drives = readFileSync(join(__dirname, "../../src/drives.c"), "utf8");

test("every text the page translates has its Spanish, and every Spanish entry is still used", () => {
  const translated = [...source.matchAll(/\bt\("((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`) as string);
  expect(translated.length).toBeGreaterThan(100);
  // Text that is the same in both languages, so it needs no entry.
  const same = ["Haul {name}", "Info", "Info: {name}"];
  expect(translated.filter((text) => !(text in es) && !same.includes(text))).toEqual([]);
  // Drive labels, kinds and badges reach t() through a variable, so they only appear as plain literals.
  expect(Object.keys(es).filter((text) => !source.includes(JSON.stringify(text)) && !drives.includes(JSON.stringify(text)))).toEqual([]);
});

test("text with no entry falls back to English, with its values filled", () => {
  localStorage.setItem("haul.lang", "es");
  expect(t("Today")).toBe("Hoy");
  expect(t("{n} days ago", { n: 3 })).toBe("hace 3 días");
  expect(t("Nothing like this {x}", { x: 1 })).toBe("Nothing like this 1");
});

function serve() {
  stubFetch((url) => {
    if (url === "/api/drives") return reply({ drives: [{ id: "internal", label: "Internal", path: "/user", roots: ["/data"], total: 2048, free: 1024 }] });
    if (url === "/api/games") return reply({ games: [] });
    if (url === "/api/tasks") return reply({ tasks: [] });
    if (url === "/api/version") return reply({ name: "Haul", version: "1.0.0" });
  });
  render(<App />);
}

test("a Spanish browser opens Haul in Spanish, drive labels included", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("es-MX");
  serve();
  expect(await screen.findByRole("button", { name: "Juegos" })).toBeTruthy();
  expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Interno");
  expect(screen.getByRole("tab").textContent).toContain("1.0 KB libres de 2.0 KB");
  expect(screen.getByRole("button", { name: "Español" }).getAttribute("aria-pressed")).toBe("true");
  // So screen readers read it with a Spanish voice.
  expect(document.documentElement.lang).toBe("es");
});

test("the language switch saves the pick and reloads the page in it", async () => {
  const reload = vi.fn();
  vi.stubGlobal("location", { ...window.location, reload });
  serve();
  fireEvent.click(await screen.findByRole("button", { name: "Español" }));
  expect(localStorage.getItem("haul.lang")).toBe("es");
  expect(reload).toHaveBeenCalled();
});
