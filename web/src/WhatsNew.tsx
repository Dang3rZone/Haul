import notes from "../../release-notes.txt?raw";
import { Modal } from "./FileActions";
import { t } from "./i18n";

const KEY = "haul.seen";
const REPO = "https://github.com/Dang3rZone/Haul";
const RELEASES = `${REPO}/releases`;

/** The running version's notes: release-notes.txt is also its tag message, so they match the GitHub release.
 * Its first line ("Haul X by Dang3rZone") is the tag's title, which the dialog's own title replaces. */
const body = notes.slice(notes.indexOf("\n") + 1).trim();

/** True when this version's notes haven't been shown in this browser. Dev builds never show them by themselves. */
export function unseen(version: string) {
  if (version.includes("-")) return false;
  try {
    return localStorage.getItem(KEY) !== version;
  } catch {
    return false;
  }
}

/** What's new in the running version, once after an update and again from the sidebar. Closing remembers it. */
export function WhatsNew({ version, onClose }: { version: string; onClose: () => void }) {
  const close = () => {
    try {
      localStorage.setItem(KEY, version);
    } catch {
      // Storage can be off: then it shows again next time, which is harmless.
    }
    onClose();
  };
  return (
    <Modal label={t("What's new in Haul {version}", { version })} onClose={close}>
      <h2>What's new in Haul {version}</h2>
      <p className="notes">{body}</p>
      <p className="now">
        {t("If Haul saved you some space, a star on GitHub helps other people find it.")}{" "}
        <a href={REPO} target="_blank" rel="noopener noreferrer">
          github.com/Dang3rZone/Haul
        </a>
      </p>
      <div className="modal-buttons">
        <a className="credit" href={RELEASES} target="_blank" rel="noopener noreferrer">
          {t("All releases")}
        </a>
        <button className="primary" onClick={close} autoFocus>
          {t("Got it")}
        </button>
      </div>
    </Modal>
  );
}
