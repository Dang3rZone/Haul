import { t } from "./i18n";

export type Drive = {
  id: string;
  label: string;
  path: string;
  roots: string[];
  total: number;
  free: number;
};

/** How a game folder's files are packed. */
export type Packing = "plain" | "lz4" | "zstd";
/** The game folders whose languages can be removed: plain and zstd ones. */
export const trimmable = (game: Game) => game.kind === "folder" && (game.packing === "plain" || game.packing === "zstd");

export type Game = {
  drive: string;
  kind: "folder" | "image" | "package" | "payload" | "installed";
  name: string;
  titleId: string | null;
  path: string;
  icon: boolean;
  size: number | null;
  /** Installed games only: contentVersion (PS5) or APP_VER (PS4). */
  version?: string | null;
  /** Packages only: true for a DLC. */
  dlc?: boolean;
  /** PS4 packages only: true for a game update. */
  update?: boolean;
  /** Folders only: how the game's files are packed. */
  packing?: Packing;
  /** True when a loader mounted this copy: the one its tile uses. */
  mounted?: boolean;
  /** When the console last played this title, in its own UTC text ("2026-11-27 18:01:41.970"), when it has. */
  lastPlayed?: string;
  /** Seconds the signed-in user played this title, when the console has any. */
  playTime?: number;
};

export type FileEntry = {
  name: string;
  folder: boolean;
  link: boolean;
  size: number | null;
  mtime: number;
  title: string | null;
  /** On a game drive, outside the console's own folders: can be renamed or deleted. */
  writable?: boolean;
  /** Regular files anywhere, folders only on game drives. */
  downloadable?: boolean;
};
export type Listing = { root: string; path: string; entries: FileEntry[]; /** New folders and pastes can go here. */ writable?: boolean };

export type Task = {
  id: number;
  from: string;
  /** Null for a delete. */
  to: string | null;
  /** For an upload, from is the file name. */
  kind?: "move" | "copy" | "delete" | "upload" | "remove languages" | "put back languages" | "install";
  state: "queued" | "running" | "done" | "failed" | "canceled";
  done: number;
  total: number;
  error: string | null;
};

/** An API error with the server's JSON body, e.g. `{ error: "exists", suggestion: "Game (2)" }`. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: { error?: string; suggestion?: string; need?: number; free?: number; titleId?: string },
  ) {
    super(body.error ?? String(status));
  }
}

/** Every change carries the X-Haul header: the server refuses POSTs without it, which keeps other sites' pages out. */
async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init?.method === "POST" ? { ...init, headers: { ...(init.headers as Record<string, string>), "X-Haul": "1" } } : init);
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw body.error ? new ApiError(response.status, body) : new Error(`${url}: ${response.status}`);
  }
  return response.json();
}

const withPath = (endpoint: string, path: string) => `${endpoint}?path=${encodeURIComponent(path)}`;

/** Drive labels come in English from Haul and are shown in the page's language. */
export const fetchDrives = () => getJson<{ drives: Drive[] }>("/api/drives").then((r) => r.drives.map((d) => ({ ...d, label: t(d.label) })));
/** `loader` is true when a game loader answered for this listing. */
export const fetchGames = () => getJson<{ games: Game[]; loader?: boolean }>("/api/games").then((r) => ({ games: r.games, loader: r.loader === true }));
/** The PC or NAS library (#67): one SMB share. `password` is only whether one is saved. `error` is why the share
 * failed just now (login, access, share, unreachable or failed), with no space then. */
export type Library = { host: string; share: string; user: string; password: boolean; error: string | null; total: number | null; free: number | null };
export const fetchLibrary = () => getJson<{ library: Library | null }>("/api/library").then((r) => r.library);
/** Shaped like /api/games, with drive `library` and `smb://` paths. */
export const fetchLibraryGames = () => getJson<{ games: Game[] }>("/api/library/games").then((r) => r.games);
/** Tests settings, or saves them when `save`. The password goes in a header, and only when typed: without it Haul
 * keeps the saved one for the same address, share and user. */
export const connectLibrary = (save: boolean, host: string, share: string, user: string, pass: string) =>
  getJson<{ library: Library }>(`/api/library/${save ? "save" : "test"}?${new URLSearchParams({ host, share, user })}`, {
    method: "POST",
    headers: pass ? { "X-Library-Pass": pass } : {},
  }).then((r) => r.library);
export const removeLibrary = () => getJson<object>("/api/library/remove", { method: "POST" });
/** The game the console runs: the copy when it's pinned down, else every copy with the title ID. */
export type Running = { titleId: string | null; path?: string | null; installed?: boolean };
export const fetchRunning = () => getJson<Running>("/api/running");
/** Starts a game by its title ID. 409 `{error: "another game is running", titleId}` unless `replace`, which closes it. */
export const play = (titleId: string, replace = false) =>
  getJson<{ started: boolean }>(`/api/play?id=${encodeURIComponent(titleId)}${replace ? "&replace=1" : ""}`, { method: "POST" });

/** The server's rule for which listed copy runs, so the cards match what it refuses. */
export function isRunning(game: Game, running: Running | null) {
  // A library copy is parked, never running.
  if (!running || !running.titleId || game.titleId !== running.titleId || game.drive === "library") return false;
  if (running.installed) return game.kind === "installed";
  return !running.path || game.path === running.path;
}

/** null when the size couldn't be worked out (something in the tree couldn't be read). */
export const fetchSize = (path: string) =>
  getJson<{ size: number | null }>(withPath(path.startsWith("smb://") ? "/api/library/size" : "/api/size", path)).then((r) => r.size);
/** An image's icon is in the console's appmeta, found by the title ID its listing gave. A library game's is read
 * over the share. */
export const iconUrl = (game: Game) =>
  game.drive === "library"
    ? withPath("/api/library/icon", game.path)
    : withPath("/api/icon", game.path) + (game.kind === "image" && game.titleId ? `&id=${game.titleId}` : "");
export const fetchFiles = (path?: string) => getJson<Listing>(path === undefined ? "/api/files" : withPath("/api/files", path));
export const fileUrl = (path: string) => withPath("/api/files/read", path);
/** Names (and game names) matching a search on every game drive: /data, the other drives except their user/
 * folder, and every drive's installs. `more` when only the first 200 came back. */
export type SearchResult = { path: string; drive: string; folder: boolean; title: string | null };
export type Found = { results: SearchResult[]; more: boolean };
export const searchDrives = (q: string) => getJson<Found>(`/api/files/search?q=${encodeURIComponent(q)}`);

/** A file's text for the viewer. Errors come back as JSON with an "error" field. */
export async function fetchText(path: string) {
  const res = await fetch(fileUrl(path));
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body);
  }
  return res.text();
}

/** A pinned destination folder. `missing` when it's gone: it can only be unpinned then. */
export type Pin = { path: string; missing: boolean };
const pinsFrom = (url: string, init?: RequestInit) => getJson<{ pins: Pin[] }>(url, init).then((r) => r.pins);
export const fetchPins = () => pinsFrom("/api/pins");
/** Pins or unpins a folder and returns the new list. */
export const setPinned = (path: string, pinned: boolean) => pinsFrom(withPath(`/api/pins/${pinned ? "add" : "remove"}`, path), { method: "POST" });

/** What's left of a game that's gone (#48): its tile, app folder and appmeta (registration), or empty app
 * folders and appmeta (folders). */
/** A languages leftover is a shelf whose game folder is gone: no title ID, its game folder's name and `path`. */
export type Leftover = { titleId: string; name: string; drive: string; kind: "registration" | "folders" | "languages"; size: number; path?: string };
export const fetchLeftovers = () => getJson<{ leftovers: Leftover[] }>("/api/leftovers").then((r) => r.leftovers);
export const cleanLeftover = (titleId: string) => getJson(`/api/leftovers/clean?id=${encodeURIComponent(titleId)}`, { method: "POST" });
/** Reclaim's Uninstall of an installed game (#68): the console's own call, saves kept. */
export const uninstallGame = (titleId: string) => getJson(`/api/uninstall?id=${encodeURIComponent(titleId)}`, { method: "POST" });
/** Queues installing a game's .pkg, on a console drive or in the library, through the console's own installer (#250). */
export const installPackage = (path: string) => getJson(withPath("/api/install", path), { method: "POST" });
/** True when the console's game loader registered a game at `path` or inside it. */
export const isRegistered = (path: string) => getJson<{ registered: boolean }>(withPath("/api/loader", path)).then((r) => r.registered);
/** A package or disk image, which Info reads like a game folder. Payloads aren't games. */
export const gameFile = (name: string) => /\.(pkg|exfat|ffpkg|ffpfs|ffpfsc)$/i.test(name);
/** A folder's size and file count (null when something below couldn't be read), and its game when it is one.
 * A game file is one file, named by its package header or its file name. */
export type FolderInfo = { size: number | null; files: number | null; game: { titleId: string; name: string; version: string | null } | null };
export const fetchFolderInfo = (path: string) => getJson<FolderInfo>(withPath("/api/files/info", path));
/** A game folder's declared languages, plus any it holds without declaring, each with the bytes of the files that
 * name it alone, packed ones at what they take inside zstd or LZ4 packs (null when something below or the pack index
 * couldn't be read). Empty for a folder that declares none. Its `packing`: zstd and plain games' languages can be
 * removed (#172, #164), LZ4 removal isn't planned. `console` is the console's language tag, and `shelf` the removed
 * languages kept aside until Confirm or Put back. */
export type Language = { tag: string; name: string; declared: boolean; size: number | null; default: boolean };
export type Languages = { languages: Language[]; packing: Packing; console: string | null; shelf: { languages: string[]; size: number } | null };
export const fetchLanguages = (path: string) => getJson<Languages>(withPath("/api/files/languages", path));
async function fetchPlain(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response.text();
}

/** The diagnostics report: plain text to paste into a bug report. */
export const fetchDiagnostics = () => fetchPlain("/api/diagnostics");

/** Haul's log and the console log merged by time, oldest first, each line tagged with where it came from. Console
 * lines are stamped when Haul first saw them, so on a tie they go first. */
export async function fetchTimeline() {
  const [haul, konsole] = (await Promise.all([fetchPlain("/api/log"), fetchPlain("/api/klog")])).map((text) => text.split("\n").filter(Boolean));
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < haul.length || j < konsole.length) {
    const fromConsole = i === haul.length || (j < konsole.length && konsole[j].slice(0, 19) <= haul[i].slice(0, 19));
    const line = fromConsole ? konsole[j++] : haul[i++];
    out.push(`${line.slice(0, 19)} ${fromConsole ? "console" : "haul   "} ${line.slice(20)}`);
  }
  return out;
}

/** The running Haul's version. Dev builds are `0.0.0-<sha>`. */
export const fetchVersion = () => getJson<{ version: string }>("/api/version").then((r) => r.version);

export type Update = { version: string; url: string };

/** "0.10.0" is newer than "0.9.0". */
export function isNewer(a: string, b: string) {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  const i = x.findIndex((n, j) => n !== y[j]);
  return i >= 0 && x[i] > y[i];
}

/** A newer release on GitHub, or null. Dev builds (0.0.0-<sha>) don't ask, and any failure stays quiet:
 * an offline console, the rate limit, or the 404 while the repo is private. */
export async function fetchUpdate(): Promise<Update | null> {
  try {
    const version = await fetchVersion();
    if (version.includes("-")) return null;
    const release = await getJson<{ tag_name: string; html_url: string }>("https://api.github.com/repos/Dang3rZone/Haul/releases/latest");
    const latest = release.tag_name.replace(/^v/, "");
    return isNewer(latest, version) ? { version: latest, url: release.html_url } : null;
  } catch {
    return null;
  }
}

/** Has the payload manager update Haul. Resolves with the version it starts, once that copy is stored. */
export const startUpdate = () => getJson<{ version: string }>("/api/update", { method: "POST" });
export const quitHaul = () => getJson<object>("/api/quit", { method: "POST" });

export const fetchTasks = () => getJson<{ tasks: Task[] }>("/api/tasks").then((r) => r.tasks);
export const cancelTask = (id: number) => getJson<object>(`/api/tasks/cancel?id=${id}`, { method: "POST" });

export function moveItem(path: string, dest: string, name?: string) {
  const params = new URLSearchParams({ path, dest });
  if (name) params.set("name", name);
  return getJson<{ id: number }>(`/api/move?${params}`, { method: "POST" });
}

export const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/"));
export const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
/** The PS5's own browser, which can't save files or use a release page. */
export const onPs5 = () => /PlayStation/.test(navigator.userAgent);
/** A scan root as the UI names it: "root" for a drive's top folder, else its path below the drive's first
 * root ("data", "homebrew", "etaHEN/games"). */
export const rootName = (drive: Drive, root: string) =>
  root === drive.path ? t("root") : root === drive.roots[0] ? baseName(root) : root.slice(drive.roots[0].length + 1);

const post = (action: string, params: Record<string, string>) =>
  getJson<{ path?: string; id?: number }>(`/api/files/${action}?${new URLSearchParams(params)}`, { method: "POST" });
export const makeFolder = (parent: string, name: string) => post("mkdir", { path: parent, name });
export const renameItem = (path: string, name: string) => post("rename", { path, name });
/** With `uninstall`, deleting the last copy of a game a loader registered also removes its tile (Games and Reclaim). */
export const deleteItem = (path: string, uninstall = false) => post("delete", uninstall ? { path, uninstall: "1" } : { path });
/** Copies, or moves when `cut`. */
export const pasteItem = (cut: boolean, path: string, dest: string, name?: string) => post(cut ? "move" : "copy", name ? { path, dest, name } : { path, dest });
/** Queues removing a zstd game's languages, putting them back, or deleting them for good (Confirm). */
export const removeLanguages = (path: string, tags: string[]) => post("languages/remove", { path, remove: tags.join(",") });
export const restoreLanguages = (path: string) => post("languages/restore", { path });
export const confirmLanguages = (path: string) => post("languages/confirm", { path });
/** Uploads `file` into the folder `dir`. Haul checks it first, so a refusal comes before any data is sent.
 * `onStart` runs once Haul accepted it, while the data is sent. With `tar`, the file is a tar of one folder,
 * unpacked as it arrives as the folder `name`. With `replace`, it replaces what has the name once complete (#265). */
export async function uploadFile(dir: string, file: File, name = file.name, onStart?: () => void, tar = false, replace = false) {
  const query = `${withPath("/api/files/upload", dir)}&name=${encodeURIComponent(name)}&size=${file.size}${tar ? "&tar=1" : ""}${replace ? "&replace=1" : ""}`;
  await getJson(query);
  // Haul answers a cancelled or failed upload only once the body ends, so stop sending when its task ends.
  const before = Math.max(0, ...(await fetchTasks()).map((t) => t.id));
  const abort = new AbortController();
  const sent = getJson<{ path: string }>(query, { method: "POST", body: file, signal: abort.signal });
  const watch = setInterval(async () => {
    const task = (await fetchTasks().catch(() => [])).find((t) => t.id > before && t.kind === "upload" && t.to === `${dir}/${name}`);
    if (task && task.state !== "running") abort.abort();
  }, 1000);
  onStart?.();
  return sent.finally(() => clearInterval(watch));
}

/** The folder a tar holds, from its first entry (after a pax header's path record, which Haul's downloads
 * write for long names), so Haul can check the name before any data is sent. null when it isn't a ustar tar. */
export async function tarFolder(file: File): Promise<string | null> {
  const head = new Uint8Array(await file.slice(0, 64 * 1024).arrayBuffer());
  const text = (from: number, length: number) => new TextDecoder().decode(head.subarray(from, from + length)).split("\0")[0];
  const ustar = (at: number) => text(at + 257, 5) === "ustar";
  let at = 0;
  let path = "";

  if (!ustar(0)) return null;
  if (head[156] === 0x78) {
    const size = parseInt(text(124, 12), 8);
    path = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(text(512, size))?.[1] ?? "";
    at = 512 + Math.ceil(size / 512) * 512;
    if (!ustar(at)) return null;
  }
  if (!path) path = [text(at + 345, 155), text(at, 100)].filter(Boolean).join("/");
  return path.split("/")[0] || null;
}

const USTAR_SIZE_MAX = 0o77777777777;
const bytes = (text: string) => new TextEncoder().encode(text);

/** One ustar header block. */
function ustar(name: Uint8Array, type: string, size: number) {
  const h = new Uint8Array(512);
  const put = (at: number, text: string) => h.set(bytes(text), at);

  h.set(name.subarray(0, 99));
  put(100, type === "5" ? "0000755" : "0000644");
  put(124, (size > USTAR_SIZE_MAX ? 0 : size).toString(8).padStart(11, "0"));
  put(148, " ".repeat(8));
  put(156, type);
  put(257, "ustar\u000000");
  put(148, `${h.reduce((sum, b) => sum + b, 0).toString(8).padStart(6, "0")}\0`);
  return h;
}

const padding = (size: number) => new Uint8Array((512 - (size % 512)) % 512);

/** An entry's header blocks, with a pax header first when the path is 100 bytes or more or the size over
 * ustar's 8 GB, like Haul's folder downloads. */
function tarHeader(path: string, type: "0" | "5", size: number) {
  const name = bytes(path);
  const records = [name.length >= 100 && `path=${path}`, size > USTAR_SIZE_MAX && `size=${size}`]
    .filter((record): record is string => !!record)
    .map((record) => {
      const rest = bytes(` ${record}\n`).length;
      let length = rest + 1;
      while (String(length).length + rest !== length) length++;
      return `${length} ${record}\n`;
    })
    .join("");
  const pax = bytes(records);

  return pax.length ? [ustar(bytes("PaxHeader"), "x", pax.length), pax, padding(pax.length), ustar(name, type, size)] : [ustar(name, type, size)];
}

/** A tar of a folder picked on this device (each file's webkitRelativePath starts with the folder's name), as
 * the folder `name`, for uploadFile with `tar`. Built from the picked files without reading them, each folder
 * before what it holds, as Haul's reader needs. Browsers pick no empty folders, so none come along. */
export function folderTar(files: File[], name: string): File {
  const parts: BlobPart[] = [];
  const folders = new Set<string>();

  for (const file of files) {
    const path = [name, ...file.webkitRelativePath.split("/").slice(1)];
    for (let i = 1; i < path.length; i++) {
      const folder = path.slice(0, i).join("/");
      if (!folders.has(folder)) parts.push(...tarHeader(`${folder}/`, "5", 0));
      folders.add(folder);
    }
    parts.push(...tarHeader(path.join("/"), "0", file.size), file, padding(file.size));
  }
  return new File([...parts, new Uint8Array(1024)], `${name}.tar`);
}
