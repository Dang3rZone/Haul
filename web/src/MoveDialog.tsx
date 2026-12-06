import { useState } from "react";
import { ArrowRight, X, Zap } from "lucide-react";
import { ApiError, baseName, moveItem, parentOf, rootName, type Drive, type Game } from "./api";
import { formatBytes } from "./format";
import { useClose } from "./close";
import { LoaderWarning } from "./LoaderWarning";

type Props = {
  game: Game;
  size: number | undefined;
  drives: Drive[];
  onMoved: () => void;
  onClose: () => void;
};

/** "Internal › homebrew", or "USB 1 › root" for a drive's top folder. */
export const placeLabel = (drive: Drive, root: string) => `${drive.label} › ${rootName(drive, root)}`;

const percent = (used: number, total: number) => (total ? Math.min(100, Math.max(0, (used / total) * 100)) : 0);

/** One destination: what happens to the drive's space if the game goes there. */
function Destination({ drive, root, game, size, busy, onPick }: { drive: Drive; root: string; game: Game; size: number | undefined; busy: boolean; onPick: () => void }) {
  const sameDrive = drive.id === game.drive;
  const incoming = sameDrive || size === undefined ? 0 : size;
  const tooBig = incoming > drive.free;
  const used = drive.total - drive.free;
  const detail = sameDrive
    ? "instant, same drive"
    : tooBig
      ? `needs ${formatBytes(incoming - drive.free)} more`
      : size === undefined
        ? `${formatBytes(drive.free)} free`
        : `${formatBytes(drive.free - incoming)} free after`;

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
export function MoveDialog({ game, size, drives, onMoved, onClose }: Props) {
  const [dest, setDest] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The move only answers once the console has measured the game, which takes a while for a big folder.
  const [busy, setBusy] = useState(false);
  const here = parentOf(game.path);
  const current = drives.find((d) => d.id === game.drive);

  useClose(onClose);

  async function send(root: string, newName?: string) {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      await moveItem(game.path, root, newName);
      onMoved();
    } catch (e) {
      if (e instanceof ApiError && e.body.error === "exists") {
        setDest(root);
        setName(e.body.suggestion ?? "");
        setError(`${newName ?? baseName(game.path)} already exists there.`);
      } else if (e instanceof ApiError && e.body.error === "not enough space") {
        setError(`Not enough space: needs ${formatBytes(e.body.need ?? 0)}, ${formatBytes(e.body.free ?? 0)} free.`);
      } else {
        setError((e as Error).message);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="backdrop" onClick={onClose} data-testid="backdrop">
      <aside className="sheet" role="dialog" aria-modal="true" aria-label={`Haul ${game.name}`} onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <div>
            <p className="eyebrow">Haul to</p>
            <h2>{game.name}</h2>
            {current && <p className="now">Now in {placeLabel(current, here)}</p>}
            <LoaderWarning path={game.path} />
          </div>
          <button className="icon" onClick={onClose} aria-label="Close">
            <X aria-hidden="true" />
          </button>
        </header>

        {name === null ? (
          drives.map((drive) => {
            const roots = drive.roots.filter((root) => root !== here);
            if (roots.length === 0) return null;
            return (
              <section key={drive.id} className="dest-drive" aria-label={drive.label}>
                <h3>
                  {drive.label}
                  <span>{formatBytes(drive.free)} free</span>
                </h3>
                <ul className="places">
                  {roots.map((root) => (
                    <Destination key={root} drive={drive} root={root} game={game} size={size} busy={busy} onPick={() => send(root)} />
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
              New name <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
            </label>
            <button type="submit" className="primary" disabled={busy}>
              Haul as this name <ArrowRight aria-hidden="true" />
            </button>
          </form>
        )}
        {busy && <p role="status">Measuring…</p>}
        {error && <p role="alert">{error}</p>}
      </aside>
    </div>
  );
}
