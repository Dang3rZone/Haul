import { useState } from "react";
import { connectLibrary, removeLibrary, type Library } from "./api";
import { Modal } from "./FileActions";
import { formatBytes } from "./format";
import { t } from "./i18n";

const FAILURES: Record<string, string> = {
  login: "Wrong user or password.",
  access: "The user signs in but has no permission on the shared folder.",
  share: "No share with that name at this address.",
  unreachable: "No answer from this address.",
  failed: "Could not connect to the share.",
  "bad settings": "Fill in the address and the share.",
};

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
    call.then(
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
          <li>{t("On Windows, make a local user just for the share. A Microsoft account works too, but then its email and password sit on the console.")}</li>
          <li>{t("Give that user permission on the shared folder itself, or the PS5 signs in and then gets access denied.")}</li>
          <li>{t("Set the PC's network to Private so its firewall lets the console reach port 445.")}</li>
          <li>{t("Shares that require encryption are about three times slower.")}</li>
        </ul>
        <p className="warning-text">{t("Anyone who can open Haul can use this share through it. Best use a user that can only reach your games folder.")}</p>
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
