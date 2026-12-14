import { useEffect, useState } from "react";
import { Play } from "lucide-react";
import { ApiError, play, type Drive, type Game, type Running } from "./api";
import { Modal } from "./FileActions";
import { t } from "./i18n";

const waitingText = () => t("Waiting for your loader to pick it up. Folders can take a few minutes.");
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
      setError(reason === "waiting for the loader" ? waitingText() : `${reason[0].toUpperCase()}${reason.slice(1)}.`);
    }
  }

  const other = closing === null ? null : (games.find((g) => g.titleId === closing && !g.dlc && !g.update)?.name ?? null);
  return (
    <>
      {panel && !copy ? (
        <p className="now">{panel.loader ? waitingText() : t("Your loader isn't answering.")}</p>
      ) : panel && copy && copy.path !== game.path ? (
        <p className="now">{t("The home screen plays the copy on {drive}.", { drive: panel.drives.find((d) => d.id === copy.drive)?.label ?? copy.drive })}</p>
      ) : (
        <button className={panel ? "primary" : "haul"} onClick={() => start(false)} disabled={playing || starting} aria-label={t("Play {name}", { name: game.name })}>
          {panel && <Play aria-hidden="true" />}
          {starting ? t("Starting…") : t("Play")}
        </button>
      )}
      {closing !== null && (
        <Modal label={other ? t("Close {name}", { name: other }) : t("Close another game")} onClose={() => setClosing(null)}>
          <h2>{other ? t("Close {name}?", { name: other }) : t("Close another game?")}</h2>
          <p className="warning-text">
            {t("{other} is running. Playing {name} closes it, and anything not saved is lost.", { other: other ?? t("Another game"), name: game.name })}
          </p>
          <div className="modal-buttons">
            <button onClick={() => setClosing(null)} autoFocus>
              {t("Back")}
            </button>
            <button className="danger solid" onClick={() => start(true)}>
              {t("Close and play")}
            </button>
          </div>
        </Modal>
      )}
      {error && (
        <Modal label={t("Couldn't start {name}", { name: game.name })} onClose={() => setError(null)}>
          <h2>{t("Couldn't start {name}", { name: game.name })}</h2>
          <p role="alert">{error}</p>
          <div className="modal-buttons">
            <button
              onClick={() => {
                setError(null);
                onLog(titleId!);
              }}
            >
              {t("Console log")}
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
