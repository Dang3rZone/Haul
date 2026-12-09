import { useEffect, useState } from "react";
import { isRegistered } from "./api";

/** Warns when the console's game loader registered what is about to be moved or deleted. Shows nothing
 * while it asks, or when no loader answers. `lastCopy`: a delete that also removes the tile. */
export function LoaderWarning({ path, lastCopy = false }: { path: string; lastCopy?: boolean }) {
  const [registered, setRegistered] = useState(false);

  useEffect(() => {
    let live = true;
    setRegistered(false);
    isRegistered(path)
      .then((answer) => live && setRegistered(answer))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [path]);

  return registered ? (
    <p className="loader-warning" role="note">
      {lastCopy
        ? "This is the last copy, so its home screen tile goes too. Saves stay."
        : "A loader registered this game. Its tile may stop working until the loader registers it again."}
    </p>
  ) : null;
}
