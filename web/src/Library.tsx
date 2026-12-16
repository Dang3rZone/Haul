import { useState } from "react";
import { connectLibrary, onPs5, removeLibrary, type Library } from "./api";
import { Modal } from "./FileActions";
import { formatBytes } from "./format";
import { t } from "./i18n";

const FAILURES: Record<string, string> = {
  login: "Wrong user or password. Type them exactly as the setup showed them.",
  access: "The user can't open this folder. Run Set up this PC again, or on a NAS give the user access to the folder.",
  share: "No shared folder with that name at this address. Type the share the setup showed.",
  unreachable: "No answer from this address. Check that the PC is on and the address is the one the setup showed.",
  failed: "Could not connect to the share.",
  "bad settings": "Fill in the address and the share.",
  waking: "Waking the NAS. This can take up to 30 seconds.",
};
/** A share that hasn't answered by then is likely a NAS spinning up its drives, which Haul waits 30 s for. */
export const WAKING_AFTER_MS = 3000;

/** A library failure in words. Any other error (a save that failed) stays as Haul sent it. */
export const failure = (error: string) => (FAILURES[error] ? t(FAILURES[error]) : error);

type Props = { library: Library | null; onChange: (library: Library | null) => void; onClose: () => void };

/** Adds the PC or NAS library, or edits and removes it. Test connects without saving, Save tests then saves. */
export function LibraryDialog({ library, onChange, onClose }: Props) {
  const [host, setHost] = useState(library ? library.host : "");
  const [share, setShare] = useState(library ? library.share : "");
  const [user, setUser] = useState(library ? library.user : "");
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const ready = !busy && host.trim() !== "" && share.trim() !== "";

  const run = (call: Promise<Library | null>, done: (library: Library | null) => void) => {
    setBusy(true);
    setResult({ ok: true, text: t("Connecting…") });
    const waking = setTimeout(() => setResult({ ok: true, text: failure("waking") }), WAKING_AFTER_MS);
    call.finally(() => clearTimeout(waking)).then(
      (lib) => {
        setBusy(false);
        done(lib);
      },
      (e: Error) => {
        setBusy(false);
        setResult({ ok: false, text: failure(e.message) });
      },
    );
  };
  const settings = (save: boolean) => connectLibrary(save, host.trim(), share.trim(), user.trim(), pass);
  const test = () =>
    run(settings(false), (lib) =>
      setResult({ ok: true, text: t("Connected: {free} free of {total}.", { free: formatBytes(lib!.free || 0), total: formatBytes(lib!.total || 0) }) }),
    );
  const close = (lib: Library | null) => {
    onChange(lib);
    onClose();
  };

  return (
    <Modal label={t("PC or NAS library")} onClose={onClose}>
      <h2>{t("PC or NAS library")}</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) run(settings(true), close);
        }}
      >
        <label>
          {t("Address")} <input value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.1.20" autoFocus />
        </label>
        <label>
          {t("Share")} <input value={share} onChange={(e) => setShare(e.target.value)} />
        </label>
        <label>
          {t("User")} <input value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" />
        </label>
        <label>
          {t("Password")}
          <input
            type="password"
            value={pass}
            onChange={(e) => setPass(e.target.value)}
            autoComplete="new-password"
            placeholder={library && library.password ? t("Saved. Leave empty to keep it.") : undefined}
          />
        </label>
        <ul className="library-help">
          <li>
            <strong>{t("Windows PC")}</strong> {t("Open Haul on your PC, click Set up this PC, run the file, then type in the four values it shows.")}
            {/* One script, saved under the name that picks setup or undo and its language. The PS5 can't run it. */}
            {!onPs5() && (
              <span className="setup-pc">
                <a className="primary" href="/haul-pc.cmd" download={t("haul-setup.cmd")}>
                  {t("Set up this PC")}
                </a>
                <a className="credit" href="/haul-pc.cmd" download={t("haul-undo.cmd")}>
                  {t("Undo PC setup")}
                </a>
              </span>
            )}
          </li>
          <li>
            <strong>{t("NAS or Mac")}</strong> {t("In your NAS or Mac's sharing settings, turn on file sharing (SMB), make a user and share one folder with it. Then type its address, the folder's name, the user and the password here.")}
          </li>
        </ul>
        <p className="warning-text">{t("Anyone on your network who can open Haul can reach this folder through it. The setup script makes an account that can only reach this one folder.")}</p>
        {result && <p role={result.ok ? "status" : "alert"}>{result.text}</p>}
        <div className="modal-buttons">
          {library && (
            <button type="button" className="danger remove-library" disabled={busy} onClick={() => run(removeLibrary().then(() => null), close)}>
              {t("Remove")}
            </button>
          )}
          <button type="button" disabled={!ready} onClick={test}>
            {t("Test")}
          </button>
          <button type="submit" className="primary" disabled={!ready}>
            {t("Save")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
