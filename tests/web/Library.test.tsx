// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../../web/src/App";
import type { Drive, Game, Library } from "../../web/src/api";
import { reply, stubFetch } from "./stub";

const GB = 1024 ** 3;
const drives: Drive[] = [{ id: "internal", label: "Internal", path: "/user", roots: ["/data"], total: 800 * GB, free: 200 * GB }];
const saros: Game = { drive: "internal", kind: "folder", name: "Saros", titleId: "PPSA07632", path: "/data/Saros", icon: false, size: 70 * GB };
const parked: Game[] = [
  { drive: "library", kind: "folder", name: "Saros", titleId: "PPSA07632", path: "smb://pc/haul/Saros", icon: false, size: null, version: "01.000.000" },
  { drive: "library", kind: "package", name: "Horizon.pkg", titleId: "PPSA01521", path: "smb://pc/haul/Horizon.pkg", icon: true, size: 134 * GB },
];
const saved: Library = { host: "pc", share: "haul", user: "haulshare", password: true, error: null, total: 1000 * GB, free: 400 * GB };

type Call = { url: string; headers?: Record<string, string> };
let calls: Call[];

/** A console with Saros on Internal and `library` saved, which save and remove change. `games` answers the
 * library's games, `send` answers test and save, and `move` answers moves. */
function serve(
  library: Library | null,
  { games = () => reply({ games: parked }) as unknown, send = () => reply({ library: saved }) as unknown, move = () => reply({ id: 1 }, 202) as unknown } = {},
) {
  calls = [];
  stubFetch((url, init) => {
    calls.push({ url, headers: init?.headers as Record<string, string> });
    if (url === "/api/drives") return reply({ drives });
    if (url === "/api/games") return reply({ games: [saros] });
    if (url === "/api/library") return reply({ library });
    if (url.startsWith("/api/library/save?")) library = saved;
    if (url === "/api/library/remove") library = null;
    if (url === "/api/library/games") return games();
    if (url.startsWith("/api/library/size?")) return reply({ size: 60 * GB });
    if (url.startsWith("/api/library/test?") || url.startsWith("/api/library/save?")) return send();
    if (url === "/api/library/remove") return reply({ library: null });
    if (url === "/api/leftovers") return reply({ leftovers: [] });
    if (url.startsWith("/api/move?")) return move();
  });
}

afterEach(cleanup);

const tabs = () => screen.findAllByRole("tab");
const card = (name: string, drive: string) => screen.getAllByRole("listitem").find((li) => li.textContent!.includes(name) && li.querySelector(".place")!.textContent!.startsWith(drive))!;

test("adds a library: Test names the failure, Save shows it as a drive with its games, which can be hauled but not played or deleted", async () => {
  let failing = true;
  serve(null, { send: () => (failing ? reply({ error: "login" }, 502) : reply({ library: saved })) });
  render(<App />);
  expect(await tabs()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Add a PC or NAS library" }));
  const dialog = screen.getByRole("dialog", { name: "PC or NAS library" });
  expect(within(dialog).getByText(/Open Haul on your PC, click Set up this PC/)).toBeTruthy();
  expect(within(dialog).getByText(/turn on file sharing \(SMB\)/)).toBeTruthy();
  expect(within(dialog).getByText(/Anyone on your network who can open Haul can reach this folder/)).toBeTruthy();
  // One script, saved under the name that picks setup or undo.
  // Set up this PC looks like the main button, Undo is a small link apart from it.
  const links = within(dialog).getAllByRole("link").map((a) => [a.textContent, a.className, a.getAttribute("href"), a.getAttribute("download")]);
  expect(links).toEqual([
    ["Set up this PC", "primary", "/haul-pc.cmd", "haul-setup.cmd"],
    ["Undo PC setup", "credit", "/haul-pc.cmd", "haul-undo.cmd"],
  ]);
  fireEvent.change(within(dialog).getByLabelText("Address"), { target: { value: " pc " } });
  fireEvent.change(within(dialog).getByLabelText("Share"), { target: { value: "haul" } });
  fireEvent.change(within(dialog).getByLabelText("User"), { target: { value: "haulshare" } });
  fireEvent.change(within(dialog).getByLabelText("Password"), { target: { value: "secret" } });

  fireEvent.click(within(dialog).getByRole("button", { name: "Test" }));
  expect((await within(dialog).findByRole("alert")).textContent).toBe("Wrong user or password. Type them exactly as the setup showed them.");
  const test = calls.find((c) => c.url.startsWith("/api/library/test?"))!;
  expect(test.url).toBe("/api/library/test?host=pc&share=haul&user=haulshare");
  expect(test.headers).toEqual({ "X-Library-Pass": "secret", "X-Haul": "1" });

  failing = false;
  fireEvent.click(within(dialog).getByRole("button", { name: "Test" }));
  expect((await within(dialog).findByText("Connected: 400.0 GB free of 1000.0 GB.")).getAttribute("role")).toBe("status");
  expect(screen.queryByRole("tab", { name: /Library/ })).toBeNull();

  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  const library = await screen.findByRole("tab", { name: /Library/ });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(library.getAttribute("aria-selected")).toBe("true");
  expect(library.textContent).toContain("400.0 GB free of 1000.0 GB");
  await screen.findByText("Horizon.pkg");
  const parkedSaros = card("Saros", "Library");
  expect(within(parkedSaros).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Haul Saros"]);
  expect(parkedSaros.textContent).toContain("Haul it to a console drive to play");
  // A folder's size is measured over the share, with Haul's library route.
  await waitFor(() => expect(parkedSaros.querySelector(".size")!.textContent).toBe("60.0 GB"));
  expect(calls.some((c) => c.url === `/api/library/size?path=${encodeURIComponent("smb://pc/haul/Saros")}`)).toBe(true);
  expect(screen.getByRole("button", { name: "Edit library" })).toBeTruthy();
});

test("a saved library's games load apart with their icons from the share, its copies show in Also on and stay out of Reclaim's duplicates", async () => {
  let answer: (r: Response) => void = () => {};
  serve(saved, { games: () => new Promise((resolve) => (answer = resolve)) });
  render(<App />);
  // The console's games show while the share still answers.
  expect(await screen.findByText("Saros")).toBeTruthy();
  expect((await tabs()).map((t) => t.textContent)).toEqual(["Internal200.0 GB free of 800.0 GB", "Library400.0 GB free of 1000.0 GB"]);
  answer(reply({ games: parked }));
  await waitFor(() => expect(card("Saros", "Internal").querySelector(".also")!.textContent).toBe("Library v01.000.000"));
  expect(within(card("Saros", "Internal")).getByRole("button", { name: "Haul Saros" })).toBeTruthy();
  // A library game's icon is read over the share.
  fireEvent.click(screen.getByRole("tab", { name: /Library/ }));
  expect(card("Horizon.pkg", "Library").querySelector("img")!.getAttribute("src")).toBe(`/api/library/icon?path=${encodeURIComponent("smb://pc/haul/Horizon.pkg")}`);

  fireEvent.click(screen.getByRole("button", { name: "Reclaim" }));
  expect(await screen.findByText("Nothing to free here.")).toBeTruthy();
});

test("edits keep the saved password unless one is typed, Remove takes the drive away", async () => {
  serve(saved);
  render(<App />);
  fireEvent.click(await screen.findByRole("tab", { name: /Library/ }));
  fireEvent.click(screen.getByRole("button", { name: "Edit library" }));
  const dialog = screen.getByRole("dialog");
  expect((within(dialog).getByLabelText("Address") as HTMLInputElement).value).toBe("pc");
  expect((within(dialog).getByLabelText("Password") as HTMLInputElement).placeholder).toBe("Saved. Leave empty to keep it.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Test" }));
  await within(dialog).findByText(/^Connected/);
  expect(calls.find((c) => c.url.startsWith("/api/library/test?"))!.headers).toEqual({ "X-Haul": "1" });

  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(screen.queryByRole("tab", { name: /Library/ })).toBeNull());
  await waitFor(() => expect(screen.getByRole("tab", { name: /Internal/ }).getAttribute("aria-selected")).toBe("true"));
  expect(screen.getByRole("button", { name: "Add a PC or NAS library" })).toBeTruthy();
});

test("saving another share drops the old share's games at once, and library places say Library alone", async () => {
  // The new share's list never comes, so what shows is what the save left.
  let lists = 0;
  serve(saved, { games: () => (lists++ ? new Promise(() => {}) : reply({ games: parked })) });
  render(<App />);
  fireEvent.click(await screen.findByRole("tab", { name: /Library/ }));
  await screen.findByText("Horizon.pkg");
  expect(card("Horizon.pkg", "Library").querySelector(".place")!.textContent).toBe("Library");
  fireEvent.click(screen.getByRole("button", { name: "Edit library" }));
  const dialog = screen.getByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Address"), { target: { value: "laptop" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByText("Horizon.pkg")).toBeNull();
  expect((await screen.findByRole("tab", { name: /Library/ })).getAttribute("aria-selected")).toBe("true");
});

test("a share that doesn't answer says why on its drive", async () => {
  serve({ ...saved, error: "unreachable", total: null, free: null });
  render(<App />);
  expect((await screen.findByRole("tab", { name: /Library/ })).textContent).toBe("LibraryNo answer from this address. Check that the PC is on and the address is the one the setup showed.");
  expect(calls.some((c) => c.url === "/api/library/games")).toBe(false);
});

test("a share slow to answer says the NAS is waking, on its drive and in Test, until it answers", async () => {
  const hold = () => {
    let answer = () => {};
    const held = new Promise<void>((r) => (answer = r));
    return { held, answer };
  };
  const load = hold();
  const tried = hold();
  serve(saved, { send: () => tried.held.then(() => reply({ library: saved })) });
  const served = fetch;
  stubFetch(async (url, init) => {
    if (url === "/api/library") await load.held;
    return served(url, init);
  });
  render(<App />);
  const waking = "Waking the NAS. This can take up to 30 seconds.";
  expect((await screen.findByRole("tab", { name: /Library/ }, { timeout: 4000 })).textContent).toBe(`Library${waking}`);
  expect((screen.getByRole("button", { name: "Edit library" }) as HTMLButtonElement).disabled).toBe(true);
  load.answer();
  await screen.findByText(/free of/, { selector: ".drive-free" });
  fireEvent.click(screen.getByRole("button", { name: "Edit library" }));
  const dialog = screen.getByRole("dialog", { name: "PC or NAS library" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Test" }));
  expect(within(dialog).getByText("Connecting…")).toBeTruthy();
  await within(dialog).findByText(waking, undefined, { timeout: 4000 });
  tried.answer();
  expect(await within(dialog).findByText(/^Connected:/)).toBeTruthy();
}, 15000);

const moves = () => calls.filter((c) => c.url.startsWith("/api/move?")).map((c) => decodeURIComponent(c.url.slice("/api/move?".length)));

test("a console game hauls into the library, and a library game hauls back to a console folder with no Play or download", async () => {
  serve(saved);
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Haul Saros" }));
  let dialog = screen.getByRole("dialog");
  expect(within(dialog).getByRole("region", { name: "Library" }).textContent).toContain("400.0 GB free");
  fireEvent.click(within(dialog).getByRole("button", { name: "Library 330.0 GB free after" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(moves()).toEqual(["path=/data/Saros&dest=smb://pc/haul"]);

  fireEvent.click(screen.getByRole("tab", { name: /Library/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Haul Horizon.pkg" }));
  dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText("Now in Library")).toBeTruthy();
  expect(within(dialog).getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual(["Internal"]);
  expect(within(dialog).queryByText(/loader/)).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Internal › data 66.0 GB free after" }));
  await waitFor(() => expect(moves()).toHaveLength(2));
  expect(moves()[1]).toBe("path=smb://pc/haul/Horizon.pkg&dest=/data");
});

test("a move the share refuses says why in words, and Library isn't offered while the share doesn't answer", async () => {
  serve(saved, { move: () => reply({ error: "login" }, 502) });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Haul Saros" }));
  fireEvent.click(screen.getByRole("button", { name: "Library 330.0 GB free after" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Wrong user or password. Type them exactly as the setup showed them.");
  cleanup();

  serve({ ...saved, error: "unreachable", total: null, free: null });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Haul Saros" }));
  expect(within(screen.getByRole("dialog")).queryByRole("region", { name: "Library" })).toBeNull();
});

test("the PS5 can't run the setup script, so its dialog only says to open Haul on the PC, and Spanish saves the script under Spanish names", async () => {
  serve(null);
  const ua = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");
  Object.defineProperty(window.navigator, "userAgent", { value: "Mozilla/5.0 (PlayStation; PlayStation 5/13.00) AppleWebKit/605.1.15", configurable: true });
  try {
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Add a PC or NAS library" }));
    expect(within(screen.getByRole("dialog")).getByText(/Open Haul on your PC/)).toBeTruthy();
    expect(within(screen.getByRole("dialog")).queryByRole("link")).toBeNull();
  } finally {
    if (ua) Object.defineProperty(window.navigator, "userAgent", ua);
    else delete (window.navigator as { userAgent?: string }).userAgent;
  }
  cleanup();

  localStorage.setItem("haul.lang", "es");
  try {
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Añadir una biblioteca de PC o NAS" }));
    expect(within(screen.getByRole("dialog")).getAllByRole("link").map((a) => a.getAttribute("download"))).toEqual(["haul-configurar.cmd", "haul-deshacer.cmd"]);
  } finally {
    localStorage.clear();
  }
});

test("games added or removed on the PC show without a reload: when the page is back in view, the drive opens, and every 30 s on screen", async () => {
  const fuga: Game = { drive: "library", kind: "folder", name: "Fuga", titleId: "PPSA05014", path: "smb://pc/haul/Fuga", icon: false, size: null };
  const visible = (state: DocumentVisibilityState) => {
    Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
  };
  const lists = () => calls.filter((c) => c.url === "/api/library/games").length;
  let shared = parked;
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    visible("visible");
    serve(saved, { games: () => reply({ games: shared }) });
    render(<App />);
    fireEvent.click(await screen.findByRole("tab", { name: /Library/ }));
    await screen.findByText("Horizon.pkg");
    shared = parked.concat(fuga);
    await act(() => vi.advanceTimersByTimeAsync(30000));
    await screen.findByText("Fuga");
    shared = [fuga];
    visible("hidden");
    visible("visible");
    await waitFor(() => expect(screen.queryByText("Horizon.pkg")).toBeNull());
    // Another drive open: no timer, but coming back into view and opening the library still list it again.
    fireEvent.click(screen.getByRole("tab", { name: /Internal/ }));
    const before = lists();
    await act(() => vi.advanceTimersByTimeAsync(60000));
    expect(lists()).toBe(before);
    visible("visible");
    await waitFor(() => expect(lists()).toBe(before + 1));
    shared = parked;
    fireEvent.click(screen.getByRole("tab", { name: /Library/ }));
    await screen.findByText("Horizon.pkg");
  } finally {
    vi.useRealTimers();
    Object.defineProperty(document, "visibilityState", { value: "prerender", configurable: true });
  }
});
