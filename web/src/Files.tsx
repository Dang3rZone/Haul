import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowUp, File, Folder, FolderSymlink, Gamepad2, Search } from "lucide-react";
import { ApiError, deleteItem, fetchFiles, fetchFolderInfo, makeFolder, parentOf, pasteItem, renameItem, folderTar, searchDrives, setPinned, uploadFile, type FileEntry, type Found, type Listing, type Pin } from "./api";
import { ActionBar, ConfirmDelete, InfoDialog, NamePrompt, PinnedFolders, UploadClash, type Clip, type Selected } from "./FileActions";
import { useBack } from "./close";
import { LoaderWarning } from "./LoaderWarning";
import { formatBytes } from "./format";
import { Viewer } from "./Viewer";
import { t } from "./i18n";
import { IconButton } from "./IconButton";

const day = (mtime: number) => new Date(mtime * 1000).toISOString().slice(0, 10);
const join = (folder: string, name: string) => (folder === "/" ? "" : folder) + "/" + name;
const nameOf = (listing: Listing) => (listing.path === listing.root ? "/" : listing.path.slice(listing.path.lastIndexOf("/") + 1));
/** A picked file's name, or a picked folder's ("" when the browser gave no folder). */
const uploadName = (item: File | File[]) => (Array.isArray(item) ? (item[0]?.webkitRelativePath ?? "").split("/")[0] : item.name);

/** Moves focus to the next or previous row in the same column. */
function step(e: KeyboardEvent<HTMLButtonElement>, by: number) {
  const buttons = Array.from(e.currentTarget.closest("ul")!.querySelectorAll<HTMLButtonElement>("button.row"));
  buttons[buttons.indexOf(e.currentTarget) + by]?.focus();
  e.preventDefault();
}

/** Column browser for the whole console: each folder you open adds a column to the right. Changes
 * (new folder, rename, copy, move, delete) are only allowed on game drives. */
type Props = {
  /** Folder to reopen, with every column on the way to it. */
  start?: string | null;
  /** Called with the deepest open folder, or null at the root. */
  onPath?: (path: string | null) => void;
  /** Bumped when a copy, move or delete finishes, so the open folders are read again. */
  refresh?: number;
  /** Called after a copy, move or delete is queued, so the moves dock starts following it. */
  onQueued?: () => void;
  /** Called with true while an upload from this page sends its data, so the dock follows it from its first byte. */
  onUploading?: (uploading: boolean) => void;
  /** Bumped to open `start` again while Files is open (a sidebar pin), keeping the clipboard. */
  jump?: number;
  /** The pinned folders, kept by App so the sidebar shows them too. */
  pins?: Pin[];
  onPins?: (pins: Pin[]) => void;
};

/** The search box: typed in `path`, over that folder or (with `every`) every drive, whose results come on Enter. */
type Search = { path: string; text: string; every: boolean; found: Found | "searching" | null };
const blank = (path: string): Search => ({ path, text: "", every: false, found: null });

type Dialog = { kind: "mkdir" } | { kind: "info"; target: Selected } | { kind: "rename"; target: Selected } | { kind: "delete"; target: Selected } | { kind: "copyas"; suggestion: string; dest: string } | { kind: "uploadas"; suggestion: string; dest: string; file: File | File[]; name: string };

export function Files({ start = null, onPath, refresh = 0, onQueued, onUploading, jump = 0, pins = [], onPins }: Props) {
  const [columns, setColumns] = useState<Listing[]>([]);
  const [sizes, setSizes] = useState<Record<string, number | null>>({});
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<{ path: string; entry: FileEntry } | null>(null);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [clipboard, setClipboard] = useState<Clip | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [search, setSearch] = useState(blank(""));
  const strip = useRef<HTMLDivElement>(null);

  // Only answered on game drives; elsewhere the column just shows no size.
  const loadSize = (path: string) =>
    fetchFolderInfo(path)
      .then((info) => setSizes((s) => ({ ...s, [path]: info.size })))
      .catch(() => setSizes((s) => ({ ...s, [path]: null })));

  async function open(path: string | undefined, depth: number) {
    setError(null);
    try {
      const listing = await fetchFiles(path);
      setColumns((cols) => [...cols.slice(0, depth), listing]);
      if (depth > 0) loadSize(listing.path);
    } catch (e) {
      setError(t("Could not open {path}: {error}", { path: String(path), error: (e as Error).message }));
    }
  }

  /** Opens the root, then each folder on the way to `target`, stopping at the first that fails. */
  async function openTo(target: string | null, current = () => true) {
    setSelected(null);
    try {
      const opened = [await fetchFiles(undefined)];
      const { root } = opened[0];
      if (target && target.indexOf(root) === 0) {
        for (const part of target.slice(root.length).split("/").filter(Boolean)) {
          const listing = await fetchFiles(join(opened[opened.length - 1].path, part)).catch(() => null);
          if (!listing) break;
          opened.push(listing);
        }
      }
      if (!current()) return;
      setColumns(opened);
      opened.slice(1).forEach((listing) => loadSize(listing.path));
    } catch (e) {
      if (current()) setError(t("Could not open {path}: {error}", { path: "/", error: (e as Error).message }));
    }
  }

  useEffect(() => {
    let current = true;
    openTo(start, () => current);
    return () => {
      current = false;
    };
    // On first open and on a sidebar pin: other navigation comes from clicks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump]);

  /** Reads every open folder again, keeping the ones that still open. */
  async function reloadAll(paths = columns.map((c) => c.path)) {
    const fresh: Listing[] = [];
    for (const path of paths) {
      const listing = await fetchFiles(fresh.length ? path : undefined).catch(() => null);
      if (!listing) break;
      fresh.push(listing);
    }
    if (!fresh.length) return;
    setColumns(fresh);
    // A finished move or delete can take the selected item away: then nothing is selected.
    setSelected((s) => (s && fresh.some((c) => c.entries.some((e) => join(c.path, e.name) === s.path)) ? s : null));
  }

  useEffect(() => {
    if (refresh) reloadAll();
    // Only when a task finishes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh]);

  const closeDialog = () => {
    setDialog(null);
    setDialogError(null);
  };
  const failed = (e: unknown) => setDialogError((e as Error).message);
  const last = columns[columns.length - 1];
  // The search belongs to the folder it was typed in, so opening or leaving a folder clears it, before that folder shows.
  const lastPath = last ? last.path : "";
  if (search.path !== lastPath) setSearch(blank(lastPath));
  const { text, every, found } = search;
  const query = every ? "" : text.trim().toLowerCase();

  async function searchEvery() {
    if (!text.trim()) return;
    const done = (found: Found | null) => setSearch((s) => (s.path === lastPath && s.every && s.text === text ? { ...s, found } : s));
    setSearch({ ...search, found: "searching" });
    try {
      done(await searchDrives(text.trim()));
    } catch (e) {
      done(null);
      setError(t("Could not search every drive: {error}", { error: (e as Error).message }));
    }
  }
  const matches = (entry: FileEntry) => entry.name.toLowerCase().includes(query) || (!!entry.title && entry.title.toLowerCase().includes(query));

  const pinned = !!last && pins.some((pin) => pin.path === last.path);
  const pin = (path: string, on: boolean) => setPinned(path, on).then(onPins, (e: Error) => setError(t(on ? "Could not pin {path}: {error}" : "Could not unpin {path}: {error}", { path, error: e.message })));

  /** A refused paste or upload: a name clash asks for another name, anything else is shown after `failure`
   * ("Could not move Game"). */
  function refused(e: unknown, failure: string, clash: (suggestion: string) => Dialog, name?: string) {
    if (e instanceof ApiError && e.body.error === "exists") {
      setDialogError(name ? t("{name} is taken there too.", { name }) : null);
      return setDialog(clash(e.body.suggestion ?? ""));
    }
    closeDialog();
    setError(
      e instanceof ApiError && e.body.error === "not enough space"
        ? t("Not enough space: needs {need}, {free} free.", { need: formatBytes(e.body.need ?? 0), free: formatBytes(e.body.free ?? 0) })
        : `${failure}: ${(e as Error).message}`,
    );
  }

  async function paste(dest: string, name?: string) {
    if (!clipboard) return;
    try {
      await pasteItem(clipboard.cut, clipboard.path, dest, name);
      if (clipboard.cut) setClipboard(null);
      closeDialog();
      onQueued?.();
    } catch (e) {
      refused(e, t(clipboard.cut ? "Could not move {name}" : "Could not copy {name}", { name: clipboard.entry.name }), (suggestion) => ({ kind: "copyas", suggestion, dest }), name);
    }
  }

  /** Uploads a picked file, or a picked folder's files as one tar of the folder, replacing what has the name with `replace`. */
  async function upload(dest: string, item: File | File[], name?: string, replace = false) {
    const folder = Array.isArray(item);
    const as = name ?? uploadName(item);
    let started = false;
    if (!as) return setError(t("Nothing to upload: the folder is empty or this browser can't pick folders."));
    try {
      await uploadFile(dest, folder ? folderTar(item, as) : item, as, () => {
        started = true;
        closeDialog();
        onUploading?.(true);
        onQueued?.();
      }, folder, replace);
    } catch (e) {
      // Once the data is on its way, the task dock says how the upload ended.
      if (!started || e instanceof ApiError) refused(e, t("Could not upload {name}", { name: as }), (suggestion) => ({ kind: "uploadas", suggestion, dest, file: item, name: as }), name);
    }
    if (started) {
      onUploading?.(false);
      onQueued?.();
    }
  }

  useEffect(() => {
    if (columns.length) onPath?.(columns.length > 1 ? columns[columns.length - 1].path : null);
  }, [columns, onPath]);

  const up = () => setColumns((cols) => (cols.length > 1 ? cols.slice(0, -1) : cols));
  // Back clears the search first, then cancels a pending copy or move, then goes up a column. Dialogs on top close before any.
  useBack(() => (text ? (setSearch(blank(lastPath)), true) : clipboard ? (setClipboard(null), true) : columns.length > 1 && (up(), true)));

  // Keep the newest column in view.
  useEffect(() => {
    if (strip.current) strip.current.scrollLeft = strip.current.scrollWidth;
  }, [columns.length]);

  if (columns.length === 0) return error ? <p role="alert">{error}</p> : <p className="loading">{t("Loading…")}</p>;

  return (
    <section className="browser" aria-label={t("Files")}>
      <header className="browser-bar">
        <IconButton className="icon" onClick={up} disabled={columns.length === 1} label={t("Up")}>
          <ArrowUp aria-hidden="true" />
        </IconButton>
        <nav className="crumbs" aria-label={t("Path")}>
          {columns.map((col, i) => (
            <button key={col.path} aria-current={i === columns.length - 1 ? "location" : undefined} onClick={() => setColumns(columns.slice(0, i + 1))}>
              {nameOf(col)}
            </button>
          ))}
        </nav>
        <label className="search">
          <Search aria-hidden="true" />
          <input
            type="search"
            placeholder={t("Search by name or game")}
            aria-label={every ? t("Search every drive") : t("Search this folder")}
            value={text}
            onChange={(e) => setSearch({ ...search, text: e.target.value, found: null })}
            onKeyDown={(e) => every && e.key === "Enter" && searchEvery()}
          />
        </label>
        <div className="layout-toggle scope">
          <button aria-pressed={!every} onClick={() => setSearch({ ...search, every: false, found: null })}>
            {t("This folder")}
          </button>
          <button aria-pressed={every} onClick={() => setSearch({ ...search, every: true, found: null })}>
            {t("Every drive")}
          </button>
        </div>
      </header>
      <ActionBar
        selected={selected}
        canAdd={!!last?.writable}
        clipboard={clipboard}
        onNewFolder={() => setDialog({ kind: "mkdir" })}
        onUpload={(item) => last && upload(last.path, item)}
        onRename={() => selected && setDialog({ kind: "rename", target: selected })}
        onInfo={() => selected && setDialog({ kind: "info", target: selected })}
        onCopy={() => setClipboard(selected && { ...selected, cut: false })}
        onCut={() => setClipboard(selected && { ...selected, cut: true })}
        onCancelCopy={() => setClipboard(null)}
        onView={() => selected && setViewing(selected)}
        onPaste={() => last && paste(last.path)}
        pinned={pinned}
        onPin={() => last && pin(last.path, !pinned)}
        onDelete={() => selected && setDialog({ kind: "delete", target: selected })}
      />
      {clipboard?.cut && <LoaderWarning path={clipboard.path} />}
      {clipboard && pins.length > 0 && <PinnedFolders pins={pins} onPaste={paste} onUnpin={(path) => pin(path, false)} />}
      {error && <p role="alert">{error}</p>}

      <div className="columns" ref={strip}>
        {every && found ? (
          <div className="column results" aria-label={t("Every drive")}>
            <div className="column-head">
              <span className="column-name">{t("Every drive")}</span>
              <span className="column-meta">{found === "searching" ? t("Searching…") : t(found.more ? "First {n} found" : "{n} found", { n: found.results.length })}</span>
            </div>
            {found !== "searching" && (
              <ul className="entries">
                {found.results.map((r) => (
                  <li key={r.path}>
                    <button className={r.folder ? "row" : "row file"} onClick={() => {
                        // Clears the results even when the pick is in the folder already open.
                        setSearch(blank(lastPath));
                        openTo(r.folder ? r.path : parentOf(r.path));
                      }}>
                      {r.folder ? <Folder aria-hidden="true" /> : <File aria-hidden="true" />}
                      <span className="entry-name">{r.path.slice(r.path.lastIndexOf("/") + 1)}</span>
                      {r.title && (
                        <span className="entry-title">
                          <Gamepad2 aria-hidden="true" />
                          {r.title}
                        </span>
                      )}
                      <span className="entry-size">{r.drive}</span>
                      <span className="entry-path">{parentOf(r.path)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {found !== "searching" && !found.results.length && <p className="column-empty">{t("Nothing on any drive matches the search.")}</p>}
          </div>
        ) : (
          columns.map((col, depth) => {
          const next = columns[depth + 1];
          const size = sizes[col.path];
          const shown = query && col === last ? col.entries.filter(matches) : col.entries;
          return (
            <div key={col.path} className="column" aria-label={col.path}>
              <div className="column-head">
                <span className="column-name">{nameOf(col)}</span>
                <span className="column-meta">
                  {shown.length < col.entries.length ? t("{shown} of {n} items", { shown: shown.length, n: col.entries.length }) : t("{n} items", { n: col.entries.length })}
                  {depth > 0 && size !== null && ` · ${size === undefined ? "…" : formatBytes(size)}`}
                </span>
              </div>
              <ul className="entries">
                {shown.map((entry: FileEntry) => {
                  const path = join(col.path, entry.name);
                  const Icon = entry.link ? FolderSymlink : entry.folder ? Folder : File;
                  const body = (
                    <>
                      <Icon aria-hidden="true" />
                      <span className="entry-name">{entry.name}</span>
                      {entry.title && (
                        <span className="entry-title">
                          <Gamepad2 aria-hidden="true" />
                          {entry.title}
                        </span>
                      )}
                      <span className="entry-size">{entry.size === null ? "" : formatBytes(entry.size)}</span>
                    </>
                  );
                  return (
                    <li key={entry.name} title={`${entry.name} · ${day(entry.mtime)}`}>
                      <button
                        className={entry.folder || entry.link ? "row" : "row file"}
                        aria-pressed={entry.folder || entry.link ? next?.path === path : selected?.path === path}
                        onClick={() => {
                          setSelected({ path, entry });
                          if (entry.folder || entry.link) open(path, depth + 1);
                        }}
                        onDoubleClick={() => !(entry.folder || entry.link) && setViewing({ path, entry })}
                        onKeyDown={(e) => {
                          const file = !(entry.folder || entry.link);
                          if (e.key === "ArrowDown") step(e, 1);
                          else if (e.key === "ArrowUp") step(e, -1);
                          else if (file && (e.key === "Enter" || e.key === "ArrowRight")) {
                            e.preventDefault();
                            setSelected({ path, entry });
                            setViewing({ path, entry });
                          } else if (e.key === "ArrowRight") e.currentTarget.click();
                          else if ((e.key === "ArrowLeft" || e.key === "Backspace") && depth > 0) setColumns(columns.slice(0, depth));
                        }}
                      >
                        {body}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {col.entries.length === 0 && <p className="column-empty">{t("This folder is empty.")}</p>}
              {shown.length === 0 && col.entries.length > 0 && <p className="column-empty">{t("Nothing here matches the search.")}</p>}
            </div>
          );
          })
        )}
      </div>
      {viewing && <Viewer path={viewing.path} entry={viewing.entry} onClose={() => setViewing(null)} />}
      {dialog?.kind === "mkdir" && last && (
        <NamePrompt
          title={t("New folder")}
          label={t("Name")}
          initial=""
          action={t("Create")}
          error={dialogError}
          onClose={closeDialog}
          onSubmit={(name) =>
            makeFolder(last.path, name)
              .then(() => reloadAll())
              .then(closeDialog, failed)
          }
        />
      )}
      {dialog?.kind === "rename" && (
        <NamePrompt
          title={t("Rename {name}", { name: dialog.target.entry.name })}
          label={t("New name")}
          initial={dialog.target.entry.name}
          action={t("Rename")}
          error={dialogError}
          onClose={closeDialog}
          onSubmit={(name) =>
            renameItem(dialog.target.path, name)
              .then(() => {
                setSelected(null);
                return reloadAll();
              })
              .then(closeDialog, failed)
          }
        />
      )}
      {dialog?.kind === "copyas" && clipboard && (
        <NamePrompt
          title={t("{name} is already there", { name: clipboard.entry.name })}
          label={clipboard.cut ? t("Move as") : t("Copy as")}
          initial={dialog.suggestion}
          action={t("Paste")}
          error={dialogError}
          onClose={closeDialog}
          onSubmit={(name) => paste(dialog.dest, name)}
        />
      )}
      {dialog?.kind === "uploadas" && (
        <UploadClash
          name={dialog.name}
          suggestion={dialog.suggestion}
          error={dialogError}
          onClose={closeDialog}
          onKeep={() => upload(dialog.dest, dialog.file, dialog.suggestion)}
          onReplace={() => upload(dialog.dest, dialog.file, dialog.name, true)}
        />
      )}
      {dialog?.kind === "info" && <InfoDialog target={dialog.target} onClose={closeDialog} onQueued={onQueued} />}
      {dialog?.kind === "delete" && (
        <ConfirmDelete
          name={dialog.target.entry.name}
          path={dialog.target.path}
          folder={dialog.target.entry.folder}
          size={
            dialog.target.entry.folder
              ? typeof sizes[dialog.target.path] === "number"
                ? formatBytes(sizes[dialog.target.path] as number)
                : null
              : dialog.target.entry.size === null
                ? null
                : formatBytes(dialog.target.entry.size)
          }
          error={dialogError}
          onClose={closeDialog}
          onConfirm={() =>
            deleteItem(dialog.target.path)
              .then(() => {
                const gone = dialog.target.path;
                if (clipboard && (clipboard.path === gone || clipboard.path.indexOf(gone + "/") === 0)) setClipboard(null);
                setSelected(null);
                closeDialog();
                onQueued?.();
              }, failed)
          }
        />
      )}
    </section>
  );
}
