import { useState } from "react";
import { fetchVersion, startUpdate, type Update } from "./api";

/** How long to wait for the new Haul to answer before saying it didn't start. */
const POLL_MS = 2000;
const POLLS = 30;

/** The sidebar's "Haul X is out" notice. Update has the payload manager store and start the new version, which
 * stops this one, and `onStarted` runs once the new one answers. */
export function UpdateNotice({ update, current, onStarted }: { update: Update; current: string; onStarted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function start() {
    setBusy(true);
    setError(null);
    try {
      const { version } = await startUpdate();
      setStarting(version);
      for (let i = 0; i < POLLS; i++) {
        await new Promise((r) => setTimeout(r, POLL_MS));
        // While Haul restarts nothing answers, which is just another wait.
        if (await fetchVersion().then((v) => v !== current, () => false)) return onStarted();
      }
      setError(`Haul ${version} didn't start. Start it from your payload manager.`);
    } catch (e) {
      setError((e as Error).message);
    }
    setStarting(null);
    setBusy(false);
  }

  return (
    <>
      {/* On the PS5 a release page is no use, so the notice is plain text there. */}
      {/PlayStation/.test(navigator.userAgent) ? (
        <p className="credit update">Haul {update.version} is out.</p>
      ) : (
        <a className="credit update" href={update.url} target="_blank" rel="noopener noreferrer">
          Haul {update.version} is out
        </a>
      )}
      <button className="credit link update" disabled={busy} onClick={start}>
        {starting ? `Starting Haul ${starting}…` : busy ? "Updating…" : "Update"}
      </button>
      {error && (
        <p role="alert" className="credit update">
          {error}
        </p>
      )}
    </>
  );
}
