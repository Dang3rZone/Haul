import { Power } from "lucide-react";
import { useState } from "react";
import { quitHaul } from "./api";
import { t } from "./i18n";

/** The sidebar's Quit Haul (#49): asks first, then stops Haul so it doesn't sit in memory while you play.
 * `onQuit` runs once Haul has agreed to stop. */
export function QuitButton({ onQuit }: { onQuit: () => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function quit() {
    setBusy(true);
    setError(null);
    try {
      await quitHaul();
      onQuit();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  if (!asking)
    return (
      <button className="quit" onClick={() => setAsking(true)}>
        <Power aria-hidden="true" />
        {t("Quit Haul")}
      </button>
    );
  return (
    <div className="quit-confirm" role="group" aria-label={t("Quit Haul")}>
      <p>{t("Stop Haul? Load haul.elf again to come back.")}</p>
      <button autoFocus disabled={busy} onClick={quit}>
        {t("Quit")}
      </button>
      <button
        onClick={() => {
          setAsking(false);
          setError(null);
        }}
      >
        {t("Cancel")}
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
