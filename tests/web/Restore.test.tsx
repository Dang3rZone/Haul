// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../web/src/App";
import { tarFolder, type Drive } from "../../web/src/api";
import { reply, stubFetch } from "./stub";

const GB = 1024 ** 3;

const drives: Drive[] = [
  { id: "internal", label: "Internal", path: "/user", roots: ["/data", "/data/homebrew"], total: 800 * GB, free: 200 * GB },
  { id: "usb0", label: "USB 1", path: "/mnt/usb0", roots: ["/mnt/usb0", "/mnt/usb0/homebrew"], total: 1000 * GB, free: 1 * GB },
];

let checks: string[];
let posts: string[];
let check: { status: number; body: unknown };

beforeEach(() => {
  checks = [];
  posts = [];
  check = { status: 200, body: {} };
  stubFetch((url, init) => {
    if (url === "/api/drives") return reply({ drives });
    if (url === "/api/games") return reply({ games: [] });
    if (url === "/api/tasks") return reply({ tasks: [] });
    if (url.startsWith("/api/files/upload?")) {
      if (init?.method !== "POST") return checks.push(url), reply(check.body, check.status);
      posts.push(url);
      return reply({ path: "/x" }, 201);
    }
  });
});

afterEach(cleanup);

/** A ustar header block (type 0 file, 5 folder, x pax), with the path's folders in the prefix when given. */
function block(name: string, type = "0", size = 0, prefix = "") {
  const h = new Uint8Array(512);
  const put = (text: string, at: number) => h.set(new TextEncoder().encode(text), at);
  put(name, 0);
  put(size.toString(8).padStart(11, "0"), 124);
  put(type, 156);
  put("ustar\u000000", 257);
  put(prefix, 345);
  return h;
}
/** A pax header with one path record, as Haul's download writes for a long name. */
function pax(path: string) {
  const rest = ` path=${path}\n`;
  let n = rest.length + 1;
  while (String(n).length + rest.length !== n) n++;
  const data = new TextEncoder().encode(n + rest);
  const padded = new Uint8Array(Math.ceil(data.length / 512) * 512);
  padded.set(data);
  return [block("PaxHeader", "x", data.length), padded];
}
const tarFile = (name: string, ...parts: Uint8Array<ArrayBuffer>[]) => new File([...parts, new Uint8Array(1024)], name);

test("tarFolder reads the folder from the first header: its name, its ustar prefix or a pax path before it", async () => {
  expect(await tarFolder(tarFile("a.tar", block("Saros/", "5")))).toBe("Saros");
  expect(await tarFolder(tarFile("a.tar", block("param.json", "0", 0, "Saros/sce_sys")))).toBe("Saros");
  const long = `Saros ${"x".repeat(120)}`;
  expect(await tarFolder(tarFile("a.tar", ...pax(`${long}/sce_sys`), block("PaxHeader/sce_sys", "5")))).toBe(long);
  expect(await tarFolder(new File([new Uint8Array(2048).fill(1)], "a.tar"))).toBeNull();
});

async function openRestore() {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Restore" }));
  return screen.getByRole("dialog", { name: "Restore" });
}
const pick = (dialog: HTMLElement, file: File) => fireEvent.change(within(dialog).getByLabelText("File to restore"), { target: { files: [file] } });

test("a tar restores as the folder it holds, unpacked on the way in, wherever there's room", async () => {
  const dialog = await openRestore();
  const file = tarFile("backup.tar", block("Saros Backup/", "5"));
  pick(dialog, file);
  expect(await within(dialog).findByRole("heading", { name: "Saros Backup" })).toBeTruthy();
  expect(within(dialog).getByText("From backup.tar")).toBeTruthy();
  const places = within(dialog).getAllByRole("button").filter((b) => b.classList.contains("destination"));
  expect(places.map((b) => b.getAttribute("aria-label"))).toEqual([
    "Internal › data 200.0 GB free after",
    "Internal › homebrew 200.0 GB free after",
    "USB 1 › root 1024.0 MB free after",
    "USB 1 › homebrew 1024.0 MB free after",
  ]);
  fireEvent.click(places[3]);
  await vi.waitFor(() => expect(posts).toEqual([`/api/files/upload?path=%2Fmnt%2Fusb0%2Fhomebrew&name=Saros%20Backup&size=${file.size}&tar=1`]));
  expect(checks).toEqual(posts);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("any other file restores as itself", async () => {
  const dialog = await openRestore();
  pick(dialog, new File(["abc"], "Saros.exfat"));
  fireEvent.click(await within(dialog).findByRole("button", { name: /^Internal › homebrew/ }));
  await vi.waitFor(() => expect(posts).toEqual(["/api/files/upload?path=%2Fdata%2Fhomebrew&name=Saros.exfat&size=3"]));
});

test("a .tar that isn't one is refused before anything is sent, and a clash offers Keep both or Replace (#265)", async () => {
  const dialog = await openRestore();
  pick(dialog, new File(["not a tar"], "bad.tar"));
  expect((await within(dialog).findByRole("alert")).textContent).toBe("bad.tar isn't a tar Haul can restore.");
  expect(within(dialog).queryAllByRole("button").filter((b) => b.classList.contains("destination"))).toEqual([]);

  check = { status: 409, body: { error: "exists", suggestion: "Saros (2)" } };
  pick(dialog, tarFile("Saros.tar", block("Saros/", "5")));
  fireEvent.click(await within(dialog).findByRole("button", { name: /^USB 1 › root/ }));
  let clash = await screen.findByRole("dialog", { name: "Saros is already there" });
  expect(posts).toEqual([]);
  check = { status: 200, body: {} };
  fireEvent.click(within(clash).getByRole("button", { name: "Keep both as Saros (2)" }));
  await vi.waitFor(() => expect(posts).toEqual([`/api/files/upload?path=%2Fmnt%2Fusb0&name=Saros%20(2)&size=1536&tar=1`]));
  // The restore started, so the dialog closed: Replace from a fresh one.
  check = { status: 409, body: { error: "exists", suggestion: "Saros (2)" } };
  cleanup();
  const again = await openRestore();
  pick(again, tarFile("Saros.tar", block("Saros/", "5")));
  fireEvent.click(await within(again).findByRole("button", { name: /^USB 1 › root/ }));
  clash = await screen.findByRole("dialog", { name: "Saros is already there" });
  check = { status: 200, body: {} };
  fireEvent.click(within(clash).getByRole("button", { name: "Replace" }));
  await vi.waitFor(() => expect(posts[1]).toBe(`/api/files/upload?path=%2Fmnt%2Fusb0&name=Saros&size=1536&tar=1&replace=1`));
});

test("Restore is hidden on the PS5, which has nothing to restore from", async () => {
  const ua = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");
  Object.defineProperty(window.navigator, "userAgent", { value: "Mozilla/5.0 (PlayStation; PlayStation 5/13.00) AppleWebKit/605.1.15", configurable: true });
  try {
    render(<App />);
    await screen.findByRole("button", { name: "Grid view" });
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
  } finally {
    if (ua) Object.defineProperty(window.navigator, "userAgent", ua);
    else delete (window.navigator as { userAgent?: string }).userAgent;
  }
});
