import { useEffect, useState } from "react";
import { isRegistered } from "./api";

/** Warns when the console's game loader registered what is about to be moved or deleted. Shows nothing
 * while it asks, or when no loader answers. */
export function LoaderWarning({ path }: { path: string }) {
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
      A loader registered this game. Its tile may stop working until the loader registers it again.
    </p>
  ) : null;
}
