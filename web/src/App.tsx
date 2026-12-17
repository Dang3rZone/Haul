import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownWideNarrow, FolderTree, History, Hourglass, Gamepad2, LayoutGrid, List, Pin as PinIcon, Plus, Recycle, Settings2, Search, Truck, Upload } from "lucide-react";
import wordmark from "./wordmark.png";
import { deleteItem, fetchDrives, fetchGames, fetchLanguages, fetchLibrary, fetchLibraryGames, fetchPins, fetchRunning, fetchSize, fetchUpdate, fetchVersion, isNewer, isRunning, onPs5, parentOf, rootName, trimmable, type Drive, type Game, type Languages, type Library, type Pin, type Running, type Task, type Update } from "./api";
import { formatBytes } from "./format";
import { shoulder, useBackButton } from "./close";
import { Files } from "./Files";
import { readPlace, writePlace, type Place } from "./place";
import { GameCard } from "./GameCard";
import { IconButton } from "./IconButton";
import { ConfirmDelete, DownloadFrame } from "./FileActions";
import { AfterInstall, ConfirmInstall } from "./Install";
import { failure, LibraryDialog, WAKING_AFTER_MS } from "./Library";
import { MoveDialog } from "./MoveDialog";
import { PlayGame } from "./Play";
import { QuitButton } from "./Quit";
import { Reclaim } from "./Reclaim";
import { RestoreDialog } from "./RestoreDialog";
import { Report } from "./Report";
import { UpdateNotice } from "./Update";
import { unseen, WhatsNew } from "./WhatsNew";
import { Tasks, useTasks } from "./Tasks";
import { language, LANGUAGES, setLanguage, t } from "./i18n";

const usedPercent = (drive: Drive) => (drive.total ? Math.round(((drive.total - drive.free) / drive.total) * 100) : 0);
/** Where (the sidebar's folders: one of the drive's roots, or null for everything) and What (the kind chips) combine. */
const inFolder = (game: Game, folder: string) => game.kind !== "installed" && parentOf(game.path) === folder;
/** The library as one more drive: the share's space when it answered, else an empty gauge. */
const libraryDrive = (library: Library): Drive => ({
  id: "library",
  label: t("Library"),
  path: `smb://${library.host}/${library.share}`,
  roots: [],
  total: library.total || 0,
  free: library.free || 0,
});
/** Shown while a saved share hasn't answered the first load yet. */
const WAKING: Library = { host: "", share: "", user: "", password: false, error: "waking", total: null, free: null };
const KINDS: [Game["kind"] | null, string][] = [
  [null, "All"],
  ["folder", "Folders"],
  ["image", "Images"],
  ["package", "Packages"],
  ["installed", "Installed"],
  ["payload", "Payloads"],
];

type Layout = "grid" | "list";

/** Remembers grid or list per browser. Storage can be missing or blocked, so failures fall back to grid. */
function useLayout(): [Layout, (layout: Layout) => void] {
  const [layout, setLayout] = useState<Layout>(() => {
    try {
      return localStorage.getItem("haul.layout") === "list" ? "list" : "grid";
    } catch {
      return "grid";
    }
  });
  const save = (next: Layout) => {
    setLayout(next);
    try {
      localStorage.setItem("haul.layout", next);
    } catch {
      /* not saved, still applied */
    }
  };
  return [layout, save];
}

/** What the console runs: asked when the page shows and every 5 s while it's visible, so the Playing label
 * follows the console without a reload. Nothing is asked while the page is hidden, which is while a game is
 * in front on the PS5, and coming back asks at once. */
function useRunning() {
  const [running, setRunning] = useState<Running | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const check = () => fetchRunning().then(setRunning, () => {});
    const watch = () => {
      clearInterval(timer);
      if (document.visibilityState !== "visible") return;
      check();
      timer = setInterval(check, 5000);
    };
    watch();
    document.addEventListener("visibilitychange", watch);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", watch);
    };
  }, []);
  return running;
}

/** Fetches folder sizes one at a time so a big scan never floods the console. A path measured once isn't
 * measured again when the games reload, so only moved, new or forgotten games are walked. `measure` lets the
 * Haul to panel ask for one game ahead of the queue. `forget` drops the games at or above the given paths, so
 * the next reload measures them again while their old size stays shown. */
function useSizes(games: Game[]) {
  const [sizes, setSizes] = useState<Record<string, number | null>>({});
  // Each path's walk, finished or running, so the queue and the panel never walk one twice. A failed one is
  // forgotten, so it's tried again after the next reload.
  const walks = useRef(new Map<string, Promise<void>>());

  const measure = useCallback((path: string) => {
    let walk = walks.current.get(path);
    if (!walk) {
      walk = fetchSize(path).then(
        (size) => setSizes((current) => ({ ...current, [path]: size })),
        () => {
          walks.current.delete(path);
        },
      );
      walks.current.set(path, walk);
    }
    return walk;
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (const game of games) {
        if (cancelled) return;
        if (game.size === null) await measure(game.path);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [games, measure]);

  const forget = useCallback((paths: string[]) => {
    for (const walked of walks.current.keys())
      if (paths.some((p) => p === walked || p.indexOf(walked + "/") === 0)) walks.current.delete(walked);
  }, []);

  return { sizes, measure, forget };
}

/** Each trimmable game's languages for Reclaim, asked one at a time like sizes from the first time Reclaim opens
 * (its walks read what the size walks cached). `forget` drops a game's answer, so the next reload asks again. */
function useLanguages(games: Game[], wanted: boolean) {
  const [languages, setLanguages] = useState<Record<string, Languages>>({});
  const [on, setOn] = useState(wanted);
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (wanted) setOn(true);
  }, [wanted]);

  useEffect(() => {
    if (!on) return;
    let cancelled = false;
    (async () => {
      for (const game of games.filter(trimmable)) {
        if (cancelled) return;
        if (asked.current.has(game.path)) continue;
        asked.current.add(game.path);
        // A failed one is asked again after the next reload.
        await fetchLanguages(game.path).then(
          (langs) => setLanguages((current) => ({ ...current, [game.path]: langs })),
          () => asked.current.delete(game.path),
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [games, on]);

  const forget = useCallback((path: string) => {
    asked.current.delete(path);
    setLanguages(({ [path]: _, ...rest }) => rest);
  }, []);
  return { languages, forget };
}

export function App() {
  const [drives, setDrives] = useState<Drive[] | null>(null);
  const [games, setGames] = useState<Game[]>([]);
  const [loader, setLoader] = useState(false);
  // undefined until asked, null when none is saved. Its games load apart, so a slow share never holds up the page.
  const [library, setLibrary] = useState<Library | null | undefined>(undefined);
  const [libraryGames, setLibraryGames] = useState<Game[]>([]);
  const [editingLibrary, setEditingLibrary] = useState(false);
  const all = useMemo(() => games.concat(libraryGames), [games, libraryGames]);
  const [start] = useState(readPlace);
  // Screen readers pick their voice from the page's lang. Picking a language reloads the page.
  useEffect(() => {
    document.documentElement.lang = language();
  }, []);
  const [driveId, setDriveId] = useState<string | null>(start.drive);
  const [folder, setFolder] = useState<string | null>(start.folder);
  const [filter, setFilter] = useState(start.q);
  const [kind, setKind] = useState(start.kind);
  const [sort, setSort] = useState(start.sort);
  const [filesPath, setFilesPath] = useState<string | null>(start.path);
  const [jump, setJump] = useState(0);
  const [pins, setPins] = useState<Pin[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [moving, setMoving] = useState<Game | null>(null);
  const [deleting, setDeleting] = useState<Game | null>(null);
  const [installing, setInstalling] = useState<Game | null>(null);
  /** The .pkg whose install just finished, to ask what becomes of it. Only a console drive's is asked about (it's
   * looked up in `games`), since a library .pkg is out of a loader's reach already. */
  const [installed, setInstalled] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // The Report a bug dialog, with the log search it opens on ("" opens the report).
  const [reporting, setReporting] = useState<string | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [view, setView] = useState<Place["view"]>(start.view);
  const [layout, setLayout] = useLayout();
  const [update, setUpdate] = useState<Update | null>(null);
  const running = useRunning();
  const { sizes, measure, forget: forgetSizes } = useSizes(all);
  const { languages, forget } = useLanguages(games, view === "reclaim");

  const loadLibrary = useCallback(() => {
    // With none saved the answer comes at once, so a slow one is a saved share waking up.
    const waking = setTimeout(() => setLibrary((current) => current || WAKING), WAKING_AFTER_MS);
    fetchLibrary().finally(() => clearTimeout(waking)).then((lib) => {
      setLibrary(lib);
      if (!lib || lib.error) return setLibraryGames([]);
      fetchLibraryGames().then(setLibraryGames, (e: Error) => {
        setLibrary({ ...lib, error: e.message });
        setLibraryGames([]);
      });
    }, () => setLibrary(null));
  }, []);
  const load = useCallback(() => {
    loadLibrary();
    Promise.all([fetchDrives(), fetchGames()])
      .then(([loadedDrives, { games: loadedGames, loader: answering }]) => {
        setDrives(loadedDrives);
        setGames(loadedGames);
        setLoader(answering);
        setDriveId((current) => (current === "library" || loadedDrives.some((d) => d.id === current) ? current : (loadedDrives[0]?.id ?? null)));
      })
      .catch((e: Error) => setError(e.message));
  }, [loadLibrary]);
  // Haul can't hear changes made on the PC, so the library is listed again when the page comes back into view,
  // when its drive is opened and every 30 s while it's on screen.
  const libraryOpen = view === "games" && driveId === "library";
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const watch = () => {
      clearInterval(timer);
      if (document.visibilityState !== "visible") return;
      loadLibrary();
      if (libraryOpen) timer = setInterval(loadLibrary, 30000);
    };
    if (libraryOpen) watch();
    document.addEventListener("visibilitychange", watch);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", watch);
    };
  }, [libraryOpen, loadLibrary]);
  // The library drive is gone (removed, or kept in the URL from before): back to the first drive.
  useEffect(() => {
    if (driveId === "library" && library === null && drives) setDriveId(drives[0]?.id ?? null);
  }, [driveId, library, drives]);
  const [filesRefresh, setFilesRefresh] = useState(0);
  const onTaskEnd = useCallback(
    (ended: Task[]) => {
      // A game's languages and size change with any task on it or inside it. Confirm deletes the shelf,
      // .<game folder>.languages.
      for (const task of ended) {
        const from = task.from.replace(/\/\.([^/]+)\.languages$/, "/$1");
        forget(from);
        forgetSizes([from, task.to || from]);
      }
      const pkg = ended.find((task) => task.kind === "install" && task.state === "done");
      if (pkg) setInstalled(pkg.from);
      load();
      setFilesRefresh((n) => n + 1);
    },
    [load, forget, forgetSizes],
  );
  const [uploading, setUploading] = useState(false);
  const { tasks, refresh, dismiss, said } = useTasks(onTaskEnd, uploading);
  // There's no resume, so closing or reloading the tab asks first while this page sends an upload.
  useEffect(() => {
    if (!uploading) return;
    const ask = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [uploading]);

  useEffect(load, [load]);
  // Pins are an extra: if they can't be read, pasting works as before. A finished task can make one go missing.
  useEffect(() => {
    fetchPins().then(setPins, () => {});
  }, [filesRefresh]);
  useEffect(() => {
    fetchUpdate().then(setUpdate);
    fetchVersion().then((v) => {
      setVersion(v);
      setShowNew(unseen(v));
    }, () => {});
  }, []);

  const place = { view, drive: driveId, folder, q: filter, kind, sort, path: filesPath };
  useEffect(() => writePlace(place), [view, driveId, folder, filter, kind, sort, filesPath]);
  useBackButton(() => view !== "games" && (setView("games"), true), () => writePlace(place));

  // L1 and R1 switch drives in Games (Reclaim has its own). Taking the key stops L1's default, the
  // browser's Back. One listener from the start reads the latest state, so a press right after the
  // drives load isn't missed.
  const shown = drives && library ? drives.concat(libraryDrive(library)) : drives;
  const switchDrive = useRef<(by: number) => boolean>(() => false);
  switchDrive.current = (by) => {
    if (view !== "games" || moving || !shown?.length) return false;
    const next = shown[(shown.findIndex((d) => d.id === driveId) + by + shown.length) % shown.length];
    setDriveId(next.id);
    setFolder(null);
    return true;
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const by = shoulder(e);
      if (by && switchDrive.current(by)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (error) {
    return (
      <p role="alert" className="fatal">
        {t("Could not load Haul: {error}", { error })}
      </p>
    );
  }
  if (stopped)
    return (
      <p role="status" className="loading">
        {t("Haul has stopped. Load haul.elf again to start it.")}
      </p>
    );
  if (!drives || !shown) return <p className="loading">{t("Loading…")}</p>;
  // The Haul to panel's places: the library's one folder, its share's top, while the share answers.
  const destinations = library && !library.error ? shown.map((d) => (d.id === "library" ? { ...d, roots: [d.path] } : d)) : drives;

  const drive = shown.find((d) => d.id === driveId);
  /** Opens Files at a pinned folder, from Games too. */
  const openPin = (path: string) => {
    setFilesPath(path);
    setView("files");
    setMoving(null);
    setJump((n) => n + 1);
  };
  // A pin's drive, or its parent folder when the drive isn't connected.
  const pinWhere = (path: string) =>
    (drives.find((d) => [d.path, ...d.roots].some((r) => path === r || path.indexOf(r + "/") === 0)) || { label: parentOf(path) }).label;
  const placeOf = (g: Game) => {
    const d = shown.find((x) => x.id === g.drive);
    if (!d) return "";
    // The library is one folder, its share's top, so its name alone says where.
    return d.id === "library" ? d.label : `${d.label} › ${g.kind === "installed" ? t("installed") : rootName(d, parentOf(g.path))}`;
  };
  // Copies by title ID across every drive. DLC and updates share their game's ID without being a copy of it.
  const copies = new Map<string, Game[]>();
  for (const g of all) if (g.titleId && !g.dlc && !g.update) copies.set(g.titleId, (copies.get(g.titleId) || []).concat(g));
  const alsoOn = (game: Game) => {
    const group = (game.titleId && copies.get(game.titleId)) || [];
    return group.includes(game) ? group.filter((g) => g !== game).map((g) => placeOf(g) + (g.version ? ` v${g.version}` : "")) : [];
  };
  const sizeOf = (game: Game) => game.size ?? sizes[game.path];
  // The console's time text sorts like the time, and "~" sorts after any of it (localeCompare wouldn't).
  const playedKey = (game: Game) => game.lastPlayed || "~";
  const onDrive = all.filter((g) => g.drive === driveId);
  const query = filter.trim().toLowerCase();
  const inWhere = onDrive.filter((g) => !folder || inFolder(g, folder));
  const visible = inWhere
    .filter((g) => !kind || g.kind === kind)
    .filter((g) => !query || g.name.toLowerCase().includes(query) || g.titleId?.toLowerCase().includes(query))
    // By size, games still being measured (or unreadable) go last. By last played, the oldest first, and by time
    // played, the least first, with games the console has no time for last. Ties keep the name order.
    .sort(
      (a, b) =>
        (sort === "size" && (sizeOf(b) ?? -1) - (sizeOf(a) ?? -1)) ||
        (sort === "played" && +(playedKey(a) > playedKey(b)) - +(playedKey(a) < playedKey(b))) ||
        (sort === "time" && (a.playTime || Infinity) - (b.playTime || Infinity)) ||
        a.name.localeCompare(b.name),
    );
  const closeDelete = () => {
    setDeleting(null);
    setDeleteError(null);
  };
  const installedPkg = installed ? games.find((g) => g.path === installed) : undefined;
  // The server refuses a .pkg whose title is installed in the same version, so its Install is off.
  const installedAlike = (pkg: Game) =>
    games.some((g) => g.kind === "installed" && g.titleId === pkg.titleId && !!g.version && !!pkg.version && !isNewer(g.version, pkg.version) && !isNewer(pkg.version, g.version));

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <Truck aria-hidden="true" />
          <img className="wordmark" src={wordmark} alt="Haul" />
        </div>
        <nav className="views" aria-label={t("View")}>
          <button aria-pressed={view === "games"} onClick={() => {
            setView("games");
            setMoving(null);
          }}>
            <Gamepad2 aria-hidden="true" />
            {t("Games")}
          </button>
          <button aria-pressed={view === "files"} onClick={() => {
            setView("files");
            setMoving(null);
          }}>
            <FolderTree aria-hidden="true" />
            {t("Files")}
          </button>
          <button aria-pressed={view === "reclaim"} onClick={() => {
            setView("reclaim");
            setMoving(null);
          }}>
            <Recycle aria-hidden="true" />
            {t("Reclaim")}
          </button>
        </nav>
        {pins.length > 0 && (
          <>
            <h2 className="section-title">{t("Pinned")}</h2>
            {/* Shortcuts: always navigate. Pasting into a pin is the row in Files. */}
            <div className="pins" role="group" aria-label={t("Pinned")}>
              {pins.map((pin) => (
                <button
                  key={pin.path}
                  aria-pressed={view === "files" && filesPath === pin.path}
                  disabled={pin.missing}
                  title={pin.missing ? t("{path} (missing)", { path: pin.path }) : pin.path}
                  onClick={() => openPin(pin.path)}
                >
                  <PinIcon aria-hidden="true" />
                  <span className="pin-name">{pin.path.slice(pin.path.lastIndexOf("/") + 1)}</span>
                  <span className="pin-where">{pinWhere(pin.path)}</span>
                </button>
              ))}
            </div>
          </>
        )}
        {view === "games" && (
          <>
            <h2 className="section-title">{t("Drives")}</h2>
            <div className="drives" role="tablist" aria-label={t("Drives")}>
              {shown.map((d) => (
                <button
                  key={d.id}
                  role="tab"
                  aria-selected={d.id === driveId}
                  className="drive"
                  onClick={() => {
                    setDriveId(d.id);
                    setMoving(null);
                    setFolder(null);
                  }}
                >
                  <span className="drive-label">{d.label}</span>
                  <span className="gauge" aria-hidden="true">
                    <span style={{ width: `${usedPercent(d)}%` }} />
                  </span>
                  <span className="drive-free">
                    {d.id === "library" && library && library.error
                      ? failure(library.error)
                      : t("{free} free of {total}", { free: formatBytes(d.free), total: formatBytes(d.total) })}
                  </span>
                </button>
              ))}
            </div>
            {library !== undefined && (
              <button className="library-button" disabled={library === WAKING} onClick={() => setEditingLibrary(true)}>
                {library ? <Settings2 aria-hidden="true" /> : <Plus aria-hidden="true" />}
                {library ? t("Edit library") : t("Add a PC or NAS library")}
              </button>
            )}
            {drive && (
              <div className="folders" aria-label={t("Folders")}>
                {[null, ...drive.roots].map((root) => (
                  <button key={root ?? "all"} aria-pressed={folder === root} onClick={() => setFolder(root)}>
                    {root ? rootName(drive, root) : t("Everything")}
                    <span className="count">{root ? onDrive.filter((g) => inFolder(g, root)).length : onDrive.length}</span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        <button className="report-bug" onClick={() => setReporting("")}>
          {t("Report a bug")}
        </button>
        <QuitButton onQuit={() => setStopped(true)} />
        {/* The running version, so a test build is told apart at a glance. With a newer release out, its notes
         * would only confuse. */}
        {version && (
          <span className="credit version">
            v{version}
            {!update && (
              <>
                {" · "}
                <button className="credit link" onClick={() => setShowNew(true)}>
                  {t("What's new")}
                </button>
              </>
            )}
          </span>
        )}
        <span className="credit languages" role="group" aria-label={t("Language")}>
          {LANGUAGES.map(([code, name], i) => (
            <Fragment key={code}>
              {i > 0 && " · "}
              <button className="credit link" aria-pressed={code === language()} onClick={() => {
                setLanguage(code);
                location.reload();
              }}>
                {name}
              </button>
            </Fragment>
          ))}
        </span>
        {update && version && <UpdateNotice update={update} current={version} onStarted={() => location.reload()} />}
        <a className="credit" href="https://github.com/Dang3rZone" target="_blank" rel="noopener noreferrer">
          {t("by Dang3rZone")}
        </a>
      </aside>

      <main className="main">
        {view === "files" ? (
          <Files start={filesPath} onPath={setFilesPath} refresh={filesRefresh} onQueued={refresh} onUploading={setUploading} jump={jump} pins={pins} onPins={setPins} />
        ) : view === "reclaim" ? (
          <Reclaim
            drives={drives}
            // A parked game is a backup, not a spare, so library copies stay out of the duplicates.
            groups={Array.from(copies.values())
              .map((group) => group.filter((g) => g.drive !== "library"))
              .filter((group) => group.length > 1)}
            sizeOf={sizeOf}
            placeOf={placeOf}
            running={running}
            onDelete={setDeleting}
            games={games}
            languages={languages}
            onQueued={refresh}
            packages={all.filter((g) => g.kind === "package" && !g.dlc && !g.update)}
            onPark={library && !library.error ? setMoving : undefined}
            onUninstalled={load}
          />
        ) : (
          <>
            <header className="toolbar">
              <h1>
                {drive?.label ?? t("No drives")}
                <span className="count">{visible.length}</span>
              </h1>
              <label className="search">
                <Search aria-hidden="true" />
                <input
                  type="search"
                  placeholder={t("Search by name or title ID")}
                  aria-label={t("Filter")}
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
              </label>
              <div className="toolbar-end">
                {/* The PS5's browser has nothing to restore from. */}
                {!onPs5() && (
                  <button className="restore" onClick={() => setRestoring(true)} aria-label={t("Restore")}>
                    <Upload aria-hidden="true" />
                    <span className="label">{t("Restore")}</span>
                  </button>
                )}
                <div className="layout-toggle">
                  <IconButton aria-pressed={sort === "size"} label={t("Sort by size")} onClick={() => setSort(sort === "size" ? null : "size")}>
                    <ArrowDownWideNarrow aria-hidden="true" />
                  </IconButton>
                  <IconButton aria-pressed={sort === "played"} label={t("Sort by last played")} onClick={() => setSort(sort === "played" ? null : "played")}>
                    <History aria-hidden="true" />
                  </IconButton>
                  <IconButton aria-pressed={sort === "time"} label={t("Sort by time played")} onClick={() => setSort(sort === "time" ? null : "time")}>
                    <Hourglass aria-hidden="true" />
                  </IconButton>
                </div>
                <div className="layout-toggle">
                  <IconButton aria-pressed={layout === "grid"} label={t("Grid view")} onClick={() => setLayout("grid")}>
                    <LayoutGrid aria-hidden="true" />
                  </IconButton>
                  <IconButton aria-pressed={layout === "list"} label={t("List view")} onClick={() => setLayout("list")}>
                    <List aria-hidden="true" />
                  </IconButton>
                </div>
              </div>
            </header>
            {/* What the sort does, in words, since its buttons are icons and hover text never shows on a phone. */}
            {sort && <p className="sort-hint">{sort === "size" ? t("Biggest first") : sort === "played" ? t("Played longest ago first") : t("Least played first")}</p>}
            {/* Empty kinds are hidden, except the selected one, so switching drives never hides the active filter. */}
            <div className="kinds" aria-label={t("Kinds")}>
              {KINDS.map(([k, label]) => {
                const count = k ? inWhere.filter((g) => g.kind === k).length : inWhere.length;
                return (
                  (!k || count > 0 || kind === k) && (
                    <button key={label} aria-pressed={kind === k} onClick={() => setKind(k)}>
                      {t(label)}
                      <span className="count">{count}</span>
                    </button>
                  )
                );
              })}
            </div>
            <ul className={`games ${layout}`}>
              {visible.map((game, i) => (
                <GameCard
                  key={game.path}
                  game={game}
                  size={sizeOf(game)}
                  place={placeOf(game)}
                  alsoOn={alsoOn(game)}
                  index={i}
                  running={isRunning(game, running)}
                  play={game.kind === "installed" && <PlayGame game={game} games={games} running={running} onLog={setReporting} />}
                  onMove={() => setMoving(game)}
                  onDelete={() => setDeleting(game)}
                  onInstall={game.kind === "package" && !game.dlc && !game.update ? () => setInstalling(game) : undefined}
                  installed={installedAlike(game)}
                />
              ))}
            </ul>
            {visible.length === 0 && (
              <p className="empty">{query ? t("Nothing matches the search.") : t("No games here yet.")}</p>
            )}
          </>
        )}
      </main>

      <Tasks tasks={tasks} onCancel={refresh} onDismiss={dismiss} />
      {/* The dock's live region, always in the page so screen readers hear what's put in it (#227). */}
      <p className="sr-only" role="status">
        {said}
      </p>
      <DownloadFrame />
      {moving && (
        <MoveDialog
          game={moving}
          size={moving.size ?? sizes[moving.path] ?? undefined}
          onMeasure={moving.size === null && !(moving.path in sizes) ? () => measure(moving.path) : undefined}
          drives={destinations}
          games={games}
          running={running}
          loader={loader}
          onRefresh={load}
          inUse={tasks.some((t) => (t.state === "queued" || t.state === "running") && ((t.kind !== "copy" && t.from === moving.path) || t.to === moving.path))}
          onClose={() => setMoving(null)}
          onLog={(search) => {
            setMoving(null);
            setReporting(search);
          }}
          onMoved={() => {
            setMoving(null);
            refresh();
          }}
        />
      )}
      {deleting && (
        <ConfirmDelete
          name={deleting.name}
          path={deleting.path}
          folder={deleting.kind === "folder"}
          size={typeof sizeOf(deleting) === "number" ? formatBytes(sizeOf(deleting) as number) : null}
          lastCopy={!deleting.titleId || games.filter((g) => g.titleId === deleting.titleId).length === 1}
          error={deleteError}
          onClose={closeDelete}
          onConfirm={() =>
            deleteItem(deleting.path, true).then(() => {
              closeDelete();
              refresh();
            }, (e: Error) => setDeleteError(e.message))
          }
        />
      )}
      {installing && (
        <ConfirmInstall
          pkg={installing}
          onClose={() => setInstalling(null)}
          onQueued={() => {
            setInstalling(null);
            refresh();
          }}
        />
      )}
      {installedPkg && (
        <AfterInstall
          pkg={installedPkg}
          onHaul={library && !library.error ? () => (setInstalled(null), setMoving(installedPkg)) : undefined}
          onDelete={() => (setInstalled(null), setDeleting(installedPkg))}
          onClose={() => setInstalled(null)}
        />
      )}
      {restoring && (
        <RestoreDialog
          drives={drives}
          onClose={() => setRestoring(false)}
          onStart={() => {
            setRestoring(false);
            setUploading(true);
            refresh();
          }}
          onEnd={() => {
            setUploading(false);
            refresh();
          }}
        />
      )}
      {editingLibrary && (
        <LibraryDialog
          library={library || null}
          onChange={(lib) => {
            setLibrary(lib);
            // The old share's games go until the new list comes.
            setLibraryGames([]);
            if (lib) {
              setDriveId("library");
              setFolder(null);
            }
            loadLibrary();
          }}
          onClose={() => setEditingLibrary(false)}
        />
      )}
      {reporting !== null && <Report search={reporting} onClose={() => setReporting(null)} />}
      {showNew && version && <WhatsNew version={version} onClose={() => setShowNew(false)} />}
    </div>
  );
}
