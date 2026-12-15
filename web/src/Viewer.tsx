import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { fetchText, fileUrl, type FileEntry } from "./api";
import { formatBytes } from "./format";
import { useClose, useDialogFocus } from "./close";
import { t } from "./i18n";
import { IconButton } from "./IconButton";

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

  const box = useRef<HTMLElement>(null);
  useClose(onClose);
  useDialogFocus(box);

  useEffect(() => {
    if (image || tooBig) return;
    let current = true;
    fetchText(path)
      .then((body) => {
        if (!current) return;
        if (body.slice(0, 8192).indexOf("\u0000") >= 0) return setError(t("This looks like a binary file, so there's nothing to read here."));
        if (/\.json$/i.test(entry.name)) {
          try {
            return setText(JSON.stringify(JSON.parse(body), null, 2));
          } catch {
            /* not valid JSON: show it as it is */
          }
        }
        setText(body);
      })
      .catch((e: Error) => current && setError(t("Could not read it: {error}", { error: e.message })));
    return () => {
      current = false;
    };
  }, [path, entry.name, image, tooBig]);

  return (
    <div className="backdrop" onClick={onClose} data-testid="backdrop">
      <aside ref={box} className="sheet viewer" role="dialog" aria-modal="true" aria-label={t("View {name}", { name: entry.name })} onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <div>
            <p className="eyebrow">{t("View")}</p>
            <h2>{entry.name}</h2>
            <p className="now">
              {path}
              {entry.size !== null && ` · ${formatBytes(entry.size)}`}
            </p>
          </div>
          <IconButton className="icon" onClick={onClose} label={t("Close")}>
            <X aria-hidden="true" />
          </IconButton>
        </header>
        {image ? (
          <img className="preview" src={fileUrl(path)} alt={entry.name} />
        ) : tooBig ? (
          <p className="note">{t("Too big to show here ({size}). Up to {max} can be viewed.", { size: formatBytes(entry.size ?? 0), max: formatBytes(TEXT_MAX) })}</p>
        ) : error ? (
          <p role="alert">{error}</p>
        ) : text === null ? (
          <p className="note">{t("Loading…")}</p>
        ) : (
          <pre className="text">{text}</pre>
        )}
      </aside>
    </div>
  );
}
