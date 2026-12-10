import { useEffect, useRef, useState } from "react";
import { cleanLeftover, fetchLeftovers, isNewer, isRunning, type Drive, type Game, type Leftover, type Running } from "./api";
import { shoulder } from "./close";
import { formatBytes } from "./format";

type Props = {
  drives: Drive[];
  /** Copies of one title, two or more each (App's Also on groups). */
  groups: Game[][];
  sizeOf: (game: Game) => number | null | undefined;
  placeOf: (game: Game) => string;
  running: Running | null;
  onDelete: (game: Game) => void;
};

/** A copy with why it has to stay, or null when it's free to go. */
type Copy = { game: Game; why: string | null };

/** Newest version first, a copy with none counts as oldest, and size breaks a tie. */
const versionOrder = (a?: string | null, b?: string | null) => (a && b ? (isNewer(a, b) ? 1 : isNewer(b, a) ? -1 : 0) : (a ? 1 : 0) - (b ? 1 : 0));

/** Lists what Haul found can go. Duplicates: a copy is free unless it's installed, running or mounted by a
 * loader. When every copy of a title is free, the newest one is kept, so the game itself never goes. A title
 * with nothing free is left out. Leftovers: what's left of games that are gone, from the server, one press each. */
export function Reclaim({ drives, groups, sizeOf, placeOf, running, onDelete }: Props) {
  const [driveId, setDriveId] = useState<string | null>(null);
  const [leftovers, setLeftovers] = useState<Leftover[]>([]);
  const [cleaning, setCleaning] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const load = () => fetchLeftovers().then(setLeftovers, () => setLeftovers([]));
  useEffect(() => {
    load();
  }, []);
  const clean = (id: string) => {
    setCleaning(id);
    cleanLeftover(id)
      .catch((err: Error) => setErrors((e) => ({ ...e, [id]: err.message })))
      .then(load)
      .then(() => setCleaning(null));
  };
  const why = (g: Game) => (g.kind === "installed" ? "Installed" : isRunning(g, running) ? "Playing" : g.mounted ? "Mounted" : null);
  const titles = groups.map((group): Copy[] => {
    const copies = group.map((game): Copy => ({ game, why: why(game) }));
    if (copies.every((c) => !c.why)) {
      const kept = copies.reduce((best, c) => (versionOrder(c.game.version, best.game.version) || (sizeOf(c.game) ?? -1) - (sizeOf(best.game) ?? -1)) > 0 ? c : best);
      kept.why = "Kept";
    }
    return copies;
  });
  const free = titles.flat().filter((c) => !c.why);
  const freeOn = (id: string | null) => free.filter((c) => !id || c.game.drive === id);
  const leftOn = (id: string | null) => leftovers.filter((l) => !id || l.drive === id);
  const total = (id: string | null) =>
    formatBytes(freeOn(id).reduce((sum, c) => sum + (sizeOf(c.game) ?? 0), 0) + leftOn(id).reduce((sum, l) => sum + l.size, 0));
  // Drives with nothing to free are hidden, except the one picked, like the kind chips in Games.
  const chips = [null, ...drives.map((d) => d.id).filter((id) => id === driveId || freeOn(id).length > 0 || leftOn(id).length > 0)];
  const shown = titles.filter((copies) => copies.some((c) => !c.why && (!driveId || c.game.drive === driveId)));
  const shownLeft = leftOn(driveId);

  // L1 and R1 step through the chips, as they step through drives in Games.
  const step = useRef<(by: number) => void>(() => {});
  step.current = (by) => setDriveId(chips[(chips.indexOf(driveId) + by + chips.length) % chips.length]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const by = shoulder(e);
      if (by) {
        e.preventDefault();
        step.current(by);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <header className="toolbar">
        <h1>Reclaim</h1>
      </header>
      <div className="kinds" aria-label="Drives">
        {chips.map((id) => (
          <button key={id || "all"} aria-pressed={driveId === id} onClick={() => setDriveId(id)}>
            {id ? drives.find((d) => d.id === id)!.label : "All"}
            <span className="count">{total(id)}</span>
          </button>
        ))}
      </div>
      <h2 className="section-title">Duplicates</h2>
      <ul className="dupes">
        {shown.map((copies) => (
          <li key={copies[0].game.titleId} className="dupe">
            <p className="name">
              {copies[0].game.name} <span className="title-id">{copies[0].game.titleId}</span>
            </p>
            <ul>
              {copies.map(({ game, why }) => {
                const size = sizeOf(game);
                return (
                  <li key={game.path} className="copy">
                    <span className="place">{placeOf(game) + (game.version ? ` v${game.version}` : "")}</span>
                    <span className="size">{typeof size === "number" ? formatBytes(size) : ""}</span>
                    {why ? (
                      <span className="why">{why}</span>
                    ) : (
                      <button className="danger" onClick={() => onDelete(game)} aria-label={`Delete ${game.name} on ${placeOf(game)}`}>
                        Delete
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ul>
      {shownLeft.length > 0 && (
        <>
          <h2 className="section-title">Leftovers</h2>
          <ul className="dupes">
            <li className="dupe">
              <ul>
                {shownLeft.map((l) => (
                  <li key={l.titleId} className="copy leftover">
                    <span className="place">
                      {l.name || "Unknown game"} <span className="title-id">{l.titleId}</span>
                      <span className="note">{errors[l.titleId] || (l.kind === "registration" ? "Tile of a deleted game" : "Left by a deleted game")}</span>
                    </span>
                    <span className="size">{formatBytes(l.size)}</span>
                    <button className="danger" disabled={cleaning !== null} onClick={() => clean(l.titleId)} aria-label={`Delete what's left of ${l.name || l.titleId}`}>
                      {cleaning === l.titleId ? "Deleting…" : "Delete"}
                    </button>
                  </li>
                ))}
              </ul>
            </li>
          </ul>
        </>
      )}
      {shown.length === 0 && shownLeft.length === 0 && <p className="empty">Nothing to free here.</p>}
    </>
  );
}
