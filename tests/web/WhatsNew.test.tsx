// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { App } from "../../web/src/App";
import { reply, stubFetch } from "./stub";

const notes = readFileSync("release-notes.txt", "utf8");

function serve(version: string) {
  stubFetch((url) => {
    if (url === "/api/drives") return reply({ drives: [] });
    if (url === "/api/games") return reply({ games: [] });
    if (url === "/api/tasks") return reply({ tasks: [] });
    if (url === "/api/version") return reply({ name: "Haul", version });
  });
  render(<App />);
}

beforeEach(() => localStorage.clear());
afterEach(cleanup);

test("after an update the notes show once, without the tag's title line, and Got it has focus", async () => {
  serve("0.3.2");
  const dialog = await screen.findByRole("dialog", { name: "What's new in Haul 0.3.2" });
  const text = dialog.querySelector(".notes")!.textContent!;
  expect(text).toBe(notes.slice(notes.indexOf("\n") + 1).trim());
  expect(text).not.toContain("by Dang3rZone");
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Got it" }));
  expect(dialog.querySelector(".notes")!.nextElementSibling!.textContent).toBe(
    "If Haul saved you some space, a star on GitHub helps other people find it. github.com/Dang3rZone/Haul",
  );
  expect(screen.getByRole("link", { name: "github.com/Dang3rZone/Haul" }).getAttribute("href")).toBe("https://github.com/Dang3rZone/Haul");
  expect(screen.getByRole("link", { name: "All releases" }).getAttribute("href")).toBe("https://github.com/Dang3rZone/Haul/releases");
  fireEvent.click(screen.getByRole("button", { name: "Got it" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  cleanup();
  serve("0.3.2");
  await screen.findByRole("button", { name: "What's new" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("O closes it and it stays closed for that version, but the next version shows again", async () => {
  serve("0.3.2");
  await screen.findByRole("dialog");
  // The dialog can show before its Back handler is wired up on a slow machine, and Esc does nothing until then.
  await waitFor(() => {
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  cleanup();
  serve("0.4.0");
  await screen.findByRole("dialog", { name: "What's new in Haul 0.4.0" });
});

test("a dev build never shows it by itself, and What's new opens it any time", async () => {
  serve("0.0.0-abc1234");
  const link = await screen.findByRole("button", { name: "What's new" });
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(link);
  await screen.findByRole("dialog", { name: "What's new in Haul 0.0.0-abc1234" });
});

// git drops lines starting with # from a tag message, and the tag is made from this file.
test("release-notes.txt has no lines starting with #", () => {
  expect(notes.split("\n").filter((line) => line.startsWith("#"))).toEqual([]);
});
