import { useEffect, useState } from "react";
import { fetchFiles, type Listing } from "./api";
import { formatBytes } from "./format";

const day = (mtime: number) => new Date(mtime * 1000).toISOString().slice(0, 10);
const join = (folder: string, name: string) => (folder === "/" ? "" : folder) + "/" + name;

/** Read-only browser for the whole console, starting at /. */
export function Files() {
  const [path, setPath] = useState<string | undefined>(undefined);
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setError(null);
    fetchFiles(path)
      .then((loaded) => current && setListing(loaded))
      .catch((e: Error) => current && setError(`Could not open ${path}: ${e.message}`));
    return () => {
      current = false;
    };
  }, [path]);

  if (!listing) return error ? <p role="alert">{error}</p> : <p>Loading…</p>;

  const { root } = listing;
  const parts = listing.path.slice(root.length).split("/").filter(Boolean);
  const crumbPath = (count: number) => parts.slice(0, count).reduce(join, root);

  return (
    <section aria-label="Files">
      <nav className="crumbs" aria-label="Path">
        <button onClick={() => setPath(root)}>/</button>
        {parts.map((part, i) => (
          <button key={i} onClick={() => setPath(crumbPath(i + 1))}>
            {part}
          </button>
        ))}
      </nav>
      {error && <p role="alert">{error}</p>}
      <ul className="files">
        {listing.entries.map((entry) => (
          <li key={entry.name} className="file">
            {entry.folder || entry.link ? (
              <button onClick={() => setPath(join(listing.path, entry.name))}>
                {entry.name}
                {entry.folder ? "/" : ""}
              </button>
            ) : (
              <span>{entry.name}</span>
            )}
            <span className="title">{entry.title ?? ""}</span>
            <span className="size">{entry.link ? "link" : entry.size === null ? "" : formatBytes(entry.size)}</span>
            <span className="date">{day(entry.mtime)}</span>
          </li>
        ))}
      </ul>
      {listing.entries.length === 0 && <p className="empty">This folder is empty.</p>}
    </section>
  );
}
