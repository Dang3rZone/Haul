import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { fetchText, fileUrl, type FileEntry } from "./api";
import { formatBytes } from "./format";

const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i;
/** Bigger text files are slow to draw in the PS5 browser, so they aren't shown. */
export const TEXT_MAX = 1024 * 1024;

type Props = { path: string; entry: FileEntry; onClose: () => void };

/** Read-only look at one file: text (JSON pretty-printed) or an image. Closes on Esc or a click outside. */
export function Viewer({ path, entry, onClose }: Props) {
  const image = IMAGE.test(entry.name);
  const tooBig = !image && (entry.size ?? 0) > TEXT_MAX;
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (image || tooBig) return;
    let current = true;
    fetchText(path)
      .then((body) => {
        if (!current) return;
        if (body.slice(0, 8192).indexOf("\u0000") >= 0) return setError("This looks like a binary file, so there's nothing to read here.");
        if (/\.json$/i.test(entry.name)) {
          try {
            return setText(JSON.stringify(JSON.parse(body), null, 2));
          } catch {
            /* not valid JSON: show it as it is */
          }
        }
        setText(body);
      })
      .catch((e: Error) => current && setError(`Could not read it: ${e.message}`));
    return () => {
      current = false;
    };
  }, [path, entry.name, image, tooBig]);

  return (
    <div className="backdrop" onClick={onClose} data-testid="backdrop">
      <aside className="sheet viewer" role="dialog" aria-modal="true" aria-label={`View ${entry.name}`} onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <div>
            <p className="eyebrow">View</p>
            <h2>{entry.name}</h2>
            <p className="now">
              {path}
              {entry.size !== null && ` · ${formatBytes(entry.size)}`}
            </p>
          </div>
          <button className="icon" onClick={onClose} aria-label="Close">
            <X aria-hidden="true" />
          </button>
        </header>
        {image ? (
          <img className="preview" src={fileUrl(path)} alt={entry.name} />
        ) : tooBig ? (
          <p className="note">Too big to show here ({formatBytes(entry.size ?? 0)}). Up to {formatBytes(TEXT_MAX)} can be viewed.</p>
        ) : error ? (
          <p role="alert">{error}</p>
        ) : text === null ? (
          <p className="note">Loading…</p>
        ) : (
          <pre className="text">{text}</pre>
        )}
      </aside>
    </div>
  );
}
