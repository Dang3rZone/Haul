import { useEffect, useRef, useState } from "react";
import { ArrowRight, X, Zap } from "lucide-react";
import { ApiError, baseName, moveItem, onPs5, parentOf, rootName, type Drive, type Game, type Running } from "./api";
import { formatBytes } from "./format";
import { useClose, useDialogFocus } from "./close";
import { LoaderWarning } from "./LoaderWarning";
import { DOWNLOAD_FRAME } from "./FileActions";
import { PlayGame } from "./Play";
import { t } from "./i18n";
import { IconButton } from "./IconButton";
import { failure } from "./Library";

type Props = {
  game: Game;
  size: number | undefined;
  drives: Drive[];
  /** Every game listed, for the copies of this one and the running game's name. */
  games: Game[];
  running: Running | null;
  /** A game loader answered the last listing. */
  loader: boolean;
  /** Lists the games again, while Play waits for the loader to pick a copy up. */
  onRefresh: () => void;
  /** A queued or running task will change or delete the game, so it can't be downloaded now. */
  inUse?: boolean;
  /** Given while the game's size isn't known yet: measures it ahead of the size queue. */
  onMeasure?: () => Promise<void>;
  onMoved: () => void;
  onClose: () => void;
  /** Opens the log searched for the game's title ID, or a payload's file name. */
  onLog: (search: string) => void;
};

/** "Internal › homebrew", or "USB 1 › root" for a drive's top folder. The library is one folder, so "Library" alone. */
export const placeLabel = (drive: Drive, root: string) => (drive.id === "library" ? drive.label : `${drive.label} › ${rootName(drive, root)}`);

const percent = (used: number, total: number) => (total ? Math.min(100, Math.max(0, (used / total) * 100)) : 0);

/** One destination: what happens to the drive's space if `size` bytes go there from the drive `fromDrive`. */
export function Destination({ drive, root, fromDrive, size, busy = false, onPick }: { drive: Drive; root: string; fromDrive?: string; size: number | undefined; busy?: boolean; onPick: () => void }) {
  const sameDrive = drive.id === fromDrive;
  const incoming = sameDrive || size === undefined ? 0 : size;
  const tooBig = incoming > drive.free;
  const used = drive.total - drive.free;
  const detail = sameDrive
    ? t("instant, same drive")
    : tooBig
      ? t("needs {size} more", { size: formatBytes(incoming - drive.free) })
      : size === undefined
        ? t("{free} free", { free: formatBytes(drive.free) })
        : t("{free} free after", { free: formatBytes(drive.free - incoming) });

  return (
    <li>
      <button className="destination" disabled={tooBig || busy} onClick={onPick} aria-label={`${placeLabel(drive, root)} ${detail}`}>
        <span className="folder">{rootName(drive, root)}</span>
        <span className={tooBig ? "detail warn" : "detail"}>
          {sameDrive && <Zap aria-hidden="true" />}
          {detail}
        </span>
        {!sameDrive && (
          <span className="meter" aria-hidden="true">
            <span className="used" style={{ width: `${percent(used, drive.total)}%` }} />
            <span
              className={tooBig ? "incoming over" : "incoming"}
              style={{ left: `${percent(used, drive.total)}%`, width: `${percent(incoming, drive.total)}%` }}
            />
          </span>
        )}
      </button>
    </li>
  );
}

/** The "Haul to" panel. Closes on Esc, on a click outside it, or with the close button. */
export function MoveDialog({ game, size, drives, games, running, loader, onRefresh, inUse = false, onMeasure, onMoved, onClose, onLog }: Props) {
  // No destination can be picked before Haul knows whether the game fits.
  const [measuring, setMeasuring] = useState(!!onMeasure);
  const [dest, setDest] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const here = parentOf(game.path);
  // A parked game plays only from a console drive, and downloads only from there.
  const parked = game.drive === "library";
  const current = drives.find((d) => d.id === game.drive);
  const file = game.kind === "folder" ? `${baseName(game.path)}.tar` : baseName(game.path);

  const box = useRef<HTMLElement>(null);
  useClose(onClose);
  useDialogFocus(box);
  useEffect(() => {
    if (onMeasure) onMeasure().then(() => setMeasuring(false));
    // Only when the panel opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function send(root: string, newName?: string) {
    setError(null);
    try {
      await moveItem(game.path, root, newName);
      onMoved();
    } catch (e) {
      if (e instanceof ApiError && e.body.error === "exists") {
        setDest(root);
        setName(e.body.suggestion ?? "");
        setError(t("{name} already exists there.", { name: newName ?? baseName(game.path) }));
      } else if (e instanceof ApiError && e.body.error === "not enough space") {
        setError(t("Not enough space: needs {need}, {free} free.", { need: formatBytes(e.body.need ?? 0), free: formatBytes(e.body.free ?? 0) }));
      } else {
        setError(failure((e as Error).message));
      }
    }
  }

  return (
    <div className="backdrop" onClick={onClose} data-testid="backdrop">
      <aside ref={box} className="sheet" role="dialog" aria-modal="true" aria-label={t("Haul {name}", { name: game.name })} onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <div>
            <p className="eyebrow">{t("Haul to")}</p>
            <h2>{game.name}</h2>
            {current && <p className="now">{t("Now in {place}", { place: placeLabel(current, here) })}</p>}
            <LoaderWarning path={game.path} />
            {!parked && <PlayGame game={game} games={games} running={running} onLog={onLog} panel={{ drives, loader, onRefresh }} />}
          </div>
          <IconButton className="icon" onClick={onClose} label={t("Close")}>
            <X aria-hidden="true" />
          </IconButton>
        </header>

        {name === null ? (
          drives.map((drive) => {
            const roots = drive.roots.filter((root) => root !== here);
            if (roots.length === 0) return null;
            return (
              <section key={drive.id} className="dest-drive" aria-label={drive.label}>
                <h3>
                  {drive.label}
                  <span>{t("{free} free", { free: formatBytes(drive.free) })}</span>
                </h3>
                <ul className="places">
                  {roots.map((root) => (
                    <Destination key={root} drive={drive} root={root} fromDrive={game.drive} size={size} busy={measuring} onPick={() => send(root)} />
                  ))}
                </ul>
              </section>
            );
          })
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              send(dest!, name);
            }}
          >
            <label>
              {t("New name")} <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
            </label>
            <button type="submit" className="primary">
              {t("Haul as this name")} <ArrowRight aria-hidden="true" />
            </button>
          </form>
        )}
        {/* A plain GET the browser downloads itself, so it can pause and resume it. A folder comes as one tar. */}
        {name === null && !onPs5() && !parked && (
          <section className="dest-drive" aria-label={t("This device")}>
            <h3>{t("This device")}</h3>
            <form method="get" action="/api/files/download" target={DOWNLOAD_FRAME}>
              <input type="hidden" name="path" value={game.path} />
              <button type="submit" className="destination" disabled={inUse} aria-label={t("Download {file}", { file })}>
                <span className="folder">{file}</span>
                <span className="detail">{inUse ? t("In use by a task") : size === undefined ? t("Download") : t("Download, {size}", { size: formatBytes(size) })}</span>
              </button>
            </form>
          </section>
        )}
        {measuring && <p role="status">{t("Measuring…")}</p>}
        {error && <p role="alert">{error}</p>}
        <button className="credit link" onClick={() => onLog(game.titleId || baseName(game.path))}>
          {t("Console log")}
        </button>
      </aside>
    </div>
  );
}
