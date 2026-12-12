// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../web/src/App";
import type { Drive, Game, Running } from "../../web/src/api";
import { reply, stubFetch } from "./stub";

const GB = 1024 ** 3;
const drive = (id: string, label: string, path: string, roots: string[]): Drive => ({ id, label, path, roots, total: 1000 * GB, free: 100 * GB });
const drives: Drive[] = [
  drive("internal", "Internal", "/user", ["/data", "/data/homebrew"]),
  drive("ext1", "M.2 SSD", "/mnt/ext1", ["/mnt/ext1", "/mnt/ext1/homebrew"]),
  drive("usb0", "USB 1", "/mnt/usb0", ["/mnt/usb0", "/mnt/usb0/homebrew"]),
];
const game = (drive: string, kind: Game["kind"], name: string, titleId: string, path: string, extra: Partial<Game> = {}): Game => ({ drive, kind, name, titleId, path, icon: false, size: GB, ...extra });
const forza = game("ext1", "installed", "Forza Horizon 5", "PPSA22327", "/mnt/ext1/user/app/PPSA22327/app.pkg");
const metaphor = game("ext1", "installed", "Metaphor", "PPSA20800", "/mnt/ext1/user/app/PPSA20800/app.pkg");
const overdrive = game("ext1", "image", "Overdrive", "PPSA99058", "/mnt/ext1/homebrew/Overdrive.exfat", { mounted: true });
const spare = game("usb0", "image", "Overdrive", "PPSA99058", "/mnt/usb0/homebrew/Overdrive.exfat");
const moved = game("usb0", "folder", "Nine Sols", "PPSA11111", "/mnt/usb0/homebrew/Nine", { packing: "plain" });
const dlc = game("usb0", "package", "Nine Sols DLC", "PPSA11111", "/mnt/usb0/dlc.pkg", { dlc: true });

let games: Game[];
let loader: boolean;
let running: Running;
let playReply: { status: number; body: unknown };
let plays: string[];
let gameLoads: number;

beforeEach(() => {
  games = [forza, metaphor, overdrive, spare, moved, dlc];
  loader = true;
  running = { titleId: null };
  playReply = { status: 200, body: { started: true } };
  plays = [];
  gameLoads = 0;
  stubFetch((url) => {
    if (url === "/api/drives") return reply({ drives });
    if (url === "/api/games") {
      gameLoads++;
      return reply({ games, loader });
    }
    if (url === "/api/running") return reply(running);
    if (url.startsWith("/api/play?")) {
      plays.push(url);
      return reply(playReply.body, playReply.status);
    }
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function openPanel(drive: string, name: string) {
  window.history.replaceState(null, "", `/#drive=${drive}`);
  render(<App />);
  const cards = await screen.findAllByRole("button", { name: `Haul ${name}` });
  fireEvent.click(cards[0]);
  return screen.getByRole("dialog", { name: `Haul ${name}` });
}

/** The running game as the page asks for it when it comes back into view. */
async function nowRunning(titleId: string | null) {
  running = titleId ? { titleId, path: null, installed: true } : { titleId: null };
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
}

test("an install's card plays it, shows Starting until the console runs it, then Playing", async () => {
  window.history.replaceState(null, "", "/#drive=ext1");
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Play Forza Horizon 5" }));
  await waitFor(() => expect(plays).toEqual(["/api/play?id=PPSA22327"]));
  const button = screen.getByRole("button", { name: "Play Forza Horizon 5" }) as HTMLButtonElement;
  await waitFor(() => expect(button.textContent).toBe("Starting…"));
  expect(button.disabled).toBe(true);
  await nowRunning("PPSA22327");
  const card = button.closest("li")!;
  await waitFor(() => expect(within(card).getByText("Playing")).toBeTruthy());
  expect(button.textContent).toBe("Play");
  expect(button.disabled).toBe(true);
  // Closing the game offers Play again.
  await nowRunning(null);
  await waitFor(() => expect(button.disabled).toBe(false));
});

test("Play is only on the copy the console launches, and a spare copy says which one plays", async () => {
  const panel = await openPanel("ext1", "Overdrive");
  expect(within(panel).getByRole("button", { name: "Play Overdrive" })).toBeTruthy();
  cleanup();
  const other = await openPanel("usb0", "Overdrive");
  expect(within(other).queryByRole("button", { name: "Play Overdrive" })).toBeNull();
  expect(within(other).getByText("The home screen plays the copy on M.2 SSD.")).toBeTruthy();
});

test("no Play for DLC or for the running game", async () => {
  running = { titleId: "PPSA99058", path: "/mnt/ext1/homebrew/Overdrive.exfat", installed: false };
  const panel = await openPanel("usb0", "Overdrive");
  await waitFor(() => expect(within(panel).queryByText(/home screen plays/)).toBeNull());
  expect(within(panel).queryByRole("button", { name: /^Play/ })).toBeNull();
  cleanup();
  const dlcPanel = await openPanel("usb0", "Nine Sols DLC");
  expect(within(dlcPanel).queryByRole("button", { name: /^Play/ })).toBeNull();
  expect(within(dlcPanel).queryByText(/loader/)).toBeNull();
});

test("a copy no loader picked up yet waits, checks again every few seconds and shows Play once it's mounted", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const panel = await openPanel("usb0", "Nine Sols");
  expect(within(panel).getByText("Waiting for your loader to pick it up. Folders can take a few minutes.")).toBeTruthy();
  const loads = gameLoads;
  games = games.map((g) => (g === moved ? { ...g, mounted: true } : g));
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(gameLoads).toBe(loads + 1);
  await waitFor(() => expect(within(panel).getByRole("button", { name: "Play Nine Sols" })).toBeTruthy());
  // Nothing more is asked once a copy can be played.
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(gameLoads).toBe(loads + 1);
});

test("says when the loader isn't answering", async () => {
  loader = false;
  const panel = await openPanel("usb0", "Nine Sols");
  expect(within(panel).getByText("Your loader isn't answering.")).toBeTruthy();
});

test("asks before closing the running game: Back keeps it, Close and play swaps", async () => {
  playReply = { status: 409, body: { error: "another game is running", titleId: "PPSA20800" } };
  window.history.replaceState(null, "", "/#drive=ext1");
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Play Forza Horizon 5" }));
  const confirm = await screen.findByRole("dialog", { name: "Close Metaphor" });
  // Not drawn inside the card, which would hold it in the card and under the next one.
  expect(confirm.closest("li")).toBeNull();
  expect(within(confirm).getByRole("heading").textContent).toBe("Close Metaphor?");
  expect(within(confirm).getByText("Metaphor is running. Playing Forza Horizon 5 closes it, and anything not saved is lost.")).toBeTruthy();
  fireEvent.click(within(confirm).getByRole("button", { name: "Back" }));
  expect(screen.queryByRole("dialog", { name: "Close Metaphor" })).toBeNull();
  expect(document.documentElement.classList.contains("dialog-open")).toBe(false);
  expect(plays).toEqual(["/api/play?id=PPSA22327"]);

  fireEvent.click(screen.getByRole("button", { name: "Play Forza Horizon 5" }));
  playReply = { status: 200, body: { started: true } };
  fireEvent.click(within(await screen.findByRole("dialog", { name: "Close Metaphor" })).getByRole("button", { name: "Close and play" }));
  await waitFor(() => expect(plays.at(-1)).toBe("/api/play?id=PPSA22327&replace=1"));
});

test("names the running game Another game when it isn't listed", async () => {
  playReply = { status: 409, body: { error: "another game is running", titleId: "PPSA00001" } };
  window.history.replaceState(null, "", "/#drive=ext1");
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Play Forza Horizon 5" }));
  const confirm = await screen.findByRole("dialog", { name: "Close another game" });
  expect(within(confirm).getByText(/^Another game is running\./)).toBeTruthy();
});

test("a failed launch says why with its code, and Console log opens the lines it left", async () => {
  playReply = { status: 500, body: { error: "couldn't start it (0x80020010)" } };
  window.history.replaceState(null, "", "/#drive=ext1");
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Play Forza Horizon 5" }));
  const failed = await screen.findByRole("dialog", { name: "Couldn't start Forza Horizon 5" });
  expect(within(failed).getByRole("alert").textContent).toBe("Couldn't start it (0x80020010).");
  fireEvent.click(within(failed).getByRole("button", { name: "Console log" }));
  expect(((await screen.findByRole("searchbox", { name: "Search the log" })) as HTMLInputElement).value).toBe("PPSA22327");
  expect(screen.queryByRole("dialog", { name: "Couldn't start Forza Horizon 5" })).toBeNull();
});

test("a launch the loader isn't ready for says it's waiting", async () => {
  playReply = { status: 409, body: { error: "waiting for the loader" } };
  const panel = await openPanel("ext1", "Overdrive");
  fireEvent.click(within(panel).getByRole("button", { name: "Play Overdrive" }));
  const failed = await screen.findByRole("dialog", { name: "Couldn't start Overdrive" });
  expect(within(failed).getByRole("alert").textContent).toBe("Waiting for your loader to pick it up. Folders can take a few minutes.");
  // Closing it over the panel lets the page's scrolling areas scroll again.
  fireEvent.click(within(failed).getByRole("button", { name: "OK" }));
  expect(document.documentElement.classList.contains("dialog-open")).toBe(false);
});
