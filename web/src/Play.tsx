import { useEffect, useState } from "react";
import { Play } from "lucide-react";
import { ApiError, play, type Drive, type Game, type Running } from "./api";
import { Modal } from "./FileActions";

const WAITING = "Waiting for your loader to pick it up. Folders can take a few minutes.";
const RECHECK_MS = 5000;

/** The copy the console starts for a title ID: its install, else the copy a loader mounted. */
const launchable = (games: Game[], titleId: string) =>
  games.find((g) => g.titleId === titleId && g.kind === "installed") ?? games.find((g) => g.titleId === titleId && g.mounted);

type Props = {
  game: Game;
  /** Every game listed, for the copy the console launches and the running game's name. */
  games: Game[];
  running: Running | null;
  /** Opens the log searched for the game's title ID. */
  onLog: (search: string) => void;
  /** In the Haul to panel: the drives to name the launched copy's, whether a loader answered the last listing,
   * and a way to list the games again while waiting for the loader. Without it, an install card's button. */
  panel?: { drives: Drive[]; loader: boolean; onRefresh: () => void };
};

/** Play (#177), on the copy the console launches. A launch goes by title ID, so another copy's panel says which
 * one the home screen plays, and with none yet the panel waits for the loader, listing the games again meanwhile.
 * The server answers 409 while another game runs, and only the confirm's second call closes it. */
export function PlayGame({ game, games, running, onLog, panel }: Props) {
  const [starting, setStarting] = useState(false);
  const [closing, setClosing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const titleId = game.titleId;
  const playable = !!titleId && !game.dlc && !game.update && game.kind !== "payload";
  const playing = playable && running?.titleId === titleId;
  const copy = playable ? launchable(games, titleId) : undefined;
  const waiting = !!panel && playable && !playing && !copy;
  const refresh = panel && panel.onRefresh;

  useEffect(() => {
    if (!waiting || !refresh) return;
    const timer = setInterval(refresh, RECHECK_MS);
    return () => clearInterval(timer);
  }, [waiting, refresh]);

  // Reset during render, so a game that ends later offers Play again.
  if (starting && playing) setStarting(false);
  if (!playable || (playing && panel)) return null;

  async function start(replace: boolean) {
    setClosing(null);
    try {
      await play(titleId!, replace);
      setStarting(true);
    } catch (e) {
      const reason = (e as Error).message;
      if (e instanceof ApiError && reason === "another game is running") return setClosing(e.body.titleId ?? "");
      if (reason === "waiting for the loader") refresh?.();
      setError(reason === "waiting for the loader" ? WAITING : `${reason[0].toUpperCase()}${reason.slice(1)}.`);
    }
  }

  const other = closing === null ? null : (games.find((g) => g.titleId === closing && !g.dlc && !g.update)?.name ?? null);
  return (
    <>
      {panel && !copy ? (
        <p className="now">{panel.loader ? WAITING : "Your loader isn't answering."}</p>
      ) : panel && copy && copy.path !== game.path ? (
        <p className="now">The home screen plays the copy on {panel.drives.find((d) => d.id === copy.drive)?.label ?? copy.drive}.</p>
      ) : (
        <button className={panel ? "primary" : "haul"} onClick={() => start(false)} disabled={playing || starting} aria-label={`Play ${game.name}`}>
          {panel && <Play aria-hidden="true" />}
          {starting ? "Starting…" : "Play"}
        </button>
      )}
      {closing !== null && (
        <Modal label={other ? `Close ${other}` : "Close another game"} onClose={() => setClosing(null)}>
          <h2>{other ? `Close ${other}?` : "Close another game?"}</h2>
          <p className="warning-text">
            {other ?? "Another game"} is running. Playing {game.name} closes it, and anything not saved is lost.
          </p>
          <div className="modal-buttons">
            <button onClick={() => setClosing(null)} autoFocus>
              Back
            </button>
            <button className="danger solid" onClick={() => start(true)}>
              Close and play
            </button>
          </div>
        </Modal>
      )}
      {error && (
        <Modal label={`Couldn't start ${game.name}`} onClose={() => setError(null)}>
          <h2>Couldn't start {game.name}</h2>
          <p role="alert">{error}</p>
          <div className="modal-buttons">
            <button
              onClick={() => {
                setError(null);
                onLog(titleId!);
              }}
            >
              Console log
            </button>
            <button onClick={() => setError(null)} autoFocus>
              OK
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
