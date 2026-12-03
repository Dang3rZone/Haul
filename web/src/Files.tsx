import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowUp, File, Folder, FolderSymlink, Gamepad2 } from "lucide-react";
import { fetchFiles, fetchFolderSize, type FileEntry, type Listing } from "./api";
import { formatBytes } from "./format";
import { Viewer } from "./Viewer";

const day = (mtime: number) => new Date(mtime * 1000).toISOString().slice(0, 10);
const join = (folder: string, name: string) => (folder === "/" ? "" : folder) + "/" + name;
const nameOf = (listing: Listing) => (listing.path === listing.root ? "/" : listing.path.slice(listing.path.lastIndexOf("/") + 1));

/** Moves focus to the next or previous row in the same column. */
function step(e: KeyboardEvent<HTMLButtonElement>, by: number) {
  const buttons = Array.from(e.currentTarget.closest("ul")!.querySelectorAll<HTMLButtonElement>("button.row"));
  buttons[buttons.indexOf(e.currentTarget) + by]?.focus();
  e.preventDefault();
}

/** Read-only column browser for the whole console: each folder you open adds a column to the right. */
type Props = {
  /** Folder to reopen, with every column on the way to it. */
  start?: string | null;
  /** Called with the deepest open folder, or null at the root. */
  onPath?: (path: string | null) => void;
};

export function Files({ start = null, onPath }: Props) {
  const [columns, setColumns] = useState<Listing[]>([]);
  const [sizes, setSizes] = useState<Record<string, number | null>>({});
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<{ path: string; entry: FileEntry } | null>(null);
  const strip = useRef<HTMLDivElement>(null);

  // Only answered on game drives; elsewhere the column just shows no size.
  const loadSize = (path: string) =>
    fetchFolderSize(path)
      .then((size) => setSizes((s) => ({ ...s, [path]: size })))
      .catch(() => setSizes((s) => ({ ...s, [path]: null })));

  async function open(path: string | undefined, depth: number) {
    setError(null);
    try {
      const listing = await fetchFiles(path);
      setColumns((cols) => [...cols.slice(0, depth), listing]);
      if (depth > 0) loadSize(listing.path);
    } catch (e) {
      setError(`Could not open ${path}: ${(e as Error).message}`);
    }
  }

  // Opens the root, then each folder on the way to `start`, stopping at the first that fails.
  useEffect(() => {
    let current = true;
    (async () => {
      try {
        const opened = [await fetchFiles(undefined)];
        const { root } = opened[0];
        if (start && start.indexOf(root) === 0) {
          for (const part of start.slice(root.length).split("/").filter(Boolean)) {
            const listing = await fetchFiles(join(opened[opened.length - 1].path, part)).catch(() => null);
            if (!listing) break;
            opened.push(listing);
          }
        }
        if (!current) return;
        setColumns(opened);
        opened.slice(1).forEach((listing) => loadSize(listing.path));
      } catch (e) {
        if (current) setError(`Could not open /: ${(e as Error).message}`);
      }
    })();
    return () => {
      current = false;
    };
    // Only on first open: later navigation comes from clicks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (columns.length) onPath?.(columns.length > 1 ? columns[columns.length - 1].path : null);
  }, [columns, onPath]);

  // Keep the newest column in view.
  useEffect(() => {
    if (strip.current) strip.current.scrollLeft = strip.current.scrollWidth;
  }, [columns.length]);

  if (columns.length === 0) return error ? <p role="alert">{error}</p> : <p className="loading">Loading…</p>;

  const up = () => setColumns((cols) => (cols.length > 1 ? cols.slice(0, -1) : cols));

  return (
    <section className="browser" aria-label="Files">
      <header className="browser-bar">
        <button className="icon" onClick={up} disabled={columns.length === 1} aria-label="Up">
          <ArrowUp aria-hidden="true" />
        </button>
        <nav className="crumbs" aria-label="Path">
          {columns.map((col, i) => (
            <button key={col.path} aria-current={i === columns.length - 1 ? "location" : undefined} onClick={() => setColumns(columns.slice(0, i + 1))}>
              {nameOf(col)}
            </button>
          ))}
        </nav>
      </header>
      {error && <p role="alert">{error}</p>}

      <div className="columns" ref={strip}>
        {columns.map((col, depth) => {
          const next = columns[depth + 1];
          const size = sizes[col.path];
          return (
            <div key={col.path} className="column" aria-label={col.path}>
              <div className="column-head">
                <span className="column-name">{nameOf(col)}</span>
                <span className="column-meta">
                  {col.entries.length} items
                  {depth > 0 && size !== null && ` · ${size === undefined ? "…" : formatBytes(size)}`}
                </span>
              </div>
              <ul className="entries">
                {col.entries.map((entry: FileEntry) => {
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
                        aria-pressed={entry.folder || entry.link ? next?.path === path : undefined}
                        onClick={() => (entry.folder || entry.link ? open(path, depth + 1) : setViewing({ path, entry }))}
                        onKeyDown={(e) => {
                          if (e.key === "ArrowDown") step(e, 1);
                          else if (e.key === "ArrowUp") step(e, -1);
                          else if (e.key === "ArrowRight") e.currentTarget.click();
                          else if ((e.key === "ArrowLeft" || e.key === "Backspace") && depth > 0) setColumns(columns.slice(0, depth));
                        }}
                      >
                        {body}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {col.entries.length === 0 && <p className="column-empty">This folder is empty.</p>}
            </div>
          );
        })}
      </div>
      {viewing && <Viewer path={viewing.path} entry={viewing.entry} onClose={() => setViewing(null)} />}
    </section>
  );
}
