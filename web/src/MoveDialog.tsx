import { useState } from "react";
import { ApiError, baseName, moveItem, parentOf, type Drive, type Game } from "./api";
import { formatBytes } from "./format";

type Props = {
  game: Game;
  size: number | undefined;
  drives: Drive[];
  onMoved: () => void;
  onClose: () => void;
};

/** "Internal › homebrew", or "USB 1 › root" for a drive's top folder. */
export const placeLabel = (drive: Drive, root: string) => `${drive.label} › ${root === drive.path ? "root" : baseName(root)}`;

export function MoveDialog({ game, size, drives, onMoved, onClose }: Props) {
  const [dest, setDest] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const here = parentOf(game.path);
  const current = drives.find((d) => d.id === game.drive);

  async function send(root: string, newName?: string) {
    setError(null);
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
    }
  }

  return (
    <div className="dialog" role="dialog" aria-label={`Move ${game.name}`}>
      <h2>Move {game.name}</h2>
      {current && <p className="now">Now in {placeLabel(current, here)}</p>}
      {name === null ? (
        <ul className="places">
          {drives.flatMap((drive) =>
            drive.roots
              .filter((root) => root !== here)
              .map((root) => {
                const tooBig = drive.id !== game.drive && size !== undefined && size > drive.free;
                return (
                  <li key={root}>
                    <button disabled={tooBig} onClick={() => send(root)}>
                      {placeLabel(drive, root)}{" "}
                      <span className="free">
                        {tooBig ? `needs ${formatBytes(size! - drive.free)} more` : `${formatBytes(drive.free)} free`}
                      </span>
                    </button>
                  </li>
                );
              }),
          )}
        </ul>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send(dest!, name);
          }}
        >
          <label>
            New name <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <button type="submit">Move as this name</button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      <button onClick={onClose}>Cancel</button>
    </div>
  );
}
