import { useState } from "react";
import { fetchVersion, onPs5, startUpdate, type Update } from "./api";
import { t } from "./i18n";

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
      setError(t("Haul {version} didn't start. Start it from your payload manager.", { version }));
    } catch (e) {
      setError((e as Error).message);
    }
    setStarting(null);
    setBusy(false);
  }

  return (
    <>
      {/* On the PS5 a release page is no use, so the notice is plain text there. */}
      {onPs5() ? (
        <p className="credit update">{t("Haul {version} is out.", { version: update.version })}</p>
      ) : (
        <a className="credit update" href={update.url} target="_blank" rel="noopener noreferrer">
          {t("Haul {version} is out", { version: update.version })}
        </a>
      )}
      <button className="credit link update" disabled={busy} onClick={start}>
        {starting ? t("Starting Haul {version}…", { version: starting }) : busy ? t("Updating…") : t("Update")}
      </button>
      {error && (
        <p role="alert" className="credit update">
          {error}
        </p>
      )}
    </>
  );
}
