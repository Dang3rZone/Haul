import { useCallback, useEffect, useState } from "react";
import { fetchDrives, fetchGames, fetchSize, iconUrl, parentOf, type Drive, type Game } from "./api";
import { formatBytes } from "./format";
import { Files } from "./Files";
import { MoveDialog, placeLabel } from "./MoveDialog";
import { Tasks, useTasks } from "./Tasks";

const usedPercent = (drive: Drive) => (drive.total ? Math.round(((drive.total - drive.free) / drive.total) * 100) : 0);

/** Fetches folder sizes one at a time so a big scan never floods the console. */
function useSizes(games: Game[]) {
  const [sizes, setSizes] = useState<Record<string, number>>({});

  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (const game of games) {
        if (cancelled) return;
        if (game.size !== null) continue;
        const size = await fetchSize(game.path).catch(() => undefined);
        if (!cancelled && size !== undefined) setSizes((current) => ({ ...current, [game.path]: size }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [games]);

  return sizes;
}

export function App() {
  const [drives, setDrives] = useState<Drive[] | null>(null);
  const [games, setGames] = useState<Game[]>([]);
  const [driveId, setDriveId] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [moving, setMoving] = useState<Game | null>(null);
  const [view, setView] = useState<"games" | "files">("games");
  const sizes = useSizes(games);

  const load = useCallback(() => {
    Promise.all([fetchDrives(), fetchGames()])
      .then(([loadedDrives, loadedGames]) => {
        setDrives(loadedDrives);
        setGames(loadedGames);
        setDriveId((current) => (loadedDrives.some((d) => d.id === current) ? current : (loadedDrives[0]?.id ?? null)));
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  const { tasks, refresh, dismiss } = useTasks(load);

  useEffect(load, [load]);

  if (error) return <p role="alert">Could not load Haul: {error}</p>;
  if (!drives) return <p>Loading…</p>;

  const query = filter.trim().toLowerCase();
  const visible = games
    .filter((g) => g.drive === driveId)
    .filter((g) => !query || g.name.toLowerCase().includes(query) || g.titleId?.toLowerCase().includes(query))
    .sort((a, b) => a.name.localeCompare(b.name));

  return (
    <main>
      <nav className="views" aria-label="View">
        <button aria-pressed={view === "games"} onClick={() => setView("games")}>
          Games
        </button>
        <button aria-pressed={view === "files"} onClick={() => setView("files")}>
          Files
        </button>
      </nav>
      {view === "files" ? (
        <Files />
      ) : (
        <>
          <nav className="drives" role="tablist" aria-label="Drives">
            {drives.map((drive) => (
              <button
                key={drive.id}
                role="tab"
                aria-selected={drive.id === driveId}
                className="drive"
                onClick={() => setDriveId(drive.id)}
              >
                <span className="drive-label">{drive.label}</span>
                <span className="usage" aria-hidden="true">
                  <span style={{ width: `${usedPercent(drive)}%` }} />
                </span>
                <span className="drive-free">
                  {formatBytes(drive.free)} free of {formatBytes(drive.total)}
                </span>
              </button>
            ))}
          </nav>
          <input
            type="search"
            className="filter"
            placeholder="Filter by name or title ID"
            aria-label="Filter"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <ul className="games">
            {visible.map((game) => {
              const size = game.size ?? sizes[game.path];
              const drive = drives.find((d) => d.id === game.drive);
              return (
                <li key={game.path} className="game">
                  {game.icon ? <img src={iconUrl(game.path)} alt="" loading="lazy" /> : <span className="no-icon" />}
                  <span className="name">{game.name}</span>
                  <span className="place">{drive ? placeLabel(drive, parentOf(game.path)) : ""}</span>
                  <span className="title-id">{game.titleId}</span>
                  <span className="kind">{game.kind}</span>
                  <span className="size">{size === undefined ? "…" : formatBytes(size)}</span>
                  <button onClick={() => setMoving(game)} aria-label={`Move ${game.name}`}>
                    Move
                  </button>
                </li>
              );
            })}
          </ul>
          {visible.length === 0 && <p className="empty">{query ? "Nothing matches the filter." : "No games on this drive."}</p>}
        </>
      )}
      <Tasks tasks={tasks} onCancel={refresh} onDismiss={dismiss} />
      {moving && (
        <MoveDialog
          game={moving}
          size={moving.size ?? sizes[moving.path]}
          drives={drives}
          onClose={() => setMoving(null)}
          onMoved={() => {
            setMoving(null);
            refresh();
          }}
        />
      )}
    </main>
  );
}
