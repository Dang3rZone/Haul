import { useState } from "react";
import { deleteItem, isRunning, usedPercent, type Drive, type Game, type Running } from "./api";
import { formatBytes } from "./format";
import { ConfirmDelete } from "./FileActions";
import { GameCard } from "./GameCard";

type Props = {
  drives: Drive[];
  games: Game[];
  sizes: Record<string, number | null>;
  placeOf: (game: Game) => string;
  running: Running | null;
  onMove: (game: Game) => void;
  onQueued: () => void;
};

/** Where the space went: each drive's use, then the 20 biggest games across all drives. Games whose size
 * isn't known yet (still measuring, or unreadable) go last. */
export function Reclaim({ drives, games, sizes, placeOf, running, onMove, onQueued }: Props) {
  const [deleting, setDeleting] = useState<Game | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sizeOf = (game: Game) => game.size ?? sizes[game.path];
  const biggest = games
    .slice()
    .sort((a, b) => (sizeOf(b) ?? -1) - (sizeOf(a) ?? -1))
    .slice(0, 20);
  const close = () => {
    setDeleting(null);
    setError(null);
  };

  return (
    <>
      <header className="toolbar">
        <h1>Reclaim</h1>
      </header>
      <ul className="usage">
        {drives.map((d) => (
          <li key={d.id} className="drive">
            <span className="drive-label">{d.label}</span>
            <span className="gauge" aria-hidden="true">
              <span style={{ width: `${usedPercent(d)}%` }} />
            </span>
            <span className="drive-free">
              {formatBytes(d.total - d.free)} used, {formatBytes(d.free)} free of {formatBytes(d.total)}
            </span>
          </li>
        ))}
      </ul>
      <h2 className="section-title">Biggest games</h2>
      <ul className="games list reclaim">
        {biggest.map((game, i) => (
          <GameCard
            key={game.path}
            game={game}
            size={sizeOf(game)}
            place={placeOf(game)}
            index={i}
            running={isRunning(game, running)}
            onMove={() => onMove(game)}
            onDelete={() => setDeleting(game)}
          />
        ))}
      </ul>
      {biggest.length === 0 && <p className="empty">No games here yet.</p>}
      {deleting && (
        <ConfirmDelete
          name={deleting.name}
          path={deleting.path}
          folder={deleting.kind === "folder"}
          size={typeof sizeOf(deleting) === "number" ? formatBytes(sizeOf(deleting) as number) : null}
          error={error}
          onClose={close}
          onConfirm={() =>
            deleteItem(deleting.path).then(() => {
              close();
              onQueued();
            }, (e: Error) => setError(e.message))
          }
        />
      )}
    </>
  );
}
