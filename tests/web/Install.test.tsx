// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { App } from "../../web/src/App";
import type { Drive, Game, Library, Task } from "../../web/src/api";
import { reply, stubFetch } from "./stub";

// Installing a game's .pkg from Games (#250).
const GB = 1024 ** 3;
const drives: Drive[] = [{ id: "usb0", label: "USB 1", path: "/mnt/usb0", roots: ["/mnt/usb0"], total: 1000 * GB, free: 100 * GB }];
const pkg = (name: string, path: string, extra: Partial<Game> = {}): Game => ({ drive: "usb0", kind: "package", name, titleId: "PPSA00001", path, icon: false, size: 3.5 * GB, ...extra });
const games: Game[] = [
  pkg("Nine Sols", "/mnt/usb0/nine.pkg"),
  pkg("Nine Sols DLC", "/mnt/usb0/dlc.pkg", { dlc: true }),
  pkg("Nine Sols", "/mnt/usb0/update.pkg", { update: true }),
  { drive: "usb0", kind: "folder", name: "Folder", titleId: "PPSA00002", path: "/mnt/usb0/Folder", icon: false, size: null, packing: "plain" },
  // Installed in 1.0, so the same version (written another way) is off and a newer one isn't.
  pkg("Sols 1.0", "/mnt/usb0/sols-1.0.pkg", { titleId: "PPSA00004", version: "01.000.000" }),
  pkg("Sols 1.1", "/mnt/usb0/sols-1.1.pkg", { titleId: "PPSA00004", version: "01.001.000" }),
  { drive: "internal", kind: "installed", name: "Sols", titleId: "PPSA00004", path: "/user/app/PPSA00004", icon: false, size: null, version: "1.0" },
];
const parked: Game[] = [pkg("Parked", "smb://pc/haul/parked.pkg", { drive: "library", titleId: "PPSA00003" })];
const saved: Library = { host: "pc", share: "haul", user: "haul", password: true, error: null, total: 2000 * GB, free: 500 * GB };
const task = (from: string, state: Task["state"]): Task => ({ id: 1, from, to: null, kind: "install", state, done: GB, total: 3.5 * GB, error: null });
let library: Library | null;
let posts: string[];
let installReply: Response | undefined;
let polls: Task[][];

beforeEach(() => {
  library = saved;
  posts = [];
  installReply = undefined;
  polls = [[]];
  window.history.replaceState(null, "", "/#drive=usb0");
  stubFetch((url, init) => {
    if (init?.method === "POST") {
      posts.push(url);
      return installReply ?? reply({ id: 1 }, 202);
    }
    if (url === "/api/drives") return reply({ drives });
    if (url === "/api/games") return reply({ games });
    if (url === "/api/library") return reply({ library });
    if (url === "/api/library/games") return reply({ games: parked });
    if (url === "/api/tasks") return reply({ tasks: polls.length > 1 ? polls.shift() : polls[0] });
    if (url.startsWith("/api/loader")) return reply({ registered: false });
  });
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

test("a game's .pkg has Install, on a console drive and in the library, and DLC, updates and folders don't", async () => {
  render(<App />);
  await screen.findByRole("button", { name: "Install Nine Sols" });
  expect(screen.getAllByRole("button", { name: /^Install / }).map((b) => b.getAttribute("aria-label"))).toEqual(["Install Nine Sols", "Install Sols 1.0", "Install Sols 1.1"]);
  expect(screen.getByRole("button", { name: "Install Nine Sols" }).closest(".game")!.className).toBe("game pkg");
  expect(screen.getByRole("button", { name: "Delete Folder" }).closest(".game")!.className).toBe("game");
  window.history.replaceState(null, "", "/#drive=library");
  cleanup();
  render(<App />);
  await screen.findByRole("button", { name: "Install Parked" });
});

test("Install asks first with the space it needs, queues the install, and shows a refusal's reason", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Install Nine Sols" }));
  const dialog = screen.getByRole("dialog", { name: "Install Nine Sols" });
  expect(dialog.textContent).toContain("Needs 3.5 GB on Internal or the M.2 SSD, whichever the console's install location picks, with 3 GB left on Internal.");
  installReply = reply({ error: "not enough space" }, 507);
  fireEvent.click(within(dialog).getByRole("button", { name: "Install" }));
  expect(await within(dialog).findByRole("alert")).toHaveProperty("textContent", "not enough space");
  expect(posts).toEqual(["/api/install?path=%2Fmnt%2Fusb0%2Fnine.pkg"]);
  installReply = undefined;
  fireEvent.click(within(dialog).getByRole("button", { name: "Install" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(posts.length).toBe(2);
});

test("the dock names an install, and once a console drive's .pkg is installed Haul asks what becomes of it", async () => {
  polls = [[], [task("/mnt/usb0/nine.pkg", "running")], [task("/mnt/usb0/nine.pkg", "done")]];
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Install Nine Sols" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Install" }));
  await screen.findByText("Install nine.pkg", { selector: ".task-title" });
  const dialog = await screen.findByRole("dialog", { name: "Nine Sols is installed" }, { timeout: 3000 });
  expect(within(dialog).getAllByRole("button").map((b) => b.textContent)).toEqual(["Keep .pkg", "Haul to library", "Delete .pkg"]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Haul to library" }));
  await screen.findByRole("dialog", { name: /Haul Nine Sols/ });
});

test("Delete .pkg opens the usual delete confirm, and without a library there's no Haul to library", async () => {
  library = null;
  polls = [[task("/mnt/usb0/nine.pkg", "running")], [task("/mnt/usb0/nine.pkg", "done")]];
  render(<App />);
  const dialog = await screen.findByRole("dialog", { name: "Nine Sols is installed" }, { timeout: 3000 });
  expect(within(dialog).queryByRole("button", { name: "Haul to library" })).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete .pkg" }));
  expect((await screen.findByRole("dialog", { name: "Delete Nine Sols" })).textContent).toContain("/mnt/usb0/nine.pkg");
});

test("a library .pkg's install just ends in the dock", async () => {
  polls = [[task("smb://pc/haul/parked.pkg", "running")], [task("smb://pc/haul/parked.pkg", "done")]];
  render(<App />);
  await waitFor(() => expect(document.querySelector(".task.done")).not.toBeNull(), { timeout: 3000 });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("Install is off for a .pkg whose title is installed in the same version, and says so", async () => {
  render(<App />);
  const off = await screen.findByRole("button", { name: "Install Sols 1.0" });
  expect(off.getAttribute("aria-disabled")).toBe("true");
  expect(document.getElementById(off.getAttribute("aria-describedby")!)!.textContent).toBe("Installed in this version");
  fireEvent.click(off);
  expect(screen.queryByRole("dialog")).toBeNull();
  const on = screen.getByRole("button", { name: "Install Sols 1.1" });
  expect(on.getAttribute("aria-disabled")).toBeNull();
  fireEvent.click(on);
  screen.getByRole("dialog", { name: "Install Sols 1.1" });
});
